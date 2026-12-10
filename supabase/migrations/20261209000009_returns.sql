-- =====================================================================
-- 0009: Sale Return + Purchase Return rules on the server
--  * return quantity can never be more than what was sold / bought (counting every other return of the same bill)
--  * amounts must add up, refund can not exceed the net refundable, deduction can not exceed the goods
--  * closed year / closed day locks, date checks
--  * return reference number (refNo) is unique: if two people save at once the second one is renumbered
--  * staff need Sale Return / Purchase Return add / edit / cancel permission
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
    when p_coll in ('customer_payments','cancelled_payments') then 'cust_payment'
    when p_coll = 'supplier_payments' then 'sup_payment'
    else null end;
$$;

create or replace function cloud_validate_return(p_company uuid, p_coll text, p_id text, p_old jsonb, p_new jsonb, p_op text) returns void
language plpgsql stable security definer set search_path = public as $$
declare
  v_sale boolean := p_coll = 'sale_returns';
  v_date text; v_old_date text; v_it jsonb; v_n int := 0; v_q numeric; v_dq numeric; v_r numeric; v_sum numeric := 0;
  v_sub numeric; v_disc numeric; v_net numeric; v_cash numeric; v_bank numeric; v_bill jsonb; v_billq numeric; v_other numeric; v_dl boolean;
begin
  if p_id = '__blob__' or p_coll not in ('sale_returns','purchase_returns') then return; end if;
  v_old_date := case when p_old is not null then p_old ->> 'date' end;
  if v_old_date is not null then
    if cloud_year_locked(p_company, v_old_date) then raise exception 'LOCKED: this return belongs to a closed financial year and can not be changed. The Owner can reopen the year in Settings.'; end if;
    if cloud_day_locked(p_company, v_old_date) then raise exception 'LOCKED: % is a closed day. The Owner must reopen the day before this return can be changed.', v_old_date; end if;
  end if;
  if p_op = 'del' then return; end if;
  if jsonb_typeof(p_new) <> 'object' then return; end if;

  v_date := p_new ->> 'date';
  if v_date is null or v_date !~ '^\d{4}-\d{2}-\d{2}' then raise exception 'VALIDATION: the return date is missing or wrong'; end if;
  v_date := left(v_date, 10);
  if v_date::date > company_today(p_company) + 1 then raise exception 'VALIDATION: the return date (%) is in the future', v_date; end if;
  if v_date < '2000-01-01' then raise exception 'VALIDATION: the return date (%) is too old', v_date; end if;
  if cloud_year_locked(p_company, v_date) then raise exception 'LOCKED: % is inside a closed financial year. Returns can not be added there.', v_date; end if;

  if jsonb_typeof(p_new -> 'items') <> 'array' or jsonb_array_length(p_new -> 'items') = 0 then raise exception 'VALIDATION: a return needs at least one item'; end if;
  select data into v_bill from cloud_docs where company_id = p_company and coll = 'bills' and id = p_new ->> 'billId' and not deleted;
  if v_bill is null then raise exception 'VALIDATION: the original bill of this return was not found (it may have been cancelled)'; end if;

  for v_it in select * from jsonb_array_elements(p_new -> 'items') loop
    v_n := v_n + 1; v_q := cloud_jnum(v_it -> 'returnQty'); v_r := cloud_jnum(v_it -> 'rate'); v_dq := coalesce(cloud_jnum(v_it -> 'dmgQty'), 0);
    if v_q is null or v_q <= 0 then raise exception 'VALIDATION: return line % ("%") has a quantity that is not above zero', v_n, coalesce(v_it ->> 'name', '?'); end if;
    if v_r is null or v_r < 0 then raise exception 'VALIDATION: return line % ("%") has a wrong price', v_n, coalesce(v_it ->> 'name', '?'); end if;
    if v_dq < 0 or v_dq > v_q + 0.000001 then raise exception 'VALIDATION: return line % ("%") has a wrong damaged quantity', v_n, coalesce(v_it ->> 'name', '?'); end if;
    v_sum := v_sum + v_q * v_r;
    v_dl := coalesce((v_it ->> 'dmgLine')::boolean, false);
    -- what the original bill had for this item (a sale bill may hold the same item once as normal and once as damaged line)
    select coalesce(sum(cloud_jnum(b -> 'qty')), 0) into v_billq from jsonb_array_elements(v_bill -> 'items') b
      where b ->> 'itemId' = v_it ->> 'itemId' and (not v_sale or coalesce((b ->> 'dmg')::boolean, false) = v_dl);
    -- what all the OTHER returns of the same bill already took back
    select coalesce(sum(cloud_jnum(x -> 'returnQty')), 0) into v_other
      from cloud_docs d, jsonb_array_elements(d.data -> 'items') x
      where d.company_id = p_company and d.coll = p_coll and not d.deleted and d.id <> p_id and d.data ->> 'billId' = p_new ->> 'billId'
        and x ->> 'itemId' = v_it ->> 'itemId' and (not v_sale or coalesce((x ->> 'dmgLine')::boolean, false) = v_dl);
    if v_other + v_q > v_billq + 0.000001 then
      raise exception 'VALIDATION: "%" — only % can still be returned on this bill (bill qty %, already returned %)', coalesce(v_it ->> 'name', '?'), greatest(0, v_billq - v_other), v_billq, v_other;
    end if;
  end loop;

  v_sub := cloud_jnum(p_new -> 'subTotal'); v_disc := coalesce(cloud_jnum(p_new -> 'totalDisc'), 0); v_net := cloud_jnum(p_new -> 'netRefundable');
  v_cash := coalesce(cloud_jnum(p_new -> 'cashRefund'), 0); v_bank := coalesce(cloud_jnum(p_new -> 'bankRefund'), 0);
  if v_sub is null or v_net is null then raise exception 'VALIDATION: the return totals are missing'; end if;
  if abs(v_sub - v_sum) > 1.01 then raise exception 'VALIDATION: the return sub total (%) does not match its lines (%)', v_sub, round(v_sum, 2); end if;
  if v_disc < 0 or v_disc > v_sub + 0.01 then raise exception 'VALIDATION: the deduction (%) can not be more than the returned goods (%)', v_disc, v_sub; end if;
  if v_net < 0 or abs(v_net - greatest(0, v_sub - v_disc)) > 1.01 then raise exception 'VALIDATION: the net refundable (%) does not match sub total and deduction', v_net; end if;
  if v_cash < 0 or v_bank < 0 or v_cash + v_bank > v_net + 0.01 then raise exception 'VALIDATION: cash + bank refund can not be more than the net refundable amount'; end if;
