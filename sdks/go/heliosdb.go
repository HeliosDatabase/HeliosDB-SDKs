// Package heliosdb provides Go clients for HeliosDB-Nano (v5.0+), HeliosDB-Proxy (v3.3+),
// and HeliosDB-CodeKB-MCP (v0.3+).
//
// Install:
//
//	go get github.com/HeliosDatabase/HeliosDB-SDKs/sdks/go@latest
package heliosdb

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// QueryParam represents an adjacently tagged parameter accepted by Nano v5
// `/v1/branches/:name/{query,execute}` and `/v1/databases/:name/{query,execute}`.
type QueryParam struct {
	Type  string      `json:"type"`
	Value interface{} `json:"value,omitempty"`
}

// EncodeQueryParam converts a Go value into Nano's tagged QueryParameter JSON shape.
func EncodeQueryParam(v interface{}) QueryParam {
	if v == nil {
		return QueryParam{Type: "null"}
	}
	if qp, ok := v.(QueryParam); ok {
		return qp
	}
	if qp, ok := v.(*QueryParam); ok {
		if qp == nil {
			return QueryParam{Type: "null"}
		}
		return *qp
	}
	switch x := v.(type) {
	case bool:
		return QueryParam{Type: "boolean", Value: x}
	case int:
		if x >= -2147483648 && x <= 2147483647 {
			return QueryParam{Type: "int4", Value: x}
		}
		return QueryParam{Type: "int8", Value: x}
	case int8:
		return QueryParam{Type: "int4", Value: int32(x)}
	case int16:
		return QueryParam{Type: "int4", Value: int32(x)}
	case int32:
		return QueryParam{Type: "int4", Value: x}
	case int64:
		return QueryParam{Type: "int8", Value: x}
	case uint:
		return QueryParam{Type: "int8", Value: int64(x)}
	case uint8:
		return QueryParam{Type: "int4", Value: int32(x)}
	case uint16:
		return QueryParam{Type: "int4", Value: int32(x)}
	case uint32:
		return QueryParam{Type: "int8", Value: int64(x)}
	case uint64:
		return QueryParam{Type: "int8", Value: int64(x)}
	case float32:
		return QueryParam{Type: "float4", Value: x}
	case float64:
		return QueryParam{Type: "float8", Value: x}
	case string:
		return QueryParam{Type: "string", Value: x}
	case time.Time:
		return QueryParam{Type: "string", Value: x.UTC().Format(time.RFC3339Nano)}
	case json.RawMessage:
		return QueryParam{Type: "json", Value: x}
	default:
		rv := reflect.ValueOf(v)
		if rv.Kind() == reflect.Ptr && rv.IsNil() {
			return QueryParam{Type: "null"}
		}
		if rv.Kind() == reflect.Ptr {
			return EncodeQueryParam(rv.Elem().Interface())
		}
		if m, ok := v.(map[string]interface{}); ok {
			if t, hasType := m["type"].(string); hasType && isValidQueryParamTag(t) {
				return QueryParam{Type: t, Value: m["value"]}
			}
		}
		return QueryParam{Type: "json", Value: v}
	}
}

func isValidQueryParamTag(t string) bool {
	switch t {
	case "null", "int4", "int8", "float4", "float8", "string", "boolean", "json":
		return true
	default:
		return false
	}
}

func encodeQueryParams(params []interface{}) []QueryParam {
	if len(params) == 0 {
		return nil
	}
	out := make([]QueryParam, len(params))
	for i, p := range params {
		out[i] = EncodeQueryParam(p)
	}
	return out
}

// Client is the HeliosDB HTTP REST client (for HeliosDB-Nano and HeliosDB-Lite).
type Client struct {
	baseURL      string
	apiKey       string
	bearerToken  string
	basicUser    string
	basicPass    string
	branch       string
	extraHeaders map[string]string
	httpClient   *http.Client
}

// ClientOption configures the client.
type ClientOption func(*Client)

// WithAPIKey sets the API key for authentication (X-API-Key / apikey).
func WithAPIKey(key string) ClientOption {
	return func(c *Client) {
		c.apiKey = key
	}
}

// WithBearerToken sets the JWT / Bearer token for Authorization headers.
func WithBearerToken(token string) ClientOption {
	return func(c *Client) {
		c.bearerToken = token
	}
}

// WithBasicAuth configures HTTP Basic credentials for Nano's outer HTTP wire auth.
// When combined with WithBearerToken, Basic credentials are sent via
// X-HeliosDB-Authorization so Authorization stays free for the Bearer JWT.
func WithBasicAuth(username, password string) ClientOption {
	return func(c *Client) {
		c.basicUser = username
		c.basicPass = password
	}
}

// WithBranch sets the default branch.
func WithBranch(branch string) ClientOption {
	return func(c *Client) {
		c.branch = branch
	}
}

// WithHTTPClient sets a custom HTTP client.
func WithHTTPClient(client *http.Client) ClientOption {
	return func(c *Client) {
		c.httpClient = client
	}
}

// WithTimeout sets the default timeout.
func WithTimeout(d time.Duration) ClientOption {
	return func(c *Client) {
		c.httpClient.Timeout = d
	}
}

// WithHeader adds a custom default header to every request.
func WithHeader(key, value string) ClientOption {
	return func(c *Client) {
		if c.extraHeaders == nil {
			c.extraHeaders = make(map[string]string)
		}
		c.extraHeaders[key] = value
	}
}

// NewClient creates a new HeliosDB client.
func NewClient(baseURL string, opts ...ClientOption) (*Client, error) {
	if _, err := url.Parse(baseURL); err != nil {
		return nil, fmt.Errorf("invalid base URL: %w", err)
	}

	c := &Client{
		baseURL: strings.TrimRight(baseURL, "/"),
		branch:  "main",
		httpClient: &http.Client{
			Timeout: 30 * time.Second,
		},
	}

	for _, opt := range opts {
		opt(c)
	}

	return c, nil
}

// QueryResult represents the result of a SQL query.
type QueryResult struct {
	Rows            []map[string]interface{} `json:"rows"`
	Columns         []string                 `json:"columns"`
	ColumnTypes     []string                 `json:"column_types,omitempty"`
	RowCount        int                      `json:"row_count,omitempty"`
	ExecutionTimeMs uint64                   `json:"execution_time_ms,omitempty"`
	RowsAffected    int64                    `json:"rows_affected,omitempty"`
}

// ExecuteResult represents the result of a SQL DML/DDL statement.
type ExecuteResult struct {
	StatementType   string `json:"statement_type"`
	AffectedRows    int64  `json:"affected_rows"`
	ExecutionTimeMs uint64 `json:"execution_time_ms"`
	Message         string `json:"message,omitempty"`
}

// Query executes a SQL query on the configured default branch.
func (c *Client) Query(ctx context.Context, sql string, params ...interface{}) (*QueryResult, error) {
	return c.QueryOnBranch(ctx, c.branch, sql, params...)
}

// QueryOnBranch executes a SQL query on a specific branch.
func (c *Client) QueryOnBranch(ctx context.Context, branch, sql string, params ...interface{}) (*QueryResult, error) {
	body := map[string]interface{}{
		"sql": sql,
	}
	if encoded := encodeQueryParams(params); len(encoded) > 0 {
		body["params"] = encoded
	}

	var result QueryResult
	err := c.post(ctx, fmt.Sprintf("/v1/branches/%s/query", url.PathEscape(branch)), body, &result)
	if err != nil {
		return nil, err
	}
	return &result, nil
}

// QueryDatabase executes a SQL query on `/v1/databases/:name/query`.
func (c *Client) QueryDatabase(ctx context.Context, database, sql string, params ...interface{}) (*QueryResult, error) {
	body := map[string]interface{}{
		"sql": sql,
	}
	if encoded := encodeQueryParams(params); len(encoded) > 0 {
		body["params"] = encoded
	}

	var result QueryResult
	err := c.post(ctx, fmt.Sprintf("/v1/databases/%s/query", url.PathEscape(database)), body, &result)
	if err != nil {
		return nil, err
	}
	return &result, nil
}

