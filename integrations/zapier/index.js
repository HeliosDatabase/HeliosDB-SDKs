/**
 * HeliosDB Zapier Integration (v3.0.0)
 *
 * Supports Nano v5.0.1, Proxy v3.3.2, and CodeKB-MCP v0.3.0.
 */

const { version } = require('./package.json');

const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;

const encodeQueryParam = (value) => {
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
};

// Before-request middleware attaches auth headers (including test() request)
const addAuthHeaders = (request, z, bundle) => {
  request.headers = request.headers || {};
  request.headers['User-Agent'] = `heliosdb-zapier/${version}`;
  if (bundle.authData) {
    if (bundle.authData.username) {
      const basic = 'Basic ' + Buffer.from(`${bundle.authData.username}:${bundle.authData.password || ''}`).toString('base64');
      if (bundle.authData.jwt_token) {
        request.headers['X-HeliosDB-Authorization'] = basic;
        request.headers.Authorization = `Bearer ${bundle.authData.jwt_token}`;
      } else {
        request.headers.Authorization = basic;
      }
    } else if (bundle.authData.jwt_token) {
      request.headers.Authorization = `Bearer ${bundle.authData.jwt_token}`;
    }
    if (bundle.authData.api_key) {
      request.headers['X-API-Key'] = bundle.authData.api_key;
    }
  }
  return request;
};

const authentication = {
  type: 'custom',
  test: {
    url: '{{bundle.authData.url}}/health',
    method: 'GET',
  },
  fields: [
    { key: 'url', label: 'HeliosDB Nano URL', type: 'string', required: true, default: 'http://127.0.0.1:8080' },
    { key: 'api_key', label: 'API Key', type: 'string', required: false },
    { key: 'jwt_token', label: 'JWT Bearer Token', type: 'string', required: false },
    { key: 'username', label: 'Basic Username', type: 'string', required: false },
    { key: 'password', label: 'Basic Password', type: 'password', required: false },
    { key: 'proxy_url', label: 'HeliosDB Proxy URL', type: 'string', required: false, default: 'http://127.0.0.1:9093' },
    { key: 'tenant_id', label: 'Proxy Tenant ID', type: 'string', required: false },
    { key: 'codekb_mcp_url', label: 'CodeKB-MCP URL', type: 'string', required: false, default: 'http://127.0.0.1:8765/mcp' },
  ],
  connectionLabel: (z, bundle) => bundle.authData.url,
};

const makeRequest = async (z, bundle, options) => {
  const baseUrl = (options.baseUrlOverride || bundle.authData.url || '').replace(/\/$/, '');
  const response = await z.request({
    ...options,
    url: `${baseUrl}${options.url}`,
    headers: { 'Content-Type': 'application/json', ...options.headers },
  });
  return response.data;
};

// Triggers
const newRowTrigger = {
  key: 'new_row',
  noun: 'Row',
  display: { label: 'New Row', description: 'Triggers when a new row is inserted into a table.' },
  operation: {
    inputFields: [
      { key: 'table', label: 'Table', type: 'string', required: true },
      { key: 'branch', label: 'Branch', type: 'string', default: 'main' },
    ],
    perform: async (z, bundle) => {
      const branch = bundle.inputData.branch || 'main';
      const result = await makeRequest(z, bundle, {
        url: `/v1/branches/${encodeURIComponent(branch)}/query`,
        method: 'POST',
        body: { sql: `SELECT * FROM ${quoteIdent(bundle.inputData.table)} ORDER BY created_at DESC LIMIT 10`, params: [] },
      });
      return result.rows || [];
    },
    sample: { id: 1, name: 'Sample Row', created_at: '2026-01-01T00:00:00Z' },
  },
};

const queryResultsTrigger = {
  key: 'query_results',
  noun: 'Query Result',
  display: { label: 'Query Results', description: 'Triggers with results from a custom SQL query.' },
  operation: {
    inputFields: [
      { key: 'sql', label: 'SQL Query', type: 'text', required: true },
      { key: 'branch', label: 'Branch', type: 'string', default: 'main' },
    ],
    perform: async (z, bundle) => {
      const branch = bundle.inputData.branch || 'main';
      const result = await makeRequest(z, bundle, {
        url: `/v1/branches/${encodeURIComponent(branch)}/query`,
        method: 'POST',
        body: { sql: bundle.inputData.sql, params: [] },
      });
      return result.rows || [];
    },
    sample: { id: 1, result: 'Sample Result' },
  },
};

