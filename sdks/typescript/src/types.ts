/**
 * HeliosDB TypeScript SDK type definitions (Nano v5, BaaS, Proxy, CodeKB)
 */

export interface NodeIdentity {
  nodeId?: string;
  clusterId?: string;
  role?: string;
  version?: string;
  endpoint?: string;
  [key: string]: unknown;
}

export interface Column {
  name: string;
  type: string;
  nullable?: boolean;
  primaryKey?: boolean;
}

export interface QueryResult<T = Record<string, unknown>> {
  columns: Column[];
  columnTypes: string[];
  rows: unknown[][];
  rowCount: number;
  executionTimeMs: number;
  toObjects(): T[];
}

export interface ExecuteResult {
  statementType: string;
  affectedRows: number;
  executionTimeMs: number;
  message?: string;
}

export interface TableInfo {
  name: string;
  columnCount: number;
  rowCount?: number;
  sizeBytes?: number;
  createdAt?: Date;
}

export interface ColumnDefinition {
  name: string;
  type: string;
  nullable?: boolean;
  primaryKey?: boolean;
  default?: string;
}

export interface IndexInfo {
  name: string;
  columns: string[];
  type: 'btree' | 'hash' | 'hnsw' | 'ivfflat';
  unique: boolean;
}

export interface TableSchema {
  name: string;
  columns: ColumnDefinition[];
  primaryKey: string[];
  indexes: IndexInfo[];
  rowCount?: number;
}

export interface TableDataPage<T = Record<string, unknown>> {
  columns: Column[];
  rows: T[];
  pagination: {
    page: number;
    limit: number;
    total?: number;
    hasMore: boolean;
  };
}

export interface BranchStats {
  modifiedKeys: number;
  storageBytes: number;
  commitCount: number;
  lastModified?: number;
}

export interface Branch {
  name: string;
  branchId?: string | number;
  parent: string | null;
  parentId?: string | number | null;
  createdAt: Date;
  commitCount: number;
  stats?: BranchStats;
}

export interface MergeConflict {
  key: string;
  baseValue?: unknown;
  sourceValue?: unknown;
  targetValue?: unknown;
  sourceTimestamp?: number;
  targetTimestamp?: number;
}

export interface MergeResult {
  success: boolean;
  completed: boolean;
  mergedKeys: number;
  mergeTimestamp?: number;
  conflicts: MergeConflict[];
  changesApplied: number;
  message?: string;
}

export interface BranchDiff {
  source?: string;
  target?: string;
  changes?: unknown[];
  [key: string]: unknown;
}

export interface VectorStoreInfo {
  name: string;
  dimensions: number;
  dimension: number;
  metric: 'cosine' | 'euclidean' | 'dot_product';
  indexType: string;
  vectorCount: number;
  createdAt: Date;
}

export interface VectorEntry {
  id: string;
  values?: number[];
  vector?: number[];
  metadata?: Record<string, unknown>;
}

export interface VectorSearchOptions {
  topK?: number;
  minScore?: number;
  filter?: Record<string, unknown>;
  includeMetadata?: boolean;
  includeVectors?: boolean;
  includeValues?: boolean;
  namespace?: string;
}

export interface VectorSearchResult {
  id: string;
  score: number;
  values?: number[];
  vector?: number[];
  metadata: Record<string, unknown>;
}

export interface MemoryMessage {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  metadata: Record<string, unknown>;
  timestamp: Date;
  tokens?: number;
}

export interface MemorySearchResult {
  message: MemoryMessage;
  score: number;
  index?: number;
}

export interface SessionInfo {
  sessionId: string;
  agentId?: string;
  messageCount: number;
  summary?: string;
  metadata: Record<string, unknown>;
}

export interface ContextWindow {
  messages: MemoryMessage[];
  tokenCount: number;
  truncated: boolean;
  summaryIncluded: boolean;
}

export interface DocumentChunk {
  id: string;
  documentId?: string;
  content: string;
  index: number;
  metadata?: Record<string, unknown>;
}

export interface Document {
  id: string;
  title?: string;
  content: string;
  contentType?: string;
  collection?: string;
  chunkCount?: number;
  metadata: Record<string, unknown>;
  chunks: DocumentChunk[];
  createdAt: Date;
}

export interface DocumentSearchResult {
  documentId: string;
  chunkId: string;
  title?: string;
  content: string;
  score: number;
  chunks?: DocumentChunk[];
  highlights?: string[];
  metadata: Record<string, unknown>;
}

export interface ChatMessage {
  id?: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp?: Date;
}

export interface ChatSession {
  id: string;
  name?: string;
  createdAt: Date;
  messageCount: number;
  metadata: Record<string, unknown>;
}

export interface ChatSummary {
  summary: string;
  keyTopics: string[];
  messageCount: number;
}

export interface HealthStatus {
  status: 'healthy' | 'degraded' | 'unhealthy' | string;
  version: string;
  uptimeSeconds: number;
  identity?: NodeIdentity;
}

export interface ReadyStatus {
  ready: boolean;
  identity?: NodeIdentity;
}

export interface VersionInfo {
  name: string;
  version: string;
  apiVersion: string;
}

export interface InferredSchema {
  tableName: string;
  columns: ColumnDefinition[];
  inferredSchema: Record<string, string>;
  ddl: string;
  createSql: string;
  confidence: number;
  warnings: string[];
}

export interface SchemaDiff {
  compatible: boolean;
  changes: unknown[];
  migrationSql?: string;
  warnings: string[];
}

export interface ActiveQuery {
  queryId: string;
  sql?: string;
  sessionId?: string;
  branch?: string;
  elapsedMs?: number;
  status?: string;
}

export interface ChangeRecord {
  timestamp: Date;
  operation: 'insert' | 'update' | 'delete';
  rowId: string;
  oldValues?: Record<string, unknown>;
  newValues?: Record<string, unknown>;
}

export interface QueryOptions {
  branch?: string;
  asOf?: string;
  timeoutMs?: number;
  mode?: 'normal' | 'safe' | 'explain';
}

export interface InsertOptions {
  branch?: string;
  autoCreate?: boolean;
  onConflict?: 'error' | 'ignore' | 'update';
  returnIds?: boolean;
}

export interface CreateBranchOptions {
  fromBranch?: string;
  snapshotId?: string;
  atTimestamp?: string;
  options?: Record<string, unknown>;
}

export interface TimeTravelOptions {
  branch?: string;
}
