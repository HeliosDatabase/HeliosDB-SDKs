//go:build !tinygo.wasm && !wasm

package proxyplugin

import "sync"

var (
	allocMu sync.Mutex
	nextPtr int32 = 0x10000
	allocs        = make(map[int32][]byte)
)

// Alloc allocates a byte buffer and returns a handle usable with ReadInput and Dealloc.
func Alloc(size int32) int32 {
	if size <= 0 {
		return 0
	}
	buf := make([]byte, size)
	allocMu.Lock()
	ptr := nextPtr
	nextPtr += size
	if nextPtr <= 0 {
		nextPtr = 0x10000
	}
	allocs[ptr] = buf
	allocMu.Unlock()
	return ptr
}

// Dealloc frees a previously allocated slot.
func Dealloc(ptr, size int32) {
	if ptr == 0 {
		return
	}
	allocMu.Lock()
	delete(allocs, ptr)
	allocMu.Unlock()
}

// WriteToSlot writes test payload bytes into a previously allocated slot (native unit tests).
func WriteToSlot(ptr int32, data []byte) {
	allocMu.Lock()
	if buf, ok := allocs[ptr]; ok {
		copy(buf, data)
	}
	allocMu.Unlock()
}

// Pack combines `(ptr, len)` into Proxy's i64 ABI return value `(ptr << 32) | (len & 0xFFFFFFFF)`.
func Pack(ptr, length int32) int64 {
	return (int64(ptr) << 32) | (int64(length) & 0xFFFFFFFF)
}

// ReadInput returns a copy of `(ptr, len)` bytes from the allocated slot.
func ReadInput(ptr, length int32) []byte {
	if ptr == 0 || length <= 0 {
		return nil
	}
	allocMu.Lock()
	buf, ok := allocs[ptr]
	allocMu.Unlock()
	if !ok {
		return nil
	}
	n := int(length)
	if n > len(buf) {
		n = len(buf)
	}
	out := make([]byte, n)
	copy(out, buf[:n])
	return out
}

// WriteOutput allocates a slot, copies data into it, and returns packed `(ptr, len)`.
func WriteOutput(data []byte) int64 {
	if len(data) == 0 {
		return 0
	}
	ptr := Alloc(int32(len(data)))
	WriteToSlot(ptr, data)
	return Pack(ptr, int32(len(data)))
}
