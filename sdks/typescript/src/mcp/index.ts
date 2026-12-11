/**
 * Streamable HTTP MCP client and CodeKB-MCP v0.3.0 ('helios' gateway) client.
 */

import { HeliosDBError } from '../errors';

export interface AnswerCardV1 {
  schema: string;
  action?: string;
  query?: string;
  kind?: string;
  answer?: string;
  summary?: string;
  budget_tokens?: number;
  confidence?: string | number;
  citations?: Array<Record<string, unknown>>;
  evidence?: unknown[];
  symbols?: Array<Record<string, unknown>>;
  omitted?: unknown[];
  warnings?: string[];
  answer_card?: Record<string, unknown>;
  [key: string]: unknown;
}

export class MCPClient {
  private readonly endpointUrl: string;
  private readonly bearerToken?: string;
  private readonly apiKey?: string;
  public sessionId?: string;
  private nextId = 1;

  constructor(opts?: { endpointUrl?: string; bearerToken?: string; apiKey?: string }) {
    this.endpointUrl = (opts?.endpointUrl ?? 'http://127.0.0.1:8765/mcp').replace(/\/$/, '');
    if (opts?.bearerToken !== undefined) this.bearerToken = opts.bearerToken;
    if (opts?.apiKey !== undefined) this.apiKey = opts.apiKey;
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'User-Agent': 'heliosdb-typescript/4.0.0',
    };
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
    if (this.bearerToken) headers.Authorization = `Bearer ${this.bearerToken}`;
    if (this.apiKey) headers['X-API-Key'] = this.apiKey;
    return headers;
  }

  async rpc(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    const resp = await fetch(this.endpointUrl, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params: params ?? {} }),
    });
    const sid = resp.headers.get('Mcp-Session-Id') ?? resp.headers.get('mcp-session-id');
    if (sid) this.sessionId = sid;
    if (!resp.ok) {
      throw new HeliosDBError(`MCP HTTP error (${resp.status}): ${await resp.text()}`);
    }
    const ctype = (resp.headers.get('Content-Type') ?? '').toLowerCase();
    if (ctype.includes('text/event-stream')) {
      const text = await resp.text();
      let last: Record<string, unknown> | null = null;
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const jsonPart = trimmed.slice(5).trim();
        if (!jsonPart || jsonPart === '[DONE]') continue;
        last = JSON.parse(jsonPart) as Record<string, unknown>;
      }
      if (!last) throw new HeliosDBError('MCP SSE response contained no JSON-RPC payload');
      return last;
    }
    return (await resp.json()) as Record<string, unknown>;
  }

  async initialize(): Promise<Record<string, unknown>> {
    const res = await this.rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'heliosdb-typescript', version: '4.0.0' },
    });
    await fetch(this.endpointUrl, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
    });
    return (res.result as Record<string, unknown>) ?? {};
  }

  async listTools(): Promise<Record<string, unknown>[]> {
    if (!this.sessionId) await this.initialize();
    const payload = await this.rpc('tools/list', {});
    const res = (payload.result as { tools?: Record<string, unknown>[] }) ?? {};
    return res.tools ?? [];
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    if (!this.sessionId) await this.initialize();
    const payload = await this.rpc('tools/call', { name, arguments: args });
    if (payload.error) {
      const err = payload.error as { message?: string };
      throw new HeliosDBError(err.message ?? JSON.stringify(payload.error));
    }
    const result = (payload.result as { isError?: boolean; content?: Array<{ type?: string; text?: string }> }) ?? {};
    const firstText = result.content?.[0]?.text;
    if (result.isError) {
      throw new HeliosDBError(firstText ?? 'MCP tool error');
    }
    if (typeof firstText === 'string') {
      try {
        return JSON.parse(firstText);
      } catch {
        return firstText;
      }
    }
    return result;
  }
}

export class CodeKBClient {
  public readonly mcp: MCPClient;

  constructor(opts?: { endpointUrl?: string; bearerToken?: string; apiKey?: string }) {
    this.mcp = new MCPClient(opts);
  }

