package heliosdb

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

var validRestIdentRe = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

func validateRestIdent(name string) error {
	if !validRestIdentRe.MatchString(name) || len(name) > 128 {
		return fmt.Errorf("invalid REST identifier %q: must match ^[A-Za-z_][A-Za-z0-9_]*$", name)
	}
	return nil
}

// RestQueryBuilder provides PostgREST-compatible CRUD on Nano `/rest/v1/:table`.
type RestQueryBuilder struct {
	client  *Client
	table   string
	select_ string
	filters [][2]string
	order   string
	limit   *int
	offset  *int
}

// From creates a PostgREST query builder targeting `/rest/v1/:table`.
func (c *Client) From(table string) *RestQueryBuilder {
	return &RestQueryBuilder{
		client:  c,
		table:   table,
		select_: "*",
	}
}

func (q *RestQueryBuilder) Select(cols string) *RestQueryBuilder {
	if cols != "" {
		q.select_ = cols
	}
	return q
}

func (q *RestQueryBuilder) Eq(col string, val interface{}) *RestQueryBuilder {
	q.filters = append(q.filters, [2]string{col, fmt.Sprintf("eq.%v", val)})
	return q
}

func (q *RestQueryBuilder) Neq(col string, val interface{}) *RestQueryBuilder {
	q.filters = append(q.filters, [2]string{col, fmt.Sprintf("neq.%v", val)})
	return q
}

func (q *RestQueryBuilder) Gt(col string, val interface{}) *RestQueryBuilder {
	q.filters = append(q.filters, [2]string{col, fmt.Sprintf("gt.%v", val)})
	return q
}

func (q *RestQueryBuilder) Gte(col string, val interface{}) *RestQueryBuilder {
	q.filters = append(q.filters, [2]string{col, fmt.Sprintf("gte.%v", val)})
	return q
}

func (q *RestQueryBuilder) Lt(col string, val interface{}) *RestQueryBuilder {
	q.filters = append(q.filters, [2]string{col, fmt.Sprintf("lt.%v", val)})
	return q
}

func (q *RestQueryBuilder) Lte(col string, val interface{}) *RestQueryBuilder {
	q.filters = append(q.filters, [2]string{col, fmt.Sprintf("lte.%v", val)})
	return q
}

func (q *RestQueryBuilder) Like(col, pattern string) *RestQueryBuilder {
	q.filters = append(q.filters, [2]string{col, "like." + pattern})
	return q
}

func (q *RestQueryBuilder) ILike(col, pattern string) *RestQueryBuilder {
	q.filters = append(q.filters, [2]string{col, "ilike." + pattern})
	return q
}

func (q *RestQueryBuilder) In(col string, vals []interface{}) *RestQueryBuilder {
	parts := make([]string, len(vals))
	for i, v := range vals {
		parts[i] = fmt.Sprintf("%v", v)
	}
	q.filters = append(q.filters, [2]string{col, "in.(" + strings.Join(parts, ",") + ")"})
	return q
}

func (q *RestQueryBuilder) Is(col, val string) *RestQueryBuilder {
	q.filters = append(q.filters, [2]string{col, "is." + val})
	return q
}

func (q *RestQueryBuilder) Order(col string, ascending bool) *RestQueryBuilder {
	dir := "desc"
	if ascending {
		dir = "asc"
	}
	q.order = col + "." + dir
	return q
}

func (q *RestQueryBuilder) Limit(n int) *RestQueryBuilder {
	q.limit = &n
	return q
}

func (q *RestQueryBuilder) Offset(n int) *RestQueryBuilder {
	q.offset = &n
	return q
}

func (q *RestQueryBuilder) buildPath(includeSelect bool) (string, error) {
	if err := validateRestIdent(q.table); err != nil {
		return "", err
	}
	params := url.Values{}
	if includeSelect && q.select_ != "" {
		params.Set("select", q.select_)
	}
	for _, f := range q.filters {
		params.Set(f[0], f[1])
	}
	if q.order != "" {
		params.Set("order", q.order)
	}
	if q.limit != nil {
		params.Set("limit", strconv.Itoa(*q.limit))
	}
	if q.offset != nil {
		params.Set("offset", strconv.Itoa(*q.offset))
	}
	path := "/rest/v1/" + url.PathEscape(q.table)
	if enc := params.Encode(); enc != "" {
		path += "?" + enc
	}
	return path, nil
}

