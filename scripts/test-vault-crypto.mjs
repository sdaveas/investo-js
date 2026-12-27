import assert from 'node:assert/strict';
import {
  PBKDF2_ITERATIONS,
  MAX_PLAINTEXT_BYTES,
  MAX_CIPHERTEXT_CHARS,
  MAX_CACHE_CIPHERTEXT_CHARS,
  b64encode,
  b64decode,
  bytesEqual,
  generateDek,
  importDekKey,
  exportDekBytes,
  deriveKek,
  dekAad,
  recoveryAad,
  vaultAad,
  wrapDek,
  unwrapDek,
  encryptVault,
  decryptVault,
  generateRecoveryCode,
  normalizeRecoveryCode,
  validateVaultKeysRow,
  validateVault,
  sanitizeTx,
  coerceLegacyDate
} from '../src/crypto.js';
import {
  buildPlainSyncPlan,
  isRegularModeMarked,
  regularViewStatesWithMarker,
  vaultKeysInsertRowFromSession,
} from '../src/plainDb.js';
import {
  NETWORK_TIMEOUT_MS,
  withTimeout,
  normalizeProfilePrefs,
  dedupePortfolioNames,
  normalizeImportedAsset,
  mapLegacyToVault,
  guestLocalToVaultPortfolio,
  getGuestLocalPortfolio,
  readLegacyMirrors,
  diffMirrorAgainstLegacy,
  readVaultCache,
  writeVaultCache,
  clearVaultCache,
  clearCurrentUserLocalKeys,
  sha256Hex,
  readUiPrefs,
  writeUiPrefs,
  exportVaultBackup,
  updateVaultKeys,
  updateProfile
} from '../src/vaultDb.js';

const USER_ID = '11111111-2222-4333-8444-555555555555';
const OTHER_USER_ID = '99999999-8888-4777-8666-555555555555';
const P1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const P2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const P3 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const TX1 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const TX2 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const TX3 = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const TX4 = '12345678-1234-4123-8123-123456789abc';

const ISO_CREATED = '2026-01-01T00:00:00.000Z';
const ISO_UPDATED = '2026-01-02T00:00:00.000Z';

function pseudoBytes(length, seed = 0x12345678) {
  const out = new Uint8Array(length);
  let x = seed >>> 0;
  for (let i = 0; i < length; i++) {
    x = (x ^ (x << 13)) >>> 0;
    x = (x ^ (x >>> 17)) >>> 0;
    x = (x ^ (x << 5)) >>> 0;
    out[i] = x & 0xff;
  }
  return out;
}

function validTx(overrides = {}) {
  return {
    id: TX1,
    ticker: 'AAPL',
    type: 'buy',
    date: '2025-01-02',
    shares: 2,
    priceAtEntry: 100,
    amount: null,
    currency: null,
    price: null,
    ...overrides
  };
}

function validVault() {
  return {
    schema: 1,
    portfolios: [
      {
        id: P1,
        name: 'Main',
        createdAt: ISO_CREATED,
        updatedAt: ISO_UPDATED,
        assets: [{ ticker: 'AAPL', name: 'Apple Inc.', color: '#123456', hidden: false }],
        transactions: [validTx()]
      }
    ]
  };
}

function makePortfolio(overrides = {}) {
  return {
    id: P1,
    name: 'Main',
    createdAt: ISO_CREATED,
    updatedAt: ISO_UPDATED,
    assets: [],
    transactions: [],
    ...overrides
  };
}

function makeVaultWithPortfolio(overrides = {}) {
  return { schema: 1, portfolios: [makePortfolio(overrides)] };
}

async function gzipForTest(bytes) {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    }
  }).pipeThrough(new CompressionStream('gzip'));
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return out;
}

async function testBase64() {
  assert.equal(b64encode(new Uint8Array([102, 111, 111])), 'Zm9v');
  assert.equal(b64encode(new Uint8Array(16)).length, 24);
  assert.ok(b64encode(new Uint8Array(16)).endsWith('=='));
  assert.equal(b64encode(new Uint8Array(12)).length, 16);
  assert.ok(!b64encode(new Uint8Array(12)).includes('='));
  assert.equal(b64encode(new Uint8Array(32)).length, 44);
  assert.ok(b64encode(new Uint8Array(32)).endsWith('='));
  assert.equal(b64encode(new Uint8Array(48)).length, 64);
  assert.ok(!b64encode(new Uint8Array(48)).includes('='));

  for (const len of [0, 1, 2, 3, 4, 5, 6, 31, 32, 33, 256]) {
    const bytes = pseudoBytes(len, len + 7);
    const encoded = b64encode(bytes);
    assert.equal(encoded.length % 4, 0);
    const decoded = b64decode(encoded);
    assert.ok(bytesEqual(decoded, bytes), `roundtrip ${len}`);
  }

  for (const len of [1_000_000, 1_000_001, 1_000_002]) {
    const bytes = pseudoBytes(len, len);
    const decoded = b64decode(b64encode(bytes));
    assert.equal(decoded.length, len);
    assert.ok(bytesEqual(decoded, bytes), `large roundtrip ${len}`);
  }

  assert.deepEqual([...b64decode('AA==')], [0]);
  assert.deepEqual([...b64decode('AAA=')], [0, 0]);
  assert.deepEqual([...b64decode('')], []);

  for (const bad of [
    'Zm9v\n',
    'Zm9v ',
    ' Zm9v',
    'Zm9',
    'Zm9v=',
    'AB==',
    'AAB=',
    'Zm9v$',
    'A===',
    '====',
    'Zm 9v'
  ]) {
    assert.throws(() => b64decode(bad), `reject base64 ${JSON.stringify(bad)}`);
  }
  assert.throws(() => b64decode(123));

  assert.equal(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2])), true);
  assert.equal(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3])), false);
  assert.equal(bytesEqual(new Uint8Array([1]), new Uint8Array([1, 0])), false);
  assert.equal(bytesEqual(new Uint8Array([1]), [1]), false);
}

async function testDekAndWrapping() {
  assert.equal(PBKDF2_ITERATIONS, 600_000);
  assert.equal(MAX_PLAINTEXT_BYTES, 5_000_000);
  assert.equal(MAX_CIPHERTEXT_CHARS, 400_000);
  assert.equal(MAX_CACHE_CIPHERTEXT_CHARS, 4_000_000);

  const { key: dekKey, raw: dekRaw } = await generateDek();
  assert.equal(dekKey.extractable, true);
  assert.equal(dekKey.algorithm.name, 'AES-GCM');
  assert.equal(dekRaw.length, 32);
  assert.ok(bytesEqual(await exportDekBytes(dekKey), dekRaw));
  const imported = await importDekKey(dekRaw);
  assert.equal(imported.extractable, true);
  assert.ok(bytesEqual(await exportDekBytes(imported), dekRaw));
  await assert.rejects(importDekKey(new Uint8Array(31)));
  await assert.rejects(importDekKey(new Uint8Array(33)));

  const { key: dekKey2, raw: dekRaw2 } = await generateDek();
  assert.equal(bytesEqual(dekRaw, dekRaw2), false);
  assert.ok(dekKey2);

  const decoder = new TextDecoder();
  assert.equal(decoder.decode(dekAad(USER_ID, 1)), `investo:dek:v1:${USER_ID}:1`);
  assert.equal(decoder.decode(recoveryAad(USER_ID, 1)), `investo:dek-recovery:v1:${USER_ID}:1`);
  assert.equal(decoder.decode(vaultAad(USER_ID, 7)), `investo:vault:v1:${USER_ID}:7`);

  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const salt = b64encode(saltBytes);
  assert.equal(salt.length, 24);
  assert.ok(salt.endsWith('=='));
  assert.match(salt, /^[A-Za-z0-9+/]{22}==$/);
  assert.equal(b64decode(salt).length, 16);

  const PASS = 'café-correct-horse';
  const PASS_NFD = PASS.normalize('NFD');
  assert.notEqual(PASS, PASS_NFD);

  await assert.rejects(deriveKek('short', salt, 600_000, 1));
  await assert.rejects(deriveKek('😀'.repeat(11), salt, 600_000, 1));
  await assert.rejects(deriveKek('a'.repeat(1025), salt, 600_000, 1));
  await assert.rejects(deriveKek(PASS, salt, 600_000, 2));
  await assert.rejects(deriveKek(PASS, salt, 599_999, 1));
  await assert.rejects(deriveKek(PASS, b64encode(new Uint8Array(15)), 600_000, 1));
  await assert.rejects(deriveKek(PASS, salt + '\n', 600_000, 1));

  const kekPass = await deriveKek(PASS, salt, 600_000, 1);
  assert.equal(kekPass.extractable, false);
  assert.equal(kekPass.algorithm.name, 'AES-GCM');
  const kekNfd = await deriveKek(PASS_NFD, salt, 600_000, 1);
  const kekWrong = await deriveKek('wrong-passphrase-123', salt, 600_000, 1);
  const kekTrailing = await deriveKek(`${PASS} `, salt, 600_000, 1);
  const kekLeading = await deriveKek(` ${PASS}`, salt, 600_000, 1);

  const aad = dekAad(USER_ID, 1);
  const wrapped = await wrapDek(dekRaw, kekPass, aad);
  assert.equal(wrapped.nonce.length, 16);
  assert.match(wrapped.nonce, /^[A-Za-z0-9+/]{16}$/);
  assert.ok(!wrapped.nonce.includes('='));
  assert.equal(wrapped.wrapped.length, 64);
  assert.match(wrapped.wrapped, /^[A-Za-z0-9+/]{64}$/);
  assert.ok(!wrapped.wrapped.includes('='));
  assert.equal(b64decode(wrapped.nonce).length, 12);
  assert.equal(b64decode(wrapped.wrapped).length, 48);

  const unwrapped = await unwrapDek(wrapped.wrapped, wrapped.nonce, kekPass, aad);
  assert.equal(unwrapped.length, 32);
  assert.ok(bytesEqual(unwrapped, dekRaw));
  const unwrappedNfd = await unwrapDek(wrapped.wrapped, wrapped.nonce, kekNfd, aad);
  assert.ok(bytesEqual(unwrappedNfd, dekRaw));

  await assert.rejects(unwrapDek(wrapped.wrapped, wrapped.nonce, kekWrong, aad));
  await assert.rejects(unwrapDek(wrapped.wrapped, wrapped.nonce, kekTrailing, aad));
  await assert.rejects(unwrapDek(wrapped.wrapped, wrapped.nonce, kekLeading, aad));
  await assert.rejects(unwrapDek(wrapped.wrapped, wrapped.nonce, kekPass, dekAad(OTHER_USER_ID, 1)));
  await assert.rejects(unwrapDek(wrapped.wrapped, wrapped.nonce, kekPass, recoveryAad(USER_ID, 1)));
  await assert.rejects(unwrapDek(wrapped.wrapped, wrapped.nonce, kekPass, dekAad(USER_ID, 2)));

  const wrongNonce = b64encode(crypto.getRandomValues(new Uint8Array(12)));
  await assert.rejects(unwrapDek(wrapped.wrapped, wrongNonce, kekPass, aad));
  await assert.rejects(unwrapDek(wrapped.wrapped + '\n', wrapped.nonce, kekPass, aad));
  await assert.rejects(unwrapDek(b64encode(new Uint8Array(47)), wrapped.nonce, kekPass, aad));
  await assert.rejects(unwrapDek(wrapped.wrapped, b64encode(new Uint8Array(11)), kekPass, aad));
  await assert.rejects(wrapDek(new Uint8Array(31), kekPass, aad));

  // Recovery code format and normalization.
  for (let i = 0; i < 12; i++) {
    const code = generateRecoveryCode();
    assert.equal(code.length, 32);
    assert.match(code, /^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{32}$/);
    assert.equal(normalizeRecoveryCode(code), code);
    const formatted = code
      .toLowerCase()
      .match(/.{1,4}/g)
      .join('- ')
      .replace(/-/g, ' - ');
    assert.equal(normalizeRecoveryCode(formatted), code);
  }

  const mapped = `${'O'.repeat(4)}${'I'.repeat(4)}${'L'.repeat(4)}${'0'.repeat(20)}`;
  assert.equal(mapped.length, 32);
  const formattedMapped = mapped.toLowerCase().replace(/(.{4})/g, '$1- ');
  assert.equal(
    normalizeRecoveryCode(formattedMapped),
    `${'0'.repeat(4)}${'1'.repeat(8)}${'0'.repeat(20)}`
  );
  assert.equal(normalizeRecoveryCode('0'.repeat(32)), '0'.repeat(32));

  assert.throws(() => normalizeRecoveryCode(`${'U'}${'A'.repeat(31)}`));
  assert.throws(() => normalizeRecoveryCode(`${'u'}${'a'.repeat(31)}`));
  assert.throws(() => normalizeRecoveryCode('A'.repeat(31)));
  assert.throws(() => normalizeRecoveryCode('A'.repeat(33)));
  assert.throws(() => normalizeRecoveryCode(`${'@'}${'A'.repeat(31)}`));
  assert.throws(() => normalizeRecoveryCode(123));

  // Recovery wrapping uses a separate salt/AAD and cannot cross-unwrap with passphrase AAD.
  const recoverySalt = b64encode(crypto.getRandomValues(new Uint8Array(16)));
  assert.equal(recoverySalt.length, 24);
  assert.ok(recoverySalt.endsWith('=='));
  const recoveryCode = generateRecoveryCode();
  const recoveryKek = await deriveKek(
    normalizeRecoveryCode(recoveryCode),
    recoverySalt,
    600_000,
    1
  );
  const recAad = recoveryAad(USER_ID, 1);
  const recoveryWrapped = await wrapDek(dekRaw, recoveryKek, recAad);
  assert.equal(recoveryWrapped.wrapped.length, 64);
  assert.equal(recoveryWrapped.nonce.length, 16);
  const recovered = await unwrapDek(
    recoveryWrapped.wrapped,
    recoveryWrapped.nonce,
    recoveryKek,
    recAad
  );
  assert.ok(bytesEqual(recovered, dekRaw));
  await assert.rejects(unwrapDek(recoveryWrapped.wrapped, recoveryWrapped.nonce, recoveryKek, aad));
  await assert.rejects(unwrapDek(wrapped.wrapped, wrapped.nonce, kekPass, recAad));
  await assert.rejects(
    unwrapDek(recoveryWrapped.wrapped, recoveryWrapped.nonce, kekPass, recAad)
  );

  dekRaw.fill(0);
  dekRaw2.fill(0);
}

