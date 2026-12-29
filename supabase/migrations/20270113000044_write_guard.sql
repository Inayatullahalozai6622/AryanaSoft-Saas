-- 0044: close the direct browser write paths, teach the server the role defaults, clean security warnings.
-- Needs 0001-0043. Safe to run twice.

-- Role defaults: same table as ROLE_DEFS in src/modules/permissions.jsx ('1' = allowed, 'p' = with Approval PIN)
create or replace function perm_role_defaults(p_role text) returns jsonb
language sql immutable set search_path = public as $$
  select coalesce(($j${"manager":{"dashboard.view":"1","daily_act.view":"1","hotkeys.view":"1","other.view":"1","shifts.view":"1","shifts.add":"1","sale.view":"1","sale.add":"1","sale.edit":"p","sale.cancel":"p","sale_return.view":"1","sale_return.add":"1","sale_return.edit":"p","sale_return.cancel":"p","cust_payment.view":"1","cust_payment.add":"1","cust_payment.edit":"p","cust_payment.cancel":"p","quotation.view":"1","quotation.add":"1","quotation.edit":"p","quotation.cancel":"p","purchase.view":"1","purchase.add":"1","purchase.edit":"p","purchase.cancel":"p","purchase_order.view":"1","purchase_order.add":"1","purchase_order.edit":"p","purchase_order.cancel":"p","purchase_return.view":"1","purchase_return.add":"1","purchase_return.edit":"p","purchase_return.cancel":"p","sup_payment.view":"1","sup_payment.add":"1","sup_payment.edit":"p","sup_payment.cancel":"p","customers.view":"1","customers.edit":"p","customers.cancel":"p","suppliers.view":"1","suppliers.edit":"p","suppliers.cancel":"p","cust_soa.view":"1","sup_soa.view":"1","debit_credit.view":"1","areas.view":"1","areas.edit":"p","areas.cancel":"p","inventory.view":"1","inventory.edit":"p","inventory.cancel":"p","cashbook.view":"1","banks.view":"1","expenses.view":"1","expenses.add":"1","expenses.edit":"p","expenses.cancel":"p","assets.view":"1","assets.add":"1","assets.edit":"p","assets.cancel":"p","reports.view":"1","profit_loss.view":"1","financial.view":"1"},"accountant":{"dashboard.view":"1","daily_act.view":"1","hotkeys.view":"1","sale.view":"1","sale_return.view":"1","purchase.view":"1","purchase_return.view":"1","cust_payment.view":"1","cust_payment.add":"1","cust_payment.edit":"p","cust_payment.cancel":"p","sup_payment.view":"1","sup_payment.add":"1","sup_payment.edit":"p","sup_payment.cancel":"p","customers.view":"1","suppliers.view":"1","cust_soa.view":"1","sup_soa.view":"1","debit_credit.view":"1","inventory.view":"1","cashbook.view":"1","banks.view":"1","expenses.view":"1","expenses.add":"1","expenses.edit":"p","expenses.cancel":"p","assets.view":"1","assets.add":"1","assets.edit":"p","assets.cancel":"p","reports.view":"1","profit_loss.view":"1","financial.view":"1"},"cashier":{"daily_act.view":"1","hotkeys.view":"1","shifts.view":"1","shifts.add":"1","sale.view":"1","sale.add":"1","sale.edit":"p","sale.cancel":"p","sale_return.view":"1","sale_return.add":"1","sale_return.edit":"p","sale_return.cancel":"p","cust_payment.view":"1","cust_payment.add":"1","cust_payment.edit":"p","cust_payment.cancel":"p","quotation.view":"1","quotation.add":"1","quotation.edit":"p","quotation.cancel":"p","customers.view":"1","cust_soa.view":"1","debit_credit.view":"1","inventory.view":"1","cashbook.view":"1","expenses.view":"1","expenses.add":"1","expenses.edit":"p","expenses.cancel":"p"},"salesman":{"hotkeys.view":"1","sale.view":"1","sale.add":"1","sale.edit":"p","sale.cancel":"p","quotation.view":"1","quotation.add":"1","quotation.edit":"p","quotation.cancel":"p","customers.view":"1","cust_soa.view":"1","inventory.view":"1"},"storekeeper":{"hotkeys.view":"1","purchase.view":"1","purchase.add":"1","purchase.edit":"p","purchase.cancel":"p","purchase_order.view":"1","purchase_order.add":"1","purchase_order.edit":"p","purchase_order.cancel":"p","purchase_return.view":"1","purchase_return.add":"1","purchase_return.edit":"p","purchase_return.cancel":"p","suppliers.view":"1","inventory.view":"1","inventory.edit":"p","inventory.cancel":"p"}}$j$::jsonb) -> p_role, '{}'::jsonb)
