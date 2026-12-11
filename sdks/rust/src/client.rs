//! HeliosDB HTTP REST client implementation (Nano v5.0+)

use crate::error::{parse_api_error, Error, Result};
use crate::types::*;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::Client as HttpClient;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::Duration;

/// Pure-Rust standard Base64 encoder (avoids extra crate dependencies).
pub(crate) fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3F) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3F) as usize] as char
        } else {
            '='
        });
    }
    out
}

pub(crate) fn encode_basic_header(user: &str, pass: &str) -> String {
    format!("Basic {}", encode_base64(format!("{user}:{pass}").as_bytes()))
}

pub(crate) fn url_encode_component(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

/// Injects `AS OF TIMESTAMP '<rfc3339>'` after the first table reference in a SQL SELECT.
pub fn inject_as_of_timestamp(sql: &str, timestamp: &str) -> String {
    let upper = sql.to_ascii_uppercase();
    if upper.contains(" AS OF ") {
        return sql.to_string();
    }
    let Some(from_idx) = find_keyword_from(&upper) else {
        return sql.to_string();
    };
    let rest = &sql[from_idx + 4..];
    let trimmed_start = rest.len() - rest.trim_start().len();
    let table_start = from_idx + 4 + trimmed_start;
    if table_start >= sql.len() {
        return sql.to_string();
    }
    let mut end = table_start;
    let bytes = sql.as_bytes();
    let mut in_quotes = false;
    while end < bytes.len() {
        let b = bytes[end];
        if b == b'"' {
            in_quotes = !in_quotes;
            end += 1;
            continue;
        }
        if !in_quotes
            && !(b.is_ascii_alphanumeric() || b == b'_' || b == b'.' || b == b'$')
        {
            break;
        }
        end += 1;
    }
    if end == table_start {
        return sql.to_string();
    }
    let escaped = timestamp.replace('\'', "''");
    format!("{} AS OF TIMESTAMP '{}'{}", &sql[..end], escaped, &sql[end..])
}

fn find_keyword_from(upper: &str) -> Option<usize> {
    let bytes = upper.as_bytes();
    let mut i = 0;
    let mut in_single = false;
    while i + 4 <= bytes.len() {
        if bytes[i] == b'\'' {
            in_single = !in_single;
            i += 1;
            continue;
        }
        if !in_single && &bytes[i..i + 4] == b"FROM" {
            let prev_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric() && bytes[i - 1] != b'_';
            let next_ok =
                i + 4 == bytes.len() || bytes[i + 4].is_ascii_whitespace();
            if prev_ok && next_ok {
                return Some(i);
            }
        }
        i += 1;
    }
    None
}

/// Client configuration
#[derive(Debug, Clone)]
pub struct ClientConfig {
    /// Base URL of HeliosDB instance
    pub base_url: String,
    /// API key (`X-API-Key` / `apikey`)
    pub api_key: Option<String>,
    /// Bearer JWT token (`Authorization: Bearer ...`)
    pub bearer_token: Option<String>,
    /// Basic wire-auth `(username, password)` (`Authorization` or `X-HeliosDB-Authorization`)
    pub basic_auth: Option<(String, String)>,
    /// Default branch
    pub branch: String,
    /// Extra default HTTP headers
    pub extra_headers: HashMap<String, String>,
    /// Request timeout
    pub timeout: Duration,
}

impl Default for ClientConfig {
    fn default() -> Self {
        Self {
            base_url: "http://localhost:8080".to_string(),
            api_key: None,
            bearer_token: None,
            basic_auth: None,
            branch: "main".to_string(),
            extra_headers: HashMap::new(),
            timeout: Duration::from_secs(30),
        }
    }
}

#[derive(Deserialize)]
struct ApiEnvelope<T> {
    success: bool,
    data: Option<T>,
    error: Option<String>,
}

/// HeliosDB client
#[derive(Clone)]
pub struct Client {
    pub(crate) config: ClientConfig,
    pub(crate) http: HttpClient,
}

impl Client {
    /// Create a new client
    pub fn new(config: ClientConfig) -> Result<Self> {
        let mut cfg = config;
        cfg.base_url = cfg.base_url.trim_end_matches('/').to_string();
        let _ = url::Url::parse(&cfg.base_url)?;
        let http = HttpClient::builder().timeout(cfg.timeout).build()?;

        Ok(Self { config: cfg, http })
    }

    pub(crate) fn auth_headers(&self) -> HeaderMap {
        let mut map = HeaderMap::new();
        if let Some(ref key) = self.config.api_key {
            if let Ok(v) = HeaderValue::from_str(key) {
                map.insert("X-API-Key", v);
            }
        }
        match (&self.config.basic_auth, &self.config.bearer_token) {
            (Some((user, pass)), Some(tok)) => {
                if let Ok(v) = HeaderValue::from_str(&encode_basic_header(user, pass)) {
                    map.insert("X-HeliosDB-Authorization", v);
                }
                if let Ok(v) = HeaderValue::from_str(&format!("Bearer {tok}")) {
                    map.insert("Authorization", v);
                }
            }
            (Some((user, pass)), None) => {
                if let Ok(v) = HeaderValue::from_str(&encode_basic_header(user, pass)) {
                    map.insert("Authorization", v);
                }
            }
            (None, Some(tok)) => {
                if let Ok(v) = HeaderValue::from_str(&format!("Bearer {tok}")) {
                    map.insert("Authorization", v);
                }
            }
            (None, None) => {}
        }
        for (k, val) in &self.config.extra_headers {
            if let (Ok(hk), Ok(hv)) = (
                HeaderName::from_bytes(k.as_bytes()),
                HeaderValue::from_str(val),
            ) {
                map.insert(hk, hv);
            }
        }
        map
    }

    /// Execute a SQL query on the configured branch
    pub async fn query(&self, sql: &str, params: &[&dyn ToSqlValue]) -> Result<QueryResult> {
        self.query_on_branch(&self.config.branch, sql, params).await
    }

    /// Execute a SQL query on a specific branch (`/v1/branches/:name/query`)
    pub async fn query_on_branch(
        &self,
        branch: &str,
        sql: &str,
        params: &[&dyn ToSqlValue],
    ) -> Result<QueryResult> {
        #[derive(Serialize)]
        struct QueryBody {
            sql: String,
            #[serde(skip_serializing_if = "Vec::is_empty")]
            params: Vec<QueryParam>,
        }

        let body = QueryBody {
            sql: sql.to_string(),
            params: params.iter().map(|p| p.to_query_param()).collect(),
        };

        self.post(
            &format!("/v1/branches/{}/query", url_encode_component(branch)),
            &body,
        )
        .await
    }

    /// Execute a SQL query on `/v1/databases/:name/query`
    pub async fn query_database(
        &self,
        database: &str,
        sql: &str,
        params: &[&dyn ToSqlValue],
    ) -> Result<QueryResult> {
        #[derive(Serialize)]
        struct QueryBody {
            sql: String,
            #[serde(skip_serializing_if = "Vec::is_empty")]
            params: Vec<QueryParam>,
        }

        let body = QueryBody {
            sql: sql.to_string(),
            params: params.iter().map(|p| p.to_query_param()).collect(),
        };

        self.post(
            &format!("/v1/databases/{}/query", url_encode_component(database)),
            &body,
        )
        .await
    }

    /// Execute a DDL/DML statement via `/v1/branches/:name/execute`
    pub async fn execute(&self, sql: &str, params: &[&dyn ToSqlValue]) -> Result<ExecuteResult> {
        self.execute_on_branch(&self.config.branch, sql, params)
            .await
    }

    /// Execute a DDL/DML statement on a specific branch
    pub async fn execute_on_branch(
        &self,
        branch: &str,
        sql: &str,
        params: &[&dyn ToSqlValue],
    ) -> Result<ExecuteResult> {
        #[derive(Serialize)]
        struct ExecuteBody {
            sql: String,
            #[serde(skip_serializing_if = "Vec::is_empty")]
            params: Vec<QueryParam>,
        }

        let body = ExecuteBody {
            sql: sql.to_string(),
            params: params.iter().map(|p| p.to_query_param()).collect(),
        };

        self.post(
            &format!("/v1/branches/{}/execute", url_encode_component(branch)),
            &body,
        )
        .await
    }

    /// Execute a DDL/DML statement via `/v1/databases/:name/execute`
    pub async fn execute_database(
        &self,
        database: &str,
        sql: &str,
        params: &[&dyn ToSqlValue],
    ) -> Result<ExecuteResult> {
        #[derive(Serialize)]
        struct ExecuteBody {
            sql: String,
            #[serde(skip_serializing_if = "Vec::is_empty")]
            params: Vec<QueryParam>,
        }

        let body = ExecuteBody {
            sql: sql.to_string(),
            params: params.iter().map(|p| p.to_query_param()).collect(),
        };

        self.post(
            &format!("/v1/databases/{}/execute", url_encode_component(database)),
            &body,
        )
        .await
    }

    /// Execute a statement and return affected rows
    pub async fn exec(&self, sql: &str, params: &[&dyn ToSqlValue]) -> Result<i64> {
        let result = self.execute(sql, params).await?;
        Ok(result.affected_rows)
    }

    /// Start a vector search builder
    pub fn vector_search<'a>(&'a self, store: &'a str, query: &'a str) -> VectorSearchBuilder<'a> {
        VectorSearchBuilder {
            client: self,
            store,
            query: VectorSearchQuery::Text(query.to_string()),
            options: VectorSearchOptions::default(),
        }
    }

    /// Search by vector
    pub fn vector_search_by_vector<'a>(
        &'a self,
        store: &'a str,
        vector: Vec<f32>,
    ) -> VectorSearchBuilder<'a> {
        VectorSearchBuilder {
            client: self,
            store,
            query: VectorSearchQuery::Vector(vector),
            options: VectorSearchOptions::default(),
        }
    }

    /// Store text with automatic embedding (unwraps `ApiResponse`)
    pub async fn store_text(
        &self,
        store: &str,
        text: &str,
        metadata: Option<HashMap<String, serde_json::Value>>,
    ) -> Result<String> {
        #[derive(Serialize)]
        struct StoreBody {
            texts: Vec<String>,
            #[serde(skip_serializing_if = "Option::is_none")]
            metadatas: Option<Vec<HashMap<String, serde_json::Value>>>,
        }

        #[derive(Deserialize)]
        struct StoreResponse {
            ids: Vec<String>,
        }

        let body = StoreBody {
            texts: vec![text.to_string()],
            metadatas: metadata.map(|m| vec![m]),
        };

        let response: StoreResponse = self
            .post_vector(
                &format!("/v1/vectors/stores/{}/texts", url_encode_component(store)),
                &body,
            )
            .await?;

        Ok(response.ids.into_iter().next().unwrap_or_default())
    }

    /// List all vector stores
    pub async fn list_vector_stores(&self) -> Result<Vec<VectorStore>> {
        let val: serde_json::Value = self.get_vector("/v1/vectors/stores").await?;
        if val.is_array() {
            return Ok(serde_json::from_value(val)?);
        }
        #[derive(Deserialize)]
        struct LegacyResponse {
            stores: Vec<VectorStore>,
        }
        let legacy: LegacyResponse = serde_json::from_value(val)?;
        Ok(legacy.stores)
    }

    /// Create a vector store
    pub async fn create_vector_store(
        &self,
        name: &str,
        dimensions: usize,
        metric: &str,
    ) -> Result<VectorStore> {
        #[derive(Serialize)]
        struct CreateBody {
            name: String,
            dimensions: usize,
            metric: String,
        }

        self.post_vector(
            "/v1/vectors/stores",
            &CreateBody {
                name: name.to_string(),
                dimensions,
                metric: metric.to_string(),
            },
        )
        .await
    }

    /// Upsert vectors into a store (`POST /v1/vectors/stores/:name/upsert`)
    pub async fn upsert_vectors(
        &self,
        store: &str,
        vectors: Vec<VectorEntry>,
        namespace: Option<&str>,
    ) -> Result<usize> {
        #[derive(Serialize)]
        struct Body<'a> {
            vectors: Vec<VectorEntry>,
            #[serde(skip_serializing_if = "Option::is_none")]
            namespace: Option<&'a str>,
        }
        #[derive(Deserialize)]
        struct Resp {
            upserted_count: usize,
        }
        let r: Resp = self
            .post_vector(
                &format!("/v1/vectors/stores/{}/upsert", url_encode_component(store)),
                &Body { vectors, namespace },
            )
            .await?;
        Ok(r.upserted_count)
    }

    /// Delete vectors (`POST /v1/vectors/stores/:name/delete`)
    pub async fn delete_vectors(
        &self,
        store: &str,
        ids: Vec<String>,
        namespace: Option<&str>,
    ) -> Result<usize> {
        #[derive(Serialize)]
        struct Body<'a> {
            ids: Vec<String>,
            #[serde(skip_serializing_if = "Option::is_none")]
            namespace: Option<&'a str>,
        }
        #[derive(Deserialize)]
        struct Resp {
            deleted_count: usize,
        }
        let r: Resp = self
            .post_vector(
                &format!("/v1/vectors/stores/{}/delete", url_encode_component(store)),
                &Body { ids, namespace },
            )
            .await?;
        Ok(r.deleted_count)
    }

    /// Delete a vector store
    pub async fn delete_vector_store(&self, name: &str) -> Result<()> {
        self.delete(&format!("/v1/vectors/stores/{}", url_encode_component(name)))
            .await
    }

    /// Hybrid vector + keyword search (`POST /v1/vectors/stores/:name/search/hybrid`)
    pub async fn hybrid_vector_search(
        &self,
        store: &str,
        text: Option<&str>,
        vector: Option<Vec<f32>>,
        top_k: usize,
        alpha: f32,
    ) -> Result<Vec<VectorSearchResult>> {
        #[derive(Serialize)]
        struct Body<'a> {
            #[serde(skip_serializing_if = "Option::is_none")]
            text: Option<&'a str>,
            #[serde(skip_serializing_if = "Option::is_none")]
            vector: Option<Vec<f32>>,
            top_k: usize,
            alpha: f32,
        }
        #[derive(Deserialize)]
        struct Resp {
            results: Vec<VectorSearchResult>,
        }
        let r: Resp = self
            .post_vector(
                &format!(
                    "/v1/vectors/stores/{}/search/hybrid",
                    url_encode_component(store)
                ),
                &Body {
                    text,
                    vector,
                    top_k,
                    alpha,
                },
            )
            .await?;
        Ok(r.results)
    }

    /// List tables in the configured branch (`/v1/:name/tables`)
    pub async fn list_tables(&self) -> Result<Vec<TableInfo>> {
        #[derive(Deserialize)]
        struct Resp {
            tables: Vec<TableInfo>,
        }
        let r: Resp = self
            .get(&format!(
                "/v1/{}/tables",
                url_encode_component(&self.config.branch)
            ))
            .await?;
        Ok(r.tables)
    }

    /// Insert rows into a table via `/v1/:name/tables/:table/data`
    pub async fn insert_table_data(
        &self,
        table: &str,
        rows: Vec<HashMap<String, serde_json::Value>>,
    ) -> Result<u64> {
        #[derive(Serialize)]
        struct Body {
            rows: Vec<HashMap<String, serde_json::Value>>,
        }
        #[derive(Deserialize)]
        struct Resp {
            inserted: u64,
        }
        let r: Resp = self
            .post(
                &format!(
                    "/v1/{}/tables/{}/data",
                    url_encode_component(&self.config.branch),
                    url_encode_component(table)
                ),
                &Body { rows },
            )
            .await?;
        Ok(r.inserted)
    }

    /// List all branches
    pub async fn list_branches(&self) -> Result<Vec<Branch>> {
        #[derive(Deserialize)]
        struct Response {
            branches: Vec<Branch>,
        }

        let response: Response = self.get("/v1/branches").await?;
        Ok(response.branches)
    }

    /// Get a single branch
    pub async fn get_branch(&self, name: &str) -> Result<Branch> {
        self.get(&format!("/v1/branches/{}", url_encode_component(name)))
            .await
    }

    /// Create a new branch (`parent` defaults to `"main"` on Nano)
    pub async fn create_branch(&self, name: &str, parent: &str) -> Result<Branch> {
        #[derive(Serialize)]
        struct CreateBody {
            name: String,
            #[serde(skip_serializing_if = "Option::is_none")]
            parent: Option<String>,
        }

        self.post(
            "/v1/branches",
            &CreateBody {
                name: name.to_string(),
                parent: (!parent.is_empty()).then(|| parent.to_string()),
            },
        )
        .await
    }

    /// Drop a branch
    pub async fn delete_branch(&self, name: &str) -> Result<()> {
        self.delete(&format!("/v1/branches/{}", url_encode_component(name)))
            .await
    }

    /// Merge branches using default `"auto"` strategy
    pub async fn merge_branch(&self, source: &str, target: &str) -> Result<()> {
        let _ = self
            .merge_branch_with_strategy(source, target, "auto")
            .await?;
        Ok(())
    }

    /// Merge branches with strategy (`auto` | `manual` | `theirs` | `ours`)
    pub async fn merge_branch_with_strategy(
        &self,
        source: &str,
        target: &str,
        strategy: &str,
    ) -> Result<MergeBranchResult> {
        #[derive(Serialize)]
        struct MergeBody {
            target: String,
            strategy: String,
        }
        let normalized = match strategy {
            "" | "fast_forward" | "three_way" | "rebase" => "auto",
            other => other,
        };
        self.post(
            &format!("/v1/branches/{}/merge", url_encode_component(source)),
            &MergeBody {
                target: target.to_string(),
                strategy: normalized.to_string(),
            },
        )
        .await
    }

    /// Diff two branches (`GET /v1/branches/:name/diff`)
    pub async fn diff_branch(
        &self,
        source: &str,
        target: &str,
        table: Option<&str>,
    ) -> Result<BranchDiffResponse> {
        let mut path = format!(
            "/v1/branches/{}/diff?target={}",
            url_encode_component(source),
            url_encode_component(if target.is_empty() { "main" } else { target })
        );
        if let Some(tbl) = table {
            path.push_str("&table=");
            path.push_str(&url_encode_component(tbl));
        }
        self.get(&path).await
    }

    /// Get agent memory for a session
    pub fn memory(&self, session_id: &str) -> AgentMemory {
        AgentMemory {
            client: self.clone(),
            session_id: session_id.to_string(),
        }
    }

    /// Query at a specific point in time using SQL `AS OF TIMESTAMP`
    pub async fn query_at(
        &self,
        sql: &str,
        timestamp: &str,
        params: &[&dyn ToSqlValue],
    ) -> Result<QueryResult> {
        let rewritten = inject_as_of_timestamp(sql, timestamp);
        self.query_on_branch(&self.config.branch, &rewritten, params)
            .await
    }

    /// Create a document (`POST /v1/documents`)
    pub async fn create_document(
        &self,
        content: &str,
        collection: Option<&str>,
        metadata: Option<HashMap<String, serde_json::Value>>,
        embed: bool,
    ) -> Result<Document> {
        #[derive(Serialize)]
        struct Body<'a> {
            content: &'a str,
            #[serde(skip_serializing_if = "Option::is_none")]
            collection: Option<&'a str>,
            metadata: HashMap<String, serde_json::Value>,
            embed: bool,
        }
        self.post(
            "/v1/documents",
            &Body {
                content,
                collection,
                metadata: metadata.unwrap_or_default(),
                embed,
            },
        )
        .await
    }

    /// Search documents (`POST /v1/documents/search`)
    pub async fn search_documents(
        &self,
        query: &str,
        search_type: &str,
        limit: usize,
    ) -> Result<Vec<DocumentSearchResult>> {
        #[derive(Serialize)]
        struct Body<'a> {
            query: &'a str,
            search_type: &'a str,
            limit: usize,
        }
        #[derive(Deserialize)]
        struct Resp {
            results: Vec<DocumentSearchResult>,
        }
        let r: Resp = self
            .post(
                "/v1/documents/search",
                &Body {
                    query,
                    search_type: if search_type.is_empty() {
                        "hybrid"
                    } else {
                        search_type
                    },
                    limit: if limit == 0 { 10 } else { limit },
                },
            )
            .await?;
        Ok(r.results)
    }

    /// OpenAI-compatible chat completions (`POST /v1/chat/completions`)
    pub async fn chat_completions(&self, body: &serde_json::Value) -> Result<serde_json::Value> {
        self.post("/v1/chat/completions", body).await
    }

    /// Natural language query backed by `/v1/chat/completions` + `/v1/branches/:name/query`
    pub async fn nl_query(&self, question: &str) -> Result<(QueryResult, String)> {
        let tables = self.list_tables().await.unwrap_or_default();
        let table_names: Vec<String> = tables.into_iter().map(|t| t.name).collect();
        let req_body = serde_json::json!({
            "model": "default",
            "branch": self.config.branch,
            "messages": [
                {
                    "role": "system",
                    "content": "Convert the user question into a single PostgreSQL SELECT statement using only the listed tables. Return raw SQL only."
                },
                {
                    "role": "user",
                    "content": format!("Tables: {}\nQuestion: {}", table_names.join(", "), question)
                }
            ]
        });
        let resp = self.chat_completions(&req_body).await?;
        let raw_sql = resp
            .pointer("/choices/0/message/content")
            .and_then(|v| v.as_str())
            .ok_or_else(|| Error::Query("chat completion returned no SQL".to_string()))?;
        let sql = strip_markdown_fence(raw_sql);
        let result = self.query(&sql, &[]).await?;
        Ok((result, sql))
    }

    /// Infer SQL schema (`POST /v1/schema/infer`)
    pub async fn infer_schema(
        &self,
        table_name: &str,
        samples: &[serde_json::Value],
    ) -> Result<serde_json::Value> {
        self.post(
            "/v1/schema/infer",
            &serde_json::json!({
                "table_name": table_name,
                "samples": samples,
            }),
        )
        .await
    }

    /// Cancel a running query (`POST /v1/queries/:id/cancel`)
    pub async fn cancel_query(&self, query_id: u64, reason: Option<&str>) -> Result<bool> {
        #[derive(Deserialize)]
        struct Resp {
            cancelled: bool,
        }
        let body = serde_json::json!({ "reason": reason });
        let r: Resp = self
            .post(&format!("/v1/queries/{query_id}/cancel"), &body)
            .await?;
        Ok(r.cancelled)
    }

    /// Check server health (`GET /health`)
    pub async fn health(&self) -> Result<Health> {
        self.get("/health").await
    }

    /// Check server readiness (`GET /ready`)
    pub async fn ready(&self) -> Result<serde_json::Value> {
        self.get("/ready").await
    }

    /// Get server version (`GET /version`)
    pub async fn version(&self) -> Result<serde_json::Value> {
        self.get("/version").await
    }

    /// Set default branch
    pub fn set_branch(&mut self, branch: &str) {
        self.config.branch = branch.to_string();
    }

    /// Get current branch
    pub fn branch(&self) -> &str {
        &self.config.branch
    }

    // HTTP helpers

    pub(crate) async fn get<T: DeserializeOwned>(&self, path: &str) -> Result<T> {
        let url = format!("{}{}", self.config.base_url, path);
        let response = self.http.get(&url).headers(self.auth_headers()).send().await?;
        self.handle_response(response).await
    }

    pub(crate) async fn post<B: Serialize, T: DeserializeOwned>(
        &self,
        path: &str,
        body: &B,
    ) -> Result<T> {
        let url = format!("{}{}", self.config.base_url, path);
        let response = self
            .http
            .post(&url)
            .headers(self.auth_headers())
            .json(body)
            .send()
            .await?;
        self.handle_response(response).await
    }

    pub(crate) async fn patch<B: Serialize, T: DeserializeOwned>(
        &self,
        path: &str,
        body: &B,
    ) -> Result<T> {
        let url = format!("{}{}", self.config.base_url, path);
        let response = self
            .http
            .patch(&url)
            .headers(self.auth_headers())
            .json(body)
            .send()
            .await?;
        self.handle_response(response).await
    }

    pub(crate) async fn delete(&self, path: &str) -> Result<()> {
        let url = format!("{}{}", self.config.base_url, path);
        let response = self
            .http
            .delete(&url)
            .headers(self.auth_headers())
            .send()
            .await?;
        if response.status().is_success() {
            Ok(())
        } else {
            let status = response.status().as_u16();
            let text = response.text().await.unwrap_or_default();
            Err(parse_api_error(status, &text))
        }
    }

    async fn get_vector<T: DeserializeOwned>(&self, path: &str) -> Result<T> {
        let raw: serde_json::Value = self.get(path).await?;
        unwrap_vector_value(raw)
    }

    async fn post_vector<B: Serialize, T: DeserializeOwned>(
        &self,
        path: &str,
        body: &B,
    ) -> Result<T> {
        let raw: serde_json::Value = self.post(path, body).await?;
        unwrap_vector_value(raw)
    }

    async fn handle_response<T: DeserializeOwned>(&self, response: reqwest::Response) -> Result<T> {
        let status = response.status();
        let text = response.text().await.unwrap_or_default();

        if status.is_success() {
            if text.trim().is_empty() {
                return Ok(serde_json::from_str("null")?);
            }
            Ok(serde_json::from_str(&text)?)
        } else {
            Err(parse_api_error(status.as_u16(), &text))
        }
    }
}

