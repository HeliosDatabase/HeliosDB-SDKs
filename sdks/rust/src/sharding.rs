//! 16,384-slot `partition_hash_v1` / `hdb_slot_v1` sharding and SQLSTATE classifiers.

use crate::error::{Error, Result};
use serde::Deserialize;

pub const HDB_SLOT_COUNT: u64 = 16_384;
pub const HDB_SLOT_MASK: u64 = HDB_SLOT_COUNT - 1;

const PRIME64_1: u64 = 0x9E37_79B1_85EB_CA87;
const PRIME64_2: u64 = 0xC2B2_AE3D_27D4_EB4F;
const PRIME64_3: u64 = 0x1656_67B1_9E37_79F9;
const PRIME64_4: u64 = 0x85EB_CA77_C2B2_AE63;
const PRIME64_5: u64 = 0x27D4_EB2F_1656_67C5;

#[inline]
fn xxh64_round(acc: u64, input: u64) -> u64 {
    acc.wrapping_add(input.wrapping_mul(PRIME64_2))
        .rotate_left(31)
        .wrapping_mul(PRIME64_1)
}

#[inline]
fn xxh64_merge_round(acc: u64, val: u64) -> u64 {
    let acc = acc ^ xxh64_round(0, val);
    acc.wrapping_mul(PRIME64_1).wrapping_add(PRIME64_4)
}

/// Pure-Rust XXH64 matching Nano/Proxy `partition_hash_v1`.
pub fn xxh64(seed: u64, input: &[u8]) -> u64 {
    let len = input.len();
    let mut pos = 0usize;
    let mut h64: u64;

    if len >= 32 {
        let mut v1 = seed.wrapping_add(PRIME64_1).wrapping_add(PRIME64_2);
        let mut v2 = seed.wrapping_add(PRIME64_2);
        let mut v3 = seed;
        let mut v4 = seed.wrapping_sub(PRIME64_1);
        while pos + 32 <= len {
            v1 = xxh64_round(v1, u64::from_le_bytes(input[pos..pos + 8].try_into().unwrap()));
            v2 = xxh64_round(v2, u64::from_le_bytes(input[pos + 8..pos + 16].try_into().unwrap()));
            v3 = xxh64_round(v3, u64::from_le_bytes(input[pos + 16..pos + 24].try_into().unwrap()));
            v4 = xxh64_round(v4, u64::from_le_bytes(input[pos + 24..pos + 32].try_into().unwrap()));
            pos += 32;
        }
        h64 = v1
            .rotate_left(1)
            .wrapping_add(v2.rotate_left(7))
            .wrapping_add(v3.rotate_left(12))
            .wrapping_add(v4.rotate_left(18));
        h64 = xxh64_merge_round(h64, v1);
        h64 = xxh64_merge_round(h64, v2);
        h64 = xxh64_merge_round(h64, v3);
        h64 = xxh64_merge_round(h64, v4);
    } else {
        h64 = seed.wrapping_add(PRIME64_5);
    }

    h64 = h64.wrapping_add(len as u64);

    while pos + 8 <= len {
        let k1 = xxh64_round(0, u64::from_le_bytes(input[pos..pos + 8].try_into().unwrap()));
        h64 ^= k1;
        h64 = h64.rotate_left(27).wrapping_mul(PRIME64_1).wrapping_add(PRIME64_4);
        pos += 8;
    }

    if pos + 4 <= len {
        let v = u32::from_le_bytes(input[pos..pos + 4].try_into().unwrap()) as u64;
        h64 ^= v.wrapping_mul(PRIME64_1);
        h64 = h64.rotate_left(23).wrapping_mul(PRIME64_2).wrapping_add(PRIME64_3);
        pos += 4;
    }

    while pos < len {
        h64 ^= (input[pos] as u64).wrapping_mul(PRIME64_5);
        h64 = h64.rotate_left(11).wrapping_mul(PRIME64_1);
        pos += 1;
    }

    h64 ^= h64 >> 33;
    h64 = h64.wrapping_mul(PRIME64_2);
    h64 ^= h64 >> 29;
    h64 = h64.wrapping_mul(PRIME64_3);
    h64 ^= h64 >> 32;
    h64
}

#[derive(Debug, Clone, PartialEq)]
pub enum ShardKeyDatum {
    Null,
    Bool(bool),
    Int2(i16),
    Int4(i32),
    Int8(i64),
    Float8(f64),
    Numeric(String),
    Text { value: String, char_trimmed: bool },
    Bytes(Vec<u8>),
    Date(i32),
    TimestampMicros(i64),
    TimeMicros(i64),
    Uuid([u8; 16]),
}

