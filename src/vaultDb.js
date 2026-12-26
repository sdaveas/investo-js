/**
 * Local vault helpers: legacy migration mapping, cache/UI/guest storage,
 * and Supabase sync primitives for the end-to-end encrypted vault.
 *
 * Node >=20 importable: browser globals and import.meta.env are only read
 * lazily inside functions, never at module evaluation time.
 */
import {
  b64decode,
  validateVaultKeysRow,
  validateVault,
  sanitizeTx,
  coerceLegacyDate,
  decryptVault,
  vaultAad
} from './crypto.js';

export const NETWORK_TIMEOUT_MS = 15_000;

const UUID_CANON_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID_ANY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLACEHOLDER_UUID = '00000000-0000-4000-8000-000000000000';
const DEFAULT_ASSET_COLOR = '#3b82f6'; // COLORS[0]
const CASH_COLOR = '#6366f1';

const PASS_WRAP_FIELDS = ['salt', 'wrapped_dek', 'wrapped_nonce'];
const RECOVERY_WRAP_FIELDS = ['recovery_salt', 'recovery_wrapped_dek', 'recovery_nonce'];
const ALL_WRAP_FIELDS = [...PASS_WRAP_FIELDS, ...RECOVERY_WRAP_FIELDS];
const DEK_WRAP_COMPARE_FIELDS = ['kdf', 'iterations', 'salt', 'wrapped_dek', 'wrapped_nonce', 'key_version'];
const TERMINAL_POSTGREST_CODES = ['23514', '22001', '42501', 'PGRST102'];

const DEFAULT_VIEW_STATES = {
  overviewOpen: true,
  chartsOpen: true,
  summaryOpen: true,
  statsOpen: true,
  aboutOpen: false
};

const UI_WARN_ONCE_KEY = Symbol.for('investo.vaultDb.uiPrefsWarned');
function warnOnceUiPrefs(message) {
  try {
    if (globalThis[UI_WARN_ONCE_KEY]) return;
    globalThis[UI_WARN_ONCE_KEY] = true;
    if (typeof console !== 'undefined' && typeof console.warn === 'function') console.warn(message);
  } catch {}
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function canonicalUuidOrNull(value) {
  if (typeof value !== 'string' || !UUID_ANY_RE.test(value)) return null;
  return value.toLowerCase();
}

function randomUuid() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function makeContext(context) {
  const c = isPlainObject(context) ? context : {};
  return {
    now: c.now,
    idMap: isPlainObject(c.idMap) ? c.idMap : {},
    frozen: c.frozen === true
  };
}

function contextNow(context) {
  if (context && context.frozen === true) {
    if (typeof context.now !== 'string' || !context.now) {
      throw new Error('Clock read in frozen mapping context');
    }
    return context.now;
  }
  if (context && typeof context.now === 'string' && context.now) return context.now;
  return new Date().toISOString();
}

function resolveGeneratedId(context, baseLocator, usedIds) {
  const frozen = context.frozen === true;
  const idMap = context.idMap;
  let locator = baseLocator;
  let suffix = 0;
  for (;;) {
    const hasEntry = idMap && Object.prototype.hasOwnProperty.call(idMap, locator);
    const recorded = hasEntry ? idMap[locator] : undefined;
    const validRecorded = typeof recorded === 'string' && UUID_CANON_RE.test(recorded);
    if (validRecorded && !usedIds.has(recorded)) return recorded;
    if (frozen) {
      if (!hasEntry) throw new Error(`Missing deterministic idMap entry for ${locator}`);
      if (!validRecorded) throw new Error(`Invalid deterministic idMap entry for ${locator}`);
      if (usedIds.has(recorded)) {
        locator = `${baseLocator}#${++suffix}`;
        if (suffix > 10_000) throw new Error(`Unable to resolve deterministic id for ${baseLocator}`);
        continue;
      }
    }
    if (validRecorded && usedIds.has(recorded)) {
      locator = `${baseLocator}#${++suffix}`;
      if (suffix > 10_000) throw new Error(`Unable to generate unique id for ${baseLocator}`);
      continue;
    }
    let generated = randomUuid();
    while (usedIds.has(generated)) generated = randomUuid();
    idMap[locator] = generated;
    return generated;
  }
}

function pickGeneratedId(context, baseLocator, usedIds, rawId) {
  const preserved = canonicalUuidOrNull(rawId);
  if (preserved && !usedIds.has(preserved)) return preserved;
  return resolveGeneratedId(context, baseLocator, usedIds);
}

function makeDropped(kind, portfolioId, id, reason) {
  const entry = { kind, portfolioId };
  if (typeof id === 'string' && id) entry.id = id;
  entry.reason = typeof reason === 'string' && reason ? reason : 'Invalid row';
  return entry;
}

/* -------------------------------------------------------------------------- */
/* Pure helpers: names, assets, times, transactions                           */
/* -------------------------------------------------------------------------- */

function sanitizePortfolioName(rawName) {
  let base = typeof rawName === 'string' ? rawName.trim() : '';
  if (!base) base = 'Default';
  const chars = Array.from(base);
  if (chars.length > 100) return chars.slice(0, 100).join('');
  return base;
}

export function dedupePortfolioNames(names) {
  if (!Array.isArray(names)) return [];
  const bases = names.map((name) => sanitizePortfolioName(name));
  const reserved = new Set(bases);
  const assigned = new Set();
  return bases.map((base) => {
    if (!assigned.has(base)) {
      assigned.add(base);
      return base;
    }
    const baseChars = Array.from(base);
    for (let n = 2; ; n++) {
      const suffix = ` (${n})`;
      const maxBase = Math.max(0, 100 - Array.from(suffix).length);
      const candidate = baseChars.slice(0, maxBase).join('') + suffix;
      if (!reserved.has(candidate) && !assigned.has(candidate)) {
        reserved.add(candidate);
        assigned.add(candidate);
        return candidate;
      }
    }
  });
}

export function normalizeImportedAsset(ticker, raw, hidden) {
  if (typeof ticker !== 'string') return { ok: false, reason: 'Invalid asset ticker' };
  const trimmedTicker = ticker.trim();
  if (!trimmedTicker) return { ok: false, reason: 'Invalid asset ticker' };
  if (!isPlainObject(raw)) return { ok: false, reason: 'Invalid asset row' };

  let name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) name = trimmedTicker === '_CASH' ? 'Bank Account' : trimmedTicker;

  let color = typeof raw.color === 'string' ? raw.color.trim() : '';
  if (!color) color = trimmedTicker === '_CASH' ? CASH_COLOR : DEFAULT_ASSET_COLOR;

  return {
    ok: true,
    asset: { ticker: trimmedTicker, name, color, hidden: hidden === true }
  };
}

function mergeAsset(assetMap, assets, asset) {
  const existing = assetMap.get(asset.ticker);
  if (existing) {
    existing.hidden = existing.hidden || asset.hidden;
    return;
  }
  const copy = {
    ticker: asset.ticker,
    name: asset.name,
    color: asset.color,
    hidden: asset.hidden === true
  };
  assetMap.set(copy.ticker, copy);
  assets.push(copy);
}

function isLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
function isValidDateParts(year, month, day) {
  if (!Number.isInteger(year) || year < 1 || year > 9999) return false;
  if (!Number.isInteger(month) || month < 1 || month > 12) return false;
  const maxDay = month === 2 && isLeapYear(year) ? 29 : MONTH_DAYS[month - 1];
  if (!Number.isInteger(day) || day < 1 || day > maxDay) return false;
  return true;
}

const ISO_TS_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|([+-])(\d{2}):(\d{2}))$/;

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

function legacyTimestamp(value, context) {
  if (typeof value === 'string') {
    const parsed = parseStrictIsoTimestamp(value);
    if (parsed) return parsed;
  }
  return contextNow(context);
}

function coerceNumber(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    if (!value.trim()) return null;
    return Number(value);
  }
  return value;
}

function buildTxCandidate(raw, { legacy }) {
  const rawId = canonicalUuidOrNull(raw.id);
  const type = raw.type;
  const isCash = type === 'deposit' || type === 'withdraw';
  const ticker = isCash ? '_CASH' : raw.ticker;
  const date = coerceLegacyDate(raw.date);
  const amount = coerceNumber(raw.amount);

  let shares = null;
  let priceAtEntry = null;
  if (!isCash) {
    shares = coerceNumber(raw.shares);
    const entrySource = Object.prototype.hasOwnProperty.call(raw, 'price_at_entry')
      ? raw.price_at_entry
      : raw.priceAtEntry;
    priceAtEntry = coerceNumber(entrySource);
    if (
      legacy &&
      (priceAtEntry === null || priceAtEntry === undefined) &&
      typeof shares === 'number' &&
      Number.isFinite(shares) &&
      shares > 0
    ) {
      priceAtEntry = 0;
    }
  }

  let price = null;
  if (!legacy) {
    const rawPrice = coerceNumber(raw.price);
    if (isCash) {
      price =
        typeof rawPrice === 'number' && Number.isFinite(rawPrice) && rawPrice >= 0
          ? rawPrice
          : null;
    } else if (rawPrice === null || rawPrice === undefined) {
      price = null;
    } else if (typeof rawPrice === 'number' && Number.isFinite(rawPrice) && rawPrice >= 0) {
      price = rawPrice;
    } else {
      price = rawPrice;
    }
  }

  return {
    id: rawId || PLACEHOLDER_UUID,
    ticker,
    type,
    date,
    shares: isCash ? null : shares,
    priceAtEntry: isCash ? null : priceAtEntry,
    amount,
    currency: raw.currency,
    price
  };
}