$$;

-- 'yes' / 'pin' / 'no' for the signed-in member: the Owner's own switch first, else the role default
create or replace function perm_level(p_company uuid, p_feature text, p_action text) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((
    select case
      when not company_feature_on(p_company, p_feature) then 'no'
      when m.role = 'owner' then 'yes'
      when coalesce(m.perms, '{}'::jsonb) ? (p_feature || '.' || p_action) then
        case m.perms ->> (p_feature || '.' || p_action) when 'true' then 'yes' when 'pin' then 'pin' else 'no' end
      else case perm_role_defaults(m.role) ->> (p_feature || '.' || p_action) when '1' then 'yes' when 'p' then 'pin' else 'no' end
    end
    from memberships m where m.company_id = p_company and m.user_id = auth.uid() and m.status = 'active'
  ), 'no')
$$;

-- has_perm: as before, but it now knows the role defaults. 'pin' is still NOT a yes (the server can not check the PIN yet).
create or replace function has_perm(p_company uuid, p_feature text, p_action text) returns boolean
language sql stable security definer set search_path = public as $$
  select perm_level(p_company, p_feature, p_action) = 'yes'
$$;

-- Rules for lists the browser still saves through cloud_commit
create or replace function cloud_write_guard(p_company uuid, p_role text, p_coll text, p_id text, p_old jsonb, p_new jsonb, p_kind text)
returns void language plpgsql stable security definer set search_path = public as $$
declare
  v_new boolean := p_kind = 'put' and p_old is null;
  v_filled boolean := p_id = '__blob__' and p_kind = 'put' and p_new not in ('[]'::jsonb, '{}'::jsonb);
  v_feat text; v_may boolean;