pub fn normalize_decimal_text(raw: &str) -> Result<String> {
    let s = raw.trim();
    let lower = s.to_ascii_lowercase();
    if s.is_empty()
        || matches!(
            lower.as_str(),
            "nan" | "inf" | "+inf" | "-inf" | "infinity" | "+infinity" | "-infinity"
        )
    {
        return Err(Error::InvalidInput(format!("numeric {raw:?} out of range")));
    }
    let (neg, unsigned) = if let Some(r) = s.strip_prefix('-') {
        (true, r)
    } else if let Some(r) = s.strip_prefix('+') {
        (false, r)
    } else {
        (false, s)
    };
    let (mantissa, exp_val) = if let Some((m, e)) = unsigned.split_once(['e', 'E']) {
        let exp: i32 = e
            .parse()
            .map_err(|_| Error::InvalidInput(format!("invalid numeric exponent in {raw:?}")))?;
        (m, exp)
    } else {
        (unsigned, 0)
    };
    let (int_str, frac_str) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    if (int_str.is_empty() && frac_str.is_empty())
        || !int_str.bytes().all(|b| b.is_ascii_digit())
        || !frac_str.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(Error::InvalidInput(format!("invalid numeric {raw:?}")));
    }

    let mut digits = String::with_capacity(int_str.len() + frac_str.len());
    digits.push_str(int_str);
    digits.push_str(frac_str);
    let lead = digits.trim_start_matches('0');
    if lead.is_empty() {
        return Ok("0".to_string());
    }
    let raw_scale = (frac_str.len() as i64) - (exp_val as i64);
    let trimmed = lead.trim_end_matches('0');
    let trailing = lead.len() - trimmed.len();
    let final_scale = raw_scale - (trailing as i64);
    let mut coeff_digits = trimmed.to_string();
    let eff_scale: usize = if final_scale < 0 {
        let extra = usize::try_from(-final_scale)
            .map_err(|_| Error::InvalidInput(format!("numeric overflow {raw:?}")))?;
        if coeff_digits.len() + extra > 30 {
            return Err(Error::InvalidInput(format!("numeric overflow {raw:?}")));
        }
        coeff_digits.extend(std::iter::repeat('0').take(extra));
        0
    } else if final_scale > 28 {
        return Err(Error::InvalidInput(format!("numeric scale overflow {raw:?}")));
    } else {
        final_scale as usize
    };
    let coeff: u128 = coeff_digits
        .parse()
        .map_err(|_| Error::InvalidInput(format!("numeric overflow {raw:?}")))?;
    if coeff > ((1u128 << 96) - 1) {
        return Err(Error::InvalidInput(format!("numeric 96-bit overflow {raw:?}")));
    }
    let mut out = String::new();
    if neg {
        out.push('-');
    }
    if eff_scale == 0 {
        out.push_str(&coeff_digits);
    } else if coeff_digits.len() <= eff_scale {
        out.push_str("0.");
        for _ in 0..(eff_scale - coeff_digits.len()) {
            out.push('0');
        }
        out.push_str(&coeff_digits);
    } else {
        let split = coeff_digits.len() - eff_scale;
        out.push_str(&coeff_digits[..split]);
        out.push('.');
        out.push_str(&coeff_digits[split..]);
    }
    Ok(out)
}

pub fn parse_proleptic_date(s: &str) -> Result<i32> {
    let parts: Vec<&str> = s.trim().split('-').collect();
    if parts.len() != 3 {
        return Err(Error::InvalidInput(format!("expected YYYY-MM-DD, got {s:?}")));
    }
    let y: i64 = parts[0]
        .parse()
        .map_err(|_| Error::InvalidInput(format!("invalid year in {s:?}")))?;
    let m: i64 = parts[1]
        .parse()
        .map_err(|_| Error::InvalidInput(format!("invalid month in {s:?}")))?;
    let d: i64 = parts[2]
        .parse()
        .map_err(|_| Error::InvalidInput(format!("invalid day in {s:?}")))?;
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return Err(Error::InvalidInput(format!("date out of range {s:?}")));
    }
    let yr = if m <= 2 { y - 1 } else { y };
    let era = yr.div_euclid(400);
    let yoe = yr.rem_euclid(400);
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let unix_days = era * 146_097 + doe - 719_468;
    Ok((unix_days + 719_163) as i32)
}

