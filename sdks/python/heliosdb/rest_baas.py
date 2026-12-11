"""PostgREST (/rest/v1/*) and Auth (/auth/v1/*) BaaS clients for HeliosDB Nano."""

from __future__ import annotations

from typing import Any, Optional, Union
from urllib.parse import urlencode

import httpx

from heliosdb.exceptions import (
    AuthenticationError,
    HeliosDBError,
    NotFoundError,
    QueryError,
    ValidationError,
)


def _raise_for_baas_error(response: httpx.Response) -> None:
    if response.status_code < 400:
        return
    try:
        payload = response.json()
        msg = payload.get("message") or payload.get("error_description") or payload.get("error") or response.text
        details = payload if isinstance(payload, dict) else {"body": payload}
    except Exception:
        msg = response.text or f"HTTP {response.status_code}"
        details = {}

    if response.status_code in (401, 403):
        raise AuthenticationError(str(msg), status_code=response.status_code, details=details)
    if response.status_code == 404:
        raise NotFoundError(str(msg), status_code=404, details=details)
    if response.status_code == 400:
        raise ValidationError(str(msg), status_code=400, details=details)
    raise QueryError(str(msg), status_code=response.status_code, details=details)


def _format_in_value(values: list[Any]) -> str:
    formatted: list[str] = []
    for item in values:
        if isinstance(item, bool):
            formatted.append("true" if item else "false")
        elif isinstance(item, (int, float)):
            formatted.append(str(item))
        else:
            s = str(item).replace('"', '\\"')
            formatted.append(f'"{s}"' if ("," in s or " " in s or "(" in s or ")" in s) else s)
    return f"({','.join(formatted)})"


class PostgRESTQueryBuilder:
    """Fluent Supabase/PostgREST query builder targeting /rest/v1/{table}."""

    def __init__(
        self,
        http: httpx.Client,
        base_url: str,
        headers: dict[str, str],
        table: str,
    ) -> None:
        self._http = http
        self._base_url = base_url.rstrip("/")
        self._headers = dict(headers)
        self._table = table
        self._method = "GET"
        self._select_cols = "*"
        self._body: Any = None
        self._filters: list[tuple[str, str]] = []
        self._orders: list[str] = []
        self._limit: Optional[int] = None
        self._offset: Optional[int] = None
        self._prefer: list[str] = []
        self._single = False

    def select(self, columns: str = "*") -> "PostgRESTQueryBuilder":
        self._method = "GET"
        self._select_cols = columns
        return self

    def insert(
        self,
        rows: Union[dict[str, Any], list[dict[str, Any]]],
        *,
        returning: str = "representation",
    ) -> "PostgRESTQueryBuilder":
        self._method = "POST"
        self._body = rows
        self._prefer.append(f"return={returning}")
        return self

    def upsert(
        self,
        rows: Union[dict[str, Any], list[dict[str, Any]]],
        *,
        on_conflict: Optional[str] = None,
        ignore_duplicates: bool = False,
        returning: str = "representation",
    ) -> "PostgRESTQueryBuilder":
        self._method = "POST"
        self._body = rows
        resolution = "ignore-duplicates" if ignore_duplicates else "merge-duplicates"
        self._prefer.append(f"resolution={resolution}")
        self._prefer.append(f"return={returning}")
        if on_conflict:
            self._filters.append(("on_conflict", on_conflict))
        return self

    def update(
        self,
        values: dict[str, Any],
        *,
        returning: str = "representation",
    ) -> "PostgRESTQueryBuilder":
        self._method = "PATCH"
        self._body = values
        self._prefer.append(f"return={returning}")
        return self

    def delete(self, *, returning: str = "representation") -> "PostgRESTQueryBuilder":
        self._method = "DELETE"
        self._prefer.append(f"return={returning}")
        return self

    def eq(self, column: str, value: Any) -> "PostgRESTQueryBuilder":
        self._filters.append((column, f"eq.{value}"))
        return self

    def neq(self, column: str, value: Any) -> "PostgRESTQueryBuilder":
        self._filters.append((column, f"neq.{value}"))
        return self

    def gt(self, column: str, value: Any) -> "PostgRESTQueryBuilder":
        self._filters.append((column, f"gt.{value}"))
        return self

    def gte(self, column: str, value: Any) -> "PostgRESTQueryBuilder":
        self._filters.append((column, f"gte.{value}"))
        return self

    def lt(self, column: str, value: Any) -> "PostgRESTQueryBuilder":
        self._filters.append((column, f"lt.{value}"))
        return self

    def lte(self, column: str, value: Any) -> "PostgRESTQueryBuilder":
        self._filters.append((column, f"lte.{value}"))
        return self

    def like(self, column: str, pattern: str) -> "PostgRESTQueryBuilder":
        self._filters.append((column, f"like.{pattern}"))
        return self

    def ilike(self, column: str, pattern: str) -> "PostgRESTQueryBuilder":
        self._filters.append((column, f"ilike.{pattern}"))
        return self

    def is_(self, column: str, value: Optional[bool]) -> "PostgRESTQueryBuilder":
        encoded = "null" if value is None else ("true" if value else "false")
        self._filters.append((column, f"is.{encoded}"))
        return self

    def in_(self, column: str, values: list[Any]) -> "PostgRESTQueryBuilder":
        self._filters.append((column, f"in.{_format_in_value(values)}"))
        return self

    def order(self, column: str, *, ascending: bool = True, nulls_first: Optional[bool] = None) -> "PostgRESTQueryBuilder":
        part = f"{column}.{'asc' if ascending else 'desc'}"
        if nulls_first is True:
            part += ".nullsfirst"
        elif nulls_first is False:
            part += ".nullslast"
        self._orders.append(part)
        return self

    def limit(self, count: int) -> "PostgRESTQueryBuilder":
        self._limit = count
        return self

    def offset(self, count: int) -> "PostgRESTQueryBuilder":
        self._offset = count
        return self

    def single(self) -> "PostgRESTQueryBuilder":
        self._single = True
        self._limit = 1
        return self

    def _build_query_params(self) -> list[tuple[str, str]]:
        params: list[tuple[str, str]] = []
        if self._method == "GET" and self._select_cols:
            params.append(("select", self._select_cols))
        params.extend(self._filters)
        if self._orders:
            params.append(("order", ",".join(self._orders)))
        if self._limit is not None:
            params.append(("limit", str(self._limit)))
        if self._offset is not None:
            params.append(("offset", str(self._offset)))
        return params

    def execute(self) -> Any:
        """Execute the built PostgREST request."""
        headers = dict(self._headers)
        if self._prefer:
            headers["Prefer"] = ", ".join(self._prefer)
        if self._single:
            headers["Accept"] = "application/vnd.pgrst.object+json"

        url = f"{self._base_url}/rest/v1/{self._table}"
        params = self._build_query_params()
        if params:
            url = f"{url}?{urlencode(params)}"

        resp = self._http.request(
            self._method,
            url,
            headers=headers,
            json=self._body if self._body is not None else None,
        )
        _raise_for_baas_error(resp)
        if not resp.content:
            return None if self._single else []
        return resp.json()