fn unwrap_vector_value<T: DeserializeOwned>(raw: serde_json::Value) -> Result<T> {
    if raw.get("success").and_then(|v| v.as_bool()).is_some() {
        let env: ApiEnvelope<T> = serde_json::from_value(raw)?;
        if !env.success {
            return Err(Error::Api {
                status: 500,
                code: None,
                message: env.error.unwrap_or_else(|| "vector API error".to_string()),
            });
        }
        return match env.data {
            Some(d) => Ok(d),
            None => Ok(serde_json::from_str("null")?),
        };
    }
    Ok(serde_json::from_value(raw)?)
}

fn strip_markdown_fence(s: &str) -> String {
    let trimmed = s.trim();
    if trimmed.starts_with("```") {
        let lines: Vec<&str> = trimmed.lines().collect();
        if lines.len() >= 3 {
            return lines[1..lines.len() - 1].join("\n").trim().to_string();
        }
    }
    trimmed.to_string()
}

/// Vector search query type
pub enum VectorSearchQuery {
    Text(String),
    Vector(Vec<f32>),
}

/// Vector search builder
pub struct VectorSearchBuilder<'a> {
    client: &'a Client,
    store: &'a str,
    query: VectorSearchQuery,
    options: VectorSearchOptions,
}

impl<'a> VectorSearchBuilder<'a> {
    pub fn top_k(mut self, k: usize) -> Self {
        self.options.top_k = Some(k);
        self
    }

