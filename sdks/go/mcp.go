package heliosdb

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"time"
)

// MCPToolAnnotations represents MCP 2025-11-25 ToolAnnotations metadata.
type MCPToolAnnotations struct {
	Title           string `json:"title,omitempty"`
	ReadOnlyHint    *bool  `json:"readOnlyHint,omitempty"`
	DestructiveHint *bool  `json:"destructiveHint,omitempty"`
	IdempotentHint  *bool  `json:"idempotentHint,omitempty"`
	OpenWorldHint   *bool  `json:"openWorldHint,omitempty"`
}

// MCPTool describes an advertised MCP tool.
type MCPTool struct {
	Name        string                 `json:"name"`
	Description string                 `json:"description,omitempty"`
	InputSchema map[string]interface{} `json:"inputSchema,omitempty"`
	Annotations *MCPToolAnnotations    `json:"annotations,omitempty"`
}

// AnswerCardV1 represents `helios.answer_card.v1` structured evidence cards from CodeKB-MCP.
type AnswerCardV1 struct {
	Kind         string                   `json:"kind"`
	Summary      string                   `json:"summary"`
	BudgetTokens int                      `json:"budget_tokens,omitempty"`
	Evidence     []map[string]interface{} `json:"evidence,omitempty"`
	Omitted      []interface{}            `json:"omitted,omitempty"`
}

// CodeKBResponse wraps a decoded CodeKB wrapper response.
type CodeKBResponse struct {
	Schema     string                 `json:"schema,omitempty"`
	AnswerCard *AnswerCardV1          `json:"answer_card,omitempty"`
	Raw        map[string]interface{} `json:"-"`
}

// MCPClient communicates over JSON-RPC 2.0 HTTP with CodeKB-MCP (`:8765/mcp`),
// HeliosDB-Nano (`:8080/mcp`), or HeliosProxy (`:9092/`).
type MCPClient struct {
	endpointURL string
	infoURL     string
	bearerToken string
	apiKey      string
	basicUser   string
	basicPass   string
	sessionID   string
	httpClient  *http.Client
	nextID      atomic.Uint64
}

// MCPOption configures MCPClient.
type MCPOption func(*MCPClient)

func WithMCPBearerToken(tok string) MCPOption { return func(m *MCPClient) { m.bearerToken = tok } }
func WithMCPAPIKey(key string) MCPOption      { return func(m *MCPClient) { m.apiKey = key } }
func WithMCPBasicAuth(user, pass string) MCPOption {
	return func(m *MCPClient) {
		m.basicUser = user
		m.basicPass = pass
	}
}
func WithMCPSessionID(id string) MCPOption { return func(m *MCPClient) { m.sessionID = id } }
func WithMCPInfoURL(u string) MCPOption   { return func(m *MCPClient) { m.infoURL = u } }

// NewMCPClient creates a JSON-RPC MCP client. For CodeKB (`http://127.0.0.1:8765/mcp`)
// or Nano (`http://127.0.0.1:8080/mcp`), infoURL defaults cleanly relative to endpointURL.
func NewMCPClient(endpointURL string, opts ...MCPOption) *MCPClient {
	clean := strings.TrimRight(endpointURL, "/")
	info := clean + "/info"
	if strings.HasSuffix(clean, "/mcp") {
		info = strings.TrimSuffix(clean, "/mcp") + "/info"
	}
	m := &MCPClient{
		endpointURL: endpointURL,
		infoURL:     info,
		httpClient:  &http.Client{Timeout: 60 * time.Second},
	}
	for _, opt := range opts {
		opt(m)
	}
	return m
}

