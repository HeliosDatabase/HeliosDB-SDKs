# HeliosDB Go Client

Go client for **HeliosDB-Nano (`v5.3+`)**, **HeliosDB-Proxy (`v3.3+`)**, and **HeliosDB-CodeKB-MCP (`v0.5+`)** with zero external dependencies.

- Direct Nano `/v1/...` HTTP routes (`Query`, `Execute`, `QueryAt` via `AS OF TIMESTAMP`, `ListTables`/`QueryTableData` on `/v1/:name/tables*`, branches/merge/diff, `/v1/vectors/*` `ApiResponse` unwrapping, `/v1/documents/*`, `/v1/agents/memory/*`, `/v1/chat/*`, `/v1/schema/*`, `/v1/queries/*`)
- Stateful HTTP transactions over Nano Hrana `/v2/pipeline` (`BeginPipelineTx`)
- PostgREST CRUD/RPC (`/rest/v1/*`) and Auth (`/auth/v1/*`)
- Exact 16,384-slot `HDBSlotV1` (`partition_hash_v1`) sharding client hashing & `HDB01`–`HDB06` / Proxy SQLSTATE error classification
- **HeliosDB-Proxy** serverless `POST /sql` (`:9093`) & GraphQL (`:9091`) clients with automatic causal `X-Helios-Resume-Token` / `X-Helios-Commit-LSN` RYW tracking, zero-trust auth, `:9090` control plane (`ProxyAdminClient`), and PG-wire `BuildProxyDSN` / `HintBuilder`
- **HeliosDB-CodeKB-MCP** (`:8765/mcp`) & Nano/Proxy MCP client (`CodeKBClient`, `MCPClient`) decoding `helios.answer_card.v1`

For HeliosDB-Proxy WASM plugins in Go/TinyGo, see [`proxy-plugin-wasm/`](proxy-plugin-wasm/).
For HeliosDB Full stored procedures (**Preview / Pending Server Support** — not currently enabled on `heliosdb-full`), see [`wasm/`](wasm/).

> **Edition note:** HTTP `/v1/...` routes target **HeliosDB-Nano** (`>=5.0.1`, tested on `5.3.1`) and **HeliosDB-Lite** HTTP gateways. Connect to **HeliosDB-Full** with standard Go PostgreSQL drivers (`pgx`, `database/sql`).

## Install & Tagging

Go submodules in this repository use path-prefixed semantic tags (`sdks/go/vX.Y.Z`, `sdks/go/proxy-plugin-wasm/vX.Y.Z`, `sdks/go/wasm/vX.Y.Z`):

```bash
go get github.com/HeliosDatabase/HeliosDB-SDKs/sdks/go@v0.2.0
# or latest tag:
go get github.com/HeliosDatabase/HeliosDB-SDKs/sdks/go@latest
```

## Quickstart

```go
package main

import (
	"context"
	"fmt"
	"log"

	heliosdb "github.com/HeliosDatabase/HeliosDB-SDKs/sdks/go"
)

func main() {
	ctx := context.Background()

	// 1. HeliosDB-Nano REST + Hrana v2
	client, err := heliosdb.NewClient("http://localhost:8080",
		heliosdb.WithBasicAuth("postgres", "secret"),
		heliosdb.WithBranch("main"),
	)
	if err != nil {
		log.Fatal(err)
	}
	res, err := client.Query(ctx, "SELECT * FROM users WHERE id = $1", 1)
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(res.Rows)

	// 2. HeliosDB-Proxy serverless SQL with automatic causal ResumeToken RYW
	proxyClient, _ := heliosdb.NewProxySQLClient("http://127.0.0.1:9093",
		heliosdb.WithProxyTenant("acme"),
		heliosdb.WithProxyBearerToken("jwt-token"),
	)
	_, _ = proxyClient.Query(ctx, "INSERT INTO events (kind) VALUES ($1)", "login")
	events, _ := proxyClient.Query(ctx, "SELECT * FROM events")
	fmt.Println(events.RowCount, "resume_token:", proxyClient.ResumeToken())

	// 3. HeliosDB-CodeKB-MCP v0.5.0
	kb := heliosdb.NewCodeKBClient("http://127.0.0.1:8765/mcp")
	card, _ := kb.Ask(ctx, "How does hybrid search work?", "answer", 1500)
	if card.AnswerCard != nil {
		fmt.Println(card.AnswerCard.Summary)
	}
}
```

## Development

```bash
cd sdks/go
go vet ./...
go test -v ./...
```

## License

Apache-2.0 — see [LICENSE](../../LICENSE).
