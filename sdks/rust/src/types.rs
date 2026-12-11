//! Type definitions for HeliosDB client

use serde::{Deserialize, Deserializer, Serialize};
use std::collections::HashMap;

/// Adjacently tagged SQL parameter for Nano v5 `/v1/{branches,databases}/:name/{query,execute}`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", content = "value", rename_all = "lowercase")]
pub enum QueryParam {
    Null,
    Int4(i32),
    Int8(i64),
    Float4(f32),
    Float8(f64),
    String(String),
    Boolean(bool),
    Json(serde_json::Value),
}

/// Query result from SQL execution (`POST /v1/{branches,databases}/:name/query`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QueryResult {
    pub rows: Vec<HashMap<String, serde_json::Value>>,
    pub columns: Vec<String>,
    #[serde(default)]
    pub column_types: Vec<String>,
    #[serde(default)]
    pub row_count: usize,
    #[serde(default)]
    pub execution_time_ms: u64,
    #[serde(default)]
    pub rows_affected: i64,
}

/// Statement execution result (`POST /v1/{branches,databases}/:name/execute`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecuteResult {
    pub statement_type: String,
    pub affected_rows: i64,
    #[serde(default)]
    pub execution_time_ms: u64,
    #[serde(default)]
    pub message: Option<String>,
}

/// Vector store information (supports both `vector_count` and legacy `count`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VectorStore {
    pub name: String,
    pub dimensions: usize,
    pub metric: String,
    #[serde(default)]
    pub index_type: Option<String>,
    #[serde(default, alias = "vector_count")]
    pub count: i64,
    #[serde(default)]
    pub created_at: Option<String>,
}

/// Vector entry for upsert / fetch (`/v1/vectors/stores/:name/upsert`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VectorEntry {
    pub id: String,
    pub values: Vec<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<HashMap<String, serde_json::Value>>,
}

/// Vector search result (`values` + legacy `content` alias).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VectorSearchResult {
    pub id: String,
    pub score: f64,
    #[serde(default)]
    pub values: Option<Vec<f32>>,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub metadata: Option<HashMap<String, serde_json::Value>>,
}

fn deserialize_flex_timestamp<'de, D>(deserializer: D) -> std::result::Result<String, D::Error>
where
    D: Deserializer<'de>,
{
    let val = serde_json::Value::deserialize(deserializer)?;
    match val {
        serde_json::Value::String(s) => Ok(s),
        serde_json::Value::Number(n) => Ok(n.to_string()),
        _ => Ok(String::new()),
    }
}

/// Database branch stats.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BranchStats {
    #[serde(default)]
    pub modified_keys: u64,
    #[serde(default)]
    pub storage_bytes: u64,
    #[serde(default)]
    pub commit_count: u64,
    #[serde(default)]
    pub last_modified: u64,
}

/// Database branch.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Branch {
    pub name: String,
    #[serde(default)]
    pub branch_id: Option<u64>,
    #[serde(default)]
    pub parent_id: Option<u64>,
    #[serde(default)]
    pub parent: Option<String>,
    #[serde(default, deserialize_with = "deserialize_flex_timestamp")]
    pub created_at: String,
    #[serde(default)]
    pub stats: Option<BranchStats>,
}

/// Branch merge conflict.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MergeConflict {
    pub key: String,
    #[serde(default)]
    pub base_value: Option<String>,
    #[serde(default)]
    pub source_value: Option<String>,
    #[serde(default)]
    pub target_value: Option<String>,
    #[serde(default)]
    pub source_timestamp: u64,
    #[serde(default)]
    pub target_timestamp: u64,
}

/// Branch merge response.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MergeBranchResult {
    pub merge_timestamp: u64,
    pub merged_keys: usize,
    #[serde(default)]
    pub conflicts: Vec<MergeConflict>,
    pub completed: bool,
    pub message: String,
}

/// Branch diff response (`GET /v1/branches/:name/diff`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BranchDiffResponse {
    pub source: String,
    pub target: String,
    #[serde(default)]
    pub conflicts_known: bool,
    #[serde(default)]
    pub conflicts: usize,
    #[serde(default)]
    pub summary: Vec<serde_json::Value>,
    #[serde(default)]
    pub rows: Vec<HashMap<String, serde_json::Value>>,
}

/// Chat / agent memory message.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Message {
    pub role: String,
    pub content: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub metadata: Option<HashMap<String, serde_json::Value>>,
    #[serde(default)]
    pub timestamp: Option<String>,
}

/// Agent memory session info.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionInfo {
    pub session_id: String,
    pub message_count: usize,
    #[serde(default)]
    pub token_count: usize,
    #[serde(default)]
    pub metadata: HashMap<String, serde_json::Value>,
    pub created_at: String,
    pub updated_at: String,
}

/// Agent memory search hit (`POST /v1/agents/memory/:id/search`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemorySearchHit {
    pub message: Message,
    pub score: f64,
    pub index: usize,
}

/// Table metadata (`GET /v1/:name/tables`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableInfo {
    pub name: String,
    #[serde(default)]
    pub column_count: usize,
    #[serde(default)]
    pub row_count: Option<u64>,
}

/// Column information.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Column {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    #[serde(default)]
    pub primary_key: bool,
}

/// Paginated table data response.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableDataResponse {
    pub columns: Vec<Column>,
    pub rows: Vec<HashMap<String, serde_json::Value>>,
    pub pagination: serde_json::Value,
    #[serde(default)]
    pub metadata: Option<serde_json::Value>,
}

