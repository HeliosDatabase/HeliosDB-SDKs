"""Command-line interface utilities for heliosdb-sqlite."""

import sys
import warnings


def _run_self_check() -> int:
    """Run self-contained installation & runtime verification checks."""
    import heliosdb_sqlite
    from heliosdb_sqlite._version import __heliosdb_version__, __sqlite_api_version__, __version__
    from heliosdb_sqlite.main import _resolve_binary

    print(
        f"heliosdb-sqlite {__version__} "
        f"(HeliosDB Nano target {__heliosdb_version__}, SQLite API {__sqlite_api_version__})"
    )

    binding = heliosdb_sqlite._embedded.load_binding()  # type: ignore[attr-defined]
    if binding is not None:
        print(f"Embedded binding: heliosdb_nano {getattr(binding, '__version__', 'installed')}")
    else:
        print("Embedded binding: not installed")

    bin_path = None
    try:
        bin_path = _resolve_binary()
        print(f"CLI binary: {bin_path}")
    except Exception:
        try:
            bin_path = str(heliosdb_sqlite.get_binary_path())
            print(f"CLI binary: {bin_path}")
        except Exception as exc:
            print(f"CLI binary: unavailable ({exc})")

    if binding is None and bin_path is None:
        print("No local runtime (heliosdb-nano-embedded or heliosdb-nano) detected; import check passed.")
        return 0

    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        conn = heliosdb_sqlite.connect(":memory:")
    try:
        conn.execute("CREATE TABLE _check (id INTEGER PRIMARY KEY, label TEXT)")
        conn.execute("INSERT INTO _check (id, label) VALUES (?, ?)", (1, "ok"))
        conn.commit()
        rows = conn.execute("SELECT id, label FROM _check").fetchall()
        expected = [(1, "ok")] if binding is not None else [("1", "ok")]
        assert rows == expected, f"Unexpected query result: {rows!r}"
        dump = list(conn.iterdump())
        assert any("CREATE TABLE" in stmt for stmt in dump), "iterdump missing DDL"
        print("Self-check passed: CREATE, parameterized INSERT, SELECT, COMMIT, iterdump")
        return 0
    finally:
        conn.close()


def check_installation() -> int:
    """Entry point for 'heliosdb-sqlite-check'."""
    try:
        return _run_self_check()
    except Exception as exc:
        print(f"Error running installation check: {exc}")
        return 2


if __name__ == "__main__":
    sys.exit(check_installation())
