"""Branching and fluent table query operations aligned with HeliosDB Nano v5."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Optional

from heliosdb.models import MergeResult, QueryResult

if TYPE_CHECKING:
    from heliosdb.client import HeliosDB


def _quote_ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def normalize_merge_strategy(strategy: str) -> str:
    """Normalize client merge strategy names to Nano v5 MergeStrategy values."""
    mapping = {
        "auto": "auto",
        "three_way": "auto",
        "fast_forward": "auto",
        "manual": "manual",
        "theirs": "theirs",
        "target": "theirs",
        "ours": "ours",
        "source": "ours",
    }
    return mapping.get(strategy.lower(), strategy)


class Branch:
    """Handle to a HeliosDB branch supporting queries, execution, diffs, and merges."""

    def __init__(self, client: "HeliosDB", name: str) -> None:
        self._client = client
        self._name = name

    @property
    def name(self) -> str:
        return self._name

    def query(self, sql: str, params: Optional[list[Any]] = None) -> QueryResult:
        return self._client.query(sql, params=params, branch=self._name)

    async def aquery(self, sql: str, params: Optional[list[Any]] = None) -> QueryResult:
        return await self._client.aquery(sql, params=params, branch=self._name)

    def execute(self, sql: str, params: Optional[list[Any]] = None) -> int:
        return self._client.execute(sql, params=params, branch=self._name)

    async def aexecute(self, sql: str, params: Optional[list[Any]] = None) -> int:
        return await self._client.aexecute(sql, params=params, branch=self._name)

    def table(self, name: str) -> "TableQuery":
        return TableQuery(self._client, self._name, name)

    def diff(self, target: str = "main", *, table: Optional[str] = None) -> dict[str, Any]:
        """Compare this branch against target via GET /v1/branches/{source}/diff."""
        return self._client.diff_branch(self._name, target=target, table=table)

    def merge_into(self, target: str = "main", strategy: str = "auto") -> MergeResult:
        """Merge this branch into target via POST /v1/branches/{source}/merge."""
        return self._client.merge_branch(self._name, target=target, strategy=strategy)

    def to_dataframe(self, table: str) -> Any:
        return self.query(f"SELECT * FROM {_quote_ident(table)}").to_dataframe()

    def __repr__(self) -> str:
        return f"Branch(name={self._name!r})"


class BranchContext:
    """Scoped context manager returned by HeliosDB.branch(...)."""

    def __init__(self, client: "HeliosDB", branch: Branch, delete_on_exit: bool = False) -> None:
        self._client = client
        self._branch = branch
        self._delete_on_exit = delete_on_exit

    @property
    def name(self) -> str:
        return self._branch.name

    def query(self, sql: str, params: Optional[list[Any]] = None) -> QueryResult:
        return self._branch.query(sql, params=params)

    def execute(self, sql: str, params: Optional[list[Any]] = None) -> int:
        return self._branch.execute(sql, params=params)

    def diff(self, target: str = "main", *, table: Optional[str] = None) -> dict[str, Any]:
        return self._branch.diff(target=target, table=table)

    def merge(self, target: str = "main", strategy: str = "auto") -> MergeResult:
        return self._branch.merge_into(target=target, strategy=strategy)

    def __repr__(self) -> str:
        return f"BranchContext(branch={self._branch.name!r})"


class TableQuery:
    """Fluent SQL builder bound to a specific branch and table."""

    def __init__(self, client: "HeliosDB", branch: str, table: str) -> None:
        self._client = client
        self._branch = branch
        self._table = table
        self._columns: Optional[list[str]] = None
        self._conditions: dict[str, Any] = {}
        self._order_col: Optional[str] = None
        self._order_desc = False
        self._limit: Optional[int] = None
        self._offset: Optional[int] = None

    def select(self, columns: Optional[list[str]] = None) -> "TableQuery":
        self._columns = columns
        return self

    def where(self, conditions: dict[str, Any]) -> "TableQuery":
        self._conditions.update(conditions)
        return self

    def order_by(self, column: str, *, descending: bool = False) -> "TableQuery":
        self._order_col = column
        self._order_desc = descending
        return self

    def limit(self, n: int) -> "TableQuery":
        self._limit = n
        return self

    def offset(self, n: int) -> "TableQuery":
        self._offset = n
        return self

    def _build_sql(self) -> tuple[str, list[Any]]:
        cols = ", ".join(_quote_ident(c) for c in self._columns) if self._columns else "*"
        sql = f"SELECT {cols} FROM {_quote_ident(self._table)}"
        params: list[Any] = []
        if self._conditions:
            clauses = []
            for idx, (col, val) in enumerate(self._conditions.items(), start=1):
                clauses.append(f"{_quote_ident(col)} = ${idx}")
                params.append(val)
            sql += " WHERE " + " AND ".join(clauses)
        if self._order_col:
            direction = "DESC" if self._order_desc else "ASC"
            sql += f" ORDER BY {_quote_ident(self._order_col)} {direction}"
        if self._limit is not None:
            sql += f" LIMIT {int(self._limit)}"
        if self._offset is not None:
            sql += f" OFFSET {int(self._offset)}"
        return sql, params

    def execute(self) -> QueryResult:
        sql, params = self._build_sql()
        return self._client.query(sql, params=params, branch=self._branch)

    async def aexecute(self) -> QueryResult:
        sql, params = self._build_sql()
        return await self._client.aquery(sql, params=params, branch=self._branch)

    def to_dataframe(self) -> Any:
        return self.execute().to_dataframe()

    def to_dicts(self) -> list[dict[str, Any]]:
        return self.execute().to_dicts()

    def __repr__(self) -> str:
        return f"TableQuery(branch={self._branch!r}, table={self._table!r})"
