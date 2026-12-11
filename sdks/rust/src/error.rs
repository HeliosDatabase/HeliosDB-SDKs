//! Error types for HeliosDB client

use thiserror::Error;

/// HeliosDB client error
#[derive(Error, Debug)]
pub enum Error {
    /// HTTP request error
    #[error("HTTP error: {0}")]
    Http(#[from] reqwest::Error),

    /// URL parsing error
    #[error("Invalid URL: {0}")]
    Url(#[from] url::ParseError),

    /// JSON serialization error
    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),

    /// API error response
    #[error("API error {status}: {message}")]
    Api {
        status: u16,
        code: Option<String>,
        message: String,
    },

    /// Query error
    #[error("Query error: {0}")]
    Query(String),

    /// Authentication error
    #[error("Authentication failed")]
    Authentication,

    /// Forbidden / permission error
    #[error("Forbidden: {0}")]
    Forbidden(String),

    /// Not found error
    #[error("Not found: {0}")]
    NotFound(String),

    /// Rate limit exceeded
    #[error("Rate limit exceeded")]
    RateLimit,

    /// Timeout error
    #[error("Request timeout")]
    Timeout,

    /// Connection error
    #[error("Connection error: {0}")]
    Connection(String),

    /// Validation / sharding error
    #[error("Invalid input: {0}")]
    InvalidInput(String),
}

/// Result type alias
pub type Result<T> = std::result::Result<T, Error>;

pub(crate) fn parse_api_error(status: u16, body: &str) -> Error {
    let mut code = None;
    let mut message = body.trim().to_string();
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(body) {
        if let Some(err_val) = val.get("error") {
            if let Some(s) = err_val.as_str() {
                message = s.to_string();
            } else if let Some(obj) = err_val.as_object() {
                if let Some(c) = obj.get("code").and_then(|v| v.as_str()) {
                    code = Some(c.to_string());
                }
                if let Some(m) = obj.get("message").and_then(|v| v.as_str()) {
                    message = m.to_string();
                }
            }
        }
    }
    match status {
        401 => Error::Authentication,
        403 => Error::Forbidden(message),
        404 => Error::NotFound(message),
        429 => Error::RateLimit,
        _ => Error::Api {
            status,
            code,
            message,
        },
    }
}
