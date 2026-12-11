//! Rust WASM Plugin SDK for HeliosDB-Proxy (`v3.0` - `v3.3+`).
//!
//! Targets `wasm32-unknown-unknown` (`no_std` + `alloc`) and supports native
//! host unit testing via pure-Rust KV and SHA-256 test backends.

#![cfg_attr(not(test), no_std)]

extern crate alloc as core_alloc;

use core_alloc::collections::BTreeMap;
use core_alloc::string::String;
use core_alloc::vec::Vec;
use serde::{Deserialize, Serialize};

/// Mirror of Proxy `plugins::HookContext`, including v3.2 zero-trust and routing attributes.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct HookContext {
    #[serde(default)]
    pub request_id: String,
    #[serde(default)]
    pub client_id: Option<String>,
    #[serde(default)]
    pub identity: Option<String>,
    #[serde(default)]
    pub database: Option<String>,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub attributes: BTreeMap<String, String>,
}

impl HookContext {
    pub fn attr(&self, key: &str) -> Option<&str> {
        self.attributes.get(key).map(|s| s.as_str())
    }

    pub fn user_id(&self) -> Option<&str> {
        self.attr("identity.user_id")
    }

    pub fn username(&self) -> Option<&str> {
        self.attr("identity.username")
    }

    pub fn tenant_id(&self) -> Option<&str> {
        self.attr("tenant_id")
    }

    pub fn vector_node(&self) -> Option<&str> {
        self.attr("helios.vector_node")
    }

    pub fn agent_id(&self) -> Option<&str> {
        self.attr("agent_id")
    }

    pub fn model_id(&self) -> Option<&str> {
        self.attr("model_id")
    }

    pub fn roles(&self) -> Vec<String> {
        let Some(raw) = self.attr("identity.roles") else {
            return Vec::new();
        };
        if raw.starts_with('[') {
            if let Ok(list) = serde_json::from_str::<Vec<String>>(raw) {
                return list;
            }
        }
        raw.split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .collect()
    }
}

/// Mirror of Proxy `plugins::QueryContext`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct QueryContext {
    pub query: String,
    #[serde(default)]
    pub normalized: String,
    #[serde(default)]
    pub tables: Vec<String>,
    #[serde(default)]
    pub is_read_only: bool,
    pub hook_context: HookContext,
}

/// Result returned by `pre_query` hook.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum PreQueryResult {
    Continue,
    Rewrite { sql: String },
    Block { reason: String },
    Cached { bytes: Vec<u8> },
}

/// Result returned by `route` hook.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum RouteResult {
    Default,
    Node {
        #[serde(default)]
        target: String,
    },
    Primary,
    Standby,
    Branch {
        #[serde(default)]
        target: String,
    },
    Block {
        #[serde(default)]
        reason: String,
    },
}

/// Mirror of Proxy `plugins::PostQueryOutcome`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PostQueryOutcome {
    pub success: bool,
    #[serde(default)]
    pub target_node: Option<String>,
    pub elapsed_us: u64,
    pub response_bytes: u64,
    #[serde(default)]
    pub error: Option<String>,
}

/// Combined payload passed to `post_query`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PostQueryEnvelope {
    pub query_context: QueryContext,
    pub outcome: PostQueryOutcome,
}

/// Payload passed to `authenticate`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AuthRequest {
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub client_ip: String,
    #[serde(default)]
    pub database: String,
}

/// Identity returned by `authenticate` on success.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct AuthIdentity {
    pub user_id: String,
    pub username: String,
    #[serde(default)]
    pub roles: Vec<String>,
    #[serde(default)]
    pub tenant_id: Option<String>,
}

/// Result returned by `authenticate` hook.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum AuthResult {
    Success { identity: AuthIdentity },
    Denied { message: String },
    Defer,
}

/// Pack `(ptr, len)` into Proxy's i64 ABI format `(ptr << 32) | (len & 0xFFFF_FFFF)`.
#[inline]
pub fn pack(ptr: i32, len: i32) -> i64 {
    ((ptr as i64) << 32) | (len as i64 & 0xFFFF_FFFF)
}

/// Read input bytes passed by Proxy host.
///
/// # Safety
/// Caller guarantees `(ptr, len)` came from a valid guest allocation populated by the host.
pub unsafe fn read_args<'a>(ptr: i32, len: i32) -> &'a [u8] {
    if ptr == 0 || len <= 0 {
        return &[];
    }
    core::slice::from_raw_parts(ptr as *const u8, len as usize)
}

