-- =====================================================================
-- 0014: BANK ACCOUNTS (the account list) are server commands
--  Before: the Banks screen added / changed / deleted bank accounts in the browser (name check, opening balance entry, delete rule, balance repair).
--  Now:    bank_save, bank_delete and bank_fix_balances do it on the server, in one transaction. The browser can still save the running balance of an
--          existing bank (money entries from bills, payments, expenses ... update it) but can no longer add, delete or change the details of a bank.
--  Rules:  name required and unique (spaces / capitals ignored); account type Current / Savings / Mobile Wallet / Other; an opening balance (also a negative one,
--          an overdraft) creates its own "Opening Balance" ledger row dated by the server; later only Status and Account Type can change (name, number and opening
--          balance never); delete only when the bank has no ledger entry and a zero balance; "fix balances" recomputes every balance from the ledger;
--          staff: adding is open (as the screens), change / deactivate needs Banks Edit, delete and fix-balances need Cancel / Edit.
--  Needs:  0013.
-- =====================================================================
do $$ begin
  if to_regprocedure('cloud_cmd_begin(uuid,text,text)') is null then
    raise exception 'RUN MIGRATION 0013 FIRST (20261213000013_parties.sql), then run this file again';
  end if;
end $$;

create index if not exists cloud_docs_bank_tx_idx on cloud_docs (company_id, (data ->> 'bankId')) where coll = 'bank_transactions' and not deleted;

create or replace function bank_save(p_company uuid, p_bank jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid(); v_n bigint; v_id text; v_new boolean; v_cur jsonb; v_doc jsonb; v_name text; v_number text; v_type text; v_status text;
  v_open numeric := 0; v_now text; v_tx jsonb; v_txid text; v_dup text;
begin
  if p_bank is null or jsonb_typeof(p_bank) <> 'object' then raise exception 'VALIDATION: the bank must be an object'; end if;
  v_id := nullif(btrim(coalesce(p_bank ->> 'id', '')), ''); v_new := v_id is null;
  v_n := cloud_cmd_begin(p_company, 'banks', case when v_new then null else 'edit' end);   -- adding is open to every active member; changing needs the Edit permission
  v_now := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');

  if not v_new then
    select data into v_cur from cloud_docs where company_id = p_company and coll = 'banks' and id = v_id and not deleted;
    if v_cur is null then raise exception 'NOT_FOUND: this bank account no longer exists'; end if;
    -- only Status and Account Type may change
    if p_bank ? 'name' and btrim(coalesce(p_bank ->> 'name', '')) is distinct from btrim(coalesce(v_cur ->> 'name', '')) then raise exception 'VALIDATION: the bank name can not be changed'; end if;
    if p_bank ? 'number' and btrim(coalesce(p_bank ->> 'number', '')) is distinct from btrim(coalesce(v_cur ->> 'number', '')) then raise exception 'VALIDATION: the account number can not be changed'; end if;
    v_status := case when p_bank ? 'status' then coalesce(p_bank ->> 'status', '') else coalesce(v_cur ->> 'status', 'active') end;
    v_type := case when p_bank ? 'accType' then coalesce(p_bank ->> 'accType', '') else coalesce(v_cur ->> 'accType', 'Current') end;
    if v_status not in ('active', 'inactive') then raise exception 'VALIDATION: the status must be active or inactive'; end if;
    if v_type not in ('Current', 'Savings', 'Mobile Wallet', 'Other') then raise exception 'VALIDATION: the account type is not valid'; end if;
    v_doc := v_cur || jsonb_build_object('status', v_status, 'accType', v_type);
    perform cloud_cmd_put(p_company, 'banks', v_id, v_doc, v_user, v_n);
    insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, v_user, 'bank.edit', 'bank', p_company, jsonb_build_object('id', v_id, 'name', v_cur ->> 'name', 'status', v_status, 'accType', v_type));
    return jsonb_build_object('bank', v_doc, 'chg', v_n);
  end if;

  v_name := btrim(coalesce(p_bank ->> 'name', '')); v_number := btrim(coalesce(p_bank ->> 'number', ''));
  v_type := coalesce(nullif(btrim(coalesce(p_bank ->> 'accType', '')), ''), 'Current'); v_status := coalesce(nullif(p_bank ->> 'status', ''), 'active');
  if v_name = '' then raise exception 'VALIDATION: Bank name is required'; end if;
  if length(v_name) > 80 or length(v_number) > 40 then raise exception 'VALIDATION: the bank name or account number is too long'; end if;
  if v_type not in ('Current', 'Savings', 'Mobile Wallet', 'Other') then raise exception 'VALIDATION: the account type is not valid'; end if;
  if v_status not in ('active', 'inactive') then raise exception 'VALIDATION: the status must be active or inactive'; end if;
  if p_bank ? 'opening' then
    v_open := cloud_jnum(p_bank -> 'opening');
    if v_open is null or abs(v_open) > 1000000000000 then raise exception 'VALIDATION: the opening balance is not valid'; end if;
    v_open := round(v_open, 2);
  end if;
  select d.data ->> 'name' into v_dup from cloud_docs d where d.company_id = p_company and d.coll = 'banks' and not d.deleted and cloud_party_norm(d.data ->> 'name') = cloud_party_norm(v_name) limit 1;
  if v_dup is not null then raise exception 'DUPLICATE: A bank with this name already exists: %', v_dup; end if;

  v_id := gen_random_uuid()::text;
  v_doc := jsonb_build_object('id', v_id, 'name', v_name, 'number', v_number, 'accType', v_type, 'balance', v_open, 'status', v_status, 'createdAt', v_now);
  perform cloud_cmd_put(p_company, 'banks', v_id, v_doc, v_user, v_n);
  if v_open <> 0 then      -- also a negative opening (overdraft) gets its ledger row, so the balance always matches the ledger
    v_txid := gen_random_uuid()::text;
    v_tx := jsonb_build_object('id', v_txid, 'bankId', v_id, 'type', case when v_open > 0 then 'in' else 'out' end, 'amount', abs(v_open), 'transaction', 'Opening Balance',
                               'note', 'Opening Balance', 'ref', 'opening', 'date', company_today(p_company)::text, 'createdAt', v_now);
    perform cloud_cmd_put(p_company, 'bank_transactions', v_txid, v_tx, v_user, v_n);
  end if;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, v_user, 'bank.create', 'bank', p_company, jsonb_build_object('id', v_id, 'name', v_name, 'opening', v_open));
  return jsonb_build_object('bank', v_doc, 'transaction', v_tx, 'chg', v_n);
