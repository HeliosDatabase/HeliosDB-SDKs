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
	"sort"
	"strings"
	"sync"
	"time"
)

// ProxySQLClient speaks HeliosDB-Proxy's serverless HTTP SQL gateway (`:9093`, `POST /sql`)
// with automatic causal Read-Your-Writes (`X-Helios-Resume-Token` / `X-Helios-Commit-LSN`).
type ProxySQLClient struct {
	baseURL      string
	apiKey       string
	bearerToken  string
	basicUser    string
	basicPass    string
	tenantHeader string
	tenantID     string
	role         string
	arrayMode    bool
	httpClient   *http.Client

	mu          sync.RWMutex
	resumeToken string
	minLSN      string
	lastCache   string
}

// ProxyOption configures ProxySQLClient.
type ProxyOption func(*ProxySQLClient)

func WithProxyAPIKey(key string) ProxyOption {
	return func(p *ProxySQLClient) { p.apiKey = key }
}

func WithProxyBearerToken(token string) ProxyOption {
	return func(p *ProxySQLClient) { p.bearerToken = token }
}

func WithProxyBasicAuth(user, pass string) ProxyOption {
	return func(p *ProxySQLClient) {
		p.basicUser = user
		p.basicPass = pass
	}
}

func WithProxyTenant(tenantID string) ProxyOption {
	return func(p *ProxySQLClient) { p.tenantID = tenantID }
}

func WithProxyTenantHeader(headerName string) ProxyOption {
	return func(p *ProxySQLClient) {
		if headerName != "" {
			p.tenantHeader = headerName
		}
	}
}

func WithProxyRole(role string) ProxyOption {
	return func(p *ProxySQLClient) { p.role = role }
}

func WithProxyArrayMode(enabled bool) ProxyOption {
	return func(p *ProxySQLClient) { p.arrayMode = enabled }
}

func WithProxyHTTPClient(client *http.Client) ProxyOption {
	return func(p *ProxySQLClient) { p.httpClient = client }
}

// NewProxySQLClient creates a client for HeliosProxy's HTTP SQL gateway (`http://127.0.0.1:9093`).
func NewProxySQLClient(baseURL string, opts ...ProxyOption) (*ProxySQLClient, error) {
	if _, err := url.Parse(baseURL); err != nil {
		return nil, fmt.Errorf("invalid proxy URL: %w", err)
	}
	c := &ProxySQLClient{
		baseURL:      strings.TrimRight(baseURL, "/"),
		tenantHeader: "X-Tenant-Id",
		httpClient:   &http.Client{Timeout: 30 * time.Second},
	}
	for _, opt := range opts {
		opt(c)
	}
	return c, nil
}

// ProxySQLField describes a field in Proxy `POST /sql` responses.
type ProxySQLField struct {
	Name       string `json:"name"`
	DataTypeID uint32 `json:"dataTypeID"`
}

// ProxySQLResult represents Proxy `POST /sql` output plus causal/cache headers.
type ProxySQLResult struct {
	Command     string          `json:"command"`
	RowCount    int             `json:"rowCount"`
	Rows        json.RawMessage `json:"rows"`
	Fields      []ProxySQLField `json:"fields"`
	CacheStatus string          `json:"-"`
	CommitLSN   string          `json:"-"`
	ResumeToken string          `json:"-"`
}

// ResumeToken returns the latest causal ResumeToken tracked by this client.
func (p *ProxySQLClient) ResumeToken() string {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return p.resumeToken
}

// SetResumeToken pins an explicit cross-proxy `ht1....` ResumeToken.
func (p *ProxySQLClient) SetResumeToken(token string) {
	p.mu.Lock()
	p.resumeToken = token
	p.mu.Unlock()
}

// MinLSN returns the latest Commit-LSN watermark tracked by this client.
func (p *ProxySQLClient) MinLSN() string {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return p.minLSN
}

// LastCacheStatus returns the last `X-Helios-Cache` header (`hit`, `miss`, `bypass`).
func (p *ProxySQLClient) LastCacheStatus() string {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return p.lastCache
}

