import {
  IExecuteFunctions,
  INodeExecutionData,
  INodeType,
  INodeTypeDescription,
  NodeOperationError,
} from 'n8n-workflow';

function encodeQueryParam(value: unknown): { type: string; value?: unknown } {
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

function unwrapVectorData(payload: any): any {
  if (payload && typeof payload === 'object' && 'success' in payload) {
    if (!payload.success) {
      throw new Error(payload.error?.message || 'HeliosDB Vector API error');
    }
    return payload.data;
  }
  return payload;
}

export class HeliosDb implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'HeliosDB',
    name: 'heliosDb',
    icon: 'file:heliosdb.svg',
    group: ['transform'],
    version: 1,
    subtitle: '={{$parameter["operation"]}}',
    description: 'Interact with HeliosDB Nano v5.3.1, Proxy v3.3.2, and CodeKB-MCP v0.5.0',
    defaults: { name: 'HeliosDB' },
    inputs: ['main'],
    outputs: ['main'],
    credentials: [{ name: 'heliosDbApi', required: true }],
    properties: [
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        options: [
          { name: 'Execute Query', value: 'query', description: 'Execute a SQL SELECT query', action: 'Execute a SQL query' },
          { name: 'Execute Statement', value: 'executeSql', description: 'Execute DDL/DML statement', action: 'Execute a SQL statement' },
          { name: 'Vector Search', value: 'vectorSearch', description: 'Search by vector similarity', action: 'Search by vector similarity' },
          { name: 'Vector Text Search', value: 'vectorSearchText', description: 'Search by text similarity', action: 'Search by text similarity' },
          { name: 'Store Embedding', value: 'storeEmbedding', description: 'Store text with embedding', action: 'Store text with embedding' },
          { name: 'Agent Memory - Save', value: 'memorySave', description: 'Save to agent memory', action: 'Save to agent memory' },
          { name: 'Agent Memory - Load', value: 'memoryLoad', description: 'Load messages from agent memory', action: 'Load from agent memory' },
          { name: 'Create Branch', value: 'createBranch', description: 'Create a new branch', action: 'Create a new branch' },
          { name: 'Merge Branch', value: 'mergeBranch', description: 'Merge a branch', action: 'Merge a branch' },
          { name: 'Insert Data', value: 'insert', description: 'Insert rows via /v1/:branch/tables/:table/data', action: 'Insert rows into a table' },
          { name: 'Proxy SQL', value: 'proxySql', description: 'Execute SQL through HeliosDB Proxy (:9093/sql)', action: 'Execute Proxy SQL' },
          { name: 'CodeKB MCP Query', value: 'codekb', description: 'Invoke CodeKB-MCP v0.5.0 helios gateway', action: 'Query CodeKB MCP' },
        ],
        default: 'query',
      },
      {
        displayName: 'SQL',
        name: 'sql',
        type: 'string',
        typeOptions: { rows: 4 },
        displayOptions: { show: { operation: ['query', 'executeSql', 'proxySql'] } },
        default: 'SELECT * FROM users LIMIT 10',
      },
      {
        displayName: 'Parameters (JSON)',
        name: 'params',
        type: 'json',
        displayOptions: { show: { operation: ['query', 'executeSql', 'proxySql'] } },
        default: '[]',
      },
      {
        displayName: 'Branch',
        name: 'branch',
        type: 'string',
        displayOptions: { show: { operation: ['query', 'executeSql', 'insert'] } },
        default: 'main',
      },
      {
        displayName: 'Store Name',
        name: 'storeName',
        type: 'string',
        displayOptions: { show: { operation: ['vectorSearch', 'vectorSearchText', 'storeEmbedding'] } },
        default: 'documents',
      },
      {
        displayName: 'Query Vector',
        name: 'queryVector',
        type: 'json',
        displayOptions: { show: { operation: ['vectorSearch'] } },
        default: '[]',
      },
      {
        displayName: 'Top K',
        name: 'topK',
        type: 'number',
        displayOptions: { show: { operation: ['vectorSearch', 'vectorSearchText'] } },
        default: 10,
      },
      {
        displayName: 'Text',
        name: 'text',
        type: 'string',
        displayOptions: { show: { operation: ['storeEmbedding', 'vectorSearchText'] } },
        default: '',
      },
      {
        displayName: 'Metadata',
        name: 'metadata',
        type: 'json',
        displayOptions: { show: { operation: ['storeEmbedding'] } },
        default: '{}',
      },
      {
        displayName: 'Session ID',
        name: 'sessionId',
        type: 'string',
        displayOptions: { show: { operation: ['memorySave', 'memoryLoad'] } },
        default: '',
      },
      {
        displayName: 'Role',
        name: 'role',
        type: 'options',
        displayOptions: { show: { operation: ['memorySave'] } },
        options: [
          { name: 'User', value: 'user' },
          { name: 'Assistant', value: 'assistant' },
          { name: 'System', value: 'system' },
        ],
        default: 'user',
      },
      {
        displayName: 'Content',
        name: 'content',
        type: 'string',
        displayOptions: { show: { operation: ['memorySave'] } },
        default: '',
      },
      {
        displayName: 'Branch Name',
        name: 'branchName',
        type: 'string',
        displayOptions: { show: { operation: ['createBranch', 'mergeBranch'] } },
        default: '',
      },
      {
        displayName: 'Source Branch',
        name: 'sourceBranch',
        type: 'string',
        displayOptions: { show: { operation: ['createBranch'] } },
        default: 'main',
      },
      {
        displayName: 'Target Branch',
        name: 'targetBranch',
        type: 'string',
        displayOptions: { show: { operation: ['mergeBranch'] } },
        default: 'main',
      },
      {
        displayName: 'Table',
        name: 'table',
        type: 'string',
        displayOptions: { show: { operation: ['insert'] } },
        default: '',
      },
      {
        displayName: 'Data',
        name: 'data',
        type: 'json',
        displayOptions: { show: { operation: ['insert'] } },
        default: '[]',
      },
      {
        displayName: 'Resume Token',
        name: 'resumeToken',
        type: 'string',
        displayOptions: { show: { operation: ['proxySql'] } },
        default: '',
      },
      {
        displayName: 'CodeKB Action',
        name: 'codekbAction',
        type: 'options',
        displayOptions: { show: { operation: ['codekb'] } },
        options: [
          { name: 'Ask', value: 'ask' },
          { name: 'Repo Summary', value: 'repo_summary' },
          { name: 'Symbol Card', value: 'symbol_card' },
          { name: 'File Lookup', value: 'file_lookup' },
          { name: 'Doc Lookup', value: 'doc_lookup' },
          { name: 'Semantic Filter', value: 'semantic_filter' },
          { name: 'List Actions', value: 'list_actions' },
        ],
        default: 'ask',
      },
      {
        displayName: 'CodeKB Query / Target',
        name: 'codekbInput',
        type: 'string',
        displayOptions: { show: { operation: ['codekb'] } },
        default: '',
      },
    ],
  };

  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    const items = this.getInputData();
    const returnData: INodeExecutionData[] = [];
    const credentials = await this.getCredentials('heliosDbApi');

    const baseUrl = String(credentials.url || 'http://127.0.0.1:8080').replace(/\/$/, '');
    const apiKey = String(credentials.apiKey || '');
    const jwtToken = String(credentials.jwtToken || '');
    const username = String(credentials.username || '');
    const password = String(credentials.password || '');
    const proxyUrl = String(credentials.proxyUrl || 'http://127.0.0.1:9093').replace(/\/$/, '');
    const tenantId = String(credentials.tenantId || '');
    const codekbMcpUrl = String(credentials.codekbMcpUrl || 'http://127.0.0.1:8765/mcp').replace(/\/$/, '');

    const operation = this.getNodeParameter('operation', 0) as string;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'n8n-nodes-heliosdb/3.1.0',
    };
    if (username) {
      const basic = 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64');
      if (jwtToken) {
        headers['X-HeliosDB-Authorization'] = basic;
        headers['Authorization'] = `Bearer ${jwtToken}`;
      } else {
        headers['Authorization'] = basic;
      }
    } else if (jwtToken) {
      headers['Authorization'] = `Bearer ${jwtToken}`;
    }
    if (apiKey) {
      headers['X-API-Key'] = apiKey;
    }

    for (let i = 0; i < items.length; i++) {
      try {
        let response: any;

        switch (operation) {
          case 'query': {
            const branch = this.getNodeParameter('branch', i, 'main') as string;
            const sql = this.getNodeParameter('sql', i) as string;
            const params = JSON.parse(this.getNodeParameter('params', i, '[]') as string);
            response = await this.helpers.request({
              method: 'POST',
              url: `${baseUrl}/v1/branches/${branch}/query`,
              headers,
              body: { sql, params: (Array.isArray(params) ? params : []).map(encodeQueryParam) },
              json: true,
            });
            break;
          }

          case 'executeSql': {
            const branch = this.getNodeParameter('branch', i, 'main') as string;
            const sql = this.getNodeParameter('sql', i) as string;
            const params = JSON.parse(this.getNodeParameter('params', i, '[]') as string);
            response = await this.helpers.request({
              method: 'POST',
              url: `${baseUrl}/v1/branches/${branch}/execute`,
              headers,
              body: { sql, params: (Array.isArray(params) ? params : []).map(encodeQueryParam) },
              json: true,
            });
            break;
          }

          case 'vectorSearch': {
            const storeName = this.getNodeParameter('storeName', i) as string;
            const queryVector = JSON.parse(this.getNodeParameter('queryVector', i) as string);
            const topK = this.getNodeParameter('topK', i) as number;
            const raw = await this.helpers.request({
              method: 'POST',
              url: `${baseUrl}/v1/vectors/stores/${storeName}/search`,
              headers,
              body: { vector: queryVector, top_k: topK },
              json: true,
            });
            response = unwrapVectorData(raw);
            break;
          }

          case 'vectorSearchText': {
            const storeName = this.getNodeParameter('storeName', i) as string;
            const text = this.getNodeParameter('text', i) as string;
            const topK = this.getNodeParameter('topK', i) as number;
            const raw = await this.helpers.request({
              method: 'POST',
              url: `${baseUrl}/v1/vectors/stores/${storeName}/search/text`,
              headers,
              body: { text, top_k: topK },
              json: true,
            });
            response = unwrapVectorData(raw);
            break;
          }

          case 'storeEmbedding': {
            const storeName = this.getNodeParameter('storeName', i) as string;
            const text = this.getNodeParameter('text', i) as string;
            const metadata = JSON.parse(this.getNodeParameter('metadata', i) as string);
            const raw = await this.helpers.request({
              method: 'POST',
              url: `${baseUrl}/v1/vectors/stores/${storeName}/texts`,
              headers,
              body: { texts: [text], metadatas: [metadata] },
              json: true,
            });
            response = unwrapVectorData(raw);
            break;
          }

          case 'memorySave': {
            const sessionId = this.getNodeParameter('sessionId', i) as string;
            const role = this.getNodeParameter('role', i) as string;
            const content = this.getNodeParameter('content', i) as string;
            response = await this.helpers.request({
              method: 'POST',
              url: `${baseUrl}/v1/agents/memory/${sessionId}/add`,
              headers,
              body: { role, content },
              json: true,
            });
            break;
          }

          case 'memoryLoad': {
            const sessionId = this.getNodeParameter('sessionId', i) as string;
            response = await this.helpers.request({
              method: 'GET',
              url: `${baseUrl}/v1/agents/memory/${sessionId}/messages`,
              headers,
              json: true,
            });
            break;
          }

          case 'createBranch': {
            const branchName = this.getNodeParameter('branchName', i) as string;
            const sourceBranch = this.getNodeParameter('sourceBranch', i) as string;
            response = await this.helpers.request({
              method: 'POST',
              url: `${baseUrl}/v1/branches`,
              headers,
              body: { name: branchName, parent: sourceBranch },
              json: true,
            });
            break;
          }

          case 'mergeBranch': {
            const branchName = this.getNodeParameter('branchName', i) as string;
            const targetBranch = this.getNodeParameter('targetBranch', i) as string;
            response = await this.helpers.request({
              method: 'POST',
              url: `${baseUrl}/v1/branches/${branchName}/merge`,
              headers,
              body: { target: targetBranch, strategy: 'auto' },
              json: true,
            });
            break;
          }

          case 'insert': {
            const branch = this.getNodeParameter('branch', i, 'main') as string;
            const table = this.getNodeParameter('table', i) as string;
            const data = JSON.parse(this.getNodeParameter('data', i) as string);
            response = await this.helpers.request({
              method: 'POST',
              url: `${baseUrl}/v1/${branch}/tables/${table}/data`,
              headers,
              body: { rows: Array.isArray(data) ? data : [data] },
              json: true,
            });
            break;
          }

          case 'proxySql': {
            const sql = this.getNodeParameter('sql', i) as string;
            const params = JSON.parse(this.getNodeParameter('params', i, '[]') as string);
            const resumeToken = this.getNodeParameter('resumeToken', i, '') as string;
            const proxyHeaders: Record<string, string> = { ...headers };
            if (tenantId) proxyHeaders['X-Helios-Tenant'] = tenantId;
            if (resumeToken) proxyHeaders['X-Helios-Resume-Token'] = resumeToken;
            response = await this.helpers.request({
              method: 'POST',
              url: `${proxyUrl}/sql`,
              headers: proxyHeaders,
              body: { query: sql, ...(Array.isArray(params) && params.length > 0 ? { params } : {}) },
              json: true,
            });
            break;
          }

          case 'codekb': {
            const action = this.getNodeParameter('codekbAction', i) as string;
            const input = this.getNodeParameter('codekbInput', i, '') as string;
            const subArgs: Record<string, unknown> = {};
            if (action === 'ask') subArgs.question = input;
            else if (action === 'symbol_card') subArgs.qualified_name = input;
            else if (action === 'file_lookup' || action === 'doc_lookup' || action === 'semantic_filter') {
              subArgs.query = input;
            } else if (action === 'repo_summary' && input) {
              subArgs.query = input;
            }

            const mcpHeaders: Record<string, string> = {
              ...headers,
              Accept: 'application/json, text/event-stream',
            };
            const initRes = await this.helpers.request({
              method: 'POST',
              url: codekbMcpUrl,
              headers: mcpHeaders,
              body: {
                jsonrpc: '2.0',
                id: 1,
                method: 'initialize',
                params: {
                  protocolVersion: '2025-03-26',
                  capabilities: {},
                  clientInfo: { name: 'n8n-nodes-heliosdb', version: '3.1.0' },
                },
              },
              resolveWithFullResponse: true,
              json: true,
            });
            const sid = initRes.headers?.['mcp-session-id'];
            if (sid) mcpHeaders['Mcp-Session-Id'] = sid;
            await this.helpers.request({
              method: 'POST',
              url: codekbMcpUrl,
              headers: mcpHeaders,
              body: {
                jsonrpc: '2.0',
                method: 'notifications/initialized',
                params: {},
              },
              json: true,
            });
            const callRes = await this.helpers.request({
              method: 'POST',
              url: codekbMcpUrl,
              headers: mcpHeaders,
              body: {
                jsonrpc: '2.0',
                id: 2,
                method: 'tools/call',
                params: { name: 'helios', arguments: { action, args: subArgs } },
              },
              json: true,
            });
            const firstText = callRes?.result?.content?.[0]?.text;
            response = typeof firstText === 'string' ? JSON.parse(firstText) : callRes;
            break;
          }

          default:
            throw new NodeOperationError(this.getNode(), `Unknown operation: ${operation}`);
        }

        returnData.push({ json: response, pairedItem: i });
      } catch (error: any) {
        if (this.continueOnFail()) {
          returnData.push({ json: { error: error.message }, pairedItem: i });
          continue;
        }
        throw new NodeOperationError(this.getNode(), error.message, { itemIndex: i });
      }
    }

    return [returnData];
  }
}
