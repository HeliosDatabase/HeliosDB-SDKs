"""Wire-level tests for Nano v5 endpoints, dual auth, tagged params, and BaaS in heliosdb."""

from __future__ import annotations

import json
import httpx
import pytest

from heliosdb import HeliosDB, HeliosDBConfig


def _mock_client(handler):
    transport = httpx.MockTransport(handler)
    return HeliosDB.connect(
        "http://nano.test:8080",
        username="alice",
        password="secret",
        jwt_token="jwt-tok",
        api_key="key-123",
        transport=transport,
    )


def test_dual_auth_headers_tagged_params_and_query_v5():
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.method, str(request.url), dict(request.headers), request.read().decode()))
        if request.url.path == "/v1/branches/main/query":
            return httpx.Response(
                200,
                json={
                    "columns": ["id", "flag", "label"],
                    "column_types": ["int4", "boolean", "text"],
                    "rows": [{"id": 1, "flag": True, "label": "ok"}],
                    "row_count": 1,
                    "execution_time_ms": 1.2,
                },
            )
        if request.url.path == "/v1/branches/main/execute":
            return httpx.Response(
                200,
                json={"statement_type": "UPDATE", "affected_rows": 3, "execution_time_ms": 0.8},
            )
        return httpx.Response(404, json={"error": "not found"})

    db = _mock_client(handler)
    res = db.query("SELECT id, flag, label FROM items WHERE active = $1 AND cnt > $2 AND big = $3 AND n IS $4", [True, 42, 5_000_000_000, None])
    assert res.to_dicts() == [{"id": 1, "flag": True, "label": "ok"}]
    assert res.column_names == ["id", "flag", "label"]

    _, _, headers, body_str = seen[0]
    assert headers.get("x-heliosdb-authorization") == "Basic YWxpY2U6c2VjcmV0"
    assert headers.get("authorization") == "Bearer jwt-tok"
    assert headers.get("x-api-key") == "key-123"
    assert headers.get("user-agent") == "heliosdb-python/4.0.0"

    params = json.loads(body_str)["params"]
    assert params == [
        {"type": "boolean", "value": True},
        {"type": "int4", "value": 42},
        {"type": "int8", "value": 5_000_000_000},
        {"type": "null"},
    ]

    affected = db.execute("UPDATE items SET active = $1", [False])
    assert affected == 3


def test_time_travel_tables_vectors_memory_chat_and_schema():
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.read().decode() or "null") if request.content else None
        calls.append((request.method, request.url.path, str(request.url.params), body))

        if request.url.path == "/v1/branches/main/query":
            return httpx.Response(
                200,
                json={"columns": ["id"], "column_types": ["int4"], "rows": [{"id": 7}], "row_count": 1},
            )
        if request.url.path == "/v1/main/tables":
            return httpx.Response(200, json={"tables": [{"name": "users", "column_count": 3}], "total": 1})
        if request.url.path == "/v1/main/tables/users/data" and request.method == "GET":
            return httpx.Response(
                200,
                json={
                    "columns": [{"name": "id", "data_type": "int4", "nullable": False, "primary_key": True}],
                    "rows": [{"id": 1}],
                    "pagination": {"page": 1, "limit": 100, "total": 1, "has_more": False},
                },
            )
        if request.url.path == "/v1/vectors/stores/docs" and request.method == "GET":
            return httpx.Response(
                200,
                json={"success": True, "data": {"name": "docs", "dimensions": 3, "metric": "cosine", "index_type": "hnsw", "vector_count": 2}},
            )
        if request.url.path == "/v1/vectors/stores/docs/upsert":
            return httpx.Response(200, json={"success": True, "data": {"upserted_count": 1}})
        if request.url.path == "/v1/vectors/stores/docs/search/text":
            return httpx.Response(
                200,
                json={"success": True, "data": {"results": [{"id": "d1", "score": 0.91, "metadata": {"text": "hello"}}], "query_time_ms": 2.0}},
            )
        if request.url.path == "/v1/vectors/stores/docs/delete":
            return httpx.Response(200, json={"success": True, "data": {"deleted_count": 1}})
        if request.url.path == "/v1/agents/memory/s1/add":
            return httpx.Response(200, json={"role": "user", "content": "hi"})
        if request.url.path == "/v1/agents/memory/s1/messages":
            return httpx.Response(200, json={"messages": [{"role": "user", "content": "hi"}], "total": 1})
        if request.url.path == "/v1/chat/completions":
            return httpx.Response(200, json={"choices": [{"message": {"content": "SELECT id FROM users"}}]})
        return httpx.Response(404, json={"error": "unmatched"})

    db = _mock_client(handler)

    tt = db.time_travel_query("SELECT id FROM users WHERE id = 7", "2026-01-01T00:00:00Z")
    assert tt.row_count == 1
    assert "AS OF TIMESTAMP '2026-01-01T00:00:00Z'" in calls[0][3]["sql"]

    tables = db.list_tables()
    assert tables[0].name == "users"
    page = db.get_table_data("users")
    assert page.pagination.total == 1

    vs = db.vector_store("docs", dimension=3)
    assert vs.dimensions == 3
    assert vs.upsert([{"id": "d1", "values": [1.0, 0.0, 0.0], "metadata": {"text": "hello"}}]) == 1
    hits = vs.similarity_search("greeting", top_k=3)
    assert hits[0].id == "d1" and hits[0].score == 0.91
    assert vs.delete(["d1"]) == 1

    mem = db.agent_memory("s1")
    mem.add_message("user", "hi")
    assert mem.get_messages()[0].content == "hi"

    nl = db.nl_query("show user ids")
    assert nl["sql"] == "SELECT id FROM users"
    assert nl["result"].to_dicts() == [{"id": 7}]


def test_local_path_error_without_http_call(monkeypatch):
    import sys

    monkeypatch.setitem(sys.modules, "heliosdb_sqlite", None)
    with pytest.raises(Exception) as exc_info:
        HeliosDB(HeliosDBConfig(url="./local_app.db"))
    assert "heliosdb-sqlite" in str(exc_info.value)


def test_langchain_vectorstore_and_retriever_without_embeddings(monkeypatch):
    from unittest.mock import MagicMock
    from heliosdb.integrations import langchain as lc
    from heliosdb.models import VectorSearchResult

    if not lc.LANGCHAIN_AVAILABLE:
        class _FakeDoc:
            def __init__(self, page_content: str, metadata: dict):
                self.page_content = page_content
                self.metadata = metadata

        monkeypatch.setattr(lc, "Document", _FakeDoc)
        monkeypatch.setattr(lc, "_check_langchain", lambda: None)

    mock_store = MagicMock()
    mock_store.similarity_search.return_value = [
        VectorSearchResult(id="v1", score=0.95, metadata={"text": "HeliosDB Nano v5", "topic": "intro"})
    ]
    mock_client = MagicMock()
    mock_client.vector_store.return_value = mock_store

    if lc.LANGCHAIN_AVAILABLE:
        retriever = lc.HeliosDBRetriever(client=mock_client, collection="docs", k=2)
        docs = retriever.invoke("What is HeliosDB?")
    else:
        retriever = lc.HeliosDBRetriever()
        retriever.client = mock_client
        retriever.collection = "docs"
        retriever.k = 2
        docs = retriever._get_relevant_documents("What is HeliosDB?")

    assert len(docs) == 1
    assert docs[0].page_content == "HeliosDB Nano v5"
    assert docs[0].metadata["topic"] == "intro"
    mock_store.similarity_search.assert_called_once()


