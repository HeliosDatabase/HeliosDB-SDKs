package heliosdb_test

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	heliosdb "github.com/HeliosDatabase/HeliosDB-SDKs/sdks/go"
)

func newServer(t *testing.T, wantMethod, wantPath string, reply interface{}, gotBody *map[string]interface{}, gotHeaders *http.Header) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != wantMethod || r.URL.Path != wantPath {
			t.Errorf("request = %s %s, want %s %s", r.Method, r.URL.Path, wantMethod, wantPath)
		}
		if gotHeaders != nil {
			*gotHeaders = r.Header.Clone()
		}
		if gotBody != nil && r.Body != nil {
			_ = json.NewDecoder(r.Body).Decode(gotBody)
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(reply)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestQuerySendsTaggedParamsAndDualAuthHeaders(t *testing.T) {
	var body map[string]interface{}
	var hdrs http.Header
	srv := newServer(t, http.MethodPost, "/v1/branches/main/query",
		map[string]interface{}{
			"columns":           []string{"id", "name"},
			"column_types":      []string{"int4", "text"},
			"rows":              []map[string]interface{}{{"id": 1, "name": "alice"}},
			"row_count":         1,
			"execution_time_ms": 2,
		}, &body, &hdrs)

	c, err := heliosdb.NewClient(srv.URL,
		heliosdb.WithAPIKey("k1"),
		heliosdb.WithBasicAuth("postgres", "secret"),
		heliosdb.WithBearerToken("jwt-abc"),
	)
	if err != nil {
		t.Fatal(err)
	}
	res, err := c.Query(context.Background(), "SELECT * FROM users WHERE id = $1 AND active = $2", 1, true)
	if err != nil {
		t.Fatal(err)
	}
	if hdrs.Get("X-API-Key") != "k1" {
		t.Errorf("X-API-Key = %q, want k1", hdrs.Get("X-API-Key"))
	}
	if !strings.HasPrefix(hdrs.Get("X-HeliosDB-Authorization"), "Basic ") {
		t.Errorf("X-HeliosDB-Authorization = %q, want Basic ...", hdrs.Get("X-HeliosDB-Authorization"))
	}
	if hdrs.Get("Authorization") != "Bearer jwt-abc" {
		t.Errorf("Authorization = %q, want Bearer jwt-abc", hdrs.Get("Authorization"))
	}
	params, ok := body["params"].([]interface{})
	if !ok || len(params) != 2 {
		t.Fatalf("params = %#v", body["params"])
	}
	p0 := params[0].(map[string]interface{})
	p1 := params[1].(map[string]interface{})
	if p0["type"] != "int4" || p0["value"] != float64(1) {
		t.Errorf("param 0 = %#v", p0)
	}
	if p1["type"] != "boolean" || p1["value"] != true {
		t.Errorf("param 1 = %#v", p1)
	}
	if len(res.Rows) != 1 || res.Rows[0]["name"] != "alice" {
		t.Errorf("rows = %v", res.Rows)
	}
}

func TestExecUsesExecuteEndpoint(t *testing.T) {
	var body map[string]interface{}
	srv := newServer(t, http.MethodPost, "/v1/branches/dev/execute",
		map[string]interface{}{
			"statement_type":    "INSERT",
			"affected_rows":     3,
			"execution_time_ms": 1,
		}, &body, nil)
	c, _ := heliosdb.NewClient(srv.URL, heliosdb.WithBranch("dev"))
	n, err := c.Exec(context.Background(), "INSERT INTO items VALUES ($1)", "ok")
	if err != nil {
		t.Fatal(err)
	}
	if n != 3 {
		t.Fatalf("Exec() = %d, want 3", n)
	}
}

func TestQueryAtInjectsAsOfTimestamp(t *testing.T) {
	var body map[string]interface{}
	srv := newServer(t, http.MethodPost, "/v1/branches/main/query",
		map[string]interface{}{"columns": []string{"id"}, "rows": []map[string]interface{}{}}, &body, nil)
	c, _ := heliosdb.NewClient(srv.URL)
	ts := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	if _, err := c.QueryAt(context.Background(), "SELECT * FROM users WHERE id = $1", ts, 7); err != nil {
		t.Fatal(err)
	}
	sqlStr, _ := body["sql"].(string)
	if !strings.Contains(sqlStr, "FROM users AS OF TIMESTAMP '2026-12-10T12:00:00Z'") {
		t.Fatalf("rewritten sql = %q", sqlStr)
	}
}

func TestCreateBranchSendsParentAndUnmarshalsNumericTimestamp(t *testing.T) {
	var body map[string]interface{}
	srv := newServer(t, http.MethodPost, "/v1/branches", map[string]interface{}{
		"name":       "feat",
		"branch_id":  2,
		"created_at": 1796900000,
		"stats": map[string]interface{}{
			"commit_count": 4,
		},
	}, &body, nil)
	c, _ := heliosdb.NewClient(srv.URL)
	br, err := c.CreateBranch(context.Background(), "feat", "main")
	if err != nil {
		t.Fatal(err)
	}
	if body["parent"] != "main" {
		t.Fatalf("parent = %v, want main", body["parent"])
	}
	if br.CreatedAt != "1796900000" || br.Stats == nil || br.Stats.CommitCount != 4 {
		t.Fatalf("branch = %+v", br)
	}
}

func TestVectorAPIsUnwrapApiResponse(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v1/vectors/stores/docs/search/text":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"success": true,
				"data": map[string]interface{}{
					"results": []map[string]interface{}{
						{"id": "a", "score": 0.9},
						{"id": "b", "score": 0.3},
					},
					"query_time_ms": 1,
				},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/vectors/stores":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"success": true,
				"data": []map[string]interface{}{
					{"name": "docs", "dimensions": 384, "metric": "cosine", "vector_count": 12},
				},
			})
		default:
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
		}
	}))
	defer srv.Close()

	c, _ := heliosdb.NewClient(srv.URL)
	stores, err := c.ListVectorStores(context.Background())
	if err != nil || len(stores) != 1 || stores[0].VectorCount != 12 || stores[0].Count != 12 {
		t.Fatalf("stores = %+v, err = %v", stores, err)
	}
	hits, err := c.VectorSearch(context.Background(), "docs", "hello",
		heliosdb.WithTopK(5), heliosdb.WithMinScore(0.5))
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 1 || hits[0].ID != "a" {
		t.Fatalf("hits = %+v", hits)
	}
}

