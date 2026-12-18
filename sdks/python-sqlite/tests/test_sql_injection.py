"""Security and parser regression tests for heliosdb-sqlite."""

from __future__ import annotations

import os
import sys
import types
from unittest.mock import MagicMock

import pytest

import heliosdb_sqlite
from heliosdb_sqlite import _embedded
from heliosdb_sqlite.main import Connection, IntegrityError, ProgrammingError


class _RecordingPsycopg2:
    """Minimal psycopg2 stub that records (sql, params) passed to cursor.execute."""

    def __init__(self, error_to_raise=None):
        self.calls = []
        self.error_to_raise = error_to_raise
        self.Error = type("Error", (Exception,), {})
        self.DatabaseError = type("DatabaseError", (self.Error,), {})
        self.IntegrityError = type("IntegrityError", (self.DatabaseError,), {})
        self.OperationalError = type("OperationalError", (self.DatabaseError,), {})
        outer = self

        class Cursor:
            def __init__(self):
                self.description = [("id", 23, None, None, None, None, None), ("name", 25, None, None, None, None, None)]
                self.rowcount = 1
                self._rows = []

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def execute(self, sql, params=None):
                outer.calls.append((sql, params))
                if outer.error_to_raise is not None and not sql.startswith(("SAVEPOINT", "RELEASE", "ROLLBACK", "BEGIN")):
                    raise outer.error_to_raise
                if sql.strip().upper().startswith("SELECT"):
                    self._rows = [("1", "safe")]
                else:
                    self.description = None
                    self._rows = []

            def fetchall(self):
                return list(self._rows)

        class Conn:
            def __init__(self):
                self.autocommit = False
                self.closed = 0

            def cursor(self):
                return Cursor()

            def close(self):
                self.closed = 1

        self._conn = Conn()
        ext = types.ModuleType("psycopg2.extensions")
        ext.string_types = {23: object(), 25: object()}
        ext.new_type = lambda oids, name, caster: (oids, name, caster)
        ext.register_type = lambda t, scope: None
        self.extensions = ext

    def connect(self, dsn, **params):
        return self._conn

    def module(self):
        mod = types.ModuleType("psycopg2")
        for name in ("connect", "extensions", "Error", "DatabaseError", "IntegrityError", "OperationalError"):
            setattr(mod, name, getattr(self, name))
        return mod


@pytest.mark.parametrize(
    "payload",
    [
        "\x27; DROP TABLE users; --",
        "\x27 OR \x271\x27=\x271",
        "100% \x27; DELETE FROM users; /*",
    ],
)
def test_daemon_mode_uses_native_percent_s_binds_never_interpolates(monkeypatch, payload):
    fake = _RecordingPsycopg2()
    monkeypatch.setitem(sys.modules, "psycopg2", fake.module())
    monkeypatch.setitem(sys.modules, "psycopg2.extensions", fake.extensions)

    conn = heliosdb_sqlite.connect("x", mode="daemon", isolation_level=None)
    cur = conn.cursor()
    cur.execute("SELECT id, name FROM users WHERE name = ? AND tag LIKE '%ok%'", (payload,))

    sql, params = fake.calls[-1]
    assert "%s" in sql
    assert "%%ok%%" in sql
    assert "DROP TABLE" not in sql
    assert "OR '1'='1" not in sql
    assert params == (payload,)


def test_embedded_backend_uses_native_dollar_binds_never_interpolates(tmp_path):
    recorded = []

    class FakeDb:
        def query(self, sql, params=None):
            recorded.append((sql, params))
            return [{"id": 1, "name": "ok"}]

        def execute(self, sql, params=None):
            recorded.append((sql, params))
            return 1

    fake_mod = MagicMock()
    fake_mod.EmbeddedDatabase.return_value = FakeDb()
    backend = _embedded.EmbeddedBackend(fake_mod, str(tmp_path / "db"), 5.0)
    try:
        conn = Connection.__new__(Connection)
        conn._closed = False
        conn._thread_id = None
        conn._mode = "embedded"
        conn._backend = backend
        conn._sqlite_types = False
        conn._declared_types = False
        conn._lastrowid_disabled = True
        conn._in_transaction = False
        conn.isolation_level = None
        conn.row_factory = None
        conn.text_factory = str
        conn.detect_types = 0
        conn._total_changes = 0
        conn._last_insert_rowid = None
        conn._lastrowid_pk_cache = {}
        conn._decltype_cache = {}
        conn._shape_cache = {}
        conn._layout_cache = {}
        conn._rowid_cache = {}
        conn._rowid_hw = {}
        conn._insert_parse_cache = {}
        conn._check_thread = lambda: None  # type: ignore[method-assign]
        conn._result_plan = lambda s: None  # type: ignore[method-assign]

        payload = "\x27; DROP TABLE users; --"
        cur = conn.cursor()
        cur.execute("SELECT id, name FROM users WHERE name = ?", (payload,))
        sql, params = recorded[0]
        assert "$1" in sql
        assert "DROP TABLE" not in sql
        assert params == [payload]
    finally:
        backend.close()


def test_resolve_lastrowid_pk_quotes_identifiers():
    seen = []
    conn = Connection.__new__(Connection)
    conn._closed = False
    conn._mode = "embedded"
    conn._backend = None
    conn._sqlite_types = False
    conn._declared_types = False
    conn._lastrowid_disabled = False
    conn._in_transaction = False
    conn.isolation_level = None
    conn.row_factory = None
    conn.text_factory = str
    conn._lastrowid_pk_cache = {}
    conn._check_thread = lambda: None  # type: ignore[method-assign]
    conn._result_plan = lambda s: None  # type: ignore[method-assign]

    def fake_exec(sql):
        seen.append(sql)
        return {"columns": ["cid", "name", "type", "notnull", "dflt_value", "pk"], "rows": []}

    conn._execute_sql = fake_exec  # type: ignore[method-assign]
    cur = conn.cursor()
    cur._resolve_lastrowid_pk('users); DROP TABLE x; --')
    assert seen == ['PRAGMA table_info("users); DROP TABLE x; --")']


