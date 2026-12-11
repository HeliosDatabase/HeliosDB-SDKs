# HeliosDB Python SDK (v4.0.0)

Official Python SDK for:
- **HeliosDB Nano v5.0.1** (SQL `/query` & `/execute`, Hrana `/v2/pipeline`, `/v1/:branch/tables`, branching/diff/merge, HNSW vector stores, documents, agent memory, chat/RAG, PostgREST `/rest/v1/*`, Auth `/auth/v1/*`)
- **HeliosDB Proxy v3.3.2** (`ProxySQLClient` `:9093/sql` with automatic `X-Helios-Resume-Token` read-your-writes tracking, `ProxyAdminClient` `:9090`, `HeliosHintBuilder`, `build_proxy_dsn`, and exact `hdb_slot_v1` consistent shard hashing)
- **HeliosDB CodeKB-MCP v0.3.0** (`MCPClient` Streamable HTTP JSON-RPC 2.0 + `CodeKBClient` decoding `helios.answer_card.v1`)

> Note on server editions: HTTP REST `/v1/...` endpoints target **HeliosDB Nano** (`>=5.0.1`). Embedded local paths (`HeliosDB.connect("./app.db")`) delegate to `heliosdb-sqlite` when installed (`pip install heliosdb[sqlite]`).

## Installation

```bash
pip install "heliosdb @ git+https://github.com/HeliosDatabase/HeliosDB-SDKs.git#subdirectory=sdks/python"
```

## Quick Start

```python
from heliosdb import HeliosDB, ProxySQLClient, CodeKBClient, shard_slot

# 1. Nano v5 REST & Vector Search
db = HeliosDB.connect("http://127.0.0.1:8080", api_key="your-key")
res = db.query("SELECT id, name FROM users WHERE active = $1", [True])
print(res.to_dicts())

with db.pipeline_tx(branch="main") as tx:
    tx.execute("INSERT INTO events (kind) VALUES (?)", ["signup"])

# 2. Proxy v3.3.2 SQL + RYW + Shard Routing
with ProxySQLClient("http://127.0.0.1:9093", tenant_id="acme") as proxy:
    proxy.execute("INSERT INTO orders (tenant_id, total) VALUES ($1, $2)", [42, 99])
    rows = proxy.execute("SELECT * FROM orders WHERE tenant_id = $1", [42]).to_dicts()
slot = shard_slot(["tenant-42", 1001])  # hdb_slot_v1 consistent slot (0..16383)

# 3. CodeKB-MCP v0.3.0
with CodeKBClient("http://127.0.0.1:8765/mcp") as kb:
    card = kb.ask("How are shard slots hashed?")
    print(card.text)
```