func (m *MCPClient) rpc(ctx context.Context, method string, params interface{}) (json.RawMessage, error) {
	id := m.nextID.Add(1)
	payload := map[string]interface{}{
		"jsonrpc": "2.0",
		"id":      id,
		"method":  method,
	}
	if params != nil {
		payload["params"] = params
	}
	rawBody, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, m.endpointURL, bytes.NewReader(rawBody))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if m.bearerToken != "" {
		req.Header.Set("Authorization", "Bearer "+m.bearerToken)
	} else if m.apiKey != "" {
		req.Header.Set("X-API-Key", m.apiKey)
	}
	if m.sessionID != "" {
		req.Header.Set("Mcp-Session-Id", m.sessionID)
	}

	resp, err := m.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, parseAPIError(resp.StatusCode, data)
	}
	var rpcResp struct {
		Result json.RawMessage `json:"result"`
		Error  *struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(data, &rpcResp); err != nil {
		return nil, err
	}
	if rpcResp.Error != nil {
		return nil, &APIError{
			StatusCode: 400,
			Code:       fmt.Sprintf("RPC_%d", rpcResp.Error.Code),
			Message:    rpcResp.Error.Message,
		}
	}
	return rpcResp.Result, nil
}

func (m *MCPClient) Info(ctx context.Context) (map[string]interface{}, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, m.infoURL, nil)
	if err != nil {
		return nil, err
	}
	resp, err := m.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, parseAPIError(resp.StatusCode, data)
	}
	var out map[string]interface{}
	return out, json.Unmarshal(data, &out)
}

func (m *MCPClient) Initialize(ctx context.Context, clientName, clientVersion string) (map[string]interface{}, error) {
	raw, err := m.rpc(ctx, "initialize", map[string]interface{}{
		"protocolVersion": "2024-11-05",
		"capabilities":    map[string]interface{}{},
		"clientInfo": map[string]string{
			"name":    clientName,
			"version": clientVersion,
		},
	})
	if err != nil {
		return nil, err
	}
	var out map[string]interface{}
	return out, json.Unmarshal(raw, &out)
}

