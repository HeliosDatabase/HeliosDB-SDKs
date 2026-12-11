/**
 * Branch operations and fluent query builder aligned with HeliosDB Nano v5
 */

import type { HeliosDB } from './heliosdb';
import type { BranchDiff, MergeResult, QueryResult } from '../types';

export function normalizeMergeStrategy(strategy: string): 'auto' | 'manual' | 'theirs' | 'ours' {
  switch (strategy.toLowerCase()) {
    case 'manual':
      return 'manual';
    case 'theirs':
    case 'target':
      return 'theirs';
    case 'ours':
    case 'source':
      return 'ours';
    case 'auto':
    case 'three_way':
    case 'fast_forward':
    case 'rebase':
    default:
      return 'auto';
  }
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export class BranchContext {
  /** @internal */
  _merged = false;

  constructor(
    private readonly client: HeliosDB,
    readonly name: string,
    readonly parent: string
  ) {}

  get merged(): boolean {
    return this._merged;
  }

  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>> {
    return this.client.query<T>(sql, params, { branch: this.name });
  }

  execute(sql: string, params?: unknown[]): Promise<number> {
    return this.client.execute(sql, params, { branch: this.name });
  }

  diff(target?: string, table?: string): Promise<BranchDiff> {
    return this.client.diffBranch(this.name, target ?? this.parent, table);
  }

  async merge(strategy: 'auto' | 'manual' | 'theirs' | 'ours' | 'fast_forward' | 'three_way' | 'rebase' = 'auto'): Promise<MergeResult> {
    const res = await this.client.mergeBranch(this.name, this.parent, strategy);
    this._merged = true;
    return res;
  }
}

export class TableQuery {
  private selectColumns?: string[];
  private whereClause?: Record<string, unknown>;
  private orderByColumn?: string;
  private orderDescending = false;
  private limitValue?: number;
  private offsetValue?: number;

  constructor(
    private readonly client: HeliosDB,
    private readonly branch: string,
    private readonly table: string
  ) {}

  select(columns?: string[]): this {
    if (columns !== undefined) this.selectColumns = columns;
    return this;
  }

  where(conditions: Record<string, unknown>): this {
    this.whereClause = conditions;
    return this;
  }

  orderBy(column: string, options?: { descending?: boolean }): this {
    this.orderByColumn = column;
    this.orderDescending = options?.descending ?? false;
    return this;
  }

  limit(n: number): this {
    this.limitValue = n;
    return this;
  }

  offset(n: number): this {
    this.offsetValue = n;
    return this;
  }

  private buildSql(): { sql: string; params: unknown[] } {
    const cols = this.selectColumns ? this.selectColumns.map(quoteIdent).join(', ') : '*';
    let sql = `SELECT ${cols} FROM ${quoteIdent(this.table)}`;
    const params: unknown[] = [];

    if (this.whereClause) {
      const conditions: string[] = [];
      let idx = 1;
      for (const [key, value] of Object.entries(this.whereClause)) {
        conditions.push(`${quoteIdent(key)} = $${idx}`);
        params.push(value);
        idx++;
      }
      sql += ` WHERE ${conditions.join(' AND ')}`;
    }

    if (this.orderByColumn) {
      sql += ` ORDER BY ${quoteIdent(this.orderByColumn)} ${this.orderDescending ? 'DESC' : 'ASC'}`;
    }
    if (this.limitValue !== undefined) {
      sql += ` LIMIT ${Math.trunc(this.limitValue)}`;
    }
    if (this.offsetValue !== undefined) {
      sql += ` OFFSET ${Math.trunc(this.offsetValue)}`;
    }
    return { sql, params };
  }

  async execute<T = Record<string, unknown>>(): Promise<QueryResult<T>> {
    const { sql, params } = this.buildSql();
    return this.client.query<T>(sql, params, { branch: this.branch });
  }

  async toObjects<T = Record<string, unknown>>(): Promise<T[]> {
    const result = await this.execute<T>();
    return result.toObjects();
  }
}