/// Emit `alloc(size: i32) -> i32` and `dealloc(ptr: i32, size: i32)` exports using
/// `core_alloc::vec::Vec` + `core::mem::forget` so freed memory is reclaimed properly.
#[macro_export]
macro_rules! proxy_plugin_alloc {
    () => {
        #[no_mangle]
        pub extern "C" fn alloc(size: i32) -> i32 {
            if size <= 0 {
                return 0;
            }
            let mut buf: Vec<u8> = Vec::with_capacity(size as usize);
            let ptr = buf.as_mut_ptr();
            core::mem::forget(buf);
            ptr as i32
        }

        #[no_mangle]
        pub unsafe extern "C" fn dealloc(ptr: i32, size: i32) {
            if ptr != 0 && size > 0 {
                let _ = Vec::from_raw_parts(ptr as *mut u8, 0, size as usize);
            }
        }
    };
}

#[cfg(target_arch = "wasm32")]
extern "C" {
    #[link_name = "alloc"]
    fn __helios_alloc(size: i32) -> i32;
}

/// Allocate output inside guest linear memory and return packed `(ptr, len)`.
pub fn write_result(bytes: &[u8]) -> i64 {
    if bytes.is_empty() {
        return 0;
    }
    #[cfg(target_arch = "wasm32")]
    {
        let len = bytes.len() as i32;
        let ptr = unsafe { __helios_alloc(len) };
        unsafe {
            core::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr as *mut u8, bytes.len());
        }
        pack(ptr, len)
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        bytes.len() as i64
    }
}

/// Maximum single host KV payload cap (`64 KiB`, matching HeliosProxy default `kv_max_value_bytes`).
pub const KV_MAX_BYTES: usize = 64 * 1024;
#[cfg(target_arch = "wasm32")]
const KV_INITIAL_BYTES: usize = 8 * 1024;

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
extern "C" {
    fn kv_get(key_ptr: i32, key_len: i32, val_out_ptr: i32, val_max_len: i32) -> i32;
    fn kv_set(key_ptr: i32, key_len: i32, val_ptr: i32, val_len: i32) -> i32;
    fn kv_delete(key_ptr: i32, key_len: i32) -> i32;
    fn sha256_hex(in_ptr: i32, in_len: i32, out_ptr: i32) -> i32;
}

#[cfg(all(not(target_arch = "wasm32"), test))]
mod host_stub {
    use super::*;
    use std::sync::{Mutex, OnceLock};

    static KV: OnceLock<Mutex<BTreeMap<Vec<u8>, Vec<u8>>>> = OnceLock::new();

    fn store() -> &'static Mutex<BTreeMap<Vec<u8>, Vec<u8>>> {
        KV.get_or_init(|| Mutex::new(BTreeMap::new()))
    }

    pub fn kv_get(key: &[u8]) -> Option<Vec<u8>> {
        store().lock().ok()?.get(key).cloned()
    }

    pub fn kv_set(key: &[u8], val: &[u8]) -> bool {
        if val.len() > KV_MAX_BYTES {
            return false;
        }
        if let Ok(mut g) = store().lock() {
            g.insert(key.to_vec(), val.to_vec());
            true
        } else {
            false
        }
    }

    pub fn kv_delete(key: &[u8]) -> bool {
        store()
            .lock()
            .ok()
            .and_then(|mut g| g.remove(key))
            .is_some()
    }

    pub fn sha256_hex(input: &[u8]) -> String {
        // FIPS 180-4 SHA-256 pure-Rust implementation for host unit tests.
        const K: [u32; 64] = [
            0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
            0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
            0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
            0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
            0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
            0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
            0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
            0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
            0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
            0xc67178f2,
        ];
        let mut h: [u32; 8] = [
            0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
            0x5be0cd19,
        ];
        let mut msg = input.to_vec();
        let bit_len = (msg.len() as u64) * 8;
        msg.push(0x80);
        while (msg.len() % 64) != 56 {
            msg.push(0);
        }
        msg.extend_from_slice(&bit_len.to_be_bytes());
        for chunk in msg.chunks_exact(64) {
            let mut w = [0u32; 64];
            for i in 0..16 {
                w[i] = u32::from_be_bytes(chunk[i * 4..i * 4 + 4].try_into().unwrap());
            }
            for i in 16..64 {
                let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
                let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
                w[i] = w[i - 16]
                    .wrapping_add(s0)
                    .wrapping_add(w[i - 7])
                    .wrapping_add(s1);
            }
            let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
            for i in 0..64 {
                let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
                let ch = (e & f) ^ ((!e) & g);
                let temp1 = hh
                    .wrapping_add(s1)
                    .wrapping_add(ch)
                    .wrapping_add(K[i])
                    .wrapping_add(w[i]);
                let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
                let maj = (a & b) ^ (a & c) ^ (b & c);
                let temp2 = s0.wrapping_add(maj);
                hh = g;
                g = f;
                f = e;
                e = d.wrapping_add(temp1);
                d = c;
                c = b;
                b = a;
                a = temp1.wrapping_add(temp2);
            }
            for (slot, delta) in h.iter_mut().zip([a, b, c, d, e, f, g, hh]) {
                *slot = slot.wrapping_add(delta);
            }
        }
        let mut hex = String::with_capacity(64);
        for word in h {
            for b in word.to_be_bytes() {
                const HEX: &[u8; 16] = b"0123456789abcdef";
                hex.push(HEX[(b >> 4) as usize] as char);
                hex.push(HEX[(b & 0xf) as usize] as char);
            }
        }
        hex
    }
}