func TestTableDataUsesV1NameTablesPath(t *testing.T) {
	srv := newServer(t, http.MethodGet, "/v1/main/tables", map[string]interface{}{
		"tables": []map[string]interface{}{{"name": "users", "column_count": 2, "row_count": 5}},
		"total":  1,
	}, nil, nil)
	c, _ := heliosdb.NewClient(srv.URL)
	tables, err := c.ListTables(context.Background())
	if err != nil || len(tables) != 1 || tables[0].Name != "users" {
		t.Fatalf("tables = %+v, err = %v", tables, err)
	}
}

func TestAgentMemoryMessagesAndSearch(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/agents/memory/s1/messages":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"messages": []map[string]interface{}{{"role": "user", "content": "hi"}},
				"total":    1,
			})
		case "/v1/agents/memory/s1/search":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"results": []map[string]interface{}{
					{"message": map[string]interface{}{"role": "assistant", "content": "hello"}, "score": 0.88, "index": 0},
				},
			})
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	}))
	defer srv.Close()

	c, _ := heliosdb.NewClient(srv.URL)
	msgs, err := c.Memory("s1").Get(context.Background(), 10)
	if err != nil || len(msgs) != 1 || msgs[0].Content != "hi" {
		t.Fatalf("msgs = %+v, err = %v", msgs, err)
	}
	hits, err := c.Memory("s1").Search(context.Background(), "hello", 5)
	if err != nil || len(hits) != 1 || hits[0].Content != "hello" || hits[0].Score != 0.88 {
		t.Fatalf("hits = %+v, err = %v", hits, err)
	}
}