function mapTransactionList(rawList, options) {
  const {
    legacy,
    context,
    txLocatorPrefix,
    usedTxIds,
    dropped,
    droppedPortfolioId,
    indexOffset = 0
  } = options;
  const txs = [];
  for (let i = 0; i < rawList.length; i++) {
    const raw = rawList[i];
    if (!isPlainObject(raw)) {
      dropped.push(
        makeDropped('transaction', droppedPortfolioId, undefined, 'Transaction must be an object')
      );
      continue;
    }
    const candidate = buildTxCandidate(raw, { legacy });
    const sanitized = sanitizeTx(candidate);
    if (!sanitized.ok) {
      const rawId = typeof raw.id === 'string' && raw.id ? raw.id : undefined;
      dropped.push(makeDropped('transaction', droppedPortfolioId, rawId, sanitized.error));
      continue;
    }
    const locatorId =
      typeof raw.id === 'string' && raw.id ? raw.id : indexOffset + i;
    const baseLocator = `tx:${txLocatorPrefix}:${locatorId}`;
    const finalId = pickGeneratedId(context, baseLocator, usedTxIds, raw.id);
    usedTxIds.add(finalId);
    txs.push({ ...sanitized.tx, id: finalId });
  }
  return txs;
}

/* -------------------------------------------------------------------------- */
/* Legacy snapshot mapping                                                    */
/* -------------------------------------------------------------------------- */

export function mapLegacyToVault(legacySnapshot, context = {}) {
  if (!isPlainObject(legacySnapshot)) return { ok: false, error: 'Invalid legacy snapshot' };
  const { portfolios, assets, transactions } = legacySnapshot;
  if (!Array.isArray(portfolios) || !Array.isArray(assets) || !Array.isArray(transactions)) {
    return { ok: false, error: 'Invalid legacy snapshot rows' };
  }

  const ctx = makeContext(context);
  const dropped = [];
  const usedPortfolioIds = new Set();
  const usedTxIds = new Set();
  const rawPortfolioKeyToPortfolio = new Map();
  const assetMaps = new Map();
  const mappedPortfolios = [];

  for (let i = 0; i < portfolios.length; i++) {
    if (!isPlainObject(portfolios[i])) {
      return { ok: false, error: `Invalid portfolio row at index ${i}` };
    }
  }
  const portfolioNames = dedupePortfolioNames(portfolios.map((p) => p.name));

  for (let i = 0; i < portfolios.length; i++) {
    const raw = portfolios[i];
    const rawId = typeof raw.id === 'string' && raw.id ? raw.id : null;
    const baseLocator = `portfolio:${rawId || i}`;
    const id = pickGeneratedId(ctx, baseLocator, usedPortfolioIds, raw.id);
    usedPortfolioIds.add(id);

    const name = portfolioNames[i];
    const createdAt = legacyTimestamp(raw.created_at, ctx);
    const updatedAt = legacyTimestamp(raw.updated_at, ctx);
    const portfolio = { id, name, createdAt, updatedAt, assets: [], transactions: [] };
    mappedPortfolios.push(portfolio);
    assetMaps.set(id, new Map());
    if (rawId) {
      const key = rawId.toLowerCase();
      if (!rawPortfolioKeyToPortfolio.has(key)) rawPortfolioKeyToPortfolio.set(key, portfolio);
    }
  }

  for (let i = 0; i < assets.length; i++) {
    const raw = assets[i];
    if (!isPlainObject(raw)) {
      dropped.push(makeDropped('asset', null, undefined, 'Asset must be an object'));
      continue;
    }
    const rawPid = typeof raw.portfolio_id === 'string' ? raw.portfolio_id.toLowerCase() : '';
    const target = rawPid ? rawPortfolioKeyToPortfolio.get(rawPid) : null;
    const rawId = typeof raw.id === 'string' && raw.id ? raw.id : undefined;
    if (!target) {
      dropped.push(
        makeDropped(
          'asset',
          typeof raw.portfolio_id === 'string' ? raw.portfolio_id : null,
          rawId,
          'Unknown portfolio'
        )
      );
      continue;
    }
    const normalized = normalizeImportedAsset(raw.ticker, raw, raw.hidden === true);
    if (!normalized.ok) {
      dropped.push(makeDropped('asset', target.id, rawId, normalized.reason));
      continue;
    }
    mergeAsset(assetMaps.get(target.id), target.assets, normalized.asset);
  }

  const portfolioByRawKey = rawPortfolioKeyToPortfolio;
  for (let i = 0; i < transactions.length; i++) {
    const raw = transactions[i];
    const rawPid =
      isPlainObject(raw) && typeof raw.portfolio_id === 'string'
        ? raw.portfolio_id.toLowerCase()
        : '';
    const target = rawPid ? portfolioByRawKey.get(rawPid) : null;
    if (!isPlainObject(raw)) {
      dropped.push(
        makeDropped('transaction', null, undefined, 'Transaction must be an object')
      );
      continue;
    }
    if (!target) {
      const rawId = typeof raw.id === 'string' && raw.id ? raw.id : undefined;
      dropped.push(
        makeDropped(
          'transaction',
          typeof raw.portfolio_id === 'string' ? raw.portfolio_id : null,
          rawId,
          'Unknown portfolio'
        )
      );
      continue;
    }
    const mapped = mapTransactionList([raw], {
      legacy: true,
      context: ctx,
      txLocatorPrefix: target.id,
      usedTxIds,
      dropped,
      droppedPortfolioId: target.id,
      indexOffset: i
    });
    if (mapped.length) target.transactions.push(mapped[0]);
  }

  return {
    ok: true,
    vault: { schema: 1, portfolios: mappedPortfolios },
    dropped
  };
}

/* -------------------------------------------------------------------------- */
/* Guest / mirror local document mapping                                      */
/* -------------------------------------------------------------------------- */

export function guestLocalToVaultPortfolio(rawData, context = {}) {
  if (!isPlainObject(rawData)) return { ok: false, error: 'Invalid local portfolio document' };
  if (!Array.isArray(rawData.transactions)) {
    return { ok: false, error: 'Invalid local transactions' };
  }
  if (!isPlainObject(rawData.selectedAssets)) {
    return { ok: false, error: 'Invalid local selectedAssets' };
  }

  const ctx = makeContext(context);
  const options = isPlainObject(context) ? context : {};
  const dropped = [];
  const usedPortfolioIds = new Set();
  const portfolioLocator =
    typeof options.portfolioLocator === 'string' && options.portfolioLocator
      ? options.portfolioLocator
      : 'fresh:portfolio';
  const id = pickGeneratedId(ctx, portfolioLocator, usedPortfolioIds, options.portfolioId);
  usedPortfolioIds.add(id);

  const now = contextNow(ctx);
  const portfolio = {
    id,
    name: sanitizePortfolioName(options.name),
    createdAt: now,
    updatedAt: now,
    assets: [],
    transactions: []
  };

  const hiddenSet = new Set();
  if (Array.isArray(rawData.hiddenAssets)) {
    for (const item of rawData.hiddenAssets) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (trimmed) hiddenSet.add(trimmed);
    }
  }

  const assetMap = new Map();
  for (const [key, raw] of Object.entries(rawData.selectedAssets)) {
    const trimmedKey = typeof key === 'string' ? key.trim() : '';
    const hidden = trimmedKey ? hiddenSet.has(trimmedKey) : false;
    const normalized = normalizeImportedAsset(key, raw, hidden);
    if (!normalized.ok) {
      dropped.push(makeDropped('asset', id, undefined, normalized.reason));
      continue;
    }
    mergeAsset(assetMap, portfolio.assets, normalized.asset);
  }

  const usedTxIds = new Set();
  portfolio.transactions = mapTransactionList(rawData.transactions, {
    legacy: false,
    context: ctx,
    txLocatorPrefix: id,
    usedTxIds,
    dropped,
    droppedPortfolioId: id
  });

  return { ok: true, portfolio, dropped };
}

/* -------------------------------------------------------------------------- */
/* Read-modify helpers: guest store, mirrors, diffs                           */
/* -------------------------------------------------------------------------- */

const GUEST_LS_KEY = 'investo-portfolio';
const MIRROR_PREFIX = 'investo-portfolio-';
const VAULT_CACHE_PREFIX = 'investo-vault-';
const UI_PREFS_PREFIX = 'investo-ui-';

function getLocalStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function getGuestLocalPortfolio() {
  const storage = getLocalStorage();
  if (!storage) return { status: 'absent' };
  let raw;
  try {
    raw = storage.getItem(GUEST_LS_KEY);
  } catch {
    return { status: 'absent' };
  }
  if (raw === null || raw === undefined) return { status: 'absent' };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { status: 'unreadable', raw };
  }
  if (!isPlainObject(parsed)) return { status: 'unreadable', raw };
  if (!Array.isArray(parsed.transactions)) return { status: 'unreadable', raw };
  if (!isPlainObject(parsed.selectedAssets)) return { status: 'unreadable', raw };
  return {
    status: 'ok',
    data: {
      ...parsed,
      hiddenAssets: Array.isArray(parsed.hiddenAssets) ? parsed.hiddenAssets : []
    }
  };
}