#[cfg(all(not(target_arch = "wasm32"), not(test)))]
mod host_stub {
    use super::*;
    pub fn kv_get(_key: &[u8]) -> Option<Vec<u8>> { None }
    pub fn kv_set(_key: &[u8], _val: &[u8]) -> bool { false }
    pub fn kv_delete(_key: &[u8]) -> bool { false }
    pub fn sha256_hex(_input: &[u8]) -> String { String::new() }
}

/// Read value from Proxy host KV namespace, auto-sizing up to `64 KiB` on `-2`.
pub fn kv_read(key: &[u8]) -> Option<Vec<u8>> {
    #[cfg(target_arch = "wasm32")]
    {
        let mut cap = KV_INITIAL_BYTES;
        while cap <= KV_MAX_BYTES {
            let mut buf = vec![0u8; cap];
            let written = unsafe {
                kv_get(
                    key.as_ptr() as i32,
                    key.len() as i32,
                    buf.as_mut_ptr() as i32,
                    cap as i32,
                )
            };
            if written >= 0 {
                buf.truncate(written as usize);
                return Some(buf);
            }
            if written != -2 {
                return None;
            }
            cap *= 2;
        }
        None
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        host_stub::kv_get(key)
    }
}

/// Write value into Proxy host KV namespace.
pub fn kv_write(key: &[u8], value: &[u8]) -> bool {
    #[cfg(target_arch = "wasm32")]
    {
        unsafe {
            kv_set(
                key.as_ptr() as i32,
                key.len() as i32,
                value.as_ptr() as i32,
                value.len() as i32,
            ) == 0
        }
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        host_stub::kv_set(key, value)
    }
}

/// Delete key from Proxy host KV namespace.
pub fn kv_remove(key: &[u8]) -> bool {
    #[cfg(target_arch = "wasm32")]
    {
        unsafe { kv_delete(key.as_ptr() as i32, key.len() as i32) >= 0 }
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        host_stub::kv_delete(key)
    }
}

/// Compute lowercase 64-char SHA-256 hex digest using Proxy `env.sha256_hex`.
pub fn sha256_digest_hex(input: &[u8]) -> String {
    #[cfg(target_arch = "wasm32")]
    {
        let mut out = vec![0u8; 64];
        let written = unsafe {
            sha256_hex(
                input.as_ptr() as i32,
                input.len() as i32,
                out.as_mut_ptr() as i32,
            )
        };
        if written <= 0 {
            return String::new();
        }
        out.truncate(written as usize);
        String::from_utf8(out).unwrap_or_default()
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        host_stub::sha256_hex(input)
    }
}

pub fn dispatch_pre_query_bytes<F: FnOnce(QueryContext) -> PreQueryResult>(bytes: &[u8], f: F) -> PreQueryResult {
    match serde_json::from_slice::<QueryContext>(bytes) {
        Ok(q) => f(q),
        Err(e) => PreQueryResult::Block {
            reason: core_alloc::format!("invalid query context: {e}"),
        },
    }
}

pub fn dispatch_pre_query<F: FnOnce(QueryContext) -> PreQueryResult>(ptr: i32, len: i32, f: F) -> i64 {
    let bytes = unsafe { read_args(ptr, len) };
    let res = dispatch_pre_query_bytes(bytes, f);
    let encoded = serde_json::to_vec(&res).unwrap_or_default();
    write_result(&encoded)
}

pub fn dispatch_route_bytes<F: FnOnce(QueryContext) -> RouteResult>(bytes: &[u8], f: F) -> RouteResult {
    match serde_json::from_slice::<QueryContext>(bytes) {
        Ok(q) => f(q),
        Err(e) => RouteResult::Block {
            reason: core_alloc::format!("invalid query context: {e}"),
        },
    }
}

pub fn dispatch_route<F: FnOnce(QueryContext) -> RouteResult>(ptr: i32, len: i32, f: F) -> i64 {
    let bytes = unsafe { read_args(ptr, len) };
    let res = dispatch_route_bytes(bytes, f);
    let encoded = serde_json::to_vec(&res).unwrap_or_default();
    write_result(&encoded)
}