class AuthClient:
    """GoTrue-compatible /auth/v1 client for HeliosDB Nano."""

    def __init__(self, http: httpx.Client, base_url: str, headers: dict[str, str]) -> None:
        self._http = http
        self._base_url = base_url.rstrip("/")
        self._headers = dict(headers)

    def _post(self, path: str, body: dict[str, Any], *, bearer: Optional[str] = None) -> dict[str, Any]:
        headers = dict(self._headers)
        if bearer:
            headers["Authorization"] = f"Bearer {bearer}"
        resp = self._http.post(f"{self._base_url}{path}", headers=headers, json=body)
        _raise_for_baas_error(resp)
        return resp.json() if resp.content else {}

    def sign_up(
        self,
        email: str,
        password: str,
        *,
        data: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        """POST /auth/v1/signup."""
        payload: dict[str, Any] = {"email": email, "password": password}
        if data is not None:
            payload["data"] = data
        return self._post("/auth/v1/signup", payload)

    def sign_in_with_password(self, email: str, password: str) -> dict[str, Any]:
        """POST /auth/v1/token?grant_type=password."""
        return self._post(
            "/auth/v1/token?grant_type=password",
            {"email": email, "password": password},
        )

    def refresh_session(self, refresh_token: str, *, use_legacy_endpoint: bool = False) -> dict[str, Any]:
        """POST /auth/v1/refresh (or ?grant_type=refresh_token)."""
        path = "/auth/v1/token?grant_type=refresh_token" if use_legacy_endpoint else "/auth/v1/refresh"
        return self._post(path, {"refresh_token": refresh_token})

    def get_user(self, access_token: Optional[str] = None) -> dict[str, Any]:
        """GET /auth/v1/user."""
        headers = dict(self._headers)
        if access_token:
            headers["Authorization"] = f"Bearer {access_token}"
        resp = self._http.get(f"{self._base_url}/auth/v1/user", headers=headers)
        _raise_for_baas_error(resp)
        return resp.json() if resp.content else {}

    def sign_out(self, refresh_token: str, *, access_token: Optional[str] = None) -> None:
        """POST /auth/v1/logout sending required refresh_token payload."""
        if not refresh_token:
            raise HeliosDBError("refresh_token is required for /auth/v1/logout")
        self._post("/auth/v1/logout", {"refresh_token": refresh_token}, bearer=access_token)
