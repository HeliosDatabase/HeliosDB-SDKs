"""Agent Memory operations aligned with HeliosDB Nano v5 (/v1/agents/memory/*)."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Optional

from heliosdb.models import ContextWindow, MemoryMessage, MemorySearchResult, SessionInfo

if TYPE_CHECKING:
    from heliosdb.client import HeliosDB


class AgentMemory:
    """Conversational and semantic memory manager backed by /v1/agents/memory/{session_id}."""

    def __init__(self, client: "HeliosDB", session_id: str) -> None:
        self._client = client
        self._session_id = session_id

    @property
    def session_id(self) -> str:
        return self._session_id

    def create_session(
        self,
        *,
        agent_id: Optional[str] = None,
        metadata: Optional[dict[str, Any]] = None,
        system_prompt: Optional[str] = None,
    ) -> SessionInfo:
        """Explicitly create this memory session via POST /v1/agents/memory."""
        payload: dict[str, Any] = {"session_id": self._session_id}
        if agent_id is not None:
            payload["agent_id"] = agent_id
        if metadata is not None:
            payload["metadata"] = metadata
        if system_prompt is not None:
            payload["system_prompt"] = system_prompt
        data = self._client._request("POST", "/v1/agents/memory", json=payload)
        return SessionInfo.model_validate(data)

    def get_session(self) -> SessionInfo:
        """Fetch session info via GET /v1/agents/memory/{session_id}."""
        data = self._client._request("GET", f"/v1/agents/memory/{self._session_id}")
        return SessionInfo.model_validate(data)

    def delete_session(self) -> None:
        """Delete this session via DELETE /v1/agents/memory/{session_id}."""
        self._client._request("DELETE", f"/v1/agents/memory/{self._session_id}")

    def add_message(
        self,
        role: str,
        content: str,
        *,
        metadata: Optional[dict[str, Any]] = None,
        tokens: Optional[int] = None,
        name: Optional[str] = None,
    ) -> MemoryMessage:
        """Append a single message via POST /v1/agents/memory/{id}/add."""
        payload: dict[str, Any] = {"role": role, "content": content}
        if metadata is not None:
            payload["metadata"] = metadata
        if tokens is not None:
            payload["tokens"] = tokens
        if name is not None:
            payload["name"] = name
        data = self._client._request("POST", f"/v1/agents/memory/{self._session_id}/add", json=payload)
        return MemoryMessage.model_validate(data)

    async def aadd_message(
        self,
        role: str,
        content: str,
        *,
        metadata: Optional[dict[str, Any]] = None,
        tokens: Optional[int] = None,
        name: Optional[str] = None,
    ) -> MemoryMessage:
        payload: dict[str, Any] = {"role": role, "content": content}
        if metadata is not None:
            payload["metadata"] = metadata
        if tokens is not None:
            payload["tokens"] = tokens
        if name is not None:
            payload["name"] = name
        data = await self._client._arequest("POST", f"/v1/agents/memory/{self._session_id}/add", json=payload)
        return MemoryMessage.model_validate(data)

    def add_messages_batch(self, messages: list[dict[str, Any]]) -> list[MemoryMessage]:
        """Append multiple messages via POST /v1/agents/memory/{id}/messages/batch."""
        data = self._client._request(
            "POST",
            f"/v1/agents/memory/{self._session_id}/messages/batch",
            json={"messages": messages},
        )
        items = data.get("messages") if isinstance(data, dict) else data
        return [MemoryMessage.model_validate(m) for m in (items or [])]

    def get_messages(
        self,
        limit: int = 50,
        *,
        offset: int = 0,
        role: Optional[str] = None,
    ) -> list[MemoryMessage]:
        """Fetch conversation history via GET /v1/agents/memory/{id}/messages."""
        params: dict[str, Any] = {"limit": limit, "offset": offset}
        if role is not None:
            params["role"] = role
        data = self._client._request("GET", f"/v1/agents/memory/{self._session_id}/messages", params=params)
        return [MemoryMessage.model_validate(m) for m in (data.get("messages") or [])]

    async def aget_messages(
        self,
        limit: int = 50,
        *,
        offset: int = 0,
        role: Optional[str] = None,
    ) -> list[MemoryMessage]:
        params: dict[str, Any] = {"limit": limit, "offset": offset}
        if role is not None:
            params["role"] = role
        data = await self._client._arequest("GET", f"/v1/agents/memory/{self._session_id}/messages", params=params)
        return [MemoryMessage.model_validate(m) for m in (data.get("messages") or [])]

    def search_hits(
        self,
        query: str,
        top_k: int = 5,
        *,
        role_filter: Optional[str] = None,
        min_score: Optional[float] = None,
    ) -> list[MemorySearchResult]:
        """Search messages semantically via POST /v1/agents/memory/{id}/search."""
        payload: dict[str, Any] = {"query": query, "limit": top_k}
        if role_filter is not None:
            payload["role_filter"] = role_filter
        if min_score is not None:
            payload["min_score"] = min_score
        data = self._client._request("POST", f"/v1/agents/memory/{self._session_id}/search", json=payload)
        return [MemorySearchResult.model_validate(r) for r in (data.get("results") or [])]

    def search(
        self,
        query: str,
        top_k: int = 5,
        *,
        role_filter: Optional[str] = None,
        min_score: Optional[float] = None,
    ) -> list[MemorySearchResult]:
        """Search messages semantically within this session."""
        return self.search_hits(query, top_k=top_k, role_filter=role_filter, min_score=min_score)

    async def asearch(
        self,
        query: str,
        top_k: int = 5,
        *,
        role_filter: Optional[str] = None,
        min_score: Optional[float] = None,
    ) -> list[MemorySearchResult]:
        payload: dict[str, Any] = {"query": query, "limit": top_k}
        if role_filter is not None:
            payload["role_filter"] = role_filter
        if min_score is not None:
            payload["min_score"] = min_score
        data = await self._client._arequest("POST", f"/v1/agents/memory/{self._session_id}/search", json=payload)
        return [MemorySearchResult.model_validate(r) for r in (data.get("results") or [])]

    def clear(self, *, keep_last: Optional[int] = None, keep_system: Optional[bool] = None) -> int:
        """Clear messages via POST /v1/agents/memory/{id}/clear."""
        payload: dict[str, Any] = {}
        if keep_last is not None:
            payload["keep_last"] = keep_last
        if keep_system is not None:
            payload["keep_system"] = keep_system
        data = self._client._request("POST", f"/v1/agents/memory/{self._session_id}/clear", json=payload)
        return int((data or {}).get("deleted_count") or 0)

    async def aclear(self, *, keep_last: Optional[int] = None, keep_system: Optional[bool] = None) -> int:
        payload: dict[str, Any] = {}
        if keep_last is not None:
            payload["keep_last"] = keep_last
        if keep_system is not None:
            payload["keep_system"] = keep_system
        data = await self._client._arequest("POST", f"/v1/agents/memory/{self._session_id}/clear", json=payload)
        return int((data or {}).get("deleted_count") or 0)

    def summarize(self, *, max_length: Optional[int] = None) -> str:
        """Summarize conversation history via POST /v1/agents/memory/{id}/summarize."""
        payload: dict[str, Any] = {}
        if max_length is not None:
            payload["max_length"] = max_length
        data = self._client._request("POST", f"/v1/agents/memory/{self._session_id}/summarize", json=payload)
        return str((data or {}).get("summary") or "")

    def get_context(
        self,
        max_tokens: int = 4096,
        *,
        include_system: bool = True,
        include_summary: bool = True,
        recency_bias: Optional[float] = None,
    ) -> ContextWindow:
        """Build a token-budgeted context window via POST /v1/agents/memory/{id}/context."""
        payload: dict[str, Any] = {
            "max_tokens": max_tokens,
            "include_system": include_system,
            "include_summary": include_summary,
        }
        if recency_bias is not None:
            payload["recency_bias"] = recency_bias
        data = self._client._request("POST", f"/v1/agents/memory/{self._session_id}/context", json=payload)
        return ContextWindow.model_validate(data)

    def fork(self, new_session_id: str, *, up_to_index: Optional[int] = None) -> "AgentMemory":
        """Fork this memory session into a new session ID."""
        payload: dict[str, Any] = {"new_session_id": new_session_id}
        if up_to_index is not None:
            payload["up_to_index"] = up_to_index
        self._client._request("POST", f"/v1/agents/memory/{self._session_id}/fork", json=payload)
        return AgentMemory(self._client, new_session_id)

    def save_context(
        self,
        inputs: dict[str, Any],
        outputs: dict[str, str],
        *,
        input_key: str = "input",
        output_key: str = "output",
    ) -> None:
        user_msg = inputs.get(input_key) or next(iter(inputs.values()), "")
        ai_msg = outputs.get(output_key) or next(iter(outputs.values()), "")
        if user_msg:
            self.add_message("user", str(user_msg))
        if ai_msg:
            self.add_message("assistant", str(ai_msg))

    async def asave_context(
        self,
        inputs: dict[str, Any],
        outputs: dict[str, str],
        *,
        input_key: str = "input",
        output_key: str = "output",
    ) -> None:
        user_msg = inputs.get(input_key) or next(iter(inputs.values()), "")
        ai_msg = outputs.get(output_key) or next(iter(outputs.values()), "")
        if user_msg:
            await self.aadd_message("user", str(user_msg))
        if ai_msg:
            await self.aadd_message("assistant", str(ai_msg))

    def load_memory_variables(self, inputs: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        messages = self.get_messages(limit=50)
        return {"history": [{"role": m.role, "content": m.content} for m in messages]}

    async def aload_memory_variables(self, inputs: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        messages = await self.aget_messages(limit=50)
        return {"history": [{"role": m.role, "content": m.content} for m in messages]}

    def __repr__(self) -> str:
        return f"AgentMemory(session_id={self._session_id!r})"
