# HeliosDB TypeScript SDK (`@heliosdb/client` v4.0.0)

Official TypeScript/JavaScript SDK for:
- **HeliosDB Nano v5.0.1** (SQL `/query` & `/execute`, Hrana `/v2/pipeline`, `/v1/:branch/tables`, branching/diff/merge, HNSW vector stores + text/hybrid search, documents, agent memory, chat/RAG, PostgREST `/rest/v1/*`, Auth `/auth/v1/*`, Realtime WebSocket with heartbeat)
- **HeliosDB Proxy v3.3.2** (`ProxySQLClient`, `ProxyAdminClient`, `HintBuilder`, `buildProxyDSN`, and `hdbSlotV1` consistent shard hashing)
- **HeliosDB CodeKB-MCP v0.3.0** (`MCPClient` & `CodeKBClient` with `AnswerCardV1` decoding)

> Server edition note: HTTP REST `/v1/...` APIs target **HeliosDB Nano** (`>=5.0.1`).

## Quick Start

```typescript
import { HeliosDB, ProxySQLClient, CodeKBClient, shardSlot } from '@heliosdb/client';

const db = new HeliosDB({ url: 'http://127.0.0.1:8080', apiKey: process.env.HELIOSDB_API_KEY });
const users = await db.query('SELECT id, name FROM users WHERE active = $1', [true]);
console.log(users.toObjects());

const proxy = new ProxySQLClient({ baseUrl: 'http://127.0.0.1:9093', tenantId: 'acme' });
await proxy.execute('SELECT * FROM orders WHERE tenant_id = $1', [42]);
const slot = shardSlot(['tenant-42', 1001]); // 0..16383

const kb = new CodeKBClient({ endpointUrl: 'http://127.0.0.1:8765/mcp' });
const card = await kb.ask('How does Proxy route shard keys?');
console.log(card.answer);
```
