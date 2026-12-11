use heliosdb_client::{
    build_proxy_dsn, hdb_slot_v1, parse_shard_error, Client, ClientConfig, CodeKbClient,
    HeliosHintBuilder, ProxyAdminClient, ProxyConfig, ProxySqlClient, ShardKeyDatum,
};
use std::collections::HashMap;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

async fn spawn_mock_http<F, Fut>(handler: F) -> String
where
    F: Fn(String, String, HashMap<String, String>, String) -> Fut + Send + Sync + 'static,
    Fut: std::future::Future<Output = (u16, Vec<(String, String)>, String)> + Send,
{
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handler = std::sync::Arc::new(handler);
    tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let h = handler.clone();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 65536];
                let n = stream.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let raw = String::from_utf8_lossy(&buf[..n]).to_string();
                let (head, body) = raw.split_once("\r\n\r\n").unwrap_or((&raw, ""));
                let mut lines = head.lines();
                let req_line = lines.next().unwrap_or("");
                let mut parts = req_line.split_whitespace();
                let method = parts.next().unwrap_or("").to_string();
                let path = parts.next().unwrap_or("").to_string();
                let mut headers = HashMap::new();
                for line in lines {
                    if let Some((k, v)) = line.split_once(':') {
                        headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
                    }
                }
                let content_len: usize = headers
                    .get("content-length")
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(0);
                let body_str = body.chars().take(content_len).collect::<String>();
                let (status, resp_hdrs, resp_body) = h(method, path, headers, body_str).await;
                let mut out = format!(
                    "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
                    resp_body.len()
                );
                for (k, v) in resp_hdrs {
                    out.push_str(&format!("{k}: {v}\r\n"));
                }
                out.push_str("\r\n");
                out.push_str(&resp_body);
                let _ = stream.write_all(out.as_bytes()).await;
            });
        }
    });
    format!("http://{addr}")
}

#[tokio::test]
async fn test_nano_v5_query_execute_vectors_and_tables() {
    let base = spawn_mock_http(|method, path, headers, body| async move {
        if path == "/v1/branches/main/query" && method == "POST" {
            assert_eq!(headers.get("authorization").unwrap(), "Bearer jwt-tok");
            assert!(headers
                .get("x-heliosdb-authorization")
                .unwrap()
                .starts_with("Basic "));
            let v: serde_json::Value = serde_json::from_str(&body).unwrap();
            assert_eq!(v["params"][0]["type"], "int4");
            assert_eq!(v["params"][0]["value"], 7);
            return (
                200,
                vec![],
                serde_json::json!({
                    "columns": ["id", "name"],
                    "column_types": ["int4", "text"],
                    "rows": [{"id": 7, "name": "ada"}],
                    "row_count": 1,
                    "execution_time_ms": 1
                })
                .to_string(),
            );
        }
        if path == "/v1/branches/main/execute" {
            return (
                200,
                vec![],
                serde_json::json!({
                    "statement_type": "INSERT",
                    "affected_rows": 2,
                    "execution_time_ms": 1
                })
                .to_string(),
            );
        }
        if path == "/v1/main/tables" {
            return (
                200,
                vec![],
                serde_json::json!({
                    "tables": [{"name": "users", "column_count": 2, "row_count": 1}],
                    "total": 1
                })
                .to_string(),
            );
        }
        if path == "/v1/vectors/stores" {
            return (
                200,
                vec![],
                serde_json::json!({
                    "success": true,
                    "data": [{"name": "docs", "dimensions": 384, "metric": "cosine", "vector_count": 9}]
                })
                .to_string(),
            );
        }
        (404, vec![], r#"{"error":"not found"}"#.to_string())
    })
    .await;

    let client = Client::new(ClientConfig {
        base_url: base,
        bearer_token: Some("jwt-tok".into()),
        basic_auth: Some(("postgres".into(), "pw".into())),
        ..Default::default()
    })
    .unwrap();

    let res = client
        .query("SELECT * FROM users WHERE id = $1", &[&7i32])
        .await
        .unwrap();
    assert_eq!(res.rows[0]["name"], "ada");

    let n = client
        .exec("INSERT INTO users VALUES ($1, $2)", &[&8i32, &"grace"])
        .await
        .unwrap();
    assert_eq!(n, 2);

    let tables = client.list_tables().await.unwrap();
    assert_eq!(tables[0].name, "users");

    let stores = client.list_vector_stores().await.unwrap();
    assert_eq!(stores[0].count, 9);
}

#[tokio::test]
async fn test_hrana_pipeline_proxy_and_codekb_mcp() {
    let seen_resume = std::sync::Arc::new(tokio::sync::Mutex::new(Vec::<Option<String>>::new()));
    let seen_clone = seen_resume.clone();
    let base = spawn_mock_http(move |_method, path, headers, body| {
        let seen = seen_clone.clone();
        async move {
            match path.as_str() {
                "/v2/pipeline" => {
                    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
                    let sql = v["requests"][0]["stmt"]["sql"].as_str().unwrap_or("");
                    if sql == "BEGIN" {
                        return (
                            200,
                            vec![],
                            serde_json::json!({
                                "baton": "b1",
                                "results": [{"type": "ok", "response": {"type": "execute", "result": {"cols": [], "rows": [], "affected_row_count": 0}}}]
                            })
                            .to_string(),
                        );
                    }
                    if sql == "COMMIT" {
                        return (
                            200,
                            vec![],
                            serde_json::json!({
                                "baton": null,
                                "results": [
                                    {"type": "ok", "response": {"type": "execute", "result": {"cols": [], "rows": [], "affected_row_count": 0}}},
                                    {"type": "ok", "response": {"type": "close"}}
                                ]
                            })
                            .to_string(),
                        );
                    }
                    (
                        200,
                        vec![],
                        serde_json::json!({
                            "baton": "b2",
                            "results": [{"type": "ok", "response": {"type": "execute", "result": {
                                "cols": [{"name": "v", "decltype": "INT8"}],
                                "rows": [[{"type": "integer", "value": "99"}]],
                                "affected_row_count": 0
                            }}}]
                        })
                        .to_string(),
                    )
                }
                "/sql" => {
                    seen.lock()
                        .await
                        .push(headers.get("x-helios-resume-token").cloned());
                    (
                        200,
                        vec![
                            ("X-Helios-Resume-Token".into(), "ht1.abc.sig".into()),
                            ("X-Helios-Commit-LSN".into(), "0/123".into()),
                            ("X-Helios-Cache".into(), "hit".into()),
                        ],
                        serde_json::json!({
                            "command": "SELECT",
                            "rowCount": 1,
                            "rows": [{"x": 1}],
                            "fields": [{"name": "x", "dataTypeID": 23}]
                        })
                        .to_string(),
                    )
                }
                "/api/stats" => (200, vec![], r#"{"schema_version":1}"#.to_string()),
                "/mcp" => (
                    200,
                    vec![],
                    serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": 1,
                        "result": {
                            "isError": false,
                            "content": [{
                                "type": "text",
                                "text": serde_json::json!({
                                    "schema": "helios.answer_card.v1",
                                    "answer_card": {
                                        "kind": "ask",
                                        "summary": "Cached HNSW lookup",
                                        "evidence": [{"path": "src/lib.rs", "line": 1}]
                                    }
                                }).to_string()
                            }]
                        }
                    })
                    .to_string(),
                ),
                _ => (404, vec![], "{}".to_string()),
            }
        }
    })
    .await;

    let client = Client::new(ClientConfig {
        base_url: base.clone(),
        ..Default::default()
    })
    .unwrap();
    let tx = client.begin_pipeline_tx().await.unwrap();
    let res = tx.query("SELECT 99 AS v", &[]).await.unwrap();
    assert_eq!(res.rows[0]["v"], 99);
    tx.commit().await.unwrap();

    let proxy = ProxySqlClient::new(ProxyConfig {
        base_url: base.clone(),
        tenant_id: Some("acme".into()),
        ..Default::default()
    })
    .unwrap();
    let r1 = proxy.query("INSERT INTO t VALUES ($1)", &[&1i32]).await.unwrap();
    assert_eq!(r1.resume_token.as_deref(), Some("ht1.abc.sig"));
    let _ = proxy.query("SELECT * FROM t", &[]).await.unwrap();
    let tokens = seen_resume.lock().await;
    assert_eq!(tokens[0], None);
    assert_eq!(tokens[1].as_deref(), Some("ht1.abc.sig"));

    let admin = ProxyAdminClient::new(base.clone(), Some("adm".into())).unwrap();
    let stats = admin.stats().await.unwrap();
    assert_eq!(stats["schema_version"], 1);

    let kb = CodeKbClient::new(format!("{base}/mcp")).unwrap();
    let card = kb.ask("How does HNSW work?", "answer", 1500).await.unwrap();
    assert_eq!(
        card.answer_card.unwrap().summary,
        "Cached HNSW lookup"
    );
}

