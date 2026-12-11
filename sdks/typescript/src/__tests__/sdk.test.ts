import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CodeKBClient,
  HeliosDB,
  HintBuilder,
  ProxyAdminClient,
  ProxySQLClient,
  ShardError,
  buildProxyDSN,
  encodeQueryParam,
  hashHdbSlotV1,
  type ShardKeyValue,
} from '../index';

describe('Nano v5 wire contracts', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends dual Basic + Bearer auth headers, tagged params, and parses v5 QueryResult', async () => {
    const captured: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      captured.push({
        url: String(input),
        headers,
        body: String(init?.body ?? ''),
      });
      const url = String(input);
      if (url.endsWith('/v1/branches/main/query')) {
        return new Response(
          JSON.stringify({
            columns: ['id', 'active'],
            column_types: ['int4', 'boolean'],
            rows: [{ id: 1, active: true }],
            row_count: 1,
            execution_time_ms: 1.5,
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/v1/branches/main/execute')) {
        return new Response(
          JSON.stringify({ statement_type: 'UPDATE', affected_rows: 2, execution_time_ms: 0.7 }),
          { status: 200 }
        );
      }
      if (url.endsWith('/v1/main/tables')) {
        return new Response(JSON.stringify({ tables: [{ name: 'users', column_count: 2 }], total: 1 }), { status: 200 });
      }
      if (url.endsWith('/v1/vectors/stores/docs')) {
        return new Response(
          JSON.stringify({ success: true, data: { name: 'docs', dimensions: 3, metric: 'cosine', index_type: 'hnsw', vector_count: 1 } }),
          { status: 200 }
        );
      }
      if (url.endsWith('/v1/vectors/stores/docs/search/text')) {
        return new Response(
          JSON.stringify({ success: true, data: { results: [{ id: 'd1', score: 0.9, metadata: { text: 'Helios' } }] } }),
          { status: 200 }
        );
      }
      if (url.endsWith('/auth/v1/logout')) {
        return new Response(null, { status: 204 });
      }
      return new Response('{}', { status: 200 });
    });

    const db = new HeliosDB({
      url: 'http://nano.test:8080',
      username: 'alice',
      password: 'secret',
      jwtToken: 'jwt-1',
      apiKey: 'api-1',
      fetch: mockFetch as typeof fetch,
    });

    const res = await db.query('SELECT id, active FROM users WHERE id = $1 AND active = $2', [1, true], {
      asOf: '2026-01-01T00:00:00Z',
    });
    expect(res.toObjects()).toEqual([{ id: 1, active: true }]);
    expect(captured[0]!.headers['X-HeliosDB-Authorization']).toBe('Basic YWxpY2U6c2VjcmV0');
    expect(captured[0]!.headers.Authorization).toBe('Bearer jwt-1');
    expect(captured[0]!.headers['User-Agent']).toBe('heliosdb-typescript/4.0.0');

    const sentBody = JSON.parse(captured[0]!.body) as { sql: string; params: unknown[] };
    expect(sentBody.sql).toContain("AS OF TIMESTAMP '2026-01-01T00:00:00Z'");
    expect(sentBody.params).toEqual([
      { type: 'int4', value: 1 },
      { type: 'boolean', value: true },
    ]);

    expect(await db.execute('UPDATE users SET active = $1', [false])).toBe(2);
    expect((await db.listTables())[0]!.name).toBe('users');

    const ragHits = await db.rag('what is helios?', 'docs', { k: 2 });
    expect(ragHits[0]!.content).toBe('Helios');

    vi.stubGlobal('fetch', mockFetch);
    await db.auth.signOut('rt-xyz');
    const logoutCall = captured.find((c) => c.url.endsWith('/auth/v1/logout'));
    expect(JSON.parse(logoutCall!.body)).toEqual({ refresh_token: 'rt-xyz' });
  });

  it('encodes 64-bit integers and null tagged parameters cleanly', () => {
    expect(encodeQueryParam(null)).toEqual({ type: 'null' });
    expect(encodeQueryParam(true)).toEqual({ type: 'boolean', value: true });
    expect(encodeQueryParam(42)).toEqual({ type: 'int4', value: 42 });
    expect(encodeQueryParam(5000000000)).toEqual({ type: 'int8', value: 5000000000 });
  });
});

describe('hdb_slot_v1 sharding contract vectors', () => {
  const vectors: Array<[ShardKeyValue[], bigint, number]> = [
    [[], 0xef46db3751d8e999n, 10649],
    [[null], 0xe934a84adb052768n, 10088],
    [[1], 0x85189b32d04a4015n, 21],
    [[-1], 0x0c72a2d6abb7c8ffn, 2303],
    [[42], 0xdfa29505dcc19f67n, 8039],
    [[true], 0x52fc4823a13c997an, 6522],
    [[-0.0], 0x72707b1835bd39c5n, 14789],
    [[Number.NaN], 0xacf3f03ca89d1b8an, 7050],
    [[{ kind: 'numeric', value: '1.50' }], 0x1f87693640d99a81n, 6785],
    [['helios'], 0xf73b928f8d5bf83en, 14398],
    [[{ kind: 'date', value: '1970-01-01' }], 0xcc871430e72d4329n, 809],
    [['tenant-42', 1001], 0xfa9ad933da4eedcbn, 11723],
  ];

  it('matches all 12 frozen contract vectors', () => {
    for (const [vals, expectedHash, expectedSlot] of vectors) {
      const got = hashHdbSlotV1(vals);
      expect(got.hash).toBe(expectedHash);
      expect(got.slot).toBe(expectedSlot);
    }
  });

  it('throws ShardError on unsupported values', () => {
    expect(() => hashHdbSlotV1([{} as unknown as ShardKeyValue])).toThrow(ShardError);
  });
});

