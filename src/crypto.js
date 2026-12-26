const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export const PBKDF2_ITERATIONS = 600_000;
export const MAX_PLAINTEXT_BYTES = 5_000_000;
export const MAX_CIPHERTEXT_CHARS = 400_000;
export const MAX_CACHE_CIPHERTEXT_CHARS = 4_000_000;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int8Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
const B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LEGACY_DASH_DATE_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
const LEGACY_US_DATE_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const ISO_TS_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|([+-])(\d{2}):(\d{2}))$/;

const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function wrapError(err, fallback) {
  if (err && typeof err.message === 'string' && err.message) return new Error(err.message);
  return new Error(fallback);
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year, month) {
  if (month === 2 && isLeapYear(year)) return 29;
  return MONTH_DAYS[month - 1];
}

function isValidDateParts(year, month, day) {
  if (!Number.isInteger(year) || year < 1 || year > 9999) return false;
  if (!Number.isInteger(month) || month < 1 || month > 12) return false;
  if (!Number.isInteger(day) || day < 1 || day > daysInMonth(year, month)) return false;
  return true;
}

function parseStrictIsoTimestamp(value) {
  if (typeof value !== 'string') return null;
  const m = ISO_TS_RE.exec(value);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (!isValidDateParts(year, month, day)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;

  const frac = m[7] || '';
  const ms = Number((frac + '000').slice(0, 3));

  let offsetMinutes = 0;
  if (m[8] !== 'Z') {
    const sign = m[9] === '-' ? -1 : 1;
    const offHour = Number(m[10]);
    const offMinute = Number(m[11]);
    if (offHour > 14 || offMinute > 59) return null;
    if (offHour === 14 && offMinute !== 0) return null;
    offsetMinutes = sign * (offHour * 60 + offMinute);
  }

  const local = new Date(0);
  local.setUTCFullYear(year, month - 1, day);
  local.setUTCHours(hour, minute, second, ms);
  const utcMs = local.getTime() - offsetMinutes * 60_000;
  if (!Number.isFinite(utcMs)) return null;
  const normalized = new Date(utcMs);
  const utcYear = normalized.getUTCFullYear();
  if (utcYear < 1 || utcYear > 9999) return null;
  return normalized.toISOString();
}

export function b64encode(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new Error('b64encode expects Uint8Array');
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const hasB1 = i + 1 < bytes.length;
    const hasB2 = i + 2 < bytes.length;
    const b1 = hasB1 ? bytes[i + 1] : 0;
    const b2 = hasB2 ? bytes[i + 2] : 0;
    out += B64_ALPHABET[b0 >>> 2];
    out += B64_ALPHABET[((b0 & 0x03) << 4) | (b1 >>> 4)];
    out += hasB1 ? B64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >>> 6)] : '=';
    out += hasB2 ? B64_ALPHABET[b2 & 0x3f] : '=';
  }
  return out;
}

export function b64decode(str) {
  if (typeof str !== 'string') throw new Error('Invalid base64');
  if (!B64_RE.test(str)) throw new Error('Invalid base64');
  const len = str.length;
  if (len === 0) return new Uint8Array(0);

  if (str.endsWith('==')) {
    if ((B64_LOOKUP[str.charCodeAt(len - 3)] & 0x0f) !== 0) throw new Error('Non-canonical base64');
  } else if (str.endsWith('=')) {
    if ((B64_LOOKUP[str.charCodeAt(len - 2)] & 0x03) !== 0) throw new Error('Non-canonical base64');
  }

  const pad = str.endsWith('==') ? 2 : str.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((len / 4) * 3 - pad);
  let p = 0;
  for (let i = 0; i < len; i += 4) {
    const c0 = B64_LOOKUP[str.charCodeAt(i)];
    const c1 = B64_LOOKUP[str.charCodeAt(i + 1)];
    const c2 = str.charCodeAt(i + 2) === 61 ? 0 : B64_LOOKUP[str.charCodeAt(i + 2)];
    const c3 = str.charCodeAt(i + 3) === 61 ? 0 : B64_LOOKUP[str.charCodeAt(i + 3)];
    const n = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (p < out.length) out[p++] = (n >>> 16) & 0xff;
    if (p < out.length) out[p++] = (n >>> 8) & 0xff;
    if (p < out.length) out[p++] = n & 0xff;
  }
  return out;
}

