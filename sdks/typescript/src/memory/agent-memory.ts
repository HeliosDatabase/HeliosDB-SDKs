/**
 * Agent memory operations aligned with HeliosDB Nano v5 (/v1/agents/memory/*)
 */

import type { HeliosDB } from '../client/heliosdb';
import type { ContextWindow, MemoryMessage, MemorySearchResult, SessionInfo } from '../types';

export class AgentMemory {
  constructor(
    private readonly client: HeliosDB,
    readonly sessionId: string
  ) {}

  async createSession(opts?: { agentId?: string; metadata?: Record<string, unknown>; systemPrompt?: string }): Promise<SessionInfo> {
    const body: Record<string, unknown> = { session_id: this.sessionId };
    if (opts?.agentId !== undefined) body.agent_id = opts.agentId;
    if (opts?.metadata !== undefined) body.metadata = opts.metadata;
    if (opts?.systemPrompt !== undefined) body.system_prompt = opts.systemPrompt;
    const data = await this.client._request<{
      session_id: string;
      agent_id?: string;
      message_count?: number;
      summary?: string;
      metadata?: Record<string, unknown>;
    }>('POST', '/v1/agents/memory', body);
    const out: SessionInfo = {
      sessionId: data.session_id,
      messageCount: data.message_count ?? 0,
      metadata: data.metadata ?? {},
    };
    if (data.agent_id !== undefined) out.agentId = data.agent_id;
    if (data.summary !== undefined) out.summary = data.summary;
    return out;
  }

  async addMessage(
    role: 'user' | 'assistant' | 'system' | 'tool',
    content: string,
    options?: { metadata?: Record<string, unknown>; tokens?: number; name?: string }
  ): Promise<MemoryMessage> {
    const body: Record<string, unknown> = { role, content };
    if (options?.metadata !== undefined) body.metadata = options.metadata;
    if (options?.tokens !== undefined) body.tokens = options.tokens;
    if (options?.name !== undefined) body.name = options.name;
    const m = await this.client._request<{
      id?: string;
      role: 'user' | 'assistant' | 'system' | 'tool';
      content: string;
      metadata?: Record<string, unknown>;
      timestamp?: number | string;
    }>('POST', `/v1/agents/memory/${this.sessionId}/add`, body);
    return {
      id: m.id ?? '',
      role: m.role ?? role,
      content: m.content ?? content,
      metadata: m.metadata ?? {},
      timestamp: new Date(m.timestamp ?? Date.now()),
    };
  }

  async addMessagesBatch(messages: Array<{ role: string; content: string; metadata?: Record<string, unknown> }>): Promise<MemoryMessage[]> {
    const data = await this.client._request<{
      messages?: Array<{
        id?: string;
        role: 'user' | 'assistant' | 'system' | 'tool';
        content: string;
        metadata?: Record<string, unknown>;
        timestamp?: number | string;
      }>;
    }>('POST', `/v1/agents/memory/${this.sessionId}/messages/batch`, { messages });
    return (data.messages ?? []).map((m) => ({
      id: m.id ?? '',
      role: m.role,
      content: m.content,
      metadata: m.metadata ?? {},
      timestamp: new Date(m.timestamp ?? Date.now()),
    }));
  }

  async getMessages(limit = 50, offset = 0): Promise<MemoryMessage[]> {
    const data = await this.client._request<{
      messages?: Array<{
        id?: string;
        role: 'user' | 'assistant' | 'system' | 'tool';
        content: string;
        metadata?: Record<string, unknown>;
        timestamp?: number | string;
      }>;
    }>('GET', `/v1/agents/memory/${this.sessionId}/messages`, undefined, {
      limit: String(limit),
      offset: String(offset),
    });

    return (data.messages ?? []).map((m) => ({
      id: m.id ?? '',
      role: m.role,
      content: m.content,
      metadata: m.metadata ?? {},
      timestamp: new Date(m.timestamp ?? Date.now()),
    }));
  }

