# HeliosDB Homebrew Formulas

Official Homebrew tap formulas for installing pre-built release binaries on macOS (Apple Silicon & Intel) and Linux (`x86_64` & `aarch64`):

| Formula | Version | Description |
|---------|---------|-------------|
| [`heliosdb-nano.rb`](heliosdb-nano.rb) | `5.3.1` | HeliosDB-Nano single-node database server & CLI |
| [`heliosdb-proxy.rb`](heliosdb-proxy.rb) | `3.3.2` | HeliosDB-Proxy connection router, HTTP `/sql` gateway & Admin API |
| [`heliosdb-codekb-mcp.rb`](heliosdb-codekb-mcp.rb) | `0.5.0` | HeliosDB-CodeKB-MCP local codebase MCP server |

> **Checksum Sync Note:** `heliosdb-nano.rb` (`5.3.1`) and `heliosdb-codekb-mcp.rb` (`0.5.0`) currently carry zeroed placeholder SHA-256 values (`0000...0000`) while awaiting automated checksum population from the `HeliosDatabase/homebrew-tap` release sync workflow ([`homebrew-sync.yml`](../.github/workflows/homebrew-sync.yml)).

## Installation

```bash
# Install directly from a formula file
brew install --formula homebrew/heliosdb-nano.rb
brew install --formula homebrew/heliosdb-proxy.rb
brew install --formula homebrew/heliosdb-codekb-mcp.rb
```

Each formula verifies the release SHA-256 checksum and checks `<binary> --version` in `test do`.

## License

Apache-2.0 — see [LICENSE](../LICENSE).