function listStorageKeys(storage) {
  const keys = [];
  if (!storage) return keys;
  try {
    if (typeof storage.key === 'function' && typeof storage.length === 'number') {
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (typeof k === 'string') keys.push(k);
      }
      return keys;
    }
  } catch {}
  try {
    for (const k of Object.keys(storage)) {
      if (typeof storage.getItem === 'function') {
        if (storage.getItem(k) !== null && storage.getItem(k) !== undefined) keys.push(k);
      }
    }
  } catch {}
  return keys;
}

export function readLegacyMirrors(userId) {
  void userId;
  const storage = getLocalStorage();
  if (!storage) return [];
  let keys = listStorageKeys(storage).filter((k) => k.startsWith(MIRROR_PREFIX));
  keys = Array.from(new Set(keys)).sort();
  const results = [];
  for (const key of keys) {
    const pid = key.slice(MIRROR_PREFIX.length);
    let raw;
    try {
      raw = storage.getItem(key);
    } catch {
      results.push({ key, pid, status: 'unreadable', error: 'Local storage read failed' });
      continue;
    }
    if (raw === null || raw === undefined) {
      results.push({ key, pid, status: 'unreadable', error: 'Missing mirror value' });
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      results.push({ key, pid, status: 'unreadable', error: 'Invalid JSON' });
      continue;
    }
    if (!isPlainObject(parsed)) {
      results.push({ key, pid, status: 'unreadable', error: 'Invalid mirror document' });
      continue;
    }
    if (!Array.isArray(parsed.transactions)) {
      results.push({ key, pid, status: 'unreadable', error: 'Invalid mirror transactions' });
      continue;
    }
    if (!isPlainObject(parsed.selectedAssets)) {
      results.push({ key, pid, status: 'unreadable', error: 'Invalid mirror selectedAssets' });
      continue;
    }
    results.push({
      key,
      pid,
      status: 'ok',
      data: {
        ...parsed,
        hiddenAssets: Array.isArray(parsed.hiddenAssets) ? parsed.hiddenAssets : []
      }
    });
  }
  return results;
}

const TX_DIFF_FIELDS = ['ticker', 'type', 'date', 'shares', 'priceAtEntry', 'amount', 'currency'];

function txsDiffer(a, b) {
  return TX_DIFF_FIELDS.some((field) => a[field] !== b[field]);
}

function resolveLegacyPortfolioForDiff(legacyVault, mirrorPid) {
  if (!isPlainObject(legacyVault) || !Array.isArray(legacyVault.portfolios)) return null;
  let vaultDoc = legacyVault;
  const looksLikeRawSnapshot =
    legacyVault.schema !== 1 &&
    !legacyVault.portfolios.some((p) => isPlainObject(p) && Array.isArray(p.transactions)) &&
    Array.isArray(legacyVault.assets) &&
    Array.isArray(legacyVault.transactions);
  if (looksLikeRawSnapshot) {
    const mapped = mapLegacyToVault(legacyVault, {
      now: new Date().toISOString(),
      idMap: {}
    });
    if (!mapped.ok) return null;
    vaultDoc = mapped.vault;
  }
  const wanted = typeof mirrorPid === 'string' ? mirrorPid.toLowerCase() : '';
  if (!wanted) return null;
  return (
    vaultDoc.portfolios.find(
      (p) => isPlainObject(p) && typeof p.id === 'string' && p.id.toLowerCase() === wanted
    ) || null
  );
}

export function diffMirrorAgainstLegacy(legacyVault, mirrorData, mirrorPid) {
  const empty = {
    localOnlyTransactions: [],
    changedTransactions: [],
    priceOverrides: [],
    changedAssets: [],
    localOnlyAssets: []
  };
  if (!isPlainObject(mirrorData)) return empty;
  if (!Array.isArray(mirrorData.transactions)) return empty;
  if (!isPlainObject(mirrorData.selectedAssets)) return empty;
  const portfolio = resolveLegacyPortfolioForDiff(legacyVault, mirrorPid);
  if (!portfolio) return empty;

  const legacyTxById = new Map();
  if (Array.isArray(portfolio.transactions)) {
    for (const tx of portfolio.transactions) {
      if (isPlainObject(tx) && typeof tx.id === 'string') legacyTxById.set(tx.id, tx);
    }
  }
  const legacyAssetsByTicker = new Map();
  if (Array.isArray(portfolio.assets)) {
    for (const asset of portfolio.assets) {
      if (isPlainObject(asset) && typeof asset.ticker === 'string') {
        legacyAssetsByTicker.set(asset.ticker, asset);
      }
    }
  }

  const ctx = makeContext({ now: new Date().toISOString(), idMap: {} });
  const usedIds = new Set(legacyTxById.keys());
  const seenMirrorIds = new Set();
  const localOnlyTransactions = [];
  const changedTransactions = [];
  const priceOverrides = [];

  for (let i = 0; i < mirrorData.transactions.length; i++) {
    const raw = mirrorData.transactions[i];
    if (!isPlainObject(raw)) continue;
    const candidate = buildTxCandidate(raw, { legacy: false });
    const sanitized = sanitizeTx(candidate);
    if (!sanitized.ok) continue;
    const rawCanonical = canonicalUuidOrNull(raw.id);
    const matchesLegacy = rawCanonical && legacyTxById.has(rawCanonical);
    let id;
    if (rawCanonical && (matchesLegacy || (!seenMirrorIds.has(rawCanonical) && !usedIds.has(rawCanonical)))) {
      id = rawCanonical;
    } else if (rawCanonical && seenMirrorIds.has(rawCanonical) && matchesLegacy) {
      id = rawCanonical;
    } else {
      const locatorId = typeof raw.id === 'string' && raw.id ? raw.id : i;
      const generated = resolveGeneratedId(
        ctx,
        `tx:mirror:${mirrorPid}:${locatorId}`,
        new Set([...usedIds, ...seenMirrorIds])
      );
      id = generated;
    }
    const localTx = { ...sanitized.tx, id };
    seenMirrorIds.add(id);

    if (matchesLegacy) {
      const legacyTx = legacyTxById.get(rawCanonical);
      if (txsDiffer(localTx, legacyTx)) {
        changedTransactions.push({ id, local: localTx });
      }
      if (localTx.price !== null) {
        priceOverrides.push({ id, price: localTx.price });
      }
    } else {
      localOnlyTransactions.push(localTx);
    }
  }

  const hiddenSet = new Set();
  if (Array.isArray(mirrorData.hiddenAssets)) {
    for (const item of mirrorData.hiddenAssets) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (trimmed) hiddenSet.add(trimmed);
    }
  }
  const mirrorAssetMap = new Map();
  const mirrorAssets = [];
  for (const [key, raw] of Object.entries(mirrorData.selectedAssets)) {
    const trimmedKey = typeof key === 'string' ? key.trim() : '';
    const hidden = trimmedKey ? hiddenSet.has(trimmedKey) : false;
    const normalized = normalizeImportedAsset(key, raw, hidden);
    if (!normalized.ok) continue;
    mergeAsset(mirrorAssetMap, mirrorAssets, normalized.asset);
  }
  const changedAssets = [];
  const localOnlyAssets = [];
  for (const asset of mirrorAssets) {
    const legacyAsset = legacyAssetsByTicker.get(asset.ticker);
    if (legacyAsset) {
      if (
        legacyAsset.name !== asset.name ||
        legacyAsset.color !== asset.color ||
        (legacyAsset.hidden === true) !== (asset.hidden === true)
      ) {
        changedAssets.push({
          ticker: asset.ticker,
          local: { ...asset, hidden: asset.hidden === true }
        });
      }
    } else {
      localOnlyAssets.push({ ...asset, hidden: asset.hidden === true });
    }
  }

  return {
    localOnlyTransactions,
    changedTransactions,
    priceOverrides,
    changedAssets,
    localOnlyAssets
  };
}

/* -------------------------------------------------------------------------- */
/* Cache / UI prefs / hashing / backup                                        */
/* -------------------------------------------------------------------------- */

export function normalizeProfilePrefs(row) {
  return {
    dark_mode: !!row && row.dark_mode === true,
    display_currency: !!row && row.display_currency === 'USD' ? 'USD' : 'EUR'
  };
}

function isCanonicalNonce12(value) {
  if (typeof value !== 'string' || value.length !== 16) return false;
  try {
    return b64decode(value).length === 12;
  } catch {
    return false;
  }
}

function isCanonicalCiphertext(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0) return false;
  try {
    const bytes = b64decode(value);
    return bytes.length > 0;
  } catch {
    return false;
  }
}

