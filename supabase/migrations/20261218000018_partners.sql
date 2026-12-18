-- =====================================================================
-- 0018: PARTNERS = ONE record for a customer, a supplier, or BOTH  (+ AREAS on a real table)  -  step 3a of the new database design
--  Why:    the old design kept a "Both" party as TWO records (a customer and a supplier) glued together with linkedCustomerId / linkedSupplierId,
--          with code everywhere to keep the two halves in step and to add their balances. Now a party is ONE row with two role flags.
--  One ledger: everything a party owes us or we owe it is posted to the journal with party_ref = the party's id, on the Receivable account (sales side)
--          or the Payable account (purchase side). The party's position = sum of (debit - credit) over both accounts (positive: they owe us,
--          negative: we owe them). One statement (partner_statement) shows both sides with one running balance. Setting one side off against the
--          other is just a journal entry (debit Payable, credit Receivable) - no "via customer" payment trick.
--  Rules (kept from 0013): name required; the same name (spaces and capitals ignored) can exist only once per company; the same phone only once;
--          the area must exist; status / type / price level checked; credit limit not negative; opening balance in 2 decimals;
--          the opening balance can be changed only while the party has no transactions; a role (customer / supplier) can not be removed while
--          the party has transactions on that side; a party with any accounting record can only be deactivated, never deleted.
--          Anyone active in the company may ADD a party; changing needs the Customers / Suppliers Edit permission (of a role the party has),
--          deleting needs Cancel; the owner may do everything; a module that is off in the plan is refused by the server.
--  Opening balance: posted to the journal (positive: Debit Receivable / Credit Owner Capital; negative: Debit Owner Capital / Credit Payable).
--  Names:  the table is called `partners` because the old unused `parties` table of 0001 is still used by legacy functions and tests; it goes
--          when the bills move to the new design. The screens keep saying "Party".
--  Nothing existing changes: the old party_save / area_save of 0013 and the cloud_docs lists keep working until the screens are switched (step 3b).
--  Needs:  0017 (journal), 0012.
-- =====================================================================
do $$ begin
  if to_regprocedure('journal_post(uuid,jsonb)') is null then
    raise exception 'RUN MIGRATION 0017 FIRST (20261217000017_accounting_core.sql), then run this file again';
  end if;
end $$;

-- ---------------------------------------------------------------- areas (region + area)
alter table areas add column if not exists region text not null default '';
alter table areas add column if not exists created_at timestamptz not null default now();
alter table areas drop constraint if exists areas_company_id_name_key;
create unique index if not exists areas_region_name on areas (company_id, lower(btrim(region)), lower(btrim(name)));

-- ---------------------------------------------------------------- helpers
create or replace function party_norm(p text) returns text language sql immutable parallel safe as $$
  select lower(regexp_replace(coalesce(p, ''), '[\s\u00A0]+', '', 'g'));
$$;

-- text -> money: at most 2 decimals, no NaN / infinity, not absurdly large; blank = 0
create or replace function money_in(p text, p_what text, p_signed boolean default false) returns numeric language plpgsql immutable as $$
declare v numeric;
begin
  if p is null or btrim(p) = '' then return 0; end if;
  begin v := btrim(p)::numeric; exception when others then raise exception 'VALIDATION: % is not a number', p_what; end;
  if v::text in ('NaN', 'Infinity', '-Infinity') then raise exception 'VALIDATION: % is not a number', p_what; end if;
  if abs(v) >= 1000000000000 then raise exception 'VALIDATION: % is too large', p_what; end if;
  if v < 0 and not p_signed then raise exception 'VALIDATION: % can not be negative', p_what; end if;
  if round(v, 2) <> v then raise exception 'VALIDATION: % can have at most 2 decimal places', p_what; end if;
  return v;
end $$;

