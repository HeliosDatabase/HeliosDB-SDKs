# HeliosDB Rust Client (`heliosdb-client`)

Official Rust HTTP/JSON-RPC client for **HeliosDB-Nano (`v5.0+`, tested on `v5.3.1`)**, **HeliosDB-Lite** HTTP gateways, **HeliosDB-Proxy (`v3.3.2`)**, and **HeliosDB-CodeKB-MCP (`v0.5.0`)**.

> **Edition & Transport Note:**
> - **HTTP REST SDK (`heliosdb-client`)**: Targets **HeliosDB-Nano** and **HeliosDB-Lite** HTTP `/v1/...`, Hrana `/v2/pipeline`, `/rest/v1/*`, `/auth/v1/*`, **HeliosDB-Proxy** (`/sql`, `/api/*`), and **CodeKB-MCP** (`/mcp`).
> - **Embedded in-process Rust**: Depend on the [`heliosdb-nano`](https://crates.io/crates/heliosdb-nano) crate directly.
> - **HeliosDB Full**: Does **not** use the Nano/Lite `/v1/...` REST SDK gateway — connect to HeliosDB Full with standard PostgreSQL wire drivers (`tokio-postgres`, `sqlx`, `deadpool-postgres`).
> - **HeliosDB-Proxy WASM plugins (`wasm32-unknown-unknown`)**: See [`proxy-plugin-sdk/`](proxy-plugin-sdk/).

## Features

- **Nano & Lite HTTP `/v1/...` & Hrana v2**: tagged `QueryParameter`, `/execute` vs `/query`, `AS OF TIMESTAMP` time-travel, stateful `/v2/pipeline` transactions, `/v1/{branch}/tables*`, branch diff & merge, `ApiResponse<T>` vector stores (upsert/delete/hybrid), `/v1/documents/*`, `/v1/agents/memory/*`, `/v1/chat/*`, `/v1/schema/*`, `/v1/queries/*`, `/rest/v1/*`, `/auth/v1/*`.
- **16,384-slot Sharding**: exact pure-Rust `xxh64` + `hdb_slot_v1` canonical key encoding and `HDB01`–`HDB06` / Proxy SQLSTATE classification.
- **HeliosDB-Proxy `v3.3.2`**: `:9093` `POST /sql` with automatic causal `X-Helios-Resume-Token` / `X-Helios-Commit-LSN` RYW tracking, zero-trust auth, `:9091` GraphQL, `:9090` control plane (`ProxyAdminClient`), and PG-wire `ProxyDsnBuilder` / `HeliosHintBuilder`.
- **CodeKB-MCP `v0.5.0`**: `:8765/mcp` `CodeKbClient` + `McpClient` decoding `helios.answer_card.v1` and MCP `ToolAnnotations`.

## Usage

```rust,no_run
use heliosdb_client::{Client, ClientConfig};

#[tokio::main]
async fn main() -> Result<(), heliosdb_client::Error> {
    let client = Client::new(ClientConfig {
        base_url: "http://127.0.0.1:8080".to_string(),
        ..Default::default()
    })?;

    let result = client.query("SELECT * FROM users WHERE id = $1", &[&1]).await?;
    println!("{:?}", result.rows);
    Ok(())
}
```

## License

Apache-2.0 — see [LICENSE](../../LICENSE).