export function bytesEqual(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function importDekKey(raw) {
  if (!(raw instanceof Uint8Array) || raw.length !== 32) {
    throw new Error('DEK must be 32 bytes');
  }
  try {
    return await globalThis.crypto.subtle.importKey(
      'raw',
      raw,
      { name: 'AES-GCM' },
      true,
      ['encrypt', 'decrypt']
    );
  } catch (err) {
    throw wrapError(err, 'DEK import failed');
  }
}

export async function exportDekBytes(key) {
  try {
    const rawBuf = await globalThis.crypto.subtle.exportKey('raw', key);
    const raw = new Uint8Array(rawBuf);
    if (raw.length !== 32) throw new Error('DEK must be 32 bytes');
    return raw;
  } catch (err) {
    throw wrapError(err, 'DEK export failed');
  }
}

export async function generateDek() {
  const raw = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const key = await importDekKey(raw);
  return { key, raw };
}

export async function deriveKek(passphrase, saltB64, iterations, keyVersion) {
  if (typeof passphrase !== 'string') throw new Error('Passphrase must be a string');
  const normalized = passphrase.normalize('NFC');
  const codePoints = Array.from(normalized).length;
  if (codePoints < 12 || codePoints > 1024) {
    throw new Error('Passphrase must be 12 to 1024 characters');
  }
  if (keyVersion !== 1) throw new Error('Unsupported key version');
  if (iterations !== PBKDF2_ITERATIONS) throw new Error('Unsupported KDF iterations');

  const salt = b64decode(saltB64);
  if (salt.length !== 16) throw new Error('Invalid salt');

  let passBytes;
  try {
    passBytes = textEncoder.encode(normalized);
    const baseKey = await globalThis.crypto.subtle.importKey(
      'raw',
      passBytes,
      'PBKDF2',
      false,
      ['deriveKey']
    );
    return await globalThis.crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  } catch (err) {
    throw wrapError(err, 'Key derivation failed');
  } finally {
    if (passBytes) passBytes.fill(0);
  }
}

export function dekAad(userId, keyVersion) {
  return textEncoder.encode(`investo:dek:v1:${userId}:${keyVersion}`);
}

export function recoveryAad(userId, keyVersion) {
  return textEncoder.encode(`investo:dek-recovery:v1:${userId}:${keyVersion}`);
}

export function vaultAad(userId, version) {
  return textEncoder.encode(`investo:vault:v1:${userId}:${version}`);
}

export async function wrapDek(rawDekBytes, kek, aad) {
  if (!(rawDekBytes instanceof Uint8Array) || rawDekBytes.length !== 32) {
    throw new Error('DEK must be 32 bytes');
  }
  if (!(aad instanceof Uint8Array)) throw new Error('AAD must be a Uint8Array');
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
  try {
    const wrappedBuf = await globalThis.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, additionalData: aad },
      kek,
      rawDekBytes
    );
    const wrapped = new Uint8Array(wrappedBuf);
    if (wrapped.length !== 48) throw new Error('DEK wrap failed');
    return { nonce: b64encode(nonce), wrapped: b64encode(wrapped) };
  } catch (err) {
    throw wrapError(err, 'DEK wrap failed');
  }
}

export async function unwrapDek(wrappedB64, nonceB64, kek, aad) {
  if (!(aad instanceof Uint8Array)) throw new Error('AAD must be a Uint8Array');
  const wrapped = b64decode(wrappedB64);
  if (wrapped.length !== 48) throw new Error('Invalid wrapped DEK length');
  const nonce = b64decode(nonceB64);
  if (nonce.length !== 12) throw new Error('Invalid nonce length');
  try {
    const rawBuf = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: nonce, additionalData: aad },
      kek,
      wrapped
    );
    const raw = new Uint8Array(rawBuf);
    if (raw.length !== 32) throw new Error('Invalid DEK length');
    return raw;
  } catch (err) {
    throw wrapError(err, 'DEK unwrap failed');
  }
}

