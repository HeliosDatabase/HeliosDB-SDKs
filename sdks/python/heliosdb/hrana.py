"""Hrana v2 HTTP pipeline client (/v2, /v2/pipeline) for stateful SQL transactions."""

from __future__ import annotations

import base64
from dataclasses import dataclass, field
from typing import Any, Optional, Sequence

import httpx

from heliosdb.exceptions import QueryError


def encode_hrana_value(value: Any) -> dict[str, Any]:
    """Encode a Python value into a Hrana v2 tagged value."""
    if value is None:
        return {"type": "null"}
    if isinstance(value, bool):
        return {"type": "integer", "value": "1" if value else "0"}
    if isinstance(value, int):
        return {"type": "integer", "value": str(value)}
    if isinstance(value, float):
        return {"type": "float", "value": value}
    if isinstance(value, (bytes, bytearray, memoryview)):
        return {"type": "blob", "base64": base64.b64encode(bytes(value)).decode("ascii")}
    if isinstance(value, str):
        return {"type": "text", "value": value}
    import json

    return {"type": "text", "value": json.dumps(value)}


def decode_hrana_value(cell: Any) -> Any:
    """Decode a Hrana v2 tagged value into a Python object."""
    if not isinstance(cell, dict):
        return cell
    vtype = cell.get("type")
    if vtype == "null" or vtype is None:
        return None
    if vtype == "integer":
        raw = cell.get("value", "0")
        return int(raw)
    if vtype == "float":
        return float(cell.get("value", 0.0))
    if vtype == "text":
        return str(cell.get("value", ""))
    if vtype == "blob":
        b64 = cell.get("base64", "")
        return base64.b64decode(b64) if b64 else b""
    return cell.get("value")


@dataclass
class HranaStmtResult:
    """Statement execution result inside a Hrana pipeline."""

    columns: list[str] = field(default_factory=list)
    column_types: list[Optional[str]] = field(default_factory=list)
    rows: list[list[Any]] = field(default_factory=list)
    affected_row_count: int = 0
    last_insert_rowid: Optional[int] = None

    def to_dicts(self) -> list[dict[str, Any]]:
        """Convert Hrana result rows to dictionaries."""
        return [dict(zip(self.columns, row)) for row in self.rows]


def _parse_pipeline_response(payload: dict[str, Any]) -> tuple[Optional[str], Optional[str], list[HranaStmtResult]]:
    baton = payload.get("baton")
    base_url = payload.get("base_url")
    parsed: list[HranaStmtResult] = []
    for entry in payload.get("results") or []:
        if entry.get("type") == "error":
            err = entry.get("error") or {}
            raise QueryError(
                err.get("message") or "Hrana pipeline error",
                code=err.get("code"),
                details={"hrana_error": err},
            )
        resp = entry.get("response") or {}
        if resp.get("type") == "execute":
            res = resp.get("result") or {}
            cols = res.get("cols") or []
            col_names = [str(c.get("name", "")) for c in cols]
            col_types = [c.get("decltype") for c in cols]
            rows = [[decode_hrana_value(cell) for cell in row] for row in (res.get("rows") or [])]
            parsed.append(
                HranaStmtResult(
                    columns=col_names,
                    column_types=col_types,
                    rows=rows,
                    affected_row_count=int(res.get("affected_row_count") or 0),
                    last_insert_rowid=res.get("last_insert_rowid"),
                )
            )
    return baton, base_url, parsed