begin
  -- nobody: these are created only by their server commands
  if p_coll in ('investments', 'withdrawals', 'assets', 'expense_categories') and (v_filled or (v_new and p_id <> '__blob__')) then
    raise exception 'LOCKED: % can only be added from its own screen (server command)', p_coll using errcode = '42501';
  end if;
  if p_kind = 'put' and p_coll in ('expenses', 'investments', 'withdrawals', 'assets')
     and p_new ->> 'serverRef' = 'true' and coalesce(p_old ->> 'serverRef', '') <> 'true' then
    raise exception 'LOCKED: this entry can only be made by the server' using errcode = '42501';
  end if;
  if p_role = 'owner' then return; end if;

  -- staff: no new expense or money row from the browser (salary / advance, which does, is Owner only)
  if p_coll in ('expenses', 'cashbook', 'bank_transactions') and (v_new or v_filled) then
    raise exception 'NOT_ALLOWED: staff can not add % directly', p_coll using errcode = '42501';
  end if;

  if p_coll in ('expenses', 'investments', 'withdrawals', 'assets') then
    v_feat := case p_coll when 'investments' then 'investment' when 'withdrawals' then 'withdrawal' else p_coll end;
    if perm_level(p_company, v_feat, case when p_kind = 'del' then 'cancel' else 'edit' end) = 'no' then
      raise exception 'NOT_ALLOWED: you do not have permission for this action (%)', v_feat using errcode = '42501';
    end if;
  end if;

  if p_coll in ('expense_categories', 'asset_categories') then
    v_feat := case p_coll when 'expense_categories' then 'expenses' else 'assets' end;
    if perm_level(p_company, v_feat, 'add') = 'no' then
      raise exception 'NOT_ALLOWED: you do not have permission for this action (%)', v_feat using errcode = '42501';
    end if;
  end if;

  -- changing or removing money rows / bank balances: only someone who may cancel something
  if p_coll in ('cashbook', 'bank_transactions', 'banks', 'stock_movements') and not v_new then
    select bool_or(perm_level(p_company, f, 'cancel') <> 'no') into v_may
      from unnest(array['sale','purchase','sale_return','purchase_return','cust_payment','sup_payment','expenses','assets']) f;
    if not v_may and not (p_coll = 'stock_movements' and perm_level(p_company, 'inventory', 'edit') <> 'no') then
      raise exception 'NOT_ALLOWED: you do not have permission to change %', p_coll using errcode = '42501';
    end if;
  end if;

  if p_coll = 'stock_movements' and (v_new or v_filled) and perm_level(p_company, 'inventory', 'edit') = 'no' then
    raise exception 'NOT_ALLOWED: you do not have permission to adjust stock' using errcode = '42501';
  end if;

  -- closed days: staff may close past days (the app does it by itself) but can never open one again or close the future
  if p_coll = 'closed_days' then
    if p_kind = 'del' or p_id <> '__blob__' or jsonb_typeof(p_new) <> 'array' then
      raise exception 'NOT_ALLOWED: only the owner can change a closed day' using errcode = '42501';
    end if;
    if exists (select 1 from jsonb_array_elements(coalesce(p_old, '[]'::jsonb)) o
               where not exists (select 1 from jsonb_array_elements(p_new) n where n ->> 'date' = o ->> 'date')) then
      raise exception 'NOT_ALLOWED: a closed day can not be opened again' using errcode = '42501';
    end if;
    if exists (select 1 from jsonb_array_elements(p_new) n where coalesce(n ->> 'date', '9') > company_today(p_company)::text) then
      raise exception 'NOT_ALLOWED: a future day can not be closed' using errcode = '42501';
    end if;
  end if;
end $$;
revoke all on function cloud_write_guard(uuid, text, text, text, jsonb, jsonb, text) from public, anon, authenticated;

-- hook the guard into the deployed cloud_commit (every older lock stays as it is)
do $patch$
declare v text := pg_get_functiondef('cloud_commit(uuid,uuid,jsonb)'::regprocedure);
  a text := 'perform cloud_validate_doc(p_company';
begin
  if position('cloud_write_guard' in v) > 0 then return; end if;
  if (length(v) - length(replace(v, a, ''))) / length(a) <> 1 then raise exception 'cloud_commit anchor not found exactly once'; end if;
  execute replace(v, a, 'perform cloud_write_guard(p_company, v_role, v_coll, v_id, case when v_found and not v_cur.deleted then v_cur.data end, v_data, v_kind);
    ' || a);
end $patch$;

-- old first-design command, no screen uses it
revoke all on function post_sale_bill(uuid, jsonb) from public, anon, authenticated;
-- trigger helpers need not be callable over the API
revoke all on function journal_check_balanced() from public, anon, authenticated;
revoke all on function journal_immutable() from public, anon, authenticated;
do $$ begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    revoke all on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end $$;

-- fixed search_path on every function that had none
do $$ declare r record; begin
  for r in select p.oid::regprocedure f from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
             and not coalesce(array_to_string(p.proconfig, ',') like '%search_path%', false)
             and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  loop execute format('alter function %s set search_path = public', r.f); end loop;
end $$;

revoke all on function perm_level(uuid, text, text) from public, anon;
