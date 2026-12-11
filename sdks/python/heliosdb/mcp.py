"""Streamable HTTP MCP client and CodeKB-MCP v0.3.0 ('helios' gateway) client."""

from __future__ import annotations

import json
from typing import Any, Optional, Union

import httpx
from pydantic import BaseModel, ConfigDict, Field

from heliosdb.exceptions import HeliosDBError


class AnswerCardV1(BaseModel):
    """Typed decoder for CodeKB-MCP helios.answer_card.v1 payloads."""

    model_config = ConfigDict(extra="allow", populate_by_name=True)

    schema_version: str = Field(default="helios.answer_card.v1", alias="schema")
    action: Optional[str] = None
    query: Optional[str] = None
    kind: Optional[str] = None
    answer: Optional[str] = None
    summary: Optional[str] = None
    budget_tokens: Optional[int] = None
    confidence: Optional[Union[str, float]] = None
    citations: list[dict[str, Any]] = Field(default_factory=list)
    evidence: list[Any] = Field(default_factory=list)
    symbols: list[dict[str, Any]] = Field(default_factory=list)
    omitted: list[Any] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    next_steps: list[str] = Field(default_factory=list)
    answer_card: Optional[dict[str, Any]] = None

    @property
    def text(self) -> str:
        """Primary answer or summary text."""
        return self.answer or self.summary or ""


def _decode_mcp_http_payload(resp: httpx.Response) -> dict[str, Any]:
    if resp.status_code >= 400:
        raise HeliosDBError(
            f"MCP HTTP error ({resp.status_code}): {resp.text}",
            status_code=resp.status_code,
        )
    ctype = (resp.headers.get("Content-Type") or "").lower()
    if "text/event-stream" in ctype:
        last_data: Optional[dict[str, Any]] = None
        for line in resp.text.splitlines():
            stripped = line.strip()
            if not stripped.startswith("data:"):
                continue
            raw_json = stripped[len("data:") :].strip()
            if not raw_json or raw_json == "[DONE]":
                continue
            parsed = json.loads(raw_json)
            if isinstance(parsed, dict):
                last_data = parsed
        if last_data is None:
            raise HeliosDBError("MCP SSE stream returned no JSON-RPC payload")
        return last_data
    return resp.json()


def _extract_tool_result(rpc_payload: dict[str, Any]) -> Any:
    if "error" in rpc_payload and rpc_payload["error"] is not None:
        err = rpc_payload["error"]
        raise HeliosDBError(
            err.get("message") or str(err),
            code=str(err.get("code")) if isinstance(err, dict) and err.get("code") is not None else None,
            details={"rpc_error": err},
        )
    result = rpc_payload.get("result") or {}
    if result.get("isError"):
        content = result.get("content") or []
        msg = content[0].get("text") if content and isinstance(content[0], dict) else str(result)
        raise HeliosDBError(f"MCP tool returned error: {msg}", details={"result": result})
    content = result.get("content")
    if isinstance(content, list) and content:
        first = content[0]
        if isinstance(first, dict) and first.get("type") == "text":
            raw_text = first.get("text", "")
            try:
                return json.loads(raw_text)
            except Exception:
                return raw_text
    return result