// Get executes `GET /rest/v1/:table`.
func (q *RestQueryBuilder) Get(ctx context.Context) ([]map[string]interface{}, error) {
	path, err := q.buildPath(true)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, q.client.baseURL+path, nil)
	if err != nil {
		return nil, err
	}
	if q.client.apiKey != "" {
		req.Header.Set("apikey", q.client.apiKey)
	}
	var rows []map[string]interface{}
	if err := q.client.do(req, &rows); err != nil {
		return nil, err
	}
	return rows, nil
}

// RestMutationResult represents `POST|PATCH|DELETE /rest/v1/:table` response.
type RestMutationResult struct {
	Message string `json:"message"`
	Count   int    `json:"count"`
}

// Insert executes `POST /rest/v1/:table` with a single row object or slice of row objects.
func (q *RestQueryBuilder) Insert(ctx context.Context, rows interface{}) (*RestMutationResult, error) {
	if err := validateRestIdent(q.table); err != nil {
		return nil, err
	}
	var res RestMutationResult
	if err := q.client.post(ctx, "/rest/v1/"+url.PathEscape(q.table), rows, &res); err != nil {
		return nil, err
	}
	return &res, nil
}

// Update executes `PATCH /rest/v1/:table` using configured filters.
func (q *RestQueryBuilder) Update(ctx context.Context, values map[string]interface{}) (*RestMutationResult, error) {
	path, err := q.buildPath(false)
	if err != nil {
		return nil, err
	}
	var res RestMutationResult
	if err := q.client.patch(ctx, path, values, &res); err != nil {
		return nil, err
	}
	return &res, nil
}

// Delete executes `DELETE /rest/v1/:table` using configured filters.
func (q *RestQueryBuilder) Delete(ctx context.Context) (*RestMutationResult, error) {
	path, err := q.buildPath(false)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, q.client.baseURL+path, nil)
	if err != nil {
		return nil, err
	}
	var res RestMutationResult
	if err := q.client.do(req, &res); err != nil {
		return nil, err
	}
	return &res, nil
}

// RPC invokes `/rest/v1/rpc/:function` (GET when readOnly is true, else POST).
func (c *Client) RPC(ctx context.Context, function string, args map[string]interface{}, readOnly bool, result interface{}) error {
	if err := validateRestIdent(function); err != nil {
		return err
	}
	base := "/rest/v1/rpc/" + url.PathEscape(function)
	if readOnly {
		q := url.Values{}
		for k, v := range args {
			q.Set(k, fmt.Sprintf("%v", v))
		}
		if enc := q.Encode(); enc != "" {
			base += "?" + enc
		}
		return c.get(ctx, base, result)
	}
	if args == nil {
		args = map[string]interface{}{}
	}
	return c.post(ctx, base, args, result)
}

// AuthUser represents `/auth/v1` user payload.
type AuthUser struct {
	ID        string `json:"id"`
	Email     string `json:"email"`
	Role      string `json:"role"`
	CreatedAt string `json:"created_at"`
}

// AuthSession represents `/auth/v1/{signup,token,refresh,callback}` response.
type AuthSession struct {
	AccessToken  string   `json:"access_token"`
	RefreshToken string   `json:"refresh_token"`
	ExpiresIn    int64    `json:"expires_in"`
	User         AuthUser `json:"user"`
}

// AuthClient wraps Nano's `/auth/v1/*` BaaS endpoints.
type AuthClient struct {
	client *Client
}

// Auth returns the `/auth/v1` client sharing this client's configuration.
func (c *Client) Auth() *AuthClient {
	return &AuthClient{client: c}
}

func (a *AuthClient) SignUp(ctx context.Context, email, password string) (*AuthSession, error) {
	var sess AuthSession
	err := a.client.post(ctx, "/auth/v1/signup", map[string]string{
		"email":    email,
		"password": password,
	}, &sess)
	if err != nil {
		return nil, err
	}
	return &sess, nil
}

func (a *AuthClient) SignIn(ctx context.Context, email, password string) (*AuthSession, error) {
	var sess AuthSession
	err := a.client.post(ctx, "/auth/v1/token", map[string]string{
		"email":    email,
		"password": password,
	}, &sess)
	if err != nil {
		return nil, err
	}
	return &sess, nil
}

