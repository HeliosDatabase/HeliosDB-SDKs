# n8n-nodes-heliosdb (`v3.1.0`)

Community n8n node and credentials (`HeliosDbApi`) for **HeliosDB-Nano (`v5.0+`)**, **HeliosDB-Proxy (`v3.3+`)**, and **HeliosDB-CodeKB-MCP (`v0.3+`)**.

> Note on server editions: Nano REST `/v1/...` operations target **HeliosDB Nano** (`>=5.0.1`).

## Credentials (`HeliosDbApi`)

- Nano Server URL, API Key (`X-API-Key`), JWT Bearer Token (`Authorization: Bearer`), Basic Auth Username/Password (`X-HeliosDB-Authorization` when paired with JWT)
- Optional Proxy SQL URL (`http://127.0.0.1:9093`), Tenant ID (`X-Helios-Tenant`), and CodeKB-MCP URL (`http://127.0.0.1:8765/mcp`)

## Operations

- **Nano v5**: `query` (`/v1/branches/:name/query` with tagged params), `executeSql` (`/v1/branches/:name/execute`), `insert` (`/v1/:branch/tables/:table/data`), `vectorSearch`, `vectorSearchText`, `storeEmbedding`, `memorySave`, `memoryLoad`, `createBranch`, `mergeBranch`
- **Proxy v3.3.2**: `proxySql` (`POST /sql` with `{"query": sql, "params": [...]}` + `X-Helios-Resume-Token`)
- **CodeKB-MCP v0.3.0**: `codekb` (`helios` MCP gateway actions: `ask`, `repo_summary`, `symbol_card`, `file_lookup`, `doc_lookup`, `semantic_filter`, `list_actions`)

## Build

```bash
npm install
npm run build
```

## License

Apache-2.0 — see [LICENSE](../../LICENSE).