const vectorSearchTrigger = {
  key: 'vector_match',
  noun: 'Vector Match',
  display: { label: 'Vector Search Match', description: 'Triggers when vector text search finds matching documents.' },
  operation: {
    inputFields: [
      { key: 'store_name', label: 'Vector Store', type: 'string', required: true },
      { key: 'query_text', label: 'Search Query', type: 'string', required: true },
      { key: 'min_score', label: 'Minimum Score', type: 'number', default: '0.8' },
      { key: 'top_k', label: 'Max Results', type: 'integer', default: '5' },
    ],
    perform: async (z, bundle) => {
      const result = await makeRequest(z, bundle, {
        url: `/v1/vectors/stores/${encodeURIComponent(bundle.inputData.store_name)}/search/text`,
        method: 'POST',
        body: {
          text: bundle.inputData.query_text,
          top_k: Number(bundle.inputData.top_k || 5),
          min_score: Number(bundle.inputData.min_score || 0.8),
        },
      });
      const data = result.data || result;
      return data.results || [];
    },
    sample: { id: 'doc_123', score: 0.95, metadata: { text: 'Sample matching document' } },
  },
};

// Actions
const executeQueryAction = {
  key: 'execute_query',
  noun: 'Query',
  display: { label: 'Execute SQL Query', description: 'Execute a SQL query against HeliosDB Nano.' },
  operation: {
    inputFields: [
      { key: 'sql', label: 'SQL Query', type: 'text', required: true },
      { key: 'params', label: 'Parameters (JSON Array)', type: 'string', required: false },
      { key: 'branch', label: 'Branch', type: 'string', default: 'main' },
    ],
    perform: async (z, bundle) => {
      const branch = bundle.inputData.branch || 'main';
      const rawParams = bundle.inputData.params ? JSON.parse(bundle.inputData.params) : [];
      const result = await makeRequest(z, bundle, {
        url: `/v1/branches/${encodeURIComponent(branch)}/query`,
        method: 'POST',
        body: { sql: bundle.inputData.sql, params: rawParams.map(encodeQueryParam) },
      });
      return { success: true, rows: result.rows || [], columns: result.columns || [], row_count: result.row_count ?? (result.rows ? result.rows.length : 0) };
    },
    sample: { success: true, rows: [{ id: 1, name: 'Sample' }], columns: ['id', 'name'], row_count: 1 },
  },
};

const executeStatementAction = {
  key: 'execute_statement',
  noun: 'Statement',
  display: { label: 'Execute SQL Statement', description: 'Execute DDL/DML SQL via /execute.' },
  operation: {
    inputFields: [
      { key: 'sql', label: 'SQL Statement', type: 'text', required: true },
      { key: 'params', label: 'Parameters (JSON Array)', type: 'string', required: false },
      { key: 'branch', label: 'Branch', type: 'string', default: 'main' },
    ],
    perform: async (z, bundle) => {
      const branch = bundle.inputData.branch || 'main';
      const rawParams = bundle.inputData.params ? JSON.parse(bundle.inputData.params) : [];
      const result = await makeRequest(z, bundle, {
        url: `/v1/branches/${encodeURIComponent(branch)}/execute`,
        method: 'POST',
        body: { sql: bundle.inputData.sql, params: rawParams.map(encodeQueryParam) },
      });
      return { success: true, statement_type: result.statement_type, affected_rows: result.affected_rows ?? 0 };
    },
    sample: { success: true, statement_type: 'UPDATE', affected_rows: 1 },
  },
};

const insertRowAction = {
  key: 'insert_row',
  noun: 'Row',
  display: { label: 'Insert Row', description: 'Insert a new row via /v1/:branch/tables/:table/data.' },
  operation: {
    inputFields: [
      { key: 'table', label: 'Table', type: 'string', required: true },
      { key: 'data', label: 'Row Data (JSON)', type: 'string', required: true },
      { key: 'branch', label: 'Branch', type: 'string', default: 'main' },
    ],
    perform: async (z, bundle) => {
      const branch = bundle.inputData.branch || 'main';
      const data = JSON.parse(bundle.inputData.data);
      const result = await makeRequest(z, bundle, {
        url: `/v1/${encodeURIComponent(branch)}/tables/${encodeURIComponent(bundle.inputData.table)}/data`,
        method: 'POST',
        body: { rows: Array.isArray(data) ? data : [data] },
      });
      return { success: true, inserted: result.inserted ?? 1 };
    },
    sample: { success: true, inserted: 1 },
  },
};

