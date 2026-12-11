package proxyplugin

import (
	"encoding/json"
	"testing"
)

func TestHostContextGettersAndResults(t *testing.T) {
	ctx := HookContext{
		RequestID: "req-1",
		Attributes: map[string]string{
			"identity.user_id":   "u-42",
			"identity.username":  "alice",
			"identity.roles":     `["analyst","writer"]`,
			"tenant_id":          "acme",
			"helios.vector_node": "vec-1",
			"agent_id":           "agent-a",
			"model_id":           "qwen3",
		},
	}
	if ctx.UserID() != "u-42" || ctx.Username() != "alice" || ctx.TenantID() != "acme" || ctx.VectorNode() != "vec-1" || ctx.AgentID() != "agent-a" || ctx.ModelID() != "qwen3" {
		t.Fatalf("unexpected attribute getters: %+v", ctx)
	}
	roles := ctx.Roles()
	if len(roles) != 2 || roles[0] != "analyst" || roles[1] != "writer" {
		t.Fatalf("roles = %v", roles)
	}

	raw, _ := json.Marshal(RouteBranch("dev"))
	var rt RouteResult
	_ = json.Unmarshal(raw, &rt)
	if rt.Action != "branch" || rt.Target != "dev" {
		t.Fatalf("RouteResult = %+v", rt)
	}
}

func TestNativeKVAndHandlePreQuery(t *testing.T) {
	ResetTestKV()
	if !KVSet([]byte("k"), []byte("v")) {
		t.Fatal("KVSet failed")
	}
	got, ok := KVGet([]byte("k"))
	if !ok || string(got) != "v" {
		t.Fatalf("KVGet = %q, %v", got, ok)
	}
	if SHA256Hex([]byte("abc")) != "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" {
		t.Fatalf("unexpected SHA256Hex")
	}

	input, _ := json.Marshal(QueryContext{
		Query: "SELECT * FROM secrets",
		HookContext: HookContext{
			Attributes: map[string]string{"tenant_id": "acme"},
		},
	})
	ptr := Alloc(int32(len(input)))
	WriteToSlot(ptr, input)

	packed := HandlePreQuery(ptr, int32(len(input)), func(q QueryContext) PreQueryResult {
		if q.HookContext.TenantID() == "acme" {
			return Block("blocked for acme")
		}
		return Continue()
	})
	Dealloc(ptr, int32(len(input)))

	outPtr := int32(packed >> 32)
	outLen := int32(packed)
	var res PreQueryResult
	if err := json.Unmarshal(ReadInput(outPtr, outLen), &res); err != nil {
		t.Fatal(err)
	}
	Dealloc(outPtr, outLen)
	if res.Kind != "block" || res.Reason != "blocked for acme" {
		t.Fatalf("res = %+v", res)
	}
}
