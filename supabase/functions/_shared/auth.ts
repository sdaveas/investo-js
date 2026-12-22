import { createClient } from 'npm:@supabase/supabase-js@2';

const DEFAULT_ORIGINS = 'https://whatihave.xyz,http://localhost:5173';

function allowedOrigins(): string[] {
  return (Deno.env.get('ALLOWED_ORIGINS') ?? DEFAULT_ORIGINS)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin') ?? '';
  const allowed = allowedOrigins();
  return {
    'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : allowed[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
}

export function isAllowedOrigin(req: Request, requireExplicit = false): boolean {
  const origin = req.headers.get('Origin');
  if (!origin) return !requireExplicit;
  return allowedOrigins().includes(origin);
}

/**
 * True when the request is authenticated with the project's service-role key
 * (i.e. called by our own server-side proxy). Safe only because verify_jwt = true
 * has already checked the signature at the gateway.
 */
export function isServiceRole(req: Request): boolean {
  const token = req.headers.get('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return false;
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return payload.role === 'service_role';
  } catch {
    return false;
  }
}

/**
 * Returns the signed-in user from the request's Supabase access token, or null.
 * verify_jwt alone is not enough: it also accepts the public anon key.
 */
export async function requireUser(req: Request) {
  const token = req.headers.get('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return null;
  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  if (!url || !anonKey) return null;
  const client = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.auth.getUser(token);
  return error ? null : data.user;
}
