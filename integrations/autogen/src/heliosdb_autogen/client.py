"""HeliosDB async client for AutoGen integration (Nano v5.3.1, Proxy v3.3.2, CodeKB-MCP v0.5.0)."""

from __future__ import annotations

import base64
import json
import re
from typing import Any, Optional
import httpx
from pydantic import BaseModel, model_validator


def encode_query_param(value: Any) -> dict[str, Any]:
    """Encode a Python parameter into Nano v5 tagged QueryParam JSON."""
    if value is None:
        return {"type": "null"}
    if isinstance(value, dict) and isinstance(value.get("type"), str) and set(value.keys()) <= {"type", "value"}:
        return dict(value)
    if isinstance(value, bool):
        return {"type": "boolean", "value": value}
    if isinstance(value, int):
        if -2_147_483_648 <= value <= 2_147_483_647:
            return {"type": "int4", "value": value}
        return {"type": "int8", "value": value}
    if isinstance(value, float):
        return {"type": "float8", "value": value}
    if isinstance(value, str):
        return {"type": "string", "value": value}
    return {"type": "json", "value": value}


def _inject_as_of_timestamp(sql: str, timestamp: str) -> str:
    if re.search(r"\bAS\s+OF\b", sql, re.IGNORECASE):
        return sql
    escaped = timestamp.replace("'", "''")
    m = re.search(r'\bFROM\s+([A-Za-z_][A-Za-z0-9_."]*|"[^"]+")', sql, re.IGNORECASE)
    if not m:
        return sql
    return f"{sql[:m.end(1)]} AS OF TIMESTAMP '{escaped}'{sql[m.end(1):]}"


def _unwrap_vector_api(payload: Any) -> Any:
    if isinstance(payload, dict) and "success" in payload:
        if not payload.get("success", False):
            err = payload.get("error") or {}
            msg = err.get("message") if isinstance(err, dict) else str(err)
            raise RuntimeError(msg or "HeliosDB Vector API error")
        return payload.get("data")
    return payload


