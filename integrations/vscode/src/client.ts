import axios, { AxiosInstance } from 'axios';

export interface Table {
    name: string;
    columns: Column[];
    rowCount?: number;
}

export interface Column {
    name: string;
    dataType: string;
    nullable: boolean;
    primaryKey: boolean;
}

export interface Branch {
    name: string;
    parent?: string | null;
    createdAt: string | number;
}

export interface VectorStore {
    name: string;
    dimensions: number;
    metric: string;
    count: number;
}

export interface QueryResult {
    rows: any[];
    columns: string[];
    rowCount: number;
}

export interface ExplainResult {
    plan: string;
    costs: {
        rows: number;
        cost: number;
    };
    optimizations: string[];
}

export interface VectorSearchResult {
    id: string;
    score: number;
    content?: string;
    metadata?: Record<string, any>;
}

export interface TimelineEvent {
    timestamp: string;
    type: string;
    details: Record<string, any>;
}

export interface ClientAuthConfig {
    apiKey?: string;
    jwtToken?: string;
    username?: string;
    password?: string;
    proxyUrl?: string;
    proxyAdminUrl?: string;
    tenantId?: string;
    codekbMcpUrl?: string;
}

export function encodeQueryParam(value: unknown): { type: string; value?: unknown } {
    if (value === null || value === undefined) return { type: 'null' };
    if (typeof value === 'boolean') return { type: 'boolean', value };
    if (typeof value === 'number') {
        if (Number.isInteger(value)) {
            if (value >= -2147483648 && value <= 2147483647) return { type: 'int4', value };
            return { type: 'int8', value };
        }
        return { type: 'float8', value };
    }
    if (typeof value === 'string') return { type: 'string', value };
    return { type: 'json', value };
}

