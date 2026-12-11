# HeliosDB Zapier Integration (`heliosdb-zapier` v3.0.0)

Zapier integration app for **HeliosDB-Nano (`v5.0+`)**, **HeliosDB-Proxy (`v3.3+`)**, and **HeliosDB-CodeKB-MCP (`v0.3+`)**.

> Note on server editions: `/v1/...` REST triggers and actions target **HeliosDB Nano** (`>=5.0.1`).

## Authentication

Uses custom auth fields (`url`, `api_key`, `jwt_token`, `username`, `password`, `proxy_url`, `tenant_id`, `codekb_mcp_url`) applied automatically via `beforeRequest` middleware (`X-API-Key`, `Authorization`, and `X-HeliosDB-Authorization` when both Basic and JWT credentials are present).

## Triggers, Actions & Searches

- **Triggers (`3`)**: `new_row` (`/v1/:branch/tables/:table/data`), `query_results`, `vector_match`
- **Actions (`10`)**: `execute_query`, `execute_statement`, `insert_row`, `vector_search`, `store_text`, `save_memory`, `create_branch`, `nl_query` (`/v1/chat/completions`), `proxy_sql` (`POST /sql` with `{"query": ...}`), `codekb_ask` (`helios` gateway `ask` with `{"action": "ask", "args": {"question": ...}}`)
- **Searches (`2`)**: `list_tables`, `list_vector_stores`

## License

Apache-2.0 — see [LICENSE](../../LICENSE).
