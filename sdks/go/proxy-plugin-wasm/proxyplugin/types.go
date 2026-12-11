package proxyplugin

import (
	"encoding/json"
	"strings"
)

// HookContext mirrors HeliosProxy's `plugins::HookContext`, including v3.2 zero-trust identity
// and routing enrichments in Attributes.
type HookContext struct {
	RequestID  string            `json:"request_id"`
	ClientID   *string           `json:"client_id,omitempty"`
	Identity   *string           `json:"identity,omitempty"`
	Database   *string           `json:"database,omitempty"`
	Branch     *string           `json:"branch,omitempty"`
	Attributes map[string]string `json:"attributes,omitempty"`
}

func (h HookContext) attr(key string) string {
	if h.Attributes == nil {
		return ""
	}
	return h.Attributes[key]
}

func (h HookContext) UserID() string     { return h.attr("identity.user_id") }
func (h HookContext) Username() string   { return h.attr("identity.username") }
func (h HookContext) TenantID() string   { return h.attr("tenant_id") }
func (h HookContext) VectorNode() string { return h.attr("helios.vector_node") }
func (h HookContext) AgentID() string    { return h.attr("agent_id") }
func (h HookContext) ModelID() string    { return h.attr("model_id") }

func (h HookContext) Roles() []string {
	raw := h.attr("identity.roles")
	if raw == "" {
		return nil
	}
	var out []string
	if strings.HasPrefix(raw, "[") && json.Unmarshal([]byte(raw), &out) == nil {
		return out
	}
	parts := strings.Split(raw, ",")
	for _, p := range parts {
		if trimmed := strings.TrimSpace(p); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

// QueryContext is passed to `pre_query` and `route`.
type QueryContext struct {
	Query       string      `json:"query"`
	Normalized  string      `json:"normalized"`
	Tables      []string    `json:"tables"`
	IsReadOnly  bool        `json:"is_read_only"`
	HookContext HookContext `json:"hook_context"`
}

// PreQueryResult matches Proxy's `PreQueryResult` ABI JSON wire contract.
type PreQueryResult struct {
	Kind   string `json:"kind"`
	SQL    string `json:"sql,omitempty"`
	Reason string `json:"reason,omitempty"`
	Bytes  []byte `json:"bytes,omitempty"`
}

func Continue() PreQueryResult           { return PreQueryResult{Kind: "continue"} }
func Rewrite(sql string) PreQueryResult  { return PreQueryResult{Kind: "rewrite", SQL: sql} }
func Block(reason string) PreQueryResult { return PreQueryResult{Kind: "block", Reason: reason} }
func Cached(raw []byte) PreQueryResult   { return PreQueryResult{Kind: "cached", Bytes: raw} }

// RouteResult matches Proxy's `RouteResult` ABI JSON wire contract.
type RouteResult struct {
	Action string `json:"action"`
	Target string `json:"target,omitempty"`
	Reason string `json:"reason,omitempty"`
}

func RouteDefault() RouteResult               { return RouteResult{Action: "default"} }
func RouteNode(target string) RouteResult     { return RouteResult{Action: "node", Target: target} }
func RoutePrimary() RouteResult               { return RouteResult{Action: "primary"} }
func RouteStandby() RouteResult               { return RouteResult{Action: "standby"} }
func RouteBranch(branch string) RouteResult   { return RouteResult{Action: "branch", Target: branch} }
func RouteBlock(reason string) RouteResult    { return RouteResult{Action: "block", Reason: reason} }

// PostQueryOutcome mirrors Proxy's `PostQueryOutcome`.
type PostQueryOutcome struct {
	Success       bool    `json:"success"`
	TargetNode    *string `json:"target_node,omitempty"`
	ElapsedUs     uint64  `json:"elapsed_us"`
	ResponseBytes uint64  `json:"response_bytes"`
	Error         *string `json:"error,omitempty"`
}

// PostQueryEnvelope is passed to `post_query`.
type PostQueryEnvelope struct {
	QueryContext QueryContext     `json:"query_context"`
	Outcome      PostQueryOutcome `json:"outcome"`
}

// AuthRequest is passed to `authenticate`.
type AuthRequest struct {
	Headers  map[string]string `json:"headers"`
	Username string            `json:"username"`
	Password string            `json:"password"`
	ClientIP string            `json:"client_ip"`
	Database string            `json:"database"`
}

// AuthIdentity represents a verified user returned by `authenticate`.
type AuthIdentity struct {
	UserID   string   `json:"user_id"`
	Username string   `json:"username"`
	Roles    []string `json:"roles,omitempty"`
	TenantID *string  `json:"tenant_id,omitempty"`
}

// AuthResult matches Proxy `AuthResult` JSON expectations (`action`: success|denied|defer).
type AuthResult struct {
	Action   string        `json:"action"`
	Identity *AuthIdentity `json:"identity,omitempty"`
	Message  string        `json:"message,omitempty"`
}

func AuthSuccess(id AuthIdentity) AuthResult { return AuthResult{Action: "success", Identity: &id} }
func AuthDenied(reason string) AuthResult    { return AuthResult{Action: "denied", Message: reason} }
func AuthDefer() AuthResult                  { return AuthResult{Action: "defer"} }

// HandlePreQuery parses `QueryContext`, invokes fn, and serializes `PreQueryResult`.
func HandlePreQuery(ptr, length int32, fn func(QueryContext) PreQueryResult) int64 {
	var qctx QueryContext
	if err := json.Unmarshal(ReadInput(ptr, length), &qctx); err != nil {
		b, _ := json.Marshal(Block("invalid query context: " + err.Error()))
		return WriteOutput(b)
	}
	b, _ := json.Marshal(fn(qctx))
	return WriteOutput(b)
}

// HandleRoute parses `QueryContext`, invokes fn, and serializes `RouteResult`.
func HandleRoute(ptr, length int32, fn func(QueryContext) RouteResult) int64 {
	var qctx QueryContext
	if err := json.Unmarshal(ReadInput(ptr, length), &qctx); err != nil {
		b, _ := json.Marshal(RouteBlock("invalid query context: " + err.Error()))
		return WriteOutput(b)
	}
	b, _ := json.Marshal(fn(qctx))
	return WriteOutput(b)
}

// HandlePostQuery parses `PostQueryEnvelope` and invokes observer fn.
func HandlePostQuery(ptr, length int32, fn func(PostQueryEnvelope)) {
	var env PostQueryEnvelope
	if json.Unmarshal(ReadInput(ptr, length), &env) == nil {
		fn(env)
	}
}

// HandleAuthenticate parses `AuthRequest`, invokes fn, and serializes `AuthResult`.
func HandleAuthenticate(ptr, length int32, fn func(AuthRequest) AuthResult) int64 {
	var req AuthRequest
	if err := json.Unmarshal(ReadInput(ptr, length), &req); err != nil {
		b, _ := json.Marshal(AuthDenied("invalid auth request: " + err.Error()))
		return WriteOutput(b)
	}
	b, _ := json.Marshal(fn(req))
	return WriteOutput(b)
}
