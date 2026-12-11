"""Main synchronous and asynchronous HeliosDB clients targeting Nano v5, Hrana v2, and BaaS."""

from __future__ import annotations

import base64
import os
import re
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Iterator, Optional, Union

import httpx

from heliosdb.branch import Branch, BranchContext, normalize_merge_strategy
from heliosdb.exceptions import (
    AuthenticationError,
    ConflictError,
    ConnectionError,
    HeliosDBError,
    NotFoundError,
    QueryError,
    RateLimitError,
    TimeoutError,
    ValidationError,
)
from heliosdb.hrana import AsyncPipelineTx, PipelineTx
from heliosdb.memory import AgentMemory
from heliosdb.models import (
    ActiveQuery,
    ColumnDefinition,
    Document,
    DocumentChunk,
    DocumentSearchResult,
    ExecuteResult,
    HealthStatus,
    InferredSchema,
    MergeResult,
    QueryResult,
    ReadyStatus,
    SchemaDiff,
    TableDataPage,
    TableInfo,
    TableSchema,
    VersionInfo,
)
from heliosdb.models import (
    Branch as BranchModel,
)
from heliosdb.rest_baas import AuthClient, PostgRESTQueryBuilder
from heliosdb.vector import VectorStore

DEFAULT_USER_AGENT = "heliosdb-python/4.0.0"

_REMOTE_PREFIXES = ("http://", "https://", "heliosdb://")


def _quote_ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def encode_query_param(value: Any) -> dict[str, Any]:
    """Encode a Python value into Nano v5's adjacently tagged QueryParam format."""
    if value is None:
        return {"type": "null"}
    if isinstance(value, dict) and isinstance(value.get("type"), str) and set(value.keys()) <= {"type", "value"}:
        return dict(value)
    if isinstance(value, bool):
        return {"type": "boolean", "value": value}
    if isinstance(value, int):
        if -2_147_483_648 <= value <= 2_147_483_647:
            return {"type": "int4", "value": value}
        return {"type": "int8", "value": value}
    if isinstance(value, float):
        return {"type": "float8", "value": value}
    if isinstance(value, str):
        return {"type": "string", "value": value}
    if isinstance(value, datetime):
        return {"type": "string", "value": value.isoformat()}
    if isinstance(value, (dict, list)):
        return {"type": "json", "value": value}
    return {"type": "string", "value": str(value)}


def _has_as_of_outside_quotes(sql: str) -> bool:
    in_single = False
    in_double = False
    cleaned: list[str] = []
    i = 0
    while i < len(sql):
        ch = sql[i]
        if ch == "'" and not in_double:
            if in_single and i + 1 < len(sql) and sql[i + 1] == "'":
                i += 2
                continue
            in_single = not in_single
            cleaned.append(" ")
        elif ch == '"' and not in_single:
            in_double = not in_double
            cleaned.append(" ")
        elif in_single or in_double:
            cleaned.append(" ")
        else:
            cleaned.append(ch)
        i += 1
    return bool(re.search(r"\bAS\s+OF\b", "".join(cleaned), re.IGNORECASE))


def inject_as_of_timestamp(sql: str, as_of: Union[str, datetime]) -> str:
    """Inject AS OF TIMESTAMP '<ts>' after the first FROM <table> outside quotes if absent."""
    ts = as_of.isoformat() if isinstance(as_of, datetime) else str(as_of)
    escaped_ts = ts.replace("'", "''")
    if _has_as_of_outside_quotes(sql):
        return sql

    in_single = False
    in_double = False
    masked: list[str] = []
    i = 0
    while i < len(sql):
        ch = sql[i]
        if ch == "'" and not in_double:
            in_single = not in_single
            masked.append(" ")
        elif ch == '"' and not in_single:
            in_double = not in_double
            masked.append(" ")
        elif in_single or in_double:
            masked.append(" ")
        else:
            masked.append(ch)
        i += 1

    match = re.search(r'\bFROM\s+([A-Za-z_][A-Za-z0-9_."]*|"[^"]+"(?:\."[^"]+")?)', "".join(masked), re.IGNORECASE)
    if not match:
        return sql
    end_idx = match.end(1)
    # Restore true substring end index (1:1 character length preserved)
    return f"{sql[:end_idx]} AS OF TIMESTAMP '{escaped_ts}'{sql[end_idx:]}"


def normalize_base_url(url_or_path: str) -> tuple[str, bool]:
    """Return (normalized_url_or_path, is_remote)."""
    lowered = url_or_path.lower()
    if lowered.startswith("heliosdb://"):
        return "http://" + url_or_path[len("heliosdb://") :].rstrip("/"), True
    if lowered.startswith("http://") or lowered.startswith("https://"):
        return url_or_path.rstrip("/"), True
    return url_or_path, False