class MCPClient:
    """Synchronous Streamable HTTP JSON-RPC 2.0 client for HeliosDB / CodeKB MCP servers."""

    def __init__(
        self,
        endpoint_url: str = "http://127.0.0.1:8765/mcp",
        *,
        bearer_token: Optional[str] = None,
        api_key: Optional[str] = None,
        protocol_version: str = "2025-03-26",
        client_name: str = "heliosdb-python",
        client_version: str = "4.0.0",
        timeout: float = 60.0,
        client: Optional[httpx.Client] = None,
    ) -> None:
        self.endpoint_url = endpoint_url.rstrip("/")
        self.bearer_token = bearer_token
        self.api_key = api_key
        self.protocol_version = protocol_version
        self.client_name = client_name
        self.client_version = client_version
        self.session_id: Optional[str] = None
        self._next_id = 1
        self._owns_client = client is None
        self._http = client or httpx.Client(timeout=timeout)

    def close(self) -> None:
        if self._owns_client:
            self._http.close()

    def __enter__(self) -> "MCPClient":
        return self

    def __exit__(self, *args: Any) -> None:
        self.close()

    def _headers(self) -> dict[str, str]:
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "User-Agent": "heliosdb-python/4.0.0",
        }
        if self.session_id:
            headers["Mcp-Session-Id"] = self.session_id
        if self.bearer_token:
            headers["Authorization"] = f"Bearer {self.bearer_token}"
        if self.api_key:
            headers["X-API-Key"] = self.api_key
        return headers

    def rpc(self, method: str, params: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        req_id = self._next_id
        self._next_id += 1
        body: dict[str, Any] = {"jsonrpc": "2.0", "id": req_id, "method": method}
        if params is not None:
            body["params"] = params
        resp = self._http.post(self.endpoint_url, headers=self._headers(), json=body)
        sid = resp.headers.get("Mcp-Session-Id") or resp.headers.get("mcp-session-id")
        if sid:
            self.session_id = sid
        return _decode_mcp_http_payload(resp)

    def notify(self, method: str, params: Optional[dict[str, Any]] = None) -> None:
        body: dict[str, Any] = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            body["params"] = params
        resp = self._http.post(self.endpoint_url, headers=self._headers(), json=body)
        sid = resp.headers.get("Mcp-Session-Id") or resp.headers.get("mcp-session-id")
        if sid:
            self.session_id = sid

    def initialize(self) -> dict[str, Any]:
        """Perform MCP initialize handshake + notifications/initialized."""
        payload = self.rpc(
            "initialize",
            {
                "protocolVersion": self.protocol_version,
                "capabilities": {},
                "clientInfo": {"name": self.client_name, "version": self.client_version},
            },
        )
        if "error" in payload and payload["error"] is not None:
            raise HeliosDBError(str(payload["error"]))
        self.notify("notifications/initialized", {})
        return payload.get("result") or {}

    def list_tools(self) -> list[dict[str, Any]]:
        if not self.session_id:
            self.initialize()
        payload = self.rpc("tools/list", {})
        result = payload.get("result") or {}
        return list(result.get("tools") or [])

    def call_tool(self, name: str, arguments: Optional[dict[str, Any]] = None) -> Any:
        if not self.session_id:
            self.initialize()
        payload = self.rpc("tools/call", {"name": name, "arguments": arguments or {}})
        return _extract_tool_result(payload)


class AsyncMCPClient:
    """Asynchronous Streamable HTTP JSON-RPC 2.0 MCP client."""

    def __init__(
        self,
        endpoint_url: str = "http://127.0.0.1:8765/mcp",
        *,
        bearer_token: Optional[str] = None,
        api_key: Optional[str] = None,
        protocol_version: str = "2025-03-26",
        client_name: str = "heliosdb-python",
        client_version: str = "4.0.0",
        timeout: float = 60.0,
        client: Optional[httpx.AsyncClient] = None,
    ) -> None:
        self.endpoint_url = endpoint_url.rstrip("/")
        self.bearer_token = bearer_token
        self.api_key = api_key
        self.protocol_version = protocol_version
        self.client_name = client_name
        self.client_version = client_version
        self.session_id: Optional[str] = None
        self._next_id = 1
        self._owns_client = client is None
        self._http = client or httpx.AsyncClient(timeout=timeout)

    async def aclose(self) -> None:
        if self._owns_client:
            await self._http.aclose()

    async def __aenter__(self) -> "AsyncMCPClient":
        return self

    async def __aexit__(self, *args: Any) -> None:
        await self.aclose()

    def _headers(self) -> dict[str, str]:
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "User-Agent": "heliosdb-python/4.0.0",
        }
        if self.session_id:
            headers["Mcp-Session-Id"] = self.session_id
        if self.bearer_token:
            headers["Authorization"] = f"Bearer {self.bearer_token}"
        if self.api_key:
            headers["X-API-Key"] = self.api_key
        return headers

    async def rpc(self, method: str, params: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        req_id = self._next_id
        self._next_id += 1
        body: dict[str, Any] = {"jsonrpc": "2.0", "id": req_id, "method": method}
        if params is not None:
            body["params"] = params
        resp = await self._http.post(self.endpoint_url, headers=self._headers(), json=body)
        sid = resp.headers.get("Mcp-Session-Id") or resp.headers.get("mcp-session-id")
        if sid:
            self.session_id = sid
        return _decode_mcp_http_payload(resp)

    async def notify(self, method: str, params: Optional[dict[str, Any]] = None) -> None:
        body: dict[str, Any] = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            body["params"] = params
        resp = await self._http.post(self.endpoint_url, headers=self._headers(), json=body)
        sid = resp.headers.get("Mcp-Session-Id") or resp.headers.get("mcp-session-id")
        if sid:
            self.session_id = sid

    async def initialize(self) -> dict[str, Any]:
        payload = await self.rpc(
            "initialize",
            {
                "protocolVersion": self.protocol_version,
                "capabilities": {},
                "clientInfo": {"name": self.client_name, "version": self.client_version},
            },
        )
        await self.notify("notifications/initialized", {})
        return payload.get("result") or {}

    async def call_tool(self, name: str, arguments: Optional[dict[str, Any]] = None) -> Any:
        if not self.session_id:
            await self.initialize()
        payload = await self.rpc("tools/call", {"name": name, "arguments": arguments or {}})
        return _extract_tool_result(payload)


def _build_helios_args(
    action: str,
    args: Optional[dict[str, Any]] = None,
    **params: Any,
) -> dict[str, Any]:
    sub_args = {
        **(args or {}),
        **{k: v for k, v in params.items() if v is not None},
    }
    return {"action": action, "args": sub_args}


def _to_answer_card(raw: Any) -> AnswerCardV1:
    if isinstance(raw, AnswerCardV1):
        return raw
    if isinstance(raw, dict):
        normalized = dict(raw)
        nested = normalized.get("answer_card")
        if isinstance(nested, dict):
            for key in ("kind", "summary", "budget_tokens", "evidence", "omitted"):
                if key not in normalized and key in nested:
                    normalized[key] = nested[key]
        return AnswerCardV1.model_validate(normalized)
    return AnswerCardV1(answer=str(raw))


class CodeKBClient:
    """High-level CodeKB-MCP v0.3.0 client wrapping the unified 'helios' gateway tool."""

    def __init__(self, endpoint_url: str = "http://127.0.0.1:8765/mcp", **kwargs: Any) -> None:
        self.mcp = MCPClient(endpoint_url, **kwargs)

    def close(self) -> None:
        self.mcp.close()

    def __enter__(self) -> "CodeKBClient":
        return self

    def __exit__(self, *args: Any) -> None:
        self.close()

    def call_action(self, action: str, args: Optional[dict[str, Any]] = None, **params: Any) -> AnswerCardV1:
        raw = self.mcp.call_tool("helios", _build_helios_args(action, args, **params))
        return _to_answer_card(raw)

    def ask(
        self,
        question: str,
        *,
        mode: str = "answer",
        budget_tokens: int = 1500,
        **kwargs: Any,
    ) -> AnswerCardV1:
        return self.call_action("ask", question=question, mode=mode, budget_tokens=budget_tokens, **kwargs)

    def repo_summary(
        self,
        *,
        detail: str = "file_index",
        limit: int = 50,
        query: Optional[str] = None,
        fields: Optional[list[str]] = None,
        budget_tokens: Optional[int] = None,
    ) -> AnswerCardV1:
        return self.call_action(
            "repo_summary",
            detail=detail,
            limit=limit,
            query=query,
            fields=fields,
            budget_tokens=budget_tokens,
        )

    def file_lookup(
        self,
        *,
        path: Optional[str] = None,
        query: Optional[str] = None,
        include_content: bool = False,
        max_matches: Optional[int] = None,
        budget_tokens: Optional[int] = None,
    ) -> AnswerCardV1:
        return self.call_action(
            "file_lookup",
            path=path,
            query=query,
            include_content=include_content,
            max_matches=max_matches,
            budget_tokens=budget_tokens,
        )

    def doc_lookup(
        self,
        *,
        path: Optional[str] = None,
        query: Optional[str] = None,
        include_content: bool = False,
        max_matches: Optional[int] = None,
        budget_tokens: Optional[int] = None,
    ) -> AnswerCardV1:
        return self.call_action(
            "doc_lookup",
            path=path,
            query=query,
            include_content=include_content,
            max_matches=max_matches,
            budget_tokens=budget_tokens,
        )

    def outline_first(
        self,
        query: str,
        *,
        max_sections: int = 20,
        budget_tokens: Optional[int] = None,
    ) -> AnswerCardV1:
        return self.call_action("outline_first", query=query, max_sections=max_sections, budget_tokens=budget_tokens)

    def doc_drill(
        self,
        section_id: int,
        *,
        max_chunks: int = 10,
        budget_tokens: Optional[int] = None,
    ) -> AnswerCardV1:
        return self.call_action("doc_drill", section_id=section_id, max_chunks=max_chunks, budget_tokens=budget_tokens)

    def semantic_filter(
        self,
        query: str,
        *,
        k: int = 5,
        where_lang: Optional[str] = None,
        where_kind: Optional[str] = None,
        where_path_glob: Optional[str] = None,
        budget_tokens: Optional[int] = None,
    ) -> AnswerCardV1:
        return self.call_action(
            "semantic_filter",
            query=query,
            k=k,
            where_lang=where_lang,
            where_kind=where_kind,
            where_path_glob=where_path_glob,
            budget_tokens=budget_tokens,
        )

    def git_summary(
        self,
        commit_a: str,
        commit_b: str,
        *,
        paths: Optional[list[str]] = None,
        budget_tokens: Optional[int] = None,
    ) -> AnswerCardV1:
        return self.call_action(
            "git_summary",
            commit_a=commit_a,
            commit_b=commit_b,
            paths=paths,
            budget_tokens=budget_tokens,
        )

    def symbol_card(
        self,
        qualified_name: str,
        *,
        max_callers: int = 5,
        max_callees: Optional[int] = None,
    ) -> AnswerCardV1:
        return self.call_action(
            "symbol_card",
            qualified_name=qualified_name,
            max_callers=max_callers,
            max_callees=max_callees,
        )

    def list_actions(self) -> AnswerCardV1:
        return self.call_action("list_actions")


class AsyncCodeKBClient:
    """Async CodeKB-MCP v0.3.0 client wrapping the unified 'helios' gateway tool."""

    def __init__(self, endpoint_url: str = "http://127.0.0.1:8765/mcp", **kwargs: Any) -> None:
        self.mcp = AsyncMCPClient(endpoint_url, **kwargs)

    async def aclose(self) -> None:
        await self.mcp.aclose()

    async def __aenter__(self) -> "AsyncCodeKBClient":
        return self

    async def __aexit__(self, *args: Any) -> None:
        await self.aclose()

    async def call_action(self, action: str, args: Optional[dict[str, Any]] = None, **params: Any) -> AnswerCardV1:
        raw = await self.mcp.call_tool("helios", _build_helios_args(action, args, **params))
        return _to_answer_card(raw)

    async def ask(
        self,
        question: str,
        *,
        mode: str = "answer",
        budget_tokens: int = 1500,
        **kwargs: Any,
    ) -> AnswerCardV1:
        return await self.call_action("ask", question=question, mode=mode, budget_tokens=budget_tokens, **kwargs)

    async def repo_summary(
        self,
        *,
        detail: str = "file_index",
        limit: int = 50,
        query: Optional[str] = None,
        fields: Optional[list[str]] = None,
        budget_tokens: Optional[int] = None,
    ) -> AnswerCardV1:
        return await self.call_action(
            "repo_summary",
            detail=detail,
            limit=limit,
            query=query,
            fields=fields,
            budget_tokens=budget_tokens,
        )

    async def file_lookup(
        self,
        *,
        path: Optional[str] = None,
        query: Optional[str] = None,
        include_content: bool = False,
        max_matches: Optional[int] = None,
        budget_tokens: Optional[int] = None,
    ) -> AnswerCardV1:
        return await self.call_action(
            "file_lookup",
            path=path,
            query=query,
            include_content=include_content,
            max_matches=max_matches,
            budget_tokens=budget_tokens,
        )

    async def doc_lookup(
        self,
        *,
        path: Optional[str] = None,
        query: Optional[str] = None,
        include_content: bool = False,
        max_matches: Optional[int] = None,
        budget_tokens: Optional[int] = None,
    ) -> AnswerCardV1:
        return await self.call_action(
            "doc_lookup",
            path=path,
            query=query,
            include_content=include_content,
            max_matches=max_matches,
            budget_tokens=budget_tokens,
        )

    async def outline_first(
        self,
        query: str,
        *,
        max_sections: int = 20,
        budget_tokens: Optional[int] = None,
    ) -> AnswerCardV1:
        return await self.call_action("outline_first", query=query, max_sections=max_sections, budget_tokens=budget_tokens)

    async def doc_drill(
        self,
        section_id: int,
        *,
        max_chunks: int = 10,
        budget_tokens: Optional[int] = None,
    ) -> AnswerCardV1:
        return await self.call_action("doc_drill", section_id=section_id, max_chunks=max_chunks, budget_tokens=budget_tokens)

    async def semantic_filter(
        self,
        query: str,
        *,
        k: int = 5,
        where_lang: Optional[str] = None,
        where_kind: Optional[str] = None,
        where_path_glob: Optional[str] = None,
        budget_tokens: Optional[int] = None,
    ) -> AnswerCardV1:
        return await self.call_action(
            "semantic_filter",
            query=query,
            k=k,
            where_lang=where_lang,
            where_kind=where_kind,
            where_path_glob=where_path_glob,
            budget_tokens=budget_tokens,
        )

    async def git_summary(
        self,
        commit_a: str,
        commit_b: str,
        *,
        paths: Optional[list[str]] = None,
        budget_tokens: Optional[int] = None,
    ) -> AnswerCardV1:
        return await self.call_action(
            "git_summary",
            commit_a=commit_a,
            commit_b=commit_b,
            paths=paths,
            budget_tokens=budget_tokens,
        )

    async def symbol_card(
        self,
        qualified_name: str,
        *,
        max_callers: int = 5,
        max_callees: Optional[int] = None,
    ) -> AnswerCardV1:
        return await self.call_action(
            "symbol_card",
            qualified_name=qualified_name,
            max_callers=max_callers,
            max_callees=max_callees,
        )

    async def list_actions(self) -> AnswerCardV1:
        return await self.call_action("list_actions")