class PipelineTx:
    """Synchronous stateful Hrana v2 transaction over POST /v2/pipeline."""

    def __init__(
        self,
        http: httpx.Client,
        base_url: str,
        headers: dict[str, str],
        branch: str = "main",
        *,
        auto_begin: bool = True,
    ) -> None:
        self._http = http
        self._base_url = base_url.rstrip("/")
        self._headers = dict(headers)
        self._branch = branch
        self._auto_begin = auto_begin
        self._baton: Optional[str] = None
        self._closed = False
        self._committed_or_rolled_back = False

    def __enter__(self) -> "PipelineTx":
        if self._auto_begin:
            self.execute("BEGIN")
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        if exc_type is not None and not self._committed_or_rolled_back:
            try:
                self.rollback()
            except Exception:
                self.close()
        elif not self._closed:
            if not self._committed_or_rolled_back:
                self.commit()
            else:
                self.close()

    def _send(self, requests: list[dict[str, Any]]) -> list[HranaStmtResult]:
        if self._closed:
            raise QueryError("Hrana pipeline transaction is already closed")
        headers = dict(self._headers)
        if self._baton is None and self._branch:
            headers["X-HeliosDB-Branch"] = self._branch
        resp = self._http.post(
            f"{self._base_url}/v2/pipeline",
            headers=headers,
            json={"baton": self._baton, "requests": requests},
        )
        if resp.status_code >= 400:
            raise QueryError(
                f"Hrana request failed ({resp.status_code}): {resp.text}",
                status_code=resp.status_code,
            )
        baton, next_base, results = _parse_pipeline_response(resp.json())
        self._baton = baton
        if next_base:
            self._base_url = next_base.rstrip("/")
        return results

    def execute(
        self,
        sql: str,
        args: Optional[Sequence[Any]] = None,
        *,
        want_rows: bool = True,
    ) -> HranaStmtResult:
        """Execute a single SQL statement inside the pipeline stream."""
        encoded = [encode_hrana_value(v) for v in (args or ())]
        results = self._send(
            [
                {
                    "type": "execute",
                    "stmt": {"sql": sql, "args": encoded, "want_rows": want_rows},
                }
            ]
        )
        return results[0] if results else HranaStmtResult()

    def commit(self) -> None:
        """Commit the active transaction and close the Hrana stream."""
        if self._closed:
            return
        self._send(
            [
                {"type": "execute", "stmt": {"sql": "COMMIT", "args": [], "want_rows": False}},
                {"type": "close"},
            ]
        )
        self._committed_or_rolled_back = True
        self._closed = True

    def rollback(self) -> None:
        """Roll back the active transaction and close the Hrana stream."""
        if self._closed:
            return
        self._send(
            [
                {"type": "execute", "stmt": {"sql": "ROLLBACK", "args": [], "want_rows": False}},
                {"type": "close"},
            ]
        )
        self._committed_or_rolled_back = True
        self._closed = True

    def close(self) -> None:
        """Close the Hrana stream without issuing COMMIT/ROLLBACK."""
        if self._closed:
            return
        if self._baton is not None:
            self._send([{"type": "close"}])
        self._closed = True


class AsyncPipelineTx:
    """Asynchronous stateful Hrana v2 transaction over POST /v2/pipeline."""

    def __init__(
        self,
        http: httpx.AsyncClient,
        base_url: str,
        headers: dict[str, str],
        branch: str = "main",
        *,
        auto_begin: bool = True,
    ) -> None:
        self._http = http
        self._base_url = base_url.rstrip("/")
        self._headers = dict(headers)
        self._branch = branch
        self._auto_begin = auto_begin
        self._baton: Optional[str] = None
        self._closed = False
        self._committed_or_rolled_back = False

    async def __aenter__(self) -> "AsyncPipelineTx":
        if self._auto_begin:
            await self.execute("BEGIN")
        return self

    async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        if exc_type is not None and not self._committed_or_rolled_back:
            try:
                await self.rollback()
            except Exception:
                await self.close()
        elif not self._closed:
            if not self._committed_or_rolled_back:
                await self.commit()
            else:
                await self.close()

    async def _send(self, requests: list[dict[str, Any]]) -> list[HranaStmtResult]:
        if self._closed:
            raise QueryError("Hrana pipeline transaction is already closed")
        headers = dict(self._headers)
        if self._baton is None and self._branch:
            headers["X-HeliosDB-Branch"] = self._branch
        resp = await self._http.post(
            f"{self._base_url}/v2/pipeline",
            headers=headers,
            json={"baton": self._baton, "requests": requests},
        )
        if resp.status_code >= 400:
            raise QueryError(
                f"Hrana request failed ({resp.status_code}): {resp.text}",
                status_code=resp.status_code,
            )
        baton, next_base, results = _parse_pipeline_response(resp.json())
        self._baton = baton
        if next_base:
            self._base_url = next_base.rstrip("/")
        return results

    async def execute(
        self,
        sql: str,
        args: Optional[Sequence[Any]] = None,
        *,
        want_rows: bool = True,
    ) -> HranaStmtResult:
        """Execute a single SQL statement inside the pipeline stream."""
        encoded = [encode_hrana_value(v) for v in (args or ())]
        results = await self._send(
            [
                {
                    "type": "execute",
                    "stmt": {"sql": sql, "args": encoded, "want_rows": want_rows},
                }
            ]
        )
        return results[0] if results else HranaStmtResult()

    async def commit(self) -> None:
        """Commit the active transaction and close the stream."""
        if self._closed:
            return
        await self._send(
            [
                {"type": "execute", "stmt": {"sql": "COMMIT", "args": [], "want_rows": False}},
                {"type": "close"},
            ]
        )
        self._committed_or_rolled_back = True
        self._closed = True

    async def rollback(self) -> None:
        """Roll back the active transaction and close the stream."""
        if self._closed:
            return
        await self._send(
            [
                {"type": "execute", "stmt": {"sql": "ROLLBACK", "args": [], "want_rows": False}},
                {"type": "close"},
            ]
        )
        self._committed_or_rolled_back = True
        self._closed = True

    async def close(self) -> None:
        """Close the Hrana stream without COMMIT/ROLLBACK."""
        if self._closed:
            return
        if self._baton is not None:
            await self._send([{"type": "close"}])
        self._closed = True
