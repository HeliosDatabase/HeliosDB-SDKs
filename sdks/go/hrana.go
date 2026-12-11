package heliosdb

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"sync"
)

// HranaValue represents a typed Hrana v2/v3 parameter or result value.
type HranaValue struct {
	Type   string   `json:"type"`
	Value  *string  `json:"value,omitempty"`
	Float  *float64 `json:"float,omitempty"`
	Base64 *string  `json:"base64,omitempty"`
}

// MarshalJSON encodes HranaValue according to Nano's `HranaValue` enum (`float` uses `"value"`).
func (hv HranaValue) MarshalJSON() ([]byte, error) {
	switch hv.Type {
	case "null":
		return json.Marshal(struct {
			Type string `json:"type"`
		}{Type: "null"})
	case "integer", "text":
		val := ""
		if hv.Value != nil {
			val = *hv.Value
		}
		return json.Marshal(struct {
			Type  string `json:"type"`
			Value string `json:"value"`
		}{Type: hv.Type, Value: val})
	case "float":
		var f float64
		if hv.Float != nil {
			f = *hv.Float
		}
		return json.Marshal(struct {
			Type  string  `json:"type"`
			Value float64 `json:"value"`
		}{Type: "float", Value: f})
	case "blob":
		b64 := ""
		if hv.Base64 != nil {
			b64 = *hv.Base64
		}
		return json.Marshal(struct {
			Type   string `json:"type"`
			Base64 string `json:"base64"`
		}{Type: "blob", Base64: b64})
	default:
		return nil, fmt.Errorf("unknown HranaValue type %q", hv.Type)
	}
}