const vectorSearchAction = {
  key: 'vector_search',
  noun: 'Search Result',
  display: { label: 'Vector Search', description: 'Search for similar documents using /search/text.' },
  operation: {
    inputFields: [
      { key: 'store_name', label: 'Vector Store', type: 'string', required: true },
      { key: 'query', label: 'Search Query', type: 'string', required: true },
      { key: 'top_k', label: 'Max Results', type: 'integer', default: '10' },
    ],
    perform: async (z, bundle) => {
      const result = await makeRequest(z, bundle, {
        url: `/v1/vectors/stores/${encodeURIComponent(bundle.inputData.store_name)}/search/text`,
        method: 'POST',
        body: { text: bundle.inputData.query, top_k: Number(bundle.inputData.top_k || 10) },
      });
      const data = result.data || result;
      const hits = data.results || [];
      return { results: hits, count: hits.length };
    },
    sample: { results: [{ id: 'doc_1', score: 0.95, metadata: { text: 'Similar document' } }], count: 1 },
  },
};

const storeTextAction = {
  key: 'store_text',
  noun: 'Document',
  display: { label: 'Store Text', description: 'Store text with automatic embedding generation.' },
  operation: {
    inputFields: [
      { key: 'store_name', label: 'Vector Store', type: 'string', required: true },
      { key: 'text', label: 'Text Content', type: 'text', required: true },
      { key: 'metadata', label: 'Metadata (JSON)', type: 'string' },
    ],
    perform: async (z, bundle) => {
      const metadata = bundle.inputData.metadata ? JSON.parse(bundle.inputData.metadata) : {};
      const result = await makeRequest(z, bundle, {
        url: `/v1/vectors/stores/${encodeURIComponent(bundle.inputData.store_name)}/texts`,
        method: 'POST',
        body: { texts: [bundle.inputData.text], metadatas: [metadata] },
      });
      const data = result.data || result;
      return { success: true, stored_count: data.stored_count ?? 1, ids: data.ids || [] };
    },
    sample: { success: true, stored_count: 1, ids: ['doc_123'] },
  },
};

const saveMemoryAction = {
  key: 'save_memory',
  noun: 'Memory',
  display: { label: 'Save to Agent Memory', description: 'Save a message to agent conversation memory.' },
  operation: {
    inputFields: [
      { key: 'session_id', label: 'Session ID', type: 'string', required: true },
      { key: 'role', label: 'Role', type: 'string', choices: ['user', 'assistant', 'system'], required: true },
      { key: 'content', label: 'Content', type: 'text', required: true },
    ],
    perform: async (z, bundle) => {
      const result = await makeRequest(z, bundle, {
        url: `/v1/agents/memory/${encodeURIComponent(bundle.inputData.session_id)}/add`,
        method: 'POST',
        body: { role: bundle.inputData.role, content: bundle.inputData.content },
      });
      return { success: true, message: result };
    },
    sample: { success: true, message: { role: 'user', content: 'Hello' } },
  },
};

const createBranchAction = {
  key: 'create_branch',
  noun: 'Branch',
  display: { label: 'Create Branch', description: 'Create a new database branch.' },
  operation: {
    inputFields: [
      { key: 'name', label: 'Branch Name', type: 'string', required: true },
      { key: 'from_branch', label: 'Source Branch', type: 'string', default: 'main' },
    ],
    perform: async (z, bundle) => {
      return makeRequest(z, bundle, {
        url: '/v1/branches',
        method: 'POST',
        body: { name: bundle.inputData.name, parent: bundle.inputData.from_branch || 'main' },
      });
    },
    sample: { name: 'feature-branch', parent: 'main' },
  },
};

const nlQueryAction = {
  key: 'nl_query',
  noun: 'NL Query',
  display: { label: 'Natural Language Query', description: 'Generate and execute SQL via /v1/chat/completions.' },
  operation: {
    inputFields: [
      { key: 'question', label: 'Question', type: 'text', required: true },
      { key: 'branch', label: 'Branch', type: 'string', default: 'main' },
    ],
    perform: async (z, bundle) => {
      const branch = bundle.inputData.branch || 'main';
      const tblResp = await makeRequest(z, bundle, { url: `/v1/${encodeURIComponent(branch)}/tables`, method: 'GET' });
      const tableList = (tblResp.tables || []).map((t) => t.name).join(', ') || 'none';
      const chat = await makeRequest(z, bundle, {
        url: '/v1/chat/completions',
        method: 'POST',
        body: {
          messages: [
            { role: 'system', content: 'Translate the question into a single SQL SELECT query for HeliosDB Nano. Output raw SQL only.' },
            { role: 'user', content: `Tables on '${branch}': ${tableList}\nQuestion: ${bundle.inputData.question}` },
          ],
          temperature: 0,
        },
      });
      const sql = String(chat.choices?.[0]?.message?.content || '').replace(/^```(?:sql)?\s*|\s*```$/gi, '').trim();
      const result = sql
        ? await makeRequest(z, bundle, { url: `/v1/branches/${encodeURIComponent(branch)}/query`, method: 'POST', body: { sql, params: [] } })
        : { rows: [] };
      return { sql, rows: result.rows || [] };
    },
    sample: { sql: 'SELECT * FROM users LIMIT 10', rows: [] },
  },
};

