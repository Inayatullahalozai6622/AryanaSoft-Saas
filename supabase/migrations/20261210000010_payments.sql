-- =====================================================================
-- 0010: Customer Payment + Supplier Payment rules on the server
--  * amount must be above zero, deduction (discount) can not be negative and exists only on money RECEIVED from a
--    customer / money SENT to a supplier
--  * mode, method, bank, customer and supplier are checked; dates can not be in the future; closed year / closed day locks
--  * payment reference number (refNo) is unique: if two people save at once the second one is renumbered
--    (the linked "paid via customer" copy keeps the number of the supplier payment it belongs to)
--  * staff need Customer Payment / Supplier Payment add / edit / cancel permission (the linked copy follows the Supplier Payment permission)
--  * cancelling a payment needs a written reason
-- Not here yet (needs the balance engine of the later accounting step): overpay and cash/bank-funds BLOCK options, same-day duplicate BLOCK option
-- =====================================================================
create or replace function cloud_feature_of(p_coll text, p_data jsonb) returns text language sql immutable as $$
  select case
    when p_coll in ('bills','cancelled_bills') then case p_data ->> 'type' when 'sale' then 'sale' when 'purchase' then 'purchase' else null end
    when p_coll in ('customers') then 'customers'
    when p_coll in ('suppliers') then 'suppliers'
    when p_coll = 'areas' then 'areas'
    when p_coll = 'banks' then 'banks'
    when p_coll in ('expenses','cancelled_expenses') then 'expenses'
    when p_coll = 'assets' then 'assets'
    when p_coll in ('dasti','cancelled_dasti','dasti_parties') then 'dasti'
    when p_coll = 'investments' then 'investment'
    when p_coll = 'withdrawals' then 'withdrawal'
    when p_coll = 'quotations' then 'quotation'
    when p_coll = 'purchase_orders' then 'purchase_order'
    when p_coll in ('sale_returns','cancelled_sale_returns') then 'sale_return'
    when p_coll in ('purchase_returns','cancelled_purchase_returns') then 'purchase_return'
    -- the customer-side copy of a supplier payment made "via customer" belongs to the Supplier Payment module
    when p_coll = 'customer_payments' then case when coalesce((p_data ->> 'viaSupplier')::boolean, false) then 'sup_payment' else 'cust_payment' end
    when p_coll = 'cancelled_payments' then case when p_data ->> 'kind' = 'supplier' then 'sup_payment' else 'cust_payment' end
    when p_coll = 'supplier_payments' then 'sup_payment'
    else null end;
$$;

create or replace function cloud_validate_payment(p_company uuid, p_coll text, p_id text, p_old jsonb, p_new jsonb, p_op text) returns void
language plpgsql stable security definer set search_path = public as $$
declare
  v_cust boolean := p_coll = 'customer_payments';
  v_date text; v_old_date text; v_soa text; v_amt numeric; v_gross numeric; v_ded numeric; v_mode text; v_method text; v_via boolean;
  v_bank text; v_party text; v_cu text;
