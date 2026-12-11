# HeliosDB-Proxy Rust WASM Plugin SDK (`heliosdb-proxy-plugin-sdk`)

Write **HeliosDB-Proxy (`v3.0`–`v3.3.2`)** data-plane WASM plugins in Rust (`wasm32-unknown-unknown`, `no_std` + `alloc`) compatible with `helios-plugin pack --sign-with` (`schema_version = "1.1"`).

## Exports & Host Imports

- Macro `proxy_plugin_alloc!()` exports `alloc(i32) -> i32` and `dealloc(i32, i32)`.
- Hook export macros: `export_pre_query!(fn_name)`, `export_route!(fn_name)`, `export_post_query!(fn_name)`, `export_authenticate!(fn_name)`.
- Host imports (`env`): `kv_get` (auto-grows buffer up to 64 KiB on `-2`), `kv_set`, `kv_delete`, `sha256_hex` (with pure-Rust host test fallbacks so `cargo test` runs on any host).
- `HookContext` exposes `v3.2` getters (`user_id()`, `username()`, `roles()`, `tenant_id()`, `vector_node()`, `agent_id()`, `model_id()`).
