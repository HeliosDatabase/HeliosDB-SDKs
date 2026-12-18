# HeliosDB CLI (`@heliosdb/cli` v4.0.0)

Unified command-line installer and launcher for the HeliosDB ecosystem:

- **HeliosDB-Nano** (`v5.3.1`)
- **HeliosDB-Proxy** (`v3.3.2`)
- **HeliosDB-CodeKB-MCP** (`v0.5.0`)

> Server edition note: `heliosdb start` and Nano HTTP `/v1/...` subcommands target **HeliosDB Nano** (`5.3.1`).

## Quick Start

```bash
npx @heliosdb/cli init
npx @heliosdb/cli start
npx @heliosdb/cli version
```

Or install globally:

```bash
npm install -g @heliosdb/cli
```

## Commands

| Command | Description |
|---------|-------------|
| `heliosdb init` | Scaffold a local HeliosDB project |
| `heliosdb start` | Download (if needed) and start HeliosDB Nano `v5.3.1` |
| `heliosdb studio` | Open API explorer (Swagger UI) |
| `heliosdb version` | Print CLI and target component versions (`5.3.1`, `3.3.2`, `0.5.0`) |
| `heliosdb <nano-cmd>` | Pass-through to Nano (`dev`, `doctor`, `repl`, `query`, `shard`, `mcp`, `admin`, `audit`, `backup`, `restore`) |
| `heliosdb proxy <cmd>` | Download and run `heliosdb-proxy` (`start`, `check`, `top`, `shard`, `cluster`) |
| `heliosdb codekb <cmd>` | Run `heliosdb-codekb-mcp` (`init`, `ingest`, `serve`, `status`, `doctor`) or `setup` |

### Configure CodeKB-MCP in `.mcp.json` and `.vscode/mcp.json`

```bash
npx @heliosdb/cli codekb setup
```

`codekb setup` non-destructively writes or updates `.mcp.json` (`mcpServers.helios-codekb`) and `.vscode/mcp.json` (`servers.helios-codekb`) pointing at `http://127.0.0.1:8765/mcp` (override with `--url`).

## Testing

```bash
node --check index.js
node --test test.js
```

## License

Apache-2.0 — see [LICENSE](../LICENSE).
