-- 0045: lock dates as big ERPs have them. Needs 0001-0044. Safe to run twice.
-- scopes: 'sales' (sales, sale returns) | 'purchase' (purchases, purchase returns) | 'all' (everything) | 'hard' (everything, never reopened)

alter table accounting_locks add column if not exists sales_through date;
alter table accounting_locks add column if not exists purchase_through date;
alter table accounting_locks add column if not exists hard_through date;
alter table accounting_locks alter column locked_through drop not null;

create table if not exists lock_exceptions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  user_id uuid not null,
  scope text not null check (scope in ('sales', 'purchase', 'all')),
  until_at timestamptz not null,
  reason text not null,
  granted_by uuid not null,
  granted_at timestamptz not null default now(),
  revoked_at timestamptz
);
create index if not exists lock_exceptions_live on lock_exceptions (company_id, user_id, scope, until_at) where revoked_at is null;
alter table lock_exceptions enable row level security;
revoke all on lock_exceptions from public, anon, authenticated;

-- the ONE place that answers "books are closed up to which day, for this user, for this kind of entry"
create or replace function lock_through(p_company uuid, p_module text) returns date
language sql stable security definer set search_path = public as $$
  with ex as (select scope from lock_exceptions
               where company_id = p_company and user_id = auth.uid() and revoked_at is null and until_at > now())
  select greatest(
           l.hard_through,
           case when not exists (select 1 from ex where scope = 'all') then l.locked_through end,
           case when p_module = 'sales' and not exists (select 1 from ex where scope = 'sales') then l.sales_through end,
           case when p_module = 'purchase' and not exists (select 1 from ex where scope = 'purchase') then l.purchase_through end)
    from accounting_locks l where l.company_id = p_company
$$;
revoke all on function lock_through(uuid, text) from public, anon, authenticated;

create or replace function lock_owner(p_company uuid) returns uuid
language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from memberships where company_id = p_company and user_id = auth.uid() and status = 'active' and role = 'owner')
     or not company_is_active(p_company) then
    raise exception 'NOT_ALLOWED: only the owner can lock or reopen the books' using errcode = '42501';
  end if;
  return auth.uid();
end $$;
revoke all on function lock_owner(uuid) from public, anon, authenticated;

