//! Unified JSON-RPC 2.0 MCP & CodeKB-MCP (`v0.3.0`) client (`POST /mcp`, `GET /info`).

use crate::error::{parse_api_error, Error, Result};
use reqwest::Client as HttpClient;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct McpToolAnnotations {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default, rename = "readOnlyHint")]
    pub read_only_hint: Option<bool>,
    #[serde(default, rename = "destructiveHint")]
    pub destructive_hint: Option<bool>,
    #[serde(default, rename = "idempotentHint")]
    pub idempotent_hint: Option<bool>,
    #[serde(default, rename = "openWorldHint")]
    pub open_world_hint: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct McpTool {
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default, rename = "inputSchema")]
    pub input_schema: serde_json::Value,
    #[serde(default)]
    pub annotations: Option<McpToolAnnotations>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AnswerCardV1 {
    pub kind: String,
    pub summary: String,
    #[serde(default)]
    pub budget_tokens: Option<usize>,
    #[serde(default)]
    pub evidence: Vec<serde_json::Value>,
    #[serde(default)]
    pub omitted: Vec<serde_json::Value>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct CodeKbResponse {
    #[serde(default)]
    pub schema: Option<String>,
    #[serde(default)]
    pub answer_card: Option<AnswerCardV1>,
    #[serde(flatten)]
    pub raw: serde_json::Value,
}

#[derive(Clone)]
pub struct McpClient {
    endpoint_url: String,
    info_url: String,
    bearer_token: Option<String>,
    api_key: Option<String>,
    session_id: Option<String>,
    http: HttpClient,
    next_id: Arc<AtomicU64>,
}

impl McpClient {
    pub fn new(endpoint_url: impl Into<String>) -> Result<Self> {
        let raw = endpoint_url.into();
        let clean = raw.trim_end_matches('/').to_string();
        let _ = url::Url::parse(&clean)?;
        let info_url = if let Some(prefix) = clean.strip_suffix("/mcp") {
            format!("{prefix}/info")
        } else {
            format!("{clean}/info")
        };
        Ok(Self {
            endpoint_url: raw,
            info_url,
            bearer_token: None,
            api_key: None,
            session_id: None,
            http: HttpClient::builder().timeout(Duration::from_secs(60)).build()?,
            next_id: Arc::new(AtomicU64::new(1)),
        })
    }

    pub fn with_bearer_token(mut self, tok: impl Into<String>) -> Self {
        self.bearer_token = Some(tok.into());
        self
    }

    pub fn with_api_key(mut self, key: impl Into<String>) -> Self {
        self.api_key = Some(key.into());
        self
    }

    pub fn with_session_id(mut self, sid: impl Into<String>) -> Self {
        self.session_id = Some(sid.into());
        self
    }

    async fn rpc(&self, method: &str, params: serde_json::Value) -> Result<serde_json::Value> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let body = serde_json::json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        let mut req = self.http.post(&self.endpoint_url).json(&body);
        if let Some(ref tok) = self.bearer_token {
            req = req.header("Authorization", format!("Bearer {tok}"));
        } else if let Some(ref key) = self.api_key {
            req = req.header("X-API-Key", key);
        }
        if let Some(ref sid) = self.session_id {
            req = req.header("Mcp-Session-Id", sid);
        }
        let resp = req.send().await?;
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(parse_api_error(status.as_u16(), &text));
        }
        let parsed: serde_json::Value = serde_json::from_str(&text)?;
        if let Some(err) = parsed.get("error").filter(|v| !v.is_null()) {
            let msg = err
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("MCP RPC error")
                .to_string();
            return Err(Error::Query(msg));
        }
        Ok(parsed
            .get("result")
            .cloned()
            .unwrap_or(serde_json::Value::Null))
    }

    pub async fn info(&self) -> Result<serde_json::Value> {
        let resp = self.http.get(&self.info_url).send().await?;
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(parse_api_error(status.as_u16(), &text));
        }
        Ok(serde_json::from_str(&text)?)
    }

    pub async fn list_tools(&self) -> Result<Vec<McpTool>> {
        let res = self.rpc("tools/list", serde_json::json!({})).await?;
        let tools = res
            .get("tools")
            .cloned()
            .unwrap_or_else(|| serde_json::Value::Array(Vec::new()));
        Ok(serde_json::from_value(tools)?)
    }

    pub async fn call_tool(
        &self,
        name: &str,
        arguments: serde_json::Value,
    ) -> Result<serde_json::Value> {
        let res = self
            .rpc(
                "tools/call",
                serde_json::json!({ "name": name, "arguments": arguments }),
            )
            .await?;
        let is_err = res.get("isError").and_then(|v| v.as_bool()).unwrap_or(false);
        let text = res
            .pointer("/content/0/text")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if is_err {
            return Err(Error::Query(text.to_string()));
        }
        if text.trim().is_empty() {
            return Ok(res);
        }
        Ok(serde_json::from_str(text).unwrap_or_else(|_| serde_json::json!({ "text": text })))
    }
}

/// Typed client for CodeKB-MCP `v0.3.0`'s compact `helios` gateway and Nano/Proxy MCP tools.
#[derive(Clone)]
pub struct CodeKbClient {
    mcp: McpClient,
}

impl CodeKbClient {
    pub fn new(endpoint_url: impl Into<String>) -> Result<Self> {
        Ok(Self {
            mcp: McpClient::new(endpoint_url)?,
        })
    }

    pub fn mcp(&self) -> &McpClient {
        &self.mcp
    }

    pub async fn helios(&self, action: &str, args: serde_json::Value) -> Result<CodeKbResponse> {
        let decoded = self
            .mcp
            .call_tool("helios", serde_json::json!({ "action": action, "args": args }))
            .await?;
        Ok(serde_json::from_value(decoded)?)
    }

    pub async fn ask(&self, question: &str, mode: &str, budget_tokens: usize) -> Result<CodeKbResponse> {
        self.helios(
            "ask",
            serde_json::json!({
                "question": question,
                "mode": if mode.is_empty() { "answer" } else { mode },
                "budget_tokens": if budget_tokens == 0 { 1500 } else { budget_tokens },
            }),
        )
        .await
    }

    pub async fn semantic_filter(&self, query: &str, k: usize) -> Result<CodeKbResponse> {
        self.helios(
            "semantic_filter",
            serde_json::json!({
                "query": query,
                "k": if k == 0 { 5 } else { k },
            }),
        )
        .await
    }

    pub async fn symbol_card(&self, qualified_name: &str) -> Result<CodeKbResponse> {
        self.helios(
            "symbol_card",
            serde_json::json!({ "qualified_name": qualified_name }),
        )
        .await
    }

    pub async fn repo_summary(&self, detail: &str, limit: usize) -> Result<CodeKbResponse> {
        self.helios(
            "repo_summary",
            serde_json::json!({
                "detail": if detail.is_empty() { "file_index" } else { detail },
                "limit": if limit == 0 { 50 } else { limit },
            }),
        )
        .await
    }
}
