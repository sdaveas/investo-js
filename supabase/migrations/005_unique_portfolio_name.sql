-- Portfolio names must be unique per user: POST /api/v1/transactions resolves
-- portfolios by name (`.eq('name', portfolio).single()`), so a duplicate name
-- makes `.single()` error and every later transaction insert fail.
-- ponytail: exact-match uniqueness (matches the lookup); case-insensitive
-- matching would need the API to use ilike too.

-- Legacy clients could create duplicate (user_id, name) rows, which would make
-- the unique index below fail. Deterministically rename duplicates per user
-- ordered by (created_at, id): keep the first row, rename each later duplicate
-- to the first free exact-case `base (n)` suffix (n starting at 2), truncated
-- to 100 Unicode code points so the suffixed name fits. No-op when there are
-- no duplicates.
do $$
declare
  u record;
  r record;
  used text[];
  kept_names text[];
  suffix text;
  n int;
  max_base int;
  cand text;
begin
  for u in
    select distinct user_id
    from portfolios
    where name is not null
    group by user_id, name
    having count(*) > 1
  loop
    -- All existing names for this user, plus renames applied below, so a new
    -- suffixed name never collides with another row (kept, renamed, or later).
    select coalesce(array_agg(distinct name), '{}'::text[])
      into used
      from portfolios
      where user_id = u.user_id and name is not null;

    kept_names := '{}'::text[];

    for r in
      select id, name
      from portfolios
      where user_id = u.user_id and name is not null
      order by created_at asc, id asc
    loop
      if not (r.name = any(kept_names)) then
        kept_names := array_append(kept_names, r.name);
        continue;
      end if;

      n := 2;
      loop
        suffix := ' (' || n || ')';
        max_base := 100 - char_length(suffix);
        cand := left(r.name, greatest(max_base, 0)) || suffix;
        exit when not (cand = any(used));
        n := n + 1;
      end loop;

      update portfolios set name = cand where id = r.id;
      used := array_append(used, cand);
      kept_names := array_append(kept_names, cand);
    end loop;
  end loop;
end $$;

create unique index if not exists portfolios_user_id_name_key
  on portfolios (user_id, name);