function isSha256Hex(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

function hasOnlyKeys(obj, keys) {
  if (!isPlainObject(obj)) return false;
  const allowed = new Set(keys);
  return Object.keys(obj).every((key) => allowed.has(key));
}

function hasExactKeys(obj, keys) {
  if (!isPlainObject(obj)) return false;
  const own = Object.keys(obj);
  if (own.length !== keys.length) return false;
  return keys.every((key) => Object.prototype.hasOwnProperty.call(obj, key));
}

const VAULT_CACHE_KEYS = [
  'keys',
  'profile',
  'profileDirty',
  'pending',
  'baseVersion',
  'version',
  'nonce',
  'ciphertext',
  'base',
  'lastSent',
  'ownedLocalKeys'
];
const CACHED_KEYS_ROW_FIELDS = [
  'user_id',
  'kdf',
  'key_version',
  'iterations',
  'salt',
  'wrapped_dek',
  'wrapped_nonce',
  'recovery_salt',
  'recovery_wrapped_dek',
  'recovery_nonce',
  'wrap_seq',
  'created_at',
  'updated_at'
];
const PROFILE_PREF_KEYS = ['dark_mode', 'display_currency'];
const SNAPSHOT_REF_KEYS = ['version', 'nonce', 'sha256'];

function isSnapshotRef(value) {
  if (value === null) return true;
  if (!hasExactKeys(value, SNAPSHOT_REF_KEYS)) return false;
  return (
    Number.isInteger(value.version) &&
    value.version >= 1 &&
    isCanonicalNonce12(value.nonce) &&
    isSha256Hex(value.sha256)
  );
}

function isValidOwnedLocalKeys(value) {
  if (!Array.isArray(value)) return false;
  for (const key of value) {
    if (
      typeof key !== 'string' ||
      key.length === 0 ||
      key.trim().length === 0 ||
      key !== key.trim() ||
      key.includes('*')
    ) {
      return false;
    }
  }
  return true;
}

function isValidVaultCache(cache, userId) {
  if (!hasExactKeys(cache, VAULT_CACHE_KEYS)) return false;
  if (!hasOnlyKeys(cache.keys, CACHED_KEYS_ROW_FIELDS)) return false;
  if (!validateVaultKeysRow(cache.keys, userId).ok) return false;
  const profile = cache.profile;
  if (
    !hasExactKeys(profile, PROFILE_PREF_KEYS) ||
    typeof profile.dark_mode !== 'boolean' ||
    (profile.display_currency !== 'EUR' && profile.display_currency !== 'USD')
  ) {
    return false;
  }
  if (typeof cache.profileDirty !== 'boolean' || typeof cache.pending !== 'boolean') return false;
  if (!Number.isInteger(cache.baseVersion) || cache.baseVersion < 1) return false;
  if (!Number.isInteger(cache.version) || cache.version < 1) return false;
  if (!isCanonicalNonce12(cache.nonce)) return false;
  if (!isCanonicalCiphertext(cache.ciphertext)) return false;
  if (!isSnapshotRef(cache.base)) return false;
  if (!isSnapshotRef(cache.lastSent)) return false;
  if (!isValidOwnedLocalKeys(cache.ownedLocalKeys)) return false;
  if (cache.pending === true && cache.version !== cache.baseVersion + 1) return false;
  return true;
}

export function readVaultCache(userId) {
  const storage = getLocalStorage();
  if (!storage) return { status: 'absent' };
  let raw;
  try {
    raw = storage.getItem(`${VAULT_CACHE_PREFIX}${userId}`);
  } catch {
    return { status: 'damaged', rawKeyPresent: true };
  }
  if (raw === null || raw === undefined) return { status: 'absent' };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { status: 'damaged', rawKeyPresent: true };
  }
  if (!isValidVaultCache(parsed, userId)) return { status: 'damaged', rawKeyPresent: true };
  return { status: 'ok', cache: parsed };
}

export function writeVaultCache(userId, cache) {
  const storage = getLocalStorage();
  if (!storage) return { ok: false };
  try {
    storage.setItem(`${VAULT_CACHE_PREFIX}${userId}`, JSON.stringify(cache));
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

export function clearVaultCache(userId) {
  const storage = getLocalStorage();
  if (!storage) return { ok: false };
  try {
    storage.removeItem(`${VAULT_CACHE_PREFIX}${userId}`);
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

export function clearCurrentUserLocalKeys(userId, ownedLocalKeys) {
  void userId;
  const storage = getLocalStorage();
  if (!storage) return { ok: false };
  if (!Array.isArray(ownedLocalKeys)) return { ok: false };
  let ok = true;
  for (const key of ownedLocalKeys) {
    if (
      typeof key !== 'string' ||
      key.length === 0 ||
      key.trim().length === 0 ||
      key !== key.trim() ||
      key.includes('*')
    ) {
      continue;
    }
    try {
      storage.removeItem(key);
    } catch {
      ok = false;
    }
  }
  return { ok };
}

export async function sha256Hex(string) {
  if (typeof string !== 'string') throw new Error('sha256Hex expects a string');
  const bytes = new TextEncoder().encode(string);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  const view = new Uint8Array(digest);
  let out = '';
  for (let i = 0; i < view.length; i++) out += view[i].toString(16).padStart(2, '0');
  return out;
}

function defaultUiPrefs() {
  return {
    viewStates: { ...DEFAULT_VIEW_STATES },
    activePortfolioId: null,
    checkedPortfolioIds: []
  };
}

function sanitizeUiPrefs(raw) {
  if (!isPlainObject(raw)) return defaultUiPrefs();
  const viewRaw = isPlainObject(raw.viewStates) ? raw.viewStates : {};
  const viewStates = {};
  for (const [key, fallback] of Object.entries(DEFAULT_VIEW_STATES)) {
    viewStates[key] = typeof viewRaw[key] === 'boolean' ? viewRaw[key] : fallback;
  }
  const activePortfolioId =
    typeof raw.activePortfolioId === 'string' && raw.activePortfolioId.length > 0
      ? raw.activePortfolioId
      : null;
  const checkedPortfolioIds = [];
  if (Array.isArray(raw.checkedPortfolioIds)) {
    const seen = new Set();
    for (const id of raw.checkedPortfolioIds) {
      if (typeof id !== 'string' || !id || seen.has(id)) continue;
      seen.add(id);
      checkedPortfolioIds.push(id);
    }
  }
  return { viewStates, activePortfolioId, checkedPortfolioIds };
}

export function readUiPrefs(userId) {
  const storage = getLocalStorage();
  if (!storage) return defaultUiPrefs();
  let raw;
  try {
    raw = storage.getItem(`${UI_PREFS_PREFIX}${userId}`);
  } catch {
    return defaultUiPrefs();
  }
  if (raw === null || raw === undefined) return defaultUiPrefs();
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return defaultUiPrefs();
  }
  return sanitizeUiPrefs(parsed);
}

export function hasStoredUiPrefs(userId) {
  const storage = getLocalStorage();
  if (!storage) return false;
  try {
    return storage.getItem(`${UI_PREFS_PREFIX}${userId}`) !== null;
  } catch {
    return false;
  }
}

export function writeUiPrefs(userId, prefs) {
  const sanitized = sanitizeUiPrefs(prefs);
  const storage = getLocalStorage();
  if (!storage) {
    warnOnceUiPrefs('Local UI preferences are unavailable; keeping in-memory preferences.');
    return { ok: false, prefs: sanitized };
  }
  try {
    storage.setItem(`${UI_PREFS_PREFIX}${userId}`, JSON.stringify(sanitized));
    return { ok: true, prefs: sanitized };
  } catch {
    warnOnceUiPrefs('Local UI preferences could not be saved; keeping in-memory preferences.');
    return { ok: false, prefs: sanitized };
  }
}

function localDateStamp(date) {
  const y = String(date.getFullYear()).padStart(4, '0');
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function exportVaultBackup(vaultDoc) {
  const filename = `investo-backup-${localDateStamp(new Date())}.json`;
  const json = JSON.stringify(vaultDoc, null, 2);
  try {
    const doc = globalThis.document;
    const BlobCtor = globalThis.Blob;
    const URLCtor = globalThis.URL;
    if (
      typeof BlobCtor === 'function' &&
      URLCtor &&
      typeof URLCtor.createObjectURL === 'function' &&
      doc &&
      typeof doc.createElement === 'function'
    ) {
      const blob = new BlobCtor([json], { type: 'application/json' });
      const url = URLCtor.createObjectURL(blob);
      const a = doc.createElement('a');
      a.href = url;
      a.download = filename;
      if (doc.body && typeof doc.body.appendChild === 'function') doc.body.appendChild(a);
      if (typeof a.click === 'function') a.click();
      if (typeof a.remove === 'function') a.remove();
      else if (doc.body && typeof doc.body.removeChild === 'function') doc.body.removeChild(a);
      if (typeof globalThis.setTimeout === 'function') {
        globalThis.setTimeout(() => {
          try {
            URLCtor.revokeObjectURL(url);
          } catch {}
        }, 0);
      } else {
        try {
          URLCtor.revokeObjectURL(url);
        } catch {}
      }
    }
  } catch {}
  return { ok: true, filename };
}

/* -------------------------------------------------------------------------- */
/* Network plumbing                                                           */
/* -------------------------------------------------------------------------- */

export function withTimeout(promise, ms = NETWORK_TIMEOUT_MS) {
  const timeoutMs = typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : NETWORK_TIMEOUT_MS;
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error('Request timed out');
      err.name = 'TimeoutError';
      err.offline = true;
      reject(err);
    }, timeoutMs);
  });
  return Promise.race([Promise.resolve(promise), timeoutPromise]).finally(() => {
    clearTimeout(timer);
  });
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function positiveNumber(...values) {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  }
  return undefined;
}

function errorMessage(err, fallback) {
  if (typeof err === 'string' && err) return err;
  if (err && typeof err.message === 'string' && err.message) return err.message;
  if (err && typeof err.error_description === 'string' && err.error_description) {
    return err.error_description;
  }
  return fallback || 'Request failed';
}

function isOfflineThrownError(err) {
  if (!err) return false;
  if (err.offline === true) return true;
  if (typeof TypeError !== 'undefined' && err instanceof TypeError) return true;
  const name = typeof err.name === 'string' ? err.name : '';
  if (
    name === 'AbortError' ||
    name === 'TimeoutError' ||
    name === 'NetworkError' ||
    name === 'AuthRetryableFetchError'
  ) {
    return true;
  }
  if (err.isAuthRetryableFetchError === true) return true;
  const msg = typeof err.message === 'string' ? err.message : '';
  return /fetch|network|timed?\s*out|timeout|abort|offline/i.test(msg);
}

