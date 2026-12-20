-- =====================================================================
-- 0021: TAX (GST / VAT) FOUNDATION + CURRENCY DISPLAY OPTION  -  step 3c
--  What:   * tax rates of a shop (table tax_rates + commands tax_rate_save / tax_rate_remove / tax_rate_list; only the Owner changes them);
--          * two accounts in every chart: 2100 Sales Tax / VAT Payable (output tax, system key tax_output) and 1600 Input Tax Receivable (tax_input);
--          * ONE rule for the tax arithmetic, tax_calc(amount, rate, inclusive), used by the server and (identical, tested against it) by the browser:
--              exclusive price: tax = round(net x rate / 100, 2),            gross = net + tax
--              inclusive price: tax = round(gross x rate / (100 + rate), 2),  net   = gross - tax
--            rounding is "half away from zero" to 2 decimals, PER LINE; the tax of a document is the SUM of its line taxes, and net + tax = gross exactly;
--          * tax_summary(company, from, to): output tax, input tax and the amount payable (or refundable), straight from the journal;
--          * company options with checks: taxEnabled, pricesIncludeTax, taxName, defaultTaxRateId, currencyPosition (before / after the amount);
--            the currency itself (any symbol or code up to 12 characters, e.g. $, PKR, AFN) was already a server-saved option.
--  Not yet: the bills (steps 5-6) carry the tax lines and post them to these two accounts; the items get their default tax rate in step 4;
--          a party already has tax_no and tax_exempt (0018). A bill keeps a COPY of the rate it used, so changing a rate later never changes an old bill.
--  Needs:  0017, 0018, 0011.
-- =====================================================================
do $$ begin
  if to_regclass('journal_lines') is null or to_regclass('partners') is null or to_regprocedure('save_company_settings(uuid,jsonb)') is null then
    raise exception 'RUN MIGRATIONS 0011, 0017 AND 0018 FIRST, then run this file again';
  end if;
end $$;

-- ---------------------------------------------------------------- the two tax accounts in every chart
create or replace function accounting_ensure(p_company uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from accounts where company_id = p_company and system_key = 'tax_input') then return; end if;
  insert into accounts (company_id, code, name, type, system_key) values
    (p_company, '1000', 'Cash in Hand',                    'asset',     'cash'),
    (p_company, '1010', 'Bank Accounts',                   'asset',     'bank'),
    (p_company, '1100', 'Accounts Receivable (Customers)', 'asset',     'receivable'),
    (p_company, '1200', 'Stock (Inventory)',               'asset',     'stock'),
    (p_company, '1300', 'Fixed Assets',                    'asset',     'fixed_assets'),
    (p_company, '1400', 'Staff Advances',                  'asset',     'staff_advances'),
    (p_company, '1500', 'Investments',                     'asset',     'investments'),
    (p_company, '1600', 'Input Tax Receivable',            'asset',     'tax_input'),
    (p_company, '2000', 'Accounts Payable (Suppliers)',    'liability', 'payable'),
    (p_company, '2100', 'Sales Tax / VAT Payable',         'liability', 'tax_output'),
    (p_company, '3000', 'Owner Capital',                   'equity',    'capital'),
    (p_company, '3100', 'Owner Drawings',                  'equity',    'drawings'),
    (p_company, '3200', 'Retained Earnings',               'equity',    'retained_earnings'),
    (p_company, '4000', 'Sales',                           'income',    'sales'),
    (p_company, '4100', 'Sales Returns',                   'income',    'sales_returns'),
    (p_company, '4200', 'Purchase Discount Received',      'income',    'purchase_discount'),
    (p_company, '4300', 'Other Income',                    'income',    'other_income'),
    (p_company, '5000', 'Cost of Goods Sold',              'expense',   'cogs'),
    (p_company, '5100', 'Sales Discount Given',            'expense',   'sales_discount'),
    (p_company, '5200', 'General Expenses',                'expense',   'expenses'),
    (p_company, '5300', 'Salaries',                        'expense',   'salaries'),
    (p_company, '5400', 'Stock Loss and Damage',           'expense',   'stock_loss')
  on conflict do nothing;
end $$;
revoke all on function accounting_ensure(uuid) from public, anon, authenticated;
select accounting_ensure(id) from companies;

-- ---------------------------------------------------------------- tax rates
create table if not exists tax_rates (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies(id) on delete cascade,
  name        text not null check (length(name) between 1 and 40),
  norm_name   text generated always as (party_norm(name)) stored,
  rate        numeric(7,4) not null check (rate >= 0 and rate <= 100),      -- percent; 0 = zero-rated / exempt
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  created_by  uuid,
  updated_at  timestamptz not null default now(),
  updated_by  uuid,
  unique (company_id, norm_name),
  unique (company_id, id)
);
alter table tax_rates enable row level security;
drop policy if exists read_own_company on tax_rates; create policy read_own_company on tax_rates for select using (is_member(company_id));
revoke all on tax_rates from anon;
revoke insert, update, delete, truncate on tax_rates from authenticated;