func (a *AuthClient) RefreshSession(ctx context.Context, refreshToken string) (*AuthSession, error) {
	var sess AuthSession
	err := a.client.post(ctx, "/auth/v1/refresh", map[string]string{
		"refresh_token": refreshToken,
	}, &sess)
	if err != nil {
		return nil, err
	}
	return &sess, nil
}

func (a *AuthClient) SignOut(ctx context.Context, refreshToken string) error {
	return a.client.post(ctx, "/auth/v1/logout", map[string]string{
		"refresh_token": refreshToken,
	}, nil)
}

func (a *AuthClient) GetUser(ctx context.Context, accessToken string) (*AuthUser, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, a.client.baseURL+"/auth/v1/user", nil)
	if err != nil {
		return nil, err
	}
	a.client.applyHeaders(req)
	req.Header.Set("Authorization", "Bearer "+accessToken)
	var user AuthUser
	if err := a.client.do(req, &user); err != nil {
		return nil, err
	}
	return &user, nil
}

// OAuthAuthorizeURL builds `/auth/v1/authorize?provider=...`.
func (a *AuthClient) OAuthAuthorizeURL(provider string) string {
	return a.client.baseURL + "/auth/v1/authorize?provider=" + url.QueryEscape(provider)
}

// QuoteSQLIdent double-quotes a PostgreSQL identifier safely.
func QuoteSQLIdent(ident string) string {
	return `"` + strings.ReplaceAll(ident, `"`, `""`) + `"`
}

// QuoteSQLLiteral single-quotes a SQL string literal safely.
func QuoteSQLLiteral(s string) string {
	return `'` + strings.ReplaceAll(s, `'`, `''`) + `'`
}

// HybridSearchSQL builds a Nano v5 `hybrid_search(...)` SQL query.
func HybridSearchSQL(table, textCol, vecCol, queryText, queryVecExpr string, k int, fusion string, alphaOrRrfK *float64) string {
	if fusion == "" {
		fusion = "rrf"
	}
	args := []string{
		QuoteSQLLiteral(table),
		QuoteSQLLiteral(textCol),
		QuoteSQLLiteral(vecCol),
		QuoteSQLLiteral(queryText),
		queryVecExpr,
		strconv.Itoa(k),
		QuoteSQLLiteral(fusion),
	}
	if alphaOrRrfK != nil {
		args = append(args, strconv.FormatFloat(*alphaOrRrfK, 'f', -1, 64))
	}
	return fmt.Sprintf("SELECT id, score, vector_rank, text_rank FROM hybrid_search(%s)", strings.Join(args, ", "))
}

// GraphNeighborsSQL builds a Nano v5 `graph_neighbors(...)` SQL query.
func GraphNeighborsSQL(edgeTable, srcCol, dstCol, startID, direction string) string {
	if direction == "" {
		direction = "out"
	}
	return fmt.Sprintf(
		"SELECT neighbor_id, direction, edge_row_id FROM graph_neighbors(%s, %s, %s, %s, %s)",
		QuoteSQLLiteral(edgeTable), QuoteSQLLiteral(srcCol), QuoteSQLLiteral(dstCol), QuoteSQLLiteral(startID), QuoteSQLLiteral(direction),
	)
}

// GraphBFSSQL builds a Nano v5 `graph_bfs(...)` SQL query.
func GraphBFSSQL(edgeTable, srcCol, dstCol, startID string, maxDepth int, direction string) string {
	if direction == "" {
		direction = "out"
	}
	return fmt.Sprintf(
		"SELECT node_id, depth, parent_id, path FROM graph_bfs(%s, %s, %s, %s, %d, %s)",
		QuoteSQLLiteral(edgeTable), QuoteSQLLiteral(srcCol), QuoteSQLLiteral(dstCol), QuoteSQLLiteral(startID), maxDepth, QuoteSQLLiteral(direction),
	)
}

// PipeSQLQuery constructs a Nano v5 Pipe SQL query (`FROM <table> |> ...`).
func PipeSQLQuery(table string, stages ...string) string {
	if len(stages) == 0 {
		return "FROM " + table
	}
	return "FROM " + table + " |> " + strings.Join(stages, " |> ")
}