// Execute runs a DML/DDL SQL statement via `/v1/branches/:name/execute`.
func (c *Client) Execute(ctx context.Context, sql string, params ...interface{}) (*ExecuteResult, error) {
	return c.ExecuteOnBranch(ctx, c.branch, sql, params...)
}

// ExecuteOnBranch runs a DML/DDL SQL statement on a specific branch.
func (c *Client) ExecuteOnBranch(ctx context.Context, branch, sql string, params ...interface{}) (*ExecuteResult, error) {
	body := map[string]interface{}{
		"sql": sql,
	}
	if encoded := encodeQueryParams(params); len(encoded) > 0 {
		body["params"] = encoded
	}

	var result ExecuteResult
	err := c.post(ctx, fmt.Sprintf("/v1/branches/%s/execute", url.PathEscape(branch)), body, &result)
	if err != nil {
		return nil, err
	}
	return &result, nil
}

// ExecuteDatabase runs a DML/DDL SQL statement via `/v1/databases/:name/execute`.
func (c *Client) ExecuteDatabase(ctx context.Context, database, sql string, params ...interface{}) (*ExecuteResult, error) {
	body := map[string]interface{}{
		"sql": sql,
	}
	if encoded := encodeQueryParams(params); len(encoded) > 0 {
		body["params"] = encoded
	}

	var result ExecuteResult
	err := c.post(ctx, fmt.Sprintf("/v1/databases/%s/execute", url.PathEscape(database)), body, &result)
	if err != nil {
		return nil, err
	}
	return &result, nil
}

// Exec executes a SQL statement that doesn't return rows and returns affected rows.
func (c *Client) Exec(ctx context.Context, sql string, params ...interface{}) (int64, error) {
	result, err := c.Execute(ctx, sql, params...)
	if err != nil {
		return 0, err
	}
	return result.AffectedRows, nil
}

var fromClauseRe = regexp.MustCompile(`(?is)\bFROM\s+((?:"[^"]+"|[A-Za-z_][A-Za-z0-9_]*)(?:\.(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_]*))?)`)
var asOfRe = regexp.MustCompile(`(?is)\bAS\s+OF\b`)

// InjectAsOfTimestamp injects `AS OF TIMESTAMP '<rfc3339>'` after the first table
// reference in a SQL SELECT if an AS OF clause is not already present.
func InjectAsOfTimestamp(sql string, ts time.Time) string {
	if asOfRe.MatchString(sql) {
		return sql
	}
	formatted := strings.ReplaceAll(ts.UTC().Format(time.RFC3339), "'", "''")
	loc := fromClauseRe.FindStringSubmatchIndex(sql)
	if loc == nil || len(loc) < 4 {
		return sql
	}
	tableEnd := loc[3]
	return sql[:tableEnd] + fmt.Sprintf(" AS OF TIMESTAMP '%s'", formatted) + sql[tableEnd:]
}

// QueryAt queries data at a specific point in time using Nano v5's AS OF TIMESTAMP SQL syntax.
func (c *Client) QueryAt(ctx context.Context, sql string, timestamp time.Time, params ...interface{}) (*QueryResult, error) {
	rewritten := InjectAsOfTimestamp(sql, timestamp)
	body := map[string]interface{}{
		"sql": rewritten,
		"as_of": map[string]interface{}{
			"type":  "timestamp",
			"value": uint64(timestamp.UTC().UnixMilli()),
		},
	}
	if encoded := encodeQueryParams(params); len(encoded) > 0 {
		body["params"] = encoded
	}

	var result QueryResult
	err := c.post(ctx, fmt.Sprintf("/v1/branches/%s/query", url.PathEscape(c.branch)), body, &result)
	if err != nil {
		return nil, err
	}
	return &result, nil
}

// TableInfo summarizes a table in a branch.
type TableInfo struct {
	Name        string `json:"name"`
	ColumnCount int    `json:"column_count"`
	RowCount    *int64 `json:"row_count,omitempty"`
}

// ColumnInfo describes a column returned by table data queries.
type ColumnInfo struct {
	Name       string `json:"name"`
	DataType   string `json:"data_type"`
	Nullable   bool   `json:"nullable"`
	PrimaryKey bool   `json:"primary_key"`
}

// PaginationInfo describes pagination state.
type PaginationInfo struct {
	Page    uint32  `json:"page"`
	Limit   uint32  `json:"limit"`
	Total   *uint64 `json:"total,omitempty"`
	HasMore bool    `json:"has_more"`
}

// TableDataQuery configures GET `/v1/:name/tables/:table/data`.
type TableDataQuery struct {
	Filter       string
	Columns      string
	Page         uint32
	Limit        uint32
	AsOf         *uint64
	OrderBy      string
	IncludeTotal bool
}

// TableDataResponse is returned by QueryTableData.
type TableDataResponse struct {
	Columns    []ColumnInfo             `json:"columns"`
	Rows       []map[string]interface{} `json:"rows"`
	Pagination PaginationInfo           `json:"pagination"`
	Metadata   map[string]interface{}   `json:"metadata,omitempty"`
}

// ListTables lists tables in the default branch via `/v1/:name/tables`.
func (c *Client) ListTables(ctx context.Context) ([]TableInfo, error) {
	var resp struct {
		Tables []TableInfo `json:"tables"`
		Total  int         `json:"total"`
	}
	err := c.get(ctx, fmt.Sprintf("/v1/%s/tables", url.PathEscape(c.branch)), &resp)
	if err != nil {
		return nil, err
	}
	return resp.Tables, nil
}

// QueryTableData retrieves paginated table rows via `/v1/:name/tables/:table/data`.
func (c *Client) QueryTableData(ctx context.Context, table string, opts TableDataQuery) (*TableDataResponse, error) {
	q := url.Values{}
	if opts.Filter != "" {
		q.Set("filter", opts.Filter)
	}
	if opts.Columns != "" {
		q.Set("columns", opts.Columns)
	}
	if opts.Page > 0 {
		q.Set("page", strconv.FormatUint(uint64(opts.Page), 10))
	}
	if opts.Limit > 0 {
		q.Set("limit", strconv.FormatUint(uint64(opts.Limit), 10))
	}
	if opts.AsOf != nil {
		q.Set("as_of", strconv.FormatUint(*opts.AsOf, 10))
	}
	if opts.OrderBy != "" {
		q.Set("order_by", opts.OrderBy)
	}
	if opts.IncludeTotal {
		q.Set("include_total", "true")
	}

	path := fmt.Sprintf("/v1/%s/tables/%s/data", url.PathEscape(c.branch), url.PathEscape(table))
	if encoded := q.Encode(); encoded != "" {
		path += "?" + encoded
	}
	var resp TableDataResponse
	if err := c.get(ctx, path, &resp); err != nil {
		return nil, err
	}
	return &resp, nil
}

// InsertTableResult is returned by InsertTableData.
type InsertTableResult struct {
	Inserted uint64   `json:"inserted"`
	RowIDs   []uint64 `json:"row_ids,omitempty"`
	Message  string   `json:"message"`
}

// InsertTableData inserts rows via `POST /v1/:name/tables/:table/data`.
func (c *Client) InsertTableData(ctx context.Context, table string, rows []map[string]interface{}, returnIDs bool) (*InsertTableResult, error) {
	body := map[string]interface{}{
		"rows":       rows,
		"return_ids": returnIDs,
	}
	var resp InsertTableResult
	path := fmt.Sprintf("/v1/%s/tables/%s/data", url.PathEscape(c.branch), url.PathEscape(table))
	if err := c.post(ctx, path, body, &resp); err != nil {
		return nil, err
	}
	return &resp, nil
}

// UpdateTableData updates rows via `PUT /v1/:name/tables/:table/data`.
func (c *Client) UpdateTableData(ctx context.Context, table string, values map[string]interface{}, filter string) (uint64, error) {
	body := map[string]interface{}{
		"values": values,
	}
	if filter != "" {
		body["filter"] = filter
	}
	var resp struct {
		Updated uint64 `json:"updated"`
	}
	path := fmt.Sprintf("/v1/%s/tables/%s/data", url.PathEscape(c.branch), url.PathEscape(table))
	if err := c.put(ctx, path, body, &resp); err != nil {
		return 0, err
	}
	return resp.Updated, nil
}