func TestHranaPipelineTransaction(t *testing.T) {
	step := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v2/pipeline" {
			t.Fatalf("path = %s", r.URL.Path)
		}
		var req map[string]interface{}
		_ = json.NewDecoder(r.Body).Decode(&req)
		step++
		w.Header().Set("Content-Type", "application/json")
		switch step {
		case 1:
			if r.Header.Get("X-HeliosDB-Branch") != "main" {
				t.Errorf("missing X-HeliosDB-Branch")
			}
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"baton": "b1",
				"results": []map[string]interface{}{
					{"type": "ok", "response": map[string]interface{}{"type": "execute", "result": map[string]interface{}{"cols": []interface{}{}, "rows": []interface{}{}, "affected_row_count": 0}}},
				},
			})
		case 2:
			if req["baton"] != "b1" {
				t.Errorf("baton = %v, want b1", req["baton"])
			}
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"baton": "b2",
				"results": []map[string]interface{}{
					{"type": "ok", "response": map[string]interface{}{"type": "execute", "result": map[string]interface{}{
						"cols":               []map[string]interface{}{{"name": "id", "decltype": "INT8"}},
						"rows":               [][]map[string]interface{}{{{ "type": "integer", "value": "42" }}},
						"affected_row_count": 0,
					}}},
				},
			})
		default:
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"baton":   nil,
				"results": []map[string]interface{}{{"type": "ok", "response": map[string]interface{}{"type": "execute"}}, {"type": "ok", "response": map[string]interface{}{"type": "close"}}},
			})
		}
	}))
	defer srv.Close()

	c, _ := heliosdb.NewClient(srv.URL)
	tx, err := c.BeginPipelineTx(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	res, err := tx.Query(context.Background(), "SELECT $1 AS id", 42)
	if err != nil || len(res.Rows) != 1 || res.Rows[0]["id"] != int64(42) {
		t.Fatalf("res = %+v, err = %v", res, err)
	}
	if err := tx.Commit(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func TestHDBSlotV1FrozenContractVectors(t *testing.T) {
	date1970, err := heliosdb.KeyDate("1970-01-01")
	if err != nil {
		t.Fatal(err)
	}
	vectors := []struct {
		label string
		keys  []heliosdb.KeyDatum
		hash  uint64
		slot  uint16
	}{
		{"empty", nil, 0xef46db3751d8e999, 10649},
		{"null", []heliosdb.KeyDatum{heliosdb.KeyNull()}, 0xe934a84adb052768, 10088},
		{"int 1", []heliosdb.KeyDatum{heliosdb.KeyInt(1)}, 0x85189b32d04a4015, 21},
		{"int -1", []heliosdb.KeyDatum{heliosdb.KeyInt(-1)}, 0x0c72a2d6abb7c8ff, 2303},
		{"int 42", []heliosdb.KeyDatum{heliosdb.KeyInt(42)}, 0xdfa29505dcc19f67, 8039},
		{"bool true", []heliosdb.KeyDatum{heliosdb.KeyBool(true)}, 0x52fc4823a13c997a, 6522},
		{"float -0.0", []heliosdb.KeyDatum{heliosdb.KeyFloat8(math.Copysign(0, -1))}, 0x72707b1835bd39c5, 14789},
		{"float NaN", []heliosdb.KeyDatum{heliosdb.KeyFloat8(math.NaN())}, 0xacf3f03ca89d1b8a, 7050},
		{"numeric 1.50", []heliosdb.KeyDatum{heliosdb.KeyNumeric("1.50")}, 0x1f87693640d99a81, 6785},
		{"text helios", []heliosdb.KeyDatum{heliosdb.KeyText("helios")}, 0xf73b928f8d5bf83e, 14398},
		{"date 1970-01-01", []heliosdb.KeyDatum{date1970}, 0xcc871430e72d4329, 809},
		{"composite tenant-42,1001", []heliosdb.KeyDatum{heliosdb.KeyText("tenant-42"), heliosdb.KeyInt(1001)}, 0xfa9ad933da4eedcb, 11723},
	}
	for _, v := range vectors {
		h, s, err := heliosdb.HDBSlotV1(v.keys...)
		if err != nil {
			t.Fatalf("%s error: %v", v.label, err)
		}
		if h != v.hash || s != v.slot {
			t.Errorf("%s: got (0x%016x, %d), want (0x%016x, %d)", v.label, h, s, v.hash, v.slot)
		}
	}
}

func TestProxySQLClientCausalResumeTokenAndAdmin(t *testing.T) {
	callCount := 0
	var seenToken string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/sql":
			callCount++
			seenToken = r.Header.Get("X-Helios-Resume-Token")
			if r.Header.Get("X-Tenant-Id") != "acme" {
				t.Errorf("tenant header = %q, want acme", r.Header.Get("X-Tenant-Id"))
			}
			w.Header().Set("X-Helios-Resume-Token", "ht1.payload.sig")
			w.Header().Set("X-Helios-Commit-LSN", "0/16B3748")
			w.Header().Set("X-Helios-Cache", "miss")
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"command":  "SELECT",
				"rowCount": 1,
				"rows":     []map[string]interface{}{{"ok": true}},
				"fields":   []map[string]interface{}{{"name": "ok", "dataTypeID": 16}},
			})
		case "/api/route/explain":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"target": "shard-0"})
		}
	}))
	defer srv.Close()

	pc, err := heliosdb.NewProxySQLClient(srv.URL, heliosdb.WithProxyTenant("acme"), heliosdb.WithProxyBearerToken("tok"))
	if err != nil {
		t.Fatal(err)
	}
	res, err := pc.Query(context.Background(), "INSERT INTO t VALUES ($1)", 1)
	if err != nil || res.ResumeToken != "ht1.payload.sig" || res.CommitLSN != "0/16B3748" {
		t.Fatalf("res = %+v, err = %v", res, err)
	}
	_, err = pc.Query(context.Background(), "SELECT * FROM t")
	if err != nil || seenToken != "ht1.payload.sig" || callCount != 2 {
		t.Fatalf("second query did not echo X-Helios-Resume-Token (got %q)", seenToken)
	}

	admin := heliosdb.NewProxyAdminClient(srv.URL, "adm-tok")
	exp, err := admin.ExplainRoute(context.Background(), map[string]interface{}{"sql": "SELECT 1"})
	if err != nil || exp["target"] != "shard-0" {
		t.Fatalf("explain = %+v, err = %v", exp, err)
	}
}