func (p *ProxySQLClient) applyProxyHeaders(req *http.Request) {
	req.Header.Set("Content-Type", "application/json")
	if p.bearerToken != "" {
		req.Header.Set("Authorization", "Bearer "+p.bearerToken)
	} else if p.apiKey != "" {
		req.Header.Set("X-API-Key", p.apiKey)
	} else if p.basicUser != "" || p.basicPass != "" {
		creds := base64.StdEncoding.EncodeToString([]byte(p.basicUser + ":" + p.basicPass))
		req.Header.Set("Authorization", "Basic "+creds)
	}
	if p.role != "" {
		req.Header.Set("X-Helios-Role", p.role)
	}
	if p.tenantID != "" {
		req.Header.Set(p.tenantHeader, p.tenantID)
	}
	if p.arrayMode {
		req.Header.Set("Neon-Array-Mode", "true")
	}
	p.mu.RLock()
	if p.resumeToken != "" {
		req.Header.Set("X-Helios-Resume-Token", p.resumeToken)
	} else if p.minLSN != "" {
		req.Header.Set("X-Helios-Min-LSN", p.minLSN)
	}
	p.mu.RUnlock()
}

func (p *ProxySQLClient) captureCausalHeaders(resp *http.Response) (cache, lsn, token string) {
	cache = resp.Header.Get("X-Helios-Cache")
	lsn = resp.Header.Get("X-Helios-Commit-LSN")
	token = resp.Header.Get("X-Helios-Resume-Token")
	p.mu.Lock()
	if cache != "" {
		p.lastCache = cache
	}
	if lsn != "" {
		p.minLSN = lsn
	}
	if token != "" {
		p.resumeToken = token
	}
	p.mu.Unlock()
	return cache, lsn, token
}

// Query executes SQL against HeliosProxy's `POST /sql` gateway (passing raw JSON params).
func (p *ProxySQLClient) Query(ctx context.Context, sql string, params ...interface{}) (*ProxySQLResult, error) {
	body := map[string]interface{}{
		"query": sql,
	}
	if len(params) > 0 {
		body["params"] = params
	}
	rawBody, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.baseURL+"/sql", bytes.NewReader(rawBody))
	if err != nil {
		return nil, err
	}
	p.applyProxyHeaders(req)

	resp, err := p.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	cache, lsn, token := p.captureCausalHeaders(resp)
	if resp.StatusCode >= 400 {
		return nil, parseAPIError(resp.StatusCode, data)
	}
	var out ProxySQLResult
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, err
	}
	out.CacheStatus = cache
	out.CommitLSN = lsn
	out.ResumeToken = token
	return &out, nil
}

// GraphQLExecute executes a GraphQL request against Proxy's `[graphql_gateway]` (`:9091`).
func (p *ProxySQLClient) GraphQLExecute(ctx context.Context, graphqlURL, query string, variables map[string]interface{}, operationName string) (map[string]interface{}, error) {
	body := map[string]interface{}{"query": query}
	if variables != nil {
		body["variables"] = variables
	}
	if operationName != "" {
		body["operationName"] = operationName
	}
	rawBody, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	target := strings.TrimRight(graphqlURL, "/") + "/graphql"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, target, bytes.NewReader(rawBody))
	if err != nil {
		return nil, err
	}
	p.applyProxyHeaders(req)

	resp, err := p.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	p.captureCausalHeaders(resp)
	if resp.StatusCode >= 400 {
		return nil, parseAPIError(resp.StatusCode, data)
	}
	var out map[string]interface{}
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// GraphQLSDL fetches SDL schema text from Proxy's `GET /sdl`.
func (p *ProxySQLClient) GraphQLSDL(ctx context.Context, graphqlURL string) (string, error) {
	target := strings.TrimRight(graphqlURL, "/") + "/sdl"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return "", err
	}
	p.applyProxyHeaders(req)
	resp, err := p.httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", err
	}
	if resp.StatusCode >= 400 {
		return "", parseAPIError(resp.StatusCode, data)
	}
	return string(data), nil
}

// ProxyAdminClient wraps HeliosProxy's `:9090` live control-plane endpoints.
type ProxyAdminClient struct {
	baseURL    string
	adminToken string
	httpClient *http.Client
}

// NewProxyAdminClient creates a client for HeliosProxy's admin API (`http://127.0.0.1:9090`).
func NewProxyAdminClient(baseURL, adminToken string) *ProxyAdminClient {
	return &ProxyAdminClient{
		baseURL:    strings.TrimRight(baseURL, "/"),
		adminToken: adminToken,
		httpClient: &http.Client{Timeout: 30 * time.Second},
	}
}

