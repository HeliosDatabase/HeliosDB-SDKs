"""Tests for heliosdb-sqlite v3.2.0 Nano v5 upgrades (iterdump, switch_branch, RO open, CLI check)."""

from __future__ import annotations

from unittest.mock import MagicMock

import heliosdb_sqlite
from heliosdb_sqlite import _embedded, _version, cli


def test_version_constants_updated():
    assert _version.__version__ == "3.2.0"
    assert _version.__heliosdb_version__ == "5.0.1"
    assert _version.__sqlite_api_version__ == "3.45.0"


def test_embedded_read_only_uses_open_read_only_when_available(tmp_path):
    mock_module = MagicMock()
    db_path = str(tmp_path / "ro_db")
    backend = _embedded.EmbeddedBackend(mock_module, db_path, 5.0, read_only=True)
    try:
        mock_module.EmbeddedDatabase.open_read_only.assert_called_once()
    finally:
        backend.close()


def test_iterdump_backup_and_branch_and_proxy_helpers():
    class FakeCursor:
        def __init__(self, state):
            self.state = state
            self.rows = []
            self.description = None

        def execute(self, sql, params=()):
            norm = sql.strip().upper()
            if "INFORMATION_SCHEMA.TABLES" in norm:
                self.rows = [("users",)]
                self.description = [("table_name",)]
            elif norm.startswith("PRAGMA TABLE_INFO"):
                self.rows = [(0, "id", "INTEGER", 1, None, 1), (1, "name", "TEXT", 0, None, 0)]
                self.description = [(c,) for c in ("cid", "name", "type", "notnull", "dflt_value", "pk")]
            elif norm.startswith("SELECT * FROM"):
                self.rows = [(1, "Alice's"), (2, None)]
                self.description = [("id",), ("name",)]
            elif norm.startswith("USE BRANCH"):
                self.state["executed"].append(sql)
                self.rows = []
                self.description = None
            else:
                self.state["executed"].append(sql)
                self.rows = []
                self.description = None
            return self

        def fetchall(self):
            return list(self.rows)

    state = {"executed": []}
    conn = heliosdb_sqlite.Connection.__new__(heliosdb_sqlite.Connection)
    conn._current_branch = "main"
    conn._decltype_cache = {}
    conn._lastrowid_pk_cache = {}
    conn._shape_cache = {}
    conn._layout_cache = {}
    conn._backend = None
    conn._tenant_id = None
    conn._resume_token = None
    conn.cursor = lambda: FakeCursor(state)  # type: ignore[method-assign]
    conn.execute = lambda sql, params=(): FakeCursor(state).execute(sql, params)  # type: ignore[method-assign]

    dumped = list(conn.iterdump())
    assert dumped[0] == "BEGIN TRANSACTION;"
    assert 'CREATE TABLE "users" ("id" INTEGER PRIMARY KEY, "name" TEXT);' in dumped
    assert "INSERT INTO \"users\" VALUES(1, 'Alice''s');" in dumped
    assert 'INSERT INTO "users" VALUES(2, NULL);' in dumped
    assert dumped[-1] == "COMMIT;"

    target = MagicMock()
    conn.backup(target)
    assert target.execute.call_count == len(dumped)

    conn.switch_branch("feature-1")
    assert conn.current_branch == "feature-1"
    assert state["executed"][-1] == "USE BRANCH feature-1"

    conn.set_tenant("acme")
    conn.set_resume_token("ryw-9")
    assert conn._tenant_id == "acme"
    assert conn.get_resume_token() == "ryw-9"


def test_cli_check_installation_returns_zero(monkeypatch):
    monkeypatch.delenv("HELIOSDB_BINARY", raising=False)
    monkeypatch.setattr(_embedded, "load_binding", lambda: None)
    monkeypatch.setattr(heliosdb_sqlite, "get_binary_path", lambda: (_ for _ in ()).throw(FileNotFoundError("no bin")))
    monkeypatch.setattr("heliosdb_sqlite.main._resolve_binary", lambda: (_ for _ in ()).throw(FileNotFoundError("no bin")))
    assert cli._run_self_check() == 0