@dataclass
class HeliosDBConfig:
    """Configuration for HeliosDB HTTP/embedded clients."""

    url: str = "http://localhost:8080"
    api_key: Optional[str] = None
    jwt_token: Optional[str] = None
    username: Optional[str] = None
    password: Optional[str] = None
    default_branch: str = "main"
    connect_timeout: float = 10.0
    read_timeout: float = 30.0
    write_timeout: float = 30.0
    max_retries: int = 3
    retry_delay: float = 0.5
    user_agent: str = DEFAULT_USER_AGENT
    extra_headers: dict[str, str] = field(default_factory=dict)
    transport: Optional[httpx.BaseTransport] = None
    async_transport: Optional[httpx.AsyncBaseTransport] = None

    @classmethod
    def from_env(cls) -> "HeliosDBConfig":
        """Create configuration from HELIOSDB_* environment variables."""
        return cls(
            url=os.environ.get("HELIOSDB_URL", "http://localhost:8080"),
            api_key=os.environ.get("HELIOSDB_API_KEY"),
            jwt_token=os.environ.get("HELIOSDB_JWT_TOKEN"),
            username=os.environ.get("HELIOSDB_USERNAME"),
            password=os.environ.get("HELIOSDB_PASSWORD"),
            default_branch=os.environ.get("HELIOSDB_BRANCH", "main"),
        )