end $$;

create or replace function bank_delete(p_company uuid, p_id text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_n bigint; v_cur jsonb;
begin
  v_n := cloud_cmd_begin(p_company, 'banks', 'cancel');
  select data into v_cur from cloud_docs where company_id = p_company and coll = 'banks' and id = p_id and not deleted;
  if v_cur is null then raise exception 'NOT_FOUND: this bank account no longer exists'; end if;
  if exists (select 1 from cloud_docs d where d.company_id = p_company and d.coll = 'bank_transactions' and not d.deleted and d.data ->> 'bankId' = p_id) then
    raise exception 'VALIDATION: % has entries in its history, so it can not be deleted. Make it Inactive instead.', v_cur ->> 'name';
  end if;
  if coalesce(cloud_jnum(v_cur -> 'balance'), 0) <> 0 then raise exception 'VALIDATION: % has a balance, so it can not be deleted. Make it Inactive instead.', v_cur ->> 'name'; end if;
  perform cloud_cmd_del(p_company, 'banks', p_id, auth.uid(), v_n);
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'bank.delete', 'bank', p_company, jsonb_build_object('id', p_id, 'name', v_cur ->> 'name'));
  return jsonb_build_object('deleted', jsonb_build_array(jsonb_build_object('coll', 'banks', 'id', p_id)), 'chg', v_n);
end $$;

-- "Fix balances": every bank balance is recomputed from its ledger (in minus out)
create or replace function bank_fix_balances(p_company uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_n bigint; r record; v_led numeric; v_fixed int := 0; v_list jsonb := '[]'::jsonb;
begin
  v_n := cloud_cmd_begin(p_company, 'banks', 'edit');
  for r in select id, data from cloud_docs where company_id = p_company and coll = 'banks' and not deleted and id <> '__blob__' loop
    select coalesce(round(sum(case when d.data ->> 'type' = 'in' then coalesce(cloud_jnum(d.data -> 'amount'), 0) else -coalesce(cloud_jnum(d.data -> 'amount'), 0) end), 2), 0) into v_led
      from cloud_docs d where d.company_id = p_company and d.coll = 'bank_transactions' and not d.deleted and d.data ->> 'bankId' = r.id;
    if coalesce(cloud_jnum(r.data -> 'balance'), 0) is distinct from v_led then
      perform cloud_cmd_put(p_company, 'banks', r.id, r.data || jsonb_build_object('balance', v_led), auth.uid(), v_n);
      v_fixed := v_fixed + 1; v_list := v_list || jsonb_build_array(jsonb_build_object('id', r.id, 'name', r.data ->> 'name', 'was', coalesce(cloud_jnum(r.data -> 'balance'), 0), 'now', v_led));
    end if;
  end loop;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'bank.fix_balances', 'bank', p_company, jsonb_build_object('fixed', v_fixed, 'banks', v_list));
  return jsonb_build_object('fixed', v_fixed, 'banks', v_list, 'chg', v_n);
end $$;

revoke all on function bank_save(uuid, jsonb), bank_delete(uuid, text), bank_fix_balances(uuid) from public, anon;
grant execute on function bank_save(uuid, jsonb), bank_delete(uuid, text), bank_fix_balances(uuid) to authenticated;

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

    -- BANK ACCOUNTS: only the running balance may be saved from the browser (money entries update it). A bank is added, changed or deleted
    -- only by the server commands bank_save / bank_delete, and a wrong balance is corrected by bank_fix_balances.
    if v_coll = 'banks' and v_id <> '__blob__' then
      if v_kind = 'del' then raise exception 'LOCKED: a bank account can only be deleted from the Banks screen (server command)' using errcode = '42501'; end if;
      if not v_found or v_cur.deleted then raise exception 'LOCKED: a bank account can only be added from the Banks screen (server command)' using errcode = '42501'; end if;
      if jsonb_typeof(v_data) <> 'object' or (v_data - 'balance') is distinct from (v_cur.data - 'balance') then
        raise exception 'LOCKED: the details of a bank account can only be changed from the Banks screen (server command)' using errcode = '42501';
      end if;
      if cloud_jnum(v_data -> 'balance') is null then raise exception 'VALIDATION: the bank balance must be a number'; end if;
    end if;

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
