-- =====================================================================
-- 0013: CUSTOMERS, SUPPLIERS ("Both" parties) and AREAS are server commands
--  Before: the browser edited its own copy of the lists (duplicate checks, the linked Customer / Supplier record, opening balance, delete
--          rules were all browser code) and the generic save only copied the result; any browser could write any value.
--  Now:    party_save / party_delete / party_deactivate / area_save / area_delete do everything on the server, in one transaction, and the browser
--          is refused if it tries to write these lists directly (cloud_commit locks them).
--  Rules on the server: name required; same name (spaces and capitals ignored) blocked on the same side and on the other side unless the two records
--          are the deliberate "Both" link; same phone blocked; area must exist; status / profile type / price level checked; credit limit not negative;
--          opening balance on ONE side only, and it can be changed later only while the party has no transactions (bills, payments, returns, dasti,
--          quotations, statement notes); the linked record is created / linked / kept in step (name, phone, address, email, area, status, profile type,
--          whatsapp, notes), deactivate and delete act on both halves; a party with transactions or an opening balance can only be deactivated;
--          renaming an area renames it on every party that uses it, an area that is in use can not be deleted; staff need Customers / Suppliers /
--          Area List Edit (change, deactivate) or Cancel (delete) permission; adding is open to every active member (same as the screens).
--  Needs:  0012 (and so 0009-0011).
-- =====================================================================
do $$ begin
  if to_regprocedure('cloud_next_number(uuid,text)') is null then
    raise exception 'RUN MIGRATIONS 0009 TO 0012 FIRST (0012 is 20261212000012_doc_numbers.sql), then run this file again';
  end if;
end $$;

-- fast duplicate / history look-ups
create index if not exists cloud_docs_party_name_idx on cloud_docs (company_id, coll, (lower(regexp_replace(coalesce(data ->> 'name', ''), '[\s\u00A0]+', '', 'g')))) where coll in ('customers', 'suppliers') and not deleted;
create index if not exists cloud_docs_party_phone_idx on cloud_docs (company_id, coll, (data ->> 'phone')) where coll in ('customers', 'suppliers') and not deleted;
create index if not exists cloud_docs_by_customer_idx on cloud_docs (company_id, coll, (data ->> 'customerId')) where not deleted and coll in ('bills','customer_payments','supplier_payments','sale_returns','purchase_returns','dasti','quotations');
create index if not exists cloud_docs_by_supplier_idx on cloud_docs (company_id, coll, (data ->> 'supplierId')) where not deleted and coll in ('bills','customer_payments','supplier_payments','sale_returns','purchase_returns','dasti','quotations');
create index if not exists cloud_docs_soa_party_idx on cloud_docs (company_id, (data ->> 'partyId')) where coll = 'soa_notes' and not deleted;

create or replace function cloud_party_norm(p text) returns text language sql immutable as $$
  select lower(regexp_replace(coalesce(p, ''), '[\s\u00A0]+', '', 'g'));
$$;

-- how many documents belong to a party (and its linked record): the opening balance can be changed / the profile deleted only when this is 0
create or replace function cloud_party_history(p_company uuid, p_ids text[]) returns int language sql stable security definer set search_path = public as $$
  select (select count(*) from cloud_docs d where d.company_id = p_company and not d.deleted
            and d.coll in ('bills','customer_payments','supplier_payments','sale_returns','purchase_returns','dasti','quotations')
            and ((d.data ->> 'customerId') = any (p_ids) or (d.data ->> 'supplierId') = any (p_ids)))::int
       + (select count(*) from cloud_docs d where d.company_id = p_company and not d.deleted and d.coll = 'soa_notes' and (d.data ->> 'partyId') = any (p_ids))::int;
$$;