export function generateRecoveryCode() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(20));
  let out = '';
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < bytes.length; i++) {
    acc = (acc << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += CROCKFORD_ALPHABET[(acc >>> bits) & 31];
      acc &= (1 << bits) - 1;
    }
  }
  return out;
}

export function normalizeRecoveryCode(input) {
  if (typeof input !== 'string') throw new Error('Recovery code must be a string');
  const cleaned = input.replace(/[\s-]+/g, '').toUpperCase();
  let out = '';
  for (const ch of cleaned) {
    let mapped = ch;
    if (mapped === 'I' || mapped === 'L') mapped = '1';
    else if (mapped === 'O') mapped = '0';
    if (!CROCKFORD_ALPHABET.includes(mapped)) {
      throw new Error('Invalid recovery code character');
    }
    out += mapped;
  }
  if (out.length !== 32) throw new Error('Recovery code must be 32 characters');
  return out;
}

function bytesStream(bytes, chunkSize = 65_536) {
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      const end = Math.min(offset + chunkSize, bytes.byteLength);
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
    }
  });
}

async function collectStream(stream) {
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      chunks.push(chunk);
      total += chunk.byteLength;
    }
  } catch (err) {
    try {
      await reader.cancel();
    } catch {}
    throw err;
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return out;
}

async function gzipBytes(bytes) {
  const compressed = bytesStream(bytes).pipeThrough(new CompressionStream('gzip'));
  return collectStream(compressed);
}

async function gunzipWithLimit(bytes, maxBytes) {
  const reader = bytesStream(bytes).pipeThrough(new DecompressionStream('gzip')).getReader();
  const chunks = [];
  let total = 0;
  const limitError = new Error('Decompressed vault exceeds 5,000,000 bytes');
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      total += chunk.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {}
        throw limitError;
      }
      chunks.push(chunk);
    }
  } catch (err) {
    if (err === limitError) throw err;
    try {
      await reader.cancel();
    } catch {}
    throw err;
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return out;
}

export async function encryptVault(vaultObj, dekKey, aad) {
  const validation = validateVault(vaultObj);
  if (!validation.ok) throw new Error(validation.error || 'Invalid vault');
  if (!(aad instanceof Uint8Array)) throw new Error('AAD must be a Uint8Array');

  let plaintext;
  try {
    plaintext = textEncoder.encode(JSON.stringify(vaultObj));
  } catch {
    throw new Error('Vault is not serializable');
  }
  if (plaintext.length > MAX_PLAINTEXT_BYTES) {
    throw new Error('Vault plaintext exceeds 5,000,000 bytes');
  }

  let compressed;
  try {
    compressed = await gzipBytes(plaintext);
  } catch (err) {
    throw wrapError(err, 'Compression failed');
  }

  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
  try {
    const ciphertextBuf = await globalThis.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, additionalData: aad },
      dekKey,
      compressed
    );
    return {
      nonce: b64encode(nonce),
      ciphertext: b64encode(new Uint8Array(ciphertextBuf))
    };
  } catch (err) {
    throw wrapError(err, 'Encryption failed');
  }
}

export async function decryptVault(
  nonce,
  ciphertext,
  dekKey,
  aad,
  { maxCiphertextChars = MAX_CIPHERTEXT_CHARS } = {}
) {
  if (!(aad instanceof Uint8Array)) throw new Error('AAD must be a Uint8Array');
  if (typeof maxCiphertextChars !== 'number' || !Number.isFinite(maxCiphertextChars) || maxCiphertextChars < 0) {
    throw new Error('Invalid ciphertext limit');
  }
  if (typeof ciphertext !== 'string') throw new Error('Invalid ciphertext');
  if (ciphertext.length > maxCiphertextChars) throw new Error('Ciphertext exceeds limit');
  const ciphertextBytes = b64decode(ciphertext);
  if (ciphertextBytes.length < 16) throw new Error('Invalid ciphertext');

  if (typeof nonce !== 'string') throw new Error('Invalid nonce');
  const nonceBytes = b64decode(nonce);
  if (nonceBytes.length !== 12) throw new Error('Invalid nonce');

  let compressed;
  try {
    const compressedBuf = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: nonceBytes, additionalData: aad },
      dekKey,
      ciphertextBytes
    );
    compressed = new Uint8Array(compressedBuf);
  } catch (err) {
    throw wrapError(err, 'Decryption failed');
  }

  let plaintextBytes;
  try {
    plaintextBytes = await gunzipWithLimit(compressed, MAX_PLAINTEXT_BYTES);
  } catch (err) {
    throw wrapError(err, 'Decompression failed');
  }

  let text;
  try {
    text = textDecoder.decode(plaintextBytes);
  } catch {
    throw new Error('Decrypted vault is not valid UTF-8');
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Decrypted vault is not valid JSON');
  }
}

