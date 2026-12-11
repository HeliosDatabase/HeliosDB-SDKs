"""Tests for heliosdb-autogen v3.1.0 (Nano v5, Proxy, CodeKB-MCP, and bugfixes)."""

from __future__ import annotations

import json
import httpx
import pytest

from heliosdb_autogen import (
    ConversationCoordinator,
    HeliosDBClient,
    HeliosDBCodeKBTools,
    HeliosDBProxyTools,
    HeliosDBTools,
    SemanticMemory,
)


@pytest.mark.asyncio
async def test_client_nano_v5_proxy_and_codekb_wire_contracts():
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.read().decode() or "null") if request.content else None
        calls.append((request.method, request.url.path, dict(request.headers), body))
        if request.url.path == "/v1/branches/main/query":
            return httpx.Response(200, json={"columns": ["id"], "rows": [{"id": 1}], "row_count": 1})
        if request.url.path == "/v1/branches/main/execute":
            return httpx.Response(200, json={"statement_type": "DELETE", "affected_rows": 2})
        if request.url.path == "/v1/vectors/stores/facts/delete":
            return httpx.Response(200, json={"success": True, "data": {"deleted_count": 1}})
        if request.url.path == "/v1/vectors/stores/facts/search/text":
            return httpx.Response(
                200,
                json={"success": True, "data": {"results": [{"id": "f1", "score": 0.9, "metadata": {"text": "Helios"}}]}},
            )
        if request.url.path == "/v1/chat/completions":
            return httpx.Response(200, json={"choices": [{"message": {"content": "Reply via LLM"}}]})
        if request.url.path == "/v1/agents/memory/s1/add":
            return httpx.Response(200, json={"role": "agent", "content": "ok"})
        if request.url.path == "/v1/agents/memory/s1/messages":
            return httpx.Response(200, json={"messages": [{"role": "user", "content": "hello"}]})
        if request.url.path == "/sql":
            assert body["query"] == "SELECT 1"
            return httpx.Response(
                200,
                headers={"X-Helios-Resume-Token": "tok-1"},
                json={"command": "SELECT", "fields": [{"name": "x", "dataTypeID": 23}], "rows": [{"x": 1}], "rowCount": 1},
            )
        if request.url.path == "/mcp":
            if body["method"] == "initialize":
                return httpx.Response(200, headers={"Mcp-Session-Id": "sid-ag"}, json={"jsonrpc": "2.0", "id": 1, "result": {}})
            if body["method"] == "notifications/initialized":
                return httpx.Response(200, json={})
            return httpx.Response(
                200,
                json={
                    "jsonrpc": "2.0",
                    "id": 2,
                    "result": {"content": [{"type": "text", "text": json.dumps({"schema": "helios.answer_card.v1", "answer": "KB answer"})}]},
                },
            )
        return httpx.Response(404)

    transport = httpx.MockTransport(handler)
    async with HeliosDBClient(
        "http://nano.test:8080",
        username="u",
        password="p",
        jwt_token="jwt",
        api_key="k",
        proxy_url="http://proxy.test:9093",
        tenant_id="t1",
        codekb_mcp_url="http://kb.test:8765/mcp",
        transport=transport,
    ) as client:
        res = await client.query("SELECT id FROM items WHERE active = $1", [True])
        assert res.rows == [{"id": 1}]
        assert calls[0][2].get("x-heliosdb-authorization") == "Basic dTpw"
        assert calls[0][3]["params"] == [{"type": "boolean", "value": True}]

        assert await client.execute("DELETE FROM items WHERE id = $1", [1]) == 2
        hits = await client.vector_search("facts", "Helios")
        assert hits[0].content == "Helios"

        px = await client.proxy_sql("SELECT 1")
        assert px["rowCount"] == 1 and client.resume_token == "tok-1"

        card = await client.codekb_call("ask", question="how?")
        assert card["answer"] == "KB answer"
        assert calls[-1][3]["params"] == {
            "name": "helios",
            "arguments": {"action": "ask", "args": {"question": "how?"}},
        }


@pytest.mark.asyncio
async def test_semantic_memory_forget_and_coordinator_real_reply():
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.read().decode() or "null") if request.content else None
        seen.append((request.url.path, body))
        if request.url.path.endswith("/delete"):
            return httpx.Response(200, json={"success": True, "data": {"deleted_count": 1}})
        if request.url.path == "/v1/agents/memory/s1/messages":
            return httpx.Response(200, json={"messages": []})
        if request.url.path == "/v1/agents/memory/s1/search":
            return httpx.Response(200, json={"results": []})
        return httpx.Response(200, json={"ok": True})

    mem = SemanticMemory(store_name="facts")
    await mem.client.close()
    mem.client = HeliosDBClient("http://nano.test:8080", transport=httpx.MockTransport(handler))
    assert await mem.forget("fact-9") == 1
    assert any(p == "/v1/vectors/stores/facts/delete" and b == {"ids": ["fact-9"]} for p, b in seen)
    await mem.client.close()

    class DummyAgent:
        def generate_reply(self, messages, sender=None):
            return f"ack:{len(messages)}"

    coord = ConversationCoordinator(agents={"worker": DummyAgent()})
    await coord.client.close()
    await coord.memory.client.close()
    coord.client = HeliosDBClient("http://nano.test:8080", transport=httpx.MockTransport(handler))
    coord.memory.client = coord.client
    coord._sessions["s1"] = {"messages": []}
    reply = await coord.send_message("s1", "planner", "worker", "compute report")
    assert reply == "ack:1"
    await coord.client.close()


def test_tools_params_array_schema_and_proxy_codekb_defs():
    tools = HeliosDBTools()
    defs = {d["function"]["name"]: d["function"] for d in tools.get_tool_definitions()}
    assert defs["heliosdb_query"]["parameters"]["properties"]["params"]["type"] == "array"
    assert defs["heliosdb_execute"]["parameters"]["properties"]["params"]["type"] == "array"
    assert defs["heliosdb_query_at"]["parameters"]["properties"]["params"]["type"] == "array"

    proxy_defs = HeliosDBProxyTools().get_tool_definitions()
    assert proxy_defs[0]["function"]["name"] == "heliosdb_proxy_sql"

    kb_defs = HeliosDBCodeKBTools().get_tool_definitions()
    assert {d["function"]["name"] for d in kb_defs} == {
        "heliosdb_codekb_ask",
        "heliosdb_codekb_repo_summary",
        "heliosdb_codekb_symbol_card",
        "heliosdb_codekb_file_lookup",
        "heliosdb_codekb_semantic_filter",
        "heliosdb_codekb_list_actions",
    }
