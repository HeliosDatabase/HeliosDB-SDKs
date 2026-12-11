package heliosdb

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"math/big"
	"math/bits"
	"strconv"
	"strings"
)

// HDBSlotCount is the number of virtual hash slots in partition_hash_v1 / hdb_slot_v1.
const HDBSlotCount = 16384

// HDBSlotMask masks the low 14 bits of the 64-bit XXH64 hash.
const HDBSlotMask = HDBSlotCount - 1

const (
	xxhPrime1 uint64 = 0x9E3779B185EBCA87
	xxhPrime2 uint64 = 0xC2B2AE3D27D4EB4F
	xxhPrime3 uint64 = 0x165667B19E3779F9
	xxhPrime4 uint64 = 0x85EBCA77C2B2AE63
	xxhPrime5 uint64 = 0x27D4EB2F165667C5
)

func xxh64Round(acc, input uint64) uint64 {
	acc += input * xxhPrime2
	acc = bits.RotateLeft64(acc, 31)
	return acc * xxhPrime1
}

func xxh64MergeRound(acc, val uint64) uint64 {
	acc ^= xxh64Round(0, val)
	return acc*xxhPrime1 + xxhPrime4
}

// XXH64 computes the 64-bit xxHash digest matching HeliosDB Nano/Proxy partition_hash_v1.
func XXH64(seed uint64, input []byte) uint64 {
	length := len(input)
	pos := 0
	var h64 uint64

	if length >= 32 {
		v1 := seed + xxhPrime1 + xxhPrime2
		v2 := seed + xxhPrime2
		v3 := seed
		v4 := seed - xxhPrime1
		for pos+32 <= length {
			v1 = xxh64Round(v1, binary.LittleEndian.Uint64(input[pos:]))
			v2 = xxh64Round(v2, binary.LittleEndian.Uint64(input[pos+8:]))
			v3 = xxh64Round(v3, binary.LittleEndian.Uint64(input[pos+16:]))
			v4 = xxh64Round(v4, binary.LittleEndian.Uint64(input[pos+24:]))
			pos += 32
		}
		h64 = bits.RotateLeft64(v1, 1) + bits.RotateLeft64(v2, 7) + bits.RotateLeft64(v3, 12) + bits.RotateLeft64(v4, 18)
		h64 = xxh64MergeRound(h64, v1)
		h64 = xxh64MergeRound(h64, v2)
		h64 = xxh64MergeRound(h64, v3)
		h64 = xxh64MergeRound(h64, v4)
	} else {
		h64 = seed + xxhPrime5
	}

	h64 += uint64(length)

	for pos+8 <= length {
		k1 := xxh64Round(0, binary.LittleEndian.Uint64(input[pos:]))
		h64 ^= k1
		h64 = bits.RotateLeft64(h64, 27)*xxhPrime1 + xxhPrime4
		pos += 8
	}

	if pos+4 <= length {
		h64 ^= uint64(binary.LittleEndian.Uint32(input[pos:])) * xxhPrime1
		h64 = bits.RotateLeft64(h64, 23)*xxhPrime2 + xxhPrime3
		pos += 4
	}

	for pos < length {
		h64 ^= uint64(input[pos]) * xxhPrime5
		h64 = bits.RotateLeft64(h64, 11) * xxhPrime1
		pos++
	}

	h64 ^= h64 >> 33
	h64 *= xxhPrime2
	h64 ^= h64 >> 29
	h64 *= xxhPrime3
	h64 ^= h64 >> 32
	return h64
}

// KeyDatumTag enumerates the 11 canonical type tags in partition_hash_v1 / hdb_slot_v1.
type KeyDatumTag uint8

const (
	TagNull      KeyDatumTag = 0x00
	TagBool      KeyDatumTag = 0x01
	TagInt       KeyDatumTag = 0x02
	TagFloat8    KeyDatumTag = 0x03
	TagNumeric   KeyDatumTag = 0x04
	TagText      KeyDatumTag = 0x05
	TagBytes     KeyDatumTag = 0x06
	TagDate      KeyDatumTag = 0x07
	TagTimestamp KeyDatumTag = 0x08
	TagTime      KeyDatumTag = 0x09
	TagUUID      KeyDatumTag = 0x0a
)

// KeyDatum represents one typed shard key component for HDBSlotV1.
type KeyDatum struct {
	Tag         KeyDatumTag
	BoolVal     bool
	IntVal      int64
	FloatVal    float64
	StrVal      string
	CharTrimmed bool
	BytesVal    []byte
	DateDays    int32 // Days since proleptic 0001-01-01 (1970-01-01 = 719163)
	MicrosVal   int64
	UUIDVal     [16]byte
}

