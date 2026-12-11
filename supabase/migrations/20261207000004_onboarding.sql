-- =====================================================================
-- Phase 1: company banana, login ke baad "main kaun hoon", staff jodna
--
-- Login ka tareeqa: screen par "Company Code + Username + Password". Supabase ko email chahiye, isliye
--   email = username@companycode.aryanasoft.app   (sirf andar ka naam, koi mail nahi jati)
-- Ek user (auth account) sirf EK company ka hota hai.
-- =====================================================================

alter table companies   add column code text;
create unique index companies_code_key on companies (code);
alter table memberships add column username text;
create unique index memberships_company_username_key on memberships (company_id, username);
create unique index memberships_one_company_per_user on memberships (user_id);   -- ek account = ek company

-- ------------------------------------------------------------ code / username ke qaide
create or replace function valid_company_code(p text) returns boolean language sql immutable as
$$ select p ~ '^[a-z0-9][a-z0-9-]{2,29}$' $$;
create or replace function valid_username(p text) returns boolean language sql immutable as
$$ select p ~ '^[a-z0-9][a-z0-9._-]{2,29}$' $$;

-- Login se pehle (setup wizard me) puchna: ye code khaali hai?  (anon bhi pooch sakta hai)
create or replace function company_code_available(p_code text) returns boolean
language plpgsql stable security definer set search_path = public as $$
begin
  p_code := lower(trim(coalesce(p_code, '')));
  if not valid_company_code(p_code) then return false; end if;
  return not exists (select 1 from companies where code = p_code);
end $$;

-- ------------------------------------------------------------ nayi company (setup wizard ka aakhri kadam)
-- Caller: abhi abhi signUp hua user (authenticated). Company + owner ka rishta ek hi transaction me.
create or replace function create_company(p_code text, p_name text, p_username text, p_display_name text, p_settings jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); v_id uuid := gen_random_uuid(); v_code text := lower(trim(coalesce(p_code,''))); v_un text := lower(trim(coalesce(p_username,'')));
begin
  if v_user is null then raise exception 'NOT_ALLOWED: pehle login/signup zaroori hai' using errcode = '42501'; end if;
  if exists (select 1 from memberships where user_id = v_user) then raise exception 'ALREADY: is account ki company pehle se hai'; end if;
  if not valid_company_code(v_code) then raise exception 'VALIDATION: company code 3 se 30 harf (a-z, 0-9, -) ka ho'; end if;
  if not valid_username(v_un) then raise exception 'VALIDATION: username 3 se 30 harf (a-z, 0-9, . _ -) ka ho'; end if;
  if length(trim(coalesce(p_name,''))) = 0 then raise exception 'VALIDATION: company ka naam zaroori hai'; end if;
  begin
    insert into companies (id, code, name, settings, status, plan, trial_ends, currency, fy_start_month)
    values (v_id, v_code, trim(p_name), coalesce(p_settings, '{}'::jsonb), 'trial', 'trial', current_date + 14,
            coalesce(p_settings ->> 'currency', 'Rs.'), coalesce((p_settings ->> 'fyStartMonth')::int, 1));
  exception when unique_violation then raise exception 'CODE_TAKEN: ye company code pehle se kisi ne le liya hai'; end;
  insert into memberships (company_id, user_id, username, name, role, perms)
  values (v_id, v_user, v_un, coalesce(nullif(trim(p_display_name), ''), v_un), 'owner', '{}'::jsonb);
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail)
  values (v_id, v_user, 'company.create', 'company', v_id, jsonb_build_object('code', v_code));
  return my_context();
end $$;

-- ------------------------------------------------------------ login ke baad: meri company, meri role, mere saathi
create or replace function my_context() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_user uuid := auth.uid(); m memberships%rowtype; c companies%rowtype;
begin
  if v_user is null then raise exception 'NOT_ALLOWED: login zaroori hai' using errcode = '42501'; end if;
  select * into m from memberships where user_id = v_user;
  if not found then
    return jsonb_build_object('has_company', false, 'platform_admin', is_platform_admin());
  end if;
  if m.status <> 'active' then raise exception 'DISABLED: aap ka account band hai' using errcode = '42501'; end if;
  select * into c from companies where id = m.company_id;
  return jsonb_build_object(
    'has_company', true,
    'platform_admin', is_platform_admin(),
    'company', jsonb_build_object('id', c.id, 'code', c.code, 'name', c.name, 'currency', c.currency,
                 'fy_start_month', c.fy_start_month, 'settings', c.settings, 'status', c.status, 'plan', c.plan,
                 'trial_ends', c.trial_ends, 'max_users', c.max_users, 'active', company_is_active(c.id)),
    'me', jsonb_build_object('id', m.id, 'user_id', m.user_id, 'username', m.username, 'name', m.name, 'role', m.role, 'perms', m.perms),
    'staff', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'username', s.username, 'name', s.name, 'role', s.role,
                  'perms', s.perms, 'status', s.status) order by s.created_at)
                from memberships s where s.company_id = m.company_id), '[]'::jsonb));