    pub fn min_score(mut self, score: f64) -> Self {
        self.options.min_score = Some(score);
        self
    }

    pub fn filter(mut self, filter: HashMap<String, serde_json::Value>) -> Self {
        self.options.filter = Some(filter);
        self
    }

    pub fn include_vectors(mut self) -> Self {
        self.options.include_vectors = true;
        self
    }

    pub fn namespace(mut self, ns: impl Into<String>) -> Self {
        self.options.namespace = Some(ns.into());
        self
    }

    /// Execute the search (unwrapping `ApiResponse`)
    pub async fn execute(self) -> Result<Vec<VectorSearchResult>> {
        #[derive(Serialize)]
        struct SearchBody {
            #[serde(skip_serializing_if = "Option::is_none")]
            text: Option<String>,
            #[serde(skip_serializing_if = "Option::is_none")]
            vector: Option<Vec<f32>>,
            top_k: usize,
            #[serde(skip_serializing_if = "Option::is_none")]
            min_score: Option<f64>,
            #[serde(skip_serializing_if = "Option::is_none")]
            filter: Option<HashMap<String, serde_json::Value>>,
            include_values: bool,
            include_metadata: bool,
            #[serde(skip_serializing_if = "Option::is_none")]
            namespace: Option<String>,
        }

        #[derive(Deserialize)]
        struct SearchResponse {
            results: Vec<VectorSearchResult>,
        }

        let (text, vector) = match self.query {
            VectorSearchQuery::Text(t) => (Some(t), None),
            VectorSearchQuery::Vector(v) => (None, Some(v)),
        };

        let is_text = text.is_some();
        let endpoint = if is_text {
            format!(
                "/v1/vectors/stores/{}/search/text",
                url_encode_component(self.store)
            )
        } else {
            format!(
                "/v1/vectors/stores/{}/search",
                url_encode_component(self.store)
            )
        };

        let min_score = self.options.min_score;
        let body = SearchBody {
            text,
            vector,
            top_k: self.options.top_k.unwrap_or(10),
            min_score,
            filter: self.options.filter,
            include_values: self.options.include_vectors,
            include_metadata: true,
            namespace: self.options.namespace,
        };

        let mut response: SearchResponse = self.client.post_vector(&endpoint, &body).await?;
        if is_text {
            if let Some(ms) = min_score {
                response.results.retain(|r| r.score >= ms);
            }
        }
        Ok(response.results)
    }
}

