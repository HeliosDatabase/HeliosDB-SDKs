"""HeliosDB Proxy hdb_slot_v1 / partition_hash_v1 consistent shard hashing & XXH64."""

from __future__ import annotations

import datetime as _dt
import decimal as _decimal
import json
import math
import struct
import uuid as _uuid
from dataclasses import dataclass
from typing import Any, Optional, Sequence

TOTAL_SHARD_SLOTS: int = 16_384
_DAYS_FROM_0001_TO_1970 = 719_163

_PRIME64_1 = 0x9E3779B185EBCA87
_PRIME64_2 = 0xC2B2AE3D27D4EB4F
_PRIME64_3 = 0x165667B19E3779F9
_PRIME64_4 = 0x85EBCA77C2B2AE63
_PRIME64_5 = 0x27D4EB2F165667C5
_MASK64 = 0xFFFFFFFFFFFFFFFF

TAG_NULL = 0x00
TAG_BOOL = 0x01
TAG_INT = 0x02
TAG_FLOAT8 = 0x03
TAG_NUMERIC = 0x04
TAG_TEXT = 0x05
TAG_BYTES = 0x06
TAG_DATE = 0x07
TAG_TIMESTAMP = 0x08
TAG_TIME = 0x09
TAG_UUID = 0x0A


class ShardError(ValueError):
    """Raised when a shard key cannot be encoded under the hdb_slot_v1 contract."""


@dataclass(frozen=True)
class ShardNumeric:
    """Explicit canonical DECIMAL / NUMERIC wrapper."""

    value: str


@dataclass(frozen=True)
class ShardChar:
    """Explicit CHAR(n) wrapper whose trailing ASCII spaces are trimmed before hashing."""

    value: str


@dataclass(frozen=True)
class ShardDate:
    """Explicit ISO-8601 date string ('YYYY-MM-DD') wrapper."""

    value: str


@dataclass(frozen=True)
class ShardTimestamp:
    """Explicit timestamp wrapper (microseconds since 1970-01-01 or ISO string)."""

    value: Any


ShardTimestamptz = ShardTimestamp


@dataclass(frozen=True)
class ShardTime:
    """Explicit time-of-day wrapper (microseconds since midnight)."""

    microseconds: int


def _rotl64(val: int, r: int) -> int:
    val &= _MASK64
    return ((val << r) | (val >> (64 - r))) & _MASK64


def _xxh64_round(acc: int, lane: int) -> int:
    acc = (acc + lane * _PRIME64_2) & _MASK64
    acc = _rotl64(acc, 31)
    return (acc * _PRIME64_1) & _MASK64


def _xxh64_merge_round(acc: int, val: int) -> int:
    acc = (acc ^ _xxh64_round(0, val)) & _MASK64
    return (acc * _PRIME64_1 + _PRIME64_4) & _MASK64


def xxh64(data: bytes, seed: int = 0) -> int:
    """Compute canonical XXH64 64-bit unsigned digest matching xxhash-rust / Proxy."""
    length = len(data)
    idx = 0

    if length >= 32:
        v1 = (seed + _PRIME64_1 + _PRIME64_2) & _MASK64
        v2 = (seed + _PRIME64_2) & _MASK64
        v3 = seed & _MASK64
        v4 = (seed - _PRIME64_1) & _MASK64

        while idx + 32 <= length:
            k1, k2, k3, k4 = struct.unpack_from("<QQQQ", data, idx)
            v1 = _xxh64_round(v1, k1)
            v2 = _xxh64_round(v2, k2)
            v3 = _xxh64_round(v3, k3)
            v4 = _xxh64_round(v4, k4)
            idx += 32

        h = (_rotl64(v1, 1) + _rotl64(v2, 7) + _rotl64(v3, 12) + _rotl64(v4, 18)) & _MASK64
        h = _xxh64_merge_round(h, v1)
        h = _xxh64_merge_round(h, v2)
        h = _xxh64_merge_round(h, v3)
        h = _xxh64_merge_round(h, v4)
    else:
        h = (seed + _PRIME64_5) & _MASK64

    h = (h + length) & _MASK64

    while idx + 8 <= length:
        k1 = struct.unpack_from("<Q", data, idx)[0]
        h ^= _xxh64_round(0, k1)
        h = (_rotl64(h, 27) * _PRIME64_1 + _PRIME64_4) & _MASK64
        idx += 8

    if idx + 4 <= length:
        k1 = struct.unpack_from("<I", data, idx)[0]
        h ^= (k1 * _PRIME64_1) & _MASK64
        h = (_rotl64(h, 23) * _PRIME64_2 + _PRIME64_3) & _MASK64
        idx += 4

    while idx < length:
        h ^= (data[idx] * _PRIME64_5) & _MASK64
        h = (_rotl64(h, 11) * _PRIME64_1) & _MASK64
        idx += 1

    h ^= h >> 33
    h = (h * _PRIME64_2) & _MASK64
    h ^= h >> 29
    h = (h * _PRIME64_3) & _MASK64
    h ^= h >> 32
    return h