func KeyNull() KeyDatum              { return KeyDatum{Tag: TagNull} }
func KeyBool(b bool) KeyDatum        { return KeyDatum{Tag: TagBool, BoolVal: b} }
func KeyInt(v int64) KeyDatum        { return KeyDatum{Tag: TagInt, IntVal: v} }
func KeyFloat8(v float64) KeyDatum   { return KeyDatum{Tag: TagFloat8, FloatVal: v} }
func KeyNumeric(s string) KeyDatum   { return KeyDatum{Tag: TagNumeric, StrVal: s} }
func KeyText(s string) KeyDatum      { return KeyDatum{Tag: TagText, StrVal: s} }
func KeyChar(s string) KeyDatum      { return KeyDatum{Tag: TagText, StrVal: s, CharTrimmed: true} }
func KeyBytes(b []byte) KeyDatum     { return KeyDatum{Tag: TagBytes, BytesVal: b} }
func KeyDateDays(d int32) KeyDatum   { return KeyDatum{Tag: TagDate, DateDays: d} }
func KeyTimestamp(us int64) KeyDatum { return KeyDatum{Tag: TagTimestamp, MicrosVal: us} }
func KeyTime(us int64) KeyDatum      { return KeyDatum{Tag: TagTime, MicrosVal: us} }
func KeyUUID(u [16]byte) KeyDatum    { return KeyDatum{Tag: TagUUID, UUIDVal: u} }

// KeyDate parses YYYY-MM-DD into a proleptic Gregorian Date KeyDatum.
func KeyDate(ymd string) (KeyDatum, error) {
	parts := strings.Split(strings.TrimSpace(ymd), "-")
	if len(parts) != 3 {
		return KeyDatum{}, fmt.Errorf("invalid date %q", ymd)
	}
	y, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil {
		return KeyDatum{}, err
	}
	m, err := strconv.ParseInt(parts[1], 10, 64)
	if err != nil || m < 1 || m > 12 {
		return KeyDatum{}, fmt.Errorf("invalid month in %q", ymd)
	}
	d, err := strconv.ParseInt(parts[2], 10, 64)
	if err != nil || d < 1 || d > 31 {
		return KeyDatum{}, fmt.Errorf("invalid day in %q", ymd)
	}
	yr := y
	if m <= 2 {
		yr--
	}
	era := yr / 400
	if yr < 0 && yr%400 != 0 {
		era--
	}
	yoe := yr - era*400
	adj := int64(-3)
	if m <= 2 {
		adj = 9
	}
	doy := (153*(m+adj)+2)/5 + d - 1
	doe := yoe*365 + yoe/4 - yoe/100 + doy
	unixDays := era*146097 + doe - 719468
	return KeyDateDays(int32(unixDays + 719163)), nil
}