create or replace function tax_rate_json(r tax_rates) returns jsonb language sql stable as $$
  select jsonb_build_object('id', r.id, 'name', r.name, 'rate', r.rate, 'isActive', r.is_active);
$$;

-- p_rate: { id?, name, rate, isActive }   (only the Owner)
create or replace function tax_rate_save(p_company uuid, p_rate jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_role text; v_id uuid; v_new boolean; v_cur tax_rates%rowtype; v_row tax_rates%rowtype; v_name text; v_rate numeric; v_active boolean; v_dup text; v_default text;
begin
  if p_rate is null or jsonb_typeof(p_rate) <> 'object' then raise exception 'VALIDATION: the tax rate must be an object'; end if;
  v_role := cmd_member(p_company);
  if v_role <> 'owner' then raise exception 'NOT_ALLOWED: only the Owner can change tax rates' using errcode = '42501'; end if;
  begin v_id := nullif(btrim(coalesce(p_rate ->> 'id', '')), '')::uuid; exception when others then raise exception 'VALIDATION: the tax rate id is not valid'; end;
  v_new := v_id is null;
  if v_new then v_id := gen_random_uuid();
  else
    select * into v_cur from tax_rates where company_id = p_company and id = v_id for update;
    if not found then raise exception 'NOT_FOUND: this tax rate no longer exists'; end if;
  end if;
  v_name := btrim(case when p_rate ? 'name' then coalesce(p_rate ->> 'name', '') else coalesce(v_cur.name, '') end);
  if v_name = '' then raise exception 'VALIDATION: the tax rate name is required'; end if;
  if length(v_name) > 40 then raise exception 'VALIDATION: the tax rate name is too long (40 characters at most)'; end if;
  if p_rate ? 'rate' then
    begin v_rate := btrim(coalesce(p_rate ->> 'rate', ''))::numeric; exception when others then raise exception 'VALIDATION: the rate is not a number'; end;
  else v_rate := v_cur.rate; end if;
  if v_rate is null or v_rate::text in ('NaN', 'Infinity', '-Infinity') then raise exception 'VALIDATION: the rate is required'; end if;
  if v_rate < 0 or v_rate > 100 then raise exception 'VALIDATION: the rate must be between 0 and 100 percent'; end if;
  if round(v_rate, 4) <> v_rate then raise exception 'VALIDATION: the rate can have at most 4 decimal places'; end if;
  begin v_active := case when p_rate ? 'isActive' then (p_rate ->> 'isActive')::boolean else coalesce(v_cur.is_active, true) end;
  exception when others then raise exception 'VALIDATION: isActive must be true or false'; end;
  select name into v_dup from tax_rates where company_id = p_company and id <> v_id and norm_name = party_norm(v_name) limit 1;
  if v_dup is not null then raise exception 'DUPLICATE: a tax rate with this name already exists: %', v_dup; end if;
  if not v_new and not v_active then
    select settings ->> 'defaultTaxRateId' into v_default from companies where id = p_company;
    if v_default = v_id::text then raise exception 'VALIDATION: this is the default tax rate: choose another default first'; end if;
  end if;
  begin
    if v_new then insert into tax_rates (id, company_id, name, rate, is_active, created_by, updated_by) values (v_id, p_company, v_name, v_rate, v_active, auth.uid(), auth.uid()) returning * into v_row;
    else update tax_rates set name = v_name, rate = v_rate, is_active = v_active, updated_at = now(), updated_by = auth.uid() where company_id = p_company and id = v_id returning * into v_row; end if;
  exception when unique_violation then raise exception 'DUPLICATE: a tax rate with this name already exists';
  end;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail)
  values (p_company, auth.uid(), case when v_new then 'tax.rate.create' else 'tax.rate.edit' end, 'tax_rate', v_id,
          jsonb_build_object('name', v_name, 'rate', v_rate, 'active', v_active, 'was', case when v_new then null else jsonb_build_object('name', v_cur.name, 'rate', v_cur.rate, 'active', v_cur.is_active) end));
  return jsonb_build_object('taxRate', tax_rate_json(v_row));
end $$;

-- a rate can only be deleted when nothing uses it: no item, bill or other document names it, and it is not the default; otherwise deactivate it
create or replace function tax_rate_remove(p_company uuid, p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_role text; v_cur tax_rates%rowtype; v_used int;
begin
  v_role := cmd_member(p_company);
  if v_role <> 'owner' then raise exception 'NOT_ALLOWED: only the Owner can change tax rates' using errcode = '42501'; end if;
  select * into v_cur from tax_rates where company_id = p_company and id = p_id for update;
  if not found then raise exception 'NOT_FOUND: this tax rate no longer exists'; end if;
  select count(*) into v_used from cloud_docs d where d.company_id = p_company and not d.deleted and d.data ->> 'taxRateId' = p_id::text;
  if v_used > 0 or exists (select 1 from companies where id = p_company and settings ->> 'defaultTaxRateId' = p_id::text) then
    raise exception 'VALIDATION: % is in use (items, bills or the default tax setting), so it can not be deleted. Deactivate it instead.', v_cur.name;
  end if;
  delete from tax_rates where company_id = p_company and id = p_id;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'tax.rate.delete', 'tax_rate', p_id, jsonb_build_object('name', v_cur.name, 'rate', v_cur.rate));
  return jsonb_build_object('deleted', p_id);