function makeKeysRow() {
  return {
    user_id: USER_ID,
    kdf: 'PBKDF2-SHA256',
    key_version: 1,
    iterations: 600_000,
    salt: b64encode(pseudoBytes(16, 101)),
    wrapped_dek: b64encode(pseudoBytes(48, 102)),
    wrapped_nonce: b64encode(pseudoBytes(12, 103)),
    recovery_salt: b64encode(pseudoBytes(16, 104)),
    recovery_wrapped_dek: b64encode(pseudoBytes(48, 105)),
    recovery_nonce: b64encode(pseudoBytes(12, 106)),
    wrap_seq: 4,
    created_at: '2026-01-01T12:34:56.123456+02:00',
    updated_at: '2026-01-01T10:34:56Z',
    extra: 'dropped'
  };
}

function testValidateVaultKeysRow() {
  const row = makeKeysRow();
  const ok = validateVaultKeysRow(row, USER_ID);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.keys, {
    user_id: USER_ID,
    kdf: 'PBKDF2-SHA256',
    key_version: 1,
    iterations: 600_000,
    salt: row.salt,
    wrapped_dek: row.wrapped_dek,
    wrapped_nonce: row.wrapped_nonce,
    recovery_salt: row.recovery_salt,
    recovery_wrapped_dek: row.recovery_wrapped_dek,
    recovery_nonce: row.recovery_nonce,
    wrap_seq: 4,
    created_at: '2026-01-01T10:34:56.123Z',
    updated_at: '2026-01-01T10:34:56.000Z'
  });

  const missingTs = structuredClone(row);
  delete missingTs.created_at;
  missingTs.updated_at = null;
  const missingRes = validateVaultKeysRow(missingTs, USER_ID);
  assert.equal(missingRes.ok, true);
  assert.equal(missingRes.keys.created_at, null);
  assert.equal(missingRes.keys.updated_at, null);

  const exact = validateVaultKeysRow({ ...row, created_at: null, updated_at: undefined }, USER_ID);
  assert.equal(exact.ok, true);
  assert.equal(exact.keys.created_at, null);
  assert.equal(exact.keys.updated_at, null);

  const reject = (mutate, label) => {
    const bad = structuredClone(row);
    mutate(bad);
    const res = validateVaultKeysRow(bad, USER_ID);
    assert.equal(res.ok, false, label);
    assert.equal(typeof res.error, 'string', label);
  };

  assert.equal(validateVaultKeysRow(row, OTHER_USER_ID).ok, false);
  assert.equal(validateVaultKeysRow(row, '').ok, false);
  reject((r) => (r.user_id = OTHER_USER_ID), 'wrong user id');
  reject((r) => (r.kdf = 'scrypt'), 'wrong kdf');
  reject((r) => (r.key_version = 2), 'wrong key_version');
  reject((r) => (r.key_version = '1'), 'string key_version');
  reject((r) => (r.iterations = 599_999), 'wrong iterations');
  reject((r) => (r.iterations = '600000'), 'string iterations');
  reject((r) => (r.salt = r.salt + '\n'), 'salt newline');
  reject((r) => (r.salt = r.salt.slice(0, -2)), 'salt truncated');
  reject((r) => (r.salt = `${'A'.repeat(21)}B==`), 'salt noncanonical');
  reject((r) => (r.salt = b64encode(new Uint8Array(15))), 'salt 15 bytes');
  reject((r) => (r.wrapped_dek = b64encode(new Uint8Array(47))), 'wrapped 47 bytes');
  reject((r) => (r.wrapped_dek = r.wrapped_dek.slice(0, -1)), 'wrapped truncated');
  reject((r) => (r.wrapped_dek = `${r.wrapped_dek.slice(0, -1)}\n`), 'wrapped newline');
  reject((r) => (r.wrapped_nonce = b64encode(new Uint8Array(13))), 'nonce 13 bytes');
  reject((r) => delete r.wrapped_nonce, 'missing nonce');
  reject((r) => (r.recovery_salt = undefined), 'missing recovery_salt');
  reject((r) => (r.recovery_salt = b64encode(new Uint8Array(15))), 'recovery_salt 15 bytes');
  reject((r) => delete r.recovery_wrapped_dek, 'missing recovery_wrapped_dek');
  reject((r) => (r.recovery_wrapped_dek = b64encode(new Uint8Array(47))), 'recovery wrapped 47');
  reject((r) => (r.recovery_nonce = null), 'null recovery_nonce');
  reject((r) => (r.recovery_nonce = b64encode(new Uint8Array(11))), 'recovery_nonce 11');
  reject((r) => (r.recovery_nonce = `${r.recovery_nonce}\n`), 'recovery nonce newline');
  reject((r) => delete r.wrap_seq, 'missing wrap_seq');
  reject((r) => (r.wrap_seq = 0), 'wrap_seq 0');
  reject((r) => (r.wrap_seq = -1), 'wrap_seq negative');
  reject((r) => (r.wrap_seq = 1.5), 'wrap_seq fractional');
  reject((r) => (r.wrap_seq = '1'), 'wrap_seq string');
  reject((r) => (r.created_at = '2026-01-01'), 'created date-only');
  reject((r) => (r.created_at = 123), 'created numeric');
  reject((r) => (r.created_at = '2026-02-31T00:00:00Z'), 'created rollover');
  reject((r) => (r.created_at = '2026-01-01T00:00:00Z\n'), 'created trailing newline');
  reject((r) => (r.created_at = '9999-12-31T23:59:59-14:00'), 'created utc year 10000');
  reject((r) => (r.updated_at = '0001-01-01T00:00:00+14:00'), 'updated utc year 0');
  reject((r) => (r.updated_at = '2026-01-01T00:00:60Z'), 'updated leap second');
  reject((r) => (r.updated_at = 'not-a-timestamp'), 'updated invalid');
  for (const field of [
    'salt',
    'wrapped_dek',
    'wrapped_nonce',
    'recovery_salt',
    'recovery_wrapped_dek',
    'recovery_nonce'
  ]) {
    reject((r) => {
      r[field] = `${r[field]}\n`;
    }, `${field} trailing newline`);
  }

  assert.equal(validateVaultKeysRow(null, USER_ID).ok, false);
  assert.equal(validateVaultKeysRow([], USER_ID).ok, false);
}

function testCoerceLegacyDate() {
  assert.equal(coerceLegacyDate('2025-1-2'), '2025-01-02');
  assert.equal(coerceLegacyDate('2025-12-31'), '2025-12-31');
  assert.equal(coerceLegacyDate('0001-1-1'), '0001-01-01');
  assert.equal(coerceLegacyDate('1/2/2025'), '2025-01-02');
  assert.equal(coerceLegacyDate('01/02/2025'), '2025-01-02');
  assert.equal(coerceLegacyDate('12/31/2025'), '2025-12-31');
  assert.equal(coerceLegacyDate('2/29/2024'), '2024-02-29');

  for (const unchanged of [
    ' 2025-1-2',
    '2025-1-2 ',
    ' 1/2/2025',
    '1/2/2025 ',
    '2025-02-30',
    '2025-13-1',
    '2025-0-1',
    '2025-1-0',
    '2/29/2023',
    '0/1/2025',
    '1/0/2025',
    '13/1/2025',
    '0000-1-1',
    '1/2/0000',
    '2025-1-2T00:00:00Z',
    '2025/01/02',
    '',
    '2025-01-02\n'
  ]) {
    assert.equal(coerceLegacyDate(unchanged), unchanged, `unchanged ${JSON.stringify(unchanged)}`);
  }
  assert.equal(coerceLegacyDate(null), null);
  assert.equal(coerceLegacyDate(123), 123);
  const obj = {};
  assert.equal(coerceLegacyDate(obj), obj);
}