/// Agent memory interface
#[derive(Clone)]
pub struct AgentMemory {
    client: Client,
    session_id: String,
}

impl AgentMemory {
    pub async fn add(&self, role: &str, content: &str) -> Result<()> {
        #[derive(Serialize)]
        struct AddBody {
            role: String,
            content: String,
        }

        let _: serde_json::Value = self
            .client
            .post(
                &format!(
                    "/v1/agents/memory/{}/add",
                    url_encode_component(&self.session_id)
                ),
                &AddBody {
                    role: role.to_string(),
                    content: content.to_string(),
                },
            )
            .await?;
        Ok(())
    }

    pub async fn get(&self, limit: usize) -> Result<Vec<Message>> {
        #[derive(Deserialize)]
        struct Response {
            messages: Vec<Message>,
        }

        let response: Response = self
            .client
            .get(&format!(
                "/v1/agents/memory/{}/messages?limit={}",
                url_encode_component(&self.session_id),
                limit
            ))
            .await?;

        Ok(response.messages)
    }

    pub async fn search_hits(
        &self,
        query: &str,
        limit: usize,
        min_score: Option<f64>,
    ) -> Result<Vec<MemorySearchHit>> {
        #[derive(Serialize)]
        struct SearchBody {
            query: String,
            limit: usize,
            #[serde(skip_serializing_if = "Option::is_none")]
            min_score: Option<f64>,
        }

        #[derive(Deserialize)]
        struct Response {
            results: Vec<MemorySearchHit>,
        }

        let response: Response = self
            .client
            .post(
                &format!(
                    "/v1/agents/memory/{}/search",
                    url_encode_component(&self.session_id)
                ),
                &SearchBody {
                    query: query.to_string(),
                    limit,
                    min_score,
                },
            )
            .await?;

        Ok(response.results)
    }