function classifyThrownError(err) {
  const code = nonEmptyString(err && err.code);
  const status = positiveNumber(err && err.status, err && err.statusCode);
  const offline = !code && status === undefined ? isOfflineThrownError(err) : false;
  return {
    error: errorMessage(err, 'Network request failed'),
    offline,
    code,
    status
  };
}

function classifySupabaseResultError(result) {
  const err = result && result.error;
  if (!err) return null;
  const code = nonEmptyString(err.code) || nonEmptyString(result && result.code);
  const status = positiveNumber(
    result && result.status,
    err.status,
    err.statusCode
  );
  const offline = !code && status === undefined;
  return {
    error: errorMessage(err, 'Request failed'),
    offline,
    code,
    status
  };
}

async function runQuery(query) {
  try {
    const result = await withTimeout(Promise.resolve().then(() => query), NETWORK_TIMEOUT_MS);
    if (!result) return { ok: true, data: null, count: null, status: undefined };
    if (result.error) {
      const cls = classifySupabaseResultError(result);
      return {
        ok: false,
        error: cls.error,
        offline: cls.offline,
        code: cls.code,
        status: cls.status
      };
    }
    return {
      ok: true,
      data: result.data === undefined ? null : result.data,
      count: typeof result.count === 'number' ? result.count : null,
      status: result.status
    };
  } catch (err) {
    const cls = classifyThrownError(err);
    return {
      ok: false,
      error: cls.error,
      offline: cls.offline,
      code: cls.code,
      status: cls.status
    };
  }
}

function failureResult(res, extra = {}) {
  const out = { ok: false, error: res.error || 'Request failed' };
  if (res.offline === true) out.offline = true;
  if (extra.mismatch && res.mismatch) out.mismatch = true;
  if (extra.code && res.code) out.code = res.code;
  if (extra.status && res.status) out.status = res.status;
  return out;
}

function readEnv(name) {
  try {
    if (name === 'VITE_SUPABASE_URL') {
      const value = import.meta.env.VITE_SUPABASE_URL;
      if (typeof value === 'string' && value) return value;
    } else if (name === 'VITE_SUPABASE_ANON_KEY') {
      const value = import.meta.env.VITE_SUPABASE_ANON_KEY;
      if (typeof value === 'string' && value) return value;
    }
  } catch {}
  try {
    if (typeof process !== 'undefined' && process.env && typeof process.env[name] === 'string') {
      return process.env[name];
    }
  } catch {}
  return undefined;
}

function restUrl(path) {
  const base = readEnv('VITE_SUPABASE_URL');
  const prefix = typeof base === 'string' && base ? base.replace(/\/+$/, '') : '';
  return `${prefix}/rest/v1/${path}`;
}

function anonKeyHeader() {
  const key = readEnv('VITE_SUPABASE_ANON_KEY');
  return typeof key === 'string' ? key : '';
}

function extractSessionToken(result) {
  const session = result && result.data && result.data.session
    ? result.data.session
    : result && result.session
      ? result.session
      : null;
  return session && typeof session.access_token === 'string' && session.access_token
    ? session.access_token
    : null;
}

async function refreshAccessToken(supabase) {
  const auth = supabase && supabase.auth;
  if (!auth || typeof auth.refreshSession !== 'function') {
    return { ok: false, error: 'No active session', offline: false };
  }
  try {
    const res = await withTimeout(Promise.resolve().then(() => auth.refreshSession()), NETWORK_TIMEOUT_MS);
    const token = extractSessionToken(res);
    if (token) return { ok: true, token };
    if (res && res.error) {
      const cls = classifySupabaseResultError(res);
      return { ok: false, ...cls };
    }
    return { ok: false, error: 'No active session', offline: false };
  } catch (err) {
    const cls = classifyThrownError(err);
    return { ok: false, ...cls };
  }
}

async function getAccessToken(supabase) {
  const auth = supabase && supabase.auth;
  if (!auth || typeof auth.getSession !== 'function') return { ok: true, token: null };
  let sessionError = null;
  try {
    const res = await withTimeout(
      Promise.resolve().then(() => auth.getSession()),
      NETWORK_TIMEOUT_MS
    );
    const token = extractSessionToken(res);
    if (token) return { ok: true, token };
    if (res && res.error) sessionError = res.error;
  } catch (err) {
    sessionError = err;
  }
  if (typeof auth.refreshSession === 'function') {
    const refreshed = await refreshAccessToken(supabase);
    if (refreshed.ok) return refreshed;
    if (refreshed.offline) return refreshed;
    if (refreshed.status && (refreshed.status >= 500 || refreshed.status === 408 || refreshed.status === 429)) {
      return refreshed;
    }
    if (sessionError) {
      const cls = classifyThrownError(sessionError);
      if (cls.code || cls.status) return { ok: false, ...cls };
      const fromResult = classifySupabaseResultError({ error: sessionError });
      return { ok: false, ...fromResult };
    }
    return refreshed;
  }
  if (sessionError) {
    const cls = classifyThrownError(sessionError);
    if (cls.code || cls.status) return { ok: false, ...cls };
    const fromResult = classifySupabaseResultError({ error: sessionError });
    return { ok: false, ...fromResult };
  }
  return { ok: false, error: 'No active session', offline: false };
}

const AUTH_STATUS_CODES = new Set([401, 403]);
const AUTH_POSTGREST_CODES = new Set(['PGRST301', 'PGRST303']);

async function rawFetchOnce(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    try {
      controller.abort();
    } catch {}
  }, timeoutMs);
  let response;
  try {
    response = await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    clearTimeout(timer);
    return {
      kind: 'offline',
      error: errorMessage(err, 'Network request failed'),
      offline: true
    };
  }
  let text = '';
  try {
    text = await response.text();
  } catch (err) {
    clearTimeout(timer);
    return {
      kind: 'offline',
      error: errorMessage(err, 'Network response failed'),
      offline: true
    };
  } finally {
    clearTimeout(timer);
  }
  let json = null;
  let jsonOk = false;
  if (text !== '') {
    try {
      json = JSON.parse(text);
      jsonOk = true;
    } catch {
      jsonOk = false;
    }
  }
  return {
    kind: 'response',
    status: response.status,
    ok: response.ok,
    bodyText: text,
    json,
    jsonOk
  };
}