function testSanitizeTx() {
  const shareInput = {
    id: TX1,
    ticker: ' AAPL ',
    type: 'buy',
    date: '2025-01-02',
    shares: 1.5,
    priceAtEntry: 0,
    amount: 500,
    currency: 'USD',
    price: 2,
    extra: 'dropped'
  };
  const shareRes = sanitizeTx(shareInput);
  assert.equal(shareRes.ok, true);
  assert.deepEqual(shareRes.tx, {
    id: TX1,
    ticker: 'AAPL',
    type: 'buy',
    date: '2025-01-02',
    shares: 1.5,
    priceAtEntry: 0,
    amount: null,
    currency: null,
    price: 2
  });
  assert.equal('extra' in shareRes.tx, false);
  assert.equal(shareInput.ticker, ' AAPL ');

  const amountRes = sanitizeTx({
    id: TX2,
    ticker: 'MSFT',
    type: 'sell',
    date: '2025-01-02',
    amount: 12.5
  });
  assert.equal(amountRes.ok, true);
  assert.deepEqual(amountRes.tx, {
    id: TX2,
    ticker: 'MSFT',
    type: 'sell',
    date: '2025-01-02',
    shares: null,
    priceAtEntry: null,
    amount: 12.5,
    currency: null,
    price: null
  });

  const amountFormatted = sanitizeTx({
    id: TX2,
    ticker: 'MSFT',
    type: 'buy',
    date: '2025-01-02',
    shares: null,
    priceAtEntry: null,
    amount: 10,
    currency: ' EUR ',
    price: 0
  });
  assert.equal(amountFormatted.ok, true);
  assert.equal(amountFormatted.tx.currency, 'EUR');
  assert.equal(amountFormatted.tx.price, 0);

  const depositRes = sanitizeTx({
    id: TX3,
    ticker: ' _CASH ',
    type: 'deposit',
    date: '2025-01-03',
    amount: 100,
    currency: ' USD ',
    price: 0
  });
  assert.equal(depositRes.ok, true);
  assert.deepEqual(depositRes.tx, {
    id: TX3,
    ticker: '_CASH',
    type: 'deposit',
    date: '2025-01-03',
    shares: null,
    priceAtEntry: null,
    amount: 100,
    currency: 'USD',
    price: 0
  });

  const withdrawRes = sanitizeTx({
    id: TX4,
    ticker: '_CASH',
    type: 'withdraw',
    date: '2025-01-03',
    amount: 25,
    shares: null,
    priceAtEntry: null
  });
  assert.equal(withdrawRes.ok, true);
  assert.equal(withdrawRes.tx.shares, null);
  assert.equal(withdrawRes.tx.priceAtEntry, null);
  assert.equal(withdrawRes.tx.currency, null);
  assert.equal(withdrawRes.tx.price, null);

  const reject = (input, label) => {
    const res = sanitizeTx(input);
    assert.equal(res.ok, false, label);
    assert.equal(typeof res.error, 'string', label);
  };

  reject(null, 'null tx');
  reject([], 'array tx');
  reject('tx', 'string tx');
  reject({ ...validTx(), id: TX1.toUpperCase() }, 'uppercase id');
  reject({ ...validTx(), id: 'not-a-uuid' }, 'bad id');
  reject({ ...validTx(), id: ` ${TX1}` }, 'id whitespace');
  reject({ ...validTx(), id: 123 }, 'numeric id');
  reject({ ...validTx(), type: 'transfer' }, 'bad type');
  reject({ ...validTx(), type: 1 }, 'numeric type');
  reject({ ...validTx(), date: '2025-02-31' }, 'rollover date');
  reject({ ...validTx(), date: '2025-1-02' }, 'unpadded date');
  reject({ ...validTx(), date: '2025-01-02 ' }, 'date whitespace');
  reject({ ...validTx(), date: 20250102 }, 'numeric date');
  reject({ ...validTx(), date: '0000-01-01' }, 'year zero date');
  reject({ ...validTx(), ticker: '   ' }, 'blank ticker');
  reject({ ...validTx(), ticker: 123 }, 'numeric ticker');

  reject({ ...validTx(), shares: 2, priceAtEntry: null, amount: 50 }, 'shares only');
  reject({ ...validTx(), shares: null, priceAtEntry: 0, amount: 50 }, 'entry only');
  reject({ ...validTx(), shares: 2, priceAtEntry: undefined, amount: 50 }, 'missing entry');
  reject({ ...validTx(), shares: 0, priceAtEntry: 100 }, 'shares 0');
  reject({ ...validTx(), shares: -1, priceAtEntry: 100 }, 'shares negative');
  reject({ ...validTx(), shares: Number.NaN, priceAtEntry: 100 }, 'shares NaN');
  reject({ ...validTx(), shares: Infinity, priceAtEntry: 100 }, 'shares Infinity');
  reject({ ...validTx(), shares: '2', priceAtEntry: 100 }, 'shares string');
  reject({ ...validTx(), shares: 2, priceAtEntry: -1 }, 'entry negative');
  reject({ ...validTx(), shares: 2, priceAtEntry: Number.NaN }, 'entry NaN');
  reject({ ...validTx(), shares: 2, priceAtEntry: Infinity }, 'entry Infinity');
  reject({ ...validTx(), shares: 2, priceAtEntry: '100' }, 'entry string');

  for (const amount of [undefined, null, 0, -1, Number.NaN, Infinity, '10']) {
    reject(
      { id: TX1, ticker: 'AAPL', type: 'buy', date: '2025-01-02', amount },
      `invalid amount ${String(amount)}`
    );
  }
  reject(
    { id: TX1, ticker: 'AAPL', type: 'sell', date: '2025-01-02', shares: null, priceAtEntry: null },
    'no branch'
  );
  reject({ ...validTx(), price: -1 }, 'negative price');
  reject({ ...validTx(), price: Number.NaN }, 'NaN price');
  reject({ ...validTx(), price: '1' }, 'string price');
  reject(
    { id: TX1, ticker: 'AAPL', type: 'buy', date: '2025-01-02', amount: 10, currency: 5 },
    'numeric currency'
  );
  reject(
    { id: TX1, ticker: 'AAPL', type: 'buy', date: '2025-01-02', amount: 10, currency: '   ' },
    'blank currency'
  );

  reject(
    { id: TX3, ticker: 'AAPL', type: 'deposit', date: '2025-01-03', amount: 10 },
    'deposit wrong ticker'
  );
  reject(
    { id: TX3, ticker: 'AAPL', type: 'withdraw', date: '2025-01-03', amount: 10 },
    'withdraw wrong ticker'
  );
  reject(
    { id: TX3, ticker: '_CASH', type: 'deposit', date: '2025-01-03', amount: 10, shares: 1 },
    'deposit shares 1'
  );
  reject(
    { id: TX3, ticker: '_CASH', type: 'deposit', date: '2025-01-03', amount: 10, shares: 0 },
    'deposit shares 0'
  );
  reject(
    { id: TX3, ticker: '_CASH', type: 'withdraw', date: '2025-01-03', amount: 10, priceAtEntry: 1 },
    'withdraw entry 1'
  );
  reject(
    { id: TX3, ticker: '_CASH', type: 'withdraw', date: '2025-01-03', amount: 10, priceAtEntry: 0 },
    'withdraw entry 0'
  );
  reject(
    { id: TX3, ticker: '_CASH', type: 'deposit', date: '2025-01-03' },
    'deposit missing amount'
  );
  reject(
    { id: TX3, ticker: '_CASH', type: 'deposit', date: '2025-01-03', amount: 0 },
    'deposit amount 0'
  );
  reject(
    { id: TX3, ticker: '_CASH', type: 'deposit', date: '2025-01-03', amount: 10, currency: 5 },
    'deposit numeric currency'
  );
  reject(
    { id: TX3, ticker: '_CASH', type: 'deposit', date: '2025-01-03', amount: 10, price: -1 },
    'deposit negative price'
  );
}