create or replace function cloud_cmd_put(p_company uuid, p_coll text, p_id text, p_data jsonb, p_user uuid, p_n bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into cloud_docs (company_id, coll, id, data, rev, chg, updated_by) values (p_company, p_coll, p_id, p_data, 1, p_n, p_user)
  on conflict (company_id, coll, id) do update set data = excluded.data, rev = cloud_docs.rev + 1, deleted = false, chg = excluded.chg, updated_at = now(), updated_by = excluded.updated_by;
end $$;

create or replace function cloud_cmd_del(p_company uuid, p_coll text, p_id text, p_user uuid, p_n bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  update cloud_docs set deleted = true, data = 'null'::jsonb, rev = rev + 1, chg = p_n, updated_at = now(), updated_by = p_user
   where company_id = p_company and coll = p_coll and id = p_id and not deleted;
end $$;

-- common start of every command: login, member, company running, module in the plan, permission, and the shop's one-at-a-time save lock
create or replace function cloud_cmd_begin(p_company uuid, p_feature text, p_action text) returns bigint
language plpgsql security definer set search_path = public as $$
declare v_role text; v_n bigint;
begin
  if auth.uid() is null then raise exception 'NOT_ALLOWED: please log in'; end if;
  select role into v_role from memberships where company_id = p_company and user_id = auth.uid() and status = 'active';
  if v_role is null then raise exception 'NOT_ALLOWED: not a member of this company'; end if;
  if not company_is_active(p_company) then raise exception 'COMPANY_SUSPENDED: this company is suspended or its trial has ended'; end if;
  if not company_feature_on(p_company, p_feature) then raise exception 'NOT_ALLOWED: this module is not included in your plan (%)', p_feature using errcode = '42501'; end if;
  if p_action is not null and v_role <> 'owner' and not has_perm(p_company, p_feature, p_action) then
    raise exception 'NOT_ALLOWED: you do not have permission for this action (%)', p_feature using errcode = '42501';
  end if;
  insert into cloud_clock (company_id, n) values (p_company, 0) on conflict do nothing;
  update cloud_clock set n = n + 1 where company_id = p_company returning n into v_n;
  return v_n;
end $$;

create or replace function party_save(p_company uuid, p_kind text, p_party jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_cust boolean := (p_kind = 'customer');
  v_coll text := case when p_kind = 'customer' then 'customers' else 'suppliers' end;
  v_ocoll text := case when p_kind = 'customer' then 'suppliers' else 'customers' end;
  v_label text := case when p_kind = 'customer' then 'Customer' else 'Supplier' end;
  v_olabel text := case when p_kind = 'customer' then 'Supplier' else 'Customer' end;
  v_link text := case when p_kind = 'customer' then 'linkedSupplierId' else 'linkedCustomerId' end;     -- on this record
  v_back text := case when p_kind = 'customer' then 'linkedCustomerId' else 'linkedSupplierId' end;     -- on the other record
  v_user uuid := auth.uid(); v_n bigint; v_id text; v_new boolean; v_cur jsonb; v_base jsonb; v_doc jsonb; v_other jsonb; v_oid text; v_odoc_changed boolean := false;
  v_name text; v_phone text; v_addr text; v_email text; v_area text; v_status text; v_ptype text; v_credit numeric; v_price text; v_wa text; v_notes text;
  v_deb numeric; v_cre numeric; v_open numeric; v_hist int; v_dup text; v_k text; v_ids text[]; v_needs boolean; v_now text; v_byname jsonb;
begin
  if p_kind not in ('customer', 'supplier') then raise exception 'VALIDATION: the profile kind must be customer or supplier'; end if;
  if p_party is null or jsonb_typeof(p_party) <> 'object' then raise exception 'VALIDATION: the profile must be an object'; end if;
  v_id := nullif(btrim(coalesce(p_party ->> 'id', '')), '');
  v_new := v_id is null;
  v_n := cloud_cmd_begin(p_company, v_coll, case when v_new then null else 'edit' end);   -- adding is open to every active member, changing needs the Edit permission

  if not v_new then
    select data into v_cur from cloud_docs where company_id = p_company and coll = v_coll and id = v_id and not deleted;
    if v_cur is null then raise exception 'NOT_FOUND: this % no longer exists', lower(v_label); end if;
  else
    v_id := gen_random_uuid()::text;
  end if;
  v_base := case when v_new then '{}'::jsonb else v_cur end;

  -- ---- read and check the fields (a field that is not sent keeps its value) ----
  v_name   := btrim(case when p_party ? 'name'     then coalesce(p_party ->> 'name', '')     else coalesce(v_base ->> 'name', '') end);
  v_phone  := btrim(case when p_party ? 'phone'    then coalesce(p_party ->> 'phone', '')    else coalesce(v_base ->> 'phone', '') end);
  v_addr   := btrim(case when p_party ? 'address'  then coalesce(p_party ->> 'address', '')  else coalesce(v_base ->> 'address', '') end);
  v_email  := btrim(case when p_party ? 'email'    then coalesce(p_party ->> 'email', '')    else coalesce(v_base ->> 'email', '') end);
  v_area   := btrim(case when p_party ? 'area'     then coalesce(p_party ->> 'area', '')     else coalesce(v_base ->> 'area', '') end);
  v_status := case when p_party ? 'status' then coalesce(p_party ->> 'status', '') else coalesce(v_base ->> 'status', 'active') end;
  v_ptype  := case when p_party ? 'profileType' then coalesce(p_party ->> 'profileType', '') else coalesce(v_base ->> 'profileType', p_kind) end;
  v_price  := btrim(case when p_party ? 'priceLevel' then coalesce(p_party ->> 'priceLevel', '') else coalesce(v_base ->> 'priceLevel', 'retail') end);
  v_wa     := btrim(coalesce(p_party ->> 'whatsapp', v_base ->> 'whatsapp', ''));
  v_notes  := btrim(coalesce(p_party ->> 'notes', v_base ->> 'notes', ''));
  v_credit := case when v_cust then coalesce(cloud_jnum(case when p_party ? 'creditLimit' then p_party -> 'creditLimit' else v_base -> 'creditLimit' end), 0) end;

  if v_name = '' then raise exception 'VALIDATION: % name is required', v_label; end if;
  if length(v_name) > 120 then raise exception 'VALIDATION: the name is too long (120 characters at most)'; end if;
  if length(v_phone) > 40 or length(v_addr) > 300 or length(v_email) > 120 or length(v_wa) > 40 or length(v_notes) > 1000 or length(v_area) > 80 then
    raise exception 'VALIDATION: one of the details is too long';
  end if;
  if v_status not in ('active', 'inactive') then raise exception 'VALIDATION: the status must be active or inactive'; end if;
  if v_ptype not in ('customer', 'supplier', 'both') then raise exception 'VALIDATION: the profile type must be customer, supplier or both'; end if;
  if v_cust and (v_price !~ '^[A-Za-z0-9_ -]{1,20}$') then raise exception 'VALIDATION: the price level is not valid'; end if;
  if v_cust and (v_credit < 0 or v_credit > 1000000000000) then raise exception 'VALIDATION: the credit limit must be zero or more'; end if;
  if v_area <> '' and exists (select 1 from cloud_docs where company_id = p_company and coll = 'areas' and id <> '__blob__' and not deleted)
     and not exists (select 1 from cloud_docs where company_id = p_company and coll = 'areas' and not deleted and data ->> 'area' = v_area) then
    raise exception 'VALIDATION: the area "%" does not exist', v_area;
  end if;

  -- ---- duplicates ----
  select d.data ->> 'name' into v_dup from cloud_docs d
   where d.company_id = p_company and d.coll = v_coll and not d.deleted and d.id <> v_id and cloud_party_norm(d.data ->> 'name') = cloud_party_norm(v_name) limit 1;
  if v_dup is not null then raise exception 'DUPLICATE: This name is already taken by an existing %: %', lower(v_label), v_dup; end if;
  if v_phone <> '' then
    select d.data ->> 'name' into v_dup from cloud_docs d
     where d.company_id = p_company and d.coll = v_coll and not d.deleted and d.id <> v_id and d.data ->> 'phone' = v_phone limit 1;
    if v_dup is not null then raise exception 'DUPLICATE: Phone already used by: %', v_dup; end if;
  end if;
  if v_ptype <> 'both' then      -- the deliberate "Both" link is the only way the same name may exist on the other side
    select d.data ->> 'name' into v_dup from cloud_docs d
     where d.company_id = p_company and d.coll = v_ocoll and not d.deleted and cloud_party_norm(d.data ->> 'name') = cloud_party_norm(v_name)
       and coalesce(d.data ->> v_back, '') <> v_id limit 1;
    if v_dup is not null then raise exception 'DUPLICATE: This name already exists in the % profile: %', v_olabel, v_dup; end if;
  end if;

  -- ---- opening balance: one side only; after the first transaction it can no longer be changed ----
  v_oid := nullif(v_base ->> v_link, '');
  v_ids := array_remove(array[v_id, v_oid, nullif(v_base ->> v_link, '')], null);
  v_open := coalesce(cloud_jnum(v_base -> 'openingBalance'), 0);
  if p_party ? 'debit' or p_party ? 'credit' then
    v_deb := coalesce(cloud_jnum(p_party -> 'debit'), 0); v_cre := coalesce(cloud_jnum(p_party -> 'credit'), 0);
    if v_deb < 0 or v_cre < 0 or v_deb > 1000000000000 or v_cre > 1000000000000 then raise exception 'VALIDATION: the opening balance is not valid'; end if;
    if v_deb > 0 and v_cre > 0 then raise exception 'VALIDATION: fill only one side of the opening balance (debit or credit)'; end if;
    v_deb := round(v_deb, 2); v_cre := round(v_cre, 2);
    if v_cust then v_open := case when v_deb > 0 then v_deb when v_cre > 0 then -v_cre else 0 end;      -- customer: debit = they owe us
    else v_open := case when v_cre > 0 then v_cre when v_deb > 0 then -v_deb else 0 end; end if;          -- supplier: credit = they owe us (positive), debit = we owe them
    if not v_new and v_open is distinct from coalesce(cloud_jnum(v_base -> 'openingBalance'), 0) then
      v_hist := cloud_party_history(p_company, v_ids);
      if v_hist > 0 then raise exception 'VALIDATION: the opening balance can not be changed because this % already has % transaction(s)', lower(v_label), v_hist; end if;
    end if;
  end if;

  -- ---- build this record ----
  v_now := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_doc := v_base || jsonb_build_object('id', v_id, 'name', v_name, 'phone', v_phone, 'address', v_addr, 'email', v_email, 'area', v_area,
                                         'status', v_status, 'profileType', v_ptype, 'openingBalance', v_open);
  if v_cust then v_doc := v_doc || jsonb_build_object('creditLimit', v_credit, 'priceLevel', v_price); end if;
  if p_party ? 'whatsapp' then v_doc := v_doc || jsonb_build_object('whatsapp', v_wa); end if;
  if p_party ? 'notes' then v_doc := v_doc || jsonb_build_object('notes', v_notes); end if;
  if v_new then v_doc := v_doc || jsonb_build_object('createdAt', v_now); end if;

  -- ---- the linked record of the other side ("Supplier" / "Both" for a customer, "Customer" / "Both" for a supplier) ----
  v_needs := (v_cust and v_ptype in ('supplier', 'both')) or (not v_cust and v_ptype in ('customer', 'both'));
  if v_needs then
    if v_oid is not null then select data into v_other from cloud_docs where company_id = p_company and coll = v_ocoll and id = v_oid and not deleted; end if;
    if v_other is null then
      select d.data into v_byname from cloud_docs d
       where d.company_id = p_company and d.coll = v_ocoll and not d.deleted and lower(btrim(d.data ->> 'name')) = lower(v_name) and coalesce(d.data ->> v_back, '') = '' limit 1;
      if v_byname is not null then      -- an existing record of the other side with the same name is linked to this one
        v_oid := v_byname ->> 'id';
        v_other := v_byname || jsonb_build_object(v_back, v_id, 'profileType', v_ptype);
      else
        v_oid := gen_random_uuid()::text;
        v_other := jsonb_build_object('id', v_oid, 'name', v_name, 'phone', v_phone, 'address', v_addr, 'email', v_email, 'area', v_area, 'status', v_status,
                                       'profileType', v_ptype, v_back, v_id, 'openingBalance', 0, 'createdAt', v_now);
        if not v_cust then v_other := v_other || jsonb_build_object('creditLimit', 0); end if;
        if p_party ? 'whatsapp' then v_other := v_other || jsonb_build_object('whatsapp', v_wa); end if;
        if p_party ? 'notes' then v_other := v_other || jsonb_build_object('notes', v_notes); end if;
      end if;
      v_doc := v_doc || jsonb_build_object(v_link, v_oid);
      v_odoc_changed := true;
    else
      -- already linked: what describes the PERSON is kept identical on both records (credit limit, price level and opening balances stay separate)
      foreach v_k in array array['name', 'phone', 'address', 'email', 'area', 'status', 'profileType', 'whatsapp', 'notes'] loop
        if v_doc ? v_k and (v_other -> v_k) is distinct from (v_doc -> v_k) then
          v_other := v_other || jsonb_build_object(v_k, v_doc -> v_k); v_odoc_changed := true;
        end if;
      end loop;
      if v_odoc_changed then
        -- the other record must not collide with someone else on its own side
        select d.data ->> 'name' into v_dup from cloud_docs d where d.company_id = p_company and d.coll = v_ocoll and not d.deleted and d.id <> v_oid
           and cloud_party_norm(d.data ->> 'name') = cloud_party_norm(v_name) limit 1;
        if v_dup is not null then raise exception 'DUPLICATE: This name is already taken by an existing %: %', lower(v_olabel), v_dup; end if;
        if v_phone <> '' then
          select d.data ->> 'name' into v_dup from cloud_docs d where d.company_id = p_company and d.coll = v_ocoll and not d.deleted and d.id <> v_oid and d.data ->> 'phone' = v_phone limit 1;
          if v_dup is not null then raise exception 'DUPLICATE: Phone already used by: %', v_dup; end if;
        end if;
      end if;
    end if;
  elsif v_oid is not null then
    -- switched back to a single side: only the profile type of the other record follows (it is hidden from its list, never deleted)
    select data into v_other from cloud_docs where company_id = p_company and coll = v_ocoll and id = v_oid and not deleted;
    if v_other is not null and (v_other ->> 'profileType') is distinct from v_ptype then
      v_other := v_other || jsonb_build_object('profileType', v_ptype); v_odoc_changed := true;
    else v_other := null; end if;
  end if;

  perform cloud_cmd_put(p_company, v_coll, v_id, v_doc, v_user, v_n);
  if v_odoc_changed and v_other is not null then perform cloud_cmd_put(p_company, v_ocoll, v_oid, v_other, v_user, v_n); end if;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail)
  values (p_company, v_user, case when v_new then 'party.create' else 'party.edit' end, p_kind, p_company, jsonb_build_object('id', v_id, 'name', v_name, 'type', v_ptype));
  return jsonb_build_object('party', v_doc, 'linked', case when v_odoc_changed then v_other end, 'chg', v_n);
end $$;

-- deactivate: the profile (and its linked half) disappears from lists and dropdowns, history and balance stay
create or replace function party_deactivate(p_company uuid, p_kind text, p_id text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_coll text := case when p_kind = 'customer' then 'customers' else 'suppliers' end; v_ocoll text := case when p_kind = 'customer' then 'suppliers' else 'customers' end;
  v_n bigint; v_cur jsonb; v_oid text; v_other jsonb;
begin
  if p_kind not in ('customer', 'supplier') then raise exception 'VALIDATION: the profile kind must be customer or supplier'; end if;
  v_n := cloud_cmd_begin(p_company, v_coll, 'edit');
  select data into v_cur from cloud_docs where company_id = p_company and coll = v_coll and id = p_id and not deleted;
  if v_cur is null then raise exception 'NOT_FOUND: this profile no longer exists'; end if;
  v_cur := v_cur || jsonb_build_object('status', 'inactive'); perform cloud_cmd_put(p_company, v_coll, p_id, v_cur, auth.uid(), v_n);
  v_oid := nullif(v_cur ->> case when p_kind = 'customer' then 'linkedSupplierId' else 'linkedCustomerId' end, '');
  if v_oid is not null then
    select data into v_other from cloud_docs where company_id = p_company and coll = v_ocoll and id = v_oid and not deleted;
    if v_other is not null then v_other := v_other || jsonb_build_object('status', 'inactive'); perform cloud_cmd_put(p_company, v_ocoll, v_oid, v_other, auth.uid(), v_n); end if;
  end if;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'party.deactivate', p_kind, p_company, jsonb_build_object('id', p_id, 'name', v_cur ->> 'name'));
  return jsonb_build_object('party', v_cur, 'linked', v_other, 'chg', v_n);
end $$;

-- delete: only a profile with NO transactions and NO opening balance (either half); otherwise it can only be deactivated
create or replace function party_delete(p_company uuid, p_kind text, p_id text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_coll text := case when p_kind = 'customer' then 'customers' else 'suppliers' end; v_ocoll text := case when p_kind = 'customer' then 'suppliers' else 'customers' end;
  v_n bigint; v_cur jsonb; v_oid text; v_other jsonb; v_ids text[]; v_hist int;
begin
  if p_kind not in ('customer', 'supplier') then raise exception 'VALIDATION: the profile kind must be customer or supplier'; end if;
  v_n := cloud_cmd_begin(p_company, v_coll, 'cancel');
  select data into v_cur from cloud_docs where company_id = p_company and coll = v_coll and id = p_id and not deleted;
  if v_cur is null then raise exception 'NOT_FOUND: this profile no longer exists'; end if;
  v_oid := nullif(v_cur ->> case when p_kind = 'customer' then 'linkedSupplierId' else 'linkedCustomerId' end, '');
  if v_oid is not null then select data into v_other from cloud_docs where company_id = p_company and coll = v_ocoll and id = v_oid and not deleted; end if;
  v_ids := array_remove(array[p_id, v_oid], null);
  v_hist := cloud_party_history(p_company, v_ids);
  if v_hist > 0 then raise exception 'VALIDATION: % has % transaction(s), so the profile can not be deleted. Deactivate it instead.', v_cur ->> 'name', v_hist; end if;
  if coalesce(cloud_jnum(v_cur -> 'openingBalance'), 0) <> 0 or coalesce(cloud_jnum(v_other -> 'openingBalance'), 0) <> 0 then
    raise exception 'VALIDATION: % has an opening balance, so the profile can not be deleted. Deactivate it instead.', v_cur ->> 'name';
  end if;
  perform cloud_cmd_del(p_company, v_coll, p_id, auth.uid(), v_n);
  if v_other is not null then perform cloud_cmd_del(p_company, v_ocoll, v_oid, auth.uid(), v_n); end if;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'party.delete', p_kind, p_company, jsonb_build_object('id', p_id, 'name', v_cur ->> 'name'));
  return jsonb_build_object('deleted', jsonb_build_array(jsonb_build_object('coll', v_coll, 'id', p_id)), 'chg', v_n);
end $$;

create or replace function area_save(p_company uuid, p_area jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_n bigint; v_id text; v_new boolean; v_cur jsonb; v_doc jsonb; v_region text; v_name text; v_old text; r record; v_moved int := 0;
begin
  if p_area is null or jsonb_typeof(p_area) <> 'object' then raise exception 'VALIDATION: the area must be an object'; end if;
  v_id := nullif(btrim(coalesce(p_area ->> 'id', '')), ''); v_new := v_id is null;
  v_n := cloud_cmd_begin(p_company, 'areas', case when v_new then null else 'edit' end);
  if v_new then v_id := gen_random_uuid()::text; v_cur := '{}'::jsonb;
  else
    select data into v_cur from cloud_docs where company_id = p_company and coll = 'areas' and id = v_id and not deleted;
    if v_cur is null then raise exception 'NOT_FOUND: this area no longer exists'; end if;
  end if;
  v_region := btrim(coalesce(p_area ->> 'region', v_cur ->> 'region', '')); v_name := btrim(coalesce(p_area ->> 'area', v_cur ->> 'area', ''));
  if v_region = '' then raise exception 'VALIDATION: Region is required'; end if;
  if v_name = '' then raise exception 'VALIDATION: Area name is required'; end if;
  if length(v_region) > 80 or length(v_name) > 80 then raise exception 'VALIDATION: the region or area name is too long'; end if;
  if exists (select 1 from cloud_docs d where d.company_id = p_company and d.coll = 'areas' and not d.deleted and d.id <> v_id
              and lower(btrim(d.data ->> 'region')) = lower(v_region) and lower(btrim(d.data ->> 'area')) = lower(v_name)) then
    raise exception 'DUPLICATE: This Region + Area already exists';
  end if;
  v_old := v_cur ->> 'area';
  v_doc := v_cur || jsonb_build_object('id', v_id, 'region', v_region, 'area', v_name);
  if v_new then v_doc := v_doc || jsonb_build_object('createdAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')); end if;
  perform cloud_cmd_put(p_company, 'areas', v_id, v_doc, auth.uid(), v_n);
  -- renaming: every customer / supplier that used the old name follows (unless the old name still belongs to another area)
  if not v_new and v_old is not null and v_old <> v_name
     and not exists (select 1 from cloud_docs d where d.company_id = p_company and d.coll = 'areas' and not d.deleted and d.id <> v_id and d.data ->> 'area' = v_old) then
    for r in select coll, id, data from cloud_docs where company_id = p_company and coll in ('customers', 'suppliers') and not deleted and data ->> 'area' = v_old loop
      perform cloud_cmd_put(p_company, r.coll, r.id, r.data || jsonb_build_object('area', v_name), auth.uid(), v_n); v_moved := v_moved + 1;
    end loop;
  end if;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), case when v_new then 'area.create' else 'area.edit' end, 'area', p_company, jsonb_build_object('id', v_id, 'area', v_name, 'parties_renamed', v_moved));
  return jsonb_build_object('area', v_doc, 'chg', v_n);