func (a *ProxyAdminClient) callJSON(ctx context.Context, method, path string, body, target interface{}) error {
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		r = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, a.baseURL+path, r)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if a.adminToken != "" {
		req.Header.Set("Authorization", "Bearer "+a.adminToken)
	}
	resp, err := a.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return err
	}
	if resp.StatusCode >= 400 {
		return parseAPIError(resp.StatusCode, data)
	}
	if target != nil && len(bytes.TrimSpace(data)) > 0 {
		return json.Unmarshal(data, target)
	}
	return nil
}

func (a *ProxyAdminClient) Stats(ctx context.Context) (map[string]interface{}, error) {
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodGet, "/api/stats", nil, &out)
}

func (a *ProxyAdminClient) DBVitals(ctx context.Context) (map[string]interface{}, error) {
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodGet, "/api/db/vitals", nil, &out)
}

func (a *ProxyAdminClient) Topology(ctx context.Context) (map[string]interface{}, error) {
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodGet, "/topology", nil, &out)
}

func (a *ProxyAdminClient) ExplainRoute(ctx context.Context, reqBody map[string]interface{}) (map[string]interface{}, error) {
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodPost, "/api/route/explain", reqBody, &out)
}

func (a *ProxyAdminClient) GetTune(ctx context.Context) (map[string]interface{}, error) {
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodGet, "/api/admin/tune", nil, &out)
}

func (a *ProxyAdminClient) ApplyTune(ctx context.Context, patch map[string]interface{}) (map[string]interface{}, error) {
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodPost, "/api/admin/tune", patch, &out)
}

func (a *ProxyAdminClient) UndoTune(ctx context.Context) (map[string]interface{}, error) {
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodPost, "/api/admin/tune/undo", map[string]interface{}{}, &out)
}

func (a *ProxyAdminClient) Drain(ctx context.Context) (map[string]interface{}, error) {
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodPost, "/api/admin/drain", map[string]interface{}{}, &out)
}

func (a *ProxyAdminClient) Undrain(ctx context.Context) (map[string]interface{}, error) {
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodPost, "/api/admin/undrain", map[string]interface{}{}, &out)
}

func (a *ProxyAdminClient) Reload(ctx context.Context) (map[string]interface{}, error) {
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodPost, "/api/admin/reload", map[string]interface{}{}, &out)
}

func (a *ProxyAdminClient) ListBranches(ctx context.Context) (map[string]interface{}, error) {
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodGet, "/api/branch", nil, &out)
}

func (a *ProxyAdminClient) CreateBranch(ctx context.Context, name, base string) (map[string]interface{}, error) {
	body := map[string]interface{}{"name": name}
	if base != "" {
		body["base"] = base
	}
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodPost, "/api/branch", body, &out)
}

func (a *ProxyAdminClient) DeleteBranch(ctx context.Context, name string) (map[string]interface{}, error) {
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodDelete, "/api/branch?name="+url.QueryEscape(name), nil, &out)
}

func (a *ProxyAdminClient) ShardingStatus(ctx context.Context) (map[string]interface{}, error) {
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodGet, "/api/sharding/status", nil, &out)
}

func (a *ProxyAdminClient) ShardingSkew(ctx context.Context) (map[string]interface{}, error) {
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodGet, "/api/sharding/skew", nil, &out)
}

func (a *ProxyAdminClient) ShardingAdvisor(ctx context.Context) (map[string]interface{}, error) {
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodGet, "/api/sharding/advisor", nil, &out)
}

func (a *ProxyAdminClient) PushShardMap(ctx context.Context, payload map[string]interface{}) (map[string]interface{}, error) {
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodPost, "/api/sharding/map", payload, &out)
}

func (a *ProxyAdminClient) ShardingWhatIf(ctx context.Context, payload map[string]interface{}) (map[string]interface{}, error) {
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodPost, "/api/sharding/what_if", payload, &out)
}

func (a *ProxyAdminClient) Switchover(ctx context.Context, action, scope string) (map[string]interface{}, error) {
	body := map[string]interface{}{"action": action}
	if scope != "" {
		body["scope"] = scope
	}
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodPost, "/api/switchover", body, &out)
}

func (a *ProxyAdminClient) CacheHeatmap(ctx context.Context) (map[string]interface{}, error) {
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodGet, "/api/cache/heatmap", nil, &out)
}

func (a *ProxyAdminClient) CacheInvalidate(ctx context.Context, payload map[string]interface{}) (map[string]interface{}, error) {
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodPost, "/api/cache/invalidate", payload, &out)
}

func (a *ProxyAdminClient) CacheFlush(ctx context.Context) (map[string]interface{}, error) {
	var out map[string]interface{}
	return out, a.callJSON(ctx, http.MethodPost, "/api/cache/flush", map[string]interface{}{}, &out)
}