func TestCodeKBClientHeliosGateway(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/info" {
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"protocolVersion": "2024-11-05"})
			return
		}
		var req map[string]interface{}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req["method"] == "tools/call" {
			inner, _ := json.Marshal(map[string]interface{}{
				"schema": "helios.answer_card.v1",
				"answer_card": map[string]interface{}{
					"kind":    "ask",
					"summary": "Uses RocksDB and HNSW.",
					"evidence": []map[string]interface{}{
						{"path": "src/storage.rs", "line": 12},
					},
				},
			})
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"jsonrpc": "2.0",
				"id":      req["id"],
				"result": map[string]interface{}{
					"isError": false,
					"content": []map[string]interface{}{{"type": "text", "text": string(inner)}},
				},
			})
		}
	}))
	defer srv.Close()

	kb := heliosdb.NewCodeKBClient(srv.URL + "/mcp")
	info, err := kb.Info(context.Background())
	if err != nil || info["protocolVersion"] != "2024-11-05" {
		t.Fatalf("info = %+v, err = %v", info, err)
	}
	ans, err := kb.Ask(context.Background(), "How does storage work?", "answer", 1500)
	if err != nil || ans.AnswerCard == nil || ans.AnswerCard.Summary != "Uses RocksDB and HNSW." {
		t.Fatalf("ans = %+v, err = %v", ans, err)
	}
}

func TestAPIErrorOnHTTPFailure(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":{"code":"BadRequest","message":"boom"}}`))
	}))
	defer srv.Close()
	c, _ := heliosdb.NewClient(srv.URL)
	err := c.Health(context.Background())
	var apiErr *heliosdb.APIError
	if !errors.As(err, &apiErr) || apiErr.StatusCode != http.StatusBadRequest || apiErr.Code != "BadRequest" {
		t.Fatalf("err = %v, want *APIError with status 400", err)
	}
}
