# HeliosDB-Proxy Go/TinyGo WASM Plugin SDK

Write **HeliosDB-Proxy (`v3.0`–`v3.3.2`)** data-plane WASM plugins in Go using TinyGo (`-target=wasm-unknown`), signed with `helios-plugin pack --sign-with` (`schema_version = "1.1"`).

> Note: For **HeliosDB Full stored procedures**, use [`../wasm/`](../wasm/) instead.

## ABI Contract

- Required exports: `memory`, `alloc(size i32) i32`, `dealloc(ptr i32, size i32)`, and one or more Proxy hooks (`pre_query`, `route`, `post_query`, `authenticate`).
- Host imports (`env`): `kv_get`, `kv_set`, `kv_delete`, `sha256_hex` (`KVGet` supports up to 64 KiB values).
- Native unit testing works with plain `go test ./...` without TinyGo.

## Build & Sign

```bash
tinygo build -target=wasm-unknown -gc=conservative -opt=z -no-debug -o plugin.wasm .
helios-plugin pack --manifest plugin.toml --wasm plugin.wasm --sign-with signing.key -o plugin-1.0.0.tar.gz
```