pub fn canonical_key_bytes(keys: &[ShardKeyDatum]) -> Result<Vec<u8>> {
    let mut out = Vec::with_capacity(keys.len() * 12);
    for k in keys {
        match k {
            ShardKeyDatum::Null => out.push(0x00),
            ShardKeyDatum::Bool(b) => {
                out.push(0x01);
                out.push(u8::from(*b));
            }
            ShardKeyDatum::Int2(v) => {
                out.push(0x02);
                out.extend_from_slice(&(*v as i64).to_be_bytes());
            }
            ShardKeyDatum::Int4(v) => {
                out.push(0x02);
                out.extend_from_slice(&(*v as i64).to_be_bytes());
            }
            ShardKeyDatum::Int8(v) => {
                out.push(0x02);
                out.extend_from_slice(&v.to_be_bytes());
            }
            ShardKeyDatum::Float8(v) => {
                out.push(0x03);
                let bits = if v.is_nan() {
                    0x7ff8_0000_0000_0000u64
                } else if *v == 0.0 {
                    0u64
                } else {
                    v.to_bits()
                };
                out.extend_from_slice(&bits.to_be_bytes());
            }
            ShardKeyDatum::Numeric(raw) => {
                let norm = normalize_decimal_text(raw)?;
                out.push(0x04);
                out.extend_from_slice(&(norm.len() as u32).to_be_bytes());
                out.extend_from_slice(norm.as_bytes());
            }
            ShardKeyDatum::Text { value, char_trimmed } => {
                let sliced = if *char_trimmed {
                    value.trim_end_matches(' ')
                } else {
                    value.as_str()
                };
                out.push(0x05);
                out.extend_from_slice(&(sliced.len() as u32).to_be_bytes());
                out.extend_from_slice(sliced.as_bytes());
            }
            ShardKeyDatum::Bytes(b) => {
                out.push(0x06);
                out.extend_from_slice(&(b.len() as u32).to_be_bytes());
                out.extend_from_slice(b);
            }
            ShardKeyDatum::Date(d) => {
                out.push(0x07);
                out.extend_from_slice(&d.to_be_bytes());
            }
            ShardKeyDatum::TimestampMicros(u) => {
                out.push(0x08);
                out.extend_from_slice(&u.to_be_bytes());
            }
            ShardKeyDatum::TimeMicros(u) => {
                out.push(0x09);
                out.extend_from_slice(&u.to_be_bytes());
            }
            ShardKeyDatum::Uuid(u) => {
                out.push(0x0a);
                out.extend_from_slice(u);
            }
        }
    }
    Ok(out)
}

/// Compute `(hash_u64, slot_0_to_16383)` using `hdb_slot_v1` / `partition_hash_v1`.
pub fn hdb_slot_v1(keys: &[ShardKeyDatum]) -> Result<(u64, u16)> {
    let bytes = canonical_key_bytes(keys)?;
    let hash = xxh64(0, &bytes);
    Ok((hash, (hash & HDB_SLOT_MASK) as u16))
}

#[derive(Debug, Clone, Deserialize)]
pub struct ShardErrorDetail {
    #[serde(default)]
    pub sqlstate: String,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub cluster_id: Option<String>,
    #[serde(default)]
    pub shard_id: Option<String>,
    #[serde(default)]
    pub slot: Option<u16>,
    #[serde(default)]
    pub owner_shard_id: Option<String>,
    #[serde(default)]
    pub shard_map_version: Option<u64>,
    #[serde(default)]
    pub authority_epoch: Option<u64>,
    #[serde(default)]
    pub retryable: bool,
}

pub fn parse_shard_error(sqlstate: &str, detail: &str) -> Option<ShardErrorDetail> {
    if !matches!(
        sqlstate,
        "HDB01" | "HDB02" | "HDB03" | "HDB04" | "HDB05" | "HDB06" | "HD001" | "HD002" | "HD003"
    ) {
        return None;
    }
    let mut parsed: ShardErrorDetail = serde_json::from_str(detail).unwrap_or(ShardErrorDetail {
        sqlstate: sqlstate.to_string(),
        error: None,
        reason: None,
        cluster_id: None,
        shard_id: None,
        slot: None,
        owner_shard_id: None,
        shard_map_version: None,
        authority_epoch: None,
        retryable: false,
    });
    parsed.sqlstate = sqlstate.to_string();
    parsed.retryable = matches!(sqlstate, "HDB01" | "HDB02" | "HD001" | "HD002");
    Some(parsed)
}
