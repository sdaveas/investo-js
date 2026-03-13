-- Recurring movements: user-defined scheduled transactions
create table recurring_movements (
  id uuid primary key default gen_random_uuid(),
  portfolio_id uuid references portfolios(id) on delete cascade not null,
  ticker text not null default '_CASH',
  type text not null check (type in ('deposit', 'withdraw')),
  amount numeric not null,
  currency text not null,
  label text,
  schedule text not null,        -- 'last_day_of_month', 'first_day_of_month', 'day_N' (e.g. 'day_15')
  next_run_date date not null,
  last_run_date date,
  active boolean default true,
  created_at timestamptz default now()
);

create index idx_recurring_portfolio on recurring_movements(portfolio_id);
create index idx_recurring_next_run on recurring_movements(next_run_date) where active = true;

alter table recurring_movements enable row level security;

create policy "Users manage own recurring movements" on recurring_movements
  for all using (portfolio_id in (select id from portfolios where user_id = (select auth.uid())));

-- Compute the next run date after a given date for a schedule
create or replace function compute_next_run_date(p_schedule text, p_after date)
returns date language plpgsql immutable as $$
declare
  v_day int;
  v_next_month date;
  v_last_day int;
begin
  if p_schedule = 'last_day_of_month' then
    -- First day of the month after p_after, then go to its last day
    v_next_month := date_trunc('month', p_after + interval '1 month')::date;
    return (v_next_month + interval '1 month - 1 day')::date;

  elsif p_schedule = 'first_day_of_month' then
    return date_trunc('month', p_after + interval '1 month')::date;

  elsif p_schedule like 'day_%' then
    v_day := substring(p_schedule from 5)::int;
    -- Try same month first (if p_after is before that day this month)
    v_last_day := extract(day from (date_trunc('month', p_after) + interval '1 month - 1 day'))::int;
    if extract(day from p_after) < v_day then
      return date_trunc('month', p_after)::date + (least(v_day, v_last_day) - 1);
    end if;
    -- Otherwise next month
    v_next_month := date_trunc('month', p_after + interval '1 month')::date;
    v_last_day := extract(day from (v_next_month + interval '1 month - 1 day'))::int;
    return v_next_month + (least(v_day, v_last_day) - 1);

  else
    raise exception 'Unknown schedule: %', p_schedule;
  end if;
end;
$$;

-- Process all due recurring movements, inserting transactions and advancing next_run_date.
-- Handles catch-up: if multiple runs were missed, creates a transaction for each.
create or replace function process_recurring_movements()
returns void language plpgsql security definer as $$
declare
  r record;
begin
  for r in
    select * from recurring_movements
    where active = true and next_run_date <= current_date
    for update skip locked
  loop
    -- Insert one transaction per missed run
    while r.next_run_date <= current_date loop
      insert into transactions (portfolio_id, ticker, type, date, amount, currency)
      values (r.portfolio_id, r.ticker, r.type, r.next_run_date, r.amount, r.currency);

      r.next_run_date := compute_next_run_date(r.schedule, r.next_run_date);
    end loop;

    update recurring_movements
    set next_run_date = r.next_run_date,
        last_run_date = current_date
    where id = r.id;
  end loop;
end;
$$;

-- Schedule: run daily at midnight UTC
select cron.schedule('process-recurring-movements', '0 0 * * *', 'select process_recurring_movements()');