    pub async fn search(&self, query: &str, top_k: usize) -> Result<Vec<VectorSearchResult>> {
        let hits = self.search_hits(query, top_k, None).await?;
        Ok(hits
            .into_iter()
            .map(|h| VectorSearchResult {
                id: h.index.to_string(),
                score: h.score,
                values: None,
                content: Some(h.message.content),
                metadata: h.message.metadata,
            })
            .collect())
    }

    pub async fn clear_messages(&self, keep_system: bool, keep_last: Option<usize>) -> Result<u64> {
        #[derive(Deserialize)]
        struct Resp {
            deleted_count: u64,
        }
        let r: Resp = self
            .client
            .post(
                &format!(
                    "/v1/agents/memory/{}/clear",
                    url_encode_component(&self.session_id)
                ),
                &serde_json::json!({
                    "keep_system": keep_system,
                    "keep_last": keep_last,
                }),
            )
            .await?;
        Ok(r.deleted_count)
    }

    pub async fn context_window(
        &self,
        max_tokens: usize,
        include_system: bool,
        include_summary: bool,
    ) -> Result<Vec<Message>> {
        #[derive(Deserialize)]
        struct Resp {
            messages: Vec<Message>,
        }
        let r: Resp = self
            .client
            .post(
                &format!(
                    "/v1/agents/memory/{}/context",
                    url_encode_component(&self.session_id)
                ),
                &serde_json::json!({
                    "max_tokens": max_tokens,
                    "include_system": include_system,
                    "include_summary": include_summary,
                }),
            )
            .await?;
        Ok(r.messages)
    }

    pub async fn fork(&self, new_session_id: Option<&str>) -> Result<SessionInfo> {
        self.client
            .post(
                &format!(
                    "/v1/agents/memory/{}/fork",
                    url_encode_component(&self.session_id)
                ),
                &serde_json::json!({ "new_session_id": new_session_id }),
            )
            .await
    }

    pub async fn clear(&self) -> Result<()> {
        self.client
            .delete(&format!(
                "/v1/agents/memory/{}",
                url_encode_component(&self.session_id)
            ))
            .await
    }
}
