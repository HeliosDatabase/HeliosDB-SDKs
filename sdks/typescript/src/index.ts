/**
 * HeliosDB TypeScript SDK (v4.0.0) for Nano v5, Proxy v3.3.2, and CodeKB-MCP v0.3.0
 */

export { HeliosDB, encodeQueryParam, injectAsOfTimestamp } from './client/heliosdb';
export type { HeliosDBConfig, TaggedQueryParam } from './client/heliosdb';

export { QueryBuilder } from './client/query-builder';
export { AuthClient } from './auth/index';
export type { AuthResponse } from './auth/index';
export { RealtimeChannel } from './realtime/index';
export type { RealtimeEvent, RealtimePayload } from './realtime/index';

export { VectorStore } from './vector/store';
export type { VectorStoreConfig } from './vector/store';

export { AgentMemory } from './memory/agent-memory';
export { HeliosDBMemory } from './memory/index';

export { BranchContext, TableQuery, normalizeMergeStrategy } from './client/branch';

export { PipelineTx, encodeHranaValue, decodeHranaValue } from './hrana/index';
export type { HranaValue, HranaStmtResult } from './hrana/index';

export {
  TOTAL_SHARD_SLOTS,
  ShardError,
  xxh64,
  normalizeDecimalText,
  encodeHdbSlotV1,
  hashHdbSlotV1,
  shardSlot,
} from './sharding/index';
export type { ShardKeyValue } from './sharding/index';

export {
  ProxySQLClient,
  ProxyAdminClient,
  HintBuilder,
  buildProxyDSN,
} from './proxy/index';
export type { ProxySQLConfig, ProxySQLResult } from './proxy/index';

export { MCPClient, CodeKBClient } from './mcp/index';
export type { AnswerCardV1 } from './mcp/index';

export type {
  ActiveQuery,
  Branch,
  BranchDiff,
  BranchStats,
  ChangeRecord,
  ChatMessage,
  ChatSession,
  ChatSummary,
  Column,
  ColumnDefinition,
  ContextWindow,
  CreateBranchOptions,
  Document,
  DocumentChunk,
  DocumentSearchResult,
  ExecuteResult,
  HealthStatus,
  IndexInfo,
  InferredSchema,
  InsertOptions,
  MemoryMessage,
  MemorySearchResult,
  MergeConflict,
  MergeResult,
  NodeIdentity,
  QueryOptions,
  QueryResult,
  ReadyStatus,
  SchemaDiff,
  SessionInfo,
  TableDataPage,
  TableInfo,
  TableSchema,
  TimeTravelOptions,
  VectorEntry,
  VectorSearchOptions,
  VectorSearchResult,
  VectorStoreInfo,
  VersionInfo,
} from './types';

export {
  HeliosDBError,
  ConnectionError,
  QueryError,
  AuthenticationError,
  NotFoundError,
  ConflictError,
  ValidationError,
  TimeoutError,
  RateLimitError,
} from './errors';