func (m *MCPClient) ListTools(ctx context.Context) ([]MCPTool, error) {
	raw, err := m.rpc(ctx, "tools/list", map[string]interface{}{})
	if err != nil {
		return nil, err
	}
	var out struct {
		Tools []MCPTool `json:"tools"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return out.Tools, nil
}

// CallTool invokes a named MCP tool and returns its parsed JSON text content or raw map.
func (m *MCPClient) CallTool(ctx context.Context, name string, args map[string]interface{}) (map[string]interface{}, error) {
	if args == nil {
		args = map[string]interface{}{}
	}
	raw, err := m.rpc(ctx, "tools/call", map[string]interface{}{
		"name":      name,
		"arguments": args,
	})
	if err != nil {
		return nil, err
	}
	var wire struct {
		IsError bool `json:"isError"`
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
	}
	if err := json.Unmarshal(raw, &wire); err != nil {
		return nil, err
	}
	var text string
	if len(wire.Content) > 0 {
		text = wire.Content[0].Text
	}
	if wire.IsError {
		return nil, &APIError{StatusCode: 400, Message: text}
	}
	if strings.TrimSpace(text) == "" {
		return map[string]interface{}{}, nil
	}
	var decoded map[string]interface{}
	if err := json.Unmarshal([]byte(text), &decoded); err != nil {
		return map[string]interface{}{"text": text}, nil
	}
	return decoded, nil
}

// CodeKBClient provides typed helpers for CodeKB-MCP `v0.3.0`'s compact `helios` gateway
// plus Nano v5 / Proxy v3.3.2 governed MCP tools.
type CodeKBClient struct {
	*MCPClient
}

// NewCodeKBClient creates a CodeKB-MCP client (default endpoint e.g. `http://127.0.0.1:8765/mcp`).
func NewCodeKBClient(endpointURL string, opts ...MCPOption) *CodeKBClient {
	return &CodeKBClient{MCPClient: NewMCPClient(endpointURL, opts...)}
}

// Helios invokes the compact `helios` gateway tool (`action`, `args`) and parses `helios.answer_card.v1`.
func (k *CodeKBClient) Helios(ctx context.Context, action string, args map[string]interface{}) (*CodeKBResponse, error) {
	if args == nil {
		args = map[string]interface{}{}
	}
	decoded, err := k.CallTool(ctx, "helios", map[string]interface{}{
		"action": action,
		"args":   args,
	})
	if err != nil {
		return nil, err
	}
	out := &CodeKBResponse{Raw: decoded}
	b, _ := json.Marshal(decoded)
	_ = json.Unmarshal(b, out)
	return out, nil
}

func (k *CodeKBClient) Ask(ctx context.Context, question, mode string, budgetTokens int) (*CodeKBResponse, error) {
	args := map[string]interface{}{"question": question}
	if mode != "" {
		args["mode"] = mode
	}
	if budgetTokens > 0 {
		args["budget_tokens"] = budgetTokens
	}
	return k.Helios(ctx, "ask", args)
}

func (k *CodeKBClient) RepoSummary(ctx context.Context, detail string, limit int) (*CodeKBResponse, error) {
	args := map[string]interface{}{}
	if detail != "" {
		args["detail"] = detail
	}
	if limit > 0 {
		args["limit"] = limit
	}
	return k.Helios(ctx, "repo_summary", args)
}

func (k *CodeKBClient) FileLookup(ctx context.Context, path, query string, includeContent bool) (*CodeKBResponse, error) {
	args := map[string]interface{}{"include_content": includeContent}
	if path != "" {
		args["path"] = path
	}
	if query != "" {
		args["query"] = query
	}
	return k.Helios(ctx, "file_lookup", args)
}

func (k *CodeKBClient) DocLookup(ctx context.Context, path, query string, includeContent bool) (*CodeKBResponse, error) {
	args := map[string]interface{}{"include_content": includeContent}
	if path != "" {
		args["path"] = path
	}
	if query != "" {
		args["query"] = query
	}
	return k.Helios(ctx, "doc_lookup", args)
}

func (k *CodeKBClient) SemanticFilter(ctx context.Context, query string, kResults int, whereLang string) (*CodeKBResponse, error) {
	args := map[string]interface{}{"query": query}
	if kResults > 0 {
		args["k"] = kResults
	}
	if whereLang != "" {
		args["where_lang"] = whereLang
	}
	return k.Helios(ctx, "semantic_filter", args)
}

func (k *CodeKBClient) SymbolCard(ctx context.Context, qualifiedName string) (*CodeKBResponse, error) {
	return k.Helios(ctx, "symbol_card", map[string]interface{}{"qualified_name": qualifiedName})
}

func (k *CodeKBClient) OutlineFirst(ctx context.Context, query string, maxSections int) (*CodeKBResponse, error) {
	args := map[string]interface{}{"query": query}
	if maxSections > 0 {
		args["max_sections"] = maxSections
	}
	return k.Helios(ctx, "outline_first", args)
}

func (k *CodeKBClient) DocDrill(ctx context.Context, sectionID int, maxChunks int) (*CodeKBResponse, error) {
	args := map[string]interface{}{"section_id": sectionID}
	if maxChunks > 0 {
		args["max_chunks"] = maxChunks
	}
	return k.Helios(ctx, "doc_drill", args)
}

func (k *CodeKBClient) GitSummary(ctx context.Context, commitA, commitB string) (*CodeKBResponse, error) {
	return k.Helios(ctx, "git_summary", map[string]interface{}{
		"commit_a": commitA,
		"commit_b": commitB,
	})
}

func (k *CodeKBClient) SessionOpen(ctx context.Context, name string) (map[string]interface{}, error) {
	return k.CallTool(ctx, "session_open", map[string]interface{}{"name": name})
}

func (k *CodeKBClient) SessionDiff(ctx context.Context, name string) (map[string]interface{}, error) {
	return k.CallTool(ctx, "session_diff", map[string]interface{}{"name": name})
}

func (k *CodeKBClient) SessionMerge(ctx context.Context, name, strategy string) (map[string]interface{}, error) {
	args := map[string]interface{}{"name": name}
	if strategy != "" {
		args["strategy"] = strategy
	}
	return k.CallTool(ctx, "session_merge", args)
}

func (k *CodeKBClient) SessionClose(ctx context.Context, name string) (map[string]interface{}, error) {
	return k.CallTool(ctx, "session_close", map[string]interface{}{"name": name})
}