// DeleteTableData deletes rows via `DELETE /v1/:name/tables/:table/data`.
func (c *Client) DeleteTableData(ctx context.Context, table string, filter string) (uint64, error) {
	body := map[string]interface{}{}
	if filter != "" {
		body["filter"] = filter
	}
	var resp struct {
		Deleted uint64 `json:"deleted"`
	}
	path := fmt.Sprintf("/v1/%s/tables/%s/data", url.PathEscape(c.branch), url.PathEscape(table))
	if err := c.deleteWithBody(ctx, path, body, &resp); err != nil {
		return 0, err
	}
	return resp.Deleted, nil
}

// apiEnvelope handles Nano's `/v1/vectors/*` ApiResponse<T> wrapper as well as
// un-wrapped payloads in unit mocks.
type apiEnvelope struct {
	Success *bool           `json:"success"`
	Data    json.RawMessage `json:"data"`
	Error   *string         `json:"error"`
}

func decodeVectorPayload(raw json.RawMessage, target interface{}) error {
	var env apiEnvelope
	if err := json.Unmarshal(raw, &env); err == nil && env.Success != nil {
		if !*env.Success {
			msg := "vector API error"
			if env.Error != nil && *env.Error != "" {
				msg = *env.Error
			}
			return &APIError{StatusCode: 500, Message: msg}
		}
		if target == nil || len(env.Data) == 0 || string(env.Data) == "null" {
			return nil
		}
		return json.Unmarshal(env.Data, target)
	}
	if target == nil {
		return nil
	}
	return json.Unmarshal(raw, target)
}

func (c *Client) doVector(ctx context.Context, method, path string, body, target interface{}) error {
	var bodyReader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		bodyReader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, bodyReader)
	if err != nil {
		return err
	}
	raw, err := c.doRaw(req)
	if err != nil {
		return err
	}
	if target == nil || len(bytes.TrimSpace(raw)) == 0 {
		return nil
	}
	return decodeVectorPayload(raw, target)
}

// VectorStore represents a vector store.
type VectorStore struct {
	Name        string `json:"name"`
	Dimensions  int    `json:"dimensions"`
	Metric      string `json:"metric"`
	IndexType   string `json:"index_type,omitempty"`
	VectorCount int64  `json:"vector_count,omitempty"`
	Count       int64  `json:"count,omitempty"`
	CreatedAt   string `json:"created_at,omitempty"`
}

// UnmarshalJSON keeps Count and VectorCount synchronized.
func (vs *VectorStore) UnmarshalJSON(data []byte) error {
	type alias VectorStore
	var a alias
	if err := json.Unmarshal(data, &a); err != nil {
		return err
	}
	if a.Count == 0 && a.VectorCount > 0 {
		a.Count = a.VectorCount
	} else if a.VectorCount == 0 && a.Count > 0 {
		a.VectorCount = a.Count
	}
	*vs = VectorStore(a)
	return nil
}

// VectorEntry represents a single stored vector entry.
type VectorEntry struct {
	ID       string                 `json:"id"`
	Values   []float32              `json:"values"`
	Metadata map[string]interface{} `json:"metadata,omitempty"`
}

// VectorSearchResult represents a single search result.
type VectorSearchResult struct {
	ID       string                 `json:"id"`
	Score    float64                `json:"score"`
	Values   []float32              `json:"values,omitempty"`
	Content  string                 `json:"content,omitempty"`
	Metadata map[string]interface{} `json:"metadata,omitempty"`
}

// VectorSearchOptions configures vector search.
type VectorSearchOptions struct {
	TopK            int
	MinScore        float64
	Filter          map[string]interface{}
	Namespace       string
	IncludeValues   bool
	IncludeMetadata bool
	Alpha           float64
	hasMetadataOpt  bool
}

// VectorSearchOption configures vector search.
type VectorSearchOption func(*VectorSearchOptions)

// WithTopK sets the maximum number of results.
func WithTopK(k int) VectorSearchOption {
	return func(o *VectorSearchOptions) {
		o.TopK = k
	}
}

// WithMinScore sets the minimum similarity score.
func WithMinScore(score float64) VectorSearchOption {
	return func(o *VectorSearchOptions) {
		o.MinScore = score
	}
}

// WithFilter sets metadata filter.
func WithFilter(filter map[string]interface{}) VectorSearchOption {
	return func(o *VectorSearchOptions) {
		o.Filter = filter
	}
}

// WithNamespace restricts vector search to a namespace.
func WithNamespace(ns string) VectorSearchOption {
	return func(o *VectorSearchOptions) {
		o.Namespace = ns
	}
}

// WithIncludeValues requests vector values in search results.
func WithIncludeValues(include bool) VectorSearchOption {
	return func(o *VectorSearchOptions) {
		o.IncludeValues = include
	}
}

// WithAlpha sets semantic vs keyword fusion weight for hybrid search (0.0..1.0).
func WithAlpha(alpha float64) VectorSearchOption {
	return func(o *VectorSearchOptions) {
		o.Alpha = alpha
	}
}

// ListVectorStores returns all vector stores.
func (c *Client) ListVectorStores(ctx context.Context) ([]VectorStore, error) {
	var raw json.RawMessage
	if err := c.doVector(ctx, http.MethodGet, "/v1/vectors/stores", nil, &raw); err != nil {
		return nil, err
	}
	var direct []VectorStore
	if err := json.Unmarshal(raw, &direct); err == nil {
		return direct, nil
	}
	var wrapped struct {
		Stores []VectorStore `json:"stores"`
	}
	if err := json.Unmarshal(raw, &wrapped); err != nil {
		return nil, err
	}
	return wrapped.Stores, nil
}

// CreateVectorStore creates a vector store (`metric`: cosine|euclidean|dot, `indexType`: hnsw|persistent_hnsw).
func (c *Client) CreateVectorStore(ctx context.Context, name string, dimensions int, metric string) (*VectorStore, error) {
	body := map[string]interface{}{
		"name":       name,
		"dimensions": dimensions,
	}
	if metric != "" {
		body["metric"] = metric
	}
	var store VectorStore
	if err := c.doVector(ctx, http.MethodPost, "/v1/vectors/stores", body, &store); err != nil {
		return nil, err
	}
	return &store, nil
}

// GetVectorStore retrieves metadata for one vector store.
func (c *Client) GetVectorStore(ctx context.Context, name string) (*VectorStore, error) {
	var store VectorStore
	if err := c.doVector(ctx, http.MethodGet, fmt.Sprintf("/v1/vectors/stores/%s", url.PathEscape(name)), nil, &store); err != nil {
		return nil, err
	}
	return &store, nil
}

// DeleteVectorStore deletes a vector store.
func (c *Client) DeleteVectorStore(ctx context.Context, name string) error {
	return c.doVector(ctx, http.MethodDelete, fmt.Sprintf("/v1/vectors/stores/%s", url.PathEscape(name)), nil, nil)
}

// InsertVectors inserts raw vectors into a store.
func (c *Client) InsertVectors(ctx context.Context, store string, ids []string, vectors [][]float32, metadata []map[string]interface{}, namespace string) ([]string, error) {
	body := map[string]interface{}{
		"vectors": vectors,
	}
	if len(ids) > 0 {
		body["ids"] = ids
	}
	if len(metadata) > 0 {
		body["metadata"] = metadata
	}
	if namespace != "" {
		body["namespace"] = namespace
	}
	var resp struct {
		IDs []string `json:"ids"`
	}
	if err := c.doVector(ctx, http.MethodPost, fmt.Sprintf("/v1/vectors/stores/%s/vectors", url.PathEscape(store)), body, &resp); err != nil {
		return nil, err
	}
	return resp.IDs, nil
}