function buildHeaders(token, extraHeaders) {
  const headers = {
    apikey: anonKeyHeader(),
    Accept: 'application/json',
    ...extraHeaders
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function rawRequest(supabase, url, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body,
    allowAuthRetry = false,
    timeoutMs = NETWORK_TIMEOUT_MS
  } = options;

  const tokenRes = await getAccessToken(supabase);
  if (!tokenRes.ok) {
    return {
      kind: 'auth_error',
      error: tokenRes.error || 'Not signed in',
      offline: tokenRes.offline === true,
      code: tokenRes.code,
      status: tokenRes.status
    };
  }
  let token = tokenRes.token;
  let res = await rawFetchOnce(
    url,
    { method, headers: buildHeaders(token, headers), body },
    timeoutMs
  );
  if (res.kind === 'offline') return res;

  if (
    allowAuthRetry &&
    res.kind === 'response' &&
    (AUTH_STATUS_CODES.has(res.status) || AUTH_POSTGREST_CODES.has(extractBodyError(res).code)) &&
    supabase &&
    supabase.auth &&
    typeof supabase.auth.refreshSession === 'function'
  ) {
    const refreshed = await refreshAccessToken(supabase);
    if (!refreshed.ok) {
      if (refreshed.offline) {
        return {
          kind: 'offline',
          error: refreshed.error || 'Session refresh failed',
          offline: true
        };
      }
      if (
        refreshed.status &&
        (refreshed.status >= 500 || refreshed.status === 408 || refreshed.status === 429)
      ) {
        return {
          kind: 'response',
          status: refreshed.status,
          ok: false,
          bodyText: '',
          json: null,
          jsonOk: false
        };
      }
      return res;
    }
    if (refreshed.token && refreshed.token !== token) {
      token = refreshed.token;
      res = await rawFetchOnce(
        url,
        { method, headers: buildHeaders(token, headers), body },
        timeoutMs
      );
    }
  }
  return res;
}

function extractBodyError(res) {
  if (!res) return { code: undefined, error: undefined };
  const json = res.json;
  if (isPlainObject(json)) {
    const code = nonEmptyString(json.code);
    let error;
    if (typeof json.message === 'string' && json.message) error = json.message;
    else if (typeof json.error === 'string' && json.error) error = json.error;
    else if (typeof json.error_description === 'string' && json.error_description) {
      error = json.error_description;
    }
    return { code, error };
  }
  return { code: undefined, error: undefined };
}

function responseError(res) {
  const body = extractBodyError(res);
  return body.error || `HTTP ${res && res.status ? res.status : 'error'}`;
}

function analyzeWriteResponse(res, { allow23505 = false, zeroRowMeansMissing = false } = {}) {
  const body = extractBodyError(res);
  const status = typeof res.status === 'number' ? res.status : 0;
  const error = body.error || `HTTP ${status || 'error'}`;

  if (allow23505 && body.code === '23505') return { kind: '23505' };

  if (status >= 200 && status < 300) {
    if (!res.jsonOk || !Array.isArray(res.json)) {
      return { kind: 'error', result: { status: 'error', error: 'Unexpected response from server' } };
    }
    if (res.json.length === 0) {
      if (zeroRowMeansMissing) return { kind: 'zero_row' };
      return { kind: 'error', result: { status: 'error', error: 'Unexpected empty response' } };
    }
    if (res.json.length === 1) return { kind: 'row', row: res.json[0] };
    return { kind: 'error', result: { status: 'error', error: 'Unexpected response row count' } };
  }

  if (
    status === 401 ||
    status === 403 ||
    body.code === 'PGRST301' ||
    body.code === 'PGRST303'
  ) {
    return { kind: 'terminal', result: { status: 'terminal', error } };
  }
  if (status === 408 || status === 429 || status >= 500) {
    return { kind: 'error', result: { status: 'error', error } };
  }
  if (status >= 400 && status < 500) {
    return { kind: 'terminal', result: { status: 'terminal', error } };
  }
  if (body.code && TERMINAL_POSTGREST_CODES.includes(body.code)) {
    return { kind: 'terminal', result: { status: 'terminal', error } };
  }
  return { kind: 'error', result: { status: 'error', error } };
}

function dekWrapEqual(a, b) {
  if (!a || !b) return false;
  return DEK_WRAP_COMPARE_FIELDS.every((field) => a[field] === b[field]);
}

function refsEqual(a, b) {
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  return (
    a.version === b.version &&
    a.nonce === b.nonce &&
    a.sha256 === b.sha256
  );
}

function isCompleteRef(ref) {
  return (
    isPlainObject(ref) &&
    Number.isInteger(ref.version) &&
    ref.version >= 1 &&
    isCanonicalNonce12(ref.nonce) &&
    isSha256Hex(ref.sha256)
  );
}

async function serverRowDecryptsAndValidates(userId, row, dekKey) {
  if (!dekKey) return false;
  if (
    !isPlainObject(row) ||
    !Number.isInteger(row.version) ||
    row.version < 1 ||
    typeof row.nonce !== 'string' ||
    typeof row.ciphertext !== 'string'
  ) {
    return false;
  }
  try {
    const plaintext = await decryptVault(
      row.nonce,
      row.ciphertext,
      dekKey,
      vaultAad(userId, row.version)
    );
    return validateVault(plaintext).ok;
  } catch {
    return false;
  }
}

function refreshCachedKeys(userId, validatedKeys) {
  const existing = readVaultCache(userId);
  if (existing.status !== 'ok') return;
  writeVaultCache(userId, { ...existing.cache, keys: validatedKeys });
}

/* -------------------------------------------------------------------------- */
/* Supabase helpers                                                           */
/* -------------------------------------------------------------------------- */

export async function ensureProfileRow(supabase, userId) {
  const url = restUrl('profiles');
  const postRes = await rawRequest(supabase, url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Prefer: 'resolution=ignore-duplicates'
    },
    body: JSON.stringify({ id: userId }),
    allowAuthRetry: true
  });
  if (postRes.kind === 'offline') {
    return { ok: false, error: postRes.error || 'Network request failed', offline: true };
  }
  if (postRes.kind === 'auth_error') {
    const out = { ok: false, error: postRes.error || 'Not signed in' };
    if (postRes.offline) out.offline = true;
    return out;
  }
  if (!(postRes.status >= 200 && postRes.status < 300)) {
    return { ok: false, error: responseError(postRes) };
  }

  const selectUrl = `${url}?id=eq.${encodeURIComponent(userId)}&select=*`;
  const getRes = await rawRequest(supabase, selectUrl, {
    method: 'GET',
    allowAuthRetry: true
  });
  if (getRes.kind === 'offline') {
    return { ok: false, error: getRes.error || 'Network request failed', offline: true };
  }
  if (getRes.kind === 'auth_error') {
    const out = { ok: false, error: getRes.error || 'Not signed in' };
    if (getRes.offline) out.offline = true;
    return out;
  }
  if (!(getRes.status >= 200 && getRes.status < 300)) {
    return { ok: false, error: responseError(getRes) };
  }
  if (!getRes.jsonOk || !Array.isArray(getRes.json)) {
    return { ok: false, error: 'Unexpected profile response' };
  }
  if (getRes.json.length === 0 || !isPlainObject(getRes.json[0])) {
    return { ok: false, error: 'Profile row is missing' };
  }
  return { ok: true, profile: normalizeProfilePrefs(getRes.json[0]) };
}

function viewStatesNonEmpty(value) {
  if (value === null || value === undefined) return false;
  if (isPlainObject(value)) return Object.keys(value).length > 0;
  return true;
}

export async function checkBootState(supabase, userId, profileRow) {
  const keysRes = await fetchVaultKeys(supabase, userId);
  if (!keysRes.ok) {
    const out = { ok: false, error: keysRes.error };
    if (keysRes.offline) out.offline = true;
    return out;
  }

  const vaultsRes = await runQuery(
    supabase.from('vaults').select('user_id').eq('user_id', userId).maybeSingle()
  );
  if (!vaultsRes.ok) {
    const out = { ok: false, error: vaultsRes.error };
    if (vaultsRes.offline) out.offline = true;
    return out;
  }

  const portfoliosRes = await runQuery(
    supabase
      .from('portfolios')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
  );
  if (!portfoliosRes.ok) {
    const out = { ok: false, error: portfoliosRes.error };
    if (portfoliosRes.offline) out.offline = true;
    return out;
  }

  const apiKeysRes = await runQuery(
    supabase
      .from('api_keys')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
  );
  if (!apiKeysRes.ok) {
    const out = { ok: false, error: apiKeysRes.error };
    if (apiKeysRes.offline) out.offline = true;
    return out;
  }

  let rawViewStates;
  if (isPlainObject(profileRow) && Object.prototype.hasOwnProperty.call(profileRow, 'view_states')) {
    rawViewStates = profileRow.view_states;
  } else {
    const profileRes = await runQuery(
      supabase.from('profiles').select('view_states').eq('id', userId).maybeSingle()
    );
    if (!profileRes.ok) {
      const out = { ok: false, error: profileRes.error };
      if (profileRes.offline) out.offline = true;
      return out;
    }
    rawViewStates =
      profileRes.data && typeof profileRes.data === 'object'
        ? profileRes.data.view_states
        : null;
  }

  return {
    ok: true,
    vaultKeysRow: keysRes.row,
    vaultsRowExists: vaultsRes.data !== null && vaultsRes.data !== undefined,
    hasLegacyPortfolios: typeof portfoliosRes.count === 'number' && portfoliosRes.count > 0,
    legacyApiKeyCount: typeof apiKeysRes.count === 'number' ? apiKeysRes.count : 0,
    viewStatesNonEmpty: viewStatesNonEmpty(rawViewStates),
    viewStates: isPlainObject(rawViewStates) ? rawViewStates : {},
    regularModeMarked: isPlainObject(rawViewStates) && rawViewStates._accountMode === 'regular'
  };
}

async function fetchPagedRows(buildQuery, pageSize = 1000) {
  const rows = [];
  let from = 0;
  let total = null;
  for (;;) {
    const res = await runQuery(buildQuery().range(from, from + pageSize - 1));
    if (!res.ok) return { ok: false, ...res };
    if (!Array.isArray(res.data)) {
      return { ok: false, error: 'Unexpected legacy row page', mismatch: true };
    }
    if (typeof res.count === 'number') total = res.count;
    for (const row of res.data) rows.push(row);
    if (res.data.length === 0) break;
    if (res.data.length < pageSize) break;
    from += pageSize;
    if (total !== null && rows.length > total) {
      return { ok: false, error: 'Legacy row count mismatch', mismatch: true };
    }
  }
  if (total !== null && rows.length !== total) {
    return { ok: false, error: 'Legacy row count mismatch', mismatch: true };
  }
  return { ok: true, rows };
}

async function readLegacyRows(supabase, userId) {
  const portfolioRes = await fetchPagedRows(() =>
    supabase
      .from('portfolios')
      .select('*', { count: 'exact' })
      .eq('user_id', userId)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
  );
  if (!portfolioRes.ok) return portfolioRes;
  const portfolios = portfolioRes.rows;
  const portfolioIds = [];
  for (const row of portfolios) {
    if (isPlainObject(row) && typeof row.id === 'string' && row.id) portfolioIds.push(row.id);
  }

  const assets = [];
  const transactions = [];
  for (let i = 0; i < portfolioIds.length; i += 50) {
    const chunk = portfolioIds.slice(i, i + 50);
    const assetRes = await fetchPagedRows(() =>
      supabase
        .from('assets')
        .select('*', { count: 'exact' })
        .in('portfolio_id', chunk)
        .order('id', { ascending: true })
    );
    if (!assetRes.ok) return assetRes;
    for (const row of assetRes.rows) assets.push(row);

    const txRes = await fetchPagedRows(() =>
      supabase
        .from('transactions')
        .select('*', { count: 'exact' })
        .in('portfolio_id', chunk)
        .order('date', { ascending: true })
        .order('id', { ascending: true })
    );
    if (!txRes.ok) return txRes;
    for (const row of txRes.rows) transactions.push(row);
  }

  return { ok: true, portfolios, assets, transactions };
}