def normalize_decimal_text(raw: str) -> str:
    """Normalize a SQL NUMERIC string identically to Proxy/Nano normalize_decimal_text."""
    s = raw.strip()
    lower = s.lower()
    if not s or lower in ("nan", "inf", "+inf", "-inf", "infinity", "+infinity", "-infinity"):
        raise ShardError(f"Numeric value {raw!r} out of range (22003)")
    neg = False
    unsigned = s
    if s.startswith("-"):
        neg = True
        unsigned = s[1:]
    elif s.startswith("+"):
        unsigned = s[1:]

    exp_val = 0
    mantissa = unsigned
    for sep in ("e", "E"):
        if sep in unsigned:
            mantissa, exp_part = unsigned.split(sep, 1)
            try:
                exp_val = int(exp_part)
            except ValueError as exc:
                raise ShardError(f"Numeric exponent invalid in {raw!r} (22003)") from exc
            break

    if "." in mantissa:
        int_str, frac_str = mantissa.split(".", 1)
    else:
        int_str, frac_str = mantissa, ""

    if not int_str and not frac_str:
        raise ShardError(f"Numeric empty in {raw!r} (22003)")
    if not all("0" <= c <= "9" for c in int_str) or not all("0" <= c <= "9" for c in frac_str):
        raise ShardError(f"Invalid numeric digit in {raw!r} (22003)")

    digits = int_str + frac_str
    lead_trim = digits.lstrip("0")
    if not lead_trim:
        return "0"

    raw_scale = len(frac_str) - exp_val
    trimmed = lead_trim.rstrip("0")
    trailing_zeros = len(lead_trim) - len(trimmed)
    final_scale = raw_scale - trailing_zeros

    coeff_digits = trimmed
    if final_scale < 0:
        extra = -final_scale
        if len(coeff_digits) + extra > 30:
            raise ShardError(f"Numeric overflow in {raw!r} (22003)")
        coeff_digits += "0" * extra
        eff_scale = 0
    elif final_scale > 28:
        raise ShardError(f"Numeric scale overflow in {raw!r} (22003)")
    else:
        eff_scale = final_scale

    coeff = int(coeff_digits)
    if coeff > ((1 << 96) - 1):
        raise ShardError(f"Numeric 96-bit overflow in {raw!r} (22003)")

    prefix = "-" if neg else ""
    if eff_scale == 0:
        return prefix + coeff_digits
    if len(coeff_digits) <= eff_scale:
        return f"{prefix}0.{'0' * (eff_scale - len(coeff_digits))}{coeff_digits}"
    split = len(coeff_digits) - eff_scale
    return f"{prefix}{coeff_digits[:split]}.{coeff_digits[split:]}"


