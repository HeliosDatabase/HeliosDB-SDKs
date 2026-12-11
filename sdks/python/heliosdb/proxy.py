"""HeliosDB Proxy v3.3.2 SQL HTTP (:9093), Admin (:9090), HintBuilder, and PG DSN helpers."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Optional, Sequence, Union
from urllib.parse import urlencode

import httpx

from heliosdb.exceptions import (
    AuthenticationError,
    ConnectionError,
    HeliosDBError,
    NotFoundError,
    QueryError,
    ValidationError,
)


def _raise_proxy_error(resp: httpx.Response) -> None:
    if resp.status_code < 400:
        return
    try:
        payload = resp.json()
        msg = payload.get("error") or payload.get("message") or resp.text
        code = payload.get("code")
    except Exception:
        msg = resp.text or f"HTTP {resp.status_code}"
        code = None
    if resp.status_code in (401, 403):
        raise AuthenticationError(str(msg), status_code=resp.status_code, code=code)
    if resp.status_code == 404:
        raise NotFoundError(str(msg), status_code=404, code=code)
    if resp.status_code == 400:
        raise ValidationError(str(msg), status_code=400, code=code)
    raise QueryError(str(msg), status_code=resp.status_code, code=code)


@dataclass
class ProxySQLResult:
    """Result from HeliosDB Proxy POST /sql endpoint (Neon JSON + causal headers)."""

    command: str = ""
    fields: list[dict[str, Any]] = field(default_factory=list)
    columns: list[str] = field(default_factory=list)
    rows: list[Any] = field(default_factory=list)
    row_count: int = 0
    rows_affected: int = 0
    execution_time_ms: float = 0.0
    served_by: Optional[str] = None
    shard_id: Optional[str] = None
    resume_token: Optional[str] = None
    commit_lsn: Optional[str] = None
    cache_status: Optional[str] = None
    raw: dict[str, Any] = field(default_factory=dict)

    def to_dicts(self) -> list[dict[str, Any]]:
        """Return rows as dictionaries keyed by column name."""
        if not self.rows:
            return []
        if isinstance(self.rows[0], dict):
            return [dict(r) for r in self.rows]
        return [dict(zip(self.columns, r)) for r in self.rows]


def _parse_proxy_sql_result(
    payload: dict[str, Any],
    resume_token: Optional[str],
    *,
    commit_lsn: Optional[str] = None,
    cache_status: Optional[str] = None,
) -> ProxySQLResult:
    if payload.get("error"):
        raise QueryError(str(payload["error"]), details=payload)

    fields_raw = payload.get("fields") or []
    fields = [dict(f) if isinstance(f, dict) else {"name": str(f)} for f in fields_raw]
    rows = payload.get("rows") or []

    cols_raw = payload.get("columns") or []
    columns: list[str] = []
    if fields:
        columns = [str(f.get("name", "")) for f in fields]
    elif cols_raw:
        for col in cols_raw:
            columns.append(str(col.get("name", "")) if isinstance(col, dict) else str(col))
    elif rows and isinstance(rows[0], dict):
        columns = list(rows[0].keys())

    row_count = int(payload.get("rowCount", payload.get("row_count", len(rows))))
    rows_affected = int(payload.get("rows_affected", payload.get("rowCount", 0)))
    return ProxySQLResult(
        command=str(payload.get("command") or ""),
        fields=fields,
        columns=columns,
        rows=rows,
        row_count=row_count,
        rows_affected=rows_affected,
        execution_time_ms=float(payload.get("execution_time_ms", 0.0)),
        served_by=payload.get("served_by"),
        shard_id=payload.get("shard_id"),
        resume_token=resume_token or payload.get("resume_token"),
        commit_lsn=commit_lsn,
        cache_status=cache_status,
        raw=payload,
    )


class HeliosHintBuilder:
    """Builds Proxy v3.3.2 SQL routing and cache comment hints (/*helios:k=v,...*/)."""

    def __init__(self) -> None:
        self._directives: list[tuple[str, str]] = []

    def route(self, target: str = "primary") -> "HeliosHintBuilder":
        self._directives.append(("route", target))
        return self

    def read(self, target: str = "standby") -> "HeliosHintBuilder":
        self._directives.append(("route", target))
        return self

    def cache(self, mode: str = "semantic") -> "HeliosHintBuilder":
        self._directives.append(("cache", mode))
        return self

    def cache_ttl(self, ttl: Union[int, str]) -> "HeliosHintBuilder":
        self._directives.append(("cache_ttl", str(ttl)))
        return self

    def branch(self, name: str) -> "HeliosHintBuilder":
        self._directives.append(("branch", name))
        return self

    def min_lsn(self, lsn: str) -> "HeliosHintBuilder":
        self._directives.append(("min_lsn", lsn))
        return self

    def resume_token(self, token: str) -> "HeliosHintBuilder":
        self._directives.append(("resume_token", token))
        return self

    def priority(self, prio: str) -> "HeliosHintBuilder":
        self._directives.append(("priority", prio))
        return self

    def consistency(self, level: str = "session") -> "HeliosHintBuilder":
        self._directives.append(("consistency", level))
        return self

    def tenant(self, tenant_id: str) -> "HeliosHintBuilder":
        self._directives.append(("tenant", tenant_id))
        return self

    def shard(self, shard_id: str) -> "HeliosHintBuilder":
        self._directives.append(("shard", shard_id))
        return self

    def shard_key(self, key: Any) -> "HeliosHintBuilder":
        self._directives.append(("shard_key", str(key)))
        return self

    def timeout_ms(self, ms: int) -> "HeliosHintBuilder":
        self._directives.append(("timeout_ms", str(ms)))
        return self

    def custom(self, key: str, value: Any) -> "HeliosHintBuilder":
        self._directives.append((key, str(value)))
        return self

    def build_comment(self) -> str:
        """Render the /*helios:...*/ prefix without trailing SQL."""
        if not self._directives:
            return ""
        joined = ",".join(f"{k}={v}" for k, v in self._directives)
        return f"/*helios:{joined}*/"

    def apply(self, sql: str) -> str:
        """Prepend the hint comment to a SQL statement."""
        comment = self.build_comment()
        return f"{comment} {sql}" if comment else sql


def build_proxy_dsn(
    host: str = "127.0.0.1",
    port: int = 6432,
    *,
    user: str = "helios",
    password: Optional[str] = None,
    database: str = "heliosdb",
    branch: Optional[str] = None,
    tenant: Optional[str] = None,
    consistency: Optional[str] = None,
    min_lsn: Optional[str] = None,
    resume_token: Optional[str] = None,
    priority: Optional[str] = None,
    agent_id: Optional[str] = None,
    model_id: Optional[str] = None,
    sslmode: Optional[str] = None,
    application_name: Optional[str] = None,
    extra_params: Optional[dict[str, str]] = None,
) -> str:
    """Construct a PostgreSQL wire DSN URI targeting HeliosDB-Proxy (<db>@<branch> and helios.* GUCs)."""
    db_name = f"{database}@{branch}" if branch and "@" not in database else database
    auth = user if password is None else f"{user}:{password}"
    base = f"postgresql://{auth}@{host}:{port}/{db_name}"
    params: dict[str, str] = {}
    guc_opts: list[str] = []
    for key, val in (
        ("tenant", tenant),
        ("consistency", consistency),
        ("min_lsn", min_lsn),
        ("resume_token", resume_token),
        ("priority", priority),
        ("agent_id", agent_id),
        ("model_id", model_id),
    ):
        if val:
            guc_opts.append(f"-c helios.{key}={val}")
    if sslmode:
        params["sslmode"] = sslmode
    if application_name:
        params["application_name"] = application_name
    if extra_params:
        extra_copy = dict(extra_params)
        if "options" in extra_copy and guc_opts:
            extra_copy["options"] = f"{' '.join(guc_opts)} {extra_copy['options']}"
        elif guc_opts:
            params["options"] = " ".join(guc_opts)
        params.update(extra_copy)
    elif guc_opts:
        params["options"] = " ".join(guc_opts)
    return f"{base}?{urlencode(params)}" if params else base


def _build_proxy_headers(
    *,
    api_key: Optional[str],
    bearer_token: Optional[str],
    tenant_header: str,
    tenant: Optional[str],
    read_consistency: Optional[str],
    role: Optional[str],
    array_mode: bool,
    resume_token: Optional[str],
    min_lsn: Optional[str],
) -> dict[str, str]:
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": "heliosdb-python/4.0.0",
    }
    if api_key:
        headers["X-API-Key"] = api_key
    if bearer_token:
        headers["Authorization"] = f"Bearer {bearer_token}"
    if role:
        headers["X-Helios-Role"] = role
    if tenant:
        headers[tenant_header] = tenant
    if read_consistency:
        headers["X-Helios-Read-Consistency"] = read_consistency
    if array_mode:
        headers["Neon-Array-Mode"] = "true"
    if resume_token:
        headers["X-Helios-Resume-Token"] = resume_token
    elif min_lsn:
        headers["X-Helios-Min-LSN"] = min_lsn
    return headers


def _extract_causal_headers(headers: httpx.Headers) -> tuple[Optional[str], Optional[str], Optional[str]]:
    token = headers.get("X-Helios-Resume-Token") or headers.get("x-helios-resume-token")
    lsn = headers.get("X-Helios-Commit-LSN") or headers.get("x-helios-commit-lsn")
    cache = headers.get("X-Helios-Cache") or headers.get("x-helios-cache")
    return token, lsn, cache


class ProxySQLClient:
    """Synchronous HTTP SQL client for HeliosDB-Proxy (:9093/sql) with causal RYW tracking."""

    def __init__(
        self,
        base_url: str = "http://127.0.0.1:9093",
        *,
        tenant_id: Optional[str] = None,
        tenant_header: str = "X-Tenant-Id",
        read_consistency: Optional[str] = None,
        role: Optional[str] = None,
        array_mode: bool = False,
        api_key: Optional[str] = None,
        bearer_token: Optional[str] = None,
        timeout: float = 30.0,
        client: Optional[httpx.Client] = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.tenant_id = tenant_id
        self.tenant_header = tenant_header or "X-Tenant-Id"
        self.read_consistency = read_consistency
        self.role = role
        self.array_mode = array_mode
        self.api_key = api_key
        self.bearer_token = bearer_token
        self.resume_token: Optional[str] = None
        self.min_lsn: Optional[str] = None
        self.last_cache_status: Optional[str] = None
        self._owns_client = client is None
        self._http = client or httpx.Client(timeout=timeout)

    def close(self) -> None:
        if self._owns_client:
            self._http.close()

    def __enter__(self) -> "ProxySQLClient":
        return self

    def __exit__(self, *args: Any) -> None:
        self.close()

    def _headers(
        self,
        *,
        tenant_id: Optional[str] = None,
        read_consistency: Optional[str] = None,
        resume_token: Optional[str] = None,
        min_lsn: Optional[str] = None,
    ) -> dict[str, str]:
        return _build_proxy_headers(
            api_key=self.api_key,
            bearer_token=self.bearer_token,
            tenant_header=self.tenant_header,
            tenant=tenant_id or self.tenant_id,
            read_consistency=read_consistency or self.read_consistency,
            role=self.role,
            array_mode=self.array_mode,
            resume_token=resume_token if resume_token is not None else self.resume_token,
            min_lsn=min_lsn if min_lsn is not None else self.min_lsn,
        )

    def execute(
        self,
        sql: str,
        params: Optional[Sequence[Any]] = None,
        *,
        tenant_id: Optional[str] = None,
        read_consistency: Optional[str] = None,
        resume_token: Optional[str] = None,
        hint: Optional[HeliosHintBuilder] = None,
    ) -> ProxySQLResult:
        """Execute SQL via POST /sql and record returned causal/cache headers."""
        final_sql = hint.apply(sql) if hint is not None else sql
        body: dict[str, Any] = {"query": final_sql}
        if params:
            body["params"] = list(params)
        resp = self._http.post(
            f"{self.base_url}/sql",
            headers=self._headers(
                tenant_id=tenant_id,
                read_consistency=read_consistency,
                resume_token=resume_token,
            ),
            json=body,
        )
        _raise_proxy_error(resp)
        returned_token, commit_lsn, cache_status = _extract_causal_headers(resp.headers)
        if returned_token:
            self.resume_token = returned_token
        if commit_lsn:
            self.min_lsn = commit_lsn
        if cache_status:
            self.last_cache_status = cache_status
        return _parse_proxy_sql_result(
            resp.json(),
            returned_token,
            commit_lsn=commit_lsn,
            cache_status=cache_status,
        )

    def batch(
        self,
        statements: Sequence[tuple[str, Optional[Sequence[Any]]]],
        *,
        tenant_id: Optional[str] = None,
        transactional: bool = True,
    ) -> dict[str, Any]:
        """Execute a sequence of statements sequentially via POST /sql."""
        del transactional
        results = [
            self.execute(sql, params, tenant_id=tenant_id)
            for sql, params in statements
        ]
        return {"results": [r.raw for r in results]}


class AsyncProxySQLClient:
    """Asynchronous HTTP SQL client for HeliosDB-Proxy (:9093/sql)."""

    def __init__(
        self,
        base_url: str = "http://127.0.0.1:9093",
        *,
        tenant_id: Optional[str] = None,
        tenant_header: str = "X-Tenant-Id",
        read_consistency: Optional[str] = None,
        role: Optional[str] = None,
        array_mode: bool = False,
        api_key: Optional[str] = None,
        bearer_token: Optional[str] = None,
        timeout: float = 30.0,
        client: Optional[httpx.AsyncClient] = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.tenant_id = tenant_id
        self.tenant_header = tenant_header or "X-Tenant-Id"
        self.read_consistency = read_consistency
        self.role = role
        self.array_mode = array_mode
        self.api_key = api_key
        self.bearer_token = bearer_token
        self.resume_token: Optional[str] = None
        self.min_lsn: Optional[str] = None
        self.last_cache_status: Optional[str] = None
        self._owns_client = client is None
        self._http = client or httpx.AsyncClient(timeout=timeout)

    async def aclose(self) -> None:
        if self._owns_client:
            await self._http.aclose()

    async def __aenter__(self) -> "AsyncProxySQLClient":
        return self

    async def __aexit__(self, *args: Any) -> None:
        await self.aclose()

    async def execute(
        self,
        sql: str,
        params: Optional[Sequence[Any]] = None,
        *,
        tenant_id: Optional[str] = None,
        read_consistency: Optional[str] = None,
        resume_token: Optional[str] = None,
        hint: Optional[HeliosHintBuilder] = None,
    ) -> ProxySQLResult:
        final_sql = hint.apply(sql) if hint is not None else sql
        headers = _build_proxy_headers(
            api_key=self.api_key,
            bearer_token=self.bearer_token,
            tenant_header=self.tenant_header,
            tenant=tenant_id or self.tenant_id,
            read_consistency=read_consistency or self.read_consistency,
            role=self.role,
            array_mode=self.array_mode,
            resume_token=resume_token if resume_token is not None else self.resume_token,
            min_lsn=self.min_lsn,
        )
        body: dict[str, Any] = {"query": final_sql}
        if params:
            body["params"] = list(params)
        resp = await self._http.post(f"{self.base_url}/sql", headers=headers, json=body)
        _raise_proxy_error(resp)
        returned_token, commit_lsn, cache_status = _extract_causal_headers(resp.headers)
        if returned_token:
            self.resume_token = returned_token
        if commit_lsn:
            self.min_lsn = commit_lsn
        if cache_status:
            self.last_cache_status = cache_status
        return _parse_proxy_sql_result(
            resp.json(),
            returned_token,
            commit_lsn=commit_lsn,
            cache_status=cache_status,
        )


class ProxyAdminClient:
    """Admin & Observability client for HeliosDB-Proxy (:9090)."""

    def __init__(
        self,
        base_url: str = "http://127.0.0.1:9090",
        *,
        admin_token: Optional[str] = None,
        timeout: float = 15.0,
        client: Optional[httpx.Client] = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.admin_token = admin_token
        self._owns_client = client is None
        self._http = client or httpx.Client(timeout=timeout)

    def close(self) -> None:
        if self._owns_client:
            self._http.close()

    def __enter__(self) -> "ProxyAdminClient":
        return self

    def __exit__(self, *args: Any) -> None:
        self.close()

    def _headers(self) -> dict[str, str]:
        headers = {"Accept": "application/json", "User-Agent": "heliosdb-python/4.0.0"}
        if self.admin_token:
            headers["Authorization"] = f"Bearer {self.admin_token}"
        return headers

    def _get_json(self, path: str) -> Any:
        try:
            resp = self._http.get(f"{self.base_url}{path}", headers=self._headers())
        except httpx.HTTPError as exc:
            raise ConnectionError(f"Failed to contact Proxy admin at {self.base_url}: {exc}") from exc
        _raise_proxy_error(resp)
        return resp.json() if resp.content else {}

    def _post_json(self, path: str, payload: dict[str, Any]) -> Any:
        try:
            resp = self._http.post(
                f"{self.base_url}{path}",
                headers={**self._headers(), "Content-Type": "application/json"},
                json=payload,
            )
        except httpx.HTTPError as exc:
            raise ConnectionError(f"Failed to contact Proxy admin at {self.base_url}: {exc}") from exc
        _raise_proxy_error(resp)
        return resp.json() if resp.content else {}

    def health(self) -> dict[str, Any]:
        return self._get_json("/health")

    def health_ready(self) -> dict[str, Any]:
        return self._get_json("/health/ready")

    def health_live(self) -> dict[str, Any]:
        return self._get_json("/health/live")

    def stats(self) -> dict[str, Any]:
        return self._get_json("/api/stats")

    def status(self) -> dict[str, Any]:
        return self.stats()

    def metrics(self) -> dict[str, Any]:
        return self._get_json("/metrics")

    def metrics_json(self) -> dict[str, Any]:
        return self.metrics()

    def db_vitals(self) -> dict[str, Any]:
        return self._get_json("/api/db/vitals")

    def vitals(self) -> dict[str, Any]:
        return self.db_vitals()

    def topology(self) -> dict[str, Any]:
        return self._get_json("/topology")

    def sharding_status(self) -> Any:
        return self._get_json("/api/sharding/status")

    def shards(self) -> Any:
        return self.sharding_status()

    def sharding_skew(self) -> Any:
        return self._get_json("/api/sharding/skew")

    def sharding_advisor(self) -> Any:
        return self._get_json("/api/sharding/advisor")

    def explain_route(self, payload: dict[str, Any]) -> Any:
        return self._post_json("/api/route/explain", payload)

    def plugins(self) -> Any:
        return self._get_json("/plugins")

    def execute_sql(self, query: str) -> Any:
        return self._post_json("/api/sql", {"query": query})
