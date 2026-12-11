/**
 * HeliosDB realtime subscriptions (/realtime/v1/websocket with Phoenix heartbeat)
 */

export type RealtimeEvent = 'INSERT' | 'UPDATE' | 'DELETE' | '*';

export interface RealtimePayload {
  type: string;
  table: string;
  schema: string;
  old_record?: Record<string, unknown>;
  record?: Record<string, unknown>;
  new_record?: Record<string, unknown>;
  commit_timestamp?: string;
}

export class RealtimeChannel {
  private ws: WebSocket | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private callbacks: Map<string, ((payload: RealtimePayload) => void)[]> = new Map();
  private readonly url: string;
  private readonly topic: string;

  constructor(url: string, topic: string) {
    this.url = url;
    this.topic = topic;
  }

  on(event: RealtimeEvent, callback: (payload: RealtimePayload) => void): this {
    const key = event === '*' ? 'all' : event;
    const existing = this.callbacks.get(key);
    if (existing) {
      existing.push(callback);
    } else {
      this.callbacks.set(key, [callback]);
    }
    return this;
  }

  subscribe(): this {
    this.ws = new WebSocket(this.url);
    this.ws.onopen = () => {
      this.ws?.send(
        JSON.stringify({
          event: 'phx_join',
          topic: `realtime:public:${this.topic}`,
          payload: {
            config: {
              postgres_changes: [{ event: '*', schema: 'public', table: this.topic }],
            },
          },
          ref: '1',
        })
      );
      this.heartbeatTimer = setInterval(() => {
        if (this.ws && this.ws.readyState === 1) {
          this.ws.send(JSON.stringify({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: 'hb' }));
        }
      }, 30000);
    };

    this.ws.onmessage = (msg) => {
      let data: { event?: string; payload?: RealtimePayload };
      try {
        data = JSON.parse(msg.data as string) as { event?: string; payload?: RealtimePayload };
      } catch {
        return;
      }
      if (data.event === 'postgres_changes' && data.payload) {
        const normalized: RealtimePayload = {
          ...data.payload,
          ...(data.payload.record || data.payload.new_record
            ? {
                record: data.payload.record ?? data.payload.new_record,
                new_record: data.payload.new_record ?? data.payload.record,
              }
            : {}),
        };
        const typeCallbacks = this.callbacks.get(normalized.type);
        if (typeCallbacks) {
          for (const cb of typeCallbacks) cb(normalized);
        }
        const allCallbacks = this.callbacks.get('all');
        if (allCallbacks) {
          for (const cb of allCallbacks) cb(normalized);
        }
      }
    };

    this.ws.onclose = () => {
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
    };
    return this;
  }

  unsubscribe(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.ws?.close();
    this.ws = null;
  }
}
