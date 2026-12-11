"""Pydantic models for HeliosDB Nano v5, BaaS, Proxy, and CodeKB responses."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Optional, Union

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, PrivateAttr, model_validator


class HeliosModel(BaseModel):
    """Base model permitting forward-compatible extra fields from newer server releases."""

    model_config = ConfigDict(extra="allow", populate_by_name=True)


class NodeIdentity(HeliosModel):
    """Cluster / node identity metadata returned on /health and /ready."""

    node_id: Optional[str] = None
    cluster_id: Optional[str] = None
    role: Optional[str] = None
    version: Optional[str] = None
    endpoint: Optional[str] = None


class HealthStatus(HeliosModel):
    """Server health response from GET /health."""

    status: str = "unknown"
    version: Optional[str] = None
    uptime_seconds: Optional[int] = None
    storage_backend: Optional[str] = None
    identity: Optional[NodeIdentity] = None


class ReadyStatus(HeliosModel):
    """Readiness probe response from GET /ready."""

    ready: bool = True
    identity: Optional[NodeIdentity] = None


class VersionInfo(HeliosModel):
    """Server version response from GET /version."""

    name: str = "heliosdb-nano"
    version: str = ""
    api_version: str = "v1"


class Column(HeliosModel):
    """Column metadata inside QueryResult or table schemas."""

    name: str
    type: str = Field(default="text", validation_alias=AliasChoices("type", "data_type"))
    nullable: bool = True
    primary_key: bool = False


class QueryResult(HeliosModel):
    """Normalized SQL query result supporting both Nano v5 dict rows and legacy array rows."""

    columns: list[Column] = Field(default_factory=list)
    column_types: list[str] = Field(default_factory=list)
    rows: list[list[Any]] = Field(default_factory=list)
    row_count: int = 0
    execution_time_ms: float = 0.0
    _raw_row_dicts: Optional[list[dict[str, Any]]] = PrivateAttr(default=None)

    @model_validator(mode="before")
    @classmethod
    def _normalize_v5_shape(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        payload = dict(data)
        raw_cols = payload.get("columns") or []
        raw_types = payload.get("column_types") or []
        col_objs: list[Any] = []
        col_names: list[str] = []
        norm_types: list[str] = []

        for idx, item in enumerate(raw_cols):
            if isinstance(item, str):
                ctype = raw_types[idx] if idx < len(raw_types) else "text"
                col_objs.append({"name": item, "type": str(ctype)})
                col_names.append(item)
                norm_types.append(str(ctype))
            elif isinstance(item, dict):
                name = str(item.get("name", f"col_{idx}"))
                ctype = str(item.get("type") or item.get("data_type") or (raw_types[idx] if idx < len(raw_types) else "text"))
                col_objs.append({**item, "name": name, "type": ctype})
                col_names.append(name)
                norm_types.append(ctype)
            else:
                col_objs.append(item)
                name = getattr(item, "name", f"col_{idx}")
                ctype = getattr(item, "type", "text")
                col_names.append(name)
                norm_types.append(ctype)

        raw_rows = payload.get("rows") or []
        norm_rows: list[list[Any]] = []
        dict_rows: Optional[list[dict[str, Any]]] = None

        if raw_rows and isinstance(raw_rows[0], dict):
            dict_rows = list(raw_rows)
            if not col_names:
                col_names = list(raw_rows[0].keys())
                col_objs = [{"name": k, "type": "text"} for k in col_names]
                norm_types = ["text" for _ in col_names]
            for row_dict in raw_rows:
                norm_rows.append([row_dict.get(name) for name in col_names])
        else:
            for row in raw_rows:
                if isinstance(row, dict):
                    norm_rows.append([row.get(name) for name in col_names])
                else:
                    norm_rows.append(list(row))

        payload["columns"] = col_objs
        payload["column_types"] = norm_types
        payload["rows"] = norm_rows
        if "row_count" not in payload or payload["row_count"] is None:
            payload["row_count"] = len(norm_rows)
        payload["_parsed_dicts"] = dict_rows
        return payload

    def model_post_init(self, __context: Any) -> None:
        if hasattr(self, "__pydantic_extra__") and self.__pydantic_extra__:
            parsed = self.__pydantic_extra__.pop("_parsed_dicts", None)
            if parsed is not None:
                self._raw_row_dicts = parsed

    @property
    def column_names(self) -> list[str]:
        """Return ordered column names."""
        return [c.name for c in self.columns]

    def to_dicts(self) -> list[dict[str, Any]]:
        """Convert rows to a list of dictionaries keyed by column name."""
        if self._raw_row_dicts is not None:
            return [dict(r) for r in self._raw_row_dicts]
        col_names = [c.name for c in self.columns]
        return [dict(zip(col_names, row)) for row in self.rows]

    def to_dataframe(self) -> Any:
        """Convert query results to a pandas DataFrame."""
        try:
            import pandas as pd

            return pd.DataFrame(self.to_dicts(), columns=self.column_names)
        except ImportError as exc:
            raise ImportError(
                "pandas is required for to_dataframe(). Install with: pip install heliosdb[pandas]"
            ) from exc


class ExecuteResult(HeliosModel):
    """Statement execution response from POST /v1/{branches,databases}/:name/execute."""

    statement_type: str = "OTHER"
    affected_rows: int = 0
    execution_time_ms: float = 0.0
    message: Optional[str] = None


class ColumnDefinition(HeliosModel):
    """Column definition for table creation or table schema inspection."""

    name: str
    data_type: str = Field(default="text", validation_alias=AliasChoices("data_type", "type"))
    nullable: bool = True
    primary_key: bool = False
    default: Optional[str] = None
    unique: bool = False


class IndexInfo(HeliosModel):
    """Index definition on a table."""

    name: str
    columns: list[str] = Field(default_factory=list)
    unique: bool = False
    index_type: str = "btree"


class TableSchema(HeliosModel):
    """Schema metadata for a database table."""

    name: str
    columns: list[ColumnDefinition] = Field(default_factory=list)
    primary_key: list[str] = Field(default_factory=list)
    indexes: list[IndexInfo] = Field(default_factory=list)
    row_count: Optional[int] = None


class TableInfo(HeliosModel):
    """Summary entry returned by GET /v1/{branch}/tables."""

    name: str
    column_count: int = 0
    row_count: Optional[int] = None


class TableDataPagination(HeliosModel):
    """Pagination metadata returned by GET /v1/{branch}/tables/{table}/data."""

    page: int = 1
    limit: int = 100
    total: Optional[int] = None
    has_more: bool = False


class TableDataPage(HeliosModel):
    """Paginated table rows returned by GET /v1/{branch}/tables/{table}/data."""

    columns: list[Column] = Field(default_factory=list)
    rows: list[dict[str, Any]] = Field(default_factory=list)
    pagination: TableDataPagination = Field(default_factory=TableDataPagination)


class BranchStats(HeliosModel):
    """Per-branch storage statistics."""

    modified_keys: int = 0
    storage_bytes: int = 0
    commit_count: int = 0
    last_modified: Optional[int] = None


class Branch(HeliosModel):
    """Branch metadata (supports Nano v5 numeric branch_id/parent_id/created_at + stats object)."""

    name: str
    branch_id: Optional[Union[int, str]] = None
    parent: Optional[str] = None
    parent_id: Optional[Union[int, str]] = None
    created_at: Optional[Union[int, str, datetime]] = None
    commit_count: int = 0
    size_bytes: Optional[int] = None
    stats: Optional[BranchStats] = None


class MergeConflict(HeliosModel):
    """Three-way branch merge conflict entry."""

    key: str
    base_value: Optional[Any] = None
    source_value: Optional[Any] = None
    target_value: Optional[Any] = None
    source_timestamp: Optional[int] = None
    target_timestamp: Optional[int] = None


class MergeResult(HeliosModel):
    """Response from POST /v1/branches/{source}/merge."""

    merge_timestamp: Optional[int] = None
    merged_keys: int = 0
    conflicts: list[MergeConflict] = Field(default_factory=list)
    completed: bool = True
    message: Optional[str] = None

    @property
    def success(self) -> bool:
        """Backward-compatible alias matching legacy clients."""
        return self.completed


class VectorStore(HeliosModel):
    """Vector store metadata from /v1/vectors/stores (Nano v5 uses 'dimensions')."""

    name: str
    dimensions: int = Field(default=0, validation_alias=AliasChoices("dimensions", "dimension"))
    metric: str = "cosine"
    index_type: str = "hnsw"
    vector_count: int = 0
    created_at: Optional[Union[int, str, datetime]] = None

    @property
    def dimension(self) -> int:
        """Backward-compatible alias for dimensions."""
        return self.dimensions


class VectorEntry(HeliosModel):
    """Vector entry returned by fetch/upsert operations."""

    id: str
    values: list[float] = Field(default_factory=list, validation_alias=AliasChoices("values", "vector"))
    metadata: dict[str, Any] = Field(default_factory=dict)

    @property
    def vector(self) -> list[float]:
        """Backward-compatible alias for values."""
        return self.values


class VectorSearchResult(HeliosModel):
    """Single hit from vector / text / hybrid similarity search."""

    id: str
    score: float
    values: Optional[list[float]] = Field(
        default=None, validation_alias=AliasChoices("values", "vector")
    )
    metadata: dict[str, Any] = Field(default_factory=dict)

    @property
    def vector(self) -> Optional[list[float]]:
        """Backward-compatible alias for values."""
        return self.values


SearchResult = VectorSearchResult


class MemoryMessage(HeliosModel):
    """Single conversational turn stored in Agent Memory."""

    id: Optional[str] = None
    role: str
    content: str
    timestamp: Optional[Union[int, str, datetime]] = None
    metadata: dict[str, Any] = Field(default_factory=dict)
    tokens: Optional[int] = None


class MemorySearchResult(HeliosModel):
    """Semantic search match within Agent Memory."""

    message: MemoryMessage
    score: float
    index: int = 0


class SessionInfo(HeliosModel):
    """Agent memory session summary."""

    session_id: str
    agent_id: Optional[str] = None
    message_count: int = 0
    summary: Optional[str] = None
    created_at: Optional[Union[int, str]] = None
    updated_at: Optional[Union[int, str]] = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class ContextWindow(HeliosModel):
    """Prepared LLM context window from POST /v1/agents/memory/{id}/context."""

    messages: list[MemoryMessage] = Field(default_factory=list)
    token_count: int = 0
    truncated: bool = False
    summary_included: bool = False


class DocumentChunk(HeliosModel):
    """Chunk belonging to a stored document."""

    id: str
    document_id: Optional[str] = None
    content: str = ""
    chunk_index: int = 0
    start_offset: Optional[int] = None
    end_offset: Optional[int] = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class Document(HeliosModel):
    """Stored document from /v1/documents."""

    id: str
    title: Optional[str] = None
    content: str = ""
    content_type: Optional[str] = None
    collection: Optional[str] = None
    chunk_count: int = 0
    metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: Optional[Union[int, str, datetime]] = None
    updated_at: Optional[Union[int, str, datetime]] = None


class DocumentSearchResult(HeliosModel):
    """Document search hit from POST /v1/documents/search."""

    document_id: str = Field(
        default="", validation_alias=AliasChoices("document_id", "id")
    )
    score: float = 0.0
    title: Optional[str] = None
    content: Optional[str] = None
    collection: Optional[str] = None
    chunks: list[DocumentChunk] = Field(default_factory=list)
    highlights: list[str] = Field(default_factory=list)
    metadata: dict[str, Any] = Field(default_factory=dict)


class ChatMessage(HeliosModel):
    """OpenAI-compatible chat message payload."""

    role: str
    content: str


class ChatSession(HeliosModel):
    """Logical chat session descriptor."""

    session_id: str
    model: Optional[str] = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class ChatSummary(HeliosModel):
    """Summary of an agent memory or chat session."""

    session_id: str
    summary: str
    message_count: int = 0


class ChangeRecord(HeliosModel):
    """Realtime CDC change notification."""

    table: str
    event_type: str = Field(default="", validation_alias=AliasChoices("event_type", "type"))
    record: Optional[dict[str, Any]] = Field(
        default=None, validation_alias=AliasChoices("record", "new_record")
    )
    old_record: Optional[dict[str, Any]] = None
    commit_timestamp: Optional[Any] = None


class InferredSchema(HeliosModel):
    """Result from POST /v1/schema/infer."""

    table_name: str = "inferred"
    columns: list[ColumnDefinition] = Field(default_factory=list)
    primary_key: Optional[list[str]] = None
    indexes: list[Any] = Field(default_factory=list)
    constraints: list[Any] = Field(default_factory=list)
    ddl: str = ""
    confidence: float = 0.0
    warnings: list[str] = Field(default_factory=list)


class SchemaDiff(HeliosModel):
    """Result from POST /v1/schema/compare."""

    compatible: bool = True
    changes: list[Any] = Field(default_factory=list)
    migration_sql: Optional[str] = None
    warnings: list[str] = Field(default_factory=list)


class ActiveQuery(HeliosModel):
    """Active server query descriptor from /v1/queries."""

    query_id: str = Field(default="", validation_alias=AliasChoices("query_id", "id"))
    sql: Optional[str] = None
    session_id: Optional[str] = None
    branch: Optional[str] = None
    elapsed_ms: Optional[int] = None
    status: Optional[str] = None


class UsageStats(HeliosModel):
    """Token/resource usage statistics."""

    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0
