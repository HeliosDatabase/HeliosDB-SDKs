"""Tests for Hrana v2 pipeline transactions, PostgREST builder, and GoTrue AuthClient."""

from __future__ import annotations

import json
import httpx
import pytest

from heliosdb import HeliosDB


def test_hrana_pipeline_commit_and_rollback():
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.read().decode())
        seen.append((request.url.path, dict(request.headers), body))
        results = []
        for req in body["requests"]:
            if req["type"] == "execute":
                results.append(
                    {
                        "type": "ok",
                        "response": {
                            "type": "execute",
                            "result": {
                                "cols": [{"name": "n", "decltype": "INTEGER"}],
                                "rows": [[{"type": "integer", "value": "99"}]],
                                "affected_row_count": 1,
                            },
                        },
                    }
                )
            elif req["type"] == "close":
                results.append({"type": "ok", "response": {"type": "close"}})
        return httpx.Response(200, json={"baton": "baton-1", "results": results})

    db = HeliosDB.connect("http://nano.test:8080", transport=httpx.MockTransport(handler))
    with db.pipeline_tx(branch="feature") as tx:
        res = tx.execute("SELECT 99 AS n")
        assert res.to_dicts() == [{"n": 99}]

    assert seen[0][1].get("x-heliosdb-branch") == "feature"
    assert seen[0][2]["baton"] is None
    assert seen[1][2]["baton"] == "baton-1"
    assert [r["type"] for r in seen[2][2]["requests"]] == ["execute", "close"]
    assert seen[2][2]["requests"][0]["stmt"]["sql"] == "COMMIT"

    seen.clear()
    with pytest.raises(RuntimeError):
        with db.pipeline_tx(branch="main") as tx:
            tx.execute("INSERT INTO t VALUES (1)")
            raise RuntimeError("boom")
    assert seen[-1][2]["requests"][0]["stmt"]["sql"] == "ROLLBACK"


def test_postgrest_and_auth_logout_refresh_token():
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.read().decode() or "null") if request.content else None
        calls.append((request.method, str(request.url), dict(request.headers), body))
        if request.url.path == "/rest/v1/users":
            return httpx.Response(200, json=[{"id": 1, "name": "Alice"}])
        if request.url.path == "/rest/v1/rpc/add_nums":
            return httpx.Response(200, json={"sum": 5})
        if request.url.path == "/auth/v1/logout":
            return httpx.Response(204)
        return httpx.Response(200, json={"ok": True})

    db = HeliosDB.connect(
        "http://nano.test:8080",
        api_key="baas-key",
        transport=httpx.MockTransport(handler),
    )
    rows = db.from_table("users").select("id,name").eq("active", "true").limit(5).execute()
    assert rows == [{"id": 1, "name": "Alice"}]
    assert calls[0][2].get("apikey") == "baas-key"
    assert calls[0][2].get("x-api-key") == "baas-key"

    assert db.rpc("add_nums", {"a": 2, "b": 3}) == {"sum": 5}
    db.auth.sign_out("refresh-xyz")
    assert calls[-1][3] == {"refresh_token": "refresh-xyz"}
