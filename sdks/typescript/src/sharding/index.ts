/**
 * HeliosDB Proxy hdb_slot_v1 / partition_hash_v1 consistent shard hashing & XXH64.
 */

export const TOTAL_SHARD_SLOTS = 16384;
const DAYS_FROM_0001_TO_1970 = 719163;

const PRIME64_1 = 0x9e3779b185ebca87n;
const PRIME64_2 = 0xc2b2ae3d27d4eb4fn;
const PRIME64_3 = 0x165667b19e3779f9n;
const PRIME64_4 = 0x85ebca77c2b2ae63n;
const PRIME64_5 = 0x27d4eb2f165667c5n;
const MASK64 = 0xffffffffffffffffn;

export class ShardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ShardError';
  }
}

export type ShardKeyValue =
  | null
  | boolean
  | number
  | bigint
  | string
  | Uint8Array
  | { kind: 'null' }
  | { kind: 'bool'; value: boolean }
  | { kind: 'int'; value: bigint | number }
  | { kind: 'float8'; value: number }
  | { kind: 'numeric'; value: string }
  | { kind: 'text'; value: string }
  | { kind: 'char'; value: string }
  | { kind: 'bytes'; value: Uint8Array }
  | { kind: 'date'; value: string }
  | { kind: 'timestamp'; value: bigint | number | string }
  | { kind: 'time'; micros: bigint | number }
  | { kind: 'uuid'; value: string | Uint8Array };

function rotl64(val: bigint, r: bigint): bigint {
  const x = val & MASK64;
  return ((x << r) | (x >> (64n - r))) & MASK64;
}

function xxh64Round(acc: bigint, lane: bigint): bigint {
  let a = (acc + ((lane * PRIME64_2) & MASK64)) & MASK64;
  a = rotl64(a, 31n);
  return (a * PRIME64_1) & MASK64;
}

function xxh64MergeRound(acc: bigint, val: bigint): bigint {
  const a = (acc ^ xxh64Round(0n, val)) & MASK64;
  return ((a * PRIME64_1) + PRIME64_4) & MASK64;
}

export function xxh64(data: Uint8Array, seed = 0n): bigint {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const len = data.byteLength;
  let idx = 0;
  let h: bigint;

  if (len >= 32) {
    let v1 = (seed + PRIME64_1 + PRIME64_2) & MASK64;
    let v2 = (seed + PRIME64_2) & MASK64;
    let v3 = seed & MASK64;
    let v4 = (seed - PRIME64_1) & MASK64;

    while (idx + 32 <= len) {
      v1 = xxh64Round(v1, view.getBigUint64(idx, true));
      v2 = xxh64Round(v2, view.getBigUint64(idx + 8, true));
      v3 = xxh64Round(v3, view.getBigUint64(idx + 16, true));
      v4 = xxh64Round(v4, view.getBigUint64(idx + 24, true));
      idx += 32;
    }
    h = (rotl64(v1, 1n) + rotl64(v2, 7n) + rotl64(v3, 12n) + rotl64(v4, 18n)) & MASK64;
    h = xxh64MergeRound(h, v1);
    h = xxh64MergeRound(h, v2);
    h = xxh64MergeRound(h, v3);
    h = xxh64MergeRound(h, v4);
  } else {
    h = (seed + PRIME64_5) & MASK64;
  }

  h = (h + BigInt(len)) & MASK64;

  while (idx + 8 <= len) {
    h ^= xxh64Round(0n, view.getBigUint64(idx, true));
    h = ((rotl64(h, 27n) * PRIME64_1) + PRIME64_4) & MASK64;
    idx += 8;
  }

  if (idx + 4 <= len) {
    const k1 = BigInt(view.getUint32(idx, true));
    h ^= (k1 * PRIME64_1) & MASK64;
    h = ((rotl64(h, 23n) * PRIME64_2) + PRIME64_3) & MASK64;
    idx += 4;
  }

  while (idx < len) {
    h ^= (BigInt(data[idx]!) * PRIME64_5) & MASK64;
    h = (rotl64(h, 11n) * PRIME64_1) & MASK64;
    idx += 1;
  }

  h ^= h >> 33n;
  h = (h * PRIME64_2) & MASK64;
  h ^= h >> 29n;
  h = (h * PRIME64_3) & MASK64;
  h ^= h >> 32n;
  return h & MASK64;
}

