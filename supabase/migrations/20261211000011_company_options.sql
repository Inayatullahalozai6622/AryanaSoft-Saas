-- =====================================================================
-- 0011: Company options (Settings screen) live on the SERVER
--  Before: the options were read from the server at login but every change made in Settings stayed in the browser only
--          (lost at the next login, different on every device, invisible to the server rules).
--  Now:    only the Owner can change them, the server keeps them (companies.settings + name / currency / fy_start_month),
--          every change is numbered (settings_rev) and written to the audit log, and every device pulls the latest.
--  Needs:  migrations 0001-0002 only (memberships, companies, company_is_active, audit_log).
-- =====================================================================
do $$ begin
  if to_regprocedure('company_is_active(uuid)') is null then
    raise exception 'RUN MIGRATIONS 0001-0002 FIRST';
  end if;
end $$;

alter table companies add column if not exists settings_rev int not null default 0;

create or replace function company_options_json(p_company uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('rev', c.settings_rev, 'settings', c.settings, 'name', c.name, 'currency', c.currency, 'fy_start_month', c.fy_start_month)
  from companies c where c.id = p_company;
$$;
revoke all on function company_options_json(uuid) from public, anon, authenticated;

-- any active member of the company can read the options (staff screens follow them)
create or replace function company_settings_get(p_company uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not exists (select 1 from memberships where company_id = p_company and user_id = auth.uid() and status = 'active') then
    raise exception 'NOT_ALLOWED: not a member of this company';
  end if;
  return company_options_json(p_company);
end $$;

-- only the Owner saves. p_patch = the options that changed (top-level names). A group (payOpts, billOpts, numbering...) is replaced as a whole;
-- a name sent as null is removed. name / currency / fyStartMonth go to their own columns. code, features, cloud, plan, status, id are never accepted here.
create or replace function save_company_settings(p_company uuid, p_patch jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid(); v_role text; v_key text; v_val jsonb;
  v_set jsonb := '{}'::jsonb; v_del text[] := '{}'; v_keys text[] := '{}';
  v_name text; v_cur text; v_fy int; v_rev int;
begin
  if v_user is null then raise exception 'NOT_ALLOWED: please log in'; end if;
  select role into v_role from memberships where company_id = p_company and user_id = v_user and status = 'active';
  if v_role is null then raise exception 'NOT_ALLOWED: not a member of this company'; end if;
  if v_role <> 'owner' then raise exception 'NOT_ALLOWED: only the Owner can change company options'; end if;
  if not company_is_active(p_company) then raise exception 'COMPANY_SUSPENDED: this company is suspended or its trial has ended'; end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then raise exception 'VALIDATION: the options must be an object'; end if;
  if length(p_patch::text) > 200000 then raise exception 'VALIDATION: the options are too large'; end if;

  perform 1 from companies where id = p_company for update;   -- one change at a time

  for v_key, v_val in select key, value from jsonb_each(p_patch) loop
    if v_key !~ '^[A-Za-z0-9_]{1,60}$' then raise exception 'VALIDATION: the option name "%" is not allowed', left(v_key, 40); end if;
    if v_key in ('code', 'features', 'cloud', 'plan', 'status', 'id', 'settings_rev') then continue; end if;
    if v_key = 'name' then
      if jsonb_typeof(v_val) <> 'string' or length(btrim(v_val #>> '{}')) < 1 or length(btrim(v_val #>> '{}')) > 120 then raise exception 'VALIDATION: the company name must be 1 to 120 characters'; end if;
      v_name := btrim(v_val #>> '{}'); v_keys := array_append(v_keys, 'name');
    elsif v_key = 'currency' then
      if jsonb_typeof(v_val) <> 'string' or length(btrim(v_val #>> '{}')) < 1 or length(btrim(v_val #>> '{}')) > 12 then raise exception 'VALIDATION: the currency must be 1 to 12 characters'; end if;
      v_cur := btrim(v_val #>> '{}'); v_keys := array_append(v_keys, 'currency');
    elsif v_key = 'fyStartMonth' then
      if jsonb_typeof(v_val) <> 'number' or (v_val #>> '{}') !~ '^\d{1,2}$' or (v_val #>> '{}')::int not between 1 and 12 then raise exception 'VALIDATION: the financial year start month must be 1 to 12'; end if;
      v_fy := (v_val #>> '{}')::int; v_keys := array_append(v_keys, 'fyStartMonth');
    elsif jsonb_typeof(v_val) = 'null' then
      v_del := array_append(v_del, v_key); v_keys := array_append(v_keys, v_key);
    else
      v_set := v_set || jsonb_build_object(v_key, v_val); v_keys := array_append(v_keys, v_key);
    end if;
  end loop;

  if cardinality(v_keys) = 0 then
    return company_options_json(p_company);   -- nothing to change: the number does not move
  end if;

  update companies
     set name = coalesce(v_name, name), currency = coalesce(v_cur, currency), fy_start_month = coalesce(v_fy, fy_start_month),
         settings = (settings - v_del) || v_set, settings_rev = settings_rev + 1
   where id = p_company
   returning settings_rev into v_rev;

  insert into audit_log (company_id, user_id, action, entity, entity_id, detail)
  values (p_company, v_user, 'settings.update', 'company', p_company, jsonb_build_object('keys', to_jsonb(v_keys), 'rev', v_rev));

  return company_options_json(p_company);
end $$;

revoke all on function company_settings_get(uuid), save_company_settings(uuid, jsonb) from public, anon;
grant execute on function company_settings_get(uuid), save_company_settings(uuid, jsonb) to authenticated;