-- login + member + company running (every command starts here)
create or replace function cmd_member(p_company uuid) returns text
language plpgsql stable security definer set search_path = public as $$
declare v_role text;
begin
  if auth.uid() is null then raise exception 'NOT_ALLOWED: please log in' using errcode = '42501'; end if;
  select role into v_role from memberships where company_id = p_company and user_id = auth.uid() and status = 'active';
  if v_role is null then raise exception 'NOT_ALLOWED: not a member of this company' using errcode = '42501'; end if;
  if not company_is_active(p_company) then raise exception 'COMPANY_SUSPENDED: this company is suspended or its trial has ended'; end if;
  return v_role;
end $$;

-- ---------------------------------------------------------------- partners
create table if not exists partners (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null references companies(id) on delete cascade,
  is_customer      boolean not null default true,
  is_supplier      boolean not null default false,
  name             text not null,
  norm_name        text generated always as (party_norm(name)) stored,
  phone            text not null default '',
  address          text not null default '',
  email            text not null default '',
  whatsapp         text not null default '',
  notes            text not null default '',
  area_id          uuid references areas(id),
  price_level      text not null default 'retail',
  credit_limit     numeric(18,2) not null default 0 check (credit_limit >= 0),
  opening_balance  numeric(18,2) not null default 0,       -- + the party owes us, - we owe the party (the journal holds the real entry)
  opening_entry    uuid,                                   -- the journal entry that carries the current opening balance
  tax_no           text not null default '',               -- the party's tax registration number (NTN / GST / VAT no.)
  tax_exempt       boolean not null default false,
  status           text not null default 'active' check (status in ('active', 'inactive')),
  created_at       timestamptz not null default now(),
  created_by       uuid,
  updated_at       timestamptz not null default now(),
  updated_by       uuid,
  check (is_customer or is_supplier),
  unique (company_id, norm_name),
  unique (company_id, id)
);
create unique index if not exists partners_phone_unique on partners (company_id, phone) where phone <> '';
create index if not exists partners_list   on partners (company_id, status, norm_name, id);
create index if not exists partners_prefix on partners (company_id, norm_name text_pattern_ops);
create index if not exists partners_area   on partners (company_id, area_id) where area_id is not null;

create or replace function partner_to_json(r partners) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', r.id, 'type', case when r.is_customer and r.is_supplier then 'both' when r.is_customer then 'customer' else 'supplier' end,
    'name', r.name, 'phone', r.phone, 'address', r.address, 'email', r.email, 'whatsapp', r.whatsapp, 'notes', r.notes,
    'areaId', r.area_id, 'area', (select a.name from areas a where a.id = r.area_id), 'region', (select a.region from areas a where a.id = r.area_id),
    'priceLevel', r.price_level, 'creditLimit', r.credit_limit, 'openingBalance', r.opening_balance,
    'taxNo', r.tax_no, 'taxExempt', r.tax_exempt, 'status', r.status, 'createdAt', r.created_at, 'updatedAt', r.updated_at);
$$;

-- ---------------------------------------------------------------- what a party has done
-- transactions = entries of the journal that are not the opening balance, plus documents of the OLD design that still name this party
create or replace function partner_legacy_use(p_company uuid, p_id uuid, p_side text default null) returns int
language sql stable security definer set search_path = public as $$
  select (select count(*) from cloud_docs d
           where d.company_id = p_company and not d.deleted
             and d.coll in ('bills', 'customer_payments', 'supplier_payments', 'sale_returns', 'purchase_returns', 'dasti', 'quotations')
             and ((p_side is distinct from 'supplier' and d.data ->> 'customerId' = p_id::text) or (p_side is distinct from 'customer' and d.data ->> 'supplierId' = p_id::text)))::int
       + (case when p_side is null then (select count(*) from cloud_docs d where d.company_id = p_company and not d.deleted and d.coll = 'soa_notes' and d.data ->> 'partyId' = p_id::text)::int else 0 end);
$$;

