/**
 * HeliosDB main client (Nano v5, Hrana v2, PostgREST BaaS)
 */

import {
  ActiveQuery,
  Branch,
  BranchDiff,
  Column,
  CreateBranchOptions,
  Document,
  DocumentChunk,
  DocumentSearchResult,
  ExecuteResult,
  HealthStatus,
  InferredSchema,
  InsertOptions,
  MergeConflict,
  MergeResult,
  QueryOptions,
  QueryResult,
  ReadyStatus,
  SchemaDiff,
  TableDataPage,
  TableInfo,
  TableSchema,
  TimeTravelOptions,
  VersionInfo,
} from '../types';
import { createErrorFromResponse, ValidationError } from '../errors';
import { VectorStore, VectorStoreConfig } from '../vector/store';
import { AgentMemory } from '../memory/agent-memory';
import { BranchContext, normalizeMergeStrategy, TableQuery } from './branch';
import { QueryBuilder } from './query-builder';
import { AuthClient } from '../auth/index';
import { PipelineTx } from '../hrana/index';
import { RealtimeChannel } from '../realtime/index';

export interface HeliosDBConfig {
  url: string;
  apiKey?: string | undefined;
  jwtToken?: string | undefined;
  username?: string | undefined;
  password?: string | undefined;
  connectTimeout?: number | undefined;
  readTimeout?: number | undefined;
  defaultBranch?: string | undefined;
  headers?: Record<string, string> | undefined;
  fetch?: typeof fetch | undefined;
}

export type TaggedQueryParam =
  | { type: 'null' }
  | { type: 'boolean'; value: boolean }
  | { type: 'int4'; value: number }
  | { type: 'int8'; value: number | string }
  | { type: 'float8'; value: number }
  | { type: 'string'; value: string }
  | { type: 'json'; value: unknown };

export function encodeQueryParam(value: unknown): TaggedQueryParam {
  if (value === null || value === undefined) return { type: 'null' };
  if (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof (value as { type: unknown }).type === 'string'
  ) {
    return value as TaggedQueryParam;
  }
  if (typeof value === 'boolean') return { type: 'boolean', value };
  if (typeof value === 'bigint') {
    const num = Number(value);
    if (value >= -2147483648n && value <= 2147483647n) {
      return { type: 'int4', value: num };
    }
    return { type: 'int8', value: num };
  }
  if (typeof value === 'number') {
    if (Number.isInteger(value)) {
      if (value >= -2147483648 && value <= 2147483647) {
        return { type: 'int4', value };
      }
      return { type: 'int8', value };
    }
    return { type: 'float8', value };
  }
  if (typeof value === 'string') return { type: 'string', value };
  if (value instanceof Date) return { type: 'string', value: value.toISOString() };
  return { type: 'json', value };
}

function hasAsOfOutsideQuotes(sql: string): boolean {
  let inSingle = false;
  let inDouble = false;
  let cleaned = '';
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]!;
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      cleaned += ' ';
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      cleaned += ' ';
    } else if (inSingle || inDouble) {
      cleaned += ' ';
    } else {
      cleaned += ch;
    }
  }
  return /\bAS\s+OF\b/i.test(cleaned);
}

