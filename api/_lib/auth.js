import { createClient } from '@supabase/supabase-js';
import { createHash } from 'crypto';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
);

export function hashKey(raw) {
  return createHash('sha256').update(raw).digest('hex');
}

/**
 * Authenticate a request via API key.
 * Returns { userId, error, status }.
 */
export async function authenticate(req) {
  const auth = req.headers['authorization'];
  if (!auth?.startsWith('Bearer ')) {
    return { userId: null, error: 'Missing Authorization header', status: 401 };
  }

  const raw = auth.slice(7);
  if (!raw.startsWith('inv_')) {
    return { userId: null, error: 'Invalid API key format', status: 401 };
  }

  const hash = hashKey(raw);
  const { data, error } = await supabase
    .from('api_keys')
    .select('user_id')
    .eq('key_hash', hash)
    .maybeSingle();

  if (error) {
    return { userId: null, error: 'API key lookup unavailable', status: 500 };
  }
  if (!data) {
    return { userId: null, error: 'Invalid API key', status: 401 };
  }

  const { data: vaultKey, error: vaultError } = await supabase
    .from('vault_keys')
    .select('user_id')
    .eq('user_id', data.user_id)
    .maybeSingle();

  if (vaultError) {
    return { userId: null, error: 'Vault privacy check unavailable', status: 500 };
  }
  if (vaultKey) {
    return { userId: null, error: 'API keys are unavailable for end-to-end encrypted accounts', status: 403 };
  }

  // Fire-and-forget: update last_used_at (successful auth only)
  supabase
    .from('api_keys')
    .update({ last_used_at: new Date().toISOString() })
    .eq('key_hash', hash)
    .then(() => {});

  return { userId: data.user_id, error: null, status: 200 };
}

export { supabase };
