/**
 * HeliosDB Proxy v3.3.2 SQL HTTP (:9093), Admin (:9090), HintBuilder, and PG DSN helpers.
 */

import { QueryError } from '../errors';

export interface ProxySQLConfig {
  baseUrl?: string;
  tenantId?: string;
  tenantHeader?: string;
  readConsistency?: string;
  role?: string;
  arrayMode?: boolean;
  apiKey?: string;
  bearerToken?: string;
}

export interface ProxySQLField {
  name: string;
  dataTypeID?: number;
}

export interface ProxySQLResult {
  command: string;
  fields: ProxySQLField[];
  columns: string[];
  rows: unknown[];
  rowCount: number;
  rowsAffected: number;
  executionTimeMs: number;
  servedBy?: string;
  shardId?: string;
  resumeToken?: string;
  commitLsn?: string;
  cacheStatus?: string;
  toObjects(): Record<string, unknown>[];
}

export class HintBuilder {
  private readonly directives: Array<[string, string]> = [];

  route(target = 'primary'): this {
    this.directives.push(['route', target]);
    return this;
  }

  read(target = 'standby'): this {
    this.directives.push(['route', target]);
    return this;
  }

  cache(mode = 'semantic'): this {
    this.directives.push(['cache', mode]);
    return this;
  }

  cacheTtl(ttl: string | number): this {
    this.directives.push(['cache_ttl', String(ttl)]);
    return this;
  }

  branch(name: string): this {
    this.directives.push(['branch', name]);
    return this;
  }

  minLsn(lsn: string): this {
    this.directives.push(['min_lsn', lsn]);
    return this;
  }

  resumeToken(token: string): this {
    this.directives.push(['resume_token', token]);
    return this;
  }

  priority(prio: string): this {
    this.directives.push(['priority', prio]);
    return this;
  }

  consistency(level = 'session'): this {
    this.directives.push(['consistency', level]);
    return this;
  }

  tenant(tenantId: string): this {
    this.directives.push(['tenant', tenantId]);
    return this;
  }

  shard(shardId: string): this {
    this.directives.push(['shard', shardId]);
    return this;
  }

  shardKey(key: string | number | bigint): this {
    this.directives.push(['shard_key', String(key)]);
    return this;
  }

  timeoutMs(ms: number): this {
    this.directives.push(['timeout_ms', String(ms)]);
    return this;
  }

  custom(key: string, value: string | number | boolean): this {
    this.directives.push([key, String(value)]);
    return this;
  }

  buildComment(): string {
    if (this.directives.length === 0) return '';
    return `/*helios:${this.directives.map(([k, v]) => `${k}=${v}`).join(',')}*/`;
  }

  apply(sql: string): string {
    const comment = this.buildComment();
    return comment ? `${comment} ${sql}` : sql;
  }
}

export function buildProxyDSN(opts: {
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  database?: string;
  branch?: string;
  tenant?: string;
  consistency?: string;
  minLsn?: string;
  resumeToken?: string;
  priority?: string;
  agentId?: string;
  modelId?: string;
  sslmode?: string;
  applicationName?: string;
}): string {
  const host = opts.host ?? '127.0.0.1';
  const port = opts.port ?? 6432;
  const user = opts.user ?? 'helios';
  const baseDb = opts.database ?? 'heliosdb';
  const db = opts.branch && !baseDb.includes('@') ? `${baseDb}@${opts.branch}` : baseDb;
  const auth = opts.password !== undefined ? `${user}:${opts.password}` : user;
  const params = new URLSearchParams();
  const gucOpts: string[] = [];
  const pairs: Array<[string, string | undefined]> = [
    ['tenant', opts.tenant],
    ['consistency', opts.consistency],
    ['min_lsn', opts.minLsn],
    ['resume_token', opts.resumeToken],
    ['priority', opts.priority],
    ['agent_id', opts.agentId],
    ['model_id', opts.modelId],
  ];
  for (const [k, v] of pairs) {
    if (v) gucOpts.push(`-c helios.${k}=${v}`);
  }
  if (gucOpts.length > 0) params.set('options', gucOpts.join(' '));
  if (opts.sslmode) params.set('sslmode', opts.sslmode);
  if (opts.applicationName) params.set('application_name', opts.applicationName);
  const qs = params.toString();
  return `postgresql://${auth}@${host}:${port}/${db}${qs ? `?${qs}` : ''}`;
}