// NormalizeDecimalText normalizes a SQL NUMERIC string identically to Proxy/Nano `normalize_decimal_text`.
func NormalizeDecimalText(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	lower := strings.ToLower(s)
	if s == "" || lower == "nan" || lower == "inf" || lower == "+inf" || lower == "-inf" || lower == "infinity" || lower == "+infinity" || lower == "-infinity" {
		return "", fmt.Errorf("numeric value %q out of range (22003)", raw)
	}
	neg := false
	unsigned := s
	if strings.HasPrefix(s, "-") {
		neg = true
		unsigned = s[1:]
	} else if strings.HasPrefix(s, "+") {
		unsigned = s[1:]
	}

	mantissa := unsigned
	expVal := 0
	if idx := strings.IndexAny(unsigned, "eE"); idx >= 0 {
		mantissa = unsigned[:idx]
		e, err := strconv.Atoi(unsigned[idx+1:])
		if err != nil {
			return "", fmt.Errorf("numeric exponent invalid in %q (22003)", raw)
		}
		expVal = e
	}

	intStr, fracStr := mantissa, ""
	if dot := strings.IndexByte(mantissa, '.'); dot >= 0 {
		intStr = mantissa[:dot]
		fracStr = mantissa[dot+1:]
	}
	if intStr == "" && fracStr == "" {
		return "", fmt.Errorf("numeric empty in %q (22003)", raw)
	}
	for _, ch := range intStr {
		if ch < '0' || ch > '9' {
			return "", fmt.Errorf("invalid numeric digit in %q (22003)", raw)
		}
	}
	for _, ch := range fracStr {
		if ch < '0' || ch > '9' {
			return "", fmt.Errorf("invalid numeric digit in %q (22003)", raw)
		}
	}

	digits := intStr + fracStr
	leadTrim := strings.TrimLeft(digits, "0")
	if leadTrim == "" {
		return "0", nil
	}
	rawScale := int64(len(fracStr)) - int64(expVal)
	trimmed := strings.TrimRight(leadTrim, "0")
	trailingZeros := len(leadTrim) - len(trimmed)
	finalScale := rawScale - int64(trailingZeros)

	coeffDigits := trimmed
	var effScale int
	if finalScale < 0 {
		extra := int(-finalScale)
		if len(coeffDigits)+extra > 30 {
			return "", fmt.Errorf("numeric overflow in %q (22003)", raw)
		}
		coeffDigits += strings.Repeat("0", extra)
		effScale = 0
	} else if finalScale > 28 {
		return "", fmt.Errorf("numeric scale overflow in %q (22003)", raw)
	} else {
		effScale = int(finalScale)
	}

	coeff, ok := new(big.Int).SetString(coeffDigits, 10)
	if !ok {
		return "", fmt.Errorf("numeric parse failure in %q (22003)", raw)
	}
	maxCoeff := new(big.Int).Sub(new(big.Int).Lsh(big.NewInt(1), 96), big.NewInt(1))
	if coeff.Cmp(maxCoeff) > 0 {
		return "", fmt.Errorf("numeric 96-bit overflow in %q (22003)", raw)
	}

	var b strings.Builder
	if neg {
		b.WriteByte('-')
	}
	if effScale == 0 {
		b.WriteString(coeffDigits)
		return b.String(), nil
	}
	if len(coeffDigits) <= effScale {
		b.WriteString("0.")
		b.WriteString(strings.Repeat("0", effScale-len(coeffDigits)))
		b.WriteString(coeffDigits)
	} else {
		split := len(coeffDigits) - effScale
		b.WriteString(coeffDigits[:split])
		b.WriteByte('.')
		b.WriteString(coeffDigits[split:])
	}
	return b.String(), nil
}

// CanonicalKeyBytes encodes shard keys using the 11 canonical partition_hash_v1 tags.
func CanonicalKeyBytes(keys ...KeyDatum) ([]byte, error) {
	out := make([]byte, 0, len(keys)*12)
	var tmp8 [8]byte
	var tmp4 [4]byte
	for _, k := range keys {
		switch k.Tag {
		case TagNull:
			out = append(out, 0x00)
		case TagBool:
			out = append(out, 0x01)
			if k.BoolVal {
				out = append(out, 0x01)
			} else {
				out = append(out, 0x00)
			}
		case TagInt:
			out = append(out, 0x02)
			binary.BigEndian.PutUint64(tmp8[:], uint64(k.IntVal))
			out = append(out, tmp8[:]...)
		case TagFloat8:
			out = append(out, 0x03)
			var bits64 uint64
			if math.IsNaN(k.FloatVal) {
				bits64 = 0x7ff8000000000000
			} else if k.FloatVal == 0.0 {
				bits64 = 0
			} else {
				bits64 = math.Float64bits(k.FloatVal)
			}
			binary.BigEndian.PutUint64(tmp8[:], bits64)
			out = append(out, tmp8[:]...)
		case TagNumeric:
			norm, err := NormalizeDecimalText(k.StrVal)
			if err != nil {
				return nil, err
			}
			out = append(out, 0x04)
			binary.BigEndian.PutUint32(tmp4[:], uint32(len(norm)))
			out = append(out, tmp4[:]...)
			out = append(out, norm...)
		case TagText:
			s := k.StrVal
			if k.CharTrimmed {
				s = strings.TrimRight(s, " ")
			}
			out = append(out, 0x05)
			binary.BigEndian.PutUint32(tmp4[:], uint32(len(s)))
			out = append(out, tmp4[:]...)
			out = append(out, s...)
		case TagBytes:
			out = append(out, 0x06)
			binary.BigEndian.PutUint32(tmp4[:], uint32(len(k.BytesVal)))
			out = append(out, tmp4[:]...)
			out = append(out, k.BytesVal...)
		case TagDate:
			out = append(out, 0x07)
			binary.BigEndian.PutUint32(tmp4[:], uint32(k.DateDays))
			out = append(out, tmp4[:]...)
		case TagTimestamp:
			out = append(out, 0x08)
			binary.BigEndian.PutUint64(tmp8[:], uint64(k.MicrosVal))
			out = append(out, tmp8[:]...)
		case TagTime:
			out = append(out, 0x09)
			binary.BigEndian.PutUint64(tmp8[:], uint64(k.MicrosVal))
			out = append(out, tmp8[:]...)
		case TagUUID:
			out = append(out, 0x0a)
			out = append(out, k.UUIDVal[:]...)
		default:
			return nil, fmt.Errorf("unsupported shard key tag 0x%02x", k.Tag)
		}
	}
	return out, nil
}

