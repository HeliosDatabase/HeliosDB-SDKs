"""Tests for Proxy v3.3.2 SQL/Admin/DSN/Hints and CodeKB-MCP v0.3.0 clients."""

from __future__ import annotations

import json
import httpx

from heliosdb import (
    CodeKBClient,
    HeliosHintBuilder,
    ProxyAdminClient,
    ProxySQLClient,
    build_proxy_dsn,
)


def test_proxy_ryw_hints_and_dsn():
    requests = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.read().decode() or "null") if request.content else None
        requests.append((request.url.path, dict(request.headers), body))
        if request.url.path == "/sql":
            token = "tok-after-write" if "INSERT" in body["query"] else "tok-after-read"
            return httpx.Response(
                200,
                headers={"X-Helios-Resume-Token": token},
                json={
                    "command": "SELECT",
                    "fields": [{"name": "id", "dataTypeID": 23}],
                    "rows": [{"id": 1}],
                    "rowCount": 1,
                    "served_by": "primary",
                },
            )
        if request.url.path == "/api/db/vitals":
            return httpx.Response(200, json={"uptime_secs": 120, "healthy_backends": 2})
        return httpx.Response(404)

    transport = httpx.MockTransport(handler)
    proxy = ProxySQLClient(
        "http://proxy.test:9093",
        tenant_id="acme",
        read_consistency="session",
        client=httpx.Client(transport=transport),
    )
    hint = HeliosHintBuilder().route("primary").shard_key(42)
    r1 = proxy.execute("INSERT INTO t VALUES (1)", hint=hint)
    assert r1.served_by == "primary"
    assert proxy.resume_token == "tok-after-write"

    r2 = proxy.execute("SELECT id FROM t")
    assert requests[1][1].get("x-helios-resume-token") == "tok-after-write"
    assert requests[1][1].get("x-tenant-id") == "acme"
    assert r2.to_dicts() == [{"id": 1}]
    assert requests[0][2]["query"].startswith("/*helios:route=primary,shard_key=42*/")

    admin = ProxyAdminClient("http://proxy.test:9090", client=httpx.Client(transport=transport))
    assert admin.vitals()["healthy_backends"] == 2

    dsn = build_proxy_dsn("proxy.local", 6432, user="app", password="pw", tenant="acme", consistency="session")
    assert dsn.startswith("postgresql://app:pw@proxy.local:6432/heliosdb?")
    assert "options=-c+helios.tenant%3Dacme" in dsn


def test_codekb_mcp_session_sse_and_answer_card():
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.read().decode())
        calls.append((dict(request.headers), body))
        method = body["method"]
        if method == "initialize":
            return httpx.Response(
                200,
                headers={"Mcp-Session-Id": "mcp-sess-42"},
                json={"jsonrpc": "2.0", "id": body["id"], "result": {"protocolVersion": "2025-03-26"}},
            )
        if method == "notifications/initialized":
            return httpx.Response(200, json={"jsonrpc": "2.0", "result": {}})
        if method == "tools/call":
            assert request.headers.get("Mcp-Session-Id") == "mcp-sess-42"
            card = {
                "schema": "helios.answer_card.v1",
                "answer_card": {
                    "kind": "ask",
                    "summary": "Hash lives in src/sharding/hash.rs",
                    "budget_tokens": 1500,
                    "evidence": [{"path": "src/sharding/hash.rs", "line": 42}],
                    "omitted": [{"reason": "budget", "count": 1}],
                },
            }
            sse = "data: " + json.dumps(
                {
                    "jsonrpc": "2.0",
                    "id": body["id"],
                    "result": {"content": [{"type": "text", "text": json.dumps(card)}]},
                }
            )
            return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, text=sse)
        return httpx.Response(404)

    kb = CodeKBClient("http://kb.test:8765/mcp", client=httpx.Client(transport=httpx.MockTransport(handler)))
    card = kb.ask("where is hash?")
    assert card.schema_version == "helios.answer_card.v1"
    assert card.kind == "ask"
    assert card.text == "Hash lives in src/sharding/hash.rs"
    assert card.evidence == [{"path": "src/sharding/hash.rs", "line": 42}]
    assert card.omitted == [{"reason": "budget", "count": 1}]
    assert calls[-1][1]["params"]["name"] == "helios"
    assert calls[-1][1]["params"]["arguments"] == {
        "action": "ask",
        "args": {"question": "where is hash?", "mode": "answer", "budget_tokens": 1500},
    }
