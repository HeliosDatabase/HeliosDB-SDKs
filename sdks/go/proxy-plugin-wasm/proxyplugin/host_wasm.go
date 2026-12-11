//go:build tinygo.wasm || wasm

package proxyplugin

import "unsafe"

//go:wasmimport env kv_get
func hostKVGet(keyPtr, keyLen, valOutPtr, valMaxLen int32) int32

//go:wasmimport env kv_set
func hostKVSet(keyPtr, keyLen, valPtr, valLen int32) int32

//go:wasmimport env kv_delete
func hostKVDelete(keyPtr, keyLen int32) int32

//go:wasmimport env sha256_hex
func hostSHA256Hex(inPtr, inLen, outPtr int32) int32

const (
	kvInitialBuf = 8 * 1024
	kvMaxBuf     = 64 * 1024
)

func bytesPtr(b []byte) int32 {
	if len(b) == 0 {
		return 0
	}
	return int32(uintptr(unsafe.Pointer(&b[0])))
}

// KVGet reads a key from Proxy's host KV store, growing buffer up to 64 KiB if host returns -2.
func KVGet(key []byte) ([]byte, bool) {
	capLen := kvInitialBuf
	for capLen <= kvMaxBuf {
		buf := make([]byte, capLen)
		n := hostKVGet(bytesPtr(key), int32(len(key)), bytesPtr(buf), int32(len(buf)))
		if n >= 0 {
			return buf[:n], true
		}
		if n != -2 {
			return nil, false
		}
		capLen *= 2
	}
	return nil, false
}

// KVSet writes a value into Proxy's host KV store. Returns false if host cap check fails.
func KVSet(key, val []byte) bool {
	return hostKVSet(bytesPtr(key), int32(len(key)), bytesPtr(val), int32(len(val))) == 0
}

// KVDelete deletes a key from Proxy's host KV store.
func KVDelete(key []byte) bool {
	return hostKVDelete(bytesPtr(key), int32(len(key))) >= 0
}

// SHA256Hex computes lowercase 64-char hex SHA-256 via Proxy's `env.sha256_hex` host import.
func SHA256Hex(input []byte) string {
	out := make([]byte, 64)
	n := hostSHA256Hex(bytesPtr(input), int32(len(input)), bytesPtr(out))
	if n <= 0 {
		return ""
	}
	return string(out[:n])
}