end $$;

-- ------------------------------------------------------------ staff (sirf owner)
-- Browser pehle staff ka login Supabase me banata hai (alag chhote client se), phir yahan uska rishta jorta hai.
create or replace function staff_add(p_company uuid, p_user_id uuid, p_username text, p_name text, p_role text, p_perms jsonb default '{}'::jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_un text := lower(trim(coalesce(p_username,''))); v_max int; v_n int; v_id uuid;
begin
  if not exists (select 1 from memberships where company_id = p_company and user_id = auth.uid() and role = 'owner' and status = 'active') then
    raise exception 'NOT_ALLOWED: sirf owner staff jod sakta hai' using errcode = '42501'; end if;
  if p_role not in ('manager','accountant','cashier','salesman','storekeeper') then raise exception 'VALIDATION: role galat'; end if;
  if not valid_username(v_un) then raise exception 'VALIDATION: username 3 se 30 harf (a-z, 0-9, . _ -) ka ho'; end if;
  if p_user_id is null then raise exception 'VALIDATION: user nahi mila'; end if;
  select max_users into v_max from companies where id = p_company;
  select count(*) into v_n from memberships where company_id = p_company and status = 'active';
  if v_n >= v_max then raise exception 'LIMIT: user ki had (%) poori ho chuki hai. Plan upgrade karein', v_max; end if;
  begin
    insert into memberships (company_id, user_id, username, name, role, perms)
    values (p_company, p_user_id, v_un, coalesce(nullif(trim(p_name), ''), v_un), p_role, coalesce(p_perms, '{}'::jsonb)) returning id into v_id;
  exception when unique_violation then raise exception 'EXISTS: ye username ya account pehle se istemal me hai'; end;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail)
  values (p_company, auth.uid(), 'staff.add', 'membership', v_id, jsonb_build_object('username', v_un, 'role', p_role));
  return v_id;
end $$;

create or replace function staff_update(p_company uuid, p_member uuid, p_name text default null, p_role text default null,
                                        p_perms jsonb default null, p_status text default null)
returns void language plpgsql security definer set search_path = public as $$
declare t memberships%rowtype;
begin
  if not exists (select 1 from memberships where company_id = p_company and user_id = auth.uid() and role = 'owner' and status = 'active') then
    raise exception 'NOT_ALLOWED: sirf owner staff badal sakta hai' using errcode = '42501'; end if;
  select * into t from memberships where id = p_member and company_id = p_company;
  if not found then raise exception 'VALIDATION: staff nahi mila'; end if;
  if t.role = 'owner' then raise exception 'NOT_ALLOWED: owner ko yahan se nahi badla ja sakta'; end if;
  if p_role is not null and p_role not in ('manager','accountant','cashier','salesman','storekeeper') then raise exception 'VALIDATION: role galat'; end if;
  if p_status is not null and p_status not in ('active','disabled') then raise exception 'VALIDATION: status galat'; end if;
  update memberships set name = coalesce(nullif(trim(p_name),''), name), role = coalesce(p_role, role),
         perms = coalesce(p_perms, perms), status = coalesce(p_status, status) where id = p_member;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail)
  values (p_company, auth.uid(), 'staff.update', 'membership', p_member, jsonb_build_object('role', p_role, 'status', p_status));
end $$;

-- ------------------------------------------------------------ ijazatein (Supabase har function sab ke liye kholta hai, isliye khud band/khole)
revoke all on function company_code_available(text) from public;
revoke all on function create_company(text,text,text,text,jsonb) from public, anon;
revoke all on function my_context() from public, anon;
revoke all on function staff_add(uuid,uuid,text,text,text,jsonb) from public, anon;
revoke all on function staff_update(uuid,uuid,text,text,jsonb,text) from public, anon;
grant execute on function company_code_available(text) to anon, authenticated;
grant execute on function create_company(text,text,text,text,jsonb), my_context(),
      staff_add(uuid,uuid,text,text,text,jsonb), staff_update(uuid,uuid,text,text,jsonb,text) to authenticated;
revoke all on function valid_company_code(text), valid_username(text) from public, anon, authenticated;