end $$;

create or replace function area_delete(p_company uuid, p_id text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_n bigint; v_cur jsonb; v_used int;
begin
  v_n := cloud_cmd_begin(p_company, 'areas', 'cancel');
  select data into v_cur from cloud_docs where company_id = p_company and coll = 'areas' and id = p_id and not deleted;
  if v_cur is null then raise exception 'NOT_FOUND: this area no longer exists'; end if;
  select count(*) into v_used from cloud_docs where company_id = p_company and coll in ('customers', 'suppliers') and not deleted and data ->> 'area' = v_cur ->> 'area';
  if v_used > 0 and not exists (select 1 from cloud_docs d where d.company_id = p_company and d.coll = 'areas' and not d.deleted and d.id <> p_id and d.data ->> 'area' = v_cur ->> 'area') then
    raise exception 'VALIDATION: this area is used by % customer / supplier profile(s) and can not be deleted', v_used;
  end if;
  perform cloud_cmd_del(p_company, 'areas', p_id, auth.uid(), v_n);
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'area.delete', 'area', p_company, jsonb_build_object('id', p_id, 'area', v_cur ->> 'area'));
  return jsonb_build_object('deleted', jsonb_build_array(jsonb_build_object('coll', 'areas', 'id', p_id)), 'chg', v_n);