def _encode_value(buf: bytearray, val: Any) -> None:
    if val is None:
        buf.append(TAG_NULL)
        return
    if isinstance(val, bool):
        buf.append(TAG_BOOL)
        buf.append(0x01 if val else 0x00)
        return
    if isinstance(val, int):
        if val < -(2**63) or val >= 2**63:
            raise ShardError(f"Integer out of signed 64-bit range: {val}")
        buf.append(TAG_INT)
        buf.extend(struct.pack(">q", val))
        return
    if isinstance(val, float):
        buf.append(TAG_FLOAT8)
        if math.isnan(val):
            buf.extend(struct.pack(">Q", 0x7FF8000000000000))
        elif val == 0.0:
            buf.extend(b"\x00" * 8)
        else:
            buf.extend(struct.pack(">d", val))
        return
    if isinstance(val, (ShardNumeric, _decimal.Decimal)):
        raw_str = val.value if isinstance(val, ShardNumeric) else str(val)
        canon = normalize_decimal_text(raw_str).encode("utf-8")
        buf.append(TAG_NUMERIC)
        buf.extend(struct.pack(">I", len(canon)))
        buf.extend(canon)
        return
    if isinstance(val, ShardChar):
        raw = val.value.rstrip(" ").encode("utf-8")
        buf.append(TAG_TEXT)
        buf.extend(struct.pack(">I", len(raw)))
        buf.extend(raw)
        return
    if isinstance(val, str):
        raw = val.encode("utf-8")
        buf.append(TAG_TEXT)
        buf.extend(struct.pack(">I", len(raw)))
        buf.extend(raw)
        return
    if isinstance(val, (bytes, bytearray, memoryview)):
        raw = bytes(val)
        buf.append(TAG_BYTES)
        buf.extend(struct.pack(">I", len(raw)))
        buf.extend(raw)
        return
    if isinstance(val, ShardDate):
        d = _dt.date.fromisoformat(val.value)
        days = (d - _dt.date(1970, 1, 1)).days + _DAYS_FROM_0001_TO_1970
        buf.append(TAG_DATE)
        buf.extend(struct.pack(">i", days))
        return
    if isinstance(val, ShardTimestamp):
        if isinstance(val.value, int):
            micros = val.value
        else:
            dt = _dt.datetime.fromisoformat(str(val.value).replace("Z", "+00:00"))
            if dt.tzinfo is not None:
                dt = dt.astimezone(_dt.timezone.utc).replace(tzinfo=None)
            delta = dt - _dt.datetime(1970, 1, 1)
            micros = (delta.days * 86_400 + delta.seconds) * 1_000_000 + delta.microseconds
        buf.append(TAG_TIMESTAMP)
        buf.extend(struct.pack(">q", micros))
        return
    if isinstance(val, ShardTime):
        buf.append(TAG_TIME)
        buf.extend(struct.pack(">q", val.microseconds))
        return
    if isinstance(val, _dt.time):
        micros = ((val.hour * 3600 + val.minute * 60 + val.second) * 1_000_000) + val.microsecond
        buf.append(TAG_TIME)
        buf.extend(struct.pack(">q", micros))
        return
    if isinstance(val, _dt.datetime):
        dt = val.astimezone(_dt.timezone.utc).replace(tzinfo=None) if val.tzinfo is not None else val
        delta = dt - _dt.datetime(1970, 1, 1)
        micros = (delta.days * 86_400 + delta.seconds) * 1_000_000 + delta.microseconds
        buf.append(TAG_TIMESTAMP)
        buf.extend(struct.pack(">q", micros))
        return
    if isinstance(val, _dt.date):
        days = (val - _dt.date(1970, 1, 1)).days + _DAYS_FROM_0001_TO_1970
        buf.append(TAG_DATE)
        buf.extend(struct.pack(">i", days))
        return
    if isinstance(val, _uuid.UUID):
        buf.append(TAG_UUID)
        buf.extend(val.bytes)
        return

    raise ShardError(f"Unsupported shard key value type: {type(val).__name__}")


def encode_hdb_slot_v1(values: Sequence[Any]) -> bytes:
    """Encode a composite shard key tuple into canonical hdb_slot_v1 / partition_hash_v1 bytes."""
    buf = bytearray()
    for val in values:
        _encode_value(buf, val)
    return bytes(buf)


def hash_hdb_slot_v1(values: Sequence[Any]) -> tuple[int, int]:
    """Compute (xxh64_u64, slot_id_0_to_16383) matching Proxy's HDBSlotV1 algorithm."""
    encoded = encode_hdb_slot_v1(values)
    digest = xxh64(encoded, 0)
    return digest, digest & (TOTAL_SHARD_SLOTS - 1)


def shard_slot(values: Sequence[Any]) -> int:
    """Return the 0..16383 consistent shard slot for the given partition key tuple."""
    return hash_hdb_slot_v1(values)[1]


def parse_shard_error_detail(sql_state: str, detail: str) -> Optional[dict[str, Any]]:
    """Parse structured DETAIL JSON from Proxy/Nano HDB01..HDB06 or HD001..HD003 errors."""
    if sql_state not in {"HDB01", "HDB02", "HDB03", "HDB04", "HDB05", "HDB06", "HD001", "HD002", "HD003"}:
        return None
    out: dict[str, Any] = {
        "sqlstate": sql_state,
        "retryable": sql_state in {"HDB01", "HDB02", "HD001", "HD002"},
    }
    try:
        parsed = json.loads(detail)
        if isinstance(parsed, dict):
            out.update(parsed)
    except Exception:
        pass
    out["sqlstate"] = sql_state
    return out