  async callAction(action: string, args: Record<string, unknown> = {}): Promise<AnswerCardV1> {
    const cleanArgs = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
    const raw = await this.mcp.callTool('helios', { action, args: cleanArgs });
    if (raw && typeof raw === 'object') {
      const obj = raw as AnswerCardV1;
      const nested =
        obj.answer_card && typeof obj.answer_card === 'object' ? obj.answer_card : undefined;
      const summary = obj.summary ?? (typeof nested?.summary === 'string' ? nested.summary : undefined);
      const kind = obj.kind ?? (typeof nested?.kind === 'string' ? nested.kind : undefined);
      const budget_tokens =
        obj.budget_tokens ??
        (typeof nested?.budget_tokens === 'number' ? nested.budget_tokens : undefined);
      const evidence =
        obj.evidence ?? (Array.isArray(nested?.evidence) ? (nested.evidence as unknown[]) : undefined);
      const omitted =
        obj.omitted ?? (Array.isArray(nested?.omitted) ? (nested.omitted as unknown[]) : undefined);
      return {
        ...obj,
        schema: obj.schema ?? 'helios.answer_card.v1',
        ...(kind !== undefined ? { kind } : {}),
        ...(summary !== undefined ? { summary } : {}),
        ...(budget_tokens !== undefined ? { budget_tokens } : {}),
        ...(evidence !== undefined ? { evidence } : {}),
        ...(omitted !== undefined ? { omitted } : {}),
        ...(obj.answer === undefined && summary !== undefined ? { answer: summary } : {}),
      };
    }
    return { schema: 'helios.answer_card.v1', answer: String(raw) };
  }

  ask(question: string, opts?: { mode?: string; budget_tokens?: number }): Promise<AnswerCardV1> {
    return this.callAction('ask', { question, ...(opts ?? {}) });
  }
  repoSummary(opts?: {
    detail?: string;
    limit?: number;
    query?: string;
    fields?: string[];
    budget_tokens?: number;
  }): Promise<AnswerCardV1> {
    return this.callAction('repo_summary', opts ?? {});
  }
  fileLookup(opts?: {
    path?: string;
    query?: string;
    include_content?: boolean;
    max_matches?: number;
    budget_tokens?: number;
  }): Promise<AnswerCardV1> {
    return this.callAction('file_lookup', opts ?? {});
  }
  docLookup(opts?: {
    path?: string;
    query?: string;
    include_content?: boolean;
    max_matches?: number;
    budget_tokens?: number;
  }): Promise<AnswerCardV1> {
    return this.callAction('doc_lookup', opts ?? {});
  }
  outlineFirst(
    query: string,
    opts?: { max_sections?: number; budget_tokens?: number }
  ): Promise<AnswerCardV1> {
    return this.callAction('outline_first', { query, ...(opts ?? {}) });
  }
  docDrill(
    section_id: number,
    opts?: { max_chunks?: number; budget_tokens?: number }
  ): Promise<AnswerCardV1> {
    return this.callAction('doc_drill', { section_id, ...(opts ?? {}) });
  }
  semanticFilter(
    query: string,
    opts?: {
      k?: number;
      where_lang?: string;
      where_kind?: string;
      where_path_glob?: string;
      budget_tokens?: number;
    }
  ): Promise<AnswerCardV1> {
    return this.callAction('semantic_filter', { query, ...(opts ?? {}) });
  }
  gitSummary(
    commit_a: string,
    commit_b: string,
    opts?: { paths?: string[]; budget_tokens?: number }
  ): Promise<AnswerCardV1> {
    return this.callAction('git_summary', { commit_a, commit_b, ...(opts ?? {}) });
  }
  symbolCard(
    qualified_name: string,
    opts?: { max_callers?: number; max_callees?: number }
  ): Promise<AnswerCardV1> {
    return this.callAction('symbol_card', { qualified_name, ...(opts ?? {}) });
  }
  listActions(): Promise<AnswerCardV1> {
    return this.callAction('list_actions');
  }
}