// UpsertVectors inserts or updates vector entries in a store.
func (c *Client) UpsertVectors(ctx context.Context, store string, entries []VectorEntry, namespace string) (int, error) {
	body := map[string]interface{}{
		"vectors": entries,
	}
	if namespace != "" {
		body["namespace"] = namespace
	}
	var resp struct {
		UpsertedCount int `json:"upserted_count"`
	}
	if err := c.doVector(ctx, http.MethodPost, fmt.Sprintf("/v1/vectors/stores/%s/upsert", url.PathEscape(store)), body, &resp); err != nil {
		return 0, err
	}
	return resp.UpsertedCount, nil
}

// FetchVectors fetches stored vector entries by IDs.
func (c *Client) FetchVectors(ctx context.Context, store string, ids []string, namespace string) ([]VectorEntry, error) {
	path := fmt.Sprintf("/v1/vectors/stores/%s/vectors/%s", url.PathEscape(store), url.PathEscape(strings.Join(ids, ",")))
	if namespace != "" {
		path += "?namespace=" + url.QueryEscape(namespace)
	}
	var entries []VectorEntry
	if err := c.doVector(ctx, http.MethodGet, path, nil, &entries); err != nil {
		return nil, err
	}
	return entries, nil
}

// DeleteVectors deletes vectors by IDs or filter via `POST /v1/vectors/stores/:name/delete`.
func (c *Client) DeleteVectors(ctx context.Context, store string, ids []string, filter map[string]interface{}, deleteAll bool, namespace string) (int, error) {
	body := map[string]interface{}{}
	if len(ids) > 0 {
		body["ids"] = ids
	}
	if filter != nil {
		body["filter"] = filter
	}
	if deleteAll {
		body["delete_all"] = true
	}
	if namespace != "" {
		body["namespace"] = namespace
	}
	var resp struct {
		DeletedCount int `json:"deleted_count"`
	}
	if err := c.doVector(ctx, http.MethodPost, fmt.Sprintf("/v1/vectors/stores/%s/delete", url.PathEscape(store)), body, &resp); err != nil {
		return 0, err
	}
	return resp.DeletedCount, nil
}

// VectorSearch performs semantic search by text.
func (c *Client) VectorSearch(ctx context.Context, store, query string, opts ...VectorSearchOption) ([]VectorSearchResult, error) {
	options := &VectorSearchOptions{
		TopK:            10,
		IncludeMetadata: true,
	}
	for _, opt := range opts {
		opt(options)
	}

	body := map[string]interface{}{
		"text":             query,
		"top_k":            options.TopK,
		"include_metadata": options.IncludeMetadata,
	}
	if options.MinScore > 0 {
		body["min_score"] = options.MinScore
	}
	if options.Filter != nil {
		body["filter"] = options.Filter
	}
	if options.Namespace != "" {
		body["namespace"] = options.Namespace
	}

	var response struct {
		Results []VectorSearchResult `json:"results"`
	}

	err := c.doVector(ctx, http.MethodPost, fmt.Sprintf("/v1/vectors/stores/%s/search/text", url.PathEscape(store)), body, &response)
	if err != nil {
		return nil, err
	}
	if options.MinScore > 0 {
		filtered := response.Results[:0]
		for _, r := range response.Results {
			if r.Score >= options.MinScore {
				filtered = append(filtered, r)
			}
		}
		response.Results = filtered
	}

	return response.Results, nil
}

// VectorSearchByVector performs search by vector.
func (c *Client) VectorSearchByVector(ctx context.Context, store string, vector []float32, opts ...VectorSearchOption) ([]VectorSearchResult, error) {
	options := &VectorSearchOptions{
		TopK:            10,
		IncludeMetadata: true,
	}
	for _, opt := range opts {
		opt(options)
	}

	body := map[string]interface{}{
		"vector":           vector,
		"top_k":            options.TopK,
		"include_values":   options.IncludeValues,
		"include_metadata": options.IncludeMetadata,
	}
	if options.MinScore > 0 {
		body["min_score"] = options.MinScore
	}
	if options.Filter != nil {
		body["filter"] = options.Filter
	}
	if options.Namespace != "" {
		body["namespace"] = options.Namespace
	}

	var response struct {
		Results []VectorSearchResult `json:"results"`
	}

	err := c.doVector(ctx, http.MethodPost, fmt.Sprintf("/v1/vectors/stores/%s/search", url.PathEscape(store)), body, &response)
	if err != nil {
		return nil, err
	}

	return response.Results, nil
}

// VectorHybridSearch performs hybrid vector + keyword search.
func (c *Client) VectorHybridSearch(ctx context.Context, store, text string, vector []float32, opts ...VectorSearchOption) ([]VectorSearchResult, error) {
	options := &VectorSearchOptions{
		TopK:  10,
		Alpha: 0.5,
	}
	for _, opt := range opts {
		opt(options)
	}

	body := map[string]interface{}{
		"top_k": options.TopK,
		"alpha": options.Alpha,
	}
	if text != "" {
		body["text"] = text
	}
	if len(vector) > 0 {
		body["vector"] = vector
	}
	if options.Filter != nil {
		body["filter"] = options.Filter
	}
	if options.Namespace != "" {
		body["namespace"] = options.Namespace
	}

	var response struct {
		Results []VectorSearchResult `json:"results"`
	}
	if err := c.doVector(ctx, http.MethodPost, fmt.Sprintf("/v1/vectors/stores/%s/search/hybrid", url.PathEscape(store)), body, &response); err != nil {
		return nil, err
	}
	return response.Results, nil
}

// StoreText stores text with automatic embedding.
func (c *Client) StoreText(ctx context.Context, store, text string, metadata map[string]interface{}) (string, error) {
	ids, err := c.StoreTexts(ctx, store, []string{text}, []map[string]interface{}{metadata}, nil, "")
	if err != nil {
		return "", err
	}
	if len(ids) > 0 {
		return ids[0], nil
	}
	return "", nil
}

// StoreTexts stores multiple texts with optional metadata, IDs, and namespace.
func (c *Client) StoreTexts(ctx context.Context, store string, texts []string, metadatas []map[string]interface{}, ids []string, namespace string) ([]string, error) {
	body := map[string]interface{}{
		"texts": texts,
	}
	if len(metadatas) > 0 {
		body["metadatas"] = metadatas
	}
	if len(ids) > 0 {
		body["ids"] = ids
	}
	if namespace != "" {
		body["namespace"] = namespace
	}

	var response struct {
		IDs []string `json:"ids"`
	}
	if err := c.doVector(ctx, http.MethodPost, fmt.Sprintf("/v1/vectors/stores/%s/texts", url.PathEscape(store)), body, &response); err != nil {
		return nil, err
	}
	return response.IDs, nil
}

// BranchStats summarizes branch modifications.
type BranchStats struct {
	ModifiedKeys uint64 `json:"modified_keys"`
	StorageBytes uint64 `json:"storage_bytes"`
	CommitCount  uint64 `json:"commit_count"`
	LastModified uint64 `json:"last_modified"`
}

// Branch represents a database branch.
type Branch struct {
	Name                string                 `json:"name"`
	BranchID            uint64                 `json:"branch_id,omitempty"`
	ParentID            *uint64                `json:"parent_id,omitempty"`
	Parent              *string                `json:"parent,omitempty"`
	CreatedAt           string                 `json:"created_at"`
	CreatedFromSnapshot uint64                 `json:"created_from_snapshot,omitempty"`
	State               map[string]interface{} `json:"state,omitempty"`
	Stats               *BranchStats           `json:"stats,omitempty"`
}