-- set / move / remove one lock date. Moving it back is reopening and needs a reason. 'hard' only moves forward.
create or replace function lock_set(p_company uuid, p_scope text, p_through date, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_user uuid := lock_owner(p_company); l accounting_locks; v_old date; v_reopen boolean;
begin
  if p_scope is null or p_scope not in ('sales', 'purchase', 'all', 'hard') then raise exception 'VALIDATION: unknown lock type'; end if;
  if p_through > company_today(p_company) then raise exception 'VALIDATION: a lock date can not be in the future'; end if;
  insert into accounting_locks (company_id, locked_by) values (p_company, v_user) on conflict (company_id) do nothing;
  select * into l from accounting_locks where company_id = p_company for update;
  v_old := case p_scope when 'sales' then l.sales_through when 'purchase' then l.purchase_through when 'all' then l.locked_through else l.hard_through end;
  v_reopen := v_old is not null and (p_through is null or p_through < v_old);
  if v_reopen and p_scope = 'hard' then raise exception 'LOCKED: a hard lock can never be moved back'; end if;
  if v_reopen and coalesce(btrim(p_reason), '') = '' then raise exception 'VALIDATION: give a reason for reopening'; end if;
  update accounting_locks set
    sales_through    = case when p_scope = 'sales' then p_through else sales_through end,
    purchase_through = case when p_scope = 'purchase' then p_through else purchase_through end,
    locked_through   = case when p_scope = 'all' then p_through else locked_through end,
    hard_through     = case when p_scope = 'hard' then p_through else hard_through end,
    locked_by = v_user, locked_at = now()
   where company_id = p_company;
  insert into audit_log (company_id, user_id, action, detail)
    values (p_company, v_user, 'accounting.lock', jsonb_build_object('scope', p_scope, 'from', v_old, 'to', p_through, 'reason', p_reason));
  return jsonb_build_object('scope', p_scope, 'through', p_through);
end $$;

-- the older command keeps working: it is the 'all' lock
create or replace function accounting_lock_period(p_company uuid, p_through date) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if p_through is null then raise exception 'VALIDATION: the date is required'; end if;
  perform lock_set(p_company, 'all', p_through, 'accounting_lock_period');
  return jsonb_build_object('locked_through', p_through);
end $$;

-- let one person work in a locked period for a limited time (at most 7 days)
create or replace function lock_exception_grant(p_company uuid, p_user uuid, p_scope text, p_minutes int, p_reason text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_owner uuid := lock_owner(p_company); v_id uuid;
begin
  if p_scope is null or p_scope not in ('sales', 'purchase', 'all') then raise exception 'VALIDATION: unknown lock type'; end if;
  if p_minutes is null or p_minutes < 1 or p_minutes > 10080 then raise exception 'VALIDATION: the time must be between 1 minute and 7 days'; end if;
  if coalesce(btrim(p_reason), '') = '' then raise exception 'VALIDATION: give a reason'; end if;
  if not exists (select 1 from memberships where company_id = p_company and user_id = p_user and status = 'active') then
    raise exception 'VALIDATION: this user is not in the company';
  end if;
  insert into lock_exceptions (company_id, user_id, scope, until_at, reason, granted_by)
    values (p_company, p_user, p_scope, now() + make_interval(mins => p_minutes), btrim(p_reason), v_owner) returning id into v_id;
  insert into audit_log (company_id, user_id, action, detail)
    values (p_company, v_owner, 'accounting.exception', jsonb_build_object('user', p_user, 'scope', p_scope, 'minutes', p_minutes, 'reason', p_reason));
  return v_id;
end $$;

create or replace function lock_exception_revoke(p_company uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_owner uuid := lock_owner(p_company);
begin
  update lock_exceptions set revoked_at = now() where id = p_id and company_id = p_company and revoked_at is null;
  if not found then raise exception 'VALIDATION: this permission was not found'; end if;
  insert into audit_log (company_id, user_id, action, detail) values (p_company, v_owner, 'accounting.exception_end', jsonb_build_object('id', p_id));
end $$;

-- what the owner screen shows
create or replace function lock_status(p_company uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform lock_owner(p_company);
  return jsonb_build_object(
    'today', company_today(p_company),
    'locks', coalesce((select jsonb_build_object('sales', sales_through, 'purchase', purchase_through, 'all', locked_through, 'hard', hard_through)
                         from accounting_locks where company_id = p_company), '{}'::jsonb),
    'staff', coalesce((select jsonb_agg(jsonb_build_object('userId', user_id, 'name', name) order by name)
                         from memberships where company_id = p_company and status = 'active'), '[]'::jsonb),
    'exceptions', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'name', m.name, 'scope', e.scope, 'until', e.until_at, 'reason', e.reason) order by e.until_at)
                         from lock_exceptions e join memberships m on m.company_id = e.company_id and m.user_id = e.user_id
                        where e.company_id = p_company and e.revoked_at is null and e.until_at > now()), '[]'::jsonb));
end $$;

do $$ declare f text; begin
  foreach f in array array['lock_set(uuid,text,date,text)','accounting_lock_period(uuid,date)','lock_exception_grant(uuid,uuid,text,int,text)','lock_exception_revoke(uuid,uuid)','lock_status(uuid)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- every posting command now asks lock_through()
do $patch$
declare r record; v text; m text; n int := 0;
  pat text := 'select\s+locked_through\s+into\s+v_locked\s+from\s+accounting_locks\s+where\s+company_id\s*=\s*p_company\s*;';
begin
  for r in select oid, proname from pg_proc where pronamespace = 'public'::regnamespace and prosrc ~ pat loop
    m := case when r.proname like 'sale\_%' then 'sales' when r.proname like 'purchase\_%' then 'purchase' else 'all' end;
    v := regexp_replace(pg_get_functiondef(r.oid), pat, format('v_locked := lock_through(p_company, %L);', m), 'g');
    execute v; n := n + 1;
  end loop;
  if exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and prosrc ~ 'into\s+v_locked\s+from\s+accounting_locks') then
    raise exception 'a command still reads the lock table directly';
  end if;
  raise notice 'patched % functions', n;
end $patch$;
