/**
 * Plaintext data layer for regular accounts.
 * Regular accounts use the normalized portfolios/assets/transactions tables
 * and may create API keys. Secret accounts use plainDb only during an
 * explicit migration to a regular account.
 */
import { validateVault, validateVaultKeysRow } from './crypto.js';

const NETWORK_TIMEOUT_MS = 15_000;
const REGULAR_MODE_FIELD = '_accountMode';

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function run(builder) {
  let timer = null;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('Request timed out'), { timeout: true })), NETWORK_TIMEOUT_MS);
    });
    const result = await Promise.race([Promise.resolve().then(() => builder), timeout]);
    if (!result) return { ok: true, data: null, count: null };
    if (result.error) {
      const err = result.error;
      const rawStatus = result.status ?? err.status ?? err.statusCode;
      const status = typeof rawStatus === 'number' && rawStatus > 0 ? rawStatus : undefined;
      const code = (typeof err.code === 'string' && err.code) || (typeof result.code === 'string' && result.code) || undefined;
      return {
        ok: false,
        error: err.message || 'Request failed',
        offline: !code && status === undefined,
        code,
        status,
      };
    }
    return { ok: true, data: result.data ?? null, count: typeof result.count === 'number' ? result.count : null };
  } catch (err) {
    return { ok: false, error: err?.message || 'Network request failed', offline: true };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchAllRows(buildQuery, pageSize = 1000) {
  const rows = [];
  let from = 0;
  for (;;) {
    const res = await run(buildQuery().range(from, from + pageSize - 1));
    if (!res.ok) return res;
    if (!Array.isArray(res.data)) return { ok: false, error: 'Unexpected plaintext row page' };
    for (const row of res.data) rows.push(row);
    if (res.data.length < pageSize) break;
    from += pageSize;
  }
  return { ok: true, rows };
}

export function isRegularModeMarked(viewStates) {
  return isPlainObject(viewStates) && viewStates[REGULAR_MODE_FIELD] === 'regular';
}

export function regularViewStatesWithMarker(viewStates) {
  const base = isPlainObject(viewStates) ? viewStates : {};
  return { ...base, [REGULAR_MODE_FIELD]: 'regular' };
}

export async function setRegularModeMarker(supabase, userId, currentViewStates) {
  const res = await run(
    supabase
      .from('profiles')
      .update({ view_states: regularViewStatesWithMarker(currentViewStates), updated_at: new Date().toISOString() })
      .eq('id', userId)
      .select('id')
  );
  if (!res.ok) return res;
  if (!Array.isArray(res.data) || res.data.length === 0) {
    return { ok: false, error: 'Profile row is missing' };
  }
  return { ok: true };
}

export async function ensureDefaultRegularPortfolio(supabase, userId) {
  const existing = await run(supabase.from('portfolios').select('id').eq('user_id', userId).limit(1));
  if (!existing.ok) return existing;
  if (Array.isArray(existing.data) && existing.data.length > 0) return { ok: true };
  const inserted = await run(
    supabase.from('portfolios').insert({ user_id: userId, name: 'Default' }).select('id').single()
  );
  if (inserted.ok || inserted.code === '23505') return { ok: true };
  return inserted;
}

const sameNum = (a, b) => {
  if (a === null || a === undefined) return b === null || b === undefined;
  if (b === null || b === undefined) return false;
  return Number(a) === Number(b);
};

function desiredAssetRows(vault) {
  const rows = [];
  for (const p of vault.portfolios) {
    for (const a of p.assets) {
      rows.push({
        portfolio_id: p.id,
        ticker: a.ticker,
        name: a.name,
        color: a.color,
        hidden: a.hidden === true,
      });
    }
  }
  return rows;
}

function desiredTxRows(vault) {
  const rows = [];
  for (const p of vault.portfolios) {
    for (const tx of p.transactions) {
      rows.push({
        id: tx.id,
        portfolio_id: p.id,
        ticker: tx.ticker,
        type: tx.type,
        date: tx.date,
        shares: tx.shares ?? null,
        price_at_entry: tx.priceAtEntry ?? null,
        amount: tx.amount ?? null,
        currency: tx.currency ?? null,
      });
    }
  }
  return rows;
}

/**
 * Pure diff between already-loaded plaintext rows and the vault document.
 * Exported for tests; side effects happen only in syncRegularVault().
 */
export function buildPlainSyncPlan({ existingPortfolioIds, existingAssets, existingTransactions, vault }) {
  const vaultIds = new Set(vault.portfolios.map((p) => p.id));
  const existingPids = new Set((existingPortfolioIds || []).filter((id) => typeof id === 'string'));
  const deletePortfolioIds = [...existingPids].filter((id) => !vaultIds.has(id));

  const upsertPortfolios = vault.portfolios.map((p) => ({
    id: p.id,
    name: p.name,
    created_at: p.createdAt,
    updated_at: p.updatedAt,
  }));

  const assetsByKey = new Map();
  for (const row of existingAssets || []) {
    if (!row || typeof row.portfolio_id !== 'string' || typeof row.ticker !== 'string') continue;
    assetsByKey.set(`${row.portfolio_id}\u0000${row.ticker}`, row);
  }
  const desiredAssets = desiredAssetRows(vault);
  const upsertAssets = [];
  const keepAssetIds = new Set();
  for (const row of desiredAssets) {
    const prev = assetsByKey.get(`${row.portfolio_id}\u0000${row.ticker}`);
    if (prev) keepAssetIds.add(prev.id);
    if (
      !prev ||
      prev.name !== row.name ||
      prev.color !== row.color ||
      (prev.hidden === true) !== row.hidden
    ) {
      upsertAssets.push(row);
    }
  }
  const deleteAssetIds = (existingAssets || [])
    .filter((row) => row && typeof row.id === 'string' && !keepAssetIds.has(row.id))
    .map((row) => row.id);

  const txsById = new Map();
  for (const row of existingTransactions || []) {
    if (row && typeof row.id === 'string') txsById.set(row.id, row);
  }
  const desiredTxs = desiredTxRows(vault);
  const upsertTransactions = [];
  const desiredTxIds = new Set();
  for (const row of desiredTxs) {
    desiredTxIds.add(row.id);
    const prev = txsById.get(row.id);
    const same = !!prev
      && prev.portfolio_id === row.portfolio_id
      && prev.ticker === row.ticker
      && prev.type === row.type
      && String(prev.date) === String(row.date)
      && sameNum(prev.shares, row.shares)
      && sameNum(prev.price_at_entry, row.price_at_entry)
      && sameNum(prev.amount, row.amount)
      && (prev.currency ?? null) === (row.currency ?? null);
    if (!same) upsertTransactions.push(row);
  }
  const deleteTransactionIds = [...txsById.keys()].filter((id) => !desiredTxIds.has(id));

  return {
    deletePortfolioIds,
    upsertPortfolios,
    deleteAssetIds,
    upsertAssets,
    deleteTransactionIds,
    upsertTransactions,
  };
}

async function executeDelete(builder, ids, label) {
  if (ids.length === 0) return { ok: true };
  const res = await run(builder.in(ids));
  if (!res.ok) return { ...res, error: res.error || `Could not delete ${label}` };
  return { ok: true };
}

async function executeUpsert(builder, rows, options, label) {
  if (rows.length === 0) return { ok: true };
  const res = await run(builder.upsert(rows, options));
  if (!res.ok) return { ...res, error: res.error || `Could not save ${label}` };
  return { ok: true };
}

/**
 * Replace the user's plaintext portfolio rows with the vault document's state.
 * Deletions that free unique names run before upserts; transaction/asset
 * deletes run after upserts so a failed write leaves the previous rows intact.
 */
export async function syncRegularVault(supabase, userId, vault) {
  const validated = validateVault(vault);
  if (!validated.ok) return { ok: false, error: validated.error || 'Invalid vault' };
  const vaultDoc = validated.vault;

  const existingP = await run(supabase.from('portfolios').select('id').eq('user_id', userId));
  if (!existingP.ok) return existingP;
  if (!Array.isArray(existingP.data)) return { ok: false, error: 'Unexpected portfolio response' };
  const existingPortfolioIds = existingP.data.map((r) => r.id);
  const vaultIds = vaultDoc.portfolios.map((p) => p.id);
  const stalePortfolioIds = existingPortfolioIds.filter((id) => !vaultIds.includes(id));
  if (stalePortfolioIds.length > 0) {
    const delP = await run(supabase.from('portfolios').delete().in('id', stalePortfolioIds));
    if (!delP.ok) return delP;
  }
  if (vaultIds.length === 0) return { ok: false, error: 'Vault has no portfolios' };

  const existingA = await fetchAllRows(() =>
    supabase
      .from('assets')
      .select('id, portfolio_id, ticker, name, color, hidden')
      .in('portfolio_id', vaultIds)
  );
  if (!existingA.ok) return existingA;

  const existingT = await fetchAllRows(() =>
    supabase
      .from('transactions')
      .select('id, portfolio_id, ticker, type, date, shares, price_at_entry, amount, currency')
      .in('portfolio_id', vaultIds)
  );
  if (!existingT.ok) return existingT;

  const plan = buildPlainSyncPlan({
    existingPortfolioIds,
    existingAssets: existingA.rows,
    existingTransactions: existingT.rows,
    vault: vaultDoc,
  });

  const portfolioRows = plan.upsertPortfolios.map((p) => ({ ...p, user_id: userId }));
  const upP = await executeUpsert(supabase.from('portfolios'), portfolioRows, { onConflict: 'id' }, 'portfolios');
  if (!upP.ok) return upP;

  const upA = await executeUpsert(supabase.from('assets'), plan.upsertAssets, { onConflict: 'portfolio_id,ticker' }, 'assets');
  if (!upA.ok) return upA;
  const delA = await executeDelete(supabase.from('assets').delete(), plan.deleteAssetIds, 'assets');
  if (!delA.ok) return delA;

  const now = new Date().toISOString();
  const txRows = plan.upsertTransactions.map((r) => ({ ...r, updated_at: now }));
  const upT = await executeUpsert(supabase.from('transactions'), txRows, { onConflict: 'id' }, 'transactions');
  if (!upT.ok) return upT;
  const delT = await executeDelete(supabase.from('transactions').delete(), plan.deleteTransactionIds, 'transactions');
  if (!delT.ok) return delT;

  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* Secret -> regular migration helpers                                       */
/* -------------------------------------------------------------------------- */

export function vaultKeysInsertRowFromSession(userId, keys) {
  const checked = validateVaultKeysRow(keys, userId);
  if (!checked.ok) return null;
  const k = checked.keys;
  return {
    user_id: k.user_id,
    kdf: k.kdf,
    key_version: k.key_version,
    iterations: k.iterations,
    salt: k.salt,
    wrapped_dek: k.wrapped_dek,
    wrapped_nonce: k.wrapped_nonce,
    recovery_salt: k.recovery_salt,
    recovery_wrapped_dek: k.recovery_wrapped_dek,
    recovery_nonce: k.recovery_nonce,
    wrap_seq: k.wrap_seq,
  };
}

export async function deleteVaultKeysRow(supabase, userId) {
  return run(supabase.from('vault_keys').delete().eq('user_id', userId));
}

export async function deleteVaultRow(supabase, userId) {
  return run(supabase.from('vaults').delete().eq('user_id', userId));
}

export async function restoreVaultKeysRow(supabase, userId, keys) {
  const row = vaultKeysInsertRowFromSession(userId, keys);
  if (!row) return { ok: false, error: 'Vault key material is invalid' };
  return run(supabase.from('vault_keys').insert(row));
}

/* -------------------------------------------------------------------------- */
/* API keys (regular accounts only)                                          */
/* -------------------------------------------------------------------------- */

export async function createApiKey(supabase, userId, name, keyHash) {
  const res = await run(
    supabase
      .from('api_keys')
      .insert({ user_id: userId, name, key_hash: keyHash })
      .select('id, name, created_at')
      .single()
  );
  if (!res.ok) return res;
  return { ok: true, key: res.data };
}

export async function listApiKeys(supabase, userId) {
  const res = await run(
    supabase
      .from('api_keys')
      .select('id, name, created_at, last_used_at')
      .eq('user_id', userId)
      .order('created_at')
  );
  if (!res.ok) return res;
  return { ok: true, keys: Array.isArray(res.data) ? res.data : [] };
}

export async function deleteApiKey(supabase, keyId) {
  return run(supabase.from('api_keys').delete().eq('id', keyId));
}
