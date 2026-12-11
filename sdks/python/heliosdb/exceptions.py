"""HeliosDB exception hierarchy."""

from __future__ import annotations

from typing import Any, Optional


class HeliosDBError(Exception):
    """Base exception for all HeliosDB errors."""

    def __init__(
        self,
        message: str,
        *,
        status_code: Optional[int] = None,
        code: Optional[str] = None,
        details: Optional[dict[str, Any]] = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.code = code
        self.details = details or {}

    def __str__(self) -> str:
        parts = [self.message]
        if self.code:
            parts.insert(0, f"[{self.code}]")
        if self.status_code is not None:
            parts.append(f"(HTTP {self.status_code})")
        return " ".join(parts)


class ConnectionError(HeliosDBError):
    """Raised when connection to HeliosDB fails or local mode is unavailable."""

    def __init__(
        self,
        message: str,
        details: Optional[dict[str, Any]] = None,
        *,
        status_code: Optional[int] = None,
        code: Optional[str] = None,
    ) -> None:
        super().__init__(message, status_code=status_code, code=code, details=details)


class QueryError(HeliosDBError):
    """Raised when SQL query execution or Hrana statement execution fails."""

    def __init__(
        self,
        message: str,
        *,
        sql: Optional[str] = None,
        code: Optional[str] = None,
        status_code: Optional[int] = None,
        details: Optional[dict[str, Any]] = None,
    ) -> None:
        merged = dict(details or {})
        if sql:
            merged["sql"] = sql
        super().__init__(message, status_code=status_code, code=code, details=merged)
        self.sql = sql


class AuthenticationError(HeliosDBError):
    """Raised on HTTP 401/403 authentication or authorization failure."""

    def __init__(
        self,
        message: str,
        details: Optional[dict[str, Any]] = None,
        *,
        status_code: Optional[int] = 401,
        code: Optional[str] = None,
    ) -> None:
        super().__init__(message, status_code=status_code, code=code, details=details)


class NotFoundError(HeliosDBError):
    """Raised when a resource (branch, store, document, session, table) is missing."""

    def __init__(
        self,
        message: str,
        *,
        resource_type: Optional[str] = None,
        resource_id: Optional[str] = None,
        status_code: Optional[int] = 404,
        code: Optional[str] = None,
        details: Optional[dict[str, Any]] = None,
    ) -> None:
        merged = dict(details or {})
        if resource_type:
            merged["resource_type"] = resource_type
        if resource_id:
            merged["resource_id"] = resource_id
        super().__init__(message, status_code=status_code, code=code, details=merged)


class ConflictError(HeliosDBError):
    """Raised on duplicate resources or merge conflicts."""

    def __init__(
        self,
        message: str,
        details: Optional[dict[str, Any]] = None,
        *,
        status_code: Optional[int] = 409,
        code: Optional[str] = None,
    ) -> None:
        super().__init__(message, status_code=status_code, code=code, details=details)


class ValidationError(HeliosDBError):
    """Raised when request validation or parameter encoding fails."""

    def __init__(
        self,
        message: str,
        *,
        field: Optional[str] = None,
        status_code: Optional[int] = 400,
        code: Optional[str] = None,
        details: Optional[dict[str, Any]] = None,
    ) -> None:
        merged = dict(details or {})
        if field:
            merged["field"] = field
        super().__init__(message, status_code=status_code, code=code, details=merged)


class TimeoutError(HeliosDBError):
    """Raised when an operation or statement exceeds its timeout."""

    def __init__(
        self,
        message: str,
        *,
        timeout_seconds: Optional[float] = None,
        status_code: Optional[int] = 504,
        code: Optional[str] = None,
        details: Optional[dict[str, Any]] = None,
    ) -> None:
        merged = dict(details or {})
        if timeout_seconds is not None:
            merged["timeout_seconds"] = timeout_seconds
        super().__init__(message, status_code=status_code, code=code, details=merged)


class RateLimitError(HeliosDBError):
    """Raised when HTTP 429 rate limiting is triggered."""

    def __init__(
        self,
        message: str,
        *,
        retry_after: Optional[float] = None,
        status_code: Optional[int] = 429,
        code: Optional[str] = None,
        details: Optional[dict[str, Any]] = None,
    ) -> None:
        merged = dict(details or {})
        if retry_after is not None:
            merged["retry_after"] = retry_after
        super().__init__(message, status_code=status_code, code=code, details=merged)


class NotSupportedError(HeliosDBError):
    """Raised when an operation is not supported by the target runtime or endpoint."""

    def __init__(
        self,
        message: str,
        details: Optional[dict[str, Any]] = None,
        *,
        code: Optional[str] = None,
    ) -> None:
        super().__init__(message, code=code, details=details)
