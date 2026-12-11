//! PostgREST (`/rest/v1/*`) and Auth (`/auth/v1/*`) helpers for HeliosDB-Nano v5.

use crate::client::{url_encode_component, Client};
use crate::error::{parse_api_error, Error, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

fn validate_rest_ident(ident: &str) -> Result<()> {
    let valid = !ident.is_empty()
        && ident.len() <= 128
        && ident
            .as_bytes()
            .first()
            .is_some_and(|b| b.is_ascii_alphabetic() || *b == b'_')
        && ident
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_');
    if !valid {
        return Err(Error::InvalidInput(format!(
            "invalid REST identifier {ident:?}"
        )));
    }
    Ok(())
}

#[derive(Debug, Clone, Deserialize)]
pub struct RestMutationResult {
    pub message: String,
    pub count: usize,
}

pub struct RestQueryBuilder {
    client: Client,
    table: String,
    select: String,
    filters: Vec<(String, String)>,
    order: Option<String>,
    limit: Option<usize>,
    offset: Option<usize>,
}

impl Client {
    /// Start a PostgREST query builder targeting `/rest/v1/:table`.
    pub fn from_table(&self, table: &str) -> RestQueryBuilder {
        RestQueryBuilder {
            client: self.clone(),
            table: table.to_string(),
            select: "*".to_string(),
            filters: Vec::new(),
            order: None,
            limit: None,
            offset: None,
        }
    }

    /// Invoke `/rest/v1/rpc/:function` (GET if `read_only`, else POST).
    pub async fn rpc(
        &self,
        function: &str,
        args: &HashMap<String, serde_json::Value>,
        read_only: bool,
    ) -> Result<serde_json::Value> {
        validate_rest_ident(function)?;
        let base = format!("/rest/v1/rpc/{}", url_encode_component(function));
        if read_only {
            let mut pairs = Vec::with_capacity(args.len());
            for (k, v) in args {
                let s = match v {
                    serde_json::Value::String(s) => s.clone(),
                    other => other.to_string(),
                };
                pairs.push(format!(
                    "{}={}",
                    url_encode_component(k),
                    url_encode_component(&s)
                ));
            }
            let path = if pairs.is_empty() {
                base
            } else {
                format!("{base}?{}", pairs.join("&"))
            };
            self.get(&path).await
        } else {
            self.post(&base, args).await
        }
    }

    pub fn auth(&self) -> AuthClient {
        AuthClient {
            client: self.clone(),
        }
    }
}

impl RestQueryBuilder {
    pub fn select(mut self, cols: &str) -> Self {
        if !cols.is_empty() {
            self.select = cols.to_string();
        }
        self
    }

    pub fn eq(mut self, col: &str, val: impl std::fmt::Display) -> Self {
        self.filters.push((col.to_string(), format!("eq.{val}")));
        self
    }

    pub fn neq(mut self, col: &str, val: impl std::fmt::Display) -> Self {
        self.filters.push((col.to_string(), format!("neq.{val}")));
        self
    }

    pub fn gt(mut self, col: &str, val: impl std::fmt::Display) -> Self {
        self.filters.push((col.to_string(), format!("gt.{val}")));
        self
    }

    pub fn gte(mut self, col: &str, val: impl std::fmt::Display) -> Self {
        self.filters.push((col.to_string(), format!("gte.{val}")));
        self
    }

    pub fn lt(mut self, col: &str, val: impl std::fmt::Display) -> Self {
        self.filters.push((col.to_string(), format!("lt.{val}")));
        self
    }

    pub fn lte(mut self, col: &str, val: impl std::fmt::Display) -> Self {
        self.filters.push((col.to_string(), format!("lte.{val}")));
        self
    }

    pub fn order(mut self, col: &str, ascending: bool) -> Self {
        self.order = Some(format!("{col}.{}", if ascending { "asc" } else { "desc" }));
        self
    }

    pub fn limit(mut self, n: usize) -> Self {
        self.limit = Some(n);
        self
    }

    pub fn offset(mut self, n: usize) -> Self {
        self.offset = Some(n);
        self
    }

    fn build_path(&self, include_select: bool) -> Result<String> {
        validate_rest_ident(&self.table)?;
        let mut qs = Vec::new();
        if include_select {
            qs.push(format!("select={}", url_encode_component(&self.select)));
        }
        for (k, v) in &self.filters {
            qs.push(format!("{}={}", url_encode_component(k), url_encode_component(v)));
        }
        if let Some(ref ord) = self.order {
            qs.push(format!("order={}", url_encode_component(ord)));
        }
        if let Some(lim) = self.limit {
            qs.push(format!("limit={lim}"));
        }
        if let Some(off) = self.offset {
            qs.push(format!("offset={off}"));
        }
        let base = format!("/rest/v1/{}", url_encode_component(&self.table));
        if qs.is_empty() {
            Ok(base)
        } else {
            Ok(format!("{base}?{}", qs.join("&")))
        }
    }

    pub async fn get(&self) -> Result<Vec<HashMap<String, serde_json::Value>>> {
        let path = self.build_path(true)?;
        self.client.get(&path).await
    }

    pub async fn insert(&self, rows: &serde_json::Value) -> Result<RestMutationResult> {
        validate_rest_ident(&self.table)?;
        self.client
            .post(&format!("/rest/v1/{}", url_encode_component(&self.table)), rows)
            .await
    }

    pub async fn update(&self, values: &serde_json::Value) -> Result<RestMutationResult> {
        let path = self.build_path(false)?;
        self.client.patch(&path, values).await
    }

    pub async fn delete(&self) -> Result<RestMutationResult> {
        let path = self.build_path(false)?;
        let url = format!("{}{}", self.client.config.base_url, path);
        let resp = self
            .client
            .http
            .delete(&url)
            .headers(self.client.auth_headers())
            .send()
            .await?;
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if status.is_success() {
            Ok(serde_json::from_str(&text)?)
        } else {
            Err(parse_api_error(status.as_u16(), &text))
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AuthUser {
    pub id: String,
    pub email: String,
    pub role: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AuthSession {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_in: i64,
    pub user: AuthUser,
}

#[derive(Clone)]
pub struct AuthClient {
    client: Client,
}

impl AuthClient {
    pub async fn sign_up(&self, email: &str, password: &str) -> Result<AuthSession> {
        self.client
            .post(
                "/auth/v1/signup",
                &serde_json::json!({ "email": email, "password": password }),
            )
            .await
    }

    pub async fn sign_in(&self, email: &str, password: &str) -> Result<AuthSession> {
        self.client
            .post(
                "/auth/v1/token",
                &serde_json::json!({ "email": email, "password": password }),
            )
            .await
    }

    pub async fn refresh_session(&self, refresh_token: &str) -> Result<AuthSession> {
        self.client
            .post(
                "/auth/v1/refresh",
                &serde_json::json!({ "refresh_token": refresh_token }),
            )
            .await
    }

    pub async fn sign_out(&self, refresh_token: &str) -> Result<()> {
        let _: serde_json::Value = self
            .client
            .post(
                "/auth/v1/logout",
                &serde_json::json!({ "refresh_token": refresh_token }),
            )
            .await?;
        Ok(())
    }

    pub async fn get_user(&self, access_token: &str) -> Result<AuthUser> {
        let mut headers = self.client.auth_headers();
        if let Ok(v) = reqwest::header::HeaderValue::from_str(&format!("Bearer {access_token}")) {
            headers.insert("Authorization", v);
        }
        let resp = self
            .client
            .http
            .get(format!("{}/auth/v1/user", self.client.config.base_url))
            .headers(headers)
            .send()
            .await?;
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if status.is_success() {
            Ok(serde_json::from_str(&text)?)
        } else {
            Err(parse_api_error(status.as_u16(), &text))
        }
    }
}