class QueryResult(BaseModel):
    """Result from a SQL query (normalized from Nano v5 wire shape)."""

    rows: list[dict[str, Any]]
    columns: list[str]
    rows_affected: int = 0

    @model_validator(mode="before")
    @classmethod
    def _normalize_columns(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        payload = dict(data)
        cols = payload.get("columns") or []
        norm_cols = [c["name"] if isinstance(c, dict) else str(c) for c in cols]
        raw_rows = payload.get("rows") or []
        norm_rows: list[dict[str, Any]] = []
        for r in raw_rows:
            if isinstance(r, dict):
                norm_rows.append(r)
            else:
                norm_rows.append(dict(zip(norm_cols, r)))
        payload["columns"] = norm_cols
        payload["rows"] = norm_rows
        payload.setdefault("rows_affected", payload.get("affected_rows", len(norm_rows)))
        return payload


class VectorSearchResult(BaseModel):
    """Result from vector or memory search."""

    id: str = ""
    score: float
    content: Optional[str] = None
    metadata: Optional[dict[str, Any]] = None


class HeliosDBClient:
    """Async HTTP client for Nano v5.3.1, Proxy v3.3.2, and CodeKB-MCP v0.5.0."""

    def __init__(
        self,
        base_url: str = "http://localhost:8080",
        api_key: Optional[str] = None,
        branch: str = "main",
        timeout: float = 30.0,
        *,
        jwt_token: Optional[str] = None,
        username: Optional[str] = None,
        password: Optional[str] = None,
        proxy_url: str = "http://127.0.0.1:9093",
        tenant_id: Optional[str] = None,
        codekb_mcp_url: str = "http://127.0.0.1:8765/mcp",
        transport: Optional[httpx.AsyncBaseTransport] = None,
    ):
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.branch = branch
        self.jwt_token = jwt_token
        self.username = username
        self.password = password
        self.proxy_url = proxy_url.rstrip("/")
        self.tenant_id = tenant_id
        self.codekb_mcp_url = codekb_mcp_url.rstrip("/")
        self.resume_token: Optional[str] = None
        self._mcp_session_id: Optional[str] = None
        self._client = httpx.AsyncClient(
            base_url=self.base_url,
            timeout=timeout,
            headers=self._build_headers(),
            transport=transport,
        )

    def _build_headers(self) -> dict[str, str]:
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "heliosdb-autogen/3.1.0",
        }
        if self.username:
            basic = "Basic " + base64.b64encode(f"{self.username}:{self.password or ''}".encode()).decode("ascii")
            if self.jwt_token:
                headers["X-HeliosDB-Authorization"] = basic
                headers["Authorization"] = f"Bearer {self.jwt_token}"
            else:
                headers["Authorization"] = basic
        elif self.jwt_token:
            headers["Authorization"] = f"Bearer {self.jwt_token}"
        if self.api_key:
            headers["X-API-Key"] = self.api_key
        return headers

    async def close(self) -> None:
        await self._client.aclose()

    async def __aenter__(self) -> "HeliosDBClient":
        return self

    async def __aexit__(self, *args: Any) -> None:
        await self.close()

    # SQL Operations
    async def query(
        self,
        sql: str,
        params: Optional[list[Any]] = None,
        branch: Optional[str] = None,
    ) -> QueryResult:
        target_branch = branch or self.branch
        response = await self._client.post(
            f"/v1/branches/{target_branch}/query",
            json={"sql": sql, "params": [encode_query_param(p) for p in (params or [])]},
        )
        response.raise_for_status()
        return QueryResult.model_validate(response.json())

    async def execute(
        self,
        sql: str,
        params: Optional[list[Any]] = None,
        branch: Optional[str] = None,
    ) -> int:
        target_branch = branch or self.branch
        response = await self._client.post(
            f"/v1/branches/{target_branch}/execute",
            json={"sql": sql, "params": [encode_query_param(p) for p in (params or [])]},
        )
        response.raise_for_status()
        return int(response.json().get("affected_rows", 0))

    async def query_at(
        self,
        sql: str,
        timestamp: str,
        params: Optional[list[Any]] = None,
        branch: Optional[str] = None,
    ) -> QueryResult:
        return await self.query(_inject_as_of_timestamp(sql, timestamp), params=params, branch=branch)

    async def list_tables(self, branch: Optional[str] = None) -> list[str]:
        target_branch = branch or self.branch
        response = await self._client.get(f"/v1/{target_branch}/tables")
        response.raise_for_status()
        return [t["name"] for t in (response.json().get("tables") or [])]

    # Vector Operations (/v1/vectors/* unwrapped from ApiResponse)
    async def vector_search(
        self,
        store: str,
        query: str,
        top_k: int = 10,
        min_score: Optional[float] = None,
        filter: Optional[dict[str, Any]] = None,
    ) -> list[VectorSearchResult]:
        body: dict[str, Any] = {"text": query, "top_k": top_k, "include_metadata": True}
        if min_score is not None:
            body["min_score"] = min_score
        if filter:
            body["filter"] = filter

        response = await self._client.post(f"/v1/vectors/stores/{store}/search/text", json=body)
        response.raise_for_status()
        data = _unwrap_vector_api(response.json()) or {}
        out: list[VectorSearchResult] = []
        for r in data.get("results") or []:
            meta = r.get("metadata") or {}
            out.append(
                VectorSearchResult(
                    id=r["id"],
                    score=r["score"],
                    content=r.get("content") or meta.get("text") or meta.get("content"),
                    metadata=meta,
                )
            )
        return out

    async def vector_search_by_vector(
        self,
        store: str,
        vector: list[float],
        top_k: int = 10,
        min_score: Optional[float] = None,
        filter: Optional[dict[str, Any]] = None,
    ) -> list[VectorSearchResult]:
        body: dict[str, Any] = {"vector": vector, "top_k": top_k, "include_metadata": True}
        if min_score is not None:
            body["min_score"] = min_score
        if filter:
            body["filter"] = filter
        response = await self._client.post(f"/v1/vectors/stores/{store}/search", json=body)
        response.raise_for_status()
        data = _unwrap_vector_api(response.json()) or {}
        return [
            VectorSearchResult(
                id=r["id"],
                score=r["score"],
                content=r.get("content") or (r.get("metadata") or {}).get("text"),
                metadata=r.get("metadata"),
            )
            for r in (data.get("results") or [])
        ]

    async def store_text(
        self,
        store: str,
        text: str,
        metadata: Optional[dict[str, Any]] = None,
    ) -> str:
        ids = await self.store_texts(store, [text], [metadata or {}])
        return ids[0] if ids else ""

    async def store_texts(
        self,
        store: str,
        texts: list[str],
        metadatas: Optional[list[dict[str, Any]]] = None,
    ) -> list[str]:
        response = await self._client.post(
            f"/v1/vectors/stores/{store}/texts",
            json={"texts": texts, "metadatas": metadatas or [{} for _ in texts]},
        )
        response.raise_for_status()
        data = _unwrap_vector_api(response.json()) or {}
        return list(data.get("ids") or [])

    async def vector_delete(self, store: str, ids: list[str]) -> int:
        response = await self._client.post(
            f"/v1/vectors/stores/{store}/delete",
            json={"ids": ids},
        )
        response.raise_for_status()
        data = _unwrap_vector_api(response.json()) or {}
        return int(data.get("deleted_count", len(ids)))

    async def create_vector_store(
        self,
        name: str,
        dimensions: int,
        metric: str = "cosine",
    ) -> dict[str, Any]:
        response = await self._client.post(
            "/v1/vectors/stores",
            json={"name": name, "dimensions": dimensions, "metric": metric},
        )
        response.raise_for_status()
        return _unwrap_vector_api(response.json()) or {}

    async def list_vector_stores(self) -> list[dict[str, Any]]:
        response = await self._client.get("/v1/vectors/stores")
        response.raise_for_status()
        data = _unwrap_vector_api(response.json())
        return data if isinstance(data, list) else list((data or {}).get("stores") or [])

    # Branch Operations
    async def list_branches(self) -> list[dict[str, Any]]:
        response = await self._client.get("/v1/branches")
        response.raise_for_status()
        return response.json()["branches"]

    async def create_branch(self, name: str, from_branch: Optional[str] = None) -> dict[str, Any]:
        response = await self._client.post(
            "/v1/branches",
            json={"name": name, "parent": from_branch or self.branch},
        )
        response.raise_for_status()
        return response.json()

    async def merge_branch(self, source: str, target: str, strategy: str = "auto") -> None:
        response = await self._client.post(
            f"/v1/branches/{source}/merge",
            json={"target": target, "strategy": strategy},
        )
        response.raise_for_status()

    # Agent Memory Operations
    async def memory_add(self, session_id: str, role: str, content: str) -> None:
        response = await self._client.post(
            f"/v1/agents/memory/{session_id}/add",
            json={"role": role, "content": content},
        )
        response.raise_for_status()

    async def memory_get(self, session_id: str, limit: int = 50) -> list[dict[str, Any]]:
        response = await self._client.get(
            f"/v1/agents/memory/{session_id}/messages",
            params={"limit": limit},
        )
        response.raise_for_status()
        return response.json().get("messages") or []

    async def memory_search(
        self,
        session_id: str,
        query: str,
        top_k: int = 5,
    ) -> list[VectorSearchResult]:
        response = await self._client.post(
            f"/v1/agents/memory/{session_id}/search",
            json={"query": query, "limit": top_k},
        )
        response.raise_for_status()
        out: list[VectorSearchResult] = []
        for r in response.json().get("results") or []:
            msg = r.get("message") or {}
            out.append(
                VectorSearchResult(
                    id=str(msg.get("id") or r.get("index", "")),
                    score=float(r.get("score", 0.0)),
                    content=msg.get("content"),
                    metadata=msg.get("metadata"),
                )
            )
        return out

    async def memory_clear(self, session_id: str) -> None:
        response = await self._client.post(f"/v1/agents/memory/{session_id}/clear", json={})
        response.raise_for_status()

    # Chat & Natural Language Query via Nano v5 /v1/chat/completions
    async def chat_completions(self, messages: list[dict[str, str]], temperature: float = 0.0) -> str:
        response = await self._client.post(
            "/v1/chat/completions",
            json={"messages": messages, "temperature": temperature},
        )
        response.raise_for_status()
        choices = response.json().get("choices") or []
        if choices:
            return str((choices[0].get("message") or {}).get("content") or "")
        return ""

    async def nl_query(self, question: str) -> tuple[QueryResult, str]:
        tables = await self.list_tables(self.branch)
        table_hint = ", ".join(tables) or "no tables"
        sql = await self.chat_completions(
            [
                {"role": "system", "content": "Generate a single SQL SELECT query for HeliosDB Nano. Output raw SQL only."},
                {"role": "user", "content": f"Tables on '{self.branch}': {table_hint}\nQuestion: {question}"},
            ]
        )
        cleaned_sql = re.sub(r"^```(?:sql)?\s*|\s*```$", "", sql.strip(), flags=re.IGNORECASE).strip()
        result = await self.query(cleaned_sql) if cleaned_sql else QueryResult(rows=[], columns=[], rows_affected=0)
        return result, cleaned_sql

    # Proxy (:9093/sql) and CodeKB-MCP (:8765/mcp) helpers
    async def proxy_sql(
        self,
        sql: str,
        params: Optional[list[Any]] = None,
        *,
        tenant_id: Optional[str] = None,
    ) -> dict[str, Any]:
        headers = dict(self._build_headers())
        tenant = tenant_id or self.tenant_id
        if tenant:
            headers["X-Helios-Tenant"] = tenant
        if self.resume_token:
            headers["X-Helios-Resume-Token"] = self.resume_token
        body: dict[str, Any] = {"query": sql}
        if params:
            body["params"] = params
        resp = await self._client.post(f"{self.proxy_url}/sql", headers=headers, json=body)
        resp.raise_for_status()
        tok = resp.headers.get("X-Helios-Resume-Token") or resp.headers.get("x-helios-resume-token")
        if tok:
            self.resume_token = tok
        return resp.json()

    async def codekb_call(self, action: str, **params: Any) -> dict[str, Any]:
        headers = {
            **self._build_headers(),
            "Accept": "application/json, text/event-stream",
        }
        if not self._mcp_session_id:
            init_resp = await self._client.post(
                self.codekb_mcp_url,
                headers=headers,
                json={
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "initialize",
                    "params": {
                        "protocolVersion": "2025-03-26",
                        "capabilities": {},
                        "clientInfo": {"name": "heliosdb-autogen", "version": "3.1.0"},
                    },
                },
            )
            init_resp.raise_for_status()
            sid = init_resp.headers.get("Mcp-Session-Id") or init_resp.headers.get("mcp-session-id")
            if sid:
                self._mcp_session_id = sid
            await self._client.post(
                self.codekb_mcp_url,
                headers={**headers, **({"Mcp-Session-Id": self._mcp_session_id} if self._mcp_session_id else {})},
                json={"jsonrpc": "2.0", "method": "notifications/initialized", "params": {}},
            )

        call_headers = {**headers, **({"Mcp-Session-Id": self._mcp_session_id} if self._mcp_session_id else {})}
        resp = await self._client.post(
            self.codekb_mcp_url,
            headers=call_headers,
            json={
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "helios",
                    "arguments": {
                        "action": action,
                        "args": {k: v for k, v in params.items() if v is not None},
                    },
                },
            },
        )
        resp.raise_for_status()
        ctype = (resp.headers.get("Content-Type") or "").lower()
        if "text/event-stream" in ctype:
            data_lines = [l.strip()[5:].strip() for l in resp.text.splitlines() if l.strip().startswith("data:")]
            rpc_payload = json.loads(data_lines[-1])
        else:
            rpc_payload = resp.json()
        first_text = (((rpc_payload.get("result") or {}).get("content") or [{}])[0]).get("text")
        if isinstance(first_text, str):
            try:
                return json.loads(first_text)
            except Exception:
                return {"answer": first_text}
        return rpc_payload

    async def health(self) -> dict[str, Any]:
        response = await self._client.get("/health")
        response.raise_for_status()
        return response.json()