end $$;
revoke all on function cloud_validate_return(uuid, text, text, jsonb, jsonb, text) from public, anon;

create or replace function cloud_commit(p_company uuid, p_batch uuid, p_ops jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_op jsonb; v_coll text; v_id text; v_kind text; v_data jsonb; v_base bigint;
  v_cur cloud_docs%rowtype; v_n bigint; v_feat text;
  v_results jsonb := '[]'::jsonb; v_renum jsonb := '[]'::jsonb; v_conf jsonb := '[]'::jsonb;
  v_prev jsonb; v_role text; v_found boolean;
  v_no text; v_pref text; v_len int; v_max bigint; v_new_no text; v_scope text[]; v_type text; v_nf text; v_isret boolean;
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

    -- business rules the server enforces on its own (the browser is never the only guard)
    perform cloud_validate_doc(p_company, v_coll, v_id, case when v_found and not v_cur.deleted then v_cur.data end, v_data, v_kind);

    perform cloud_validate_return(p_company, v_coll, v_id, case when v_found and not v_cur.deleted then v_cur.data end, v_data, v_kind);

    -- bills: staff need the matching permission (stock, cashbook, customer balances change as a side effect of a sale,
    -- so those lists are open to every active member; the bill itself is what the permission protects)
    if v_role <> 'owner' and (v_coll in ('bills', 'cancelled_bills') or v_isret) and v_feat is not null then
      if not has_perm(p_company, v_feat, case when v_coll in ('cancelled_bills','cancelled_sale_returns','cancelled_purchase_returns') or v_kind = 'del' then 'cancel' when v_found and not v_cur.deleted then 'edit' else 'add' end) then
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
    v_nf := case when v_isret then 'refNo' else 'no' end;
    v_no := case when jsonb_typeof(v_data) = 'object' then v_data ->> v_nf else null end;
    if v_id <> '__blob__' and v_no is not null and v_no <> '' and (not v_found or v_cur.deleted or (v_cur.data ->> v_nf) is distinct from v_no) then
      v_type := case when jsonb_typeof(v_data) = 'object' then v_data ->> 'type' else null end;
      v_scope := case when v_coll in ('bills', 'cancelled_bills') then array['bills', 'cancelled_bills']
                      when v_coll in ('sale_returns','cancelled_sale_returns') then array['sale_returns','cancelled_sale_returns']
                      when v_coll in ('purchase_returns','cancelled_purchase_returns') then array['purchase_returns','cancelled_purchase_returns']
                      else array[v_coll] end;
      if exists (select 1 from cloud_docs d where d.company_id = p_company and d.coll = any (v_scope) and not d.deleted and d.id <> v_id
                 and d.data ->> v_nf = v_no and (v_coll not in ('bills', 'cancelled_bills') or d.data ->> 'type' is not distinct from v_type)) then
        v_pref := regexp_replace(v_no, '\d+\s*$', ''); v_len := length(substring(v_no from '(\d+)\s*$'));
        if v_pref is null or v_pref = '' and false then v_pref := v_no || '-'; v_len := 4; end if;
        select coalesce(max((substring(d.data ->> v_nf from '(\d+)\s*$'))::bigint), 0) into v_max
          from cloud_docs d where d.company_id = p_company and d.coll = any (v_scope) and not d.deleted
           and (v_coll not in ('bills', 'cancelled_bills') or d.data ->> 'type' is not distinct from v_type)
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