export class ProxySQLClient {
  private readonly baseUrl: string;
  private readonly tenantId?: string;
  private readonly tenantHeader: string;
  private readonly readConsistency?: string;
  private readonly role?: string;
  private readonly arrayMode: boolean;
  private readonly apiKey?: string;
  private readonly bearerToken?: string;
  public resumeToken?: string;
  public minLsn?: string;
  public lastCacheStatus?: string;

  constructor(config: ProxySQLConfig = {}) {
    this.baseUrl = (config.baseUrl ?? 'http://127.0.0.1:9093').replace(/\/$/, '');
    this.tenantHeader = config.tenantHeader || 'X-Tenant-Id';
    this.arrayMode = Boolean(config.arrayMode);
    if (config.tenantId !== undefined) this.tenantId = config.tenantId;
    if (config.readConsistency !== undefined) this.readConsistency = config.readConsistency;
    if (config.role !== undefined) this.role = config.role;
    if (config.apiKey !== undefined) this.apiKey = config.apiKey;
    if (config.bearerToken !== undefined) this.bearerToken = config.bearerToken;
  }

  async execute(
    sql: string,
    params?: unknown[],
    opts?: {
      tenantId?: string;
      readConsistency?: string;
      resumeToken?: string;
      hint?: HintBuilder;
    }
  ): Promise<ProxySQLResult> {
    const finalSql = opts?.hint ? opts.hint.apply(sql) : sql;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'heliosdb-typescript/4.0.0',
    };
    const tenant = opts?.tenantId ?? this.tenantId;
    const consistency = opts?.readConsistency ?? this.readConsistency;
    const token = opts?.resumeToken ?? this.resumeToken;
    if (this.role) headers['X-Helios-Role'] = this.role;
    if (tenant) headers[this.tenantHeader] = tenant;
    if (consistency) headers['X-Helios-Read-Consistency'] = consistency;
    if (this.arrayMode) headers['Neon-Array-Mode'] = 'true';
    if (token) {
      headers['X-Helios-Resume-Token'] = token;
    } else if (this.minLsn) {
      headers['X-Helios-Min-LSN'] = this.minLsn;
    }
    if (this.apiKey) headers['X-API-Key'] = this.apiKey;
    if (this.bearerToken) headers['Authorization'] = `Bearer ${this.bearerToken}`;

    const body: Record<string, unknown> = { query: finalSql };
    if (params && params.length > 0) body.params = params;

