//! Hrana v2/v3 HTTP pipeline client (`GET /v2`, `POST /v2/pipeline`)

use crate::client::Client;
use crate::error::{parse_api_error, Error, Result};
use crate::types::{QueryResult, ToSqlValue};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tokio::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum HranaValue {
    Null,
    Integer { value: String },
    Float { value: f64 },
    Text { value: String },
    Blob { base64: String },
}

impl HranaValue {
    pub fn from_raw_json(v: serde_json::Value) -> Self {
        match v {
            serde_json::Value::Null => HranaValue::Null,
            serde_json::Value::Bool(b) => HranaValue::Integer {
                value: if b { "1" } else { "0" }.to_string(),
            },
            serde_json::Value::Number(n) => {
                if let Some(i) = n.as_i64() {
                    HranaValue::Integer {
                        value: i.to_string(),
                    }
                } else {
                    HranaValue::Float {
                        value: n.as_f64().unwrap_or(0.0),
                    }
                }
            }
            serde_json::Value::String(s) => HranaValue::Text { value: s },
            other => HranaValue::Text {
                value: other.to_string(),
            },
        }
    }

    pub fn into_json(self) -> serde_json::Value {
        match self {
            HranaValue::Null => serde_json::Value::Null,
            HranaValue::Integer { value } => value
                .parse::<i64>()
                .map(|i| serde_json::Value::Number(i.into()))
                .unwrap_or(serde_json::Value::String(value)),
            HranaValue::Float { value } => serde_json::Number::from_f64(value)
                .map(serde_json::Value::Number)
                .unwrap_or(serde_json::Value::Null),
            HranaValue::Text { value } => serde_json::Value::String(value),
            HranaValue::Blob { base64 } => serde_json::Value::String(base64),
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct HranaServerInfo {
    pub version: String,
    pub protocols: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct HranaCol {
    pub name: Option<String>,
    pub decltype: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct HranaStmtResult {
    pub cols: Vec<HranaCol>,
    pub rows: Vec<Vec<HranaValue>>,
    pub affected_row_count: u64,
    pub last_insert_rowid: Option<String>,
    pub replication_index: Option<String>,
}

#[derive(Debug, Deserialize)]
struct PipelineWireResponse {
    baton: Option<String>,
    results: Vec<StreamResultWire>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum StreamResultWire {
    Ok { response: StreamResponseWire },
    Error { error: HranaErrorWire },
}

#[derive(Debug, Deserialize)]
struct HranaErrorWire {
    message: String,
    code: String,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
#[allow(dead_code)]
enum StreamResponseWire {
    Close,
    Execute { result: HranaStmtResult },
    Batch { result: serde_json::Value },
    Sequence,
    Describe { result: serde_json::Value },
    StoreSql,
    CloseSql,
    GetAutocommit { is_autocommit: bool },
}

/// Interactive stateful HTTP transaction over `/v2/pipeline`.
pub struct PipelineTx {
    client: Client,
    branch: String,
    state: Mutex<PipelineState>,
}

struct PipelineState {
    baton: Option<String>,
    closed: bool,
}

impl Client {
    /// Fetch `/v2` Hrana server capability metadata.
    pub async fn hrana_info(&self) -> Result<HranaServerInfo> {
        self.get("/v2").await
    }

    /// Start an interactive HTTP transaction over `/v2/pipeline` (`BEGIN`).
    pub async fn begin_pipeline_tx(&self) -> Result<PipelineTx> {
        let tx = PipelineTx {
            client: self.clone(),
            branch: self.config.branch.clone(),
            state: Mutex::new(PipelineState {
                baton: None,
                closed: false,
            }),
        };
        tx.execute("BEGIN", &[]).await?;
        Ok(tx)
    }
}

impl PipelineTx {
    async fn step(&self, requests: Vec<serde_json::Value>) -> Result<Vec<StreamResponseWire>> {
        let mut guard = self.state.lock().await;
        if guard.closed {
            return Err(Error::Connection("pipeline transaction already closed".into()));
        }
        let body = serde_json::json!({
            "baton": guard.baton,
            "requests": requests,
        });
        let mut req = self
            .client
            .http
            .post(format!("{}/v2/pipeline", self.client.config.base_url))
            .headers(self.client.auth_headers())
            .json(&body);
        if guard.baton.is_none() && !self.branch.is_empty() {
            req = req.header("X-HeliosDB-Branch", &self.branch);
        }
        let resp = req.send().await?;
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(parse_api_error(status.as_u16(), &text));
        }
        let wire: PipelineWireResponse = serde_json::from_str(&text)?;
        guard.baton = wire.baton;
        let mut out = Vec::with_capacity(wire.results.len());
        for r in wire.results {
            match r {
                StreamResultWire::Ok { response } => out.push(response),
                StreamResultWire::Error { error } => {
                    return Err(Error::Api {
                        status: 400,
                        code: Some(error.code),
                        message: error.message,
                    })
                }
            }
        }
        Ok(out)
    }

    pub async fn execute(&self, sql: &str, params: &[&dyn ToSqlValue]) -> Result<HranaStmtResult> {
        let args: Vec<HranaValue> = params
            .iter()
            .map(|p| HranaValue::from_raw_json(p.to_raw_json()))
            .collect();
        let mut res = self
            .step(vec![serde_json::json!({
                "type": "execute",
                "stmt": { "sql": sql, "args": args, "want_rows": false }
            })])
            .await?;
        match res.pop() {
            Some(StreamResponseWire::Execute { result }) => Ok(result),
            _ => Err(Error::Query("unexpected pipeline response".into())),
        }
    }

    pub async fn query(&self, sql: &str, params: &[&dyn ToSqlValue]) -> Result<QueryResult> {
        let args: Vec<HranaValue> = params
            .iter()
            .map(|p| HranaValue::from_raw_json(p.to_raw_json()))
            .collect();
        let mut res = self
            .step(vec![serde_json::json!({
                "type": "execute",
                "stmt": { "sql": sql, "args": args, "want_rows": true }
            })])
            .await?;
        let stmt_res = match res.pop() {
            Some(StreamResponseWire::Execute { result }) => result,
            _ => return Err(Error::Query("unexpected pipeline response".into())),
        };
        let columns: Vec<String> = stmt_res
            .cols
            .iter()
            .enumerate()
            .map(|(i, c)| c.name.clone().unwrap_or_else(|| format!("col_{i}")))
            .collect();
        let column_types: Vec<String> = stmt_res
            .cols
            .iter()
            .map(|c| c.decltype.clone().unwrap_or_default())
            .collect();
        let mut rows = Vec::with_capacity(stmt_res.rows.len());
        for raw_row in stmt_res.rows {
            let mut map = HashMap::with_capacity(columns.len());
            for (idx, val) in raw_row.into_iter().enumerate() {
                if let Some(col) = columns.get(idx) {
                    map.insert(col.clone(), val.into_json());
                }
            }
            rows.push(map);
        }
        Ok(QueryResult {
            row_count: rows.len(),
            rows,
            columns,
            column_types,
            execution_time_ms: 0,
            rows_affected: stmt_res.affected_row_count as i64,
        })
    }

    pub async fn commit(&self) -> Result<()> {
        let _ = self
            .step(vec![
                serde_json::json!({ "type": "execute", "stmt": { "sql": "COMMIT", "want_rows": false } }),
                serde_json::json!({ "type": "close" }),
            ])
            .await?;
        let mut guard = self.state.lock().await;
        guard.closed = true;
        guard.baton = None;
        Ok(())
    }

    pub async fn rollback(&self) -> Result<()> {
        let _ = self
            .step(vec![
                serde_json::json!({ "type": "execute", "stmt": { "sql": "ROLLBACK", "want_rows": false } }),
                serde_json::json!({ "type": "close" }),
            ])
            .await?;
        let mut guard = self.state.lock().await;
        guard.closed = true;
        guard.baton = None;
        Ok(())
    }
}