  async search(
    query: string,
    options?: { topK?: number; roleFilter?: string; minScore?: number }
  ): Promise<MemorySearchResult[]> {
    const body: Record<string, unknown> = { query, limit: options?.topK ?? 5 };
    if (options?.roleFilter !== undefined) body.role_filter = options.roleFilter;
    if (options?.minScore !== undefined) body.min_score = options.minScore;
    const data = await this.client._request<{
      results?: Array<{
        message: {
          id?: string;
          role: 'user' | 'assistant' | 'system' | 'tool';
          content: string;
          metadata?: Record<string, unknown>;
          timestamp?: number | string;
        };
        score: number;
        index?: number;
      }>;
    }>('POST', `/v1/agents/memory/${this.sessionId}/search`, body);

    return (data.results ?? []).map((r) => {
      const hit: MemorySearchResult = {
        message: {
          id: r.message.id ?? '',
          role: r.message.role,
          content: r.message.content,
          metadata: r.message.metadata ?? {},
          timestamp: new Date(r.message.timestamp ?? Date.now()),
        },
        score: r.score,
      };
      if (r.index !== undefined) hit.index = r.index;
      return hit;
    });
  }

  async clear(opts?: { keepLast?: number; keepSystem?: boolean }): Promise<number> {
    const body: Record<string, unknown> = {};
    if (opts?.keepLast !== undefined) body.keep_last = opts.keepLast;
    if (opts?.keepSystem !== undefined) body.keep_system = opts.keepSystem;
    const res = await this.client._request<{ deleted_count?: number }>(
      'POST',
      `/v1/agents/memory/${this.sessionId}/clear`,
      body
    );
    return res.deleted_count ?? 0;
  }

  async summarize(maxLength?: number): Promise<string> {
    const body = maxLength !== undefined ? { max_length: maxLength } : {};
    const res = await this.client._request<{ summary?: string }>(
      'POST',
      `/v1/agents/memory/${this.sessionId}/summarize`,
      body
    );
    return res.summary ?? '';
  }

  async getContext(opts?: { maxTokens?: number; includeSystem?: boolean; includeSummary?: boolean }): Promise<ContextWindow> {
    const res = await this.client._request<{
      messages?: Array<{
        id?: string;
        role: 'user' | 'assistant' | 'system' | 'tool';
        content: string;
        metadata?: Record<string, unknown>;
        timestamp?: number | string;
      }>;
      token_count?: number;
      truncated?: boolean;
      summary_included?: boolean;
    }>('POST', `/v1/agents/memory/${this.sessionId}/context`, {
      max_tokens: opts?.maxTokens ?? 4096,
      include_system: opts?.includeSystem ?? true,
      include_summary: opts?.includeSummary ?? true,
    });
    return {
      messages: (res.messages ?? []).map((m) => ({
        id: m.id ?? '',
        role: m.role,
        content: m.content,
        metadata: m.metadata ?? {},
        timestamp: new Date(m.timestamp ?? Date.now()),
      })),
      tokenCount: res.token_count ?? 0,
      truncated: res.truncated ?? false,
      summaryIncluded: res.summary_included ?? false,
    };
  }

  async fork(newSessionId: string, upToIndex?: number): Promise<AgentMemory> {
    const body: Record<string, unknown> = { new_session_id: newSessionId };
    if (upToIndex !== undefined) body.up_to_index = upToIndex;
    await this.client._request('POST', `/v1/agents/memory/${this.sessionId}/fork`, body);
    return new AgentMemory(this.client, newSessionId);
  }

  async saveContext(inputs: Record<string, unknown>, outputs: Record<string, unknown>): Promise<void> {
    const userInput = (inputs.input as string) ?? JSON.stringify(inputs);
    const assistantOutput = (outputs.output as string) ?? JSON.stringify(outputs);
    await this.addMessage('user', userInput);
    await this.addMessage('assistant', assistantOutput);
  }

  async loadMemoryVariables(): Promise<{ history: string }> {
    const messages = await this.getMessages();
    const history = messages
      .map((m) => {
        switch (m.role) {
          case 'user':
            return `Human: ${m.content}`;
          case 'assistant':
            return `AI: ${m.content}`;
          default:
            return `${m.role.charAt(0).toUpperCase() + m.role.slice(1)}: ${m.content}`;
        }
      })
      .join('\n');
    return { history };
  }
}