export function injectAsOfTimestamp(sql: string, timestamp: string): string {
  if (hasAsOfOutsideQuotes(sql)) return sql;
  const escaped = timestamp.replace(/'/g, "''");
  let inSingle = false;
  let inDouble = false;
  let masked = '';
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]!;
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      masked += ' ';
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      masked += ' ';
    } else if (inSingle || inDouble) {
      masked += ' ';
    } else {
      masked += ch;
    }
  }
  const match = /\bFROM\s+([A-Za-z_][A-Za-z0-9_."]*|"[^"]+"(?:\."[^"]+")?)/i.exec(masked);
  if (!match || match.index === undefined) return sql;
  const endIdx = match.index + match[0].length;
  return `${sql.slice(0, endIdx)} AS OF TIMESTAMP '${escaped}'${sql.slice(endIdx)}`;
}

class QueryResultImpl<T = Record<string, unknown>> implements QueryResult<T> {
  columns: Column[];
  columnTypes: string[];
  rows: unknown[][];
  rowCount: number;
  executionTimeMs: number;
  private readonly rawDictRows?: Record<string, unknown>[];

  constructor(data: {
    columns?: Array<string | Column>;
    column_types?: string[];
    rows?: unknown[];
    row_count?: number;
    execution_time_ms?: number;
  }) {
    const rawCols = data.columns ?? [];
    const rawTypes = data.column_types ?? [];
    this.columns = rawCols.map((c, idx) =>
      typeof c === 'string'
        ? { name: c, type: rawTypes[idx] ?? 'text' }
        : c
    );
    this.columnTypes = this.columns.map((c) => c.type);

    const rawRows = data.rows ?? [];
    if (rawRows.length > 0 && rawRows[0] !== null && !Array.isArray(rawRows[0]) && typeof rawRows[0] === 'object') {
      const dicts = rawRows as Record<string, unknown>[];
      this.rawDictRows = dicts;
      if (this.columns.length === 0) {
        const firstKeys = Object.keys(dicts[0]!);
        this.columns = firstKeys.map((name) => ({ name, type: 'text' }));
        this.columnTypes = firstKeys.map(() => 'text');
      }
      const names = this.columns.map((c) => c.name);
      this.rows = dicts.map((d) => names.map((name) => d[name]));
    } else {
      this.rows = rawRows as unknown[][];
    }
    this.rowCount = data.row_count ?? this.rows.length;
    this.executionTimeMs = data.execution_time_ms ?? 0;
  }

  toObjects(): T[] {
    if (this.rawDictRows) {
      return this.rawDictRows.map((d) => ({ ...d })) as T[];
    }
    const colNames = this.columns.map((c) => c.name);
    return this.rows.map((row) => {
      const obj: Record<string, unknown> = {};
      for (let i = 0; i < colNames.length; i++) {
        obj[colNames[i]!] = row[i];
      }
      return obj as T;
    });
  }
}

export class HeliosDB {
  private readonly url: string;
  private readonly apiKey?: string;
  private readonly jwtToken?: string;
  private readonly username?: string;
  private readonly password?: string;
  private readonly readTimeout: number;
  private readonly defaultBranch: string;
  private readonly extraHeaders: Record<string, string>;
  private readonly fetchImpl: typeof fetch;

  constructor(config: HeliosDBConfig) {
    let normalized = config.url.replace(/\/$/, '');
    if (normalized.toLowerCase().startsWith('heliosdb://')) {
      normalized = 'http://' + normalized.slice('heliosdb://'.length);
    }
    this.url = normalized;
    if (config.apiKey !== undefined) this.apiKey = config.apiKey;
    if (config.jwtToken !== undefined) this.jwtToken = config.jwtToken;
    if (config.username !== undefined) this.username = config.username;
    if (config.password !== undefined) this.password = config.password;
    this.readTimeout = config.readTimeout ?? 30000;
    this.defaultBranch = config.defaultBranch ?? 'main';
    this.extraHeaders = config.headers ?? {};
    this.fetchImpl = config.fetch ?? globalThis.fetch;
  }

  static fromEnv(): HeliosDB {
    const cfg: HeliosDBConfig = {
      url: process.env.HELIOSDB_URL ?? 'http://localhost:8080',
      defaultBranch: process.env.HELIOSDB_DEFAULT_BRANCH ?? 'main',
    };
    if (process.env.HELIOSDB_API_KEY) cfg.apiKey = process.env.HELIOSDB_API_KEY;
    if (process.env.HELIOSDB_JWT_TOKEN) cfg.jwtToken = process.env.HELIOSDB_JWT_TOKEN;
    if (process.env.HELIOSDB_USERNAME) cfg.username = process.env.HELIOSDB_USERNAME;
    if (process.env.HELIOSDB_PASSWORD) cfg.password = process.env.HELIOSDB_PASSWORD;
    return new HeliosDB(cfg);
  }

  private buildHeaders(baas = false): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'heliosdb-typescript/4.0.0',
    };

    const hasBasic = Boolean(this.username);
    const hasBearer = Boolean(this.jwtToken);
    if (hasBasic) {
      const encoded = Buffer.from(`${this.username}:${this.password ?? ''}`, 'utf-8').toString('base64');
      if (hasBearer) {
        headers['X-HeliosDB-Authorization'] = `Basic ${encoded}`;
        headers['Authorization'] = `Bearer ${this.jwtToken}`;
      } else {
        headers['Authorization'] = `Basic ${encoded}`;
      }
    } else if (hasBearer) {
      headers['Authorization'] = `Bearer ${this.jwtToken}`;
    }

    if (this.apiKey) {
      headers['X-API-Key'] = this.apiKey;
      if (baas) {
        headers['apikey'] = this.apiKey;
      }
    }

    return { ...headers, ...this.extraHeaders };
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    params?: Record<string, string>,
    baas = false
  ): Promise<T> {
    let url = `${this.url}${path}`;
    if (params) {
      const sp = new URLSearchParams(params);
      const qs = sp.toString();
      if (qs) url += `?${qs}`;
    }

    const init: RequestInit = {
      method,
      headers: this.buildHeaders(baas),
      signal: AbortSignal.timeout(this.readTimeout),
    };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
    }

    const response = await this.fetchImpl(url, init);
    if (response.status === 204) {
      return {} as T;
    }

    const text = await response.text();
    let data: Record<string, unknown> = {};
    if (text) {
      try {
        data = JSON.parse(text) as Record<string, unknown>;
      } catch {
        data = { message: text };
      }
    }

    if (response.status >= 400) {
      throw createErrorFromResponse(response.status, data);
    }
    return data as T;
  }

  // ==========================================================================
  // Health, Ready, Version
  // ==========================================================================

  async health(): Promise<HealthStatus> {
    const data = await this.request<{
      status: string;
      version?: string;
      uptime_seconds?: number;
      identity?: Record<string, unknown>;
    }>('GET', '/health');

    const res: HealthStatus = {
      status: data.status,
      version: data.version ?? '',
      uptimeSeconds: data.uptime_seconds ?? 0,
    };
    if (data.identity !== undefined) res.identity = data.identity;
    return res;
  }

  async ready(): Promise<ReadyStatus> {
    const data = await this.request<{ ready: boolean; identity?: Record<string, unknown> }>('GET', '/ready');
    const out: ReadyStatus = { ready: Boolean(data.ready) };
    if (data.identity !== undefined) out.identity = data.identity;
    return out;
  }

  async version(): Promise<VersionInfo> {
    const data = await this.request<{ name: string; version: string; api_version: string }>('GET', '/version');
    return {
      name: data.name,
      version: data.version,
      apiVersion: data.api_version,
    };
  }

  // ==========================================================================
  // Query & Execute
  // ==========================================================================

  async query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
    options?: QueryOptions
  ): Promise<QueryResult<T>> {
    const branch = options?.branch ?? this.defaultBranch;
    const effectiveSql = options?.asOf ? injectAsOfTimestamp(sql, options.asOf) : sql;
    const body: Record<string, unknown> = {
      sql: effectiveSql,
      params: (params ?? []).map(encodeQueryParam),
    };
    if (options?.timeoutMs !== undefined) body.timeout_ms = options.timeoutMs;
    if (options?.mode !== undefined) body.mode = options.mode;

    const data = await this.request<{
      columns?: Array<string | Column>;
      column_types?: string[];
      rows?: unknown[];
      row_count?: number;
      execution_time_ms?: number;
    }>('POST', `/v1/branches/${branch}/query`, body);

    return new QueryResultImpl<T>(data);
  }

  async executeResult(sql: string, params?: unknown[], options?: QueryOptions): Promise<ExecuteResult> {
    const branch = options?.branch ?? this.defaultBranch;
    const body: Record<string, unknown> = {
      sql,
      params: (params ?? []).map(encodeQueryParam),
    };
    if (options?.timeoutMs !== undefined) body.timeout_ms = options.timeoutMs;

    const data = await this.request<{
      statement_type?: string;
      affected_rows?: number;
      execution_time_ms?: number;
      message?: string;
    }>('POST', `/v1/branches/${branch}/execute`, body);

    const out: ExecuteResult = {
      statementType: data.statement_type ?? 'OTHER',
      affectedRows: data.affected_rows ?? 0,
      executionTimeMs: data.execution_time_ms ?? 0,
    };
    if (data.message !== undefined) out.message = data.message;
    return out;
  }

  async execute(sql: string, params?: unknown[], options?: QueryOptions): Promise<number> {
    const res = await this.executeResult(sql, params, options);
    return res.affectedRows;
  }

  async queryDatabase<T = Record<string, unknown>>(
    database: string,
    sql: string,
    params?: unknown[],
    options?: QueryOptions
  ): Promise<QueryResult<T>> {
    const effectiveSql = options?.asOf ? injectAsOfTimestamp(sql, options.asOf) : sql;
    const body: Record<string, unknown> = {
      sql: effectiveSql,
      params: (params ?? []).map(encodeQueryParam),
    };
    if (options?.timeoutMs !== undefined) body.timeout_ms = options.timeoutMs;

    const data = await this.request<{
      columns?: Array<string | Column>;
      column_types?: string[];
      rows?: unknown[];
      row_count?: number;
      execution_time_ms?: number;
    }>('POST', `/v1/databases/${database}/query`, body);
    return new QueryResultImpl<T>(data);
  }

  async executeDatabase(database: string, sql: string, params?: unknown[], options?: QueryOptions): Promise<ExecuteResult> {
    const body: Record<string, unknown> = {
      sql,
      params: (params ?? []).map(encodeQueryParam),
    };
    if (options?.timeoutMs !== undefined) body.timeout_ms = options.timeoutMs;
    const data = await this.request<{
      statement_type?: string;
      affected_rows?: number;
      execution_time_ms?: number;
      message?: string;
    }>('POST', `/v1/databases/${database}/execute`, body);
    const out: ExecuteResult = {
      statementType: data.statement_type ?? 'OTHER',
      affectedRows: data.affected_rows ?? 0,
      executionTimeMs: data.execution_time_ms ?? 0,
    };
    if (data.message !== undefined) out.message = data.message;
    return out;
  }

  async timeTravelQuery<T = Record<string, unknown>>(
    sql: string,
    timestamp: string,
    params?: unknown[],
    options?: TimeTravelOptions
  ): Promise<QueryResult<T>> {
    const qOpts: QueryOptions = { asOf: timestamp };
    if (options?.branch !== undefined) qOpts.branch = options.branch;
    return this.query<T>(sql, params, qOpts);
  }

  // ==========================================================================
  // Hrana v2 Pipelines & BaaS
  // ==========================================================================

  pipelineTx(branch?: string): PipelineTx {
    return new PipelineTx(this.url, this.buildHeaders(), branch ?? this.defaultBranch);
  }

  from(table: string): QueryBuilder {
    return new QueryBuilder(table, this.url, this.apiKey ?? '', this.fetchImpl);
  }

  async rpc<T = unknown>(fnName: string, params?: Record<string, unknown>): Promise<T> {
    return this.request<T>('POST', `/rest/v1/rpc/${fnName}`, params ?? {}, undefined, true);
  }

  get auth(): AuthClient {
    return new AuthClient(this.url, this.apiKey ?? '', this.fetchImpl);
  }

  channel(topic: string): RealtimeChannel {
    const wsUrl = this.url.replace(/^http:/, 'ws:').replace(/^https:/, 'wss:');
    const params = new URLSearchParams();
    if (this.jwtToken) params.set('token', this.jwtToken);
    if (this.apiKey) params.set('apikey', this.apiKey);
    const qs = params.toString();
    return new RealtimeChannel(`${wsUrl}/realtime/v1/websocket${qs ? `?${qs}` : ''}`, topic);
  }

  // ==========================================================================
  // Branch Management
  // ==========================================================================

  private mapBranch(b: {
    name: string;
    branch_id?: string | number;
    parent?: string | null;
    parent_id?: string | number | null;
    created_at?: number | string;
    commit_count?: number;
    stats?: {
      modified_keys?: number;
      storage_bytes?: number;
      commit_count?: number;
      last_modified?: number;
    };
  }): Branch {
    const createdMs =
      typeof b.created_at === 'number'
        ? b.created_at < 1e12
          ? b.created_at * 1000
          : b.created_at
        : Date.parse(String(b.created_at ?? Date.now()));
    const out: Branch = {
      name: b.name,
      parent: b.parent ?? null,
      createdAt: new Date(createdMs),
      commitCount: b.commit_count ?? b.stats?.commit_count ?? 0,
    };
    if (b.branch_id !== undefined) out.branchId = b.branch_id;
    if (b.parent_id !== undefined) out.parentId = b.parent_id;
    if (b.stats !== undefined) {
      out.stats = {
        modifiedKeys: b.stats.modified_keys ?? 0,
        storageBytes: b.stats.storage_bytes ?? 0,
        commitCount: b.stats.commit_count ?? 0,
      };
      if (b.stats.last_modified !== undefined) out.stats.lastModified = b.stats.last_modified;
    }
    return out;
  }

  async listBranches(): Promise<Branch[]> {
    const data = await this.request<{ branches?: Array<Parameters<HeliosDB['mapBranch']>[0]> }>('GET', '/v1/branches');
    return (data.branches ?? []).map((b) => this.mapBranch(b));
  }

  async getBranch(name: string): Promise<Branch> {
    const data = await this.request<Parameters<HeliosDB['mapBranch']>[0]>('GET', `/v1/branches/${name}`);
    return this.mapBranch(data);
  }

  async createBranch(name: string, options?: CreateBranchOptions): Promise<Branch> {
    const body: Record<string, unknown> = {
      name,
      parent: options?.fromBranch ?? 'main',
    };
    if (options?.snapshotId !== undefined) body.snapshot_id = options.snapshotId;
    if (options?.atTimestamp !== undefined) body.at_timestamp = options.atTimestamp;
    if (options?.options !== undefined) body.options = options.options;

    const data = await this.request<Parameters<HeliosDB['mapBranch']>[0]>('POST', '/v1/branches', body);
    return this.mapBranch(data);
  }

  async deleteBranch(name: string): Promise<void> {
    if (name === 'main') {
      throw new ValidationError('Cannot delete main branch');
    }
    await this.request('DELETE', `/v1/branches/${name}`);
  }

  async mergeBranch(source: string, target = 'main', strategy = 'auto'): Promise<MergeResult> {
    const data = await this.request<{
      merge_timestamp?: number;
      merged_keys?: number;
      completed?: boolean;
      success?: boolean;
      message?: string;
      conflicts?: Array<{
        key?: string;
        base_value?: unknown;
        source_value?: unknown;
        target_value?: unknown;
        source_timestamp?: number;
        target_timestamp?: number;
      }>;
    }>('POST', `/v1/branches/${source}/merge`, {
      target,
      strategy: normalizeMergeStrategy(strategy),
    });

    const conflicts: MergeConflict[] = (data.conflicts ?? []).map((c) => {
      const mc: MergeConflict = { key: c.key ?? '' };
      if (c.base_value !== undefined) mc.baseValue = c.base_value;
      if (c.source_value !== undefined) mc.sourceValue = c.source_value;
      if (c.target_value !== undefined) mc.targetValue = c.target_value;
      if (c.source_timestamp !== undefined) mc.sourceTimestamp = c.source_timestamp;
      if (c.target_timestamp !== undefined) mc.targetTimestamp = c.target_timestamp;
      return mc;
    });
    const completed = data.completed ?? data.success ?? true;
    const out: MergeResult = {
      success: completed,
      completed,
      mergedKeys: data.merged_keys ?? 0,
      conflicts,
      changesApplied: data.merged_keys ?? 0,
    };
    if (data.merge_timestamp !== undefined) out.mergeTimestamp = data.merge_timestamp;
    if (data.message !== undefined) out.message = data.message;
    return out;
  }

  async diffBranch(source: string, target = 'main', table?: string): Promise<BranchDiff> {
    const params: Record<string, string> = { target };
    if (table !== undefined) params.table = table;
    return this.request<BranchDiff>('GET', `/v1/branches/${source}/diff`, undefined, params);
  }

  async withBranch<T>(
    name: string,
    fn: (branch: BranchContext) => Promise<T>,
    options?: { fromBranch?: string; autoCleanup?: boolean }
  ): Promise<T> {
    const fromBranch = options?.fromBranch ?? 'main';
    const autoCleanup = options?.autoCleanup ?? true;
    await this.createBranch(name, { fromBranch });
    const ctx = new BranchContext(this, name, fromBranch);
    try {
      return await fn(ctx);
    } finally {
      if (autoCleanup && !ctx.merged) {
        try {
          await this.deleteBranch(name);
        } catch {
          // Best effort cleanup
        }
      }
    }
  }

  branches(name: string): BranchAccessor {
    return new BranchAccessor(this, name);
  }

  // ==========================================================================
  // Tables & Data (Nano v5 adapted paths /v1/:branch/tables*)
  // ==========================================================================

  async listTables(branch?: string): Promise<TableInfo[]> {
    const b = branch ?? this.defaultBranch;
    const data = await this.request<{
      tables?: Array<{ name: string; column_count?: number; row_count?: number }>;
    }>('GET', `/v1/${b}/tables`);

    return (data.tables ?? []).map((t) => {
      const item: TableInfo = { name: t.name, columnCount: t.column_count ?? 0 };
      if (t.row_count !== undefined) item.rowCount = t.row_count;
      return item;
    });
  }

  async getTableData<T = Record<string, unknown>>(
    table: string,
    opts?: {
      branch?: string;
      filter?: string;
      columns?: string;
      page?: number;
      limit?: number;
      asOf?: string;
      orderBy?: string;
      includeTotal?: boolean;
    }
  ): Promise<TableDataPage<T>> {
    const b = opts?.branch ?? this.defaultBranch;
    const params: Record<string, string> = {};
    if (opts?.filter !== undefined) params.filter = opts.filter;
    if (opts?.columns !== undefined) params.columns = opts.columns;
    if (opts?.page !== undefined) params.page = String(opts.page);
    if (opts?.limit !== undefined) params.limit = String(opts.limit);
    if (opts?.asOf !== undefined) params.as_of = opts.asOf;
    if (opts?.orderBy !== undefined) params.order_by = opts.orderBy;
    if (opts?.includeTotal !== undefined) params.include_total = String(opts.includeTotal);

    const data = await this.request<{
      columns?: Array<{ name: string; data_type?: string; nullable?: boolean; primary_key?: boolean }>;
      rows?: T[];
      pagination?: { page?: number; limit?: number; total?: number; has_more?: boolean };
    }>('GET', `/v1/${b}/tables/${table}/data`, undefined, params);

    const pagination: TableDataPage<T>['pagination'] = {
      page: data.pagination?.page ?? 1,
      limit: data.pagination?.limit ?? 100,
      hasMore: data.pagination?.has_more ?? false,
    };
    if (data.pagination?.total !== undefined) pagination.total = data.pagination.total;

    return {
      columns: (data.columns ?? []).map((c) => {
        const col: Column = { name: c.name, type: c.data_type ?? 'text' };
        if (c.nullable !== undefined) col.nullable = c.nullable;
        if (c.primary_key !== undefined) col.primaryKey = c.primary_key;
        return col;
      }),
      rows: data.rows ?? [],
      pagination,
    };
  }

  async getTableSchema(table: string, branch?: string): Promise<TableSchema> {
    const pageOpts: Parameters<HeliosDB['getTableData']>[1] = { limit: 0, includeTotal: true };
    if (branch !== undefined) pageOpts.branch = branch;
    const page = await this.getTableData(table, pageOpts);
    const out: TableSchema = {
      name: table,
      columns: page.columns.map((c) => {
        const def: TableSchema['columns'][number] = { name: c.name, type: c.type };
        if (c.nullable !== undefined) def.nullable = c.nullable;
        if (c.primaryKey !== undefined) def.primaryKey = c.primaryKey;
        return def;
      }),
      primaryKey: page.columns.filter((c) => c.primaryKey).map((c) => c.name),
      indexes: [],
    };
    if (page.pagination.total !== undefined) out.rowCount = page.pagination.total;
    return out;
  }

  async insert(table: string, rows: Record<string, unknown>[], options?: InsertOptions): Promise<number> {
    const b = options?.branch ?? this.defaultBranch;
    const body: Record<string, unknown> = { rows };
    if (options?.returnIds !== undefined) body.return_ids = options.returnIds;
    const data = await this.request<{ inserted?: number }>('POST', `/v1/${b}/tables/${table}/data`, body);
    return data.inserted ?? rows.length;
  }

  async updateRows(
    table: string,
    values: Record<string, unknown>,
    filter?: string,
    branch?: string
  ): Promise<number> {
    const b = branch ?? this.defaultBranch;
    const body: Record<string, unknown> = { values };
    if (filter !== undefined) body.filter = filter;
    const data = await this.request<{ updated?: number }>('PUT', `/v1/${b}/tables/${table}/data`, body);
    return data.updated ?? 0;
  }

  async deleteRows(table: string, filter?: string, branch?: string): Promise<number> {
    const b = branch ?? this.defaultBranch;
    const body: Record<string, unknown> = {};
    if (filter !== undefined) body.filter = filter;
    const data = await this.request<{ deleted?: number }>('DELETE', `/v1/${b}/tables/${table}/data`, body);
    return data.deleted ?? 0;
  }

  // ==========================================================================
  // Vector Store & RAG
  // ==========================================================================

  vectorStore(name: string, config?: VectorStoreConfig): VectorStore {
    return new VectorStore(this, name, config);
  }

  async rag(
    query: string,
    collection: string,
    opts?: { k?: number; filter?: Record<string, unknown>; model?: string }
  ): Promise<{ content: string; score: number; metadata: Record<string, unknown>; answer?: string }[]> {
    const store = this.vectorStore(collection);
    const searchOpts: Parameters<VectorStore['searchText']>[1] = {
      topK: opts?.k ?? 5,
      includeMetadata: true,
    };
    if (opts?.filter !== undefined) searchOpts.filter = opts.filter;
    const hits = await store.searchText(query, searchOpts);
    return hits.map((r) => ({
      content: String(r.metadata?.text ?? r.metadata?.content ?? ''),
      score: r.score,
      metadata: r.metadata ?? {},
    }));
  }

  agentMemory(sessionId: string): AgentMemory {
    return new AgentMemory(this, sessionId);
  }

  // ==========================================================================
  // Documents (/v1/documents*)
  // ==========================================================================

  async createDocument(input: {
    content: string;
    title?: string;
    collection?: string;
    contentType?: string;
    metadata?: Record<string, unknown>;
    chunk?: boolean;
  }): Promise<Document> {
    const body: Record<string, unknown> = { content: input.content, chunk: input.chunk ?? true };
    if (input.title !== undefined) body.title = input.title;
    if (input.collection !== undefined) body.collection = input.collection;
    if (input.contentType !== undefined) body.content_type = input.contentType;
    if (input.metadata !== undefined) body.metadata = input.metadata;

    const data = await this.request<{
      id: string;
      title?: string;
      content: string;
      collection?: string;
      metadata?: Record<string, unknown>;
      created_at?: number | string;
    }>('POST', '/v1/documents', body);

    const out: Document = {
      id: data.id,
      content: data.content ?? '',
      metadata: data.metadata ?? {},
      chunks: [],
      createdAt: new Date(data.created_at ?? Date.now()),
    };
    if (data.title !== undefined) out.title = data.title;
    if (data.collection !== undefined) out.collection = data.collection;
    return out;
  }

  async searchDocuments(
    query: string,
    opts?: { searchType?: 'semantic' | 'keyword' | 'hybrid'; limit?: number; collection?: string }
  ): Promise<DocumentSearchResult[]> {
    const body: Record<string, unknown> = {
      query,
      search_type: opts?.searchType ?? 'hybrid',
      limit: opts?.limit ?? 10,
      include_content: true,
      include_chunks: true,
    };
    if (opts?.collection !== undefined) body.collection = opts.collection;
    const data = await this.request<{
      results?: Array<{
        document_id?: string;
        id?: string;
        chunk_id?: string;
        title?: string;
        content?: string;
        score?: number;
        chunks?: DocumentChunk[];
        highlights?: string[];
        metadata?: Record<string, unknown>;
      }>;
    }>('POST', '/v1/documents/search', body);

    return (data.results ?? []).map((r) => {
      const out: DocumentSearchResult = {
        documentId: r.document_id ?? r.id ?? '',
        chunkId: r.chunk_id ?? '',
        content: r.content ?? '',
        score: r.score ?? 0,
        metadata: r.metadata ?? {},
      };
      if (r.title !== undefined) out.title = r.title;
      if (r.chunks !== undefined) out.chunks = r.chunks;
      if (r.highlights !== undefined) out.highlights = r.highlights;
      return out;
    });
  }

  // ==========================================================================
  // Chat & Schema & Queries (/v1/chat/*, /v1/schema/*, /v1/queries*)
  // ==========================================================================

  async chatCompletions(
    messages: Array<{ role: string; content: string }>,
    opts?: { model?: string; temperature?: number; rag?: { vector_stores: string[]; top_k?: number } }
  ): Promise<Record<string, unknown>> {
    const body: Record<string, unknown> = { messages };
    if (opts?.model !== undefined) body.model = opts.model;
    if (opts?.temperature !== undefined) body.temperature = opts.temperature;
    if (opts?.rag !== undefined) body.rag = opts.rag;
    return this.request('POST', '/v1/chat/completions', body);
  }

  async createEmbeddings(input: string | string[], model?: string): Promise<Record<string, unknown>> {
    const body: Record<string, unknown> = { input };
    if (model !== undefined) body.model = model;
    return this.request('POST', '/v1/chat/embeddings', body);
  }

  async nlQuery(question: string, opts?: { branch?: string; execute?: boolean; model?: string }): Promise<{
    sql: string;
    branch: string;
    result?: QueryResult;
  }> {
    const branch = opts?.branch ?? this.defaultBranch;
    const tables = await this.listTables(branch);
    const schemaHint = tables.map((t) => `${t.name}(${t.columnCount} cols)`).join(', ') || 'none';
    const chatOpts: { model?: string; temperature: number } = { temperature: 0 };
    if (opts?.model !== undefined) chatOpts.model = opts.model;
    const chat = (await this.chatCompletions(
      [
        {
          role: 'system',
          content: 'Translate the question into a single SQL SELECT query for HeliosDB. Return only raw SQL.',
        },
        {
          role: 'user',
          content: `Tables on branch '${branch}': ${schemaHint}\nQuestion: ${question}`,
        },
      ],
      chatOpts
    )) as { choices?: Array<{ message?: { content?: string } }> };

    const rawSql = String(chat.choices?.[0]?.message?.content ?? '')
      .replace(/^```(?:sql)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const out: { sql: string; branch: string; result?: QueryResult } = { sql: rawSql, branch };
    if ((opts?.execute ?? true) && rawSql) {
      out.result = await this.query(rawSql, [], { branch });
    }
    return out;
  }

  async inferSchema(data: Record<string, unknown>[], tableName = 'inferred'): Promise<InferredSchema> {
    const result = await this.request<{
      table_name?: string;
      columns?: Array<{ name: string; data_type?: string; type?: string; nullable?: boolean }>;
      ddl?: string;
      confidence?: number;
      warnings?: string[];
    }>('POST', '/v1/schema/infer', { samples: data, table_name: tableName });

    const cols = (result.columns ?? []).map((c) => {
      const def: InferredSchema['columns'][number] = { name: c.name, type: c.data_type ?? c.type ?? 'text' };
      if (c.nullable !== undefined) def.nullable = c.nullable;
      return def;
    });
    const map: Record<string, string> = {};
    for (const c of cols) map[c.name] = c.type;
    return {
      tableName: result.table_name ?? tableName,
      columns: cols,
      inferredSchema: map,
      ddl: result.ddl ?? '',
      createSql: result.ddl ?? '',
      confidence: result.confidence ?? 0,
      warnings: result.warnings ?? [],
    };
  }

  async compareSchemas(source: unknown, target: unknown, generateMigration = true): Promise<SchemaDiff> {
    const res = await this.request<{
      compatible?: boolean;
      changes?: unknown[];
      migration_sql?: string;
      warnings?: string[];
    }>('POST', '/v1/schema/compare', {
      source,
      target,
      generate_migration: generateMigration,
    });
    const out: SchemaDiff = {
      compatible: res.compatible ?? true,
      changes: res.changes ?? [],
      warnings: res.warnings ?? [],
    };
    if (res.migration_sql !== undefined) out.migrationSql = res.migration_sql;
    return out;
  }

  async listActiveQueries(): Promise<ActiveQuery[]> {
    const data = await this.request<{ queries?: Array<Record<string, unknown>> }>('GET', '/v1/queries');
    return (data.queries ?? []).map((q) => {
      const aq: ActiveQuery = { queryId: String(q.query_id ?? q.id ?? '') };
      if (typeof q.sql === 'string') aq.sql = q.sql;
      if (typeof q.session_id === 'string') aq.sessionId = q.session_id;
      if (typeof q.branch === 'string') aq.branch = q.branch;
      if (typeof q.elapsed_ms === 'number') aq.elapsedMs = q.elapsed_ms;
      if (typeof q.status === 'string') aq.status = q.status;
      return aq;
    });
  }

  async cancelQuery(queryId: string): Promise<Record<string, unknown>> {
    return this.request('POST', `/v1/queries/${queryId}/cancel`);
  }

  /** @internal */
  _request<T>(
    method: string,
    path: string,
    body?: unknown,
    params?: Record<string, string>
  ): Promise<T> {
    return this.request(method, path, body, params);
  }

  /** @internal */
  get _defaultBranch(): string {
    return this.defaultBranch;
  }
}

class BranchAccessor {
  constructor(
    private readonly client: HeliosDB,
    readonly name: string
  ) {}

  table(name: string): TableQuery {
    return new TableQuery(this.client, this.name, name);
  }

  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>> {
    return this.client.query<T>(sql, params, { branch: this.name });
  }

  execute(sql: string, params?: unknown[]): Promise<number> {
    return this.client.execute(sql, params, { branch: this.name });
  }

  diff(target = 'main', table?: string): Promise<BranchDiff> {
    return this.client.diffBranch(this.name, target, table);
  }
}