export function sanitizeTx(tx) {
  if (!isPlainObject(tx)) return { ok: false, error: 'Transaction must be an object' };
  if (typeof tx.id !== 'string' || !UUID_RE.test(tx.id)) {
    return { ok: false, error: 'Invalid transaction id' };
  }
  if (tx.type !== 'buy' && tx.type !== 'sell' && tx.type !== 'deposit' && tx.type !== 'withdraw') {
    return { ok: false, error: 'Invalid transaction type' };
  }
  if (typeof tx.date !== 'string') return { ok: false, error: 'Invalid date' };
  const dateMatch = DATE_RE.exec(tx.date);
  if (
    !dateMatch ||
    !isValidDateParts(Number(dateMatch[1]), Number(dateMatch[2]), Number(dateMatch[3]))
  ) {
    return { ok: false, error: 'Invalid date' };
  }
  if (typeof tx.ticker !== 'string') return { ok: false, error: 'Invalid ticker' };
  const ticker = tx.ticker.trim();
  if (!ticker) return { ok: false, error: 'Invalid ticker' };

  let price = null;
  if (tx.price !== undefined && tx.price !== null) {
    if (typeof tx.price !== 'number' || !Number.isFinite(tx.price) || tx.price < 0) {
      return { ok: false, error: 'Invalid price' };
    }
    price = tx.price === 0 ? 0 : tx.price;
  }

  const id = tx.id;
  const type = tx.type;
  const date = tx.date;

  if (type === 'buy' || type === 'sell') {
    const hasShares = tx.shares !== undefined && tx.shares !== null;
    const hasEntry = tx.priceAtEntry !== undefined && tx.priceAtEntry !== null;
    if (hasShares || hasEntry) {
      if (!hasShares || !hasEntry) {
        return { ok: false, error: 'Invalid shares/priceAtEntry pair' };
      }
      if (typeof tx.shares !== 'number' || !Number.isFinite(tx.shares) || tx.shares <= 0) {
        return { ok: false, error: 'Invalid shares' };
      }
      if (
        typeof tx.priceAtEntry !== 'number' ||
        !Number.isFinite(tx.priceAtEntry) ||
        tx.priceAtEntry < 0
      ) {
        return { ok: false, error: 'Invalid priceAtEntry' };
      }
      return {
        ok: true,
        tx: {
          id,
          ticker,
          type,
          date,
          shares: tx.shares,
          priceAtEntry: tx.priceAtEntry === 0 ? 0 : tx.priceAtEntry,
          amount: null,
          currency: null,
          price
        }
      };
    }

    if (typeof tx.amount !== 'number' || !Number.isFinite(tx.amount) || tx.amount <= 0) {
      return { ok: false, error: 'Invalid amount' };
    }
    let currency = null;
    if (tx.currency !== undefined && tx.currency !== null) {
      if (typeof tx.currency !== 'string') return { ok: false, error: 'Invalid currency' };
      currency = tx.currency.trim();
      if (!currency) return { ok: false, error: 'Invalid currency' };
    }
    return {
      ok: true,
      tx: {
        id,
        ticker,
        type,
        date,
        shares: null,
        priceAtEntry: null,
        amount: tx.amount,
        currency,
        price
      }
    };
  }

  if (ticker !== '_CASH') {
    return { ok: false, error: 'Deposits and withdrawals must use ticker _CASH' };
  }
  if (
    (tx.shares !== undefined && tx.shares !== null) ||
    (tx.priceAtEntry !== undefined && tx.priceAtEntry !== null)
  ) {
    return { ok: false, error: 'Deposits and withdrawals cannot have shares or priceAtEntry' };
  }
  if (typeof tx.amount !== 'number' || !Number.isFinite(tx.amount) || tx.amount <= 0) {
    return { ok: false, error: 'Invalid amount' };
  }
  let currency = null;
  if (tx.currency !== undefined && tx.currency !== null) {
    if (typeof tx.currency !== 'string') return { ok: false, error: 'Invalid currency' };
    currency = tx.currency.trim();
    if (!currency) return { ok: false, error: 'Invalid currency' };
  }
  return {
    ok: true,
    tx: {
      id,
      ticker: '_CASH',
      type,
      date,
      shares: null,
      priceAtEntry: null,
      amount: tx.amount,
      currency,
      price
    }
  };
}

