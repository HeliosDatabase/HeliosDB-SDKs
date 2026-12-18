# HeliosDB SDKs, CLI, Homebrew & Integrations

Official client SDKs, WASM plugin SDKs, CLI/Homebrew installers, and third-party integrations for the HeliosDB ecosystem:

- **HeliosDB Nano (`v5.3.1`)** — Embedded / single-node PostgreSQL-compatible database with SQL (`POST /v1/branches/:name/query` & `/execute`), Hrana (`/v2/pipeline`), `/v1/:branch/tables`, branching/diff/merge, HNSW vector stores (`/v1/vectors/*`), documents, agent memory, chat/RAG, PostgREST (`/rest/v1/*`), Auth (`/auth/v1/*`), and Realtime WebSockets.
- **HeliosDB Proxy (`v3.3.2`)** — PostgreSQL-wire & HTTP SQL router with read-your-writes session tokens (`X-Helios-Resume-Token`), multi-tenant routing (`X-Tenant-Id` / configurable `tenant_header`), consistent `hdb_slot_v1` sharding (`16,384` slots), Admin/Vitals APIs, and Extism/WASM plugins.
- **HeliosDB CodeKB-MCP (`v0.5.0`)** — Local codebase knowledge base exposing Streamable HTTP MCP JSON-RPC 2.0 (`helios` gateway tool & `helios.answer_card.v1` cards).

> Edition support note: HTTP REST endpoints (`/v1/...`, `/v2/pipeline`, `/rest/v1/*`) target **HeliosDB Nano** (`>=5.3.1`) and **HeliosDB Lite** HTTP gateways. Embedded in-process Rust uses `heliosdb-nano` directly. **HeliosDB Full** does **not** use the Nano/Lite REST SDK gateway — connect to HeliosDB Full via standard PostgreSQL wire drivers (`psycopg`, `tokio-postgres`, `sqlx`, `pg`, `pgx`). HeliosDB Full also does not execute Go WASM stored procedures yet (`sdks/go/wasm` is Preview / Pending Server Support).

## SDKs

| Language / Component | Path | Version | Features |
|----------------------|------|---------|----------|
| **Go** | [`sdks/go/`](sdks/go/) | `v0.2.0` | Nano v5 client, Hrana `/v2/pipeline`, PostgREST & Auth, `HDBSlotV1` hashing, `ProxySQLClient`/`ProxyAdminClient`/`BuildProxyDSN`/`HintBuilder`, `CodeKBClient`/`MCPClient` — not Full (`go get github.com/HeliosDatabase/HeliosDB-SDKs/sdks/go@latest`) |
| **Go (Proxy WASM plugins)** | [`sdks/go/proxy-plugin-wasm/`](sdks/go/proxy-plugin-wasm/) | `v0.1.0` | TinyGo ABI (`pre_query`, `route`, `post_query`, `authenticate`, KV/SHA-256 host helpers) + native Go unit-test harness |
| **Go (WASM procedures)** | [`sdks/go/wasm/`](sdks/go/wasm/) | — | **Preview / Pending Server Support on HeliosDB Full** (local `heliosdbtest` + TinyGo ABI conformance; Full currently returns SQLSTATE `0A000`) |
| **Python** | [`sdks/python/`](sdks/python/) | `4.0.0` | Sync & async `HeliosDB`, Hrana `PipelineTx`, PostgREST & Auth, `hdb_slot_v1` sharding, `ProxySQLClient`, `CodeKBClient`, LangChain & LlamaIndex retrievers |
| **Python (SQLite compat)** | [`sdks/python-sqlite/`](sdks/python-sqlite/) | `3.2.0` | DB-API 2.0 `sqlite3` replacement with `iterdump()`, `switch_branch()`, `read_only`, `pipe_query()`, and Nano v5 target |
| **Rust** | [`sdks/rust/`](sdks/rust/) | `4.0.0` | `heliosdb-client` (Nano & Lite HTTP `/v1/...`, Hrana v2, Proxy, CodeKB-MCP); embedded uses `heliosdb-nano`; Full uses standard PG wire drivers (`tokio-postgres`/`sqlx`) |
| **Rust (Proxy WASM plugins)** | [`sdks/rust/proxy-plugin-sdk/`](sdks/rust/proxy-plugin-sdk/) | `0.1.0` | `heliosdb-proxy-plugin-sdk` (`no_std` + `alloc` exports & host helpers + native test dispatchers) |
| **TypeScript** | [`sdks/typescript/`](sdks/typescript/) | `4.0.0` | `@heliosdb/client` for Nano v5, Hrana v2, PostgREST & Auth, Realtime heartbeat, `hdbSlotV1`, Proxy, and CodeKB-MCP |

## CLI & Homebrew

| Component | Path | Version | Description |
|-----------|------|---------|-------------|
| **Node CLI** | [`cli/`](cli/) | `4.0.0` | `@heliosdb/cli` downloading & running Nano (`5.3.1`), Proxy (`3.3.2`), and CodeKB-MCP (`0.5.0`) + `codekb setup` |
| **Homebrew Formulas** | [`homebrew/`](homebrew/) | — | `heliosdb-nano.rb` (`5.3.1`), `heliosdb-proxy.rb` (`3.3.2`), and `heliosdb-codekb-mcp.rb` (`0.5.0`) |

## Integrations

| Platform | Path | Version | Description |
|----------|------|---------|-------------|
| **VS Code** | [`integrations/vscode/`](integrations/vscode/) | `3.0.0` | Nano v5 SQL/branches/vectors + Proxy route/vitals/shards + CodeKB-MCP commands & `.hsql` grammar |
| **n8n** | [`integrations/n8n/`](integrations/n8n/) | `3.1.0` | Community node for Nano v5 SQL/vectors/memory/branches + Proxy `/sql` + CodeKB-MCP |
| **AutoGen** | [`integrations/autogen/`](integrations/autogen/) | `3.1.0` | Async client, fixed `SemanticMemory.forget()`, `ConversationCoordinator`, array param schemas, `HeliosDBProxyTools`, `HeliosDBCodeKBTools` |
| **Zapier** | [`integrations/zapier/`](integrations/zapier/) | `3.0.0` | Auth `beforeRequest` middleware, Nano v5 triggers/actions, Proxy `/sql`, CodeKB-MCP |
| **Make** | [`integrations/make/`](integrations/make/) | `3.0.0` | Nano v5 modules (`/v1/:branch/tables`, `/execute`, `as_of` table read) + Proxy + CodeKB-MCP |
| **Retool** | [`integrations/retool/`](integrations/retool/) | `3.0.0` | Nano v5 query templates + `/v1/chat/completions` NL-to-SQL + Proxy `/sql` + CodeKB-MCP |

## Installing

Go modules are fetched with `go get` (`sdks/go/v0.2.0`, `sdks/go/proxy-plugin-wasm/v0.1.0`, `sdks/go/wasm/v0.2.0`). Python, TypeScript, and Rust packages can be installed directly from this repository, for example:

```bash
pip install "git+https://github.com/HeliosDatabase/HeliosDB-SDKs.git#subdirectory=sdks/python"
```

## Support & License

- Issues: <https://github.com/HeliosDatabase/HeliosDB-SDKs/issues>
- Discord: <https://discord.gg/yTykuUrFXc>
- Email: support@heliosdb.com
- License: Apache-2.0 — see [LICENSE](LICENSE).
