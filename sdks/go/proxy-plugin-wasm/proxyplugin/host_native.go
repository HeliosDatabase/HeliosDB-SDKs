//go:build !tinygo.wasm && !wasm

package proxyplugin

import (
	"crypto/sha256"
	"encoding/hex"
	"sync"
)

var (
	kvMu    sync.RWMutex
	kvStore = make(map[string][]byte)
)

// ResetTestKV clears the in-memory host KV store used in native unit tests.
func ResetTestKV() {
	kvMu.Lock()
	kvStore = make(map[string][]byte)
	kvMu.Unlock()
}

// KVGet reads a key from the in-memory test KV store.
func KVGet(key []byte) ([]byte, bool) {
	kvMu.RLock()
	val, ok := kvStore[string(key)]
	kvMu.RUnlock()
	if !ok {
		return nil, false
	}
	cp := make([]byte, len(val))
	copy(cp, val)
	return cp, true
}

// KVSet writes a key/value pair into the in-memory test KV store (capped at 64 KiB).
func KVSet(key, val []byte) bool {
	if len(val) > 64*1024 {
		return false
	}
	cp := make([]byte, len(val))
	copy(cp, val)
	kvMu.Lock()
	kvStore[string(key)] = cp
	kvMu.Unlock()
	return true
}

// KVDelete removes a key from the in-memory test KV store.
func KVDelete(key []byte) bool {
	kvMu.Lock()
	_, ok := kvStore[string(key)]
	delete(kvStore, string(key))
	kvMu.Unlock()
	return ok
}

// SHA256Hex computes lowercase hex SHA-256 natively during unit tests.
func SHA256Hex(input []byte) string {
	sum := sha256.Sum256(input)
	return hex.EncodeToString(sum[:])
}