const proxySqlAction = {
  key: 'proxy_sql',
  noun: 'Proxy Query',
  display: { label: 'Proxy Execute SQL', description: 'Execute SQL through HeliosDB Proxy (:9093/sql).' },
  operation: {
    inputFields: [
      { key: 'sql', label: 'SQL Statement', type: 'text', required: true },
      { key: 'tenant_id', label: 'Tenant ID', type: 'string', required: false },
      { key: 'resume_token', label: 'RYW Resume Token', type: 'string', required: false },
    ],
    perform: async (z, bundle) => {
      const headers = {};
      const tenant = bundle.inputData.tenant_id || bundle.authData.tenant_id;
      if (tenant) headers['X-Helios-Tenant'] = tenant;
      if (bundle.inputData.resume_token) headers['X-Helios-Resume-Token'] = bundle.inputData.resume_token;
      const base = bundle.authData.proxy_url || 'http://127.0.0.1:9093';
      return makeRequest(z, bundle, {
        baseUrlOverride: base,
        url: '/sql',
        method: 'POST',
        headers,
        body: { query: bundle.inputData.sql },
      });
    },
    sample: { command: 'SELECT', fields: [{ name: 'id', dataTypeID: 23 }], rows: [{ id: 1 }], rowCount: 1 },
  },
};

const codekbAskAction = {
  key: 'codekb_ask',
  noun: 'CodeKB Answer',
  display: { label: 'CodeKB Ask', description: 'Ask CodeKB-MCP v0.3.0 about the indexed codebase.' },
  operation: {
    inputFields: [
      { key: 'query', label: 'Question', type: 'text', required: true },
    ],
    perform: async (z, bundle) => {
      const mcpUrl = (bundle.authData.codekb_mcp_url || 'http://127.0.0.1:8765/mcp').replace(/\/$/, '');
      const initRes = await z.request({
        url: mcpUrl,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'heliosdb-zapier', version } } },
      });
      const sid = initRes.headers['mcp-session-id'];
      const callHeaders = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(sid ? { 'Mcp-Session-Id': sid } : {}) };
      await z.request({
        url: mcpUrl,
        method: 'POST',
        headers: callHeaders,
        body: { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
      });
      const callRes = await z.request({
        url: mcpUrl,
        method: 'POST',
        headers: callHeaders,
        body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'helios', arguments: { action: 'ask', args: { question: bundle.inputData.query } } } },
      });
      const txt = callRes.data?.result?.content?.[0]?.text;
      return typeof txt === 'string' ? JSON.parse(txt) : callRes.data;
    },
    sample: { schema: 'helios.answer_card.v1', answer: 'Response summary' },
  },
};

// Searches
const listTablesSearch = {
  key: 'list_tables',
  noun: 'Table',
  display: { label: 'List Tables', description: 'Lists available tables.', hidden: true },
  operation: {
    perform: async (z, bundle) => {
      const result = await makeRequest(z, bundle, { url: '/v1/main/tables', method: 'GET' });
      return (result.tables || []).map((t) => ({ id: t.name, name: t.name }));
    },
  },
};

const listVectorStoresSearch = {
  key: 'list_vector_stores',
  noun: 'Vector Store',
  display: { label: 'List Vector Stores', description: 'Lists available vector stores.', hidden: true },
  operation: {
    perform: async (z, bundle) => {
      const result = await makeRequest(z, bundle, { url: '/v1/vectors/stores', method: 'GET' });
      const list = result.data || result.stores || [];
      return list.map((store) => ({ id: store.name, name: store.name }));
    },
  },
};

module.exports = {
  version,
  platformVersion: require('zapier-platform-core').version,
  authentication,
  beforeRequest: [addAuthHeaders],
  triggers: {
    [newRowTrigger.key]: newRowTrigger,
    [queryResultsTrigger.key]: queryResultsTrigger,
    [vectorSearchTrigger.key]: vectorSearchTrigger,
  },
  actions: {
    [executeQueryAction.key]: executeQueryAction,
    [executeStatementAction.key]: executeStatementAction,
    [insertRowAction.key]: insertRowAction,
    [vectorSearchAction.key]: vectorSearchAction,
    [storeTextAction.key]: storeTextAction,
    [saveMemoryAction.key]: saveMemoryAction,
    [createBranchAction.key]: createBranchAction,
    [nlQueryAction.key]: nlQueryAction,
    [proxySqlAction.key]: proxySqlAction,
    [codekbAskAction.key]: codekbAskAction,
  },
  searches: {
    [listTablesSearch.key]: listTablesSearch,
    [listVectorStoresSearch.key]: listVectorStoresSearch,
  },
};