    const resp = await fetch(`${this.baseUrl}/sql`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    if (!resp.ok) {
      throw new QueryError(`Proxy /sql failed (${resp.status}): ${await resp.text()}`, finalSql);
    }
    const respToken = resp.headers.get('X-Helios-Resume-Token') ?? undefined;
    const commitLsn = resp.headers.get('X-Helios-Commit-LSN') ?? undefined;
    const cacheStatus = resp.headers.get('X-Helios-Cache') ?? undefined;
    if (respToken) this.resumeToken = respToken;
    if (commitLsn) this.minLsn = commitLsn;
    if (cacheStatus) this.lastCacheStatus = cacheStatus;

    const data = (await resp.json()) as {
      error?: string;
      command?: string;
      fields?: ProxySQLField[];
      columns?: Array<string | { name: string }>;
      rows?: unknown[];
      rowCount?: number;
      row_count?: number;
      rows_affected?: number;
      execution_time_ms?: number;
      served_by?: string;
      shard_id?: string;
      resume_token?: string;
    };
    if (data.error) throw new QueryError(data.error, finalSql);

    const fields = data.fields ?? [];
    const rows = data.rows ?? [];
    let cols: string[] = [];
    if (fields.length > 0) {
      cols = fields.map((f) => f.name);
    } else if (data.columns && data.columns.length > 0) {
      cols = data.columns.map((c) => (typeof c === 'string' ? c : c.name));
    } else if (rows.length > 0 && rows[0] && typeof rows[0] === 'object' && !Array.isArray(rows[0])) {
      cols = Object.keys(rows[0] as Record<string, unknown>);
    }

    const rowCount = data.rowCount ?? data.row_count ?? rows.length;
    const effectiveToken = respToken ?? data.resume_token;
    const result: ProxySQLResult = {
      command: data.command ?? '',
      fields,
      columns: cols,
      rows,
      rowCount,
      rowsAffected: data.rows_affected ?? data.rowCount ?? 0,
      executionTimeMs: data.execution_time_ms ?? 0,
      toObjects() {
        return rows.map((row) => {
          if (row && typeof row === 'object' && !Array.isArray(row)) {
            return { ...(row as Record<string, unknown>) };
          }
          const arr = Array.isArray(row) ? row : [];
          const obj: Record<string, unknown> = {};
          for (let i = 0; i < cols.length; i++) obj[cols[i]!] = arr[i];
          return obj;
        });
      },
    };
    if (data.served_by !== undefined) result.servedBy = data.served_by;
    if (data.shard_id !== undefined) result.shardId = data.shard_id;
    if (effectiveToken !== undefined) result.resumeToken = effectiveToken;
    if (commitLsn !== undefined) result.commitLsn = commitLsn;
    if (cacheStatus !== undefined) result.cacheStatus = cacheStatus;
    return result;
  }
}

export class ProxyAdminClient {
  private readonly baseUrl: string;
  private readonly adminToken?: string;

  constructor(baseUrl = 'http://127.0.0.1:9090', adminToken?: string) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    if (adminToken !== undefined) this.adminToken = adminToken;
  }

  private async getJson<T = Record<string, unknown>>(path: string): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (this.adminToken) headers.Authorization = `Bearer ${this.adminToken}`;
    const resp = await fetch(`${this.baseUrl}${path}`, { headers });
    if (!resp.ok) {
      throw new QueryError(`Proxy admin GET ${path} failed (${resp.status}): ${await resp.text()}`);
    }
    return (await resp.json()) as T;
  }

  private async postJson<T = Record<string, unknown>>(
    path: string,
    payload: Record<string, unknown>
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    if (this.adminToken) headers.Authorization = `Bearer ${this.adminToken}`;
    const resp = await fetch(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      throw new QueryError(`Proxy admin POST ${path} failed (${resp.status}): ${await resp.text()}`);
    }
    return (await resp.json()) as T;
  }

  health(): Promise<Record<string, unknown>> {
    return this.getJson('/health');
  }
  healthReady(): Promise<Record<string, unknown>> {
    return this.getJson('/health/ready');
  }
  healthLive(): Promise<Record<string, unknown>> {
    return this.getJson('/health/live');
  }
  stats(): Promise<Record<string, unknown>> {
    return this.getJson('/api/stats');
  }
  status(): Promise<Record<string, unknown>> {
    return this.stats();
  }
  metrics(): Promise<Record<string, unknown>> {
    return this.getJson('/metrics');
  }
  metricsJson(): Promise<Record<string, unknown>> {
    return this.metrics();
  }
  dbVitals(): Promise<Record<string, unknown>> {
    return this.getJson('/api/db/vitals');
  }
  vitals(): Promise<Record<string, unknown>> {
    return this.dbVitals();
  }
  topology(): Promise<Record<string, unknown>> {
    return this.getJson('/topology');
  }
  shardingStatus(): Promise<unknown> {
    return this.getJson('/api/sharding/status');
  }
  shards(): Promise<unknown> {
    return this.shardingStatus();
  }
  shardingSkew(): Promise<unknown> {
    return this.getJson('/api/sharding/skew');
  }
  shardingAdvisor(): Promise<unknown> {
    return this.getJson('/api/sharding/advisor');
  }
  plugins(): Promise<unknown> {
    return this.getJson('/plugins');
  }
  executeSql(query: string): Promise<Record<string, unknown>> {
    return this.postJson('/api/sql', { query });
  }
}