class HeliosDB:
    """Official HeliosDB Nano v5 client (synchronous + asynchronous HTTP, plus local SQLite delegation)."""

    def __init__(self, config: Optional[HeliosDBConfig] = None) -> None:
        self.config = config or HeliosDBConfig()
        normalized, is_remote = normalize_base_url(self.config.url)
        self._is_remote = is_remote
        self._base_url = normalized if is_remote else self.config.url
        self._embedded_path: Optional[str] = None if is_remote else normalized
        self._embedded_conn: Any = None
        self._sync_client: Optional[httpx.Client] = None
        self._async_client: Optional[httpx.AsyncClient] = None

        if not self._is_remote:
            self._init_embedded(normalized)

    def _init_embedded(self, path_or_uri: str) -> None:
        try:
            from heliosdb_sqlite import connect as sqlite_connect
        except ImportError as exc:
            raise ConnectionError(
                f"Local database path {path_or_uri!r} requires heliosdb-sqlite "
                "(pip install heliosdb[sqlite]) or use an http(s):// server URL.",
                details={"path": path_or_uri},
            ) from exc
        use_uri = path_or_uri.lower().startswith("sqlite:") or path_or_uri.lower().startswith("file:")
        try:
            self._embedded_conn = sqlite_connect(
                path_or_uri,
                uri=use_uri,
                timeout=self.config.connect_timeout,
                check_same_thread=False,
            )
        except Exception as exc:
            raise ConnectionError(f"Failed to open embedded HeliosDB database {path_or_uri!r}: {exc}") from exc

    @classmethod
    def connect(
        cls,
        url: str = "http://localhost:8080",
        *,
        api_key: Optional[str] = None,
        jwt_token: Optional[str] = None,
        username: Optional[str] = None,
        password: Optional[str] = None,
        default_branch: str = "main",
        timeout: float = 30.0,
        extra_headers: Optional[dict[str, str]] = None,
        transport: Optional[httpx.BaseTransport] = None,
        async_transport: Optional[httpx.AsyncBaseTransport] = None,
    ) -> "HeliosDB":
        """Connect to a HeliosDB HTTP server or local embedded path."""
        config = HeliosDBConfig(
            url=url,
            api_key=api_key,
            jwt_token=jwt_token,
            username=username,
            password=password,
            default_branch=default_branch,
            read_timeout=timeout,
            write_timeout=timeout,
            extra_headers=extra_headers or {},
            transport=transport,
            async_transport=async_transport,
        )
        return cls(config)

    @classmethod
    def from_env(cls) -> "HeliosDB":
        """Connect using HELIOSDB_* environment variables."""
        return cls(HeliosDBConfig.from_env())

    @property
    def url(self) -> str:
        return self._base_url

    @property
    def default_branch(self) -> str:
        return self.config.default_branch

    def _get_client(self) -> httpx.Client:
        if not self._is_remote:
            raise ConnectionError("HTTP client requested for local embedded database connection")
        if self._sync_client is None:
            timeout = httpx.Timeout(
                connect=self.config.connect_timeout,
                read=self.config.read_timeout,
                write=self.config.write_timeout,
                pool=self.config.connect_timeout,
            )
            self._sync_client = httpx.Client(
                timeout=timeout,
                headers=self._build_headers(),
                transport=self.config.transport,
            )
        return self._sync_client

    async def _get_async_client(self) -> httpx.AsyncClient:
        if not self._is_remote:
            raise ConnectionError("Async HTTP client requested for local embedded database connection")
        if self._async_client is None:
            timeout = httpx.Timeout(
                connect=self.config.connect_timeout,
                read=self.config.read_timeout,
                write=self.config.write_timeout,
                pool=self.config.connect_timeout,
            )
            self._async_client = httpx.AsyncClient(
                timeout=timeout,
                headers=self._build_headers(),
                transport=self.config.async_transport,
            )
        return self._async_client

    def _build_headers(self, *, baas: bool = False) -> dict[str, str]:
        headers: dict[str, str] = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": self.config.user_agent,
        }
        has_basic = bool(self.config.username)
        has_bearer = bool(self.config.jwt_token)
        if has_basic:
            creds = f"{self.config.username}:{self.config.password or ''}".encode("utf-8")
            basic_val = "Basic " + base64.b64encode(creds).decode("ascii")
            if has_bearer:
                # Dual auth: Basic carried in X-HeliosDB-Authorization alongside Bearer JWT.
                headers["X-HeliosDB-Authorization"] = basic_val
                headers["Authorization"] = f"Bearer {self.config.jwt_token}"
            else:
                headers["Authorization"] = basic_val
        elif has_bearer:
            headers["Authorization"] = f"Bearer {self.config.jwt_token}"

        if self.config.api_key:
            headers["X-API-Key"] = self.config.api_key
            if baas:
                headers["apikey"] = self.config.api_key

        if self.config.extra_headers:
            headers.update(self.config.extra_headers)
        return headers

    def _handle_response(self, response: httpx.Response, *, sql: Optional[str] = None) -> Any:
        if response.status_code < 400:
            if response.status_code == 204 or not response.content:
                return {}
            try:
                return response.json()
            except Exception:
                return {"raw": response.text}

        try:
            payload = response.json()
            err_obj = payload.get("error") if isinstance(payload, dict) else None
            if isinstance(err_obj, dict):
                message = err_obj.get("message") or response.text
                code = err_obj.get("code")
            else:
                message = payload.get("message") or err_obj or response.text
                code = payload.get("code")
            details = payload if isinstance(payload, dict) else {"body": payload}
        except Exception:
            message = response.text or f"HTTP {response.status_code}"
            code = None
            details = {}

        if response.status_code in (401, 403):
            raise AuthenticationError(str(message), status_code=response.status_code, code=code, details=details)
        if response.status_code == 404:
            raise NotFoundError(str(message), status_code=404, code=code, details=details)
        if response.status_code == 409:
            raise ConflictError(str(message), status_code=409, code=code, details=details)
        if response.status_code == 429:
            raise RateLimitError(str(message), status_code=429, code=code, details=details)
        if response.status_code == 400:
            raise ValidationError(str(message), status_code=400, code=code, details=details)
        if response.status_code in (408, 504):
            raise TimeoutError(str(message), status_code=response.status_code, code=code, details=details)
        raise QueryError(str(message), sql=sql, status_code=response.status_code, code=code, details=details)

    def _request(
        self,
        method: str,
        path: str,
        *,
        json: Any = None,
        params: Optional[dict[str, Any]] = None,
        headers: Optional[dict[str, str]] = None,
        sql: Optional[str] = None,
    ) -> Any:
        client = self._get_client()
        try:
            resp = client.request(
                method,
                f"{self._base_url}{path}",
                json=json,
                params=params,
                headers=headers or self._build_headers(),
            )
        except httpx.TimeoutException as exc:
            raise TimeoutError(f"Request timed out calling {path}: {exc}") from exc
        except httpx.HTTPError as exc:
            raise ConnectionError(f"HTTP error calling {self._base_url}{path}: {exc}") from exc
        return self._handle_response(resp, sql=sql)

    async def _arequest(
        self,
        method: str,
        path: str,
        *,
        json: Any = None,
        params: Optional[dict[str, Any]] = None,
        headers: Optional[dict[str, str]] = None,
        sql: Optional[str] = None,
    ) -> Any:
        client = await self._get_async_client()
        try:
            resp = await client.request(
                method,
                f"{self._base_url}{path}",
                json=json,
                params=params,
                headers=headers or self._build_headers(),
            )
        except httpx.TimeoutException as exc:
            raise TimeoutError(f"Request timed out calling {path}: {exc}") from exc
        except httpx.HTTPError as exc:
            raise ConnectionError(f"HTTP error calling {self._base_url}{path}: {exc}") from exc
        return self._handle_response(resp, sql=sql)

    def close(self) -> None:
        if self._sync_client is not None:
            self._sync_client.close()
            self._sync_client = None
        if self._embedded_conn is not None:
            self._embedded_conn.close()
            self._embedded_conn = None

    async def aclose(self) -> None:
        if self._async_client is not None:
            await self._async_client.aclose()
            self._async_client = None
        self.close()

    def __enter__(self) -> "HeliosDB":
        return self

    def __exit__(self, *args: Any) -> None:
        self.close()

    async def __aenter__(self) -> "HeliosDB":
        return self

    async def __aexit__(self, *args: Any) -> None:
        await self.aclose()

    # ------------------------------------------------------------------
    # Health / Readiness / Version
    # ------------------------------------------------------------------

    def health(self) -> HealthStatus:
        """GET /health."""
        return HealthStatus.model_validate(self._request("GET", "/health"))

    async def ahealth(self) -> HealthStatus:
        return HealthStatus.model_validate(await self._arequest("GET", "/health"))

    def ready(self) -> ReadyStatus:
        """GET /ready."""
        return ReadyStatus.model_validate(self._request("GET", "/ready"))

    def version(self) -> VersionInfo:
        """GET /version."""
        return VersionInfo.model_validate(self._request("GET", "/version"))

    # ------------------------------------------------------------------
    # SQL Query & Execute (Nano v5 tagged params + AS OF TIMESTAMP)
    # ------------------------------------------------------------------

    def _build_sql_body(
        self,
        sql: str,
        params: Optional[list[Any]] = None,
        *,
        as_of: Optional[Union[str, datetime]] = None,
        timeout_ms: Optional[int] = None,
    ) -> tuple[str, dict[str, Any]]:
        effective_sql = inject_as_of_timestamp(sql, as_of) if as_of is not None else sql
        body: dict[str, Any] = {
            "sql": effective_sql,
            "params": [encode_query_param(p) for p in (params or [])],
        }
        if timeout_ms is not None:
            body["timeout_ms"] = timeout_ms
        return effective_sql, body

    def query(
        self,
        sql: str,
        params: Optional[list[Any]] = None,
        *,
        branch: Optional[str] = None,
        as_of: Optional[Union[str, datetime]] = None,
        timeout_ms: Optional[int] = None,
    ) -> QueryResult:
        """Execute a SQL query via POST /v1/branches/{branch}/query (or local embedded SQLite)."""
        effective_sql, body = self._build_sql_body(sql, params, as_of=as_of, timeout_ms=timeout_ms)
        if not self._is_remote:
            cur = self._embedded_conn.cursor()
            cur.execute(effective_sql, params or ())
            rows = cur.fetchall()
            cols = [d[0] for d in (cur.description or [])]
            return QueryResult.model_validate(
                {"columns": cols, "rows": [list(r) for r in rows], "row_count": len(rows)}
            )

        target_branch = branch or self.config.default_branch
        data = self._request("POST", f"/v1/branches/{target_branch}/query", json=body, sql=effective_sql)
        return QueryResult.model_validate(data)

    async def aquery(
        self,
        sql: str,
        params: Optional[list[Any]] = None,
        *,
        branch: Optional[str] = None,
        as_of: Optional[Union[str, datetime]] = None,
        timeout_ms: Optional[int] = None,
    ) -> QueryResult:
        effective_sql, body = self._build_sql_body(sql, params, as_of=as_of, timeout_ms=timeout_ms)
        target_branch = branch or self.config.default_branch
        data = await self._arequest("POST", f"/v1/branches/{target_branch}/query", json=body, sql=effective_sql)
        return QueryResult.model_validate(data)

    def execute_result(
        self,
        sql: str,
        params: Optional[list[Any]] = None,
        *,
        branch: Optional[str] = None,
        timeout_ms: Optional[int] = None,
    ) -> ExecuteResult:
        """Execute DDL/DML statement via POST /v1/branches/{branch}/execute returning full ExecuteResult."""
        effective_sql, body = self._build_sql_body(sql, params, timeout_ms=timeout_ms)
        if not self._is_remote:
            cur = self._embedded_conn.cursor()
            cur.execute(effective_sql, params or ())
            self._embedded_conn.commit()
            return ExecuteResult(affected_rows=max(cur.rowcount, 0))

        target_branch = branch or self.config.default_branch
        data = self._request("POST", f"/v1/branches/{target_branch}/execute", json=body, sql=effective_sql)
        return ExecuteResult.model_validate(data)

    def execute(
        self,
        sql: str,
        params: Optional[list[Any]] = None,
        *,
        branch: Optional[str] = None,
        timeout_ms: Optional[int] = None,
    ) -> int:
        """Execute DDL/DML statement and return affected row count."""
        return self.execute_result(sql, params=params, branch=branch, timeout_ms=timeout_ms).affected_rows

    async def aexecute(
        self,
        sql: str,
        params: Optional[list[Any]] = None,
        *,
        branch: Optional[str] = None,
        timeout_ms: Optional[int] = None,
    ) -> int:
        effective_sql, body = self._build_sql_body(sql, params, timeout_ms=timeout_ms)
        target_branch = branch or self.config.default_branch
        data = await self._arequest("POST", f"/v1/branches/{target_branch}/execute", json=body, sql=effective_sql)
        return ExecuteResult.model_validate(data).affected_rows

    def query_database(
        self,
        database: str,
        sql: str,
        params: Optional[list[Any]] = None,
        *,
        as_of: Optional[Union[str, datetime]] = None,
        timeout_ms: Optional[int] = None,
    ) -> QueryResult:
        """Query a specific database via POST /v1/databases/{database}/query."""
        effective_sql, body = self._build_sql_body(sql, params, as_of=as_of, timeout_ms=timeout_ms)
        data = self._request("POST", f"/v1/databases/{database}/query", json=body, sql=effective_sql)
        return QueryResult.model_validate(data)

    def execute_database(
        self,
        database: str,
        sql: str,
        params: Optional[list[Any]] = None,
        *,
        timeout_ms: Optional[int] = None,
    ) -> ExecuteResult:
        """Execute a statement against a database via POST /v1/databases/{database}/execute."""
        effective_sql, body = self._build_sql_body(sql, params, timeout_ms=timeout_ms)
        data = self._request("POST", f"/v1/databases/{database}/execute", json=body, sql=effective_sql)
        return ExecuteResult.model_validate(data)

    def time_travel_query(
        self,
        sql: str,
        as_of: Union[str, datetime],
        params: Optional[list[Any]] = None,
        *,
        branch: Optional[str] = None,
    ) -> QueryResult:
        """Run a time-travel query using SQL AS OF TIMESTAMP injection."""
        return self.query(sql, params=params, branch=branch, as_of=as_of)

    # ------------------------------------------------------------------
    # Hrana v2 Pipelines / PostgREST / Auth BaaS
    # ------------------------------------------------------------------

    def pipeline_tx(self, branch: Optional[str] = None, *, auto_begin: bool = True) -> PipelineTx:
        """Open a stateful Hrana v2 transaction over POST /v2/pipeline."""
        return PipelineTx(
            self._get_client(),
            self._base_url,
            self._build_headers(),
            branch or self.config.default_branch,
            auto_begin=auto_begin,
        )

    def apipeline_tx(self, branch: Optional[str] = None, *, auto_begin: bool = True) -> AsyncPipelineTx:
        """Open an async stateful Hrana v2 transaction (note: client must already be connected)."""
        if self._async_client is None:
            timeout = httpx.Timeout(
                connect=self.config.connect_timeout,
                read=self.config.read_timeout,
                write=self.config.write_timeout,
                pool=self.config.connect_timeout,
            )
            self._async_client = httpx.AsyncClient(
                timeout=timeout,
                headers=self._build_headers(),
                transport=self.config.async_transport,
            )
        return AsyncPipelineTx(
            self._async_client,
            self._base_url,
            self._build_headers(),
            branch or self.config.default_branch,
            auto_begin=auto_begin,
        )

    def from_table(self, table: str) -> PostgRESTQueryBuilder:
        """Start a fluent PostgREST query against /rest/v1/{table}."""
        return PostgRESTQueryBuilder(
            self._get_client(),
            self._base_url,
            self._build_headers(baas=True),
            table,
        )

    def rpc(self, function_name: str, params: Optional[dict[str, Any]] = None) -> Any:
        """Invoke a stored function via POST /rest/v1/rpc/{function_name}."""
        return self._request(
            "POST",
            f"/rest/v1/rpc/{function_name}",
            json=params or {},
            headers=self._build_headers(baas=True),
        )

    @property
    def auth(self) -> AuthClient:
        """Access GoTrue-compatible /auth/v1 endpoints."""
        return AuthClient(self._get_client(), self._base_url, self._build_headers(baas=True))

    # ------------------------------------------------------------------
    # Branches (/v1/branches*)
    # ------------------------------------------------------------------

    def list_branches(self) -> list[BranchModel]:
        data = self._request("GET", "/v1/branches")
        items = data.get("branches") if isinstance(data, dict) else data
        return [BranchModel.model_validate(b) for b in (items or [])]

    def get_branch(self, name: str) -> BranchModel:
        data = self._request("GET", f"/v1/branches/{name}")
        return BranchModel.model_validate(data)

    def create_branch(
        self,
        name: str,
        *,
        from_branch: str = "main",
        snapshot_id: Optional[str] = None,
        options: Optional[dict[str, Any]] = None,
    ) -> BranchModel:
        payload: dict[str, Any] = {"name": name, "parent": from_branch}
        if snapshot_id is not None:
            payload["snapshot_id"] = snapshot_id
        if options is not None:
            payload["options"] = options
        data = self._request("POST", "/v1/branches", json=payload)
        return BranchModel.model_validate(data)

    def delete_branch(self, name: str) -> None:
        self._request("DELETE", f"/v1/branches/{name}")

    def merge_branch(self, source: str, *, target: str = "main", strategy: str = "auto") -> MergeResult:
        data = self._request(
            "POST",
            f"/v1/branches/{source}/merge",
            json={"target": target, "strategy": normalize_merge_strategy(strategy)},
        )
        return MergeResult.model_validate(data)

    def diff_branch(self, source: str, *, target: str = "main", table: Optional[str] = None) -> dict[str, Any]:
        params: dict[str, Any] = {"target": target}
        if table is not None:
            params["table"] = table
        return dict(self._request("GET", f"/v1/branches/{source}/diff", params=params))

    @contextmanager
    def branch(
        self,
        name: str,
        *,
        from_branch: str = "main",
        create_if_missing: bool = True,
        delete_on_exit: bool = False,
    ) -> Iterator[BranchContext]:
        if create_if_missing:
            try:
                self.get_branch(name)
            except NotFoundError:
                self.create_branch(name, from_branch=from_branch)
        ctx = BranchContext(self, Branch(self, name), delete_on_exit=delete_on_exit)
        try:
            yield ctx
        finally:
            if delete_on_exit:
                try:
                    self.delete_branch(name)
                except NotFoundError:
                    pass

    def branches(self, name: str) -> Branch:
        return Branch(self, name)

    # ------------------------------------------------------------------
    # Tables & Data (Nano v5 adapted paths /v1/{branch}/tables*)
    # ------------------------------------------------------------------

    def list_tables(self, branch: Optional[str] = None) -> list[TableInfo]:
        target_branch = branch or self.config.default_branch
        data = self._request("GET", f"/v1/{target_branch}/tables")
        items = data.get("tables") if isinstance(data, dict) else data
        return [TableInfo.model_validate(t) for t in (items or [])]

    def get_table_data(
        self,
        table: str,
        *,
        branch: Optional[str] = None,
        filter: Optional[str] = None,
        columns: Optional[str] = None,
        page: Optional[int] = None,
        limit: Optional[int] = None,
        as_of: Optional[Union[str, datetime]] = None,
        order_by: Optional[str] = None,
        include_total: Optional[bool] = None,
    ) -> TableDataPage:
        """GET /v1/{branch}/tables/{table}/data."""
        target_branch = branch or self.config.default_branch
        params: dict[str, Any] = {}
        if filter is not None:
            params["filter"] = filter
        if columns is not None:
            params["columns"] = columns
        if page is not None:
            params["page"] = page
        if limit is not None:
            params["limit"] = limit
        if as_of is not None:
            params["as_of"] = as_of.isoformat() if isinstance(as_of, datetime) else as_of
        if order_by is not None:
            params["order_by"] = order_by
        if include_total is not None:
            params["include_total"] = str(include_total).lower()
        data = self._request("GET", f"/v1/{target_branch}/tables/{table}/data", params=params or None)
        return TableDataPage.model_validate(data)

    def insert_table_rows(
        self,
        table: str,
        rows: list[dict[str, Any]],
        *,
        branch: Optional[str] = None,
        return_ids: bool = False,
    ) -> dict[str, Any]:
        """POST /v1/{branch}/tables/{table}/data."""
        target_branch = branch or self.config.default_branch
        return dict(
            self._request(
                "POST",
                f"/v1/{target_branch}/tables/{table}/data",
                json={"rows": rows, "return_ids": return_ids},
            )
        )

    def update_table_rows(
        self,
        table: str,
        values: dict[str, Any],
        *,
        filter: Optional[str] = None,
        branch: Optional[str] = None,
    ) -> dict[str, Any]:
        """PUT /v1/{branch}/tables/{table}/data."""
        target_branch = branch or self.config.default_branch
        payload: dict[str, Any] = {"values": values}
        if filter is not None:
            payload["filter"] = filter
        return dict(self._request("PUT", f"/v1/{target_branch}/tables/{table}/data", json=payload))

    def delete_table_rows(
        self,
        table: str,
        *,
        filter: Optional[str] = None,
        branch: Optional[str] = None,
    ) -> dict[str, Any]:
        """DELETE /v1/{branch}/tables/{table}/data."""
        target_branch = branch or self.config.default_branch
        payload: dict[str, Any] = {}
        if filter is not None:
            payload["filter"] = filter
        return dict(self._request("DELETE", f"/v1/{target_branch}/tables/{table}/data", json=payload))

    def get_table_schema(self, table: str, branch: Optional[str] = None) -> TableSchema:
        """Inspect table columns via /v1/{branch}/tables/{table}/data?limit=0 (or PRAGMA/information_schema)."""
        page = self.get_table_data(table, branch=branch, limit=0, include_total=True)
        cols = [
            ColumnDefinition(
                name=c.name,
                data_type=c.type,
                nullable=c.nullable,
                primary_key=c.primary_key,
            )
            for c in page.columns
        ]
        pks = [c.name for c in page.columns if c.primary_key]
        return TableSchema(
            name=table,
            columns=cols,
            primary_key=pks,
            row_count=page.pagination.total,
        )

    def create_table(
        self,
        name: str,
        columns: list[ColumnDefinition],
        *,
        branch: Optional[str] = None,
        if_not_exists: bool = True,
    ) -> None:
        """Create a table via POST /v1/{branch}/execute."""
        col_defs: list[str] = []
        for col in columns:
            parts = [_quote_ident(col.name), col.data_type]
            if col.primary_key:
                parts.append("PRIMARY KEY")
            if not col.nullable and not col.primary_key:
                parts.append("NOT NULL")
            if col.unique and not col.primary_key:
                parts.append("UNIQUE")
            if col.default is not None:
                parts.append(f"DEFAULT {col.default}")
            col_defs.append(" ".join(parts))
        ine = "IF NOT EXISTS " if if_not_exists else ""
        sql = f"CREATE TABLE {ine}{_quote_ident(name)} ({', '.join(col_defs)})"
        self.execute(sql, branch=branch)

    def drop_table(self, name: str, branch: Optional[str] = None, *, if_exists: bool = True) -> None:
        ie = "IF EXISTS " if if_exists else ""
        self.execute(f"DROP TABLE {ie}{_quote_ident(name)}", branch=branch)

    def insert(
        self,
        table: str,
        rows: list[dict[str, Any]],
        *,
        branch: Optional[str] = None,
    ) -> int:
        """Insert rows into a table using /v1/{branch}/tables/{table}/data."""
        if not rows:
            return 0
        resp = self.insert_table_rows(table, rows, branch=branch)
        return int(resp.get("inserted", len(rows)))

    # ------------------------------------------------------------------
    # Documents (/v1/documents*)
    # ------------------------------------------------------------------

    def create_document(
        self,
        content: str,
        *,
        title: Optional[str] = None,
        collection: Optional[str] = None,
        content_type: Optional[str] = None,
        metadata: Optional[dict[str, Any]] = None,
        chunk: bool = True,
    ) -> Document:
        payload: dict[str, Any] = {"content": content, "chunk": chunk}
        if title is not None:
            payload["title"] = title
        if collection is not None:
            payload["collection"] = collection
        if content_type is not None:
            payload["content_type"] = content_type
        if metadata is not None:
            payload["metadata"] = metadata
        return Document.model_validate(self._request("POST", "/v1/documents", json=payload))

    def batch_create_documents(self, documents: list[dict[str, Any]]) -> list[Document]:
        data = self._request("POST", "/v1/documents/batch", json={"documents": documents})
        items = data.get("documents") if isinstance(data, dict) else data
        return [Document.model_validate(d) for d in (items or [])]

    def list_documents(
        self,
        *,
        collection: Optional[str] = None,
        limit: int = 50,
        offset: int = 0,
    ) -> list[Document]:
        params: dict[str, Any] = {"limit": limit, "offset": offset}
        if collection is not None:
            params["collection"] = collection
        data = self._request("GET", "/v1/documents", params=params)
        return [Document.model_validate(d) for d in (data.get("documents") or [])]

    def get_document(self, document_id: str) -> Document:
        return Document.model_validate(self._request("GET", f"/v1/documents/{document_id}"))

    def update_document(self, document_id: str, updates: dict[str, Any]) -> Document:
        return Document.model_validate(self._request("PUT", f"/v1/documents/{document_id}", json=updates))

    def delete_document(self, document_id: str) -> None:
        self._request("DELETE", f"/v1/documents/{document_id}")

    def search_documents(
        self,
        query: str,
        *,
        search_type: str = "hybrid",
        limit: int = 10,
        collection: Optional[str] = None,
        filter: Optional[dict[str, Any]] = None,
        include_content: bool = True,
        include_chunks: bool = True,
        highlight: bool = False,
        alpha: Optional[float] = None,
    ) -> list[DocumentSearchResult]:
        payload: dict[str, Any] = {
            "query": query,
            "search_type": search_type,
            "limit": limit,
            "include_content": include_content,
            "include_chunks": include_chunks,
            "highlight": highlight,
        }
        if collection is not None:
            payload["collection"] = collection
        if filter is not None:
            payload["filter"] = filter
        if alpha is not None:
            payload["alpha"] = alpha
        data = self._request("POST", "/v1/documents/search", json=payload)
        return [DocumentSearchResult.model_validate(r) for r in (data.get("results") or [])]

    def get_document_chunks(self, document_id: str) -> list[DocumentChunk]:
        data = self._request("GET", f"/v1/documents/{document_id}/chunks")
        items = data.get("chunks") if isinstance(data, dict) else data
        return [DocumentChunk.model_validate(c) for c in (items or [])]

    def rechunk_document(self, document_id: str, *, chunk_size: Optional[int] = None, overlap: Optional[int] = None) -> list[DocumentChunk]:
        payload: dict[str, Any] = {}
        if chunk_size is not None:
            payload["chunk_size"] = chunk_size
        if overlap is not None:
            payload["overlap"] = overlap
        data = self._request("POST", f"/v1/documents/{document_id}/chunk", json=payload)
        items = data.get("chunks") if isinstance(data, dict) else data
        return [DocumentChunk.model_validate(c) for c in (items or [])]

    def similar_documents(self, document_id: str, *, limit: int = 10) -> list[DocumentSearchResult]:
        data = self._request("POST", f"/v1/documents/{document_id}/similar", json={"limit": limit})
        return [DocumentSearchResult.model_validate(r) for r in (data.get("results") or [])]

    # ------------------------------------------------------------------
    # Chat / Embeddings / NLQuery (/v1/chat/*)
    # ------------------------------------------------------------------

    def chat_completions(
        self,
        messages: list[dict[str, str]],
        *,
        model: Optional[str] = None,
        temperature: Optional[float] = None,
        max_tokens: Optional[int] = None,
        rag: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {"messages": messages}
        if model is not None:
            payload["model"] = model
        if temperature is not None:
            payload["temperature"] = temperature
        if max_tokens is not None:
            payload["max_tokens"] = max_tokens
        if rag is not None:
            payload["rag"] = rag
        return dict(self._request("POST", "/v1/chat/completions", json=payload))

    def create_embeddings(self, input_texts: Union[str, list[str]], *, model: Optional[str] = None) -> dict[str, Any]:
        payload: dict[str, Any] = {"input": input_texts}
        if model is not None:
            payload["model"] = model
        return dict(self._request("POST", "/v1/chat/embeddings", json=payload))

    def list_chat_models(self) -> dict[str, Any]:
        return dict(self._request("GET", "/v1/chat/models"))

    def nl_query(
        self,
        question: str,
        *,
        branch: Optional[str] = None,
        execute: bool = True,
        model: Optional[str] = None,
    ) -> dict[str, Any]:
        """Translate natural language to SQL using table schema + /v1/chat/completions and optionally execute."""
        target_branch = branch or self.config.default_branch
        tables = self.list_tables(branch=target_branch)
        table_summary = ", ".join(f"{t.name}({t.column_count} cols)" for t in tables) or "no tables"
        chat = self.chat_completions(
            [
                {
                    "role": "system",
                    "content": (
                        "Translate the user question into a single read-only SQL SELECT query for HeliosDB. "
                        "Return only raw SQL without markdown fences."
                    ),
                },
                {
                    "role": "user",
                    "content": f"Available tables on branch '{target_branch}': {table_summary}\nQuestion: {question}",
                },
            ],
            model=model,
            temperature=0.0,
        )
        choices = chat.get("choices") or []
        sql_text = ""
        if choices:
            msg = choices[0].get("message") or {}
            sql_text = str(msg.get("content") or "").strip()
        sql_text = re.sub(r"^```(?:sql)?\s*|\s*```$", "", sql_text, flags=re.IGNORECASE | re.MULTILINE).strip()
        out: dict[str, Any] = {"sql": sql_text, "branch": target_branch, "chat_response": chat}
        if execute and sql_text:
            out["result"] = self.query(sql_text, branch=target_branch)
        return out

    # ------------------------------------------------------------------
    # Schema Inference (/v1/schema/*)
    # ------------------------------------------------------------------

    def infer_schema(
        self,
        data: list[dict[str, Any]],
        table_name: str = "inferred",
        *,
        options: Optional[dict[str, Any]] = None,
    ) -> InferredSchema:
        payload: dict[str, Any] = {"samples": data, "table_name": table_name}
        if options is not None:
            payload["options"] = options
        return InferredSchema.model_validate(self._request("POST", "/v1/schema/infer", json=payload))

    def infer_schema_batch(
        self,
        tables: list[dict[str, Any]],
        *,
        detect_relationships: bool = True,
        options: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {"tables": tables, "detect_relationships": detect_relationships}
        if options is not None:
            payload["options"] = options
        return dict(self._request("POST", "/v1/schema/infer/batch", json=payload))

    def compare_schemas(
        self,
        source: Any,
        target: Any,
        *,
        generate_migration: bool = True,
    ) -> SchemaDiff:
        data = self._request(
            "POST",
            "/v1/schema/compare",
            json={"source": source, "target": target, "generate_migration": generate_migration},
        )
        return SchemaDiff.model_validate(data)

    def validate_ddl(self, ddl: str, *, rules: Optional[list[str]] = None) -> dict[str, Any]:
        payload: dict[str, Any] = {"ddl": ddl}
        if rules is not None:
            payload["rules"] = rules
        return dict(self._request("POST", "/v1/schema/validate", json=payload))

    # ------------------------------------------------------------------
    # Query Cancellation & Inspection (/v1/queries*)
    # ------------------------------------------------------------------

    def list_active_queries(self) -> list[ActiveQuery]:
        data = self._request("GET", "/v1/queries")
        items = data.get("queries") if isinstance(data, dict) else data
        return [ActiveQuery.model_validate(q) for q in (items or [])]

    def query_stats(self) -> dict[str, Any]:
        return dict(self._request("GET", "/v1/queries/stats"))

    def get_active_query(self, query_id: str) -> ActiveQuery:
        return ActiveQuery.model_validate(self._request("GET", f"/v1/queries/{query_id}"))

    def cancel_query(self, query_id: str) -> dict[str, Any]:
        return dict(self._request("POST", f"/v1/queries/{query_id}/cancel"))

    def cancel_session_queries(self, session_id: str) -> dict[str, Any]:
        return dict(self._request("POST", "/v1/queries/cancel-session", json={"session_id": session_id}))

    def cancel_timed_out_queries(self) -> dict[str, Any]:
        return dict(self._request("POST", "/v1/queries/cancel-timed-out"))

    # ------------------------------------------------------------------
    # Sub-managers
    # ------------------------------------------------------------------

    def vector_store(
        self,
        name: str,
        *,
        dimension: int = 1536,
        metric: str = "cosine",
        index_type: str = "hnsw",
        embedding_provider: Optional[Any] = None,
        create_if_missing: bool = True,
    ) -> VectorStore:
        return VectorStore(
            self,
            name,
            dimension=dimension,
            metric=metric,
            index_type=index_type,
            embedding_provider=embedding_provider,
            create_if_missing=create_if_missing,
        )

    def agent_memory(self, session_id: str) -> AgentMemory:
        return AgentMemory(self, session_id)


AsyncHeliosDB = HeliosDB