export function normalizeDecimalText(raw: string): string {
  const s = raw.trim();
  const lower = s.toLowerCase();
  if (!s || ['nan', 'inf', '+inf', '-inf', 'infinity', '+infinity', '-infinity'].includes(lower)) {
    throw new ShardError(`Numeric value ${raw} out of range (22003)`);
  }
  let neg = false;
  let unsigned = s;
  if (s.startsWith('-')) {
    neg = true;
    unsigned = s.slice(1);
  } else if (s.startsWith('+')) {
    unsigned = s.slice(1);
  }

  let mantissa = unsigned;
  let expVal = 0;
  const eIdx = unsigned.search(/[eE]/);
  if (eIdx >= 0) {
    mantissa = unsigned.slice(0, eIdx);
    const parsedExp = Number.parseInt(unsigned.slice(eIdx + 1), 10);
    if (!Number.isFinite(parsedExp)) {
      throw new ShardError(`Numeric exponent invalid in ${raw} (22003)`);
    }
    expVal = parsedExp;
  }

  const dotIdx = mantissa.indexOf('.');
  const intStr = dotIdx >= 0 ? mantissa.slice(0, dotIdx) : mantissa;
  const fracStr = dotIdx >= 0 ? mantissa.slice(dotIdx + 1) : '';
  if (!intStr && !fracStr) throw new ShardError(`Numeric empty in ${raw} (22003)`);
  if (!/^\d*$/.test(intStr) || !/^\d*$/.test(fracStr)) {
    throw new ShardError(`Invalid numeric digit in ${raw} (22003)`);
  }

  const digits = intStr + fracStr;
  const leadTrim = digits.replace(/^0+/, '');
  if (!leadTrim) return '0';

  const rawScale = fracStr.length - expVal;
  const coeffTrim = leadTrim.replace(/0+$/, '');
  const trailingZeros = leadTrim.length - coeffTrim.length;
  const finalScale = rawScale - trailingZeros;

  let coeffDigits = coeffTrim;
  let effScale = finalScale;
  if (finalScale < 0) {
    const extra = -finalScale;
    if (coeffDigits.length + extra > 30) throw new ShardError(`Numeric overflow in ${raw} (22003)`);
    coeffDigits += '0'.repeat(extra);
    effScale = 0;
  } else if (finalScale > 28) {
    throw new ShardError(`Numeric scale overflow in ${raw} (22003)`);
  }

  const coeff = BigInt(coeffDigits);
  const maxCoeff = (1n << 96n) - 1n;
  if (coeff > maxCoeff) throw new ShardError(`Numeric 96-bit overflow in ${raw} (22003)`);

  const prefix = neg ? '-' : '';
  if (effScale === 0) return prefix + coeffDigits;
  if (coeffDigits.length <= effScale) {
    return `${prefix}0.${'0'.repeat(effScale - coeffDigits.length)}${coeffDigits}`;
  }
  const split = coeffDigits.length - effScale;
  return `${prefix}${coeffDigits.slice(0, split)}.${coeffDigits.slice(split)}`;
}

function parseProlepticDateDays(ymd: string): number {
  const parts = ymd.trim().split('-');
  if (parts.length !== 3) throw new ShardError(`Invalid date: ${ymd}`);
  const y = Number.parseInt(parts[0]!, 10);
  const m = Number.parseInt(parts[1]!, 10);
  const d = Number.parseInt(parts[2]!, 10);
  if (!Number.isInteger(y) || m < 1 || m > 12 || d < 1 || d > 31) {
    throw new ShardError(`Invalid date: ${ymd}`);
  }
  const ms = Date.UTC(y, m - 1, d);
  const dt = new Date(ms);
  dt.setUTCFullYear(y);
  const unixDays = Math.floor(dt.getTime() / 86400000);
  return unixDays + DAYS_FROM_0001_TO_1970;
}

function pushU32BE(out: number[], v: number): void {
  const b = new ArrayBuffer(4);
  new DataView(b).setUint32(0, v >>> 0, false);
  out.push(...new Uint8Array(b));
}

function pushI32BE(out: number[], v: number): void {
  const b = new ArrayBuffer(4);
  new DataView(b).setInt32(0, v | 0, false);
  out.push(...new Uint8Array(b));
}

function pushI64BE(out: number[], v: bigint): void {
  const b = new ArrayBuffer(8);
  new DataView(b).setBigInt64(0, BigInt.asIntN(64, v), false);
  out.push(...new Uint8Array(b));
}