end $$;

revoke all on function cloud_party_norm(text), cloud_party_history(uuid, text[]), cloud_cmd_put(uuid, text, text, jsonb, uuid, bigint), cloud_cmd_del(uuid, text, text, uuid, bigint), cloud_cmd_begin(uuid, text, text) from public, anon, authenticated;
revoke all on function party_save(uuid, text, jsonb), party_deactivate(uuid, text, text), party_delete(uuid, text, text), area_save(uuid, jsonb), area_delete(uuid, text) from public, anon;
grant execute on function party_save(uuid, text, jsonb), party_deactivate(uuid, text, text), party_delete(uuid, text, text), area_save(uuid, jsonb), area_delete(uuid, text) to authenticated;

create or replace function cloud_commit(p_company uuid, p_batch uuid, p_ops jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_op jsonb; v_coll text; v_id text; v_kind text; v_data jsonb; v_base bigint;
  v_cur cloud_docs%rowtype; v_n bigint; v_feat text;
  v_results jsonb := '[]'::jsonb; v_renum jsonb := '[]'::jsonb; v_conf jsonb := '[]'::jsonb;
  v_prev jsonb; v_role text; v_found boolean;
  v_no text; v_pref text; v_len int; v_max bigint; v_new_no text; v_scope text[]; v_type text; v_nf text; v_isret boolean; v_ispay boolean; v_key text;
begin
  if v_user is null then raise exception 'NOT_ALLOWED: please sign in' using errcode = '42501'; end if;
  select role into v_role from memberships where company_id = p_company and user_id = v_user and status = 'active';
  if v_role is null then raise exception 'NOT_ALLOWED: not a member of this company' using errcode = '42501'; end if;
  if not company_is_active(p_company) then raise exception 'COMPANY_SUSPENDED: this company is suspended or its trial has ended' using errcode = '42501'; end if;
  if jsonb_typeof(p_ops) <> 'array' then raise exception 'VALIDATION: ops must be a list'; end if;
  if jsonb_array_length(p_ops) > 2000 then raise exception 'VALIDATION: too many changes in one save'; end if;

  -- same batch sent again after a network failure: give back the first answer, apply nothing twice
  select result into v_prev from cloud_batches where company_id = p_company and batch_id = p_batch;
  if found then return v_prev || jsonb_build_object('duplicate', true); end if;

  -- one save at a time per company (this is also what makes numbering safe)
  insert into cloud_clock (company_id, n) values (p_company, 0) on conflict do nothing;
  update cloud_clock set n = n + 1 where company_id = p_company returning n into v_n;

  for v_op in select * from jsonb_array_elements(p_ops) loop
    v_coll := v_op ->> 'coll'; v_id := v_op ->> 'id'; v_kind := v_op ->> 'op'; v_data := v_op -> 'data';
    v_base := nullif(v_op ->> 'base', '')::bigint;
    if v_coll is null or v_id is null or length(v_coll) > 60 or length(v_id) > 120 or v_kind not in ('put', 'del') then
      raise exception 'VALIDATION: bad change';
    end if;
    -- customers, suppliers and areas are changed ONLY by the server commands party_save / party_delete / party_deactivate / area_save / area_delete
    if v_coll in ('customers', 'suppliers', 'areas') then
      raise exception 'LOCKED: customers, suppliers and areas can only be changed from their own screens (server commands), not saved directly from the browser' using errcode = '42501';
    end if;
    if cloud_local_only(v_coll) then raise exception 'NOT_ALLOWED: % is not stored on the server', v_coll using errcode = '42501'; end if;
    if cloud_owner_only(v_coll) and v_role <> 'owner' then
      raise exception 'NOT_ALLOWED: only the owner can change %', v_coll using errcode = '42501';
    end if;
    if v_kind = 'put' and (v_data is null or jsonb_typeof(v_data) = 'null') then raise exception 'VALIDATION: empty record'; end if;

    v_feat := cloud_feature_of(v_coll, coalesce(v_data, (select data from cloud_docs where company_id = p_company and coll = v_coll and id = v_id)));
    if v_feat is not null and not company_feature_on(p_company, v_feat) then
      raise exception 'NOT_ALLOWED: this module is not included in your plan (%)', v_feat using errcode = '42501';
    end if;

    select * into v_cur from cloud_docs where company_id = p_company and coll = v_coll and id = v_id for update;
    v_found := found;
    v_isret := v_coll in ('sale_returns','purchase_returns','cancelled_sale_returns','cancelled_purchase_returns');
    v_ispay := v_coll in ('customer_payments','supplier_payments','cancelled_payments');

    -- business rules the server enforces on its own (the browser is never the only guard)
    perform cloud_validate_doc(p_company, v_coll, v_id, case when v_found and not v_cur.deleted then v_cur.data end, v_data, v_kind);

    perform cloud_validate_return(p_company, v_coll, v_id, case when v_found and not v_cur.deleted then v_cur.data end, v_data, v_kind);

    perform cloud_validate_payment(p_company, v_coll, v_id, case when v_found and not v_cur.deleted then v_cur.data end, v_data, v_kind);

    -- bills: staff need the matching permission (stock, cashbook, customer balances change as a side effect of a sale,
    -- so those lists are open to every active member; the bill itself is what the permission protects)
    if v_role <> 'owner' and (v_coll in ('bills', 'cancelled_bills') or v_isret or v_ispay) and v_feat is not null then
      if not has_perm(p_company, v_feat, case when v_coll in ('cancelled_bills','cancelled_sale_returns','cancelled_purchase_returns','cancelled_payments') or v_kind = 'del' then 'cancel' when v_found and not v_cur.deleted then 'edit' else 'add' end) then
        raise exception 'NOT_ALLOWED: you do not have permission for this action (%)', v_feat using errcode = '42501';
      end if;
    end if;

    -- someone else changed this record after the browser last saw it?
    if v_found and not v_cur.deleted then
      if v_base is distinct from v_cur.rev then v_conf := v_conf || jsonb_build_array(jsonb_build_object('coll', v_coll, 'id', v_id)); continue; end if;
    elsif v_base is not null and (not v_found) then
      -- the browser thinks it exists but it does not (removed by someone else)
      if v_kind = 'put' then v_conf := v_conf || jsonb_build_array(jsonb_build_object('coll', v_coll, 'id', v_id)); continue; end if;
    end if;

    if v_kind = 'del' then
      if v_found and not v_cur.deleted then
        update cloud_docs set deleted = true, data = 'null'::jsonb, rev = rev + 1, chg = v_n, updated_at = now(), updated_by = v_user
          where company_id = p_company and coll = v_coll and id = v_id returning rev into v_base;
        v_results := v_results || jsonb_build_array(jsonb_build_object('coll', v_coll, 'id', v_id, 'rev', v_base, 'deleted', true));
      end if;
      continue;
    end if;

    -- document number must be unique inside its list (bills + cancelled bills share one number line)
    v_nf := case when v_isret or v_ispay then 'refNo' else 'no' end;
    v_no := case when jsonb_typeof(v_data) = 'object' then v_data ->> v_nf else null end;
    -- DOCUMENT NUMBERS ARE GIVEN BY THE SERVER ONLY (counter per company and document kind). The number the browser suggests is just a guess:
    -- a new document always gets the next number of its counter; an existing document keeps the number it has.
    v_key := null;
    if v_kind = 'put' and v_id <> '__blob__' and jsonb_typeof(v_data) = 'object' then v_key := cloud_number_key(v_coll, v_data); end if;
    if v_key is not null then
      if v_found and not v_cur.deleted then
        if (v_cur.data ->> v_nf) is not null and (v_cur.data ->> v_nf) is distinct from v_no then
          v_data := jsonb_set(v_data, array[v_nf], to_jsonb(v_cur.data ->> v_nf));
          if coalesce(v_no, '') <> '' then
            v_renum := v_renum || jsonb_build_array(jsonb_build_object('coll', v_coll, 'id', v_id, 'no', v_cur.data ->> v_nf, 'was', v_no, 'field', v_nf));
          end if;
        end if;
      elsif v_key = 'sup_via' then
        -- the customer-side copy of a supplier payment carries the number of that supplier payment
        select s.data ->> 'refNo' into v_new_no from cloud_docs s where s.company_id = p_company and s.coll = 'supplier_payments' and s.id = v_data ->> 'supplierPayId' and not s.deleted;
        if v_new_no is not null and v_new_no is distinct from v_no then v_data := jsonb_set(v_data, array[v_nf], to_jsonb(v_new_no)); end if;
      else
        v_new_no := cloud_next_number(p_company, v_key);
        if v_new_no is distinct from v_no then
          v_data := jsonb_set(v_data, array[v_nf], to_jsonb(v_new_no));
          if coalesce(v_no, '') <> '' then
            v_renum := v_renum || jsonb_build_array(jsonb_build_object('coll', v_coll, 'id', v_id, 'no', v_new_no, 'was', v_no, 'field', v_nf));
          end if;
        end if;
      end if;
    else
      if v_id <> '__blob__' and v_no is not null and v_no <> ''
         and v_coll not in ('cancelled_bills', 'cancelled_sale_returns', 'cancelled_purchase_returns', 'cancelled_payments')
         and (not v_found or v_cur.deleted or (v_cur.data ->> v_nf) is distinct from v_no) then
        v_type := case when jsonb_typeof(v_data) = 'object' then v_data ->> 'type' else null end;
        v_scope := case when v_coll in ('bills', 'cancelled_bills') then array['bills', 'cancelled_bills']
                        when v_coll in ('sale_returns','cancelled_sale_returns') then array['sale_returns','cancelled_sale_returns']
                        when v_coll in ('purchase_returns','cancelled_purchase_returns') then array['purchase_returns','cancelled_purchase_returns']
                        when v_ispay then array['customer_payments','supplier_payments','cancelled_payments']
                        else array[v_coll] end;
        if exists (select 1 from cloud_docs d where d.company_id = p_company and d.coll = any (v_scope) and not d.deleted and d.id <> v_id
                   and d.data ->> v_nf = v_no and not coalesce((d.data ->> 'viaSupplier')::boolean, false)
                   and (v_coll not in ('bills', 'cancelled_bills') or d.data ->> 'type' is not distinct from v_type)) then
          v_pref := regexp_replace(v_no, '\d+\s*$', ''); v_len := length(substring(v_no from '(\d+)\s*$'));
          if v_pref is null or v_pref = '' and false then v_pref := v_no || '-'; v_len := 4; end if;
          select coalesce(max((substring(d.data ->> v_nf from '(\d+)\s*$'))::bigint), 0) into v_max
            from cloud_docs d where d.company_id = p_company and d.coll = any (v_scope) and not d.deleted
             and (v_coll not in ('bills', 'cancelled_bills') or d.data ->> 'type' is not distinct from v_type)
             and not coalesce((d.data ->> 'viaSupplier')::boolean, false)
             and d.data ->> v_nf ~ '^.*\d+\s*$' and regexp_replace(d.data ->> v_nf, '\d+\s*$', '') = v_pref;
          v_new_no := v_pref || case when length((v_max + 1)::text) >= v_len then (v_max + 1)::text else lpad((v_max + 1)::text, v_len, '0') end;
          v_data := jsonb_set(v_data, array[v_nf], to_jsonb(v_new_no));
          v_renum := v_renum || jsonb_build_array(jsonb_build_object('coll', v_coll, 'id', v_id, 'no', v_new_no, 'was', v_no, 'field', v_nf));
        end if;
      end if;
    end if;

    if v_found then
      update cloud_docs set data = v_data, rev = rev + 1, deleted = false, chg = v_n, updated_at = now(), updated_by = v_user
        where company_id = p_company and coll = v_coll and id = v_id returning rev into v_base;
    else
      insert into cloud_docs (company_id, coll, id, data, rev, chg, updated_by) values (p_company, v_coll, v_id, v_data, 1, v_n, v_user) returning rev into v_base;
    end if;
    v_results := v_results || jsonb_build_array(jsonb_build_object('coll', v_coll, 'id', v_id, 'rev', v_base));
  end loop;

  if jsonb_array_length(v_conf) > 0 then
    -- nothing is saved: the whole batch is cancelled and the browser is told which records changed
    raise exception 'CONFLICT: %', v_conf::text using errcode = '40001';
  end if;

  v_prev := jsonb_build_object('chg', v_n, 'results', v_results, 'renumbered', v_renum);
  insert into cloud_batches (company_id, batch_id, result) values (p_company, p_batch, v_prev);
  return v_prev;
end $$;


revoke all on function cloud_commit(uuid, uuid, jsonb) from public, anon;
grant execute on function cloud_commit(uuid, uuid, jsonb) to authenticated;
