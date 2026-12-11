-- =====================================================================
-- 0005: Module on/off per company (super admin) + Audit log screen + english messages for new functions
--
-- Idea (2 layers):
--   1) Super admin decides which MODULES a company may use at all (this file).
--   2) The company owner then decides what each staff member may do (already built: memberships.perms).
-- A module key is the same id the software already uses in its permission list (sale, purchase, quotation, ...).
-- companies.features stores only the modules that are switched OFF, e.g. {"quotation": false}.
-- Everything not listed is ON, so a new module added later is ON by default and no old company breaks.
-- The check lives inside has_perm(), which every server write function already calls, so a module that is
-- switched off is refused by the SERVER too (hiding it on screen alone is never the protection).
-- =====================================================================
alter table companies add column features jsonb not null default '{}'::jsonb;

create or replace function company_feature_on(p_company uuid, p_feature text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select (features ->> p_feature)::boolean from companies where id = p_company), true);
$$;

create or replace function has_perm(p_company uuid, p_feature text, p_action text)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select company_feature_on(p_company, p_feature)
           and (m.role = 'owner' or (m.perms ->> (p_feature || '.' || p_action)) = 'true')
    from memberships m
    where m.company_id = p_company and m.user_id = auth.uid() and m.status = 'active'
  ), false);
$$;

-- Every module key the software knows (same ids as the permission list in the app)
create or replace function valid_feature_keys() returns text[] language sql immutable as $$
  select array['dashboard','daily_act','hotkeys','sysinfo','other','shifts',
               'sale','sale_return','cust_payment','quotation',
               'purchase','purchase_order','purchase_return','sup_payment',
               'customers','suppliers','cust_soa','sup_soa','debit_credit','areas',
               'inventory','cashbook','banks','expenses','assets','dasti','investment','withdrawal',
               'reports','profit_loss','financial'];
$$;

-- What each plan includes by default (only the OFF modules are listed)
create or replace function plan_default_features(p_plan text) returns jsonb language sql immutable as $$
  select case lower(coalesce(p_plan, 'trial'))
    when 'basic' then jsonb_build_object('purchase_order', false, 'quotation', false, 'assets', false, 'dasti', false,
                                         'investment', false, 'withdrawal', false, 'financial', false, 'profit_loss', false, 'shifts', false)
    when 'standard' then jsonb_build_object('assets', false, 'dasti', false, 'investment', false, 'withdrawal', false)
    else '{}'::jsonb end;
$$;

create or replace function admin_get_features(p_company uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare c companies%rowtype;
begin
  if not is_platform_admin() then raise exception 'NOT_ALLOWED: super admin only' using errcode = '42501'; end if;
  select * into c from companies where id = p_company;
  if not found then raise exception 'VALIDATION: company not found'; end if;
  return jsonb_build_object('features', c.features, 'plan', c.plan, 'plan_defaults', plan_default_features(c.plan),
                            'all_keys', to_jsonb(valid_feature_keys()));
end $$;

-- Save the full set of switched-off modules for one company
create or replace function admin_set_features(p_company uuid, p_features jsonb, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_old jsonb; v_new jsonb; k text;
begin
  if not is_platform_admin() then raise exception 'NOT_ALLOWED: super admin only' using errcode = '42501'; end if;
  if p_features is null or jsonb_typeof(p_features) <> 'object' then raise exception 'VALIDATION: features must be an object'; end if;
  for k in select jsonb_object_keys(p_features) loop
    if not (k = any (valid_feature_keys())) then raise exception 'VALIDATION: unknown module %', k; end if;
  end loop;
  select features into v_old from companies where id = p_company;
  if not found then raise exception 'VALIDATION: company not found'; end if;
  select coalesce(jsonb_object_agg(key, false), '{}'::jsonb) into v_new from jsonb_each(p_features) where value = 'false'::jsonb;
  update companies set features = v_new where id = p_company;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail)
  values (p_company, auth.uid(), 'admin.set_features', 'company', p_company,
          jsonb_build_object('before', v_old, 'after', v_new, 'reason', p_reason));
end $$;

create or replace function admin_apply_plan_defaults(p_company uuid, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_plan text; v_new jsonb;
begin
  if not is_platform_admin() then raise exception 'NOT_ALLOWED: super admin only' using errcode = '42501'; end if;
  select plan into v_plan from companies where id = p_company;
  if not found then raise exception 'VALIDATION: company not found'; end if;
  v_new := plan_default_features(v_plan);
  perform admin_set_features(p_company, v_new, coalesce(p_reason, 'Applied defaults of plan ' || v_plan));
  return v_new;
end $$;

-- Audit log for the super admin. Only PLATFORM-level actions are visible (admin.*, staff.*, company.*).
-- A company's own business actions (bills, payments...) are never shown here.
create or replace function admin_audit_list(p_limit int default 50, p_offset int default 0, p_company uuid default null, p_search text default null)
returns table (id bigint, at timestamptz, company_id uuid, company_name text, actor_email text, action text, detail jsonb, total bigint)
language plpgsql stable security definer set search_path = public, auth as $$
begin
  if not is_platform_admin() then raise exception 'NOT_ALLOWED: super admin only' using errcode = '42501'; end if;
  return query
    select a.id, a.at, a.company_id, c.name, u.email::text, a.action, a.detail, count(*) over()
    from audit_log a
    left join companies c on c.id = a.company_id
    left join auth.users u on u.id = a.user_id
    where (a.action like 'admin.%' or a.action like 'staff.%' or a.action like 'company.%')
      and (p_company is null or a.company_id = p_company)
      and (p_search is null or p_search = '' or a.action ilike '%' || p_search || '%' or c.name ilike '%' || p_search || '%' or u.email ilike '%' || p_search || '%')
    order by a.at desc, a.id desc
    limit greatest(1, least(coalesce(p_limit, 50), 200)) offset greatest(0, coalesce(p_offset, 0));
end $$;

-- my_context now also tells the browser which modules are switched off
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
                 'trial_ends', c.trial_ends, 'max_users', c.max_users, 'active', company_is_active(c.id),
                 'features', c.features),
    'me', jsonb_build_object('id', m.id, 'user_id', m.user_id, 'username', m.username, 'name', m.name, 'role', m.role, 'perms', m.perms),
    'staff', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'username', s.username, 'name', s.name, 'role', s.role,
                  'perms', s.perms, 'status', s.status) order by s.created_at)
                from memberships s where s.company_id = m.company_id), '[]'::jsonb));
end $$;

revoke all on function company_feature_on(uuid, text), valid_feature_keys(), plan_default_features(text) from public, anon;
revoke all on function admin_get_features(uuid), admin_set_features(uuid, jsonb, text), admin_apply_plan_defaults(uuid, text),
                       admin_audit_list(int, int, uuid, text) from public, anon;
revoke all on function has_perm(uuid, text, text), my_context() from public, anon;
grant execute on function company_feature_on(uuid, text), has_perm(uuid, text, text), my_context() to authenticated;
grant execute on function admin_get_features(uuid), admin_set_features(uuid, jsonb, text), admin_apply_plan_defaults(uuid, text),
                          admin_audit_list(int, int, uuid, text) to authenticated;