function parseUuidBytes(val: string | Uint8Array): Uint8Array {
  if (val instanceof Uint8Array) {
    if (val.byteLength !== 16) throw new ShardError('UUID bytes must be 16 bytes');
    return val;
  }
  const hex = val.replace(/-/g, '');
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) throw new ShardError(`Invalid UUID: ${val}`);
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

const textEncoder = new TextEncoder();

export function encodeHdbSlotV1(values: ShardKeyValue[]): Uint8Array {
  const out: number[] = [];

  for (const val of values) {
    if (val === null) {
      out.push(0x00);
      continue;
    }
    if (typeof val === 'boolean') {
      out.push(0x01, val ? 0x01 : 0x00);
      continue;
    }
    if (typeof val === 'bigint') {
      out.push(0x02);
      pushI64BE(out, val);
      continue;
    }
    if (typeof val === 'number') {
      if (Number.isInteger(val) && !Object.is(val, -0)) {
        out.push(0x02);
        pushI64BE(out, BigInt(val));
      } else {
        out.push(0x03);
        const buf = new ArrayBuffer(8);
        const dv = new DataView(buf);
        if (Number.isNaN(val)) {
          dv.setBigUint64(0, 0x7ff8000000000000n, false);
        } else if (val === 0) {
          dv.setBigUint64(0, 0n, false);
        } else {
          dv.setFloat64(0, val, false);
        }
        out.push(...new Uint8Array(buf));
      }
      continue;
    }
    if (typeof val === 'string') {
      const encoded = textEncoder.encode(val);
      out.push(0x05);
      pushU32BE(out, encoded.byteLength);
      out.push(...encoded);
      continue;
    }
    if (val instanceof Uint8Array) {
      out.push(0x06);
      pushU32BE(out, val.byteLength);
      out.push(...val);
      continue;
    }
    if (typeof val === 'object' && 'kind' in val) {
      switch (val.kind) {
        case 'null':
          out.push(0x00);
          break;
        case 'bool':
          out.push(0x01, val.value ? 0x01 : 0x00);
          break;
        case 'int':
          out.push(0x02);
          pushI64BE(out, BigInt(val.value));
          break;
        case 'float8': {
          out.push(0x03);
          const buf = new ArrayBuffer(8);
          const dv = new DataView(buf);
          if (Number.isNaN(val.value)) dv.setBigUint64(0, 0x7ff8000000000000n, false);
          else if (val.value === 0) dv.setBigUint64(0, 0n, false);
          else dv.setFloat64(0, val.value, false);
          out.push(...new Uint8Array(buf));
          break;
        }
        case 'numeric': {
          const norm = textEncoder.encode(normalizeDecimalText(val.value));
          out.push(0x04);
          pushU32BE(out, norm.byteLength);
          out.push(...norm);
          break;
        }
        case 'text': {
          const bytes = textEncoder.encode(val.value);
          out.push(0x05);
          pushU32BE(out, bytes.byteLength);
          out.push(...bytes);
          break;
        }
        case 'char': {
          const trimmed = val.value.replace(/ +$/, '');
          const bytes = textEncoder.encode(trimmed);
          out.push(0x05);
          pushU32BE(out, bytes.byteLength);
          out.push(...bytes);
          break;
        }
        case 'bytes':
          out.push(0x06);
          pushU32BE(out, val.value.byteLength);
          out.push(...val.value);
          break;
        case 'date':
          out.push(0x07);
          pushI32BE(out, parseProlepticDateDays(val.value));
          break;
        case 'timestamp': {
          let micros: bigint;
          if (typeof val.value === 'string') {
            micros = BigInt(Date.parse(val.value)) * 1000n;
          } else {
            micros = BigInt(val.value);
          }
          out.push(0x08);
          pushI64BE(out, micros);
          break;
        }
        case 'time':
          out.push(0x09);
          pushI64BE(out, BigInt(val.micros));
          break;
        case 'uuid':
          out.push(0x0a);
          out.push(...parseUuidBytes(val.value));
          break;
        default:
          throw new ShardError(`Unsupported shard key kind`);
      }
      continue;
    }

    throw new ShardError(`Unsupported shard key value`);
  }

  return new Uint8Array(out);
}

export function hashHdbSlotV1(values: ShardKeyValue[]): { hash: bigint; slot: number } {
  const bytes = encodeHdbSlotV1(values);
  const hash = xxh64(bytes, 0n);
  return { hash, slot: Number(hash & BigInt(TOTAL_SHARD_SLOTS - 1)) };
}

export function shardSlot(values: ShardKeyValue[]): number {
  return hashHdbSlotV1(values).slot;
}