export async function countLegacyRows(supabase, userId) {
  const res = await fetchPagedRows(() =>
    supabase
      .from('portfolios')
      .select('id')
      .eq('user_id', userId)
      .order('id', { ascending: true })
  );
  if (!res.ok) {
    const out = { ok: false, error: res.error };
    if (res.offline) out.offline = true;
    return out;
  }
  const ids = [];
  for (const row of res.rows) {
    if (!isPlainObject(row) || typeof row.id !== 'string' || !row.id) {
      return { ok: false, error: 'Unexpected legacy portfolio row shape' };
    }
    ids.push(row.id);
  }

  let assetCount = 0;
  let transactionCount = 0;
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const assetRes = await runQuery(
      supabase
        .from('assets')
        .select('id', { count: 'exact', head: true })
        .in('portfolio_id', chunk)
    );
    if (!assetRes.ok) {
      const out = { ok: false, error: assetRes.error };
      if (assetRes.offline) out.offline = true;
      return out;
    }
    assetCount += typeof assetRes.count === 'number' ? assetRes.count : 0;

    const txRes = await runQuery(
      supabase
        .from('transactions')
        .select('id', { count: 'exact', head: true })
        .in('portfolio_id', chunk)
    );
    if (!txRes.ok) {
      const out = { ok: false, error: txRes.error };
      if (txRes.offline) out.offline = true;
      return out;
    }
    transactionCount += typeof txRes.count === 'number' ? txRes.count : 0;
  }

  return {
    ok: true,
    legacyRowCounts: {
      portfolios: ids.length,
      assets: assetCount,
      transactions: transactionCount
    }
  };
}