create or replace function partner_history(p_company uuid, p_id uuid) returns int
language sql stable security definer set search_path = public as $$
  select (select count(distinct l.entry_id) from journal_lines l join journal_entries e on e.company_id = l.company_id and e.id = l.entry_id
           where l.company_id = p_company and l.party_ref = p_id::text and e.source_type <> 'party_opening')::int
       + partner_legacy_use(p_company, p_id, null);
$$;

-- is the party used on one side? (customer side = the Receivable account, supplier side = the Payable account; the opening balance counts)
create or replace function partner_role_used(p_company uuid, p_id uuid, p_role text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from journal_lines l join accounts a on a.company_id = l.company_id and a.id = l.account_id
                  where l.company_id = p_company and l.party_ref = p_id::text and a.system_key = case when p_role = 'customer' then 'receivable' else 'payable' end)
      or partner_legacy_use(p_company, p_id, p_role) > 0;
$$;

-- the opening balance as a journal entry
create or replace function partner_post_opening(p_company uuid, p_id uuid, p_amount numeric, p_date date) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_r jsonb; v_ref text := p_id::text;
begin
  v_r := journal_post(p_company, jsonb_build_object('date', p_date, 'memo', 'Opening balance', 'source_type', 'party_opening', 'source_id', v_ref,
    'lines', case when p_amount > 0
      then jsonb_build_array(jsonb_build_object('account', 'receivable', 'debit', p_amount, 'party', v_ref), jsonb_build_object('account', 'capital', 'credit', p_amount))
      else jsonb_build_array(jsonb_build_object('account', 'capital', 'debit', -p_amount), jsonb_build_object('account', 'payable', 'credit', -p_amount, 'party', v_ref)) end));
  return (v_r ->> 'id')::uuid;
end $$;

