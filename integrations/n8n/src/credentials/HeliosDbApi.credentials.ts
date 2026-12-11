import { ICredentialType, INodeProperties } from 'n8n-workflow';

export class HeliosDbApi implements ICredentialType {
  name = 'heliosDbApi';
  displayName = 'HeliosDB API';
  documentationUrl = 'https://github.com/HeliosDatabase/HeliosDB-SDKs/tree/main/integrations/n8n';

  properties: INodeProperties[] = [
    {
      displayName: 'HeliosDB Nano URL',
      name: 'url',
      type: 'string',
      default: 'http://127.0.0.1:8080',
      required: true,
      description: 'Base URL for HeliosDB Nano HTTP API',
    },
    {
      displayName: 'API Key',
      name: 'apiKey',
      type: 'string',
      typeOptions: { password: true },
      default: '',
      description: 'Optional X-API-Key header value',
    },
    {
      displayName: 'JWT Bearer Token',
      name: 'jwtToken',
      type: 'string',
      typeOptions: { password: true },
      default: '',
      description: 'Optional Bearer JWT token',
    },
    {
      displayName: 'Basic Auth Username',
      name: 'username',
      type: 'string',
      default: '',
      description: 'Optional Basic auth username',
    },
    {
      displayName: 'Basic Auth Password',
      name: 'password',
      type: 'string',
      typeOptions: { password: true },
      default: '',
      description: 'Optional Basic auth password',
    },
    {
      displayName: 'HeliosDB Proxy SQL URL',
      name: 'proxyUrl',
      type: 'string',
      default: 'http://127.0.0.1:9093',
      description: 'Base URL for HeliosDB Proxy HTTP /sql endpoint',
    },
    {
      displayName: 'Proxy Tenant ID',
      name: 'tenantId',
      type: 'string',
      default: '',
      description: 'Optional X-Helios-Tenant header value',
    },
    {
      displayName: 'CodeKB-MCP Endpoint URL',
      name: 'codekbMcpUrl',
      type: 'string',
      default: 'http://127.0.0.1:8765/mcp',
      description: 'Streamable HTTP MCP endpoint for CodeKB-MCP v0.3.0',
    },
  ];
}