pub fn dispatch_post_query_bytes<F: FnOnce(PostQueryEnvelope)>(bytes: &[u8], f: F) {
    if let Ok(env) = serde_json::from_slice::<PostQueryEnvelope>(bytes) {
        f(env);
    }
}

pub fn dispatch_post_query<F: FnOnce(PostQueryEnvelope)>(ptr: i32, len: i32, f: F) {
    let bytes = unsafe { read_args(ptr, len) };
    dispatch_post_query_bytes(bytes, f);
}

pub fn dispatch_authenticate_bytes<F: FnOnce(AuthRequest) -> AuthResult>(bytes: &[u8], f: F) -> AuthResult {
    match serde_json::from_slice::<AuthRequest>(bytes) {
        Ok(req) => f(req),
        Err(e) => AuthResult::Denied {
            message: core_alloc::format!("invalid auth request: {e}"),
        },
    }
}

pub fn dispatch_authenticate<F: FnOnce(AuthRequest) -> AuthResult>(ptr: i32, len: i32, f: F) -> i64 {
    let bytes = unsafe { read_args(ptr, len) };
    let res = dispatch_authenticate_bytes(bytes, f);
    let encoded = serde_json::to_vec(&res).unwrap_or_default();
    write_result(&encoded)
}

#[macro_export]
macro_rules! export_pre_query {
    ($handler:path) => {
        #[no_mangle]
        pub extern "C" fn pre_query(ptr: i32, len: i32) -> i64 {
            $crate::dispatch_pre_query(ptr, len, $handler)
        }
    };
}

#[macro_export]
macro_rules! export_route {
    ($handler:path) => {
        #[no_mangle]
        pub extern "C" fn route(ptr: i32, len: i32) -> i64 {
            $crate::dispatch_route(ptr, len, $handler)
        }
    };
}

#[macro_export]
macro_rules! export_post_query {
    ($handler:path) => {
        #[no_mangle]
        pub extern "C" fn post_query(ptr: i32, len: i32) {
            $crate::dispatch_post_query(ptr, len, $handler)
        }
    };
}

#[macro_export]
macro_rules! export_authenticate {
    ($handler:path) => {
        #[no_mangle]
        pub extern "C" fn authenticate(ptr: i32, len: i32) -> i64 {
            $crate::dispatch_authenticate(ptr, len, $handler)
        }
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_hook_context_v32_getters() {
        let mut attrs = BTreeMap::new();
        attrs.insert("identity.user_id".into(), "u1".into());
        attrs.insert("identity.username".into(), "alice".into());
        attrs.insert("identity.roles".into(), r#"["reader","admin"]"#.into());
        attrs.insert("tenant_id".into(), "acme".into());
        attrs.insert("helios.vector_node".into(), "vec-1".into());
        attrs.insert("agent_id".into(), "a-1".into());
        attrs.insert("model_id".into(), "m-1".into());
        let ctx = HookContext {
            attributes: attrs,
            ..Default::default()
        };
        assert_eq!(ctx.user_id(), Some("u1"));
        assert_eq!(ctx.username(), Some("alice"));
        assert_eq!(ctx.tenant_id(), Some("acme"));
        assert_eq!(ctx.vector_node(), Some("vec-1"));
        assert_eq!(ctx.agent_id(), Some("a-1"));
        assert_eq!(ctx.model_id(), Some("m-1"));
        assert_eq!(ctx.roles(), vec!["reader", "admin"]);
    }

    #[test]
    fn test_kv_sha256_and_dispatch() {
        assert!(kv_write(b"rate:u1", b"10"));
        assert_eq!(kv_read(b"rate:u1").as_deref(), Some(b"10".as_slice()));
        assert!(kv_remove(b"rate:u1"));
        assert_eq!(kv_read(b"rate:u1"), None);

        assert_eq!(
            sha256_digest_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );

        let q = QueryContext {
            query: "SELECT 1".into(),
            hook_context: HookContext {
                attributes: [("tenant_id".into(), "acme".into())].into_iter().collect(),
                ..Default::default()
            },
            ..Default::default()
        };
        let bytes = serde_json::to_vec(&q).unwrap();
        let res = dispatch_route_bytes(&bytes, |ctx| {
            if ctx.hook_context.tenant_id() == Some("acme") {
                RouteResult::Branch {
                    target: "acme-branch".into(),
                }
            } else {
                RouteResult::Default
            }
        });
        assert_eq!(
            res,
            RouteResult::Branch {
                target: "acme-branch".into()
            }
        );
    }
}
