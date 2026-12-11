# HeliosDB Make (Integromat) Custom App (`v3.0.0`)

Custom app definition (`heliosdb-module.json`) for **HeliosDB-Nano (`v5.0+`)**, **HeliosDB-Proxy (`v3.3+`)**, and **HeliosDB-CodeKB-MCP (`v0.3+`)**.

> Note on server editions: `/v1/...` REST modules and triggers target **HeliosDB Nano** (`>=5.0.1`).

## Modules & Trigger

- **Modules (`13`)**: `execute_query`, `execute_statement`, `insert_row` (`/v1/:branch/tables/:table/data`), `vector_search`, `store_text`, `agent_memory_save`, `agent_memory_load`, `create_branch`, `merge_branch`, `time_travel_table_read` (`as_of`), `create_vector_store`, `proxy_sql` (`POST /sql` with `{"query": ...}`), `codekb_ask` (`helios` gateway `ask` with `{"action": "ask", "args": {"question": ...}}`)
- **Polling Trigger (`1`)**: `new_row` (`/v1/:branch/tables/:table/data?limit=100`)

## License

Apache-2.0 — see [LICENSE](../../LICENSE).
