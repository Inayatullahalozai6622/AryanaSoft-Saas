-- =====================================================================
-- 0007: Server-side business rules for the Cloud Store (Sale / Purchase bills first)
--   * Bill lines must have a quantity above zero and a price of zero or more
--   * Discount can never be more than the bill's sub total, net total must match sub total - discount (+ extra charges)
--   * Bill date must be a real date and not in the future (server date, one day of slack for time zones)
--   * A bill inside a CLOSED financial year can not be added, changed or cancelled (only the Owner can reopen the year)
--   * An existing bill on a CLOSED day can not be changed or cancelled unless the Owner reopened that day
--   * Stock of an item can never go below zero (normal or damaged), so two users can not sell the last piece twice
-- Error messages start with VALIDATION: or LOCKED: and the browser shows them in English.
-- =====================================================================
create or replace function cloud_jnum(p jsonb) returns numeric language sql immutable as $$
  select case
    when p is null then null
    when jsonb_typeof(p) = 'number' then (p #>> '{}')::numeric
    when jsonb_typeof(p) = 'string' and (p #>> '{}') ~ '^\s*-?[0-9]+(\.[0-9]+)?\s*$' then (p #>> '{}')::numeric
    else null end;
$$;

create or replace function cloud_year_locked(p_company uuid, p_date text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from cloud_docs d where d.company_id = p_company and d.coll = 'year_closings' and not d.deleted
                 and d.data ->> 'status' = 'closed' and p_date >= d.data ->> 'from' and p_date <= d.data ->> 'to');
$$;

create or replace function cloud_day_locked(p_company uuid, p_date text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from cloud_docs d where d.company_id = p_company and d.coll = 'closed_days' and not d.deleted and d.data ->> 'date' = p_date)
     and not coalesce((select cloud_jnum(r.data -> p_date) > extract(epoch from now()) * 1000
                         from cloud_docs r where r.company_id = p_company and r.coll = 'day_reopen' and r.id = '__blob__' and not r.deleted), false);
$$;

create or replace function cloud_validate_doc(p_company uuid, p_coll text, p_id text, p_old jsonb, p_new jsonb, p_op text) returns void
language plpgsql stable security definer set search_path = public as $$
declare
  v_type text; v_date text; v_old_date text; v_sub numeric; v_disc numeric; v_net numeric; v_extra numeric; v_sum numeric := 0;
  v_it jsonb; v_q numeric; v_r numeric; v_amt numeric; v_n int := 0; v_today date;
begin
  if p_id = '__blob__' then return; end if;

  -- stock can never be negative
  if p_coll = 'inventory' and p_op = 'put' and jsonb_typeof(p_new) = 'object' then
    if coalesce(cloud_jnum(p_new -> 'stock'), 0) < -0.000001 then
      raise exception 'VALIDATION: stock of "%" would become negative (%)', coalesce(p_new ->> 'name', p_id), cloud_jnum(p_new -> 'stock');
    end if;
    if coalesce(cloud_jnum(p_new -> 'dmgStock'), 0) < -0.000001 then
      raise exception 'VALIDATION: damaged stock of "%" would become negative', coalesce(p_new ->> 'name', p_id);
    end if;
    return;
  end if;

  if p_coll <> 'bills' then return; end if;
  v_old_date := case when p_old is not null then p_old ->> 'date' end;

  -- year / day locks apply to every change or cancel of an existing bill, and to adding a bill inside a closed year
  if v_old_date is not null then
    if cloud_year_locked(p_company, v_old_date) then raise exception 'LOCKED: this bill belongs to a closed financial year and can not be changed. The Owner can reopen the year in Settings.'; end if;
    if cloud_day_locked(p_company, v_old_date) then raise exception 'LOCKED: % is a closed day. The Owner must reopen the day before this bill can be changed.', v_old_date; end if;
  end if;
  if p_op = 'del' then return; end if;

  v_type := p_new ->> 'type';
  if v_type not in ('sale', 'purchase') then return; end if;
  v_date := p_new ->> 'date';
  if v_date is null or v_date !~ '^\d{4}-\d{2}-\d{2}' then raise exception 'VALIDATION: the bill date is missing or wrong'; end if;
  v_date := left(v_date, 10);
  v_today := company_today(p_company);
  if v_date::date > v_today + 1 then raise exception 'VALIDATION: the bill date (%) is in the future', v_date; end if;
  if v_date < '2000-01-01' then raise exception 'VALIDATION: the bill date (%) is too old', v_date; end if;
  if cloud_year_locked(p_company, v_date) then raise exception 'LOCKED: % is inside a closed financial year. Bills can not be added or moved there.', v_date; end if;
  if v_old_date is not null and v_old_date <> v_date and cloud_day_locked(p_company, v_date) then raise exception 'LOCKED: % is a closed day', v_date; end if;

  if jsonb_typeof(p_new -> 'items') <> 'array' or jsonb_array_length(p_new -> 'items') = 0 then raise exception 'VALIDATION: a bill needs at least one item'; end if;
  for v_it in select * from jsonb_array_elements(p_new -> 'items') loop
    v_n := v_n + 1; v_q := cloud_jnum(v_it -> 'qty'); v_r := cloud_jnum(v_it -> 'rate'); v_amt := cloud_jnum(v_it -> 'amount');
    if v_q is null or v_q <= 0 then raise exception 'VALIDATION: line % ("%") has a quantity that is not above zero', v_n, coalesce(v_it ->> 'name', '?'); end if;
    if v_r is null or v_r < 0 then raise exception 'VALIDATION: line % ("%") has a wrong price', v_n, coalesce(v_it ->> 'name', '?'); end if;
    v_sum := v_sum + coalesce(v_amt, v_q * v_r);
  end loop;

  v_sub := cloud_jnum(p_new -> 'subTotal'); v_disc := coalesce(cloud_jnum(p_new -> 'discAmt'), 0); v_net := cloud_jnum(p_new -> 'netTotal'); v_extra := coalesce(cloud_jnum(p_new -> 'extraCharges'), 0);
  if v_sub is null or v_net is null then raise exception 'VALIDATION: the bill totals are missing'; end if;
  if abs(v_sub - v_sum) > 1.01 then raise exception 'VALIDATION: the bill sub total (%) does not match its lines (%)', v_sub, round(v_sum, 2); end if;
  if v_disc < 0 or v_disc > v_sub + 0.01 then raise exception 'VALIDATION: the discount (%) can not be more than the sub total (%)', v_disc, v_sub; end if;
  if v_net < 0 or abs(v_net - (greatest(0, v_sub - v_disc) + v_extra)) > 1.01 then raise exception 'VALIDATION: the bill total (%) does not match sub total, discount and extra charges', v_net; end if;
end $$;

revoke all on function cloud_jnum(jsonb), cloud_year_locked(uuid, text), cloud_day_locked(uuid, text), cloud_validate_doc(uuid, text, text, jsonb, jsonb, text) from public, anon;

create or replace function cloud_commit(p_company uuid, p_batch uuid, p_ops jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_op jsonb; v_coll text; v_id text; v_kind text; v_data jsonb; v_base bigint;
  v_cur cloud_docs%rowtype; v_n bigint; v_feat text;
  v_results jsonb := '[]'::jsonb; v_renum jsonb := '[]'::jsonb; v_conf jsonb := '[]'::jsonb;
  v_prev jsonb; v_role text; v_found boolean;
  v_no text; v_pref text; v_len int; v_max bigint; v_new_no text; v_scope text[]; v_type text;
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

    -- business rules the server enforces on its own (the browser is never the only guard)
    perform cloud_validate_doc(p_company, v_coll, v_id, case when v_found and not v_cur.deleted then v_cur.data end, v_data, v_kind);

    -- bills: staff need the matching permission (stock, cashbook, customer balances change as a side effect of a sale,
    -- so those lists are open to every active member; the bill itself is what the permission protects)
    if v_role <> 'owner' and v_coll in ('bills', 'cancelled_bills') and v_feat is not null then
      if not has_perm(p_company, v_feat, case when v_coll = 'cancelled_bills' then 'cancel' when v_found and not v_cur.deleted then 'edit' else 'add' end) then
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
    v_no := case when jsonb_typeof(v_data) = 'object' then v_data ->> 'no' else null end;
    if v_id <> '__blob__' and v_no is not null and v_no <> '' and (not v_found or v_cur.deleted or (v_cur.data ->> 'no') is distinct from v_no) then
      v_type := case when jsonb_typeof(v_data) = 'object' then v_data ->> 'type' else null end;
      v_scope := case when v_coll in ('bills', 'cancelled_bills') then array['bills', 'cancelled_bills'] else array[v_coll] end;
      if exists (select 1 from cloud_docs d where d.company_id = p_company and d.coll = any (v_scope) and not d.deleted and d.id <> v_id
                 and d.data ->> 'no' = v_no and (v_coll not in ('bills', 'cancelled_bills') or d.data ->> 'type' is not distinct from v_type)) then
        v_pref := regexp_replace(v_no, '\d+\s*$', ''); v_len := length(substring(v_no from '(\d+)\s*$'));
        if v_pref is null or v_pref = '' and false then v_pref := v_no || '-'; v_len := 4; end if;
        select coalesce(max((substring(d.data ->> 'no' from '(\d+)\s*$'))::bigint), 0) into v_max
          from cloud_docs d where d.company_id = p_company and d.coll = any (v_scope) and not d.deleted
           and (v_coll not in ('bills', 'cancelled_bills') or d.data ->> 'type' is not distinct from v_type)
           and d.data ->> 'no' ~ '^.*\d+\s*$' and regexp_replace(d.data ->> 'no', '\d+\s*$', '') = v_pref;
        v_new_no := v_pref || lpad((v_max + 1)::text, v_len, '0');
        v_data := jsonb_set(v_data, '{no}', to_jsonb(v_new_no));
        v_renum := v_renum || jsonb_build_array(jsonb_build_object('coll', v_coll, 'id', v_id, 'no', v_new_no, 'was', v_no));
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
