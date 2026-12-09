-- =====================================================================
-- 0006: Cloud Store - the company's whole business data lives on the server
--
-- How it works (simple words):
--   * Every record of the software (an item, a customer, a bill, a cashbook line ...) is one row in cloud_docs,
--     always tagged with its company_id. One company can never see or touch another company's rows.
--   * The browser keeps a fast working copy. Every save is sent here in ONE all-or-nothing step (cloud_commit).
--   * Every row has a revision number. If two users change the SAME record at the same time, the second save is
--     refused with CONFLICT, so nothing is silently overwritten (this is what stops selling stock twice).
--   * Document numbers (INV-0005 ...) are checked here. If two users picked the same number, the server gives the
--     later one the next free number, so a number is never used twice.
--   * Small settings objects and id-less lists are stored as one "blob" row per list.
--   * Each commit also has a batch id, so a retry after a network failure is never applied twice.
-- =====================================================================
create table cloud_clock (
  company_id uuid primary key references companies(id) on delete cascade,
  n bigint not null default 0
);

create table cloud_docs (
  company_id uuid not null references companies(id) on delete cascade,
  coll text not null,
  id text not null,
  data jsonb not null,
  rev bigint not null default 1,
  seq bigint generated always as identity,      -- creation order (lists keep their order)
  chg bigint not null,                          -- company change counter, used to pull only what is new
  deleted boolean not null default false,       -- tombstone, so other devices learn about deletions
  updated_at timestamptz not null default now(),
  updated_by uuid,
  primary key (company_id, coll, id),
  constraint cloud_docs_size check (octet_length(data::text) <= 2000000)
);
create index cloud_docs_chg on cloud_docs (company_id, chg);

create table cloud_batches (
  company_id uuid not null references companies(id) on delete cascade,
  batch_id uuid not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (company_id, batch_id)
);

alter table cloud_clock enable row level security;
alter table cloud_docs enable row level security;
alter table cloud_batches enable row level security;
create policy cloud_docs_read on cloud_docs for select using (is_member(company_id));
-- no insert/update/delete policy: writes only through cloud_commit()

-- Collections that live only in the browser (they come from the server another way, or are per-device)
create or replace function cloud_local_only(p_coll text) returns boolean language sql immutable as $$
  select p_coll = any (array['company','auth','staff_users','security','ui_by_cols','quotation_to_convert','purchase_prefill','held_bills','migrations']);
$$;
-- Collections only the owner may change
create or replace function cloud_owner_only(p_coll text) returns boolean language sql immutable as $$
  select p_coll = any (array['year_closings','day_reopen','owner_trail','staff_attendance','staff_advances','staff_salaries','cost_method_log']);
$$;
-- Which module a collection belongs to (null = shared by many modules: stock, cashbook, bank ...)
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
    when p_coll = 'sale_returns' then 'sale_return'
    when p_coll = 'purchase_returns' then 'purchase_return'
    when p_coll in ('customer_payments','cancelled_payments') then 'cust_payment'
    when p_coll = 'supplier_payments' then 'sup_payment'
    else null end;
$$;

-- Everything of one company, in one go (used when the software opens)
create or replace function cloud_load(p_company uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_chg bigint; v_colls jsonb;
begin
  if auth.uid() is null or not is_member(p_company) then raise exception 'NOT_ALLOWED: not a member of this company' using errcode = '42501'; end if;
  select coalesce(n, 0) into v_chg from cloud_clock where company_id = p_company;
  select coalesce(jsonb_object_agg(coll, jsonb_build_object('blob', blob, 'docs', docs)), '{}'::jsonb) into v_colls
  from (
    select coll, bool_or(id = '__blob__') as blob,
           jsonb_agg(jsonb_build_object('id', id, 'rev', rev, 'data', data) order by seq) as docs
    from cloud_docs where company_id = p_company and not deleted group by coll
  ) t;
  return jsonb_build_object('chg', coalesce(v_chg, 0), 'colls', v_colls);
end $$;

-- Only what changed after number p_since (used to keep several users' screens up to date)
create or replace function cloud_changes(p_company uuid, p_since bigint) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_chg bigint; v_rows jsonb;
begin
  if auth.uid() is null or not is_member(p_company) then raise exception 'NOT_ALLOWED: not a member of this company' using errcode = '42501'; end if;
  select coalesce(n, 0) into v_chg from cloud_clock where company_id = p_company;
  select coalesce(jsonb_agg(jsonb_build_object('coll', coll, 'id', id, 'rev', rev, 'deleted', deleted, 'data', case when deleted then null else data end) order by chg, seq), '[]'::jsonb)
    into v_rows from cloud_docs where company_id = p_company and chg > coalesce(p_since, 0);
  return jsonb_build_object('chg', coalesce(v_chg, 0), 'rows', v_rows);
end $$;

-- Save a batch of changes, all or nothing.
-- p_ops: [{ "coll": "bills", "id": "abc", "op": "put"|"del", "data": {...}, "base": <revision the browser last saw, or null for new> }]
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

revoke all on function cloud_local_only(text), cloud_owner_only(text), cloud_feature_of(text, jsonb) from public, anon;
revoke all on function cloud_load(uuid), cloud_changes(uuid, bigint), cloud_commit(uuid, uuid, jsonb) from public, anon;
grant execute on function cloud_load(uuid), cloud_changes(uuid, bigint), cloud_commit(uuid, uuid, jsonb) to authenticated;