-- ---------------------------------------------------------------- commands
-- p_partner: { id?, type: customer|supplier|both, name, phone, address, email, whatsapp, notes, areaId, priceLevel, creditLimit,
--              openingBalance (+ they owe us / - we owe them), openingDate, taxNo, taxExempt, status }   (a field that is not sent keeps its value)
create or replace function partner_save(p_company uuid, p_partner jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid(); v_role text; v_id uuid; v_new boolean; v_cur partners%rowtype; v_row partners%rowtype;
  v_type text; v_cust boolean; v_supp boolean; v_name text; v_phone text; v_addr text; v_email text; v_wa text; v_notes text; v_status text; v_price text;
  v_area uuid; v_credit numeric; v_open numeric; v_taxno text; v_taxex boolean; v_odate date; v_dup text; v_hist int; v_can_c boolean; v_can_s boolean; v_entry uuid; v_txt text;
begin
  if p_partner is null or jsonb_typeof(p_partner) <> 'object' then raise exception 'VALIDATION: the party must be an object'; end if;
  v_role := cmd_member(p_company);
  begin v_id := nullif(btrim(coalesce(p_partner ->> 'id', '')), '')::uuid; exception when others then raise exception 'VALIDATION: the party id is not valid'; end;
  v_new := v_id is null;
  if v_new then v_id := gen_random_uuid();
  else
    select * into v_cur from partners where company_id = p_company and id = v_id for update;
    if not found then raise exception 'NOT_FOUND: this party no longer exists'; end if;
  end if;

  -- ---- read and check the fields ----
  v_type   := case when p_partner ? 'type' then coalesce(p_partner ->> 'type', '') when v_new then 'customer'
                   else case when v_cur.is_customer and v_cur.is_supplier then 'both' when v_cur.is_customer then 'customer' else 'supplier' end end;
  if v_type not in ('customer', 'supplier', 'both') then raise exception 'VALIDATION: the party type must be customer, supplier or both'; end if;
  v_cust := v_type in ('customer', 'both'); v_supp := v_type in ('supplier', 'both');
  v_name   := btrim(case when p_partner ? 'name'     then coalesce(p_partner ->> 'name', '')     else coalesce(v_cur.name, '') end);
  v_phone  := btrim(case when p_partner ? 'phone'    then coalesce(p_partner ->> 'phone', '')    else coalesce(v_cur.phone, '') end);
  v_addr   := btrim(case when p_partner ? 'address'  then coalesce(p_partner ->> 'address', '')  else coalesce(v_cur.address, '') end);
  v_email  := btrim(case when p_partner ? 'email'    then coalesce(p_partner ->> 'email', '')    else coalesce(v_cur.email, '') end);
  v_wa     := btrim(case when p_partner ? 'whatsapp' then coalesce(p_partner ->> 'whatsapp', '') else coalesce(v_cur.whatsapp, '') end);
  v_notes  := btrim(case when p_partner ? 'notes'    then coalesce(p_partner ->> 'notes', '')    else coalesce(v_cur.notes, '') end);
  v_taxno  := btrim(case when p_partner ? 'taxNo'    then coalesce(p_partner ->> 'taxNo', '')    else coalesce(v_cur.tax_no, '') end);
  v_status := case when p_partner ? 'status' then coalesce(p_partner ->> 'status', '') else coalesce(v_cur.status, 'active') end;
  v_price  := btrim(case when p_partner ? 'priceLevel' then coalesce(p_partner ->> 'priceLevel', '') else coalesce(v_cur.price_level, 'retail') end);
  v_credit := case when p_partner ? 'creditLimit' then money_in(p_partner ->> 'creditLimit', 'the credit limit') else coalesce(v_cur.credit_limit, 0) end;
  begin v_taxex := case when p_partner ? 'taxExempt' then (p_partner ->> 'taxExempt')::boolean else coalesce(v_cur.tax_exempt, false) end;
  exception when others then raise exception 'VALIDATION: taxExempt must be true or false'; end;
  if v_name = '' then raise exception 'VALIDATION: the name is required'; end if;
  if length(v_name) > 120 then raise exception 'VALIDATION: the name is too long (120 characters at most)'; end if;
  if length(v_phone) > 40 or length(v_addr) > 300 or length(v_email) > 120 or length(v_wa) > 40 or length(v_notes) > 1000 or length(v_taxno) > 60 then
    raise exception 'VALIDATION: one of the details is too long';
  end if;
  if v_status not in ('active', 'inactive') then raise exception 'VALIDATION: the status must be active or inactive'; end if;
  if v_price !~ '^[A-Za-z0-9_ -]{1,20}$' then raise exception 'VALIDATION: the price level is not valid'; end if;
  if v_credit > 1000000000000 then raise exception 'VALIDATION: the credit limit is too large'; end if;
  begin v_area := case when p_partner ? 'areaId' then nullif(btrim(coalesce(p_partner ->> 'areaId', '')), '')::uuid else v_cur.area_id end;
  exception when others then raise exception 'VALIDATION: the area is not valid'; end;
  if v_area is not null and not exists (select 1 from areas where id = v_area and company_id = p_company) then raise exception 'VALIDATION: this area does not exist'; end if;

  -- ---- the module (plan) and the permission ----
  if v_cust and not company_feature_on(p_company, 'customers') then raise exception 'NOT_ALLOWED: the Customers module is not included in your plan' using errcode = '42501'; end if;
  if v_supp and not company_feature_on(p_company, 'suppliers') then raise exception 'NOT_ALLOWED: the Suppliers module is not included in your plan' using errcode = '42501'; end if;
  if not v_new and v_role <> 'owner' then
    v_can_c := has_perm(p_company, 'customers', 'edit'); v_can_s := has_perm(p_company, 'suppliers', 'edit');
    if not ((v_cur.is_customer and v_can_c) or (v_cur.is_supplier and v_can_s))
       or (v_cust and not v_cur.is_customer and not v_can_c) or (v_supp and not v_cur.is_supplier and not v_can_s) then
      raise exception 'NOT_ALLOWED: you do not have permission to change this party' using errcode = '42501';
    end if;
  end if;

  -- ---- duplicates ----
  select name into v_dup from partners where company_id = p_company and id <> v_id and norm_name = party_norm(v_name) limit 1;
  if v_dup is not null then raise exception 'DUPLICATE: This name is already used by an existing party: %', v_dup; end if;
  if v_phone <> '' then
    select name into v_dup from partners where company_id = p_company and id <> v_id and phone = v_phone limit 1;
    if v_dup is not null then raise exception 'DUPLICATE: This phone is already used by: %', v_dup; end if;
  end if;

  -- ---- roles can not be taken away from a side that has transactions ----
  if not v_new then
    if v_cur.is_customer and not v_cust and partner_role_used(p_company, v_id, 'customer') then
      raise exception 'VALIDATION: this party has transactions as a customer, so it must stay a customer'; end if;
    if v_cur.is_supplier and not v_supp and partner_role_used(p_company, v_id, 'supplier') then
      raise exception 'VALIDATION: this party has transactions as a supplier, so it must stay a supplier'; end if;
  end if;

  -- ---- opening balance: after the first transaction it can no longer be changed ----
  v_open := case when p_partner ? 'openingBalance' then money_in(p_partner ->> 'openingBalance', 'the opening balance', true) else coalesce(v_cur.opening_balance, 0) end;
  begin v_odate := coalesce(nullif(btrim(coalesce(p_partner ->> 'openingDate', '')), '')::date, company_today(p_company));
  exception when others then raise exception 'VALIDATION: the opening date is not valid'; end;
  if not v_new and v_open <> v_cur.opening_balance then
    v_hist := partner_history(p_company, v_id);
    if v_hist > 0 then raise exception 'VALIDATION: the opening balance can not be changed because this party already has % transaction(s)', v_hist; end if;
  end if;

  -- ---- write ----
  begin
    if v_new then
      insert into partners (id, company_id, is_customer, is_supplier, name, phone, address, email, whatsapp, notes, area_id, price_level, credit_limit,
                            opening_balance, tax_no, tax_exempt, status, created_by, updated_by)
      values (v_id, p_company, v_cust, v_supp, v_name, v_phone, v_addr, v_email, v_wa, v_notes, v_area, v_price, v_credit, v_open, v_taxno, v_taxex, v_status, v_user, v_user)
      returning * into v_row;
    else
      update partners set is_customer = v_cust, is_supplier = v_supp, name = v_name, phone = v_phone, address = v_addr, email = v_email, whatsapp = v_wa, notes = v_notes,
             area_id = v_area, price_level = v_price, credit_limit = v_credit, opening_balance = v_open, tax_no = v_taxno, tax_exempt = v_taxex, status = v_status,
             updated_at = now(), updated_by = v_user
       where company_id = p_company and id = v_id returning * into v_row;
    end if;
  exception when unique_violation then raise exception 'DUPLICATE: this name or phone is already used by another party';
  end;

  -- ---- the opening balance in the books ----
  if (v_new and v_open <> 0) or (not v_new and v_open <> v_cur.opening_balance) then
    if not v_new and v_cur.opening_entry is not null then perform journal_reverse(p_company, v_cur.opening_entry); end if;
    v_entry := case when v_open <> 0 then partner_post_opening(p_company, v_id, v_open, v_odate) end;
    update partners set opening_entry = v_entry where id = v_id returning * into v_row;
  end if;

  insert into audit_log (company_id, user_id, action, entity, entity_id, detail)
  values (p_company, v_user, case when v_new then 'party.create' else 'party.edit' end, 'partner', v_id, jsonb_build_object('name', v_name, 'type', v_type));
  return jsonb_build_object('partner', partner_to_json(v_row));
end $$;

-- deactivate / reactivate: the party leaves the lists and dropdowns, its history and balance stay
create or replace function partner_set_status(p_company uuid, p_id uuid, p_status text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_role text; v_cur partners%rowtype; v_row partners%rowtype; v_can boolean;
begin
  if p_status not in ('active', 'inactive') then raise exception 'VALIDATION: the status must be active or inactive'; end if;
  v_role := cmd_member(p_company);
  select * into v_cur from partners where company_id = p_company and id = p_id for update;
  if not found then raise exception 'NOT_FOUND: this party no longer exists'; end if;
  if v_role <> 'owner' then
    v_can := (v_cur.is_customer and has_perm(p_company, 'customers', 'edit')) or (v_cur.is_supplier and has_perm(p_company, 'suppliers', 'edit'));
    if not v_can then raise exception 'NOT_ALLOWED: you do not have permission to change this party' using errcode = '42501'; end if;
  end if;
  update partners set status = p_status, updated_at = now(), updated_by = auth.uid() where id = p_id returning * into v_row;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail)
  values (p_company, auth.uid(), case when p_status = 'inactive' then 'party.deactivate' else 'party.activate' end, 'partner', p_id, jsonb_build_object('name', v_cur.name));
  return jsonb_build_object('partner', partner_to_json(v_row));
end $$;

-- delete: only a party with NO accounting record at all (not even an opening balance); otherwise deactivate it
create or replace function partner_delete(p_company uuid, p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_role text; v_cur partners%rowtype; v_can boolean;
begin
  v_role := cmd_member(p_company);
  select * into v_cur from partners where company_id = p_company and id = p_id for update;
  if not found then raise exception 'NOT_FOUND: this party no longer exists'; end if;
  if v_role <> 'owner' then
    v_can := (v_cur.is_customer and has_perm(p_company, 'customers', 'cancel')) or (v_cur.is_supplier and has_perm(p_company, 'suppliers', 'cancel'));
    if not v_can then raise exception 'NOT_ALLOWED: you do not have permission to delete this party' using errcode = '42501'; end if;
  end if;
  if exists (select 1 from journal_lines where company_id = p_company and party_ref = p_id::text) or partner_legacy_use(p_company, p_id, null) > 0 then
    raise exception 'VALIDATION: % has accounting records (transactions or an opening balance), so it can not be deleted. Deactivate it instead.', v_cur.name;
  end if;
  delete from partners where company_id = p_company and id = p_id;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'party.delete', 'partner', p_id, jsonb_build_object('name', v_cur.name));
  return jsonb_build_object('deleted', p_id);
end $$;

-- areas: { id?, region, area }
create or replace function area_upsert(p_company uuid, p_area jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_role text; v_id uuid; v_new boolean; v_region text; v_name text; v_cur areas%rowtype; v_row areas%rowtype;
begin
  if p_area is null or jsonb_typeof(p_area) <> 'object' then raise exception 'VALIDATION: the area must be an object'; end if;
  v_role := cmd_member(p_company);
  if not company_feature_on(p_company, 'areas') then raise exception 'NOT_ALLOWED: the Areas module is not included in your plan' using errcode = '42501'; end if;
  begin v_id := nullif(btrim(coalesce(p_area ->> 'id', '')), '')::uuid; exception when others then raise exception 'VALIDATION: the area id is not valid'; end;
  v_new := v_id is null;
  if not v_new then
    if v_role <> 'owner' and not has_perm(p_company, 'areas', 'edit') then raise exception 'NOT_ALLOWED: you do not have permission to change areas' using errcode = '42501'; end if;
    select * into v_cur from areas where company_id = p_company and id = v_id for update;
    if not found then raise exception 'NOT_FOUND: this area no longer exists'; end if;
  end if;
  v_region := btrim(coalesce(p_area ->> 'region', v_cur.region, ''));
  v_name   := btrim(coalesce(p_area ->> 'area', v_cur.name, ''));
  if v_region = '' then raise exception 'VALIDATION: Region is required'; end if;
  if v_name = '' then raise exception 'VALIDATION: Area name is required'; end if;
  if length(v_region) > 80 or length(v_name) > 80 then raise exception 'VALIDATION: the region or area name is too long'; end if;
  begin
    if v_new then insert into areas (company_id, region, name) values (p_company, v_region, v_name) returning * into v_row;
    else update areas set region = v_region, name = v_name where company_id = p_company and id = v_id returning * into v_row; end if;
  exception when unique_violation then raise exception 'DUPLICATE: This Region + Area already exists';
  end;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail)
  values (p_company, auth.uid(), case when v_new then 'area.create' else 'area.edit' end, 'area', v_row.id, jsonb_build_object('region', v_region, 'area', v_name));
  return jsonb_build_object('area', jsonb_build_object('id', v_row.id, 'region', v_row.region, 'area', v_row.name));
end $$;

create or replace function area_remove(p_company uuid, p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_role text; v_cur areas%rowtype; v_used int;
begin
  v_role := cmd_member(p_company);
  if not company_feature_on(p_company, 'areas') then raise exception 'NOT_ALLOWED: the Areas module is not included in your plan' using errcode = '42501'; end if;
  if v_role <> 'owner' and not has_perm(p_company, 'areas', 'cancel') then raise exception 'NOT_ALLOWED: you do not have permission to delete areas' using errcode = '42501'; end if;
  select * into v_cur from areas where company_id = p_company and id = p_id for update;
  if not found then raise exception 'NOT_FOUND: this area no longer exists'; end if;
  select count(*) into v_used from partners where company_id = p_company and area_id = p_id;
  if v_used > 0 then raise exception 'VALIDATION: this area is used by % customer / supplier(s) and can not be deleted', v_used; end if;
  delete from areas where company_id = p_company and id = p_id;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'area.delete', 'area', p_id, jsonb_build_object('region', v_cur.region, 'area', v_cur.name));
  return jsonb_build_object('deleted', p_id);
end $$;

-- ---------------------------------------------------------------- the one ledger
create or replace function partner_check_read(p_company uuid, p_id uuid) returns partners
language plpgsql stable security definer set search_path = public as $$
declare v_p partners%rowtype;
begin
  perform cmd_member(p_company);
  select * into v_p from partners where company_id = p_company and id = p_id;
  if not found then raise exception 'NOT_FOUND: this party no longer exists'; end if;
  if not ((v_p.is_customer and company_feature_on(p_company, 'customers')) or (v_p.is_supplier and company_feature_on(p_company, 'suppliers'))) then
    raise exception 'NOT_ALLOWED: this module is not included in your plan' using errcode = '42501';
  end if;
  return v_p;
end $$;

-- position of a party: net > 0 the party owes us, net < 0 we owe the party. receivable = what it owes on sales, payable = what we owe on purchases.
create or replace function partner_balance(p_company uuid, p_id uuid, p_as_of date default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_p partners%rowtype; v_rec numeric; v_pay numeric;
begin
  v_p := partner_check_read(p_company, p_id);
  select coalesce(sum(case when a.system_key = 'receivable' then l.debit - l.credit end), 0), coalesce(sum(case when a.system_key = 'payable' then l.credit - l.debit end), 0)
    into v_rec, v_pay
    from journal_lines l join accounts a on a.company_id = l.company_id and a.id = l.account_id
   where l.company_id = p_company and l.party_ref = p_id::text and a.system_key in ('receivable', 'payable') and (p_as_of is null or l.entry_date <= p_as_of);
  return jsonb_build_object('receivable', v_rec, 'payable', v_pay, 'net', v_rec - v_pay, 'as_of', p_as_of);
end $$;

-- the statement (SOA): ONE list for both sides with one running balance. Pages by (date, line id): pass the last line id seen as p_after_id.
create or replace function partner_statement(p_company uuid, p_id uuid, p_from date default null, p_to date default null, p_after_id bigint default null, p_limit int default 200)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_p partners%rowtype; v_open numeric := 0; v_rows jsonb; v_close numeric; v_more boolean := false; v_lim int := least(greatest(coalesce(p_limit, 200), 1), 1000); v_ad date; v_n int;
begin
  v_p := partner_check_read(p_company, p_id);
  if p_from is not null then
    select coalesce(sum(l.debit - l.credit), 0) into v_open from journal_lines l join accounts a on a.company_id = l.company_id and a.id = l.account_id
     where l.company_id = p_company and l.party_ref = p_id::text and a.system_key in ('receivable', 'payable') and l.entry_date < p_from;
  end if;
  if p_after_id is not null then select entry_date into v_ad from journal_lines where id = p_after_id and company_id = p_company; end if;
  with l as (
    select jl.id, jl.entry_date, e.entry_no, e.id as entry_id, e.source_type, e.source_id, coalesce(jl.memo, e.memo) as memo, a.system_key as side, jl.debit, jl.credit,
           v_open + sum(jl.debit - jl.credit) over (order by jl.entry_date, jl.id) as balance
      from journal_lines jl join journal_entries e on e.company_id = jl.company_id and e.id = jl.entry_id
           join accounts a on a.company_id = jl.company_id and a.id = jl.account_id
     where jl.company_id = p_company and jl.party_ref = p_id::text and a.system_key in ('receivable', 'payable')
       and (p_from is null or jl.entry_date >= p_from) and (p_to is null or jl.entry_date <= p_to)
  ), page as (
    select * from l where p_after_id is null or v_ad is null or (entry_date, id) > (v_ad, p_after_id) order by entry_date, id limit v_lim + 1
  )
  select count(*), coalesce(jsonb_agg(jsonb_build_object('line_id', id, 'date', entry_date, 'entry_no', entry_no, 'source_type', source_type, 'source_id', source_id,
           'memo', memo, 'side', case side when 'receivable' then 'customer' else 'supplier' end, 'debit', debit, 'credit', credit, 'balance', balance) order by entry_date, id)
           filter (where rn <= v_lim), '[]'::jsonb)
    into v_n, v_rows from (select page.*, row_number() over (order by entry_date, id) as rn from page) q;
  v_more := v_n > v_lim;
  select v_open + coalesce(sum(jl.debit - jl.credit), 0) into v_close from journal_lines jl join accounts a on a.company_id = jl.company_id and a.id = jl.account_id
   where jl.company_id = p_company and jl.party_ref = p_id::text and a.system_key in ('receivable', 'payable')
     and (p_from is null or jl.entry_date >= p_from) and (p_to is null or jl.entry_date <= p_to);
  return jsonb_build_object('partner', jsonb_build_object('id', v_p.id, 'name', v_p.name), 'opening', v_open, 'closing', v_close, 'rows', v_rows, 'has_more', v_more);
end $$;

-- ---------------------------------------------------------------- access
alter table partners enable row level security;
drop policy if exists read_own_company on partners; create policy read_own_company on partners for select using (is_member(company_id));
revoke all on partners from anon;
revoke insert, update, delete, truncate on partners, areas from authenticated;
revoke all on function money_in(text, text, boolean), cmd_member(uuid), partner_to_json(partners), partner_legacy_use(uuid, uuid, text), partner_history(uuid, uuid),
                       partner_role_used(uuid, uuid, text), partner_post_opening(uuid, uuid, numeric, date), partner_check_read(uuid, uuid) from public, anon, authenticated;
revoke all on function partner_save(uuid, jsonb), partner_set_status(uuid, uuid, text), partner_delete(uuid, uuid), area_upsert(uuid, jsonb), area_remove(uuid, uuid),
                       partner_balance(uuid, uuid, date), partner_statement(uuid, uuid, date, date, bigint, int) from public, anon;
grant execute on function partner_save(uuid, jsonb), partner_set_status(uuid, uuid, text), partner_delete(uuid, uuid), area_upsert(uuid, jsonb), area_remove(uuid, uuid),
                          partner_balance(uuid, uuid, date), partner_statement(uuid, uuid, date, date, bigint, int) to authenticated;