// UnmarshalJSON accepts either Unix-epoch numbers (Nano v5) or RFC3339 strings for created_at.
func (b *Branch) UnmarshalJSON(data []byte) error {
	type branchRaw struct {
		Name                string                 `json:"name"`
		BranchID            uint64                 `json:"branch_id,omitempty"`
		ParentID            *uint64                `json:"parent_id,omitempty"`
		Parent              *string                `json:"parent,omitempty"`
		CreatedAt           json.RawMessage        `json:"created_at"`
		CreatedFromSnapshot uint64                 `json:"created_from_snapshot,omitempty"`
		State               map[string]interface{} `json:"state,omitempty"`
		Stats               *BranchStats           `json:"stats,omitempty"`
	}
	var raw branchRaw
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	b.Name = raw.Name
	b.BranchID = raw.BranchID
	b.ParentID = raw.ParentID
	b.Parent = raw.Parent
	b.CreatedFromSnapshot = raw.CreatedFromSnapshot
	b.State = raw.State
	b.Stats = raw.Stats
	if len(raw.CreatedAt) > 0 && string(raw.CreatedAt) != "null" {
		var s string
		if err := json.Unmarshal(raw.CreatedAt, &s); err == nil {
			b.CreatedAt = s
		} else {
			var n uint64
			if err := json.Unmarshal(raw.CreatedAt, &n); err == nil {
				b.CreatedAt = strconv.FormatUint(n, 10)
			}
		}
	}
	return nil
}

// MergeConflict describes a conflicting key during branch merge.
type MergeConflict struct {
	Key             string  `json:"key"`
	BaseValue       *string `json:"base_value,omitempty"`
	SourceValue     *string `json:"source_value,omitempty"`
	TargetValue     *string `json:"target_value,omitempty"`
	SourceTimestamp uint64  `json:"source_timestamp"`
	TargetTimestamp uint64  `json:"target_timestamp"`
}

// MergeBranchResult represents the outcome of merging two branches.
type MergeBranchResult struct {
	MergeTimestamp uint64          `json:"merge_timestamp"`
	MergedKeys     int             `json:"merged_keys"`
	Conflicts      []MergeConflict `json:"conflicts"`
	Completed      bool            `json:"completed"`
	Message        string          `json:"message"`
}

// ListBranches returns all branches.
func (c *Client) ListBranches(ctx context.Context) ([]Branch, error) {
	var response struct {
		Branches []Branch `json:"branches"`
	}

	err := c.get(ctx, "/v1/branches", &response)
	if err != nil {
		return nil, err
	}

	return response.Branches, nil
}

// GetBranch retrieves details for a single branch.
func (c *Client) GetBranch(ctx context.Context, name string) (*Branch, error) {
	var branch Branch
	if err := c.get(ctx, fmt.Sprintf("/v1/branches/%s", url.PathEscape(name)), &branch); err != nil {
		return nil, err
	}
	return &branch, nil
}

// CreateBranch creates a new branch from a parent branch (defaults to "main").
func (c *Client) CreateBranch(ctx context.Context, name, fromBranch string) (*Branch, error) {
	body := map[string]interface{}{
		"name": name,
	}
	if fromBranch != "" {
		body["parent"] = fromBranch
	}

	var branch Branch
	err := c.post(ctx, "/v1/branches", body, &branch)
	if err != nil {
		return nil, err
	}

	return &branch, nil
}

// DeleteBranch deletes a branch.
func (c *Client) DeleteBranch(ctx context.Context, name string) error {
	return c.delete(ctx, fmt.Sprintf("/v1/branches/%s", url.PathEscape(name)))
}

func normalizeMergeStrategy(strategy string) string {
	switch strings.ToLower(strings.TrimSpace(strategy)) {
	case "", "fast_forward", "three_way", "rebase", "auto":
		return "auto"
	case "manual", "theirs", "ours":
		return strings.ToLower(strings.TrimSpace(strategy))
	default:
		return strategy
	}
}

// MergeBranch merges a branch into another using default strategy ("auto").
func (c *Client) MergeBranch(ctx context.Context, source, target string) error {
	_, err := c.MergeBranchWithStrategy(ctx, source, target, "auto")
	return err
}

// MergeBranchWithStrategy merges source into target with strategy (auto|manual|theirs|ours).
func (c *Client) MergeBranchWithStrategy(ctx context.Context, source, target, strategy string) (*MergeBranchResult, error) {
	body := map[string]interface{}{
		"target":   target,
		"strategy": normalizeMergeStrategy(strategy),
	}
	var result MergeBranchResult
	if err := c.post(ctx, fmt.Sprintf("/v1/branches/%s/merge", url.PathEscape(source)), body, &result); err != nil {
		return nil, err
	}
	return &result, nil
}

// BranchDiffSummary summarizes row differences per table between branches.
type BranchDiffSummary struct {
	Table       string `json:"table"`
	Inserted    int    `json:"inserted"`
	Updated     int    `json:"updated"`
	Deleted     int    `json:"deleted"`
	Conflicting int    `json:"conflicting"`
}

// BranchDiffResponse represents `GET /v1/branches/:name/diff`.
type BranchDiffResponse struct {
	Source         string                   `json:"source"`
	Target         string                   `json:"target"`
	ConflictsKnown bool                     `json:"conflicts_known"`
	Conflicts      int                      `json:"conflicts"`
	Summary        []BranchDiffSummary      `json:"summary"`
	Rows           []map[string]interface{} `json:"rows"`
}

// DiffBranch returns row-level differences between source and target branches.
func (c *Client) DiffBranch(ctx context.Context, source, target, table string) (*BranchDiffResponse, error) {
	q := url.Values{}
	if target != "" {
		q.Set("target", target)
	} else {
		q.Set("target", "main")
	}
	if table != "" {
		q.Set("table", table)
	}
	var resp BranchDiffResponse
	path := fmt.Sprintf("/v1/branches/%s/diff?%s", url.PathEscape(source), q.Encode())
	if err := c.get(ctx, path, &resp); err != nil {
		return nil, err
	}
	return &resp, nil
}

// SetBranch sets the default branch for queries.
func (c *Client) SetBranch(branch string) {
	c.branch = branch
}

// GetBranchName returns the current default branch name.
func (c *Client) GetBranchName() string {
	return c.branch
}

// AgentMemory provides agent memory operations.
type AgentMemory struct {
	client    *Client
	sessionID string
}

// Memory returns an agent memory instance for the given session.
func (c *Client) Memory(sessionID string) *AgentMemory {
	return &AgentMemory{
		client:    c,
		sessionID: sessionID,
	}
}

// SessionInfo represents an agent memory session.
type SessionInfo struct {
	SessionID    string                 `json:"session_id"`
	MessageCount int                    `json:"message_count"`
	TokenCount   int                    `json:"token_count"`
	Metadata     map[string]interface{} `json:"metadata,omitempty"`
	CreatedAt    string                 `json:"created_at"`
	UpdatedAt    string                 `json:"updated_at"`
}

// Message represents a chat message in agent memory.
type Message struct {
	Role      string                 `json:"role"`
	Content   string                 `json:"content"`
	Name      string                 `json:"name,omitempty"`
	Metadata  map[string]interface{} `json:"metadata,omitempty"`
	Timestamp string                 `json:"timestamp,omitempty"`
}

// MemorySearchHit represents a hit from `/v1/agents/memory/:session_id/search`.
type MemorySearchHit struct {
	Message Message `json:"message"`
	Score   float64 `json:"score"`
	Index   int     `json:"index"`
}

// CreateSession creates a new agent memory session.
func (c *Client) CreateSession(ctx context.Context, sessionID string, metadata map[string]interface{}) (*SessionInfo, error) {
	body := map[string]interface{}{}
	if sessionID != "" {
		body["session_id"] = sessionID
	}
	if metadata != nil {
		body["metadata"] = metadata
	}
	var info SessionInfo
	if err := c.post(ctx, "/v1/agents/memory", body, &info); err != nil {
		return nil, err
	}
	return &info, nil
}

// ListSessions lists agent memory sessions.
func (c *Client) ListSessions(ctx context.Context, limit, offset int) ([]SessionInfo, int, error) {
	q := url.Values{}
	if limit > 0 {
		q.Set("limit", strconv.Itoa(limit))
	}
	if offset > 0 {
		q.Set("offset", strconv.Itoa(offset))
	}
	path := "/v1/agents/memory"
	if enc := q.Encode(); enc != "" {
		path += "?" + enc
	}
	var resp struct {
		Sessions []SessionInfo `json:"sessions"`
		Total    int           `json:"total"`
	}
	if err := c.get(ctx, path, &resp); err != nil {
		return nil, 0, err
	}
	return resp.Sessions, resp.Total, nil
}