describe('Hrana, Proxy v3.3.2, and CodeKB-MCP v0.3.0 clients', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('handles Hrana /v2/pipeline baton, Proxy RYW tokens, hints, DSN, and CodeKB SSE', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = String(init?.body ?? '');
      calls.push({ url, headers, body });

      if (url.endsWith('/v2/pipeline')) {
        return new Response(
          JSON.stringify({
            baton: 'b-1',
            results: [
              {
                type: 'ok',
                response: {
                  type: 'execute',
                  result: {
                    cols: [{ name: 'n', decltype: 'INTEGER' }],
                    rows: [[{ type: 'integer', value: '7' }]],
                    affected_row_count: 1,
                  },
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/sql')) {
        return new Response(
          JSON.stringify({
            command: 'SELECT',
            fields: [{ name: 'ok', dataTypeID: 23 }],
            rows: [{ ok: 1 }],
            rowCount: 1,
            served_by: 'primary',
          }),
          { status: 200, headers: { 'X-Helios-Resume-Token': 'ryw-next' } }
        );
      }
      if (url.endsWith('/api/db/vitals')) {
        return new Response(JSON.stringify({ healthy_backends: 3 }), { status: 200 });
      }
      if (url.endsWith('/mcp')) {
        const rpc = JSON.parse(body) as { id?: number; method: string };
        if (rpc.method === 'initialize') {
          return new Response(
            JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2025-03-26' } }),
            { status: 200, headers: { 'Mcp-Session-Id': 'sid-9', 'Content-Type': 'application/json' } }
          );
        }
        if (rpc.method === 'notifications/initialized') {
          return new Response('{}', { status: 200 });
        }
        const card = {
          schema: 'helios.answer_card.v1',
          answer_card: {
            kind: 'ask',
            summary: 'Defined in hash.rs',
            budget_tokens: 1500,
            evidence: [{ path: 'src/hash.rs' }],
            omitted: [{ reason: 'budget', count: 2 }],
          },
        };
        return new Response(
          `data: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text: JSON.stringify(card) }] } })}\n`,
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        );
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', mockFetch);

    const db = new HeliosDB({ url: 'http://nano.test:8080', fetch: mockFetch as typeof fetch });
    const tx = db.pipelineTx('dev');
    const r = await tx.execute('SELECT 7 AS n');
    expect(r.toObjects()).toEqual([{ n: 7 }]);
    await tx.commit();

    const proxy = new ProxySQLClient({ tenantId: 't1', readConsistency: 'session' });
    const hint = new HintBuilder().route('primary').shardKey(42);
    const p1 = await proxy.execute('INSERT INTO t VALUES (1)', [], { hint });
    expect(p1.servedBy).toBe('primary');
    expect(proxy.resumeToken).toBe('ryw-next');
    const p2 = await proxy.execute('SELECT * FROM t');
    expect(p2.toObjects()).toEqual([{ ok: 1 }]);
    const firstProxyCall = calls.filter((c) => c.url.endsWith('/sql'))[0]!;
    expect(JSON.parse(firstProxyCall.body).query).toBe(
      '/*helios:route=primary,shard_key=42*/ INSERT INTO t VALUES (1)'
    );
    const secondProxyCall = calls.filter((c) => c.url.endsWith('/sql'))[1]!;
    expect(secondProxyCall.headers['X-Helios-Resume-Token']).toBe('ryw-next');
    expect(secondProxyCall.headers['X-Tenant-Id']).toBe('t1');

    const admin = new ProxyAdminClient();
    expect((await admin.vitals()).healthy_backends).toBe(3);

    expect(buildProxyDSN({ host: 'proxy.local', user: 'app', tenant: 't1' })).toContain(
      'options=-c+helios.tenant%3Dt1'
    );

    const kb = new CodeKBClient({ endpointUrl: 'http://kb.test:8765/mcp' });
    const card = await kb.ask('where is hash?');
    expect(card.kind).toBe('ask');
    expect(card.summary).toBe('Defined in hash.rs');
    expect(card.answer).toBe('Defined in hash.rs');
    expect(card.omitted).toEqual([{ reason: 'budget', count: 2 }]);
    expect(kb.mcp.sessionId).toBe('sid-9');
    const mcpCall = calls.filter((c) => c.url.endsWith('/mcp')).at(-1)!;
    expect(JSON.parse(mcpCall.body).params).toEqual({
      name: 'helios',
      arguments: { action: 'ask', args: { question: 'where is hash?' } },
    });
  });
});
