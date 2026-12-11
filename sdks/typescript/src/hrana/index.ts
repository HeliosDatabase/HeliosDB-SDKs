/**
 * Hrana v2 HTTP pipeline client (/v2/pipeline) for stateful SQL transactions.
 */

import { QueryError } from '../errors';

export type HranaValue =
  | { type: 'null' }
  | { type: 'integer'; value: string }
  | { type: 'float'; value: number }
  | { type: 'text'; value: string }
  | { type: 'blob'; base64: string };

export interface HranaStmtResult {
  columns: string[];
  columnTypes: Array<string | null>;
  rows: unknown[][];
  affectedRowCount: number;
  lastInsertRowid?: number | null;
  toObjects(): Record<string, unknown>[];
}

export function encodeHranaValue(val: unknown): HranaValue {
  if (val === null || val === undefined) return { type: 'null' };
  if (typeof val === 'boolean') return { type: 'integer', value: val ? '1' : '0' };
  if (typeof val === 'bigint') return { type: 'integer', value: val.toString() };
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return { type: 'integer', value: String(val) };
    return { type: 'float', value: val };
  }
  if (val instanceof Uint8Array) {
    return { type: 'blob', base64: Buffer.from(val).toString('base64') };
  }
  if (typeof val === 'string') return { type: 'text', value: val };
  return { type: 'text', value: JSON.stringify(val) };
}

export function decodeHranaValue(cell: unknown): unknown {
  if (!cell || typeof cell !== 'object') return cell;
  const c = cell as Record<string, unknown>;
  switch (c.type) {
    case 'null':
      return null;
    case 'integer':
      return Number(c.value ?? '0');
    case 'float':
      return Number(c.value ?? 0);
    case 'text':
      return String(c.value ?? '');
    case 'blob':
      return c.base64 ? Buffer.from(String(c.base64), 'base64') : Buffer.alloc(0);
    default:
      return c.value ?? null;
  }
}

export class PipelineTx {
  private baseUrl: string;
  private readonly headers: Record<string, string>;
  private readonly branch: string;
  private baton: string | null = null;
  private closed = false;

  constructor(baseUrl: string, headers: Record<string, string>, branch = 'main') {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.headers = { ...headers };
    this.branch = branch;
  }

  private async send(requests: unknown[]): Promise<HranaStmtResult[]> {
    if (this.closed) {
      throw new QueryError('Hrana pipeline transaction is already closed');
    }
    const headers: Record<string, string> = {
      ...this.headers,
      'Content-Type': 'application/json',
    };
    if (this.baton === null && this.branch) {
      headers['X-HeliosDB-Branch'] = this.branch;
    }
    const resp = await fetch(`${this.baseUrl}/v2/pipeline`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ baton: this.baton, requests }),
    });
    if (!resp.ok) {
      throw new QueryError(`Hrana request failed (${resp.status}): ${await resp.text()}`);
    }
    const payload = (await resp.json()) as {
      baton?: string | null;
      base_url?: string | null;
      results?: Array<{
        type?: string;
        error?: { message?: string; code?: string };
        response?: {
          type?: string;
          result?: {
            cols?: Array<{ name: string; decltype?: string | null }>;
            rows?: unknown[][];
            affected_row_count?: number;
            last_insert_rowid?: number | null;
          };
        };
      }>;
    };

    this.baton = payload.baton ?? null;
    if (payload.base_url) {
      this.baseUrl = payload.base_url.replace(/\/$/, '');
    }

    const out: HranaStmtResult[] = [];
    for (const entry of payload.results ?? []) {
      if (entry.type === 'error') {
        throw new QueryError(entry.error?.message ?? 'Hrana pipeline error');
      }
      if (entry.response?.type === 'execute') {
        const res = entry.response.result ?? {};
        const cols = (res.cols ?? []).map((c) => c.name);
        const colTypes = (res.cols ?? []).map((c) => c.decltype ?? null);
        const rows = (res.rows ?? []).map((row) => row.map(decodeHranaValue));
        const stmtRes: HranaStmtResult = {
          columns: cols,
          columnTypes: colTypes,
          rows,
          affectedRowCount: res.affected_row_count ?? 0,
          lastInsertRowid: res.last_insert_rowid ?? null,
          toObjects() {
            return rows.map((row) => {
              const obj: Record<string, unknown> = {};
              for (let i = 0; i < cols.length; i++) {
                obj[cols[i]!] = row[i];
              }
              return obj;
            });
          },
        };
        out.push(stmtRes);
      }
    }
    return out;
  }

  async execute(sql: string, args?: unknown[], wantRows = true): Promise<HranaStmtResult> {
    const encoded = (args ?? []).map(encodeHranaValue);
    const res = await this.send([
      { type: 'execute', stmt: { sql, args: encoded, want_rows: wantRows } },
    ]);
    return (
      res[0] ?? {
        columns: [],
        columnTypes: [],
        rows: [],
        affectedRowCount: 0,
        toObjects: () => [],
      }
    );
  }

  async commit(): Promise<void> {
    if (this.closed) return;
    await this.send([
      { type: 'execute', stmt: { sql: 'COMMIT', args: [], want_rows: false } },
      { type: 'close' },
    ]);
    this.closed = true;
  }

  async rollback(): Promise<void> {
    if (this.closed) return;
    await this.send([
      { type: 'execute', stmt: { sql: 'ROLLBACK', args: [], want_rows: false } },
      { type: 'close' },
    ]);
    this.closed = true;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    if (this.baton !== null) {
      await this.send([{ type: 'close' }]);
    }
    this.closed = true;
  }
}