function testValidateVault() {
  const input = {
    schema: 1,
    extraTop: true,
    portfolios: [
      {
        id: P1,
        name: '  Main  ',
        createdAt: '2026-01-01T00:00:00.123456Z',
        updatedAt: '2026-01-01T02:00:00+02:00',
        extraPortfolio: 1,
        assets: [
          { ticker: ' AAPL ', name: ' Apple Inc. ', color: ' #fff ', hidden: null, extraAsset: 1 },
          { ticker: '_CASH', name: 'Bank', color: 'green' }
        ],
        transactions: [
          {
            id: TX1,
            ticker: ' AAPL ',
            type: 'buy',
            date: '2025-01-01',
            amount: 10,
            currency: ' USD ',
            extraTx: 1
          },
          {
            id: TX2,
            ticker: ' MSFT ',
            type: 'sell',
            date: '2025-01-02',
            shares: 1,
            priceAtEntry: 0
          },
          {
            id: TX3,
            ticker: ' _CASH ',
            type: 'deposit',
            date: '2025-01-03',
            amount: 5
          }
        ]
      }
    ]
  };

  const res = validateVault(input);
  assert.equal(res.ok, true);
  assert.deepEqual(res.vault, {
    schema: 1,
    portfolios: [
      {
        id: P1,
        name: 'Main',
        createdAt: '2026-01-01T00:00:00.123Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        assets: [
          { ticker: 'AAPL', name: 'Apple Inc.', color: '#fff', hidden: false },
          { ticker: '_CASH', name: 'Bank', color: 'green', hidden: false }
        ],
        transactions: [
          {
            id: TX1,
            ticker: 'AAPL',
            type: 'buy',
            date: '2025-01-01',
            shares: null,
            priceAtEntry: null,
            amount: 10,
            currency: 'USD',
            price: null
          },
          {
            id: TX2,
            ticker: 'MSFT',
            type: 'sell',
            date: '2025-01-02',
            shares: 1,
            priceAtEntry: 0,
            amount: null,
            currency: null,
            price: null
          },
          {
            id: TX3,
            ticker: '_CASH',
            type: 'deposit',
            date: '2025-01-03',
            shares: null,
            priceAtEntry: null,
            amount: 5,
            currency: null,
            price: null
          }
        ]
      }
    ]
  });
  assert.equal(input.portfolios[0].name, '  Main  ');
  assert.equal('extraTop' in res.vault, false);
  assert.equal('extraPortfolio' in res.vault.portfolios[0], false);
  assert.equal('extraAsset' in res.vault.portfolios[0].assets[0], false);
  assert.equal('extraTx' in res.vault.portfolios[0].transactions[0], false);

  const accept = (vault, label) => {
    const out = validateVault(vault);
    assert.equal(out.ok, true, label);
    return out.vault;
  };
  const reject = (vault, label) => {
    const out = validateVault(vault);
    assert.equal(out.ok, false, label);
    assert.equal(typeof out.error, 'string', label);
  };

  // Empty assets/transactions arrays are valid; empty portfolios is not.
  accept(makeVaultWithPortfolio(), 'empty assets and transactions');
  reject({ schema: 1, portfolios: [] }, 'empty portfolios');
  reject({ portfolios: [makePortfolio()] }, 'missing schema');
  reject({ schema: 2, portfolios: [makePortfolio()] }, 'wrong schema');
  reject({ schema: '1', portfolios: [makePortfolio()] }, 'string schema');
  reject(null, 'null vault');
  reject([], 'array vault');
  reject({ schema: 1 }, 'missing portfolios');
  reject({ schema: 1, portfolios: 'x' }, 'non-array portfolios');
  reject({ schema: 1, portfolios: [null] }, 'null portfolio');

  // Portfolio ids.
  reject(makeVaultWithPortfolio({ id: P1.toUpperCase() }), 'uppercase portfolio id');
  reject(makeVaultWithPortfolio({ id: ` ${P1}` }), 'whitespace portfolio id');
  reject(makeVaultWithPortfolio({ id: 'bad-id' }), 'bad portfolio id');
  reject(
    { schema: 1, portfolios: [makePortfolio(), makePortfolio()] },
    'duplicate portfolio id'
  );

  // Portfolio names.
  reject(makeVaultWithPortfolio({ name: '   ' }), 'blank portfolio name');
  reject(makeVaultWithPortfolio({ name: 123 }), 'numeric portfolio name');
  reject(makeVaultWithPortfolio({ name: 'a'.repeat(101) }), 'overlong portfolio name');
  reject(makeVaultWithPortfolio({ name: '😀'.repeat(101) }), 'overlong code point name');
  const hundred = accept(makeVaultWithPortfolio({ name: '😀'.repeat(100) }), '100 code points');
  assert.equal(Array.from(hundred.portfolios[0].name).length, 100);
  reject(
    {
      schema: 1,
      portfolios: [makePortfolio({ name: 'Main' }), makePortfolio({ id: P2, name: ' Main ' })]
    },
    'duplicate portfolio name after trim'
  );
  accept({
    schema: 1,
    portfolios: [makePortfolio({ name: 'Main' }), makePortfolio({ id: P2, name: 'main' })]
  }, 'case-sensitive portfolio names');

  // Timestamps.
  reject(makeVaultWithPortfolio({ createdAt: undefined }), 'missing createdAt');
  reject(makeVaultWithPortfolio({ updatedAt: null }), 'null updatedAt');
  reject(makeVaultWithPortfolio({ createdAt: 0 }), 'numeric timestamp');
  reject(makeVaultWithPortfolio({ createdAt: '2026-01-01' }), 'date-only timestamp');
  reject(makeVaultWithPortfolio({ createdAt: '2026-01-01T00:00:00' }), 'timestamp no zone');
  reject(makeVaultWithPortfolio({ createdAt: '2026-02-31T00:00:00Z' }), 'rollover timestamp');
  reject(makeVaultWithPortfolio({ createdAt: '2026-04-31T00:00:00Z' }), 'April 31 timestamp');
  reject(makeVaultWithPortfolio({ createdAt: '2026-01-01T24:00:00Z' }), 'hour 24');
  reject(makeVaultWithPortfolio({ createdAt: '2026-01-01T00:60:00Z' }), 'minute 60');
  reject(makeVaultWithPortfolio({ createdAt: '2026-01-01T00:00:60Z' }), 'leap second');
  reject(makeVaultWithPortfolio({ createdAt: '2026-01-01T00:00:00.Z' }), 'zero fraction digits');
  reject(
    makeVaultWithPortfolio({ createdAt: '2026-01-01T00:00:00.1234567Z' }),
    'seven fraction digits'
  );
  reject(makeVaultWithPortfolio({ createdAt: '2026-01-01T00:00:00+15:00' }), 'offset 15');
  reject(makeVaultWithPortfolio({ createdAt: '2026-01-01T00:00:00+14:30' }), 'offset 14:30');
  reject(makeVaultWithPortfolio({ createdAt: '2026-01-01T00:00:00+05:60' }), 'offset minute 60');
  reject(makeVaultWithPortfolio({ createdAt: '2026-01-01T00:00:00+05' }), 'offset without minutes');
  reject(makeVaultWithPortfolio({ createdAt: '2026-01-01T00:00:00Z\n' }), 'timestamp newline');
  reject(
    makeVaultWithPortfolio({ createdAt: '9999-12-31T23:59:59-14:00' }),
    'normalized year 10000'
  );
  reject(
    makeVaultWithPortfolio({ updatedAt: '0001-01-01T00:00:00+14:00' }),
    'normalized year 0'
  );
  assert.equal(
    accept(
      makeVaultWithPortfolio({ createdAt: '2026-01-01T00:00:00.1Z' }),
      'one fraction digit'
    ).portfolios[0].createdAt,
    '2026-01-01T00:00:00.100Z'
  );
  assert.equal(
    accept(
      makeVaultWithPortfolio({ createdAt: '2026-01-01T00:00:00.12Z' }),
      'two fraction digits'
    ).portfolios[0].createdAt,
    '2026-01-01T00:00:00.120Z'
  );
  assert.equal(
    accept(
      makeVaultWithPortfolio({ updatedAt: '2026-01-01T00:00:00.123456Z' }),
      'six fraction digits'
    ).portfolios[0].updatedAt,
    '2026-01-01T00:00:00.123Z'
  );
  assert.equal(
    accept(
      makeVaultWithPortfolio({ createdAt: '2026-01-01T12:00:00+05:30' }),
      'positive offset'
    ).portfolios[0].createdAt,
    '2026-01-01T06:30:00.000Z'
  );
  assert.equal(
    accept(
      makeVaultWithPortfolio({ createdAt: '2026-01-01T12:00:00-05:00' }),
      'negative offset'
    ).portfolios[0].createdAt,
    '2026-01-01T17:00:00.000Z'
  );
  assert.equal(
    accept(
      makeVaultWithPortfolio({ createdAt: '2026-01-01T12:00:00-00:00' }),
      'negative zero offset'
    ).portfolios[0].createdAt,
    '2026-01-01T12:00:00.000Z'
  );
  assert.equal(
    accept(
      makeVaultWithPortfolio({ createdAt: '2026-01-02T12:00:00+14:00' }),
      'max positive offset'
    ).portfolios[0].createdAt,
    '2026-01-01T22:00:00.000Z'
  );
  assert.equal(
    accept(
      makeVaultWithPortfolio({ createdAt: '0001-01-01T00:00:00Z', updatedAt: '9999-12-31T23:59:59Z' }),
      'min and max UTC years'
    ).portfolios[0].createdAt,
    '0001-01-01T00:00:00.000Z'
  );

  // Assets.
  reject(
    makeVaultWithPortfolio({
      assets: [{ ticker: '  ', name: 'A', color: '#fff' }]
    }),
    'blank ticker'
  );
  reject(
    makeVaultWithPortfolio({
      assets: [{ ticker: 123, name: 'A', color: '#fff' }]
    }),
    'numeric ticker'
  );
  reject(
    makeVaultWithPortfolio({
      assets: [{ ticker: 'A', name: '   ', color: '#fff' }]
    }),
    'blank asset name'
  );
  reject(
    makeVaultWithPortfolio({
      assets: [{ ticker: 'A', name: 'Apple', color: '  ' }]
    }),
    'blank asset color'
  );
  reject(
    makeVaultWithPortfolio({
      assets: [{ ticker: 'A', name: 'Apple' }]
    }),
    'missing asset color'
  );
  reject(
    makeVaultWithPortfolio({
      assets: [
        { ticker: 'AAPL', name: 'Apple', color: '#fff' },
        { ticker: ' AAPL ', name: 'Apple 2', color: '#000' }
      ]
    }),
    'duplicate ticker after trim'
  );
  accept(
    makeVaultWithPortfolio({
      assets: [
        { ticker: 'AAPL', name: 'Apple', color: '#fff' },
        { ticker: 'aapl', name: 'Apple lower', color: '#000' }
      ]
    }),
    'case-sensitive tickers'
  );
  reject(
    makeVaultWithPortfolio({
      assets: [{ ticker: 'AAPL', name: 'Apple', color: '#fff', hidden: 'false' }]
    }),
    'string hidden'
  );
  reject(
    makeVaultWithPortfolio({
      assets: [{ ticker: 'AAPL', name: 'Apple', color: '#fff', hidden: 0 }]
    }),
    'numeric hidden'
  );
  const hiddenFalse = accept(
    makeVaultWithPortfolio({
      assets: [
        { ticker: 'AAPL', name: 'Apple', color: '#fff', hidden: null },
        { ticker: 'MSFT', name: 'Microsoft', color: '#000' }
      ]
    }),
    'null/missing hidden'
  );
  assert.equal(hiddenFalse.portfolios[0].assets[0].hidden, false);
  assert.equal(hiddenFalse.portfolios[0].assets[1].hidden, false);
  assert.equal(
    accept(
      makeVaultWithPortfolio({
        assets: [{ ticker: 'AAPL', name: 'Apple', color: '#fff', hidden: true }]
      }),
      'true hidden'
    ).portfolios[0].assets[0].hidden,
    true
  );

  // Transactions and global ids.
  reject(makeVaultWithPortfolio({ assets: null }), 'non-array assets');
  reject(makeVaultWithPortfolio({ transactions: null }), 'non-array transactions');
  reject(
    makeVaultWithPortfolio({
      transactions: [{ id: TX1, ticker: 'AAPL', type: 'buy', date: '2025-02-31', amount: 1 }]
    }),
    'invalid tx date'
  );
  reject(
    makeVaultWithPortfolio({
      transactions: [{ id: TX1.toUpperCase(), ticker: 'AAPL', type: 'buy', date: '2025-01-01', amount: 1 }]
    }),
    'uppercase tx id'
  );
  reject(
    makeVaultWithPortfolio({
      transactions: [
        { id: TX1, ticker: 'A', type: 'buy', date: '2025-01-01', amount: 1 },
        { id: TX1, ticker: 'B', type: 'buy', date: '2025-01-01', amount: 1 }
      ]
    }),
    'duplicate tx id within portfolio'
  );
  reject(
    {
      schema: 1,
      portfolios: [
        makePortfolio({
          id: P1,
          transactions: [{ id: TX1, ticker: 'A', type: 'buy', date: '2025-01-01', amount: 1 }]
        }),
        makePortfolio({
          id: P2,
          transactions: [{ id: TX1, ticker: 'B', type: 'buy', date: '2025-01-01', amount: 1 }]
        })
      ]
    },
    'duplicate tx id across portfolios'
  );
  reject(
    makeVaultWithPortfolio({
      transactions: [{ id: TX1, ticker: 'A', type: 'buy', date: '2025-01-01', amount: 1, currency: 3 }]
    }),
    'numeric currency in vault tx'
  );
}

async function testVaultCrypto() {
  const { key: dekKey, raw: dekRaw } = await generateDek();
  const aad = vaultAad(USER_ID, 1);
  const baseVault = validateVault(validVault());
  assert.equal(baseVault.ok, true);

  const enc = await encryptVault(baseVault.vault, dekKey, aad);
  assert.equal(enc.nonce.length, 16);
  assert.match(enc.nonce, /^[A-Za-z0-9+/]{16}$/);
  assert.ok(!enc.nonce.includes('='));
  assert.equal(enc.ciphertext.length % 4, 0);
  assert.ok(enc.ciphertext.length >= 24);
  assert.match(enc.ciphertext, /^[A-Za-z0-9+/]+={0,2}$/);

  const dec = await decryptVault(enc.nonce, enc.ciphertext, dekKey, aad);
  assert.deepEqual(dec, baseVault.vault);

  // encryptVault validates but encrypts the object as passed (no substitution).
  const unnormalized = {
    schema: 1,
    extra: 'kept',
    portfolios: [
      {
        id: P1,
        name: ' Main ',
        createdAt: ISO_CREATED,
        updatedAt: ISO_UPDATED,
        assets: [],
        transactions: []
      }
    ]
  };
  const encUnnormalized = await encryptVault(unnormalized, dekKey, aad);
  const decUnnormalized = await decryptVault(encUnnormalized.nonce, encUnnormalized.ciphertext, dekKey, aad);
  assert.deepEqual(decUnnormalized, unnormalized);
  assert.notDeepEqual(decUnnormalized, validateVault(unnormalized).vault);

  await assert.rejects(encryptVault({ schema: 1, portfolios: [] }, dekKey, aad));

  // Wrong AAD / key / tampering.
  await assert.rejects(decryptVault(enc.nonce, enc.ciphertext, dekKey, vaultAad(USER_ID, 2)));
  await assert.rejects(decryptVault(enc.nonce, enc.ciphertext, dekKey, vaultAad(OTHER_USER_ID, 1)));
  await assert.rejects(decryptVault(enc.nonce, enc.ciphertext, dekKey, dekAad(USER_ID, 1)));
  const { key: otherKey } = await generateDek();
  await assert.rejects(decryptVault(enc.nonce, enc.ciphertext, otherKey, aad));
  const tamperIndex = 4;
  const replacement = enc.ciphertext[tamperIndex] === 'A' ? 'B' : 'A';
  const tampered =
    enc.ciphertext.slice(0, tamperIndex) + replacement + enc.ciphertext.slice(tamperIndex + 1);
  await assert.rejects(decryptVault(enc.nonce, tampered, dekKey, aad));
  await assert.rejects(decryptVault(enc.nonce, enc.ciphertext + '\n', dekKey, aad));
  await assert.rejects(decryptVault(enc.nonce, enc.ciphertext.slice(0, -1), dekKey, aad));
  await assert.rejects(decryptVault(b64encode(new Uint8Array(11)), enc.ciphertext, dekKey, aad));
  await assert.rejects(decryptVault(enc.nonce, 'AAAA', dekKey, aad));

  // 1 MB+ roundtrips with plaintext byte lengths all mod 3 classes.
  const encoder = new TextEncoder();
  const templateVault = makeVaultWithPortfolio({
    assets: [{ ticker: 'AAPL', name: 'Apple', color: '', hidden: false }]
  });
  const baseLen = encoder.encode(JSON.stringify(templateVault)).length;
  for (const target of [1_000_000, 1_000_001, 1_000_002]) {
    const candidate = structuredClone(templateVault);
    candidate.portfolios[0].assets[0].color = 'a'.repeat(target - baseLen);
    const normalized = validateVault(candidate);
    assert.equal(normalized.ok, true);
    assert.equal(encoder.encode(JSON.stringify(normalized.vault)).length, target);
    assert.equal(target % 3, target - 1_000_000 === 1 ? 2 : target - 1_000_000 === 2 ? 0 : 1);
    const bigEnc = await encryptVault(normalized.vault, dekKey, aad);
    assert.ok(bigEnc.ciphertext.length < MAX_CIPHERTEXT_CHARS);
    const bigDec = await decryptVault(bigEnc.nonce, bigEnc.ciphertext, dekKey, aad);
    assert.deepEqual(bigDec, normalized.vault);
  }

  // Plaintext budget > 5,000,000 bytes rejected before encryption.
  const overPlain = structuredClone(templateVault);
  overPlain.portfolios[0].assets[0].color = 'a'.repeat(MAX_PLAINTEXT_BYTES + 1 - baseLen);
  const overNorm = validateVault(overPlain);
  assert.equal(overNorm.ok, true);
  assert.equal(encoder.encode(JSON.stringify(overNorm.vault)).length, MAX_PLAINTEXT_BYTES + 1);
  await assert.rejects(encryptVault(overNorm.vault, dekKey, aad), /5,000,000|plaintext/i);

  // Incompressible vault producing ciphertext > 400,000 chars (still under plaintext budget).
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!#$%&()*+,-./:;<=>?@[]^_{|}~';
  let seed = 0x9e3779b9;
  const randChar = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return alphabet[seed % alphabet.length];
  };
  const randStr = (len) => {
    let out = '';
    for (let i = 0; i < len; i++) out += randChar();
    return out;
  };
  const manyAssets = [];
  for (let i = 0; i < 3000; i++) {
    manyAssets.push({
      ticker: `T${i}-${randStr(48)}`,
      name: randStr(64),
      color: randStr(64),
      hidden: false
    });
  }
  const bigVaultInput = makeVaultWithPortfolio({ assets: manyAssets });
  const bigNorm = validateVault(bigVaultInput);
  assert.equal(bigNorm.ok, true);
  const bigPlainLen = encoder.encode(JSON.stringify(bigNorm.vault)).length;
  assert.ok(bigPlainLen < MAX_PLAINTEXT_BYTES);
  const bigCipher = await encryptVault(bigNorm.vault, dekKey, aad);
  assert.ok(
    bigCipher.ciphertext.length > MAX_CIPHERTEXT_CHARS,
    `expected > ${MAX_CIPHERTEXT_CHARS} chars, got ${bigCipher.ciphertext.length}`
  );

  await assert.rejects(decryptVault(bigCipher.nonce, bigCipher.ciphertext, dekKey, aad), /limit/i);
  await assert.rejects(
    decryptVault(bigCipher.nonce, bigCipher.ciphertext, dekKey, aad, {
      maxCiphertextChars: bigCipher.ciphertext.length - 1
    }),
    /limit/i
  );
  const cacheDec = await decryptVault(
    bigCipher.nonce,
    bigCipher.ciphertext,
    dekKey,
    aad,
    { maxCiphertextChars: MAX_CACHE_CIPHERTEXT_CHARS }
  );
  assert.deepEqual(cacheDec, bigNorm.vault);
  const exactCapDec = await decryptVault(
    bigCipher.nonce,
    bigCipher.ciphertext,
    dekKey,
    aad,
    { maxCiphertextChars: bigCipher.ciphertext.length }
  );
  assert.deepEqual(exactCapDec, bigNorm.vault);
  await assert.rejects(
    decryptVault(bigCipher.nonce, 'A'.repeat(MAX_CACHE_CIPHERTEXT_CHARS + 1), dekKey, aad, {
      maxCiphertextChars: MAX_CACHE_CIPHERTEXT_CHARS
    }),
    /limit/i
  );

  // Decompression cap enforced streaming (zip bomb below the ciphertext budget).
  const hugeDecompressed = new Uint8Array(MAX_PLAINTEXT_BYTES + 500_000).fill(0x20);
  const bombGz = await gzipForTest(hugeDecompressed);
  const bombNonce = crypto.getRandomValues(new Uint8Array(12));
  const bombCtBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: bombNonce, additionalData: aad },
    dekKey,
    bombGz
  );
  const bombNonceB64 = b64encode(bombNonce);
  const bombCtB64 = b64encode(new Uint8Array(bombCtBuf));
  assert.ok(bombCtB64.length < MAX_CIPHERTEXT_CHARS);
  await assert.rejects(decryptVault(bombNonceB64, bombCtB64, dekKey, aad), /exceed|limit/i);
  await assert.rejects(
    decryptVault(bombNonceB64, bombCtB64, dekKey, aad, {
      maxCiphertextChars: MAX_CACHE_CIPHERTEXT_CHARS
    }),
    /exceed|limit/i
  );

  dekRaw.fill(0);
}

function makeFakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  const storage = {
    map,
    failGet: false,
    failSet: false,
    failRemove: false,
    getItem(key) {
      if (storage.failGet) throw new Error('get failed');
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      if (storage.failSet) throw new Error('quota');
      map.set(String(key), String(value));
    },
    removeItem(key) {
      if (storage.failRemove) throw new Error('remove failed');
      map.delete(key);
    },
    key(index) {
      return Array.from(map.keys())[index] ?? null;
    },
    get length() {
      return map.size;
    }
  };
  return storage;
}

function withFakeStorage(initial, fn) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = makeFakeStorage(initial);
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true
  });
  try {
    return fn(storage);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  }
}

function makeCacheKeysRow(overrides = {}) {
  return {
    user_id: USER_ID,
    kdf: 'PBKDF2-SHA256',
    key_version: 1,
    iterations: 600_000,
    salt: b64encode(pseudoBytes(16, 201)),
    wrapped_dek: b64encode(pseudoBytes(48, 202)),
    wrapped_nonce: b64encode(pseudoBytes(12, 203)),
    recovery_salt: b64encode(pseudoBytes(16, 204)),
    recovery_wrapped_dek: b64encode(pseudoBytes(48, 205)),
    recovery_nonce: b64encode(pseudoBytes(12, 206)),
    wrap_seq: 1,
    created_at: ISO_CREATED,
    updated_at: ISO_UPDATED,
    ...overrides
  };
}

function validVaultCache() {
  return {
    keys: makeCacheKeysRow(),
    profile: { dark_mode: true, display_currency: 'USD' },
    profileDirty: false,
    pending: false,
    baseVersion: 1,
    version: 1,
    nonce: b64encode(pseudoBytes(12, 207)),
    ciphertext: b64encode(pseudoBytes(32, 208)),
    base: null,
    lastSent: null,
    ownedLocalKeys: ['investo-portfolio-' + P1]
  };
}

function testVaultDbPureHelpers() {
  assert.equal(NETWORK_TIMEOUT_MS, 15_000);

  // dedupePortfolioNames: trim, blank default, reserved names, suffix, Unicode truncation.
  assert.deepEqual(
    dedupePortfolioNames([
      ' Main ',
      'Main',
      'Main',
      'Main (2)',
      null,
      '   ',
      'Main',
      'main'
    ]),
    ['Main', 'Main (3)', 'Main (4)', 'Main (2)', 'Default', 'Default (2)', 'Main (5)', 'main']
  );
  assert.deepEqual(dedupePortfolioNames('nope'), []);
  const base100 = 'a'.repeat(95) + '😀' + 'b'.repeat(4);
  assert.equal(Array.from(base100).length, 100);
  const dedupedUnicode = dedupePortfolioNames([base100, base100]);
  assert.equal(dedupedUnicode[0], base100);
  assert.equal(Array.from(dedupedUnicode[1]).length, 100);
  assert.equal(dedupedUnicode[1], 'a'.repeat(95) + '😀' + ' (2)');
  assert.ok(!/[\uD800-\uDFFF]/.test(dedupedUnicode[1].replace('😀', '')));

  // normalizeImportedAsset
  assert.deepEqual(normalizeImportedAsset(' AAPL ', { name: ' Apple ', color: ' #fff ' }, true), {
    ok: true,
    asset: { ticker: 'AAPL', name: 'Apple', color: '#fff', hidden: true }
  });
  assert.deepEqual(normalizeImportedAsset('TSLA', { name: '', color: 42 }, false), {
    ok: true,
    asset: { ticker: 'TSLA', name: 'TSLA', color: '#3b82f6', hidden: false }
  });
  assert.deepEqual(normalizeImportedAsset('_CASH', { name: '  ', color: null }, 'truthy'), {
    ok: true,
    asset: { ticker: '_CASH', name: 'Bank Account', color: '#6366f1', hidden: false }
  });
  assert.equal(normalizeImportedAsset('', {}, false).ok, false);
  assert.equal(normalizeImportedAsset(7, {}, false).ok, false);
  assert.equal(normalizeImportedAsset('AAPL', null, false).ok, false);
  assert.equal(normalizeImportedAsset('AAPL', 'x', false).ok, false);

  // normalizeProfilePrefs maps server NULL/unknown values to defaults.
  assert.deepEqual(normalizeProfilePrefs(null), { dark_mode: false, display_currency: 'EUR' });
  assert.deepEqual(normalizeProfilePrefs({ dark_mode: 'yes', display_currency: 'GBP' }), {
    dark_mode: false,
    display_currency: 'EUR'
  });
  assert.deepEqual(normalizeProfilePrefs({ dark_mode: true, display_currency: 'USD' }), {
    dark_mode: true,
    display_currency: 'USD'
  });

  // exportVaultBackup works without browser globals.
  const backup = exportVaultBackup(validVault());
  assert.equal(backup.ok, true);
  assert.match(backup.filename, /^investo-backup-\d{4}-\d{2}-\d{2}\.json$/);
}