export function coerceLegacyDate(value) {
  if (typeof value !== 'string') return value;
  let year;
  let month;
  let day;
  let match = LEGACY_DASH_DATE_RE.exec(value);
  if (match) {
    year = Number(match[1]);
    month = Number(match[2]);
    day = Number(match[3]);
  } else {
    match = LEGACY_US_DATE_RE.exec(value);
    if (!match) return value;
    month = Number(match[1]);
    day = Number(match[2]);
    year = Number(match[3]);
  }
  if (!isValidDateParts(year, month, day)) return value;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function validateVaultKeysRow(row, expectedUserId) {
  if (typeof expectedUserId !== 'string' || expectedUserId.length === 0) {
    return { ok: false, error: 'Invalid expected user id' };
  }
  if (!isPlainObject(row)) return { ok: false, error: 'Vault keys row must be an object' };
  if (row.user_id !== expectedUserId) return { ok: false, error: 'Vault keys user mismatch' };
  if (row.kdf !== 'PBKDF2-SHA256') return { ok: false, error: 'Unsupported KDF' };
  if (row.key_version !== 1) return { ok: false, error: 'Unsupported key version' };
  if (row.iterations !== PBKDF2_ITERATIONS) return { ok: false, error: 'Unsupported KDF iterations' };

  const checks = [
    ['salt', 16],
    ['wrapped_dek', 48],
    ['wrapped_nonce', 12],
    ['recovery_salt', 16],
    ['recovery_wrapped_dek', 48],
    ['recovery_nonce', 12]
  ];
  for (const [field, expectedBytes] of checks) {
    const value = row[field];
    if (typeof value !== 'string') return { ok: false, error: `Invalid ${field}` };
    let decoded;
    try {
      decoded = b64decode(value);
    } catch {
      return { ok: false, error: `Invalid ${field}` };
    }
    if (decoded.length !== expectedBytes) return { ok: false, error: `Invalid ${field}` };
  }

  if (!Number.isInteger(row.wrap_seq) || row.wrap_seq < 1) {
    return { ok: false, error: 'Invalid wrap_seq' };
  }

  let createdAt = null;
  if (row.created_at !== undefined && row.created_at !== null) {
    createdAt = parseStrictIsoTimestamp(row.created_at);
    if (!createdAt) return { ok: false, error: 'Invalid created_at' };
  }
  let updatedAt = null;
  if (row.updated_at !== undefined && row.updated_at !== null) {
    updatedAt = parseStrictIsoTimestamp(row.updated_at);
    if (!updatedAt) return { ok: false, error: 'Invalid updated_at' };
  }

  return {
    ok: true,
    keys: {
      user_id: row.user_id,
      kdf: row.kdf,
      key_version: row.key_version,
      iterations: row.iterations,
      salt: row.salt,
      wrapped_dek: row.wrapped_dek,
      wrapped_nonce: row.wrapped_nonce,
      recovery_salt: row.recovery_salt,
      recovery_wrapped_dek: row.recovery_wrapped_dek,
      recovery_nonce: row.recovery_nonce,
      wrap_seq: row.wrap_seq,
      created_at: createdAt,
      updated_at: updatedAt
    }
  };
}

export function validateVault(obj) {
  if (!isPlainObject(obj)) return { ok: false, error: 'Vault must be an object' };
  if (obj.schema !== 1) return { ok: false, error: 'Unsupported vault schema' };
  if (!Array.isArray(obj.portfolios) || obj.portfolios.length === 0) {
    return { ok: false, error: 'Vault portfolios must be a non-empty array' };
  }

  const portfolioIds = new Set();
  const portfolioNames = new Set();
  const transactionIds = new Set();
  const portfolios = [];

  for (let i = 0; i < obj.portfolios.length; i++) {
    const portfolio = obj.portfolios[i];
    if (!isPlainObject(portfolio)) return { ok: false, error: `Invalid portfolio at index ${i}` };
    if (typeof portfolio.id !== 'string' || !UUID_RE.test(portfolio.id)) {
      return { ok: false, error: `Invalid portfolio id at index ${i}` };
    }
    if (portfolioIds.has(portfolio.id)) {
      return { ok: false, error: 'Duplicate portfolio id' };
    }
    portfolioIds.add(portfolio.id);

    if (typeof portfolio.name !== 'string') {
      return { ok: false, error: `Invalid portfolio name at index ${i}` };
    }
    const name = portfolio.name.trim();
    const nameCodePoints = Array.from(name).length;
    if (nameCodePoints < 1 || nameCodePoints > 100) {
      return { ok: false, error: `Invalid portfolio name at index ${i}` };
    }
    if (portfolioNames.has(name)) {
      return { ok: false, error: 'Duplicate portfolio name' };
    }
    portfolioNames.add(name);

    const createdAt = parseStrictIsoTimestamp(portfolio.createdAt);
    if (!createdAt) return { ok: false, error: `Invalid portfolio createdAt at index ${i}` };
    const updatedAt = parseStrictIsoTimestamp(portfolio.updatedAt);
    if (!updatedAt) return { ok: false, error: `Invalid portfolio updatedAt at index ${i}` };

    if (!Array.isArray(portfolio.assets)) {
      return { ok: false, error: `Invalid portfolio assets at index ${i}` };
    }
    const assetTickers = new Set();
    const assets = [];
    for (let j = 0; j < portfolio.assets.length; j++) {
      const asset = portfolio.assets[j];
      if (!isPlainObject(asset)) {
        return { ok: false, error: `Invalid asset at portfolio ${i} index ${j}` };
      }
      if (typeof asset.ticker !== 'string') {
        return { ok: false, error: `Invalid asset ticker at portfolio ${i} index ${j}` };
      }
      const ticker = asset.ticker.trim();
      if (!ticker) {
        return { ok: false, error: `Invalid asset ticker at portfolio ${i} index ${j}` };
      }
      if (assetTickers.has(ticker)) {
        return { ok: false, error: `Duplicate asset ticker at portfolio ${i}` };
      }
      assetTickers.add(ticker);

      if (typeof asset.name !== 'string') {
        return { ok: false, error: `Invalid asset name at portfolio ${i} index ${j}` };
      }
      const assetName = asset.name.trim();
      if (!assetName) {
        return { ok: false, error: `Invalid asset name at portfolio ${i} index ${j}` };
      }

      if (typeof asset.color !== 'string') {
        return { ok: false, error: `Invalid asset color at portfolio ${i} index ${j}` };
      }
      const color = asset.color.trim();
      if (!color) {
        return { ok: false, error: `Invalid asset color at portfolio ${i} index ${j}` };
      }

      let hidden = false;
      if (asset.hidden !== undefined && asset.hidden !== null) {
        if (typeof asset.hidden !== 'boolean') {
          return { ok: false, error: `Invalid asset hidden at portfolio ${i} index ${j}` };
        }
        hidden = asset.hidden;
      }

      assets.push({ ticker, name: assetName, color, hidden });
    }

    if (!Array.isArray(portfolio.transactions)) {
      return { ok: false, error: `Invalid portfolio transactions at index ${i}` };
    }
    const transactions = [];
    for (let k = 0; k < portfolio.transactions.length; k++) {
      const result = sanitizeTx(portfolio.transactions[k]);
      if (!result.ok) {
        return {
          ok: false,
          error: `Invalid transaction at portfolio ${i} index ${k}: ${result.error}`
        };
      }
      if (transactionIds.has(result.tx.id)) {
        return { ok: false, error: 'Duplicate transaction id' };
      }
      transactionIds.add(result.tx.id);
      transactions.push(result.tx);
    }

    portfolios.push({ id: portfolio.id, name, createdAt, updatedAt, assets, transactions });
  }

  return { ok: true, vault: { schema: 1, portfolios } };
}
