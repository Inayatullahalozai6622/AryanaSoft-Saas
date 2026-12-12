-- =====================================================================
-- 0012: DOCUMENT NUMBERS ARE GIVEN BY THE SERVER (counter per company and document kind)
--  Before: the browser suggested "highest number it can see + 1"; the server then SCANNED the whole company (to see if the number was taken and
--          to find the highest one), so every save got slower as the shop grew (about 4 ms with 1,000 payments, 200 ms with 100,000, 630 ms with 300,000),
--          and two employees saving together were slowed further because the shop is saved one save at a time.
--  Now:    every new Sale / Purchase bill, Sale / Purchase return, Customer / Supplier payment, Quotation and Purchase Order gets the next number of
--          its own counter (doc_counters): the same speed whether the shop has 10 or 1,000,000 records, each shop counts on its own from 1,
--          the number is taken inside the same transaction as the save (a refused save wastes no number) and an existing document keeps its number.
--          Prefix and length come from the company options saved on the server (numbering.salePrefix / purchasePrefix / quotationPrefix / poPrefix / padLength).
--  Needs:  0010 (and so 0009, 0011 is independent).
-- =====================================================================
do $$ begin
  if to_regprocedure('cloud_validate_payment(uuid,text,text,jsonb,jsonb,text)') is null then
    raise exception 'RUN MIGRATION 0009 AND 0010 FIRST (see RUN_THIS_IN_SUPABASE_0009_and_0010.sql), then run this file again';
  end if;
end $$;

create table if not exists doc_counters (
  company_id uuid not null references companies(id) on delete cascade,
  key text not null,
  last bigint not null default 0,
  primary key (company_id, key)
);
alter table doc_counters enable row level security;      -- no policy: only the server functions below can touch it
revoke all on doc_counters from anon, authenticated;

create or replace function cloud_number_key(p_coll text, p_data jsonb) returns text language sql immutable as $$
  select case
    when p_coll = 'bills' then case p_data ->> 'type' when 'sale' then 'sale' when 'purchase' then 'purchase' else null end
    when p_coll = 'sale_returns' then 'sale_return'
    when p_coll = 'purchase_returns' then 'purchase_return'
    when p_coll = 'customer_payments' then case when coalesce((p_data ->> 'viaSupplier')::boolean, false) then 'sup_via' else 'cust_payment' end
    when p_coll = 'supplier_payments' then 'sup_payment'
    when p_coll = 'quotations' then 'quotation'
    when p_coll = 'purchase_orders' then 'purchase_order'
    else null end;
$$;

-- next number of a counter, as text like INV-0042. Called only from cloud_commit, which already holds the company's save lock.
create or replace function cloud_next_number(p_company uuid, p_key text) returns text
language plpgsql security definer set search_path = public as $$
declare v_set jsonb; v_pre text; v_def text; v_opt text; v_pad int := 4; v_last bigint; v_start bigint; v_f text;
begin
  select coalesce(settings -> 'numbering', '{}'::jsonb) into v_set from companies where id = p_company;
  v_set := coalesce(v_set, '{}'::jsonb);
  select d, o into v_def, v_opt from (values
      ('sale', 'INV', 'salePrefix'), ('purchase', 'PUR', 'purchasePrefix'), ('quotation', 'QTN', 'quotationPrefix'), ('purchase_order', 'PO', 'poPrefix'),
      ('cust_payment', 'PAY', null), ('sup_payment', 'SPY', null), ('sale_return', 'SRT', null), ('purchase_return', 'PRT', null)
    ) as t(k, d, o) where k = p_key;
  if v_def is null then raise exception 'VALIDATION: unknown number kind %', p_key; end if;
  v_pre := v_def;
  if v_opt is not null and coalesce(v_set ->> v_opt, '') ~ '^[A-Za-z0-9_]{1,12}$' then v_pre := upper(v_set ->> v_opt); end if;
  if p_key in ('sale', 'purchase', 'quotation', 'purchase_order') and (v_set ->> 'padLength') ~ '^\d{1,2}$' and (v_set ->> 'padLength')::int between 1 and 10 then
    v_pad := (v_set ->> 'padLength')::int;
  end if;

  select last into v_last from doc_counters where company_id = p_company and key = p_key;
  if v_last is null then
    -- first number of this kind in this shop: continue after the highest number already in the data (one time only)
    v_f := case when p_key in ('sale', 'purchase', 'quotation', 'purchase_order') then 'no' else 'refNo' end;
    select coalesce(max((substring(d.data ->> v_f from '(\d+)\s*$'))::bigint), 0) into v_start
      from cloud_docs d
     where d.company_id = p_company and not d.deleted and (d.data ->> v_f) ~ '\d+\s*$'
       and case p_key
             when 'sale' then d.coll in ('bills', 'cancelled_bills') and d.data ->> 'type' = 'sale'
             when 'purchase' then d.coll in ('bills', 'cancelled_bills') and d.data ->> 'type' = 'purchase'
             when 'sale_return' then d.coll in ('sale_returns', 'cancelled_sale_returns')
             when 'purchase_return' then d.coll in ('purchase_returns', 'cancelled_purchase_returns')
             when 'quotation' then d.coll = 'quotations'
             when 'purchase_order' then d.coll = 'purchase_orders'
             when 'cust_payment' then (d.coll = 'customer_payments' and not coalesce((d.data ->> 'viaSupplier')::boolean, false))
                                       or (d.coll = 'cancelled_payments' and coalesce(d.data ->> 'kind', 'customer') = 'customer')
             when 'sup_payment' then d.coll = 'supplier_payments' or (d.coll = 'cancelled_payments' and d.data ->> 'kind' = 'supplier')
           end;
    insert into doc_counters (company_id, key, last) values (p_company, p_key, v_start) on conflict do nothing;
  end if;
  update doc_counters set last = last + 1 where company_id = p_company and key = p_key returning last into v_last;
  -- lpad would CUT a number longer than the length (100075 -> 1000): longer numbers are kept whole
  return v_pre || '-' || case when length(v_last::text) >= v_pad then v_last::text else lpad(v_last::text, v_pad, '0') end;
end $$;
revoke all on function cloud_number_key(text, jsonb), cloud_next_number(uuid, text) from public, anon, authenticated;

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
