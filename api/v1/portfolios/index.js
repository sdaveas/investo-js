import { authenticate, supabase } from '../../_lib/auth.js';

const MAX_NAME_LENGTH = 100;

// Postgres unique_violation — raised by portfolios_user_id_name_key
const UNIQUE_VIOLATION = '23505';

function readName(body) {
  const { name } = body || {};
  if (!name || typeof name !== 'string' || name.trim() === '') {
    return { error: 'Portfolio name is required' };
  }
  // Trim through the whole Unicode whitespace range, then cap the length
  const trimmed = name.trim();
  if (trimmed.length > MAX_NAME_LENGTH) {
    return { error: `Portfolio name must be at most ${MAX_NAME_LENGTH} characters` };
  }
  return { name: trimmed };
}

async function handleGet(req, res, userId) {
  const { data, error } = await supabase
    .from('portfolios')
    .select('id, name, created_at')
    .eq('user_id', userId)
    .order('created_at');

  if (error) {
    return res.status(500).json({ error: error.message });
  }

  return res.status(200).json(data);
}

async function handlePost(req, res, userId) {
  const { name, error: nameError } = readName(req.body);
  if (nameError) {
    return res.status(400).json({ error: nameError });
  }

  const { data, error } = await supabase
    .from('portfolios')
    .insert({ user_id: userId, name })
    .select('id, name, created_at')
    .single();

  if (error) {
    if (error.code === UNIQUE_VIOLATION) {
      return res.status(409).json({ error: `Portfolio "${name}" already exists` });
    }
    return res.status(500).json({ error: error.message });
  }

  return res.status(201).json(data);
}

export default async function handler(req, res) {
  // CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const { userId, error, status } = await authenticate(req);
  if (!userId) return res.status(status).json({ error });

  if (req.method === 'GET') return handleGet(req, res, userId);
  if (req.method === 'POST') return handlePost(req, res, userId);

  return res.status(405).json({ error: 'Method not allowed' });
}