function testMapLegacyToVault() {
  const now = '2026-03-04T05:06:07.000Z';
  const snapshot = {
    portfolios: [
      { id: P1.toUpperCase(), name: ' Main ', created_at: ISO_CREATED, updated_at: null },
      {
        id: 'bad-portfolio-id',
        name: 'Main',
        created_at: null,
        updated_at: '2025-02-01T00:00:00+02:00'
      },
      { id: '', name: '   ', created_at: 'not-a-date', updated_at: '2025-02-30T00:00:00Z' }
    ],
    assets: [
      {
        id: 'a1',
        portfolio_id: P1.toUpperCase(),
        ticker: ' AAPL ',
        name: ' Apple ',
        color: '',
        hidden: true
      },
      {
        id: 'a2',
        portfolio_id: P1,
        ticker: 'AAPL',
        name: 'Second',
        color: '#111111',
        hidden: false
      },
      { id: 'a3', portfolio_id: P1, ticker: '   ', name: 'Blank', color: '#222', hidden: false },
      null,
      { id: 'a4', portfolio_id: P2, ticker: 'GOOG' },
      { id: 'a5', portfolio_id: 'wrong', ticker: 'MSFT' },
      {
        id: 'a6',
        portfolio_id: 'bad-portfolio-id',
        ticker: '_CASH',
        name: '',
        color: ''
      },
      {
        id: 'a7',
        portfolio_id: 'bad-portfolio-id',
        ticker: 'AAPL',
        name: '',
        color: '#000000'
      }
    ],
    transactions: [
      {
        id: TX1.toUpperCase(),
        portfolio_id: P1.toUpperCase(),
        ticker: 'AAPL',
        type: 'buy',
        date: '2025-1-2',
        shares: '2.5',
        price_at_entry: '100',
        amount: null,
        currency: null
      },
      {
        portfolio_id: P1,
        ticker: 'AAPL',
        type: 'buy',
        date: '2025-01-03',
        shares: 2,
        price_at_entry: null,
        amount: null
      },
      {
        id: TX1,
        portfolio_id: P1,
        ticker: 'AAPL',
        type: 'sell',
        date: '2025-01-04',
        shares: 1,
        price_at_entry: 50
      },
      {
        id: TX2,
        portfolio_id: P1,
        ticker: 'MSFT',
        type: 'buy',
        date: '1/5/2025',
        shares: null,
        price_at_entry: null,
        amount: '50',
        currency: 'USD'
      },
      {
        id: TX3,
        portfolio_id: 'bad-portfolio-id',
        ticker: 'MSFT',
        type: 'deposit',
        date: '2025-01-06',
        shares: 4,
        price_at_entry: 10,
        amount: 100,
        currency: 'EUR'
      },
      {
        id: TX4,
        portfolio_id: P1,
        ticker: 'AAPL',
        type: 'buy',
        date: '2025-01-07',
        shares: null,
        price_at_entry: 10
      },
      {
        id: '12345678-1234-4123-8123-123456789abd',
        portfolio_id: P1,
        ticker: 'AAPL',
        type: 'buy',
        date: '2025-01-08',
        shares: null,
        price_at_entry: null,
        amount: 0
      },
      {
        id: '12345678-1234-4123-8123-123456789abe',
        portfolio_id: P1,
        ticker: 'AAPL',
        type: 'buy',
        date: '2025-02-31',
        shares: 1,
        price_at_entry: 10
      },
      {
        id: '12345678-1234-4123-8123-123456789abf',
        portfolio_id: P3,
        ticker: 'AAPL',
        type: 'buy',
        date: '2025-01-09',
        shares: 1,
        price_at_entry: 10
      },
      null
    ],
    viewStates: { overviewOpen: false },
    apiKeyCount: 2
  };

  const ctx = { now, idMap: {} };
  const first = mapLegacyToVault(snapshot, ctx);
  assert.equal(first.ok, true);
  assert.equal(first.vault.schema, 1);
  assert.equal(first.vault.portfolios.length, 3);

  const [p1, p2, p3] = first.vault.portfolios;
  assert.equal(p1.id, P1);
  assert.equal(p1.name, 'Main');
  assert.equal(p1.createdAt, ISO_CREATED);
  assert.equal(p1.updatedAt, now);
  assert.equal(p2.id.toLowerCase(), p2.id);
  assert.match(p2.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(p2.name, 'Main (2)');
  assert.equal(p2.createdAt, now);
  assert.equal(p2.updatedAt, '2025-01-31T22:00:00.000Z');
  assert.equal(p3.name, 'Default');
  assert.equal(p3.createdAt, now);
  assert.equal(p3.updatedAt, now);

  assert.deepEqual(p1.assets, [
    { ticker: 'AAPL', name: 'Apple', color: '#3b82f6', hidden: true }
  ]);
  assert.deepEqual(p2.assets, [
    { ticker: '_CASH', name: 'Bank Account', color: '#6366f1', hidden: false },
    { ticker: 'AAPL', name: 'AAPL', color: '#000000', hidden: false }
  ]);
  assert.deepEqual(p3.assets, []);

  assert.equal(p1.transactions.length, 4);
  assert.deepEqual(p1.transactions[0], {
    id: TX1,
    ticker: 'AAPL',
    type: 'buy',
    date: '2025-01-02',
    shares: 2.5,
    priceAtEntry: 100,
    amount: null,
    currency: null,
    price: null
  });
  assert.match(p1.transactions[1].id, /^[0-9a-f-]{36}$/);
  assert.notEqual(p1.transactions[1].id, TX1);
  assert.equal(p1.transactions[1].shares, 2);
  assert.equal(p1.transactions[1].priceAtEntry, 0);
  assert.equal(p1.transactions[2].id.toLowerCase(), p1.transactions[2].id);
  assert.notEqual(p1.transactions[2].id, TX1);
  assert.equal(p1.transactions[2].type, 'sell');
  assert.equal(p1.transactions[3].id, TX2);
  assert.equal(p1.transactions[3].date, '2025-01-05');
  assert.equal(p1.transactions[3].shares, null);
  assert.equal(p1.transactions[3].priceAtEntry, null);
  assert.equal(p1.transactions[3].amount, 50);
  assert.equal(p1.transactions[3].currency, 'USD');

  assert.equal(p2.transactions.length, 1);
  assert.equal(p2.transactions[0].id, TX3);
  assert.equal(p2.transactions[0].ticker, '_CASH');
  assert.equal(p2.transactions[0].shares, null);
  assert.equal(p2.transactions[0].priceAtEntry, null);
  assert.equal(p2.transactions[0].amount, 100);
  assert.equal(p2.transactions[0].currency, 'EUR');

  const droppedAssets = first.dropped.filter((d) => d.kind === 'asset');
  const droppedTxs = first.dropped.filter((d) => d.kind === 'transaction');
  assert.equal(droppedAssets.length, 4);
  assert.equal(droppedTxs.length, 5);
  assert.ok(droppedTxs.some((d) => d.id === TX4 && d.portfolioId === P1));
  assert.ok(droppedTxs.every((d) => typeof d.reason === 'string' && d.reason.length > 0));
  assert.ok(droppedAssets.every((d) => typeof d.reason === 'string' && d.reason.length > 0));
  assert.equal(Object.keys(ctx.idMap).length, 4);

  const replayed = mapLegacyToVault(snapshot, { now, idMap: ctx.idMap, frozen: true });
  assert.deepEqual(replayed, first);
  assert.throws(
    () => mapLegacyToVault(snapshot, { now, idMap: {}, frozen: true }),
    /idMap/i
  );
  assert.throws(
    () => mapLegacyToVault(snapshot, { idMap: ctx.idMap, frozen: true }),
    /clock/i
  );

  // Structural failures return { ok:false }, never content-row aborts.
  assert.equal(mapLegacyToVault(null, { now, idMap: {} }).ok, false);
  assert.equal(
    mapLegacyToVault({ portfolios: [], assets: {}, transactions: [] }, { now, idMap: {} }).ok,
    false
  );
  assert.equal(
    mapLegacyToVault({ portfolios: [null], assets: [], transactions: [] }, { now, idMap: {} }).ok,
    false
  );
}

function testGuestLocalToVaultPortfolio() {
  const now = '2026-04-05T06:07:08.000Z';
  const guestData = {
    transactions: [
      {
        id: TX1.toUpperCase(),
        ticker: 'AAPL',
        type: 'buy',
        date: '2025-01-02',
        shares: 2,
        priceAtEntry: 100,
        amount: null,
        currency: null,
        price: 0
      },
      {
        id: TX2,
        ticker: 'AAPL',
        type: 'buy',
        date: '2025-01-03',
        shares: null,
        priceAtEntry: null,
        amount: 50,
        currency: 'USD',
        price: null
      },
      {
        id: TX3,
        ticker: 'MSFT',
        type: 'deposit',
        date: '2025-01-04',
        shares: 3,
        priceAtEntry: 2,
        amount: 100,
        currency: 'EUR',
        price: -5
      },
      {
        id: TX4,
        ticker: 'AAPL',
        type: 'buy',
        date: '2025-01-05',
        shares: null,
        priceAtEntry: null,
        amount: null,
        price: 5
      },
      {
        id: 'not-a-uuid',
        ticker: 'AAPL',
        type: 'buy',
        date: '2025-01-06',
        shares: 1,
        priceAtEntry: 10,
        price: 12
      }
    ],
    selectedAssets: {
      ' AAPL ': { name: ' Apple ', color: '' },
      AAPL: { name: 'Ignored', color: '#999999' },
      '': { name: 'nope', color: '#000000' },
      BAD: 'not-object',
      _CASH: { name: '', color: '' }
    },
    hiddenAssets: ['AAPL', 5, ' _CASH '],
    viewStates: { overviewOpen: false }
  };
  const ctx = { now, idMap: {} };
  const res = guestLocalToVaultPortfolio(guestData, ctx);
  assert.equal(res.ok, true);
  assert.equal(res.portfolio.id, ctx.idMap['fresh:portfolio']);
  assert.equal(res.portfolio.name, 'Default');
  assert.equal(res.portfolio.createdAt, now);
  assert.equal(res.portfolio.updatedAt, now);
  assert.deepEqual(res.portfolio.assets, [
    { ticker: 'AAPL', name: 'Apple', color: '#3b82f6', hidden: true },
    { ticker: '_CASH', name: 'Bank Account', color: '#6366f1', hidden: true }
  ]);
  assert.equal(res.portfolio.transactions.length, 4);
  assert.equal(res.portfolio.transactions[0].id, TX1);
  assert.equal(res.portfolio.transactions[0].price, 0);
  assert.equal(res.portfolio.transactions[1].id, TX2);
  assert.equal(res.portfolio.transactions[1].amount, 50);
  assert.equal(res.portfolio.transactions[2].id, TX3);
  assert.equal(res.portfolio.transactions[2].ticker, '_CASH');
  assert.equal(res.portfolio.transactions[2].shares, null);
  assert.equal(res.portfolio.transactions[2].priceAtEntry, null);
  assert.equal(res.portfolio.transactions[2].price, null);
  assert.match(res.portfolio.transactions[3].id, /^[0-9a-f-]{36}$/);
  assert.equal(res.portfolio.transactions[3].price, 12);
  assert.equal(res.dropped.length, 3);
  assert.equal(res.dropped.filter((d) => d.kind === 'asset').length, 2);
  assert.equal(res.dropped.filter((d) => d.kind === 'transaction').length, 1);

  const replay = guestLocalToVaultPortfolio(guestData, {
    now,
    idMap: ctx.idMap,
    frozen: true
  });
  assert.deepEqual(replay, res);

  assert.equal(guestLocalToVaultPortfolio(null, { now, idMap: {} }).ok, false);
  assert.equal(
    guestLocalToVaultPortfolio(
      { transactions: {}, selectedAssets: {} },
      { now, idMap: {} }
    ).ok,
    false
  );
  assert.equal(
    guestLocalToVaultPortfolio(
      { transactions: [], selectedAssets: [] },
      { now, idMap: {} }
    ).ok,
    false
  );
}

function testDiffMirrorAgainstLegacy() {
  const legacyVault = {
    schema: 1,
    portfolios: [
      {
        id: P1,
        name: 'Main',
        createdAt: ISO_CREATED,
        updatedAt: ISO_UPDATED,
        assets: [
          { ticker: 'AAPL', name: 'Apple', color: '#111111', hidden: false },
          { ticker: 'MSFT', name: 'Microsoft', color: '#222222', hidden: false },
          { ticker: 'HID', name: 'Hidden Co', color: '#333333', hidden: false }
        ],
        transactions: [
          validTx({
            id: TX1,
            ticker: 'AAPL',
            type: 'buy',
            date: '2025-01-02',
            shares: 2,
            priceAtEntry: 100,
            amount: null,
            currency: null,
            price: null
          }),
          validTx({
            id: TX2,
            ticker: 'AAPL',
            type: 'sell',
            date: '2025-01-03',
            shares: 1,
            priceAtEntry: 50,
            amount: null,
            currency: null,
            price: null
          })
        ]
      }
    ]
  };
  const mirrorData = {
    transactions: [
      {
        id: TX1,
        ticker: 'AAPL',
        type: 'buy',
        date: '2025-01-02',
        shares: 3,
        priceAtEntry: 100,
        amount: null,
        currency: null,
        price: 150
      },
      {
        id: TX2,
        ticker: 'AAPL',
        type: 'sell',
        date: '2025-01-03',
        shares: 1,
        priceAtEntry: 50,
        amount: null,
        currency: null,
        price: 200
      },
      {
        id: TX3.toUpperCase(),
        ticker: 'GOOG',
        type: 'buy',
        date: '2025-03-04',
        shares: 1,
        priceAtEntry: 10,
        amount: null,
        currency: null,
        price: 55
      },
      {
        id: TX4,
        ticker: 'AAPL',
        type: 'buy',
        date: '2025-03-04',
        shares: 0,
        priceAtEntry: 10,
        price: null
      }
    ],
    selectedAssets: {
      AAPL: { name: 'Apple', color: '#111111' },
      MSFT: { name: 'Microsoft', color: '#222222' },
      HID: { name: 'Hidden Co', color: '#333333', hidden: true },
      NEW: { name: '', color: '' }
    },
    hiddenAssets: ['MSFT', 5, ' ']
  };

  const diff = diffMirrorAgainstLegacy(legacyVault, mirrorData, P1.toUpperCase());
  assert.equal(diff.localOnlyTransactions.length, 1);
  assert.deepEqual(diff.localOnlyTransactions[0], {
    id: TX3,
    ticker: 'GOOG',
    type: 'buy',
    date: '2025-03-04',
    shares: 1,
    priceAtEntry: 10,
    amount: null,
    currency: null,
    price: 55
  });
  assert.equal(diff.changedTransactions.length, 1);
  assert.equal(diff.changedTransactions[0].id, TX1);
  assert.equal(diff.changedTransactions[0].local.shares, 3);
  assert.equal(diff.changedTransactions[0].local.price, 150);
  assert.deepEqual(diff.priceOverrides, [
    { id: TX1, price: 150 },
    { id: TX2, price: 200 }
  ]);
  assert.deepEqual(diff.changedAssets, [
    {
      ticker: 'MSFT',
      local: { ticker: 'MSFT', name: 'Microsoft', color: '#222222', hidden: true }
    }
  ]);
  assert.deepEqual(diff.localOnlyAssets, [
    { ticker: 'NEW', name: 'NEW', color: '#3b82f6', hidden: false }
  ]);

  const emptyShape = {
    localOnlyTransactions: [],
    changedTransactions: [],
    priceOverrides: [],
    changedAssets: [],
    localOnlyAssets: []
  };
  assert.deepEqual(
    diffMirrorAgainstLegacy(legacyVault, { transactions: [], selectedAssets: null }, P1),
    emptyShape
  );
  assert.deepEqual(
    diffMirrorAgainstLegacy(legacyVault, mirrorData, P2),
    emptyShape
  );
  const nonArrayHidden = diffMirrorAgainstLegacy(
    legacyVault,
    {
      transactions: [],
      selectedAssets: { MSFT: { name: 'Microsoft', color: '#222222' } },
      hiddenAssets: 'MSFT'
    },
    P1
  );
  assert.deepEqual(nonArrayHidden.changedAssets, []);
}

function testVaultCacheAndLocalKeys() {
  withFakeStorage({}, (storage) => {
    assert.deepEqual(readVaultCache(USER_ID), { status: 'absent' });
    const cache = validVaultCache();
    assert.deepEqual(writeVaultCache(USER_ID, cache), { ok: true });
    assert.ok(storage.map.has(`investo-vault-${USER_ID}`));
    assert.deepEqual(readVaultCache(USER_ID), { status: 'ok', cache });

    const damagedRaw = (raw) => {
      storage.setItem(`investo-vault-${USER_ID}`, raw);
      return readVaultCache(USER_ID);
    };
    assert.deepEqual(damagedRaw('{not json'), { status: 'damaged', rawKeyPresent: true });

    const damaged = (mutate) => {
      const copy = structuredClone(cache);
      mutate(copy);
      storage.setItem(`investo-vault-${USER_ID}`, JSON.stringify(copy));
      return readVaultCache(USER_ID);
    };
    assert.deepEqual(damaged((c) => delete c.profileDirty), {
      status: 'damaged',
      rawKeyPresent: true
    });
    assert.equal(damaged((c) => { c.extra = true; }).status, 'damaged');
    assert.equal(damaged((c) => { c.keys.wrap_seq = 0; }).status, 'damaged');
    assert.equal(damaged((c) => { c.keys.extra = 'x'; }).status, 'damaged');
    assert.equal(damaged((c) => { c.keys.user_id = OTHER_USER_ID; }).status, 'damaged');
    assert.equal(damaged((c) => { c.profile.extra = true; }).status, 'damaged');
    assert.equal(damaged((c) => { c.profile.dark_mode = 'yes'; }).status, 'damaged');
    assert.equal(damaged((c) => { c.profile.display_currency = 'GBP'; }).status, 'damaged');
    assert.equal(damaged((c) => { c.nonce = 'short'; }).status, 'damaged');
    assert.equal(damaged((c) => { c.ciphertext = ''; }).status, 'damaged');
    assert.equal(damaged((c) => { c.base = { version: 1 }; }).status, 'damaged');
    assert.equal(damaged((c) => { c.lastSent = { ...c.lastSent, extra: 1 }; }).status, 'damaged');
    assert.equal(damaged((c) => { c.ownedLocalKeys = ['']; }).status, 'damaged');
    assert.equal(damaged((c) => { c.ownedLocalKeys = [' a']; }).status, 'damaged');
    assert.equal(damaged((c) => { c.ownedLocalKeys = ['a*']; }).status, 'damaged');
    assert.equal(damaged((c) => { c.pending = true; }).status, 'damaged');
    assert.equal(
      damaged((c) => {
        c.pending = true;
        c.version = 2;
      }).status,
      'ok'
    );

    // Valid pending cache with nullable timestamps and normalized profile prefs.
    const pending = validVaultCache();
    pending.keys.created_at = null;
    pending.keys.updated_at = null;
    pending.profile = normalizeProfilePrefs({ dark_mode: null, display_currency: null });
    pending.pending = true;
    pending.version = 2;
    assert.deepEqual(writeVaultCache(USER_ID, pending), { ok: true });
    assert.deepEqual(readVaultCache(USER_ID), { status: 'ok', cache: pending });

    storage.failSet = true;
    assert.deepEqual(writeVaultCache(USER_ID, cache), { ok: false });
    storage.failSet = false;

    assert.deepEqual(clearVaultCache(USER_ID), { ok: true });
    assert.equal(storage.map.has(`investo-vault-${USER_ID}`), false);
    assert.deepEqual(readVaultCache(USER_ID), { status: 'absent' });

    storage.failGet = true;
    assert.deepEqual(readVaultCache(USER_ID), { status: 'damaged', rawKeyPresent: true });
    storage.failGet = false;

    // Exact owned key removal; invalid/wildcard/padded names are skipped untouched.
    storage.setItem('keep-a', '1');
    storage.setItem('keep b', '2');
    storage.setItem('keep-c', '3');
    assert.deepEqual(
      clearCurrentUserLocalKeys(USER_ID, ['keep-a', 'keep-a*', ' keep b', '*', '']),
      { ok: true }
    );
    assert.equal(storage.getItem('keep-a'), null);
    assert.equal(storage.getItem('keep b'), '2');
    assert.equal(storage.getItem('keep-c'), '3');
    assert.deepEqual(clearCurrentUserLocalKeys(USER_ID, null), { ok: false });
  });

  // No localStorage: cache helpers degrade cleanly.
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  delete globalThis.localStorage;
  try {
    assert.deepEqual(readVaultCache(USER_ID), { status: 'absent' });
    assert.deepEqual(writeVaultCache(USER_ID, validVaultCache()), { ok: false });
    assert.deepEqual(clearVaultCache(USER_ID), { ok: false });
    assert.deepEqual(clearCurrentUserLocalKeys(USER_ID, ['x']), { ok: false });
  } finally {
    if (prev) Object.defineProperty(globalThis, 'localStorage', prev);
  }
}

function testUiPrefsAndGuestHelpers() {
  const defaults = {
    viewStates: {
      overviewOpen: true,
      chartsOpen: true,
      summaryOpen: true,
      statsOpen: true,
      aboutOpen: false
    },
    activePortfolioId: null,
    checkedPortfolioIds: []
  };
  withFakeStorage({}, (storage) => {
    assert.deepEqual(readUiPrefs(USER_ID), defaults);
    const written = writeUiPrefs(USER_ID, {
      viewStates: { overviewOpen: false, chartsOpen: 'no', unknown: true },
      activePortfolioId: 'p1',
      checkedPortfolioIds: ['p1', 'p1', 5, ''],
      extra: true
    });
    const expected = {
      viewStates: {
        overviewOpen: false,
        chartsOpen: true,
        summaryOpen: true,
        statsOpen: true,
        aboutOpen: false
      },
      activePortfolioId: 'p1',
      checkedPortfolioIds: ['p1']
    };
    assert.deepEqual(written, { ok: true, prefs: expected });
    assert.deepEqual(readUiPrefs(USER_ID), expected);

    storage.setItem(`investo-ui-${USER_ID}`, '{bad');
    assert.deepEqual(readUiPrefs(USER_ID), defaults);
    storage.setItem(`investo-ui-${USER_ID}`, JSON.stringify({ viewStates: null }));
    assert.deepEqual(readUiPrefs(USER_ID), defaults);

    storage.failSet = true;
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
      assert.deepEqual(writeUiPrefs(USER_ID, { activePortfolioId: 'p2' }), {
        ok: false,
        prefs: { ...defaults, activePortfolioId: 'p2' }
      });
    } finally {
      console.warn = originalWarn;
      storage.failSet = false;
    }
    storage.failGet = true;
    assert.deepEqual(readUiPrefs(USER_ID), defaults);
    storage.failGet = false;

    // Guest + legacy mirrors.
    assert.deepEqual(getGuestLocalPortfolio(), { status: 'absent' });
    assert.deepEqual(readLegacyMirrors(USER_ID), []);
    const guestDoc = {
      transactions: [],
      selectedAssets: { AAPL: { name: 'Apple', color: '#111' } }
    };
    storage.setItem('investo-portfolio', JSON.stringify(guestDoc));
    assert.deepEqual(getGuestLocalPortfolio(), {
      status: 'ok',
      data: { ...guestDoc, hiddenAssets: [] }
    });
    storage.setItem('investo-portfolio', '{truncated');
    assert.deepEqual(getGuestLocalPortfolio(), { status: 'unreadable', raw: '{truncated' });
    storage.setItem('investo-portfolio', JSON.stringify({ transactions: {}, selectedAssets: {} }));
    assert.equal(getGuestLocalPortfolio().status, 'unreadable');

    storage.setItem('other-key', 'x');
    storage.setItem('investo-portfolio-P1', JSON.stringify(guestDoc));
    storage.setItem('investo-portfolio-bad', '{');
    storage.setItem('investo-portfolio-shape', JSON.stringify({ transactions: [], selectedAssets: [] }));
    storage.setItem('investo-portfolio-shape2', JSON.stringify({ transactions: {}, selectedAssets: {} }));
    const mirrors = readLegacyMirrors(USER_ID);
    assert.equal(mirrors.length, 4);
    assert.deepEqual(
      mirrors.map((m) => [m.key, m.pid, m.status]),
      [
        ['investo-portfolio-P1', 'P1', 'ok'],
        ['investo-portfolio-bad', 'bad', 'unreadable'],
        ['investo-portfolio-shape', 'shape', 'unreadable'],
        ['investo-portfolio-shape2', 'shape2', 'unreadable']
      ]
    );
    assert.deepEqual(mirrors[0].data, { ...guestDoc, hiddenAssets: [] });
    assert.equal(typeof mirrors[1].error, 'string');
  });
}