#[test]
fn test_sharding_hdb_slot_v1_vectors_and_dsn_hints() {
    assert_eq!(hdb_slot_v1(&[]).unwrap(), (0xef46db3751d8e999, 10649));
    assert_eq!(
        hdb_slot_v1(&[ShardKeyDatum::Null]).unwrap(),
        (0xe934a84adb052768, 10088)
    );
    assert_eq!(
        hdb_slot_v1(&[ShardKeyDatum::Int4(1)]).unwrap(),
        (0x85189b32d04a4015, 21)
    );
    assert_eq!(
        hdb_slot_v1(&[ShardKeyDatum::Int4(-1)]).unwrap(),
        (0x0c72a2d6abb7c8ff, 2303)
    );
    assert_eq!(
        hdb_slot_v1(&[ShardKeyDatum::Float8(-0.0)]).unwrap(),
        (0x72707b1835bd39c5, 14789)
    );
    assert_eq!(
        hdb_slot_v1(&[ShardKeyDatum::Float8(f64::NAN)]).unwrap(),
        (0xacf3f03ca89d1b8a, 7050)
    );
    assert_eq!(
        hdb_slot_v1(&[ShardKeyDatum::Numeric("1.50".into())]).unwrap(),
        (0x1f87693640d99a81, 6785)
    );
    assert_eq!(
        hdb_slot_v1(&[
            ShardKeyDatum::Text {
                value: "tenant-42".into(),
                char_trimmed: false
            },
            ShardKeyDatum::Int8(1001)
        ])
        .unwrap(),
        (0xfa9ad933da4eedcb, 11723)
    );

    let err = parse_shard_error(
        "HDB01",
        r#"{"owner_shard_id":"shard-2","slot":42,"shard_map_version":5}"#,
    )
    .unwrap();
    assert!(err.retryable);
    assert_eq!(err.owner_shard_id.as_deref(), Some("shard-2"));

    let hinted = HeliosHintBuilder::new()
        .route("standby")
        .cache("semantic")
        .apply("SELECT 1");
    assert_eq!(hinted, "/*helios:cache=semantic,route=standby*/ SELECT 1");

    let mut opts = HashMap::new();
    opts.insert("helios.tenant", "acme");
    let dsn = build_proxy_dsn(
        "127.0.0.1",
        6432,
        Some("alice"),
        None,
        "app",
        Some("dev"),
        &opts,
    );
    assert!(dsn.starts_with("postgres://alice@127.0.0.1:6432/app@dev?options="));
}
