//go:build tinygo.wasm || wasm

package proxyplugin

import (
	"sync"
	"unsafe"
)

var (
	allocMu sync.Mutex
	allocs  = make(map[int32][]byte)
)

// Alloc allocates a byte buffer inside linear memory and retains it until Dealloc.
//
//export alloc
func Alloc(size int32) int32 {
	if size <= 0 {
		return 0
	}
	buf := make([]byte, size)
	ptr := int32(uintptr(unsafe.Pointer(&buf[0])))
	allocMu.Lock()
	allocs[ptr] = buf
	allocMu.Unlock()
	return ptr
}

// Dealloc releases a previously allocated linear memory slot.
//
//export dealloc
func Dealloc(ptr, size int32) {
	if ptr == 0 {
		return
	}
	allocMu.Lock()
	delete(allocs, ptr)
	allocMu.Unlock()
}

// Pack combines `(ptr, len)` into Proxy's i64 ABI return value `(ptr << 32) | (len & 0xFFFFFFFF)`.
func Pack(ptr, length int32) int64 {
	return (int64(ptr) << 32) | (int64(length) & 0xFFFFFFFF)
}

// ReadInput copies `(ptr, len)` bytes passed by HeliosProxy into a Go slice.
func ReadInput(ptr, length int32) []byte {
	if ptr == 0 || length <= 0 {
		return nil
	}
	allocMu.Lock()
	buf, ok := allocs[ptr]
	allocMu.Unlock()
	if ok {
		n := int(length)
		if n > len(buf) {
			n = len(buf)
		}
		out := make([]byte, n)
		copy(out, buf[:n])
		return out
	}
	src := unsafe.Slice((*byte)(unsafe.Pointer(uintptr(uint32(ptr)))), int(length))
	out := make([]byte, len(src))
	copy(out, src)
	return out
}

// WriteOutput allocates linear memory via Alloc, copies data, and returns packed `(ptr, len)`.
func WriteOutput(data []byte) int64 {
	if len(data) == 0 {
		return 0
	}
	ptr := Alloc(int32(len(data)))
	allocMu.Lock()
	dst := allocs[ptr]
	allocMu.Unlock()
	copy(dst, data)
	return Pack(ptr, int32(len(data)))
}
