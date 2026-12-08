import { authenticate, supabase } from '../../_lib/auth.js';

const MAX_NAME_LENGTH = 100;
const UNIQUE_VIOLATION = '23505';

function readName(body) {
  const { name } = body || {};
  if (!name || typeof name !== 'string' || name.trim() === '') {
    return { error: 'Portfolio name is required' };
  }
  const trimmed = name.trim();
  if (trimmed.length > MAX_NAME_LENGTH) {
    return { error: `Portfolio name must be at most ${MAX_NAME_LENGTH} characters` };
  }
  return { name: trimmed };
}

async function handlePut(req, res, userId, portfolioId) {
  const { name, error: nameError } = readName(req.body);
  if (nameError) {
    return res.status(400).json({ error: nameError });
  }

  // Ownership filter + update in one round trip. `maybeSingle` keeps "no rows"
  // distinguishable from a real DB error (which must surface as 500, not 404).
  const { data, error } = await supabase
    .from('portfolios')
    .update({ name, updated_at: new Date().toISOString() })
    .eq('id', portfolioId)
    .eq('user_id', userId)
    .select('id, name, created_at')
    .maybeSingle();

  if (error) {
    if (error.code === UNIQUE_VIOLATION) {
      return res.status(409).json({ error: `Portfolio "${name}" already exists` });
    }
    return res.status(500).json({ error: error.message });
  }

  if (!data) {
    return res.status(404).json({ error: 'Portfolio not found' });
  }

  return res.status(200).json(data);
}

async function handleDelete(req, res, userId, portfolioId) {
  if (req.query.confirm !== 'true') {
    // transactions.portfolio_id is `on delete cascade`, so count first and make
    // the caller opt in explicitly instead of silently wiping history.
    const { data: existing, error: checkError } = await supabase
      .from('portfolios')
      .select('id, name')
      .eq('id', portfolioId)
      .eq('user_id', userId)
      .maybeSingle();

    if (checkError) {
      return res.status(500).json({ error: checkError.message });
    }
    if (!existing) {
      return res.status(404).json({ error: 'Portfolio not found' });
    }

    const { count, error: countError } = await supabase
      .from('transactions')
      .select('id', { count: 'exact', head: true })
      .eq('portfolio_id', portfolioId);

    if (countError) {
      return res.status(500).json({ error: countError.message });
    }

    return res.status(409).json({
      error: 'Deletion requires confirmation',
      portfolio: existing.name,
      transactions: count ?? 0,
      hint: 'Repeat the request with ?confirm=true to delete it and all its transactions',
    });
  }

  const { data, error } = await supabase
    .from('portfolios')
    .delete()
    .eq('id', portfolioId)
    .eq('user_id', userId)
    .select('id')
    .maybeSingle();

  if (error) {
    return res.status(500).json({ error: error.message });
  }
  if (!data) {
    return res.status(404).json({ error: 'Portfolio not found' });
  }

  return res.status(204).end();
}

export default async function handler(req, res) {
  // CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const { id } = req.query;
  if (!id) {
    return res.status(400).json({ error: 'Portfolio ID is required' });
  }

  const { userId, error, status } = await authenticate(req);
  if (!userId) return res.status(status).json({ error });

  if (req.method === 'PUT') return handlePut(req, res, userId, id);
  if (req.method === 'DELETE') return handleDelete(req, res, userId, id);

  return res.status(405).json({ error: 'Method not allowed' });
}
