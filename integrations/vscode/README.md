# HeliosDB for Visual Studio Code (`heliosdb-vscode` v3.0.0)

VS Code extension supporting **HeliosDB-Nano (`v5.0+`)**, **HeliosDB-Proxy (`v3.3+`)**, and **HeliosDB-CodeKB-MCP (`v0.3+`)**.

> Note on server editions: HTTP REST `/v1/...` views and commands target **HeliosDB Nano** (`>=5.0.1`).

## Features

- **Nano v5 SQL & Schema Explorer**: Execute queries/statements with `.hsql` syntax highlighting (`syntaxes/hsql.tmLanguage.json`), inspect `/v1/:branch/tables` schemas & data, manage branches (`createBranch`, `switchBranch`, `mergeBranch`), run vector search, time-travel timeline queries, and NL-to-SQL (`/v1/chat/completions`).
- **Proxy v3.3.2 Tools**:
  - `heliosdb.proxyExplainRoute` — Preview SQL execution via Proxy `:9093/sql` (`{"query": sql}`) and compute `hdb_slot_v1` shard slots
  - `heliosdb.proxyShardStatus` — Query `GET /api/sharding/status` on `:9090`
  - `heliosdb.proxyVitals` — Query `GET /api/db/vitals` on `:9090`
- **CodeKB-MCP v0.3.0 Integration**:
  - `heliosdb.codekbAsk` — Invoke the `helios` mega-tool (`{"action": "ask", "args": {"question": ...}}`) against `:8765/mcp`
  - `heliosdb.codekbSetupMcp` — Generate/update `.vscode/mcp.json`
  - Optional `heliosdb.codekbAutoRefreshOnSave` triggers incremental `heliosdb-codekb-mcp ingest --source <workspace> --only-paths <file>` on save

## Configuration Settings

- `heliosdb.connections`, `heliosdb.defaultBranch`, `heliosdb.autoExecute`, `heliosdb.resultLimit`, `heliosdb.nlQueryProvider`, `heliosdb.openaiApiKey`, `heliosdb.showQueryTime`, `heliosdb.formatResults`
- `heliosdb.proxyUrl` (default `http://127.0.0.1:9093`), `heliosdb.proxyAdminUrl` (default `http://127.0.0.1:9090`), `heliosdb.tenantId`
- `heliosdb.codekbMcpUrl` (default `http://127.0.0.1:8765/mcp`), `heliosdb.codekbAutoRefreshOnSave` (default `false`)

## Build

```bash
npm install
npm run compile
```

## License

Apache-2.0 — see [LICENSE](../../LICENSE).
