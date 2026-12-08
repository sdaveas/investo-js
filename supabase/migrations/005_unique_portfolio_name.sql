-- Portfolio names must be unique per user: POST /api/v1/transactions resolves
-- portfolios by name (`.eq('name', portfolio).single()`), so a duplicate name
-- makes `.single()` error and every later transaction insert fail.
-- ponytail: exact-match uniqueness (matches the lookup); case-insensitive
-- matching would need the API to use ilike too.
create unique index if not exists portfolios_user_id_name_key
  on portfolios (user_id, name);