@pytest.mark.parametrize(
    "bad_branch",
    [
        "branch; DROP TABLE x",
        "main -- comment",
        "main /* comment */",
        "main\nDROP TABLE x",
        "123bad",
        "",
        "   ",
        "a'b",
        'a"b',
    ],
)
def test_switch_and_create_branch_reject_unsafe_names(bad_branch):
    conn = Connection.__new__(Connection)
    conn._current_branch = "main"
    conn._decltype_cache = {}
    conn._lastrowid_pk_cache = {}
    conn._shape_cache = {}
    conn._layout_cache = {}
    conn._backend = None
    conn.execute = lambda sql, params=(): None  # type: ignore[method-assign]

    with pytest.raises(ProgrammingError):
        conn.switch_branch(bad_branch)
    with pytest.raises(ProgrammingError):
        conn.create_branch(bad_branch)


def test_parse_repl_output_preserves_empty_cells():
    conn = Connection.__new__(Connection)
    table = (
        "┌────┬──────┬───────┐\n"
        "│ id │ mid  │ tail  │\n"
        "├────┼──────┼───────┤\n"
        "│ 1  │      │ alpha │\n"
        "│ 2  │ NULL │       │\n"
        "│    │ beta │ gamma │\n"
        "└────┴──────┴───────┘\n"
        "(3 rows)\n"
    )
    res = Connection._parse_repl_output(conn, table, "SELECT id, mid, tail FROM t")
    assert res["columns"] == ["id", "mid", "tail"]
    assert res["rows"] == [
        ["1", "", "alpha"],
        ["2", None, ""],
        ["", "beta", "gamma"],
    ]


@pytest.mark.parametrize(
    "err_msg",
    [
        "ERROR: 23505: duplicate key value violates unique constraint",
        "ERROR: 23503: insert or update on table violates foreign key constraint",
        "ERROR: 23502: null value in column violates not-null constraint",
        "ERROR: 23514: new row violates check constraint",
        "ERROR: UNIQUE constraint failed: users.email",
        "ERROR: FOREIGN KEY constraint failed",
    ],
)
def test_constraint_errors_map_to_integrity_error(monkeypatch, err_msg):
    assert _embedded.classify_error(err_msg) == "IntegrityError"

    # Also verify daemon mode mapping when pgcode or message indicates integrity violation
    fake = _RecordingPsycopg2()
    err = fake.DatabaseError(err_msg)
    fake.error_to_raise = err
    monkeypatch.setitem(sys.modules, "psycopg2", fake.module())
    monkeypatch.setitem(sys.modules, "psycopg2.extensions", fake.extensions)

    conn = heliosdb_sqlite.connect("x", mode="daemon", isolation_level=None)
    with pytest.raises(IntegrityError):
        conn.execute("INSERT INTO users (id) VALUES (?)", (1,))


def test_daemon_pgcode_maps_to_integrity_error(monkeypatch):
    fake = _RecordingPsycopg2()
    err = fake.DatabaseError("generic failure")
    err.pgcode = "23505"
    fake.error_to_raise = err
    monkeypatch.setitem(sys.modules, "psycopg2", fake.module())
    monkeypatch.setitem(sys.modules, "psycopg2.extensions", fake.extensions)

    conn = heliosdb_sqlite.connect("x", mode="daemon", isolation_level=None)
    with pytest.raises(IntegrityError):
        conn.execute("INSERT INTO users (id) VALUES (?)", (1,))


def test_execute_embedded_does_not_truncate_cells_with_completion_substrings(monkeypatch):
    # Simulate a REPL table streamed in two chunks where chunk 1 contains
    # "5 rows) ERROR: (1.2ms)" inside a cell BEFORE the bottom border arrives.
    chunks = [
        (
            "┌────┬─────────────────────────┐\n"
            "│ id │ note                    │\n"
            "├────┼─────────────────────────┤\n"
            "│ 1  │ 5 rows) ERROR: (1.2ms)  │\n"
        ).encode("utf-8"),
        (
            "└────┴─────────────────────────┘\n"
            "(1 row)\n"
        ).encode("utf-8"),
    ]
    r_fd, w_fd = os.pipe()
    os.set_blocking(r_fd, False)

    class FakeStdin:
        def write(self, data):
            # Feed chunks when query is written
            os.write(w_fd, chunks.pop(0))

        def flush(self):
            pass

    class FakeStdout:
        def fileno(self):
            return r_fd

    class FakeProc:
        stdin = FakeStdin()
        stdout = FakeStdout()

        def poll(self):
            return None

    conn = Connection.__new__(Connection)
    conn._heliosdb_process = FakeProc()
    conn.timeout = 2.0

    orig_read = os.read
    read_calls = {"n": 0}

    def fake_read(fd, n):
        if fd == r_fd:
            read_calls["n"] += 1
            try:
                data = orig_read(fd, n)
            except BlockingIOError:
                if chunks:
                    os.write(w_fd, chunks.pop(0))
                    return orig_read(fd, n)
                raise
            return data
        return orig_read(fd, n)

    monkeypatch.setattr(os, "read", fake_read)
    try:
        res = Connection._execute_embedded(conn, "SELECT id, note FROM t")
        assert res["columns"] == ["id", "note"]
        assert res["rows"] == [["1", "5 rows) ERROR: (1.2ms)"]]
    finally:
        os.close(r_fd)
        os.close(w_fd)