function injectAsOfTimestamp(sql: string, timestamp: string): string {
    if (/\bAS\s+OF\b/i.test(sql)) return sql;
    const escaped = timestamp.replace(/'/g, "''");
    const match = /\bFROM\s+([A-Za-z_][A-Za-z0-9_."]*|"[^"]+"(?:\."[^"]+")?)/i.exec(sql);
    if (!match || match.index === undefined) return sql;
    const idx = match.index + match[0].length;
    return `${sql.slice(0, idx)} AS OF TIMESTAMP '${escaped}'${sql.slice(idx)}`;
}

function quoteIdent(name: string): string {
    return `"${name.replace(/"/g, '""')}"`;
}

function csvCell(v: unknown): string {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (/[",\n\r]/.test(s)) {
        return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
}

export class HeliosDBClient {
    private client: AxiosInstance;
    private currentBranch: string = 'main';
    private resumeToken: string | undefined;
    private mcpSessionId: string | undefined;
    private readonly proxyUrl: string;
    private readonly proxyAdminUrl: string;
    private readonly tenantId: string | undefined;
    private readonly codekbMcpUrl: string;
    private readonly apiKey: string | undefined;
    private readonly jwtToken: string | undefined;

    constructor(url: string, apiKeyOrCfg?: string | ClientAuthConfig) {
        const cfg: ClientAuthConfig =
            typeof apiKeyOrCfg === 'string'
                ? { apiKey: apiKeyOrCfg }
                : apiKeyOrCfg || {};

        this.apiKey = cfg.apiKey;
        this.jwtToken = cfg.jwtToken;
        this.proxyUrl = (cfg.proxyUrl || 'http://127.0.0.1:9093').replace(/\/$/, '');
        this.proxyAdminUrl = (cfg.proxyAdminUrl || 'http://127.0.0.1:9090').replace(/\/$/, '');
        this.tenantId = cfg.tenantId || undefined;
        this.codekbMcpUrl = (cfg.codekbMcpUrl || 'http://127.0.0.1:8765/mcp').replace(/\/$/, '');

        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            'User-Agent': 'heliosdb-vscode/3.0.0'
        };
        if (cfg.username) {
            const basic = 'Basic ' + Buffer.from(`${cfg.username}:${cfg.password || ''}`).toString('base64');
            if (cfg.jwtToken) {
                headers['X-HeliosDB-Authorization'] = basic;
                headers['Authorization'] = `Bearer ${cfg.jwtToken}`;
            } else {
                headers['Authorization'] = basic;
            }
        } else if (cfg.jwtToken) {
            headers['Authorization'] = `Bearer ${cfg.jwtToken}`;
        }
        if (cfg.apiKey) {
            headers['X-API-Key'] = cfg.apiKey;
        }

        this.client = axios.create({
            baseURL: url.replace(/\/$/, ''),
            headers
        });
    }

    async connect(): Promise<void> {
        const response = await this.client.get('/health');
        if (response.status !== 200) {
            throw new Error('Failed to connect to HeliosDB');
        }
    }

    setCurrentBranch(branch: string): void {
        this.currentBranch = branch;
    }

    getCurrentBranch(): string {
        return this.currentBranch;
    }

    async query(sql: string, params: any[] = []): Promise<QueryResult> {
        const response = await this.client.post(`/v1/branches/${this.currentBranch}/query`, {
            sql,
            params: params.map(encodeQueryParam)
        });
        const rows = response.data.rows || [];
        return {
            rows,
            columns: response.data.columns || [],
            rowCount: response.data.row_count ?? rows.length
        };
    }

    async execute(sql: string, params: any[] = []): Promise<{ statementType: string; affectedRows: number }> {
        const response = await this.client.post(`/v1/branches/${this.currentBranch}/execute`, {
            sql,
            params: params.map(encodeQueryParam)
        });
        return {
            statementType: response.data.statement_type || 'OTHER',
            affectedRows: response.data.affected_rows ?? 0
        };
    }

    async explain(sql: string): Promise<ExplainResult> {
        const response = await this.client.post(`/v1/branches/${this.currentBranch}/query`, {
            sql: `EXPLAIN ${sql}`,
            params: []
        });
        const rows = response.data.rows || [];
        const planText =
            response.data.plan ||
            rows.map((r: any) => (Array.isArray(r) ? r.join(' ') : Object.values(r).join(' '))).join('\n');

        return {
            plan: planText,
            costs: response.data.costs || { rows: rows.length, cost: 0 },
            optimizations: response.data.optimizations || []
        };
    }

    async listTables(): Promise<Table[]> {
        try {
            const listResp = await this.client.get(`/v1/${this.currentBranch}/tables`);
            const summaries: Array<{ name: string; column_count?: number; row_count?: number }> =
                listResp.data.tables || [];
            const tables: Table[] = [];
            for (const summary of summaries) {
                const detail = await this.client.get(
                    `/v1/${this.currentBranch}/tables/${encodeURIComponent(summary.name)}/data`,
                    { params: { limit: 0 } }
                );
                const cols = (detail.data.columns || []).map((c: any) => ({
                    name: c.name,
                    dataType: c.data_type || c.type || 'text',
                    nullable: c.nullable !== false,
                    primaryKey: Boolean(c.primary_key)
                }));
                tables.push({
                    name: summary.name,
                    columns: cols,
                    rowCount: summary.row_count
                });
            }
            return tables;
        } catch {
            const result = await this.query(
                `SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, ordinal_position`
            );
            const tableMap = new Map<string, Table>();
            for (const row of result.rows) {
                const tableName = row.table_name;
                if (!tableMap.has(tableName)) {
                    tableMap.set(tableName, { name: tableName, columns: [] });
                }
                tableMap.get(tableName)!.columns.push({
                    name: row.column_name,
                    dataType: row.data_type,
                    nullable: row.is_nullable === 'YES',
                    primaryKey: false
                });
            }
            return Array.from(tableMap.values());
        }
    }

    async listBranches(): Promise<Branch[]> {
        const response = await this.client.get('/v1/branches');
        return (response.data.branches || []).map((b: any) => ({
            name: b.name,
            parent: b.parent ?? b.parent_id ?? null,
            createdAt: typeof b.created_at === 'number'
                ? new Date(b.created_at < 1e12 ? b.created_at * 1000 : b.created_at).toISOString()
                : String(b.created_at || '')
        }));
    }

    async createBranch(name: string, fromBranch: string = 'main'): Promise<void> {
        await this.client.post('/v1/branches', {
            name,
            parent: fromBranch
        });
    }

    async mergeBranch(source: string, target: string, strategy: string = 'auto'): Promise<void> {
        await this.client.post(`/v1/branches/${source}/merge`, {
            target,
            strategy
        });
    }

    async deleteBranch(name: string): Promise<void> {
        await this.client.delete(`/v1/branches/${name}`);
    }

    async listVectorStores(): Promise<VectorStore[]> {
        const response = await this.client.get('/v1/vectors/stores');
        const list = response.data?.data ?? response.data?.stores ?? [];
        return list.map((s: any) => ({
            name: s.name,
            dimensions: s.dimensions ?? s.dimension ?? 0,
            metric: s.metric || 'cosine',
            count: s.vector_count ?? s.count ?? 0
        }));
    }

    async vectorSearch(
        store: string,
        query: string,
        topK: number = 10,
        minScore?: number
    ): Promise<VectorSearchResult[]> {
        const response = await this.client.post(`/v1/vectors/stores/${store}/search/text`, {
            text: query,
            top_k: topK,
            ...(minScore !== undefined ? { min_score: minScore } : {})
        });
        const payload = response.data?.data ?? response.data ?? {};
        return (payload.results || []).map((r: any) => ({
            id: r.id,
            score: r.score,
            content: r.content ?? r.metadata?.text ?? r.metadata?.content ?? '',
            metadata: r.metadata ?? {}
        }));
    }

    async nlQuery(question: string): Promise<{ sql: string; result: QueryResult }> {
        const tables = await this.listTables();
        const schemaDesc = tables
            .map(t => `${t.name}(${t.columns.map(c => `${c.name}:${c.dataType}`).join(', ')})`)
            .join('; ');
        const chatResp = await this.client.post('/v1/chat/completions', {
            messages: [
                {
                    role: 'system',
                    content: 'Generate a single read-only SQL SELECT query for HeliosDB Nano. Output raw SQL only.'
                },
                {
                    role: 'user',
                    content: `Tables (${this.currentBranch}): ${schemaDesc || 'none'}\nQuestion: ${question}`
                }
            ],
            temperature: 0
        });
        const rawSql = String(chatResp.data?.choices?.[0]?.message?.content || '')
            .replace(/^```(?:sql)?\s*/i, '')
            .replace(/\s*```$/i, '')
            .trim();
        const result = rawSql ? await this.query(rawSql) : { rows: [], columns: [], rowCount: 0 };
        return { sql: rawSql, result };
    }

    async exportTable(table: string, format: string): Promise<string> {
        const res = await this.client.get(
            `/v1/${this.currentBranch}/tables/${encodeURIComponent(table)}/data`,
            { params: { limit: 10000 } }
        );
        const rows: Record<string, unknown>[] = res.data?.rows || [];
        if (format === 'json') {
            return JSON.stringify(rows, null, 2);
        }
        const cols: string[] = (res.data?.columns || []).map((c: any) => c.name);
        const lines = [cols.map(csvCell).join(',')];
        for (const r of rows) {
            lines.push(cols.map(c => csvCell(r[c])).join(','));
        }
        return lines.join('\n');
    }

    async importData(table: string, data: Uint8Array, format: string): Promise<number> {
        const text = Buffer.from(data).toString('utf-8').trim();
        let rows: Record<string, unknown>[] = [];
        if (format === 'json') {
            const parsed = JSON.parse(text);
            rows = Array.isArray(parsed) ? parsed : [parsed];
        } else if (format === 'csv') {
            const lines = text.split(/\r?\n/).filter(Boolean);
            if (lines.length >= 2) {
                const headers = lines[0]!.split(',').map(h => h.trim().replace(/^"|"$/g, ''));
                for (let i = 1; i < lines.length; i++) {
                    const vals = lines[i]!.split(',').map(v => v.trim().replace(/^"|"$/g, ''));
                    const row: Record<string, unknown> = {};
                    headers.forEach((h, idx) => { row[h] = vals[idx] ?? null; });
                    rows.push(row);
                }
            }
        } else {
            throw new Error(`Import format '${format}' is not supported via HTTP JSON; convert to JSON or CSV.`);
        }
        const resp = await this.client.post(
            `/v1/${this.currentBranch}/tables/${encodeURIComponent(table)}/data`,
            { rows }
        );
        return resp.data?.inserted ?? rows.length;
    }

    async getTimeline(table: string): Promise<TimelineEvent[]> {
        try {
            const branches = await this.listBranches();
            return branches.map(b => ({
                timestamp: String(b.createdAt),
                type: `branch:${b.name}`,
                details: { table, parent: b.parent || 'root' }
            }));
        } catch {
            return [];
        }
    }

    async queryAt(sql: string, timestamp: string): Promise<QueryResult> {
        const effectiveSql = injectAsOfTimestamp(sql, timestamp);
        return this.query(effectiveSql);
    }

    async getSchema(): Promise<Record<string, Table>> {
        const tables = await this.listTables();
        const schema: Record<string, Table> = {};
        for (const table of tables) {
            schema[table.name] = table;
        }
        return schema;
    }

    async proxyQuery(sql: string): Promise<Record<string, any>> {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (this.tenantId) headers['X-Helios-Tenant'] = this.tenantId;
        if (this.resumeToken) headers['X-Helios-Resume-Token'] = this.resumeToken;
        const resp = await axios.post(`${this.proxyUrl}/sql`, { query: sql }, { headers });
        const tok = resp.headers['x-helios-resume-token'];
        if (typeof tok === 'string') this.resumeToken = tok;
        return resp.data;
    }

    async proxyVitals(): Promise<Record<string, any>> {
        const resp = await axios.get(`${this.proxyAdminUrl}/api/db/vitals`);
        return resp.data;
    }

    async proxyShards(): Promise<any> {
        const resp = await axios.get(`${this.proxyAdminUrl}/api/sharding/status`);
        return resp.data;
    }

    async codekbCall(action: string, params: Record<string, unknown> = {}): Promise<Record<string, any>> {
        const baseHeaders: Record<string, string> = {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream'
        };
        if (this.apiKey) baseHeaders['X-API-Key'] = this.apiKey;
        if (this.jwtToken) baseHeaders['Authorization'] = `Bearer ${this.jwtToken}`;

        if (!this.mcpSessionId) {
            const initResp = await axios.post(
                this.codekbMcpUrl,
                {
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'initialize',
                    params: {
                        protocolVersion: '2025-03-26',
                        capabilities: {},
                        clientInfo: { name: 'heliosdb-vscode', version: '3.0.0' }
                    }
                },
                { headers: baseHeaders }
            );
            const sid = initResp.headers['mcp-session-id'];
            if (typeof sid === 'string') this.mcpSessionId = sid;
            await axios.post(
                this.codekbMcpUrl,
                { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
                { headers: { ...baseHeaders, ...(this.mcpSessionId ? { 'Mcp-Session-Id': this.mcpSessionId } : {}) } }
            );
        }

        const callHeaders = {
            ...baseHeaders,
            ...(this.mcpSessionId ? { 'Mcp-Session-Id': this.mcpSessionId } : {})
        };
        const resp = await axios.post(
            this.codekbMcpUrl,
            {
                jsonrpc: '2.0',
                id: 2,
                method: 'tools/call',
                params: { name: 'helios', arguments: { action, args: params } }
            },
            { headers: callHeaders, responseType: 'text' }
        );
        const rawText = typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data);
        let rpcPayload: any;
        if (rawText.includes('data:')) {
            const lines = rawText.split(/\r?\n/).filter(l => l.trim().startsWith('data:'));
            const last = lines[lines.length - 1]!.trim().slice(5).trim();
            rpcPayload = JSON.parse(last);
        } else {
            rpcPayload = JSON.parse(rawText);
        }
        const firstText = rpcPayload?.result?.content?.[0]?.text;
        if (typeof firstText === 'string') {
            try { return JSON.parse(firstText); } catch { return { answer: firstText }; }
        }
        return rpcPayload;
    }

    tableSelectSql(table: string): string {
        return `SELECT * FROM ${quoteIdent(table)} LIMIT 100`;
    }
}
