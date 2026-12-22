create table if not exists vault_keys (
  user_id uuid primary key references profiles(id) on delete cascade,
  kdf text not null default 'PBKDF2-SHA256' check (kdf = 'PBKDF2-SHA256'),
  key_version int not null default 1 check (key_version >= 1),
  iterations int not null check (
    (key_version = 1 and iterations = 600000)
    or (key_version > 1 and iterations between 100000 and 2000000)
  ),
  salt text not null check (length(salt) = 24 and salt ~ '^[A-Za-z0-9+/]{22}==$'),
  wrapped_dek text not null check (length(wrapped_dek) = 64 and wrapped_dek ~ '^[A-Za-z0-9+/]{64}$'),
  wrapped_nonce text not null check (length(wrapped_nonce) = 16 and wrapped_nonce ~ '^[A-Za-z0-9+/]{16}$'),
  recovery_salt text not null check (length(recovery_salt) = 24 and recovery_salt ~ '^[A-Za-z0-9+/]{22}==$'),
  recovery_wrapped_dek text not null check (length(recovery_wrapped_dek) = 64 and recovery_wrapped_dek ~ '^[A-Za-z0-9+/]{64}$'),
  recovery_nonce text not null check (length(recovery_nonce) = 16 and recovery_nonce ~ '^[A-Za-z0-9+/]{16}$'),
  wrap_seq integer not null default 1 check (wrap_seq >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists vaults (
  user_id uuid primary key references profiles(id) on delete cascade,
  version int not null default 1 check (version >= 1),
  nonce text not null check (length(nonce) = 16 and nonce ~ '^[A-Za-z0-9+/]{16}$'),
  ciphertext text not null check (
    ciphertext ~ '^[A-Za-z0-9+/]+={0,2}$'
    and length(ciphertext) % 4 = 0
    and length(ciphertext) between 24 and 400000
  ),
  updated_at timestamptz not null default now()
);

create or replace function set_vault_updated_at() returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create or replace function set_vault_keys_updated_at() returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  new.wrap_seq = old.wrap_seq + 1;
  return new;
end;
$$;

drop trigger if exists vault_keys_set_updated_at on vault_keys;
create trigger vault_keys_set_updated_at before update on vault_keys
  for each row execute function set_vault_keys_updated_at();

drop trigger if exists vaults_set_updated_at on vaults;
create trigger vaults_set_updated_at before update on vaults
  for each row execute function set_vault_updated_at();

-- Reject plaintext writes from old clients for accounts that have migrated.
create or replace function reject_legacy_plaintext_write() returns trigger
language plpgsql security definer set search_path = public as $$
declare uid uuid;
begin
  if TG_TABLE_NAME = 'portfolios' then
    uid := NEW.user_id;
  else
    select user_id into uid from portfolios where id = NEW.portfolio_id;
    if uid is null then
      raise exception 'plaintext write check could not resolve portfolio owner';
    end if;
  end if;
  if exists (select 1 from vault_keys where user_id = uid) then
    raise exception 'plaintext writes are disabled for end-to-end encrypted accounts';
  end if;
  return NEW;
end;
$$;

drop trigger if exists portfolios_reject_plaintext on portfolios;
create trigger portfolios_reject_plaintext before insert or update on portfolios
  for each row execute function reject_legacy_plaintext_write();
drop trigger if exists assets_reject_plaintext on assets;
create trigger assets_reject_plaintext before insert or update on assets
  for each row execute function reject_legacy_plaintext_write();
drop trigger if exists transactions_reject_plaintext on transactions;
create trigger transactions_reject_plaintext before insert or update on transactions
  for each row execute function reject_legacy_plaintext_write();

-- Old clients may also write view_states or create API keys after migration.
create or replace function reject_legacy_profile_write() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(NEW.view_states, '{}'::jsonb) is distinct from '{}'::jsonb
     and exists (select 1 from vault_keys where user_id = NEW.id) then
    raise exception 'view_states writes are disabled for end-to-end encrypted accounts';
  end if;
  return NEW;
end;
$$;
drop trigger if exists profiles_reject_legacy_view_states on profiles;
-- WHEN limits this to actual non-empty view_states changes: profile
-- inserts/upserts, dark_mode/display_currency updates, AND the post-migration
-- cleanup that clears view_states back to '{}' (or null) never fire it, so
-- cleanupAfterMigration/cleanupStaleProfile succeed after vault_keys exists.
create trigger profiles_reject_legacy_view_states before update on profiles
  for each row when (
    new.view_states is distinct from old.view_states
    and coalesce(new.view_states, '{}'::jsonb) is distinct from '{}'::jsonb
  )
  execute function reject_legacy_profile_write();

create or replace function reject_legacy_api_key_write() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from vault_keys where user_id = NEW.user_id) then
    raise exception 'API keys are disabled for end-to-end encrypted accounts';
  end if;
  return NEW;
end;
$$;
drop trigger if exists api_keys_reject_plaintext on api_keys;
create trigger api_keys_reject_plaintext before insert or update on api_keys
  for each row execute function reject_legacy_api_key_write();

-- The three legacy-write trigger functions run as security definer and rely
-- on reading vault_keys/portfolios past RLS. Verify that assumption at
-- migration time: each must exist, be security definer, and be owned by a
-- role with rolsuper or rolbypassrls (subscription owner/table owner may still
-- bypass; the explicit owner check fails closed instead of silently allowing
-- old-client writes if a subquery returns NULL under RLS).
do $$
declare f record; n int;
begin
  select count(*) into n
  from pg_proc
  where pronamespace = 'public'::regnamespace
    and proname in ('reject_legacy_plaintext_write',
                    'reject_legacy_profile_write',
                    'reject_legacy_api_key_write');
  if n <> 3 then
    raise exception 'legacy trigger functions missing: expected 3, found %', n;
  end if;
  for f in
    select p.proname, p.prosecdef, r.rolsuper, r.rolbypassrls,
           pg_get_userbyid(p.proowner) as owner_name
    from pg_proc p
    join pg_roles r on r.oid = p.proowner
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('reject_legacy_plaintext_write',
                        'reject_legacy_profile_write',
                        'reject_legacy_api_key_write')
  loop
    if not f.prosecdef or not (f.rolsuper or f.rolbypassrls) then
      raise exception 'trigger function % must be security definer owned by a role that bypasses RLS (owner %, security_definer=%, bypassrls=%)',
        f.proname, f.owner_name, f.prosecdef, f.rolbypassrls;
    end if;
  end loop;
end $$;

alter table vault_keys enable row level security;
alter table vaults enable row level security;
drop policy if exists "Users manage own vault keys" on vault_keys;
drop policy if exists "Users manage own vault" on vaults;

create policy "Users manage own vault keys" on vault_keys
  for all to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users manage own vault" on vaults
  for all to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

revoke all on vault_keys, vaults from anon, authenticated, public, service_role;
grant select, insert, update, delete on vault_keys, vaults to authenticated;
grant select on vault_keys to service_role;

create or replace function create_vault(p_keys jsonb, p_vault jsonb)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare n int;
begin
  if p_keys is null or jsonb_typeof(p_keys) <> 'object' or p_keys = '{}'::jsonb then
    raise exception 'invalid vault_keys payload';
  end if;
  if p_vault is null or jsonb_typeof(p_vault) <> 'object' or p_vault = '{}'::jsonb then
    raise exception 'invalid vault payload';
  end if;

  insert into vault_keys (user_id, kdf, iterations, salt, wrapped_dek, wrapped_nonce,
                          recovery_salt, recovery_wrapped_dek, recovery_nonce, key_version)
  select auth.uid(), coalesce(k.kdf, 'PBKDF2-SHA256'), k.iterations, k.salt, k.wrapped_dek,
         k.wrapped_nonce, k.recovery_salt, k.recovery_wrapped_dek, k.recovery_nonce,
         coalesce(k.key_version, 1)
  from jsonb_to_record(p_keys) as k(kdf text, iterations int, salt text, wrapped_dek text,
    wrapped_nonce text, recovery_salt text, recovery_wrapped_dek text, recovery_nonce text,
    key_version int);
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'invalid vault_keys payload'; end if;

  insert into vaults (user_id, version, nonce, ciphertext)
  select auth.uid(), coalesce(v.version, 1), v.nonce, v.ciphertext
  from jsonb_to_record(p_vault) as v(version int, nonce text, ciphertext text);
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'invalid vault payload'; end if;
end;
$$;

revoke all on function create_vault(jsonb, jsonb) from public;
grant execute on function create_vault(jsonb, jsonb) to authenticated;
