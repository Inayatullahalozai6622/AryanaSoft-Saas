-- 0051: (a) cash / bank rows and bank balances belong to the server only, (b) the Approval PIN is checked by the server. Needs 0001-0050. Safe to run twice.
create extension if not exists pgcrypto;

create table if not exists approval_pins (
  company_id uuid primary key references companies(id) on delete cascade,
  pin_hash text not null,
  updated_at timestamptz not null default now()
);
create table if not exists approval_state (
  company_id uuid not null references companies(id) on delete cascade,
  user_id uuid not null,
  fails int not null default 0,
  blocked_until timestamptz,
  granted_until timestamptz,
  primary key (company_id, user_id)
);
alter table approval_pins enable row level security;
alter table approval_state enable row level security;
revoke all on approval_pins, approval_state from public, anon, authenticated;

create or replace function approval_pin_set(p_company uuid, p_pin text) returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if not exists (select 1 from memberships where company_id = p_company and user_id = auth.uid() and status = 'active' and role = 'owner') or not company_is_active(p_company) then
    raise exception 'NOT_ALLOWED: only the owner can set the Approval PIN' using errcode = '42501';
  end if;
  if coalesce(p_pin, '') !~ '^\d{4,8}$' then raise exception 'VALIDATION: the PIN must be 4 to 8 digits'; end if;
  insert into approval_pins (company_id, pin_hash) values (p_company, crypt(p_pin, gen_salt('bf', 8)))
    on conflict (company_id) do update set pin_hash = excluded.pin_hash, updated_at = now();
  delete from approval_state where company_id = p_company;
  insert into audit_log (company_id, user_id, action) values (p_company, auth.uid(), 'approval.pin_set');
end $$;

-- a right PIN opens this user's 'with PIN' permissions for 5 minutes; 5 wrong tries block for 15 minutes.
-- Answers instead of raising, so that the count of wrong tries is kept.
create or replace function approval_unlock(p_company uuid, p_pin text) returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare v_hash text; s approval_state%rowtype;
begin
  if not exists (select 1 from memberships where company_id = p_company and user_id = auth.uid() and status = 'active') or not company_is_active(p_company) then
    raise exception 'NOT_ALLOWED: not a member' using errcode = '42501';
  end if;
  select pin_hash into v_hash from approval_pins where company_id = p_company;
  if v_hash is null then return jsonb_build_object('ok', false, 'set', false); end if;
  insert into approval_state (company_id, user_id) values (p_company, auth.uid()) on conflict do nothing;
  select * into s from approval_state where company_id = p_company and user_id = auth.uid() for update;
  if s.blocked_until > now() then return jsonb_build_object('ok', false, 'set', true, 'blocked', true); end if;
  if crypt(coalesce(p_pin, ''), v_hash) = v_hash then
    update approval_state set fails = 0, blocked_until = null, granted_until = now() + interval '5 minutes' where company_id = p_company and user_id = auth.uid();
    insert into audit_log (company_id, user_id, action) values (p_company, auth.uid(), 'approval.ok');
    return jsonb_build_object('ok', true, 'set', true);
  end if;
  update approval_state set fails = case when fails >= 4 then 0 else fails + 1 end, blocked_until = case when fails >= 4 then now() + interval '15 minutes' end
   where company_id = p_company and user_id = auth.uid();
  insert into audit_log (company_id, user_id, action) values (p_company, auth.uid(), 'approval.failed');
  return jsonb_build_object('ok', false, 'set', true);
end $$;
do $$ declare f text; begin
  foreach f in array array['approval_pin_set(uuid,text)', 'approval_unlock(uuid,text)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

create or replace function has_perm(p_company uuid, p_feature text, p_action text) returns boolean
language sql stable security definer set search_path = public as $$
  select case perm_level(p_company, p_feature, p_action)
    when 'yes' then true
    when 'pin' then exists (select 1 from approval_state where company_id = p_company and user_id = auth.uid() and granted_until > now())
    else false end
$$;

create or replace function cloud_no_money_writes(p_coll text, p_old jsonb, p_new jsonb, p_kind text) returns void language plpgsql immutable set search_path = public as $$
begin
  if p_coll in ('cashbook', 'bank_transactions')
     or (p_coll = 'banks' and (p_kind <> 'put' or p_old is null or p_old -> 'balance' is distinct from p_new -> 'balance')) then
    raise exception 'LOCKED: cash and bank entries can only be changed by the server' using errcode = '42501';
  end if;
end $$;
revoke all on function cloud_no_money_writes(text, jsonb, jsonb, text) from public, anon, authenticated;
do $patch$
declare v text := pg_get_functiondef('cloud_commit(uuid,uuid,jsonb)'::regprocedure); a text := 'perform cloud_write_guard(';
begin
  if position('cloud_no_money_writes' in v) > 0 then return; end if;
  if (length(v) - length(replace(v, a, ''))) / length(a) <> 1 then raise exception 'cloud_commit anchor not found exactly once'; end if;
  execute replace(v, a, 'perform cloud_no_money_writes(v_coll, case when v_found and not v_cur.deleted then v_cur.data end, v_data, v_kind);
    ' || a);
end $patch$;