function canonicalJson(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const keys = Object.keys(value).sort();
  const parts = [];
  for (const key of keys) {
    if (value[key] === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${canonicalJson(value[key])}`);
  }
  return `{${parts.join(',')}}`;
}

function sortedRowIds(rows) {
  const ids = new Set();
  for (const row of rows) {
    if (isPlainObject(row) && typeof row.id === 'string' && row.id) ids.add(row.id);
  }
  return Array.from(ids).sort();
}

export async function fetchLegacyIdentity(supabase, userId) {
  const rowsRes = await readLegacyRows(supabase, userId);
  if (!rowsRes.ok) {
    const out = { ok: false, error: rowsRes.error };
    if (rowsRes.offline) out.offline = true;
    if (rowsRes.mismatch) out.mismatch = true;
    return out;
  }
  const sortRows = (rows) =>
    [...rows].sort((a, b) => {
      const ak = isPlainObject(a) && typeof a.id === 'string' ? a.id : '';
      const bk = isPlainObject(b) && typeof b.id === 'string' ? b.id : '';
      return ak < bk ? -1 : ak > bk ? 1 : 0;
    });
  const portfolios = sortRows(rowsRes.portfolios);
  const assets = sortRows(rowsRes.assets);
  const transactions = sortRows(rowsRes.transactions);
  const digest = await sha256Hex(
    canonicalJson({ portfolios, assets, transactions })
  );
  return {
    ok: true,
    portfolioIds: sortedRowIds(rowsRes.portfolios),
    assetIds: sortedRowIds(rowsRes.assets),
    transactionIds: sortedRowIds(rowsRes.transactions),
    digest,
    counts: {
      portfolios: rowsRes.portfolios.length,
      assets: rowsRes.assets.length,
      transactions: rowsRes.transactions.length
    }
  };
}

export async function loadLegacyVault(supabase, userId) {
  const rowsRes = await readLegacyRows(supabase, userId);
  if (!rowsRes.ok) {
    const out = { ok: false, error: rowsRes.error };
    if (rowsRes.offline) out.offline = true;
    if (rowsRes.mismatch) out.mismatch = true;
    return out;
  }

  const profileRes = await runQuery(
    supabase.from('profiles').select('view_states').eq('id', userId).maybeSingle()
  );
  if (!profileRes.ok) {
    const out = { ok: false, error: profileRes.error };
    if (profileRes.offline) out.offline = true;
    return out;
  }
  const viewStates =
    profileRes.data && typeof profileRes.data === 'object' && profileRes.data.view_states !== undefined
      ? profileRes.data.view_states
      : null;

  const apiKeyRes = await runQuery(
    supabase
      .from('api_keys')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
  );
  if (!apiKeyRes.ok) {
    const out = { ok: false, error: apiKeyRes.error };
    if (apiKeyRes.offline) out.offline = true;
    return out;
  }
  const apiKeyCount = typeof apiKeyRes.count === 'number' ? apiKeyRes.count : 0;

  return {
    ok: true,
    snapshot: {
      portfolios: rowsRes.portfolios,
      assets: rowsRes.assets,
      transactions: rowsRes.transactions,
      viewStates,
      apiKeyCount
    }
  };
}

export async function fetchVaultKeys(supabase, userId) {
  const res = await runQuery(
    supabase.from('vault_keys').select('*').eq('user_id', userId).maybeSingle()
  );
  if (!res.ok) {
    const out = { ok: false, error: res.error };
    if (res.offline) out.offline = true;
    if (res.code) out.code = res.code;
    if (res.status) out.status = res.status;
    return out;
  }
  return { ok: true, row: res.data === undefined ? null : res.data };
}

export async function fetchVault(supabase, userId) {
  const res = await runQuery(
    supabase
      .from('vaults')
      .select('user_id, version, nonce, ciphertext, updated_at')
      .eq('user_id', userId)
      .maybeSingle()
  );
  if (!res.ok) {
    const out = { ok: false, error: res.error };
    if (res.offline) out.offline = true;
    if (res.code) out.code = res.code;
    if (res.status) out.status = res.status;
    return out;
  }
  return { ok: true, row: res.data === undefined ? null : res.data };
}

export async function createVaultRpc(supabase, keysPayload, vaultPayload) {
  const res = await runQuery(
    supabase.rpc('create_vault', { p_keys: keysPayload, p_vault: vaultPayload })
  );
  if (res.ok) return { ok: true };
  const out = { ok: false, error: res.error };
  if (res.offline) out.offline = true;
  if (res.code) out.code = res.code;
  if (res.status) out.status = res.status;
  return out;
}

function validateVaultKeyFields(fields) {
  if (!isPlainObject(fields)) return false;
  const keys = Object.keys(fields);
  const set = new Set(keys);
  const matches = (allowed) => allowed.length === keys.length && allowed.every((k) => set.has(k));
  return matches(PASS_WRAP_FIELDS) || matches(RECOVERY_WRAP_FIELDS) || matches(ALL_WRAP_FIELDS);
}

function rowMatchesSentFields(keys, fields) {
  for (const key of Object.keys(fields)) {
    if (keys[key] !== fields[key]) return false;
  }
  return true;
}

export async function updateVaultKeys(supabase, userId, fields, expectedWrapSeq) {
  if (!validateVaultKeyFields(fields)) {
    return { ok: false, error: 'Invalid vault_keys payload', invalidPayload: true };
  }
  const url = restUrl(
    `vault_keys?user_id=eq.${encodeURIComponent(userId)}&wrap_seq=eq.${encodeURIComponent(String(expectedWrapSeq))}`
  );
  const res = await rawRequest(supabase, url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    },
    body: JSON.stringify(fields),
    allowAuthRetry: true
  });
  if (res.kind === 'offline') {
    return { ok: false, error: res.error || 'Network request failed', offline: true };
  }
  if (res.kind === 'auth_error') {
    const out = { ok: false, error: res.error || 'Not signed in' };
    if (res.offline) out.offline = true;
    if (res.code) out.code = res.code;
    if (res.status) out.status = res.status;
    return out;
  }
  if (!(res.status >= 200 && res.status < 300)) {
    const body = extractBodyError(res);
    const out = { ok: false, error: responseError(res), status: res.status };
    if (body.code) out.code = body.code;
    return out;
  }
  if (!res.jsonOk || !Array.isArray(res.json)) {
    return { ok: false, error: 'Unexpected vault_keys response', status: res.status };
  }
  if (res.json.length === 0) {
    return {
      ok: false,
      conflict: true,
      error: 'Vault keys were updated on another device',
      status: res.status
    };
  }
  if (res.json.length !== 1) {
    return { ok: false, error: 'Unexpected vault_keys response row count', status: res.status };
  }
  const validated = validateVaultKeysRow(res.json[0], userId);
  if (!validated.ok) {
    return { ok: false, error: validated.error || 'Invalid vault_keys response', status: res.status };
  }
  if (!rowMatchesSentFields(validated.keys, fields)) {
    return { ok: false, error: 'Vault keys response did not match update', status: res.status };
  }
  if (
    Number.isInteger(expectedWrapSeq) &&
    validated.keys.wrap_seq !== expectedWrapSeq + 1
  ) {
    return { ok: false, error: 'Vault keys wrap_seq was not incremented', status: res.status };
  }
  return { ok: true, keys: validated.keys };
}

export async function updateProfile(supabase, userId, fields) {
  const url = restUrl(`profiles?id=eq.${encodeURIComponent(userId)}`);
  const body = {
    ...(isPlainObject(fields) ? fields : {}),
    updated_at: new Date().toISOString()
  };
  const res = await rawRequest(supabase, url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    },
    body: JSON.stringify(body),
    allowAuthRetry: true
  });
  if (res.kind === 'offline') {
    return { ok: false, error: res.error || 'Network request failed', offline: true };
  }
  if (res.kind === 'auth_error') {
    const out = { ok: false, error: res.error || 'Not signed in' };
    if (res.offline) out.offline = true;
    if (res.code) out.code = res.code;
    if (res.status) out.status = res.status;
    return out;
  }
  if (!(res.status >= 200 && res.status < 300)) {
    const bodyErr = extractBodyError(res);
    const out = { ok: false, error: responseError(res), status: res.status };
    if (bodyErr.code) out.code = bodyErr.code;
    return out;
  }
  if (!res.jsonOk || !Array.isArray(res.json)) {
    return { ok: false, error: 'Unexpected profile response', status: res.status };
  }
  if (res.json.length === 0) {
    return { ok: false, missing: true, error: 'Profile row is missing', status: res.status };
  }
  if (res.json.length !== 1) {
    return { ok: false, error: 'Unexpected profile response row count', status: res.status };
  }
  return { ok: true };
}

async function deleteOwnRowsStep(supabase, table, userId) {
  const res = await runQuery(supabase.from(table).delete().eq('user_id', userId));
  if (res.ok) return { ok: true };
  const out = { ok: false, error: res.error };
  if (res.offline) out.offline = true;
  return out;
}

export async function deleteOwnVaultRows(supabase, userId) {
  const vaults = await deleteOwnRowsStep(supabase, 'vaults', userId);
  const vaultKeys = await deleteOwnRowsStep(supabase, 'vault_keys', userId);
  return {
    ok: vaults.ok && vaultKeys.ok,
    steps: { vaults, vaultKeys }
  };
}

async function cleanupStep(query) {
  const res = await runQuery(query);
  if (res.ok) return { ok: true };
  const out = { ok: false, error: res.error };
  if (res.offline) out.offline = true;
  return out;
}

export async function cleanupAfterMigration(supabase, userId) {
  const apiKeys = await cleanupStep(
    supabase.from('api_keys').delete().eq('user_id', userId)
  );
  const portfolios = await cleanupStep(
    supabase.from('portfolios').delete().eq('user_id', userId)
  );
  const viewStates = await cleanupStep(
    supabase.from('profiles').update({ view_states: {} }).eq('id', userId)
  );
  return {
    ok: apiKeys.ok && portfolios.ok && viewStates.ok,
    steps: { apiKeys, portfolios, viewStates }
  };
}

export async function cleanupStaleProfile(supabase, userId) {
  const apiKeys = await cleanupStep(
    supabase.from('api_keys').delete().eq('user_id', userId)
  );
  const viewStates = await cleanupStep(
    supabase.from('profiles').update({ view_states: {} }).eq('id', userId)
  );
  return {
    ok: apiKeys.ok && viewStates.ok,
    steps: { apiKeys, viewStates }
  };
}

/* -------------------------------------------------------------------------- */
/* Vault save / insert with CAS reconciliation                                */
/* -------------------------------------------------------------------------- */

async function reconcileSaveZeroRow(supabase, userId, lastSent, session) {
  const vaultRes = await fetchVault(supabase, userId);
  if (!vaultRes.ok) {
    const out = { status: 'error', error: vaultRes.error };
    if (vaultRes.offline) out.offline = true;
    return out;
  }
  if (!vaultRes.row) return { status: 'missing' };
  const row = vaultRes.row;
  if (
    !isPlainObject(row) ||
    !Number.isInteger(row.version) ||
    row.version < 1 ||
    typeof row.nonce !== 'string' ||
    typeof row.ciphertext !== 'string'
  ) {
    return { status: 'error', error: 'Invalid server vault row' };
  }

  const keysRes = await fetchVaultKeys(supabase, userId);
  if (!keysRes.ok) {
    const out = { status: 'error', error: keysRes.error };
    if (keysRes.offline) out.offline = true;
    return out;
  }
  if (!keysRes.row) return { status: 'terminal', error: 'Vault keys are missing' };
  const validatedKeys = validateVaultKeysRow(keysRes.row, userId);
  if (!validatedKeys.ok) {
    return { status: 'error', error: validatedKeys.error || 'Invalid vault_keys row' };
  }

  let decrypted = false;
  if (session && session.keys && !dekWrapEqual(validatedKeys.keys, session.keys)) {
    const ok = await serverRowDecryptsAndValidates(userId, row, session.dekKey);
    if (!ok) return { status: 'rekeyed', error: 'Vault was reset or re-keyed on another device' };
    session.keys = validatedKeys.keys;
    refreshCachedKeys(userId, validatedKeys.keys);
    decrypted = true;
  }

  const serverRef = {
    version: row.version,
    nonce: row.nonce,
    sha256: await sha256Hex(row.ciphertext)
  };
  if (lastSent && refsEqual(serverRef, lastSent)) return { status: 'saved' };

  if (!decrypted) {
    const ok = await serverRowDecryptsAndValidates(userId, row, session && session.dekKey);
    if (!ok) return { status: 'rekeyed', error: 'Vault was reset or re-keyed on another device' };
  }
  return { status: 'conflict', serverVersion: row.version };
}

export async function saveVault(supabase, userId, baseVersion, snapshot, lastSent, session) {
  if (!isPlainObject(snapshot) || snapshot.version !== baseVersion + 1) {
    return { status: 'error', error: 'Invalid snapshot version' };
  }
  const url = restUrl(
    `vaults?user_id=eq.${encodeURIComponent(userId)}&version=eq.${encodeURIComponent(String(baseVersion))}`
  );
  const res = await rawRequest(supabase, url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    },
    body: JSON.stringify({
      version: snapshot.version,
      nonce: snapshot.nonce,
      ciphertext: snapshot.ciphertext
    }),
    allowAuthRetry: true
  });
  if (res.kind === 'offline') {
    return { status: 'error', error: res.error || 'Network request failed', offline: true };
  }
  if (res.kind === 'auth_error') {
    if (res.offline) return { status: 'error', error: res.error || 'Network request failed', offline: true };
    return { status: 'terminal', error: res.error || 'Not signed in' };
  }
  const analyzed = analyzeWriteResponse(res, {
    allow23505: false,
    zeroRowMeansMissing: true
  });
  if (analyzed.kind === 'row') return { status: 'saved' };
  if (analyzed.kind === 'zero_row') {
    return reconcileSaveZeroRow(supabase, userId, lastSent, session);
  }
  return analyzed.result;
}

async function reconcileInsertConflict(supabase, userId, snapshot, priorRefs, session) {
  const vaultRes = await fetchVault(supabase, userId);
  if (!vaultRes.ok) {
    const out = { status: 'error', error: vaultRes.error };
    if (vaultRes.offline) out.offline = true;
    return out;
  }
  if (!vaultRes.row) return { status: 'missing' };
  const row = vaultRes.row;

  const decryptOk = await serverRowDecryptsAndValidates(userId, row, session && session.dekKey);
  if (!decryptOk) {
    return { status: 'rekeyed', error: 'Vault was reset or re-keyed on another device' };
  }

  const keysRes = await fetchVaultKeys(supabase, userId);
  if (!keysRes.ok) {
    const out = { status: 'error', error: keysRes.error };
    if (keysRes.offline) out.offline = true;
    return out;
  }
  if (!keysRes.row) return { status: 'terminal', error: 'Vault keys are missing' };
  const validatedKeys = validateVaultKeysRow(keysRes.row, userId);
  if (!validatedKeys.ok) {
    return { status: 'rekeyed', error: validatedKeys.error || 'Invalid vault_keys row' };
  }
  if (session && session.keys && !dekWrapEqual(validatedKeys.keys, session.keys)) {
    session.keys = validatedKeys.keys;
    refreshCachedKeys(userId, validatedKeys.keys);
  }

  const serverRef = {
    version: row.version,
    nonce: row.nonce,
    sha256: await sha256Hex(row.ciphertext)
  };
  const insertedRef = {
    version: snapshot.version,
    nonce: snapshot.nonce,
    sha256: await sha256Hex(snapshot.ciphertext)
  };
  if (refsEqual(serverRef, insertedRef)) return { status: 'saved' };

  if (Array.isArray(priorRefs)) {
    for (const prior of priorRefs) {
      if (!isCompleteRef(prior)) continue;
      if (refsEqual(serverRef, prior)) {
        return { status: 'prior_matched', server: serverRef, serverVersion: serverRef.version };
      }
    }
  }
  return { status: 'conflict', serverVersion: row.version, server: serverRef };
}

export async function insertVaultSnapshot(
  supabase,
  userId,
  baseVersion,
  snapshot,
  priorRefs,
  session
) {
  if (!isPlainObject(snapshot) || snapshot.version !== baseVersion + 1) {
    return { status: 'error', error: 'Invalid snapshot version' };
  }
  const url = restUrl('vaults');
  const res = await rawRequest(supabase, url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    },
    body: JSON.stringify({
      user_id: userId,
      version: snapshot.version,
      nonce: snapshot.nonce,
      ciphertext: snapshot.ciphertext
    }),
    allowAuthRetry: true
  });
  if (res.kind === 'offline') {
    return { status: 'error', error: res.error || 'Network request failed', offline: true };
  }
  if (res.kind === 'auth_error') {
    if (res.offline) return { status: 'error', error: res.error || 'Network request failed', offline: true };
    return { status: 'terminal', error: res.error || 'Not signed in' };
  }
  const analyzed = analyzeWriteResponse(res, {
    allow23505: true,
    zeroRowMeansMissing: false
  });
  if (analyzed.kind === 'row') return { status: 'saved' };
  if (analyzed.kind === '23505') {
    return reconcileInsertConflict(supabase, userId, snapshot, priorRefs, session);
  }
  return analyzed.result;
}