end $$;

create or replace function tax_rate_list(p_company uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform cmd_member(p_company);
  return jsonb_build_object('taxRates', coalesce((select jsonb_agg(tax_rate_json(t) order by t.is_active desc, t.norm_name) from tax_rates t where t.company_id = p_company), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------- the ONE tax rule
create or replace function tax_calc(p_amount numeric, p_rate numeric, p_inclusive boolean default false) returns jsonb
language plpgsql immutable as $$
declare v_tax numeric; v_net numeric; v_gross numeric;
begin
  if p_amount is null or p_rate is null then raise exception 'VALIDATION: amount and rate are required'; end if;
  if p_amount < 0 then raise exception 'VALIDATION: the amount can not be negative'; end if;
  if round(p_amount, 2) <> p_amount then raise exception 'VALIDATION: the amount can have at most 2 decimal places'; end if;
  if p_rate < 0 or p_rate > 100 or round(p_rate, 4) <> p_rate then raise exception 'VALIDATION: the rate must be 0 to 100 with at most 4 decimal places'; end if;
  if p_inclusive then
    v_gross := p_amount; v_tax := round(v_gross * p_rate / (100 + p_rate), 2); v_net := v_gross - v_tax;
  else
    v_net := p_amount; v_tax := round(v_net * p_rate / 100, 2); v_gross := v_net + v_tax;
  end if;
  return jsonb_build_object('net', v_net, 'tax', v_tax, 'gross', v_gross);
end $$;

-- ---------------------------------------------------------------- the tax position, from the books
create or replace function tax_summary(p_company uuid, p_from date default null, p_to date default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_role text; v_out numeric; v_in numeric;
begin
  v_role := cmd_member(p_company);
  if v_role not in ('owner', 'manager', 'accountant') then raise exception 'NOT_ALLOWED: your role can not see the tax summary' using errcode = '42501'; end if;
  select coalesce(sum(case when a.system_key = 'tax_output' then l.credit - l.debit end), 0), coalesce(sum(case when a.system_key = 'tax_input' then l.debit - l.credit end), 0)
    into v_out, v_in
    from journal_lines l join accounts a on a.company_id = l.company_id and a.id = l.account_id
   where l.company_id = p_company and a.system_key in ('tax_output', 'tax_input')
     and (p_from is null or l.entry_date >= p_from) and (p_to is null or l.entry_date <= p_to);
  return jsonb_build_object('from', p_from, 'to', p_to, 'outputTax', v_out, 'inputTax', v_in, 'payable', v_out - v_in);   -- payable < 0 = a refund is due
end $$;

-- ---------------------------------------------------------------- company options with checks (0011 + the new options)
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
      -- tax and currency display options (0021)
      if v_key in ('taxEnabled', 'pricesIncludeTax') and jsonb_typeof(v_val) <> 'boolean' then raise exception 'VALIDATION: % must be on or off', v_key; end if;
      if v_key = 'taxName' and (jsonb_typeof(v_val) <> 'string' or length(btrim(v_val #>> '{}')) not between 1 and 20) then raise exception 'VALIDATION: the tax name must be 1 to 20 characters'; end if;
      if v_key = 'currencyPosition' and (jsonb_typeof(v_val) <> 'string' or (v_val #>> '{}') not in ('before', 'after')) then raise exception 'VALIDATION: the currency position must be before or after the amount'; end if;
      if v_key = 'defaultTaxRateId' and (jsonb_typeof(v_val) <> 'string' or not exists (select 1 from tax_rates t where t.company_id = p_company and t.is_active and t.id::text = (v_val #>> '{}'))) then
        raise exception 'VALIDATION: the default tax rate does not exist or is not active';
      end if;
      v_set := v_set || jsonb_build_object(v_key, case when v_key = 'taxName' then to_jsonb(btrim(v_val #>> '{}')) else v_val end); v_keys := array_append(v_keys, v_key);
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

-- ---------------------------------------------------------------- access
revoke all on function tax_rate_json(tax_rates), tax_calc(numeric, numeric, boolean) from public, anon, authenticated;
revoke all on function tax_rate_save(uuid, jsonb), tax_rate_remove(uuid, uuid), tax_rate_list(uuid), tax_summary(uuid, date, date) from public, anon;
grant execute on function tax_rate_save(uuid, jsonb), tax_rate_remove(uuid, uuid), tax_rate_list(uuid), tax_summary(uuid, date, date) to authenticated;