begin
  if p_id = '__blob__' or p_coll not in ('customer_payments','supplier_payments','cancelled_payments') then return; end if;
  v_old_date := case when p_old is not null then p_old ->> 'date' end;
  if v_old_date is not null then
    if cloud_year_locked(p_company, v_old_date) then raise exception 'LOCKED: this payment belongs to a closed financial year and can not be changed. The Owner can reopen the year in Settings.'; end if;
    if cloud_day_locked(p_company, v_old_date) then raise exception 'LOCKED: % is a closed day. The Owner must reopen the day before this payment can be changed.', v_old_date; end if;
  end if;
  if p_op = 'del' then return; end if;
  if jsonb_typeof(p_new) <> 'object' then return; end if;

  if p_coll = 'cancelled_payments' then
    if length(btrim(coalesce(p_new ->> 'cancelReason', ''))) < 3 then raise exception 'VALIDATION: please write the reason for cancelling this payment'; end if;
    return;
  end if;

  v_via := coalesce((p_new ->> 'viaSupplier')::boolean, false);
  v_date := p_new ->> 'date';
  if v_date is null or v_date !~ '^\d{4}-\d{2}-\d{2}' then raise exception 'VALIDATION: the payment date is missing or wrong'; end if;
  v_date := left(v_date, 10);
  if v_date::date > company_today(p_company) + 1 then raise exception 'VALIDATION: the payment date (%) is in the future', v_date; end if;
  if v_date < '2000-01-01' then raise exception 'VALIDATION: the payment date (%) is too old', v_date; end if;
  if cloud_year_locked(p_company, v_date) then raise exception 'LOCKED: % is inside a closed financial year. Payments can not be added there.', v_date; end if;

  v_soa := nullif(p_new ->> 'soaDate', '');
  if v_soa is not null then
    if v_soa !~ '^\d{4}-\d{2}-\d{2}' then raise exception 'VALIDATION: the statement (SOA) date is wrong'; end if;
    if left(v_soa, 10)::date > company_today(p_company) + 1 then raise exception 'VALIDATION: the statement (SOA) date (%) is in the future', left(v_soa, 10); end if;
    if left(v_soa, 10) < '2000-01-01' then raise exception 'VALIDATION: the statement (SOA) date (%) is too old', left(v_soa, 10); end if;
  end if;

  v_mode := p_new ->> 'mode';
  if v_mode is null or v_mode not in ('receive', 'send') then raise exception 'VALIDATION: the payment type must be Receive or Send'; end if;
  v_method := p_new ->> 'method';
  if v_cust and (v_method is null or v_method not in ('cash', 'bank')) then raise exception 'VALIDATION: the payment method must be Cash or Bank'; end if;
  if not v_cust and (v_method is null or v_method not in ('cash', 'bank', 'customer')) then raise exception 'VALIDATION: the payment method must be Cash, Bank or Customer'; end if;

  v_amt := cloud_jnum(p_new -> 'amount');
  if v_amt is null or v_amt <= 0 then raise exception 'VALIDATION: the payment amount must be above zero'; end if;
  if v_amt > 1000000000000 then raise exception 'VALIDATION: the payment amount is too large'; end if;
  v_gross := cloud_jnum(p_new -> 'grossAmount');
  if v_gross is not null and abs(v_gross - v_amt) > 0.01 then raise exception 'VALIDATION: the payment amount (%) does not match its gross amount (%)', v_amt, v_gross; end if;

  v_ded := coalesce(cloud_jnum(p_new -> 'deduction'), 0);
  if v_ded < 0 then raise exception 'VALIDATION: the deduction (discount) can not be negative'; end if;
  if v_ded > 0 then
    if v_cust and (v_via or v_mode <> 'receive') then raise exception 'VALIDATION: a deduction (discount) is allowed only on money RECEIVED from a customer'; end if;
    if not v_cust and v_mode <> 'send' then raise exception 'VALIDATION: a deduction (discount) is allowed only on money SENT to a supplier'; end if;
  end if;

  v_bank := nullif(p_new ->> 'bankId', '');
  if v_method = 'bank' then
    if v_bank is null then raise exception 'VALIDATION: a bank payment needs a bank account'; end if;
    -- (only checked when the banks are stored one record per row)
    if exists (select 1 from cloud_docs where company_id = p_company and coll = 'banks' and id <> '__blob__' and not deleted)
       and not exists (select 1 from cloud_docs where company_id = p_company and coll = 'banks' and id = v_bank and not deleted) then
      raise exception 'VALIDATION: the bank account of this payment was not found';
    end if;
  end if;

  v_party := nullif(p_new ->> case when v_cust then 'customerId' else 'supplierId' end, '');
  if v_party is null then raise exception 'VALIDATION: please select the %', case when v_cust then 'customer' else 'supplier' end; end if;
  if exists (select 1 from cloud_docs where company_id = p_company and coll = case when v_cust then 'customers' else 'suppliers' end and id <> '__blob__' and not deleted)
     and not exists (select 1 from cloud_docs where company_id = p_company and coll = case when v_cust then 'customers' else 'suppliers' end and id = v_party and not deleted) then
    raise exception 'VALIDATION: the % of this payment was not found', case when v_cust then 'customer' else 'supplier' end;
  end if;

  if not v_cust and v_method = 'customer' then
    v_cu := nullif(p_new ->> 'customerId', '');
    if v_cu is null then raise exception 'VALIDATION: a payment via customer needs a customer'; end if;
    if exists (select 1 from cloud_docs where company_id = p_company and coll = 'customers' and id <> '__blob__' and not deleted)
       and not exists (select 1 from cloud_docs where company_id = p_company and coll = 'customers' and id = v_cu and not deleted) then
      raise exception 'VALIDATION: the customer of this payment was not found';
    end if;
  end if;
  if v_cust and v_via and nullif(p_new ->> 'supplierPayId', '') is null then raise exception 'VALIDATION: this entry belongs to a supplier payment but it is not linked to one'; end if;
end $$;
revoke all on function cloud_validate_payment(uuid, text, text, jsonb, jsonb, text) from public, anon;

create or replace function cloud_commit(p_company uuid, p_batch uuid, p_ops jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_op jsonb; v_coll text; v_id text; v_kind text; v_data jsonb; v_base bigint;
  v_cur cloud_docs%rowtype; v_n bigint; v_feat text;
  v_results jsonb := '[]'::jsonb; v_renum jsonb := '[]'::jsonb; v_conf jsonb := '[]'::jsonb;
  v_prev jsonb; v_role text; v_found boolean;
  v_no text; v_pref text; v_len int; v_max bigint; v_new_no text; v_scope text[]; v_type text; v_nf text; v_isret boolean; v_ispay boolean;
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
    if v_id <> '__blob__' and v_no is not null and v_no <> '' and not (v_ispay and coalesce((v_data ->> 'viaSupplier')::boolean, false))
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
        v_new_no := v_pref || lpad((v_max + 1)::text, v_len, '0');
        v_data := jsonb_set(v_data, array[v_nf], to_jsonb(v_new_no));
        v_renum := v_renum || jsonb_build_array(jsonb_build_object('coll', v_coll, 'id', v_id, 'no', v_new_no, 'was', v_no, 'field', v_nf));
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