async function testSha256AndTiming() {
  assert.equal(
    await sha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  );
  await assert.rejects(sha256Hex(7), /string/i);
  assert.equal(await withTimeout(Promise.resolve(42), 50), 42);
  await assert.rejects(withTimeout(new Promise(() => {}), 10), (err) => {
    assert.equal(err.offline, true);
    assert.match(err.message, /timed out/i);
    return true;
  });
  const failure = new Error('boom');
  await assert.rejects(withTimeout(Promise.reject(failure), 50), (err) => err === failure);
}

function makeFetchResponse(status, body) {
  const text =
    body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  return {
    status,
    ok: status >= 200 && status < 300,
    text: async () => text
  };
}

async function testUpdateVaultKeysAndProfile() {
  const originalFetch = globalThis.fetch;
  let calls = [];
  const setFetch = (handler) => {
    calls = [];
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url: String(url), init });
      return handler(String(url), init);
    };
  };
  const supabase = {
    auth: {
      getSession: async () => ({
        data: { session: { access_token: 'token-1' } },
        error: null
      })
    }
  };

  try {
    // Invalid payloads never hit the network.
    setFetch(() => {
      throw new Error('unexpected fetch');
    });
    const badPayloads = [
      null,
      [],
      {},
      { salt: b64encode(pseudoBytes(16, 1)) },
      {
        salt: b64encode(pseudoBytes(16, 1)),
        wrapped_dek: b64encode(pseudoBytes(48, 2)),
        wrapped_nonce: b64encode(pseudoBytes(12, 3)),
        recovery_salt: b64encode(pseudoBytes(16, 4))
      },
      {
        salt: b64encode(pseudoBytes(16, 1)),
        wrapped_dek: b64encode(pseudoBytes(48, 2)),
        wrapped_nonce: b64encode(pseudoBytes(12, 3)),
        wrap_seq: 1
      },
      {
        salt: b64encode(pseudoBytes(16, 1)),
        wrapped_dek: b64encode(pseudoBytes(48, 2)),
        wrapped_nonce: b64encode(pseudoBytes(12, 3)),
        user_id: USER_ID
      },
      {
        recovery_salt: b64encode(pseudoBytes(16, 4)),
        recovery_wrapped_dek: b64encode(pseudoBytes(48, 5)),
        recovery_nonce: b64encode(pseudoBytes(12, 6)),
        updated_at: ISO_UPDATED
      }
    ];
    for (const payload of badPayloads) {
      const res = await updateVaultKeys(supabase, USER_ID, payload, 3);
      assert.equal(res.ok, false);
      assert.equal(res.invalidPayload, true);
    }
    assert.equal(calls.length, 0);

    const passFields = {
      salt: b64encode(pseudoBytes(16, 301)),
      wrapped_dek: b64encode(pseudoBytes(48, 302)),
      wrapped_nonce: b64encode(pseudoBytes(12, 303))
    };
    const recoveryFields = {
      recovery_salt: b64encode(pseudoBytes(16, 304)),
      recovery_wrapped_dek: b64encode(pseudoBytes(48, 305)),
      recovery_nonce: b64encode(pseudoBytes(12, 306))
    };
    const allFields = { ...passFields, ...recoveryFields };

    for (const [label, fields, expectedWrapSeq] of [
      ['passphrase', passFields, 3],
      ['recovery', recoveryFields, 4],
      ['all-six', allFields, 5]
    ]) {
      const serverRow = {
        ...makeCacheKeysRow({
          wrap_seq: expectedWrapSeq + 1,
          updated_at: '2026-02-01T00:00:00.123456+00:00'
        }),
        ...fields
      };
      setFetch(() => makeFetchResponse(200, [serverRow]));
      const res = await updateVaultKeys(supabase, USER_ID, fields, expectedWrapSeq);
      assert.equal(res.ok, true, label);
      assert.equal(res.keys.wrap_seq, expectedWrapSeq + 1);
      assert.equal(res.keys.updated_at, '2026-02-01T00:00:00.123Z');
      for (const key of Object.keys(fields)) assert.equal(res.keys[key], fields[key]);
      assert.equal(calls.length, 1);
      assert.ok(
        calls[0].url.endsWith(
          `/rest/v1/vault_keys?user_id=eq.${USER_ID}&wrap_seq=eq.${expectedWrapSeq}`
        )
      );
      assert.equal(calls[0].init.method, 'PATCH');
      assert.equal(calls[0].init.headers.Authorization, 'Bearer token-1');
      assert.equal(calls[0].init.headers.Prefer, 'return=representation');
      assert.deepEqual(JSON.parse(calls[0].init.body), fields);
    }

    setFetch(() => makeFetchResponse(200, []));
    let res = await updateVaultKeys(supabase, USER_ID, passFields, 7);
    assert.equal(res.ok, false);
    assert.equal(res.conflict, true);
    assert.equal(res.status, 200);

    const mismatchedWrapRow = {
      ...makeCacheKeysRow({ wrap_seq: 9 }),
      ...passFields
    };
    setFetch(() => makeFetchResponse(200, [mismatchedWrapRow]));
    res = await updateVaultKeys(supabase, USER_ID, passFields, 7);
    assert.equal(res.ok, false);
    assert.equal(res.status, 200);

    const mismatchedFieldRow = {
      ...makeCacheKeysRow({ wrap_seq: 8 }),
      ...passFields,
      salt: b64encode(pseudoBytes(16, 999))
    };
    setFetch(() => makeFetchResponse(200, [mismatchedFieldRow]));
    res = await updateVaultKeys(supabase, USER_ID, passFields, 7);
    assert.equal(res.ok, false);

    setFetch(() =>
      makeFetchResponse(200, [
        { ...makeCacheKeysRow({ wrap_seq: 8 }), ...passFields },
        { ...makeCacheKeysRow({ wrap_seq: 8 }), ...passFields }
      ])
    );
    res = await updateVaultKeys(supabase, USER_ID, passFields, 7);
    assert.equal(res.ok, false);
    assert.equal(res.status, 200);

    setFetch(() => makeFetchResponse(400, { code: 'P0001', message: 'check failed' }));
    res = await updateVaultKeys(supabase, USER_ID, passFields, 7);
    assert.equal(res.ok, false);
    assert.equal(res.status, 400);
    assert.equal(res.code, 'P0001');
    assert.equal(res.offline, undefined);

    setFetch(() => makeFetchResponse(503, { message: 'unavailable' }));
    res = await updateVaultKeys(supabase, USER_ID, passFields, 7);
    assert.equal(res.ok, false);
    assert.equal(res.status, 503);
    assert.equal(res.offline, undefined);

    setFetch(() => {
      throw new TypeError('fetch failed');
    });
    res = await updateVaultKeys(supabase, USER_ID, passFields, 7);
    assert.equal(res.ok, false);
    assert.equal(res.offline, true);

    // updateProfile body carries updated_at; zero rows is missing, not offline.
    setFetch(() => makeFetchResponse(200, []));
    res = await updateProfile(supabase, USER_ID, { dark_mode: true, display_currency: 'USD' });
    assert.equal(res.ok, false);
    assert.equal(res.missing, true);
    assert.equal(res.status, 200);
    assert.ok(calls[0].url.endsWith(`/rest/v1/profiles?id=eq.${USER_ID}`));
    assert.equal(calls[0].init.method, 'PATCH');
    const profileBody = JSON.parse(calls[0].init.body);
    assert.equal(profileBody.dark_mode, true);
    assert.equal(profileBody.display_currency, 'USD');
    assert.equal(typeof profileBody.updated_at, 'string');
    assert.ok(!Number.isNaN(Date.parse(profileBody.updated_at)));

    setFetch(() => makeFetchResponse(200, [{ id: USER_ID }]));
    res = await updateProfile(supabase, USER_ID, { dark_mode: false, display_currency: 'EUR' });
    assert.deepEqual(res, { ok: true });

    setFetch(() => makeFetchResponse(500, { message: 'oops' }));
    res = await updateProfile(supabase, USER_ID, { dark_mode: true });
    assert.equal(res.ok, false);
    assert.equal(res.status, 500);
    assert.equal(res.offline, undefined);

    setFetch(() => {
      throw new TypeError('fetch failed');
    });
    res = await updateProfile(supabase, USER_ID, { dark_mode: true });
    assert.equal(res.ok, false);
    assert.equal(res.offline, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
}


function testPlainDbHelpers() {
  assert.equal(isRegularModeMarked({}), false);
  assert.equal(isRegularModeMarked({ _accountMode: 'regular' }), true);
  const marked = regularViewStatesWithMarker({ overviewOpen: false, checkedPortfolioIds: ['p1'] });
  assert.equal(marked._accountMode, 'regular');
  assert.equal(marked.overviewOpen, false);
  assert.deepEqual(marked.checkedPortfolioIds, ['p1']);

  const pid = '11111111-1111-4111-8111-111111111111';
  const pid2 = '22222222-2222-4222-8222-222222222222';
  const tx1 = '33333333-3333-4333-8333-333333333333';
  const tx2 = '44444444-4444-4444-8444-444444444444';
  const tx3 = '55555555-5555-4555-8555-555555555555';
  const vault = {
    schema: 1,
    portfolios: [{
      id: pid,
      name: 'Main',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-02-01T00:00:00.000Z',
      assets: [
        { ticker: 'AAA', name: 'AAA Corp', color: '#111111', hidden: false },
        { ticker: 'NEW', name: 'New Corp', color: '#666666', hidden: false },
      ],
      transactions: [
        { id: tx1, ticker: 'AAA', type: 'buy', date: '2024-01-02', shares: 2, priceAtEntry: 10, amount: null, currency: null },
        { id: tx2, ticker: 'NEW', type: 'deposit', date: '2024-01-03', amount: 100, currency: 'EUR', shares: null, priceAtEntry: null },
      ],
    }],
  };
  const plan = buildPlainSyncPlan({
    existingPortfolioIds: [pid, pid2],
    existingAssets: [
      { id: 'a1', portfolio_id: pid, ticker: 'AAA', name: 'AAA Corp', color: '#111111', hidden: false },
      { id: 'a2', portfolio_id: pid, ticker: 'OLD', name: 'Old Corp', color: '#222222', hidden: false },
    ],
    existingTransactions: [
      { id: tx1, portfolio_id: pid, ticker: 'AAA', type: 'buy', date: '2024-01-02', shares: 2, price_at_entry: 10, amount: null, currency: null },
      { id: tx3, portfolio_id: pid, ticker: 'OLD', type: 'buy', date: '2024-01-02', shares: 1, price_at_entry: 5, amount: null, currency: null },
    ],
    vault,
  });
  assert.deepEqual(plan.deletePortfolioIds, [pid2]);
  assert.equal(plan.upsertPortfolios.length, 1);
  assert.equal(plan.upsertPortfolios[0].id, pid);
  assert.deepEqual(plan.deleteAssetIds, ['a2']);
  assert.deepEqual(plan.upsertAssets.map((a) => a.ticker), ['NEW']);
  assert.deepEqual(plan.deleteTransactionIds, [tx3]);
  assert.deepEqual(plan.upsertTransactions.map((t) => t.id), [tx2]);

  const clean = buildPlainSyncPlan({
    existingPortfolioIds: [pid],
    existingAssets: [
      { id: 'a1', portfolio_id: pid, ticker: 'AAA', name: 'AAA Corp', color: '#111111', hidden: false },
      { id: 'a2', portfolio_id: pid, ticker: 'NEW', name: 'New Corp', color: '#666666', hidden: false },
    ],
    existingTransactions: [
      { id: tx1, portfolio_id: pid, ticker: 'AAA', type: 'buy', date: '2024-01-02', shares: 2, price_at_entry: 10, amount: null, currency: null },
      { id: tx2, portfolio_id: pid, ticker: 'NEW', type: 'deposit', date: '2024-01-03', shares: null, price_at_entry: null, amount: 100, currency: 'EUR' },
    ],
    vault,
  });
  assert.deepEqual(clean.deletePortfolioIds, []);
  assert.deepEqual(clean.upsertAssets, []);
  assert.deepEqual(clean.upsertTransactions, []);
  assert.deepEqual(clean.deleteAssetIds, []);
  assert.deepEqual(clean.deleteTransactionIds, []);

  const insertRow = vaultKeysInsertRowFromSession(USER_ID, makeKeysRow());
  assert.equal(insertRow.user_id, USER_ID);
  assert.equal(insertRow.wrap_seq, 4);
  assert.equal(insertRow.wrapped_dek, makeKeysRow().wrapped_dek);
  assert.equal('created_at' in insertRow, false);
  assert.equal(vaultKeysInsertRowFromSession(USER_ID, { ...makeKeysRow(), salt: 'bad' }), null);
  assert.equal(vaultKeysInsertRowFromSession(OTHER_USER_ID, makeKeysRow()), null);
}

async function main() {
  await testBase64();
  console.log('ok - base64');
  await testDekAndWrapping();
  console.log('ok - DEK, KDF, wrapping, recovery');
  testValidateVaultKeysRow();
  console.log('ok - validateVaultKeysRow');
  testCoerceLegacyDate();
  console.log('ok - coerceLegacyDate');
  testSanitizeTx();
  console.log('ok - sanitizeTx');
  testValidateVault();
  console.log('ok - validateVault');
  await testVaultCrypto();
  console.log('ok - vault encryption and budgets');
  testVaultDbPureHelpers();
  console.log('ok - vaultDb pure helpers');
  testMapLegacyToVault();
  console.log('ok - vaultDb mapLegacyToVault');
  testGuestLocalToVaultPortfolio();
  console.log('ok - vaultDb guestLocalToVaultPortfolio');
  testDiffMirrorAgainstLegacy();
  console.log('ok - vaultDb diffMirrorAgainstLegacy');
  testVaultCacheAndLocalKeys();
  console.log('ok - vaultDb cache and local keys');
  testUiPrefsAndGuestHelpers();
  console.log('ok - vaultDb UI prefs and guest/mirror reads');
  await testSha256AndTiming();
  console.log('ok - vaultDb sha256Hex and withTimeout');
  await testUpdateVaultKeysAndProfile();
  console.log('ok - vaultDb updateVaultKeys and updateProfile');
  testPlainDbHelpers();
  console.log('ok - plainDb sync plan and marker');
  console.log('test-vault-crypto PASS');
}

await main();