// UnmarshalJSON decodes Nano's `HranaValue` enum into HranaValue.
func (hv *HranaValue) UnmarshalJSON(data []byte) error {
	var raw struct {
		Type   string          `json:"type"`
		Value  json.RawMessage `json:"value"`
		Base64 string          `json:"base64"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	hv.Type = raw.Type
	hv.Value = nil
	hv.Float = nil
	hv.Base64 = nil
	switch raw.Type {
	case "integer", "text":
		var s string
		if err := json.Unmarshal(raw.Value, &s); err != nil {
			return err
		}
		hv.Value = &s
	case "float":
		var f float64
		if err := json.Unmarshal(raw.Value, &f); err != nil {
			return err
		}
		hv.Float = &f
	case "blob":
		hv.Base64 = &raw.Base64
	}
	return nil
}

// Interface converts HranaValue into a native Go value.
func (hv HranaValue) Interface() interface{} {
	switch hv.Type {
	case "null":
		return nil
	case "integer":
		if hv.Value == nil {
			return int64(0)
		}
		if n, err := strconv.ParseInt(*hv.Value, 10, 64); err == nil {
			return n
		}
		return *hv.Value
	case "float":
		if hv.Float == nil {
			return 0.0
		}
		return *hv.Float
	case "text":
		if hv.Value == nil {
			return ""
		}
		return *hv.Value
	case "blob":
		if hv.Base64 == nil {
			return []byte(nil)
		}
		b, err := base64.StdEncoding.DecodeString(*hv.Base64)
		if err != nil {
			return *hv.Base64
		}
		return b
	default:
		return nil
	}
}

// EncodeHranaValue converts a Go value to a HranaValue.
func EncodeHranaValue(v interface{}) HranaValue {
	if v == nil {
		return HranaValue{Type: "null"}
	}
	switch x := v.(type) {
	case HranaValue:
		return x
	case bool:
		s := "0"
		if x {
			s = "1"
		}
		return HranaValue{Type: "integer", Value: &s}
	case int:
		s := strconv.Itoa(x)
		return HranaValue{Type: "integer", Value: &s}
	case int32:
		s := strconv.FormatInt(int64(x), 10)
		return HranaValue{Type: "integer", Value: &s}
	case int64:
		s := strconv.FormatInt(x, 10)
		return HranaValue{Type: "integer", Value: &s}
	case uint64:
		s := strconv.FormatUint(x, 10)
		return HranaValue{Type: "integer", Value: &s}
	case float32:
		f := float64(x)
		return HranaValue{Type: "float", Float: &f}
	case float64:
		f := x
		return HranaValue{Type: "float", Float: &f}
	case string:
		s := x
		return HranaValue{Type: "text", Value: &s}
	case []byte:
		b64 := base64.StdEncoding.EncodeToString(x)
		return HranaValue{Type: "blob", Base64: &b64}
	default:
		b, _ := json.Marshal(x)
		s := string(b)
		return HranaValue{Type: "text", Value: &s}
	}
}

// HranaServerInfo describes `GET /v2`.
type HranaServerInfo struct {
	Version   string   `json:"version"`
	Protocols []string `json:"protocols"`
}

// HranaStmtResult describes one executed statement inside a Hrana pipeline.
type HranaStmtResult struct {
	Cols []struct {
		Name     *string `json:"name,omitempty"`
		DeclType *string `json:"decltype,omitempty"`
	} `json:"cols"`
	Rows             [][]HranaValue `json:"rows"`
	AffectedRowCount uint64         `json:"affected_row_count"`
	LastInsertRowID  *string        `json:"last_insert_rowid,omitempty"`
	ReplicationIndex *string        `json:"replication_index,omitempty"`
}

// HranaServerInfo fetches `GET /v2`.
func (c *Client) HranaServerInfo(ctx context.Context) (*HranaServerInfo, error) {
	var info HranaServerInfo
	if err := c.get(ctx, "/v2", &info); err != nil {
		return nil, err
	}
	return &info, nil
}

// PipelineTx provides an interactive HTTP transaction over Nano's `/v2/pipeline` baton protocol.
type PipelineTx struct {
	client *Client
	branch string
	mu     sync.Mutex
	baton  *string
	closed bool
}

// BeginPipelineTx starts a stateful `/v2/pipeline` stream and runs `BEGIN`.
func (c *Client) BeginPipelineTx(ctx context.Context) (*PipelineTx, error) {
	tx := &PipelineTx{
		client: c,
		branch: c.branch,
	}
	if _, err := tx.Exec(ctx, "BEGIN"); err != nil {
		_ = tx.Close(ctx)
		return nil, err
	}
	return tx, nil
}

// NewPipelineSession creates a stateful `/v2/pipeline` stream without immediately issuing `BEGIN`.
func (c *Client) NewPipelineSession(branch string) *PipelineTx {
	if branch == "" {
		branch = c.branch
	}
	return &PipelineTx{client: c, branch: branch}
}

type pipelineWireRequest struct {
	Baton    *string                  `json:"baton,omitempty"`
	Requests []map[string]interface{} `json:"requests"`
}

type pipelineWireResponse struct {
	Baton   *string `json:"baton"`
	BaseURL *string `json:"base_url,omitempty"`
	Results []struct {
		Type     string `json:"type"`
		Response *struct {
			Type         string           `json:"type"`
			Result       *HranaStmtResult `json:"result,omitempty"`
			IsAutocommit *bool            `json:"is_autocommit,omitempty"`
		} `json:"response,omitempty"`
		Error *struct {
			Message string `json:"message"`
			Code    string `json:"code"`
		} `json:"error,omitempty"`
	} `json:"results"`
}

func (tx *PipelineTx) step(ctx context.Context, reqs []map[string]interface{}) (*pipelineWireResponse, error) {
	tx.mu.Lock()
	defer tx.mu.Unlock()
	if tx.closed {
		return nil, fmt.Errorf("pipeline session is closed")
	}

	payload, err := json.Marshal(pipelineWireRequest{
		Baton:    tx.baton,
		Requests: reqs,
	})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, tx.client.baseURL+"/v2/pipeline", bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	if tx.baton == nil && tx.branch != "" {
		req.Header.Set("X-HeliosDB-Branch", tx.branch)
	}
	raw, err := tx.client.doRaw(req)
	if err != nil {
		return nil, err
	}
	var resp pipelineWireResponse
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil, err
	}
	tx.baton = resp.Baton
	for _, r := range resp.Results {
		if r.Type == "error" && r.Error != nil {
			return &resp, &APIError{
				StatusCode: 400,
				Code:       r.Error.Code,
				Message:    r.Error.Message,
			}
		}
	}
	return &resp, nil
}

// Exec executes a statement inside the pipeline session.
func (tx *PipelineTx) Exec(ctx context.Context, sql string, params ...interface{}) (*HranaStmtResult, error) {
	return tx.execute(ctx, sql, false, params...)
}

// Query executes a query inside the pipeline session and converts rows into QueryResult.
func (tx *PipelineTx) Query(ctx context.Context, sql string, params ...interface{}) (*QueryResult, error) {
	raw, err := tx.execute(ctx, sql, true, params...)
	if err != nil {
		return nil, err
	}
	cols := make([]string, len(raw.Cols))
	colTypes := make([]string, len(raw.Cols))
	for i, col := range raw.Cols {
		if col.Name != nil {
			cols[i] = *col.Name
		} else {
			cols[i] = fmt.Sprintf("col_%d", i)
		}
		if col.DeclType != nil {
			colTypes[i] = *col.DeclType
		}
	}
	rows := make([]map[string]interface{}, 0, len(raw.Rows))
	for _, r := range raw.Rows {
		row := make(map[string]interface{}, len(cols))
		for i, colName := range cols {
			if i < len(r) {
				row[colName] = r[i].Interface()
			}
		}
		rows = append(rows, row)
	}
	return &QueryResult{
		Columns:      cols,
		ColumnTypes:  colTypes,
		Rows:         rows,
		RowCount:     len(rows),
		RowsAffected: int64(raw.AffectedRowCount),
	}, nil
}

func (tx *PipelineTx) execute(ctx context.Context, sql string, wantRows bool, params ...interface{}) (*HranaStmtResult, error) {
	args := make([]HranaValue, len(params))
	for i, p := range params {
		args[i] = EncodeHranaValue(p)
	}
	stmt := map[string]interface{}{
		"sql":       sql,
		"want_rows": wantRows,
	}
	if len(args) > 0 {
		stmt["args"] = args
	}
	resp, err := tx.step(ctx, []map[string]interface{}{
		{"type": "execute", "stmt": stmt},
	})
	if err != nil {
		return nil, err
	}
	if len(resp.Results) == 0 || resp.Results[0].Response == nil || resp.Results[0].Response.Result == nil {
		return &HranaStmtResult{}, nil
	}
	return resp.Results[0].Response.Result, nil
}

// Commit commits the transaction and closes the stream.
func (tx *PipelineTx) Commit(ctx context.Context) error {
	_, err := tx.step(ctx, []map[string]interface{}{
		{"type": "execute", "stmt": map[string]interface{}{"sql": "COMMIT", "want_rows": false}},
		{"type": "close"},
	})
	tx.mu.Lock()
	tx.closed = true
	tx.baton = nil
	tx.mu.Unlock()
	return err
}

// Rollback aborts the transaction and closes the stream.
func (tx *PipelineTx) Rollback(ctx context.Context) error {
	_, err := tx.step(ctx, []map[string]interface{}{
		{"type": "execute", "stmt": map[string]interface{}{"sql": "ROLLBACK", "want_rows": false}},
		{"type": "close"},
	})
	tx.mu.Lock()
	tx.closed = true
	tx.baton = nil
	tx.mu.Unlock()
	return err
}

// Close closes the underlying Hrana stream.
func (tx *PipelineTx) Close(ctx context.Context) error {
	tx.mu.Lock()
	if tx.closed || tx.baton == nil {
		tx.closed = true
		tx.mu.Unlock()
		return nil
	}
	tx.mu.Unlock()
	_, err := tx.step(ctx, []map[string]interface{}{{"type": "close"}})
	tx.mu.Lock()
	tx.closed = true
	tx.baton = nil
	tx.mu.Unlock()
	return err
}