// GetSession fetches session metadata.
func (m *AgentMemory) GetSession(ctx context.Context) (*SessionInfo, error) {
	var info SessionInfo
	if err := m.client.get(ctx, fmt.Sprintf("/v1/agents/memory/%s", url.PathEscape(m.sessionID)), &info); err != nil {
		return nil, err
	}
	return &info, nil
}

// Add adds a message to memory.
func (m *AgentMemory) Add(ctx context.Context, role, content string) error {
	body := map[string]interface{}{
		"role":    role,
		"content": content,
	}

	return m.client.post(ctx, fmt.Sprintf("/v1/agents/memory/%s/add", url.PathEscape(m.sessionID)), body, nil)
}

// AddBatch appends multiple messages to memory.
func (m *AgentMemory) AddBatch(ctx context.Context, messages []Message) (int, error) {
	var resp struct {
		AddedCount int `json:"added_count"`
	}
	err := m.client.post(ctx, fmt.Sprintf("/v1/agents/memory/%s/messages/batch", url.PathEscape(m.sessionID)), map[string]interface{}{
		"messages": messages,
	}, &resp)
	if err != nil {
		return 0, err
	}
	return resp.AddedCount, nil
}

// Get retrieves messages from memory.
func (m *AgentMemory) Get(ctx context.Context, limit int) ([]Message, error) {
	var response struct {
		Messages []Message `json:"messages"`
	}

	path := fmt.Sprintf("/v1/agents/memory/%s/messages", url.PathEscape(m.sessionID))
	if limit > 0 {
		path += fmt.Sprintf("?limit=%d", limit)
	}
	err := m.client.get(ctx, path, &response)
	if err != nil {
		return nil, err
	}

	return response.Messages, nil
}

// Search searches memory and returns results compatible with VectorSearchResult.
func (m *AgentMemory) Search(ctx context.Context, query string, topK int) ([]VectorSearchResult, error) {
	hits, err := m.SearchHits(ctx, query, topK, 0)
	if err != nil {
		return nil, err
	}
	out := make([]VectorSearchResult, 0, len(hits))
	for _, hit := range hits {
		out = append(out, VectorSearchResult{
			ID:       strconv.Itoa(hit.Index),
			Score:    hit.Score,
			Content:  hit.Message.Content,
			Metadata: hit.Message.Metadata,
		})
	}
	return out, nil
}

// SearchHits searches memory and returns full MemorySearchHit entries.
func (m *AgentMemory) SearchHits(ctx context.Context, query string, limit int, minScore float64) ([]MemorySearchHit, error) {
	body := map[string]interface{}{
		"query": query,
	}
	if limit > 0 {
		body["limit"] = limit
	}
	if minScore > 0 {
		body["min_score"] = minScore
	}

	var response struct {
		Results []MemorySearchHit `json:"results"`
	}

	err := m.client.post(ctx, fmt.Sprintf("/v1/agents/memory/%s/search", url.PathEscape(m.sessionID)), body, &response)
	if err != nil {
		return nil, err
	}
	return response.Results, nil
}

// ClearMessages deletes messages in the session while optionally keeping system/recent messages.
func (m *AgentMemory) ClearMessages(ctx context.Context, keepSystem bool, keepLast *int) (uint64, error) {
	body := map[string]interface{}{
		"keep_system": keepSystem,
	}
	if keepLast != nil {
		body["keep_last"] = *keepLast
	}
	var resp struct {
		DeletedCount uint64 `json:"deleted_count"`
	}
	if err := m.client.post(ctx, fmt.Sprintf("/v1/agents/memory/%s/clear", url.PathEscape(m.sessionID)), body, &resp); err != nil {
		return 0, err
	}
	return resp.DeletedCount, nil
}

// Summarize summarizes session messages using the server's configured AI chat provider.
func (m *AgentMemory) Summarize(ctx context.Context, strategy string, keepLast *int) (string, error) {
	body := map[string]interface{}{}
	if strategy != "" {
		body["strategy"] = strategy
	}
	if keepLast != nil {
		body["keep_last"] = *keepLast
	}
	var resp struct {
		Summary string `json:"summary"`
	}
	if err := m.client.post(ctx, fmt.Sprintf("/v1/agents/memory/%s/summarize", url.PathEscape(m.sessionID)), body, &resp); err != nil {
		return "", err
	}
	return resp.Summary, nil
}

// ContextWindow fetches token-budgeted messages for LLM context injection.
func (m *AgentMemory) ContextWindow(ctx context.Context, maxTokens int, includeSystem, includeSummary bool) ([]Message, error) {
	body := map[string]interface{}{
		"max_tokens":      maxTokens,
		"include_system":  includeSystem,
		"include_summary": includeSummary,
	}
	var resp struct {
		Messages []Message `json:"messages"`
	}
	if err := m.client.post(ctx, fmt.Sprintf("/v1/agents/memory/%s/context", url.PathEscape(m.sessionID)), body, &resp); err != nil {
		return nil, err
	}
	return resp.Messages, nil
}

// Fork clones the session into a new session ID.
func (m *AgentMemory) Fork(ctx context.Context, newSessionID string, fromIndex *int, includeSummary bool) (*SessionInfo, error) {
	body := map[string]interface{}{
		"include_summary": includeSummary,
	}
	if newSessionID != "" {
		body["new_session_id"] = newSessionID
	}
	if fromIndex != nil {
		body["from_index"] = *fromIndex
	}
	var info SessionInfo
	if err := m.client.post(ctx, fmt.Sprintf("/v1/agents/memory/%s/fork", url.PathEscape(m.sessionID)), body, &info); err != nil {
		return nil, err
	}
	return &info, nil
}

// Clear deletes the memory session.
func (m *AgentMemory) Clear(ctx context.Context) error {
	return m.client.delete(ctx, fmt.Sprintf("/v1/agents/memory/%s", url.PathEscape(m.sessionID)))
}

// DocumentChunk represents a chunk of a stored document.
type DocumentChunk struct {
	ID          string                 `json:"id"`
	Content     string                 `json:"content"`
	Index       int                    `json:"index"`
	StartOffset int                    `json:"start_offset"`
	EndOffset   int                    `json:"end_offset"`
	Metadata    map[string]interface{} `json:"metadata,omitempty"`
}

// Document represents a document in `/v1/documents`.
type Document struct {
	ID        string                 `json:"id"`
	Content   string                 `json:"content"`
	Metadata  map[string]interface{} `json:"metadata,omitempty"`
	CreatedAt string                 `json:"created_at"`
	UpdatedAt string                 `json:"updated_at"`
	Chunks    []DocumentChunk        `json:"chunks,omitempty"`
}

// CreateDocumentRequest configures document ingestion.
type CreateDocumentRequest struct {
	ID          string                 `json:"id,omitempty"`
	Content     string                 `json:"content"`
	Collection  string                 `json:"collection,omitempty"`
	Metadata    map[string]interface{} `json:"metadata,omitempty"`
	Embed       bool                   `json:"embed"`
	VectorStore string                 `json:"vector_store,omitempty"`
}

// DocumentSearchRequest configures document search.
type DocumentSearchRequest struct {
	Query           string                 `json:"query"`
	SearchType      string                 `json:"search_type,omitempty"`
	Limit           int                    `json:"limit,omitempty"`
	Collection      string                 `json:"collection,omitempty"`
	Filter          map[string]interface{} `json:"filter,omitempty"`
	IncludeContent  *bool                  `json:"include_content,omitempty"`
	IncludeChunks   bool                   `json:"include_chunks,omitempty"`
	Highlight       bool                   `json:"highlight,omitempty"`
	Alpha           *float64               `json:"alpha,omitempty"`
}