// ProxyDSNConfig constructs a PG-wire connection string with HeliosProxy startup options.
type ProxyDSNConfig struct {
	Host        string
	Port        int
	User        string
	Password    string
	Database    string
	Branch      string
	SSLMode     string
	Tenant      string
	MinLSN      string
	ResumeToken string
	Priority    string
	AgentID     string
	ModelID     string
}

// BuildProxyDSN formats a libpq URI supporting `<db>@<branch>` and `options=-c helios.*=...`.
func BuildProxyDSN(cfg ProxyDSNConfig) string {
	host := cfg.Host
	if host == "" {
		host = "127.0.0.1"
	}
	port := cfg.Port
	if port == 0 {
		port = 6432
	}
	db := cfg.Database
	if db == "" {
		db = "postgres"
	}
	if cfg.Branch != "" && !strings.Contains(db, "@") {
		db = db + "@" + cfg.Branch
	}

	u := &url.URL{
		Scheme: "postgres",
		Host:   fmt.Sprintf("%s:%d", host, port),
		Path:   "/" + db,
	}
	if cfg.User != "" {
		if cfg.Password != "" {
			u.User = url.UserPassword(cfg.User, cfg.Password)
		} else {
			u.User = url.User(cfg.User)
		}
	}
	q := url.Values{}
	if cfg.SSLMode != "" {
		q.Set("sslmode", cfg.SSLMode)
	}
	var opts []string
	addOpt := func(k, v string) {
		if v != "" {
			opts = append(opts, "-c "+k+"="+v)
		}
	}
	addOpt("helios.tenant", cfg.Tenant)
	addOpt("helios.min_lsn", cfg.MinLSN)
	addOpt("helios.resume_token", cfg.ResumeToken)
	addOpt("helios.priority", cfg.Priority)
	addOpt("helios.agent_id", cfg.AgentID)
	addOpt("helios.model_id", cfg.ModelID)
	if len(opts) > 0 {
		q.Set("options", strings.Join(opts, " "))
	}
	u.RawQuery = q.Encode()
	return u.String()
}

// HintBuilder constructs `/*helios:...*/` routing/caching SQL comment hints.
type HintBuilder struct {
	kv map[string]string
}

func NewHintBuilder() *HintBuilder {
	return &HintBuilder{kv: make(map[string]string)}
}

func (h *HintBuilder) Set(key, value string) *HintBuilder { h.kv[key] = value; return h }
func (h *HintBuilder) Route(target string) *HintBuilder    { return h.Set("route", target) }
func (h *HintBuilder) Cache(mode string) *HintBuilder      { return h.Set("cache", mode) }
func (h *HintBuilder) Shard(id string) *HintBuilder        { return h.Set("shard", id) }
func (h *HintBuilder) Branch(name string) *HintBuilder     { return h.Set("branch", name) }
func (h *HintBuilder) MinLSN(lsn string) *HintBuilder      { return h.Set("min_lsn", lsn) }
func (h *HintBuilder) ResumeToken(t string) *HintBuilder   { return h.Set("resume_token", t) }
func (h *HintBuilder) Priority(p string) *HintBuilder      { return h.Set("priority", p) }

// Apply prepends the formatted `/*helios:...*/` comment to SQL.
func (h *HintBuilder) Apply(sql string) string {
	if len(h.kv) == 0 {
		return sql
	}
	keys := make([]string, 0, len(h.kv))
	for k := range h.kv {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, k+"="+h.kv[k])
	}
	return fmt.Sprintf("/*helios:%s*/ %s", strings.Join(parts, ","), sql)
}

func SetTenantSQL(tenant string, local bool) string {
	scope := ""
	if local {
		scope = "LOCAL "
	}
	return fmt.Sprintf("SET %shelios.tenant = %s", scope, QuoteSQLLiteral(tenant))
}

func ShowResumeTokenSQL() string { return "SHOW helios.resume_token" }

func SetResumeTokenSQL(token string, local bool) string {
	scope := ""
	if local {
		scope = "LOCAL "
	}
	return fmt.Sprintf("SET %shelios.resume_token = %s", scope, QuoteSQLLiteral(token))
}

func ExplainHeliosSQL(sql string) string { return "EXPLAIN (HELIOS, FORMAT JSON) " + sql }
func ExplainShardSQL(sql string) string  { return "EXPLAIN SHARD " + sql }
