/**
 * Supabase / PostgREST-compatible fluent CRUD builder targeting /rest/v1/*
 */

export class QueryBuilder {
  private readonly table: string;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET';
  private _select = '*';
  private _body: unknown = undefined;
  private readonly _filters: Array<[string, string]> = [];
  private _order?: string;
  private _limit?: number;
  private _offset?: number;
  private readonly _prefer: string[] = [];
  private _isSingle = false;

  constructor(table: string, baseUrl: string, apiKey: string, fetchImpl?: typeof fetch) {
    this.table = table;
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl ?? globalThis.fetch;
  }

  select(columns = '*'): this {
    this.method = 'GET';
    this._select = columns;
    return this;
  }

  insert(
    rows: Record<string, unknown> | Record<string, unknown>[],
    opts?: { returning?: 'minimal' | 'representation' }
  ): this {
    this.method = 'POST';
    this._body = rows;
    this._prefer.push(`return=${opts?.returning ?? 'representation'}`);
    return this;
  }

  upsert(
    rows: Record<string, unknown> | Record<string, unknown>[],
    opts?: { onConflict?: string; ignoreDuplicates?: boolean; returning?: 'minimal' | 'representation' }
  ): this {
    this.method = 'POST';
    this._body = rows;
    this._prefer.push(`resolution=${opts?.ignoreDuplicates ? 'ignore-duplicates' : 'merge-duplicates'}`);
    this._prefer.push(`return=${opts?.returning ?? 'representation'}`);
    if (opts?.onConflict) {
      this._filters.push(['on_conflict', opts.onConflict]);
    }
    return this;
  }

  update(
    values: Record<string, unknown>,
    opts?: { returning?: 'minimal' | 'representation' }
  ): this {
    this.method = 'PATCH';
    this._body = values;
    this._prefer.push(`return=${opts?.returning ?? 'representation'}`);
    return this;
  }

  delete(opts?: { returning?: 'minimal' | 'representation' }): this {
    this.method = 'DELETE';
    this._prefer.push(`return=${opts?.returning ?? 'representation'}`);
    return this;
  }

  eq(col: string, val: unknown): this {
    this._filters.push([col, `eq.${val}`]);
    return this;
  }

  neq(col: string, val: unknown): this {
    this._filters.push([col, `neq.${val}`]);
    return this;
  }

  gt(col: string, val: unknown): this {
    this._filters.push([col, `gt.${val}`]);
    return this;
  }

  gte(col: string, val: unknown): this {
    this._filters.push([col, `gte.${val}`]);
    return this;
  }

  lt(col: string, val: unknown): this {
    this._filters.push([col, `lt.${val}`]);
    return this;
  }

  lte(col: string, val: unknown): this {
    this._filters.push([col, `lte.${val}`]);
    return this;
  }

  like(col: string, pattern: string): this {
    this._filters.push([col, `like.${pattern}`]);
    return this;
  }

  ilike(col: string, pattern: string): this {
    this._filters.push([col, `ilike.${pattern}`]);
    return this;
  }

  is(col: string, val: null | boolean): this {
    this._filters.push([col, `is.${val}`]);
    return this;
  }

  in(col: string, vals: unknown[]): this {
    this._filters.push([col, `in.(${vals.join(',')})`]);
    return this;
  }

  order(column: string, opts?: { ascending?: boolean }): this {
    this._order = `${column}.${opts?.ascending === false ? 'desc' : 'asc'}`;
    return this;
  }

  limit(n: number): this {
    this._limit = n;
    return this;
  }

  offset(n: number): this {
    this._offset = n;
    return this;
  }

  async execute(): Promise<{ data: unknown[]; error: string | null }> {
    const params = new URLSearchParams();
    if (this.method === 'GET' && this._select) {
      params.set('select', this._select);
    }
    for (const [k, v] of this._filters) {
      params.append(k, v);
    }
    if (this._order) params.set('order', this._order);
    if (this._limit !== undefined) params.set('limit', String(this._limit));
    if (this._offset !== undefined) params.set('offset', String(this._offset));

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: this._isSingle ? 'application/vnd.pgrst.object+json' : 'application/json',
    };
    if (this.apiKey) {
      headers['apikey'] = this.apiKey;
      headers['X-API-Key'] = this.apiKey;
    }
    if (this._prefer.length > 0) {
      headers['Prefer'] = this._prefer.join(', ');
    }

    const qs = params.toString();
    const url = `${this.baseUrl}/rest/v1/${this.table}${qs ? `?${qs}` : ''}`;

    try {
      const init: RequestInit = { method: this.method, headers };
      if (this._body !== undefined) {
        init.body = JSON.stringify(this._body);
      }
      const resp = await this.fetchImpl(url, init);
      if (!resp.ok) return { data: [], error: await resp.text() };
      const text = await resp.text();
      const parsed = text ? (JSON.parse(text) as unknown) : [];
      return { data: Array.isArray(parsed) ? parsed : [parsed], error: null };
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      return { data: [], error: message };
    }
  }

  then(
    resolve: (v: { data: unknown[]; error: string | null }) => void,
    reject?: (e: unknown) => void
  ): Promise<void> {
    return this.execute().then(resolve, reject);
  }

  async single(): Promise<{ data: unknown | null; error: string | null }> {
    this._isSingle = true;
    const result = await this.limit(1).execute();
    if (result.error) return { data: null, error: result.error };
    const first = result.data.length > 0 ? result.data[0] : null;
    if (first === null || first === undefined) {
      return { data: null, error: 'No rows returned' };
    }
    return { data: first, error: null };
  }

  async maybeSingle(): Promise<{ data: unknown | null; error: string | null }> {
    const result = await this.limit(1).execute();
    if (result.error) return { data: null, error: result.error };
    const first = result.data.length > 0 ? result.data[0] : null;
    return { data: first ?? null, error: null };
  }
}