/// Cluster / shard identity reported by Nano v5 `/health` and `/ready`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NodeIdentity {
    pub cluster_id: String,
    pub shard_id: String,
    pub node_id: String,
    pub role: String,
    pub authority_epoch: u64,
    pub writable: bool,
    pub commit_position: u64,
    pub shard_map_version: u64,
    #[serde(default)]
    pub capabilities: Vec<String>,
}

/// Health check response (`GET /health`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Health {
    pub status: String,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub identity: Option<NodeIdentity>,
}

/// Document chunk.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocumentChunk {
    pub id: String,
    pub content: String,
    pub index: usize,
    pub start_offset: usize,
    pub end_offset: usize,
}

/// Document representation (`/v1/documents`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Document {
    pub id: String,
    pub content: String,
    #[serde(default)]
    pub metadata: HashMap<String, serde_json::Value>,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub chunks: Option<Vec<DocumentChunk>>,
}

/// Document search result.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocumentSearchResult {
    pub id: String,
    pub score: f64,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub highlights: Option<Vec<String>>,
    #[serde(default)]
    pub metadata: HashMap<String, serde_json::Value>,
}

/// Vector search options builder.
#[derive(Debug, Clone, Default)]
pub struct VectorSearchOptions {
    pub(crate) top_k: Option<usize>,
    pub(crate) min_score: Option<f64>,
    pub(crate) filter: Option<HashMap<String, serde_json::Value>>,
    pub(crate) include_vectors: bool,
    pub(crate) include_metadata: bool,
    pub(crate) namespace: Option<String>,
}

impl VectorSearchOptions {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn top_k(mut self, k: usize) -> Self {
        self.top_k = Some(k);
        self
    }

    pub fn min_score(mut self, score: f64) -> Self {
        self.min_score = Some(score);
        self
    }

    pub fn filter(mut self, filter: HashMap<String, serde_json::Value>) -> Self {
        self.filter = Some(filter);
        self
    }

    pub fn include_vectors(mut self) -> Self {
        self.include_vectors = true;
        self
    }

    pub fn include_metadata(mut self) -> Self {
        self.include_metadata = true;
        self
    }

    pub fn namespace(mut self, ns: impl Into<String>) -> Self {
        self.namespace = Some(ns.into());
        self
    }
}

/// Trait for converting Rust values into Nano's tagged `QueryParam` (or raw JSON for Proxy).
pub trait ToSqlValue {
    fn to_query_param(&self) -> QueryParam;

    fn to_sql_value(&self) -> serde_json::Value {
        serde_json::to_value(self.to_query_param()).unwrap_or(serde_json::Value::Null)
    }

    fn to_raw_json(&self) -> serde_json::Value;
}

impl ToSqlValue for i32 {
    fn to_query_param(&self) -> QueryParam {
        QueryParam::Int4(*self)
    }
    fn to_raw_json(&self) -> serde_json::Value {
        serde_json::Value::Number((*self).into())
    }
}

impl ToSqlValue for i64 {
    fn to_query_param(&self) -> QueryParam {
        QueryParam::Int8(*self)
    }
    fn to_raw_json(&self) -> serde_json::Value {
        serde_json::Value::Number((*self).into())
    }
}

impl ToSqlValue for f32 {
    fn to_query_param(&self) -> QueryParam {
        QueryParam::Float4(*self)
    }
    fn to_raw_json(&self) -> serde_json::Value {
        serde_json::Number::from_f64(*self as f64)
            .map(serde_json::Value::Number)
            .unwrap_or(serde_json::Value::Null)
    }
}

impl ToSqlValue for f64 {
    fn to_query_param(&self) -> QueryParam {
        QueryParam::Float8(*self)
    }
    fn to_raw_json(&self) -> serde_json::Value {
        serde_json::Number::from_f64(*self)
            .map(serde_json::Value::Number)
            .unwrap_or(serde_json::Value::Null)
    }
}

impl ToSqlValue for &str {
    fn to_query_param(&self) -> QueryParam {
        QueryParam::String((*self).to_string())
    }
    fn to_raw_json(&self) -> serde_json::Value {
        serde_json::Value::String((*self).to_string())
    }
}

impl ToSqlValue for String {
    fn to_query_param(&self) -> QueryParam {
        QueryParam::String(self.clone())
    }
    fn to_raw_json(&self) -> serde_json::Value {
        serde_json::Value::String(self.clone())
    }
}

impl ToSqlValue for bool {
    fn to_query_param(&self) -> QueryParam {
        QueryParam::Boolean(*self)
    }
    fn to_raw_json(&self) -> serde_json::Value {
        serde_json::Value::Bool(*self)
    }
}

impl ToSqlValue for serde_json::Value {
    fn to_query_param(&self) -> QueryParam {
        match self {
            serde_json::Value::Null => QueryParam::Null,
            serde_json::Value::Bool(b) => QueryParam::Boolean(*b),
            serde_json::Value::Number(n) => {
                if let Some(i) = n.as_i64() {
                    QueryParam::Int8(i)
                } else if let Some(f) = n.as_f64() {
                    QueryParam::Float8(f)
                } else {
                    QueryParam::Json(self.clone())
                }
            }
            serde_json::Value::String(s) => QueryParam::String(s.clone()),
            other => QueryParam::Json(other.clone()),
        }
    }
    fn to_raw_json(&self) -> serde_json::Value {
        self.clone()
    }
}

impl<T: ToSqlValue> ToSqlValue for Option<T> {
    fn to_query_param(&self) -> QueryParam {
        match self {
            Some(v) => v.to_query_param(),
            None => QueryParam::Null,
        }
    }
    fn to_raw_json(&self) -> serde_json::Value {
        match self {
            Some(v) => v.to_raw_json(),
            None => serde_json::Value::Null,
        }
    }
}