// DocumentSearchResult represents one matched document.
type DocumentSearchResult struct {
	ID         string                 `json:"id"`
	Score      float64                `json:"score"`
	Content    string                 `json:"content,omitempty"`
	Highlights []string               `json:"highlights,omitempty"`
	Metadata   map[string]interface{} `json:"metadata,omitempty"`
}

// CreateDocument creates a document via `POST /v1/documents`.
func (c *Client) CreateDocument(ctx context.Context, req CreateDocumentRequest) (*Document, error) {
	var doc Document
	if err := c.post(ctx, "/v1/documents", req, &doc); err != nil {
		return nil, err
	}
	return &doc, nil
}

// GetDocument fetches a document by ID.
func (c *Client) GetDocument(ctx context.Context, docID string, includeChunks bool) (*Document, error) {
	path := fmt.Sprintf("/v1/documents/%s", url.PathEscape(docID))
	if includeChunks {
		path += "?include_chunks=true"
	}
	var doc Document
	if err := c.get(ctx, path, &doc); err != nil {
		return nil, err
	}
	return &doc, nil
}

// ListDocuments lists stored documents.
func (c *Client) ListDocuments(ctx context.Context, collection string, limit, offset int) ([]Document, int, error) {
	q := url.Values{}
	if collection != "" {
		q.Set("collection", collection)
	}
	if limit > 0 {
		q.Set("limit", strconv.Itoa(limit))
	}
	if offset > 0 {
		q.Set("offset", strconv.Itoa(offset))
	}
	path := "/v1/documents"
	if enc := q.Encode(); enc != "" {
		path += "?" + enc
	}
	var resp struct {
		Documents []Document `json:"documents"`
		Total     int        `json:"total"`
	}
	if err := c.get(ctx, path, &resp); err != nil {
		return nil, 0, err
	}
	return resp.Documents, resp.Total, nil
}

// SearchDocuments searches documents via `POST /v1/documents/search`.
func (c *Client) SearchDocuments(ctx context.Context, req DocumentSearchRequest) ([]DocumentSearchResult, error) {
	if req.SearchType == "" {
		req.SearchType = "hybrid"
	}
	if req.Limit <= 0 {
		req.Limit = 10
	}
	var resp struct {
		Results []DocumentSearchResult `json:"results"`
	}
	if err := c.post(ctx, "/v1/documents/search", req, &resp); err != nil {
		return nil, err
	}
	return resp.Results, nil
}

// DeleteDocument removes a document by ID.
func (c *Client) DeleteDocument(ctx context.Context, docID string) error {
	return c.delete(ctx, fmt.Sprintf("/v1/documents/%s", url.PathEscape(docID)))
}

// ChatMessage is an OpenAI-compatible chat message.
type ChatMessage struct {
	Role    string  `json:"role"`
	Content *string `json:"content,omitempty"`
	Name    string  `json:"name,omitempty"`
}

// RagConfig enables server-side vector retrieval for `/v1/chat/completions`.
type RagConfig struct {
	VectorStores   []string `json:"vector_stores"`
	TopK           int      `json:"top_k,omitempty"`
	MinScore       *float64 `json:"min_score,omitempty"`
	IncludeSources bool     `json:"include_sources,omitempty"`
	Rerank         bool     `json:"rerank,omitempty"`
	Alpha          *float64 `json:"alpha,omitempty"`
}

// ChatCompletionRequest configures `POST /v1/chat/completions`.
type ChatCompletionRequest struct {
	Model       string        `json:"model,omitempty"`
	Messages    []ChatMessage `json:"messages"`
	MaxTokens   int           `json:"max_tokens,omitempty"`
	Temperature *float64      `json:"temperature,omitempty"`
	RAG         *RagConfig    `json:"rag,omitempty"`
	SessionID   string        `json:"session_id,omitempty"`
	Branch      string        `json:"branch,omitempty"`
}

// ChatCompletionResponse represents `/v1/chat/completions` output.
type ChatCompletionResponse struct {
	ID      string `json:"id"`
	Object  string `json:"object"`
	Created int64  `json:"created"`
	Model   string `json:"model"`
	Choices []struct {
		Index        int         `json:"index"`
		Message      ChatMessage `json:"message"`
		FinishReason *string     `json:"finish_reason,omitempty"`
	} `json:"choices"`
	Sources []VectorSearchResult `json:"sources,omitempty"`
}

// ChatCompletions invokes Nano's OpenAI-compatible chat/RAG completion endpoint.
func (c *Client) ChatCompletions(ctx context.Context, req ChatCompletionRequest) (*ChatCompletionResponse, error) {
	var resp ChatCompletionResponse
	if err := c.post(ctx, "/v1/chat/completions", req, &resp); err != nil {
		return nil, err
	}
	return &resp, nil
}

// CreateEmbeddings generates embeddings via `POST /v1/chat/embeddings`.
func (c *Client) CreateEmbeddings(ctx context.Context, input []string, model string) ([][]float32, error) {
	body := map[string]interface{}{
		"input": input,
	}
	if model != "" {
		body["model"] = model
	}
	var resp struct {
		Data []struct {
			Embedding []float32 `json:"embedding"`
			Index     int       `json:"index"`
		} `json:"data"`
	}
	if err := c.post(ctx, "/v1/chat/embeddings", body, &resp); err != nil {
		return nil, err
	}
	vecs := make([][]float32, len(resp.Data))
	for i, d := range resp.Data {
		vecs[i] = d.Embedding
	}
	return vecs, nil
}

func stripSQLMarkdownFence(s string) string {
	trimmed := strings.TrimSpace(s)
	if strings.HasPrefix(trimmed, "```") {
		lines := strings.Split(trimmed, "\n")
		if len(lines) >= 3 {
			trimmed = strings.Join(lines[1:len(lines)-1], "\n")
		}
	}
	return strings.TrimSpace(trimmed)
}

// NLQuery translates a natural language question into SQL via `/v1/chat/completions`
// using the current branch's table inventory, then executes it on `/v1/branches/:name/query`.
// (`/v1/nl/query` was removed in Nano v5.0.)
func (c *Client) NLQuery(ctx context.Context, question string) (*QueryResult, string, error) {
	tables, _ := c.ListTables(ctx)
	var tableNames []string
	for _, t := range tables {
		tableNames = append(tableNames, t.Name)
	}
	sys := "Convert the user's question into a single PostgreSQL SELECT statement using only the available tables. Return raw SQL with no markdown or explanation."
	usr := fmt.Sprintf("Available tables: %s\nQuestion: %s", strings.Join(tableNames, ", "), question)
	chatResp, err := c.ChatCompletions(ctx, ChatCompletionRequest{
		Model: "default",
		Messages: []ChatMessage{
			{Role: "system", Content: &sys},
			{Role: "user", Content: &usr},
		},
		Branch: c.branch,
	})
	if err != nil {
		return nil, "", err
	}
	if len(chatResp.Choices) == 0 || chatResp.Choices[0].Message.Content == nil {
		return nil, "", fmt.Errorf("chat completion returned empty SQL")
	}
	sqlText := stripSQLMarkdownFence(*chatResp.Choices[0].Message.Content)
	res, err := c.Query(ctx, sqlText)
	if err != nil {
		return nil, sqlText, err
	}
	return res, sqlText, nil
}

// InferredSchema represents `/v1/schema/infer` output.
type InferredSchema struct {
	TableName  string                   `json:"table_name"`
	Columns    []map[string]interface{} `json:"columns"`
	PrimaryKey []string                 `json:"primary_key,omitempty"`
	DDL        string                   `json:"ddl"`
	Confidence float64                  `json:"confidence"`
	Warnings   []string                 `json:"warnings,omitempty"`
}