// HDBSlotV1 computes `(xxh64(0, canonical_bytes), slot)` where `slot` is in `0..16383`.
func HDBSlotV1(keys ...KeyDatum) (uint64, uint16, error) {
	bytes, err := CanonicalKeyBytes(keys...)
	if err != nil {
		return 0, 0, err
	}
	hash := XXH64(0, bytes)
	return hash, uint16(hash & uint64(HDBSlotMask)), nil
}

// ShardErrorDetail captures Nano v5 / Proxy structured DETAIL JSON on HDB01..HDB06 / HD001..HD003.
type ShardErrorDetail struct {
	SQLState        string `json:"sqlstate,omitempty"`
	Error           string `json:"error,omitempty"`
	Reason          string `json:"reason,omitempty"`
	ClusterID       string `json:"cluster_id,omitempty"`
	ShardID         string `json:"shard_id,omitempty"`
	Slot            *int   `json:"slot,omitempty"`
	OwnerShardID    string `json:"owner_shard_id,omitempty"`
	ShardMapVersion uint64 `json:"shard_map_version,omitempty"`
	AuthorityEpoch  uint64 `json:"authority_epoch,omitempty"`
	Retryable       bool   `json:"retryable,omitempty"`
}

// ParseShardError parses structured DETAIL JSON from HDB01-HDB06 or HD001-HD003 errors.
func ParseShardError(sqlState, detail string) (*ShardErrorDetail, bool) {
	switch sqlState {
	case "HDB01", "HDB02", "HDB03", "HDB04", "HDB05", "HDB06", "HD001", "HD002", "HD003":
	default:
		return nil, false
	}
	out := &ShardErrorDetail{
		SQLState:  sqlState,
		Retryable: sqlState == "HDB01" || sqlState == "HDB02" || sqlState == "HD001" || sqlState == "HD002",
	}
	_ = json.Unmarshal([]byte(detail), out)
	out.SQLState = sqlState
	return out, true
}

// ProxySQLStateInfo describes well-known HeliosProxy SQLSTATE codes.
type ProxySQLStateInfo struct {
	SQLState  string
	Category  string
	Retryable bool
}

// ClassifyProxySQLState classifies HeliosDB-Proxy SQLSTATEs (`HD001`..`HD003`, `53300`, `53400`, etc.).
func ClassifyProxySQLState(sqlState string) ProxySQLStateInfo {
	switch sqlState {
	case "HD001", "HD002", "HDB01", "HDB02":
		return ProxySQLStateInfo{SQLState: sqlState, Category: "shard_routing_stale", Retryable: true}
	case "HD003", "HDB03", "HDB04", "HDB06":
		return ProxySQLStateInfo{SQLState: sqlState, Category: "shard_contract_violation", Retryable: false}
	case "53300":
		return ProxySQLStateInfo{SQLState: sqlState, Category: "pool_or_tenant_exhausted", Retryable: true}
	case "53400":
		return ProxySQLStateInfo{SQLState: sqlState, Category: "concurrency_or_switchover_hold", Retryable: true}
	case "53200":
		return ProxySQLStateInfo{SQLState: sqlState, Category: "scatter_memory_limit", Retryable: false}
	case "40001":
		return ProxySQLStateInfo{SQLState: sqlState, Category: "transaction_replay_divergence", Retryable: true}
	case "08007":
		return ProxySQLStateInfo{SQLState: sqlState, Category: "unknown_commit_outcome", Retryable: false}
	case "57P01", "HDB05":
		return ProxySQLStateInfo{SQLState: sqlState, Category: "node_draining", Retryable: true}
	case "0A000":
		return ProxySQLStateInfo{SQLState: sqlState, Category: "unsupported_or_keyless_write", Retryable: false}
	default:
		return ProxySQLStateInfo{SQLState: sqlState, Category: "database_error", Retryable: false}
	}
}
