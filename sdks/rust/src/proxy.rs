//! HeliosDB-Proxy (`v3.3+`) HTTP SQL (`:9093`), GraphQL (`:9091`), Admin (`:9090`), and PG-wire helpers.

use crate::client::{encode_basic_header, url_encode_component};
use crate::error::{parse_api_error, Result};
use crate::types::ToSqlValue;
use reqwest::header::{HeaderMap, HeaderValue};
use reqwest::Client as HttpClient;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, RwLock};
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct ProxyConfig {
    pub base_url: String,
    pub api_key: Option<String>,
    pub bearer_token: Option<String>,
    pub basic_auth: Option<(String, String)>,
    pub tenant_header: String,
    pub tenant_id: Option<String>,
    pub role: Option<String>,
    pub array_mode: bool,
    pub timeout: Duration,
}

impl Default for ProxyConfig {
    fn default() -> Self {
        Self {
            base_url: "http://127.0.0.1:9093".to_string(),
            api_key: None,
            bearer_token: None,
            basic_auth: None,
            tenant_header: "X-Tenant-Id".to_string(),
            tenant_id: None,
            role: None,
            array_mode: false,
            timeout: Duration::from_secs(30),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct ProxyField {
    pub name: String,
    #[serde(rename = "dataTypeID")]
    pub data_type_id: u32,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ProxySqlResult {
    pub command: String,
    #[serde(rename = "rowCount")]
    pub row_count: usize,
    pub rows: serde_json::Value,
    pub fields: Vec<ProxyField>,
    #[serde(skip)]
    pub cache_status: Option<String>,
    #[serde(skip)]
    pub commit_lsn: Option<String>,
    #[serde(skip)]
    pub resume_token: Option<String>,
}

#[derive(Default)]
struct CausalState {
    resume_token: Option<String>,
    min_lsn: Option<String>,
    last_cache: Option<String>,
}

/// Client for HeliosProxy `:9093` `POST /sql` and `:9091` GraphQL with automatic causal RYW tracking.
#[derive(Clone)]
pub struct ProxySqlClient {
    config: ProxyConfig,
    http: HttpClient,
    causal: Arc<RwLock<CausalState>>,
}

impl ProxySqlClient {
    pub fn new(mut config: ProxyConfig) -> Result<Self> {
        config.base_url = config.base_url.trim_end_matches('/').to_string();
        let _ = url::Url::parse(&config.base_url)?;
        let http = HttpClient::builder().timeout(config.timeout).build()?;
        Ok(Self {
            config,
            http,
            causal: Arc::new(RwLock::new(CausalState::default())),
        })
    }

    pub fn resume_token(&self) -> Option<String> {
        self.causal.read().ok().and_then(|g| g.resume_token.clone())
    }

    pub fn set_resume_token(&self, token: Option<String>) {
        if let Ok(mut g) = self.causal.write() {
            g.resume_token = token;
        }
    }

    pub fn min_lsn(&self) -> Option<String> {
        self.causal.read().ok().and_then(|g| g.min_lsn.clone())
    }

    pub fn last_cache_status(&self) -> Option<String> {
        self.causal.read().ok().and_then(|g| g.last_cache.clone())
    }

    fn build_headers(&self) -> HeaderMap {
        let mut h = HeaderMap::new();
        if let Some(ref tok) = self.config.bearer_token {
            if let Ok(v) = HeaderValue::from_str(&format!("Bearer {tok}")) {
                h.insert("Authorization", v);
            }
        } else if let Some(ref key) = self.config.api_key {
            if let Ok(v) = HeaderValue::from_str(key) {
                h.insert("X-API-Key", v);
            }
        } else if let Some((ref u, ref p)) = self.config.basic_auth {
            if let Ok(v) = HeaderValue::from_str(&encode_basic_header(u, p)) {
                h.insert("Authorization", v);
            }
        }
        if let Some(ref role) = self.config.role {
            if let Ok(v) = HeaderValue::from_str(role) {
                h.insert("X-Helios-Role", v);
            }
        }
        if let Some(ref tenant) = self.config.tenant_id {
            if let (Ok(hn), Ok(hv)) = (
                reqwest::header::HeaderName::from_bytes(self.config.tenant_header.as_bytes()),
                HeaderValue::from_str(tenant),
            ) {
                h.insert(hn, hv);
            }
        }
        if self.config.array_mode {
            h.insert("Neon-Array-Mode", HeaderValue::from_static("true"));
        }
        if let Ok(g) = self.causal.read() {
            if let Some(ref rt) = g.resume_token {
                if let Ok(v) = HeaderValue::from_str(rt) {
                    h.insert("X-Helios-Resume-Token", v);
                }
            } else if let Some(ref lsn) = g.min_lsn {
                if let Ok(v) = HeaderValue::from_str(lsn) {
                    h.insert("X-Helios-Min-LSN", v);
                }
            }
        }
        h
    }

    fn capture_headers(&self, hdrs: &HeaderMap) -> (Option<String>, Option<String>, Option<String>) {
        let cache = hdrs
            .get("x-helios-cache")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let lsn = hdrs
            .get("x-helios-commit-lsn")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let tok = hdrs
            .get("x-helios-resume-token")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        if let Ok(mut g) = self.causal.write() {
            if cache.is_some() {
                g.last_cache = cache.clone();
            }
            if lsn.is_some() {
                g.min_lsn = lsn.clone();
            }
            if tok.is_some() {
                g.resume_token = tok.clone();
            }
        }
        (cache, lsn, tok)
    }

    pub async fn query(&self, sql: &str, params: &[&dyn ToSqlValue]) -> Result<ProxySqlResult> {
        let raw_params: Vec<serde_json::Value> = params.iter().map(|p| p.to_raw_json()).collect();
        let mut body = serde_json::json!({ "query": sql });
        if !raw_params.is_empty() {
            body["params"] = serde_json::Value::Array(raw_params);
        }
        let resp = self
            .http
            .post(format!("{}/sql", self.config.base_url))
            .headers(self.build_headers())
            .json(&body)
            .send()
            .await?;
        let status = resp.status();
        let (cache, lsn, tok) = self.capture_headers(resp.headers());
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(parse_api_error(status.as_u16(), &text));
        }
        let mut out: ProxySqlResult = serde_json::from_str(&text)?;
        out.cache_status = cache;
        out.commit_lsn = lsn;
        out.resume_token = tok;
        Ok(out)
    }

    pub async fn graphql_execute(
        &self,
        graphql_url: &str,
        query: &str,
        variables: Option<serde_json::Value>,
        operation_name: Option<&str>,
    ) -> Result<serde_json::Value> {
        let mut body = serde_json::json!({ "query": query });
        if let Some(v) = variables {
            body["variables"] = v;
        }
        if let Some(op) = operation_name {
            body["operationName"] = serde_json::Value::String(op.to_string());
        }
        let resp = self
            .http
            .post(format!("{}/graphql", graphql_url.trim_end_matches('/')))
            .headers(self.build_headers())
            .json(&body)
            .send()
            .await?;
        let status = resp.status();
        let _ = self.capture_headers(resp.headers());
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(parse_api_error(status.as_u16(), &text));
        }
        Ok(serde_json::from_str(&text)?)
    }
}

/// Client for HeliosProxy's `:9090` live control-plane endpoints.
#[derive(Clone)]
pub struct ProxyAdminClient {
    base_url: String,
    admin_token: Option<String>,
    http: HttpClient,
}

impl ProxyAdminClient {
    pub fn new(base_url: impl Into<String>, admin_token: Option<String>) -> Result<Self> {
        let clean = base_url.into().trim_end_matches('/').to_string();
        let _ = url::Url::parse(&clean)?;
        Ok(Self {
            base_url: clean,
            admin_token,
            http: HttpClient::builder().timeout(Duration::from_secs(30)).build()?,
        })
    }

    async fn req_json<B: Serialize, T: DeserializeOwned>(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<&B>,
    ) -> Result<T> {
        let mut req = self.http.request(method, format!("{}{}", self.base_url, path));
        if let Some(ref tok) = self.admin_token {
            req = req.header("Authorization", format!("Bearer {tok}"));
        }
        if let Some(b) = body {
            req = req.json(b);
        }
        let resp = req.send().await?;
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(parse_api_error(status.as_u16(), &text));
        }
        if text.trim().is_empty() {
            return Ok(serde_json::from_str("null")?);
        }
        Ok(serde_json::from_str(&text)?)
    }

    pub async fn stats(&self) -> Result<serde_json::Value> {
        self.req_json::<(), _>(reqwest::Method::GET, "/api/stats", None).await
    }

    pub async fn db_vitals(&self) -> Result<serde_json::Value> {
        self.req_json::<(), _>(reqwest::Method::GET, "/api/db/vitals", None).await
    }

    pub async fn topology(&self) -> Result<serde_json::Value> {
        self.req_json::<(), _>(reqwest::Method::GET, "/topology", None).await
    }

    pub async fn explain_route(&self, req_body: &serde_json::Value) -> Result<serde_json::Value> {
        self.req_json(reqwest::Method::POST, "/api/route/explain", Some(req_body))
            .await
    }

    pub async fn apply_tune(&self, patch: &serde_json::Value) -> Result<serde_json::Value> {
        self.req_json(reqwest::Method::POST, "/api/admin/tune", Some(patch))
            .await
    }

    pub async fn undo_tune(&self) -> Result<serde_json::Value> {
        let empty = serde_json::json!({});
        self.req_json(reqwest::Method::POST, "/api/admin/tune/undo", Some(&empty))
            .await
    }

    pub async fn sharding_status(&self) -> Result<serde_json::Value> {
        self.req_json::<(), _>(reqwest::Method::GET, "/api/sharding/status", None)
            .await
    }

    pub async fn sharding_skew(&self) -> Result<serde_json::Value> {
        self.req_json::<(), _>(reqwest::Method::GET, "/api/sharding/skew", None)
            .await
    }

    pub async fn sharding_advisor(&self) -> Result<serde_json::Value> {
        self.req_json::<(), _>(reqwest::Method::GET, "/api/sharding/advisor", None)
            .await
    }

    pub async fn create_branch(&self, name: &str, base: Option<&str>) -> Result<serde_json::Value> {
        let mut body = serde_json::json!({ "name": name });
        if let Some(b) = base {
            body["base"] = serde_json::Value::String(b.to_string());
        }
        self.req_json(reqwest::Method::POST, "/api/branch", Some(&body))
            .await
    }

    pub async fn delete_branch(&self, name: &str) -> Result<serde_json::Value> {
        self.req_json::<(), _>(
            reqwest::Method::DELETE,
            &format!("/api/branch?name={}", url_encode_component(name)),
            None,
        )
        .await
    }
}

/// Builder for `/*helios:...*/` SQL routing/cache/sharding comment hints.
#[derive(Debug, Default, Clone)]
pub struct HeliosHintBuilder {
    kv: BTreeMap<String, String>,
}

impl HeliosHintBuilder {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn set(mut self, key: impl Into<String>, value: impl Into<String>) -> Self {
        self.kv.insert(key.into(), value.into());
        self
    }
    pub fn route(self, target: &str) -> Self {
        self.set("route", target)
    }
    pub fn cache(self, mode: &str) -> Self {
        self.set("cache", mode)
    }
    pub fn shard(self, shard_id: &str) -> Self {
        self.set("shard", shard_id)
    }
    pub fn branch(self, name: &str) -> Self {
        self.set("branch", name)
    }
    pub fn min_lsn(self, lsn: &str) -> Self {
        self.set("min_lsn", lsn)
    }
    pub fn resume_token(self, tok: &str) -> Self {
        self.set("resume_token", tok)
    }
    pub fn priority(self, prio: &str) -> Self {
        self.set("priority", prio)
    }
    pub fn apply(&self, sql: &str) -> String {
        if self.kv.is_empty() {
            return sql.to_string();
        }
        let pairs: Vec<String> = self.kv.iter().map(|(k, v)| format!("{k}={v}")).collect();
        format!("/*helios:{}*/ {sql}", pairs.join(","))
    }
}

/// Helper for PG-wire connection URIs targeting HeliosProxy (`<db>@<branch>` and `helios.*` GUCs).
pub fn build_proxy_dsn(
    host: &str,
    port: u16,
    user: Option<&str>,
    password: Option<&str>,
    database: &str,
    branch: Option<&str>,
    helios_opts: &HashMap<&str, &str>,
) -> String {
    let db = match branch {
        Some(b) if !b.is_empty() && !database.contains('@') => format!("{database}@{b}"),
        _ => database.to_string(),
    };
    let auth = match (user, password) {
        (Some(u), Some(p)) => format!("{}:{}@", url_encode_component(u), url_encode_component(p)),
        (Some(u), None) => format!("{}@", url_encode_component(u)),
        _ => String::new(),
    };
    let mut query = Vec::new();
    if !helios_opts.is_empty() {
        let mut keys: Vec<&&str> = helios_opts.keys().collect();
        keys.sort();
        let opts_str: Vec<String> = keys
            .into_iter()
            .map(|k| format!("-c {}={}", k, helios_opts[k]))
            .collect();
        query.push(format!("options={}", url_encode_component(&opts_str.join(" "))));
    }
    if query.is_empty() {
        format!("postgres://{auth}{host}:{port}/{db}")
    } else {
        format!("postgres://{auth}{host}:{port}/{db}?{}", query.join("&"))
    }
}