// InferSchema infers SQL DDL from JSON sample rows via `POST /v1/schema/infer`.
func (c *Client) InferSchema(ctx context.Context, tableName string, samples []map[string]interface{}) (*InferredSchema, error) {
	body := map[string]interface{}{
		"samples": samples,
	}
	if tableName != "" {
		body["table_name"] = tableName
	}
	var out InferredSchema
	if err := c.post(ctx, "/v1/schema/infer", body, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// CompareSchema compares two branch names or DDL strings via `POST /v1/schema/compare`.
func (c *Client) CompareSchema(ctx context.Context, source, target string, generateMigration bool) (map[string]interface{}, error) {
	var out map[string]interface{}
	err := c.post(ctx, "/v1/schema/compare", map[string]interface{}{
		"source":             source,
		"target":             target,
		"generate_migration": generateMigration,
	}, &out)
	return out, err
}

// ValidateSchema validates DDL via `POST /v1/schema/validate`.
func (c *Client) ValidateSchema(ctx context.Context, ddl string) (map[string]interface{}, error) {
	var out map[string]interface{}
	err := c.post(ctx, "/v1/schema/validate", map[string]interface{}{
		"ddl": ddl,
	}, &out)
	return out, err
}

// RunningQueryInfo describes an active query on the server.
type RunningQueryInfo struct {
	QueryID       uint64  `json:"query_id"`
	SQL           string  `json:"sql"`
	SessionID     *uint64 `json:"session_id,omitempty"`
	UserName      string  `json:"user_name"`
	Database      string  `json:"database"`
	State         string  `json:"state"`
	StartedAt     string  `json:"started_at"`
	ElapsedMs     uint64  `json:"elapsed_ms"`
	RowsProcessed uint64  `json:"rows_processed"`
	Cancellable   bool    `json:"cancellable"`
}

// ListRunningQueries lists active queries via `GET /v1/queries`.
func (c *Client) ListRunningQueries(ctx context.Context) ([]RunningQueryInfo, error) {
	var resp struct {
		Queries []RunningQueryInfo `json:"queries"`
	}
	if err := c.get(ctx, "/v1/queries", &resp); err != nil {
		return nil, err
	}
	return resp.Queries, nil
}

// CancelQuery cancels a running query by ID via `POST /v1/queries/:id/cancel`.
func (c *Client) CancelQuery(ctx context.Context, queryID uint64, reason string) (bool, error) {
	body := map[string]interface{}{}
	if reason != "" {
		body["reason"] = reason
	}
	var resp struct {
		Cancelled bool `json:"cancelled"`
	}
	if err := c.post(ctx, fmt.Sprintf("/v1/queries/%d/cancel", queryID), body, &resp); err != nil {
		return false, err
	}
	return resp.Cancelled, nil
}

// NodeIdentity describes cluster/shard identity returned by Nano v5 `/health` and `/ready`.
type NodeIdentity struct {
	ClusterID       string   `json:"cluster_id"`
	ShardID         string   `json:"shard_id"`
	NodeID          string   `json:"node_id"`
	Role            string   `json:"role"`
	AuthorityEpoch  uint64   `json:"authority_epoch"`
	Writable        bool     `json:"writable"`
	CommitPosition  uint64   `json:"commit_position"`
	ShardMapVersion uint64   `json:"shard_map_version"`
	Capabilities    []string `json:"capabilities"`
}

// HealthStatus represents `/health` response.
type HealthStatus struct {
	Status   string        `json:"status"`
	Identity *NodeIdentity `json:"identity,omitempty"`
}

// ReadyStatus represents `/ready` response.
type ReadyStatus struct {
	Ready    bool          `json:"ready"`
	Reason   string        `json:"reason,omitempty"`
	Role     string        `json:"role,omitempty"`
	Identity *NodeIdentity `json:"identity,omitempty"`
}

// VersionInfo represents `/version` response.
type VersionInfo struct {
	Name       string `json:"name"`
	Version    string `json:"version"`
	APIVersion string `json:"api_version"`
}

// Health checks the server health (`GET /health`).
func (c *Client) Health(ctx context.Context) error {
	return c.get(ctx, "/health", nil)
}

// HealthDetails returns the decoded `/health` payload including shard `identity`.
func (c *Client) HealthDetails(ctx context.Context) (*HealthStatus, error) {
	var out HealthStatus
	if err := c.get(ctx, "/health", &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// Ready returns the `/ready` status.
func (c *Client) Ready(ctx context.Context) (*ReadyStatus, error) {
	var out ReadyStatus
	if err := c.get(ctx, "/ready", &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// Version returns server version metadata (`GET /version`).
func (c *Client) Version(ctx context.Context) (*VersionInfo, error) {
	var out VersionInfo
	if err := c.get(ctx, "/version", &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// HTTP helpers

func (c *Client) get(ctx context.Context, path string, result interface{}) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+path, nil)
	if err != nil {
		return err
	}
	return c.do(req, result)
}

func (c *Client) post(ctx context.Context, path string, body, result interface{}) error {
	jsonBody, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+path, bytes.NewReader(jsonBody))
	if err != nil {
		return err
	}
	return c.do(req, result)
}

func (c *Client) put(ctx context.Context, path string, body, result interface{}) error {
	jsonBody, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, c.baseURL+path, bytes.NewReader(jsonBody))
	if err != nil {
		return err
	}
	return c.do(req, result)
}

func (c *Client) patch(ctx context.Context, path string, body, result interface{}) error {
	jsonBody, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPatch, c.baseURL+path, bytes.NewReader(jsonBody))
	if err != nil {
		return err
	}
	return c.do(req, result)
}

func (c *Client) delete(ctx context.Context, path string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, c.baseURL+path, nil)
	if err != nil {
		return err
	}
	return c.do(req, nil)
}

func (c *Client) deleteWithBody(ctx context.Context, path string, body, result interface{}) error {
	jsonBody, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, c.baseURL+path, bytes.NewReader(jsonBody))
	if err != nil {
		return err
	}
	return c.do(req, result)
}

func (c *Client) applyHeaders(req *http.Request) {
	if req.Header.Get("Content-Type") == "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if req.Header.Get("Accept") == "" {
		req.Header.Set("Accept", "application/json")
	}
	if c.apiKey != "" {
		req.Header.Set("X-API-Key", c.apiKey)
	}
	if c.basicUser != "" || c.basicPass != "" {
		creds := base64.StdEncoding.EncodeToString([]byte(c.basicUser + ":" + c.basicPass))
		if c.bearerToken != "" {
			req.Header.Set("X-HeliosDB-Authorization", "Basic "+creds)
			req.Header.Set("Authorization", "Bearer "+c.bearerToken)
		} else {
			req.Header.Set("Authorization", "Basic "+creds)
		}
	} else if c.bearerToken != "" {
		req.Header.Set("Authorization", "Bearer "+c.bearerToken)
	}
	for k, v := range c.extraHeaders {
		req.Header.Set(k, v)
	}
}

func (c *Client) doRaw(req *http.Request) ([]byte, error) {
	c.applyHeaders(req)

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, parseAPIError(resp.StatusCode, body)
	}
	return body, nil
}

func (c *Client) do(req *http.Request, result interface{}) error {
	raw, err := c.doRaw(req)
	if err != nil {
		return err
	}
	if result != nil && len(bytes.TrimSpace(raw)) > 0 {
		return json.Unmarshal(raw, result)
	}
	return nil
}

func parseAPIError(status int, body []byte) *APIError {
	apiErr := &APIError{
		StatusCode: status,
		Message:    strings.TrimSpace(string(body)),
	}
	var env struct {
		Error interface{} `json:"error"`
	}
	if json.Unmarshal(body, &env) == nil && env.Error != nil {
		switch e := env.Error.(type) {
		case string:
			apiErr.Message = e
		case map[string]interface{}:
			if code, ok := e["code"].(string); ok {
				apiErr.Code = code
			}
			if msg, ok := e["message"].(string); ok {
				apiErr.Message = msg
			}
		}
	}
	return apiErr
}

// APIError represents an API error returned by HeliosDB.
type APIError struct {
	StatusCode int
	Code       string
	Message    string
}

func (e *APIError) Error() string {
	if e.Code != "" {
		return fmt.Sprintf("API error %d (%s): %s", e.StatusCode, e.Code, e.Message)
	}
	return fmt.Sprintf("API error %d: %s", e.StatusCode, e.Message)
}
