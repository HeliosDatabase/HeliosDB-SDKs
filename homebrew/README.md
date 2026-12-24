# HeliosDB Reference Homebrew Formulas

> **Authoritative Tap Notice:** [`HeliosDatabase/homebrew-tap`](https://github.com/HeliosDatabase/homebrew-tap) is the authoritative Homebrew tap and is updated automatically with verified release SHA-256 checksums by each product repository's `release.yml` workflow:
> - [`HeliosDatabase/HeliosDB-Proxy`](https://github.com/HeliosDatabase/HeliosDB-Proxy) (`heliosdb-proxy`)
> - [`HeliosDatabase/HeliosDB-Nano`](https://github.com/HeliosDatabase/HeliosDB-Nano) (`heliosdb-nano`)
> - [`HeliosDatabase/HeliosDB-CodeKB-MCP`](https://github.com/HeliosDatabase/HeliosDB-CodeKB-MCP) (`heliosdb-codekb-mcp`)
>
> The formula templates in this directory (`SDKs/homebrew/`) are retained as historical reference snapshots only. [`.github/workflows/homebrew-sync.yml`](../.github/workflows/homebrew-sync.yml) runs Ruby syntax validation on them and does **not** push or overwrite `HeliosDatabase/homebrew-tap`.

## Installation (Authoritative Tap)

Install pre-built release binaries on macOS (Apple Silicon & Intel) and Linux (`x86_64` & `aarch64`) directly from the authoritative tap:

```bash
brew tap heliosdatabase/tap
brew install heliosdatabase/tap/heliosdb-nano
brew install heliosdatabase/tap/heliosdb-proxy
brew install heliosdatabase/tap/heliosdb-codekb-mcp
```

Or without adding the tap separately:

```bash
brew install heliosdatabase/tap/heliosdb-proxy
```

## Reference Snapshots in This Directory

| Formula | Snapshot Version | Description |
|---------|------------------|-------------|
| [`heliosdb-nano.rb`](heliosdb-nano.rb) | `5.3.1` | HeliosDB-Nano single-node database server & CLI |
| [`heliosdb-proxy.rb`](heliosdb-proxy.rb) | `3.3.2` | HeliosDB-Proxy connection router, HTTP `/sql` gateway & Admin API |
| [`heliosdb-codekb-mcp.rb`](heliosdb-codekb-mcp.rb) | `0.5.0` | HeliosDB-CodeKB-MCP local codebase MCP server |

## License

Apache-2.0 — see [LICENSE](../LICENSE).
