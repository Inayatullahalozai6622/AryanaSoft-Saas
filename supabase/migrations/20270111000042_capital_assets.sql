-- 0042: INVESTMENT / WITHDRAWAL and ASSETS on the server (step 11a). Needs 0041. Depreciation is not used yet;
-- shop_assets.accumulated_depreciation keeps its place (book value = cost - that).
do $$ begin if to_regclass('money_transfers') is null then raise exception 'RUN MIGRATION 0041 FIRST'; end if; end $$;

create table if not exists capital_entries (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references companies(id) on delete cascade,
  request_id uuid not null, seq int not null, no text not null, kind text not null check (kind in ('investment', 'withdrawal')),
  title text not null, note text not null default '', method text not null check (method in ('cash', 'bank')), bank_id text,
  amount numeric(18,2) not null check (amount > 0), doc_date date not null,
  status text not null default 'posted' check (status in ('posted', 'cancelled')), version int not null default 1,
  entry_id uuid, created_at timestamptz not null default now(), created_by uuid,
  unique (company_id, request_id), unique (company_id, kind, seq), unique (company_id, id));
create table if not exists shop_assets (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references companies(id) on delete cascade,
  request_id uuid not null, seq int not null, no text not null,
  title text not null, note text not null default '', method text not null check (method in ('cash', 'bank')), bank_id text,
  cost numeric(18,2) not null check (cost > 0), accumulated_depreciation numeric(18,2) not null default 0 check (accumulated_depreciation >= 0), doc_date date not null,
  status text not null default 'active' check (status in ('active', 'sold', 'cancelled')), version int not null default 1,
  entry_id uuid, sale_price numeric(18,2), sale_method text, sale_bank text, sale_date date, sale_entry_id uuid,
  created_at timestamptz not null default now(), created_by uuid,
  unique (company_id, request_id), unique (company_id, seq), unique (company_id, id));
create table if not exists money_versions (
  company_id uuid not null references companies(id) on delete cascade, record_id uuid not null, version int not null,
  action text not null, reason text not null, doc jsonb not null, user_id uuid, at timestamptz not null default now(),
  primary key (company_id, record_id, version));
do $$ declare t text; begin
  foreach t in array array['capital_entries', 'shop_assets', 'money_versions'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists read_own_company on %I', t);
    execute format('create policy read_own_company on %I for select using (is_member(company_id))', t);
    execute format('revoke all on %I from anon', t);
    execute format('revoke insert, update, delete, truncate on %I from authenticated', t);
  end loop;
end $$;

do $$ declare d text := pg_get_functiondef('money_doc_guard()'::regprocedure); begin
  if position('investments' in d) = 0 then execute replace(d, '''expense_categories'')', '''expense_categories'', ''investments'', ''withdrawals'', ''assets'')'); end if;
end $$;

-- Dasti was removed from the software: the browser can not create these documents any more
create or replace function dasti_closed() returns trigger language plpgsql set search_path = public as $$
begin
  if new.coll in ('dasti', 'dasti_parties', 'cancelled_dasti') and auth.uid() is not null and not new.deleted then raise exception 'NOT_ALLOWED: Dasti has been removed'; end if;
  return new;
end $$;
drop trigger if exists dasti_closed on cloud_docs;
create trigger dasti_closed before insert or update on cloud_docs for each row execute function dasti_closed();

create or replace function money_open(p_company uuid, p_date date) returns void language plpgsql security definer set search_path = public as $$
declare v_locked date;
begin
  select locked_through into v_locked from accounting_locks where company_id = p_company;
  if v_locked is not null and p_date <= v_locked then raise exception 'LOCKED: the books are locked up to %', v_locked; end if;
  perform sale_date_check(p_company, p_date);
end $$;
create or replace function money_journal(p_company uuid, p_date date, p_memo text, p_source text, p_id uuid, p_lines jsonb) returns uuid language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  r := journal_post(p_company, jsonb_build_object('date', p_date, 'memo', p_memo, 'source_type', p_source, 'source_id', p_id::text,
         'lines', (select jsonb_agg(x) from jsonb_array_elements(p_lines) x where coalesce((x ->> 'debit')::numeric, 0) + coalesce((x ->> 'credit')::numeric, 0) > 0)));
  return (r ->> 'id')::uuid;
end $$;
create or replace function money_acc(p_method text, p_bank text) returns text language plpgsql immutable as $$
begin
  if p_method is null or p_method not in ('cash', 'bank') then raise exception 'VALIDATION: cash or bank?'; end if;
  return case when p_method = 'cash' then 'cash' else coalesce(p_bank, '') end;
end $$;

-- ---------------------------------------------------------------- investment / withdrawal
create or replace function capital_post(p_company uuid, p jsonb, p_kind text, p_id uuid, p_n bigint, p_req uuid, p_seq int, p_date date) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_amt numeric; v_title text := left(btrim(coalesce(p ->> 'title', '')), 80); v_note text := left(coalesce(p ->> 'note', ''), 300); v_acc text; v_seq int := p_seq; v_no text; v_in boolean := p_kind = 'investment'; v_doc jsonb; v_e uuid; v_side text;
begin
  perform money_open(p_company, p_date);
  if v_title = '' then raise exception 'VALIDATION: enter the title'; end if;
  v_amt := product_num(p ->> 'amount', 'Amount', 2);
  if v_amt <= 0 then raise exception 'VALIDATION: enter the amount'; end if;
  v_acc := money_acc(p ->> 'method', p ->> 'bankId'); perform money_name(p_company, v_acc);
  if v_seq is null then select coalesce(max(seq), 0) + 1 into v_seq from capital_entries where company_id = p_company and kind = p_kind; end if;
  v_no := case when v_in then 'INV' else 'WDR' end || '-' || lpad(v_seq::text, greatest(4, length(v_seq::text)), '0');
  insert into capital_entries (id, company_id, request_id, seq, no, kind, title, note, method, bank_id, amount, doc_date, created_by)
  values (p_id, p_company, p_req, v_seq, v_no, p_kind, v_title, v_note, p ->> 'method', nullif(v_acc, 'cash'), v_amt, p_date, auth.uid())
  on conflict (id) do update set title = excluded.title, note = excluded.note, method = excluded.method, bank_id = excluded.bank_id, amount = excluded.amount, version = capital_entries.version + 1;
  perform money_move(p_company, v_acc, case when v_in then 'in' else 'out' end, v_amt, initcap(p_kind), v_title || ' — #' || v_no, v_note, p_kind || '-' || p_id, p_date, p_n);
  if not v_in then perform money_must_cover(p_company, v_acc); end if;
  v_doc := jsonb_build_object('id', p_id::text, 'serverRef', true, 'no', v_no, 'title', v_title, 'note', v_note, 'method', p ->> 'method', 'bankId', nullif(v_acc, 'cash'),
    'bankName', case when v_acc <> 'cash' then money_name(p_company, v_acc) end, 'amount', v_amt, 'date', p_date::text, 'createdAt', coalesce(p ->> 'createdAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
  perform cloud_cmd_put(p_company, p_kind || 's', p_id::text, v_doc, auth.uid(), p_n);
  v_side := case when v_acc = 'cash' then 'cash' else 'bank' end;
  v_e := money_journal(p_company, p_date, initcap(p_kind) || ' ' || v_no || ' - ' || v_title, p_kind, p_id, case when v_in
     then jsonb_build_array(jsonb_build_object('account', v_side, 'debit', v_amt, 'party', nullif(v_acc, 'cash')), jsonb_build_object('account', 'capital', 'credit', v_amt))
     else jsonb_build_array(jsonb_build_object('account', 'drawings', 'debit', v_amt), jsonb_build_object('account', v_side, 'credit', v_amt, 'party', nullif(v_acc, 'cash'))) end);
  update capital_entries set entry_id = v_e where id = p_id;
  return jsonb_build_object('id', p_id, 'no', v_no, 'entry', v_doc, 'chg', p_n);
end $$;
create or replace function capital_create(p_company uuid, p jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_kind text := p ->> 'kind'; v_n bigint; v_req uuid; old capital_entries%rowtype;
begin
  if v_kind is null or v_kind not in ('investment', 'withdrawal') then raise exception 'VALIDATION: investment or withdrawal?'; end if;
  v_n := cloud_cmd_begin(p_company, v_kind, 'add');
  begin v_req := (p ->> 'requestId')::uuid; exception when others then v_req := null; end;
  if v_req is null then raise exception 'VALIDATION: requestId is required'; end if;
  select * into old from capital_entries where company_id = p_company and request_id = v_req;
  if found then return jsonb_build_object('id', old.id, 'no', old.no, 'repeat', true); end if;
  perform accounting_ensure(p_company);
  return capital_post(p_company, p - 'createdAt', v_kind, gen_random_uuid(), v_n, v_req, null, company_today(p_company));
end $$;
-- edit (p_new given) or cancel (p_new null)
create or replace function capital_change(p_company uuid, p_id uuid, p_version int, p_reason text, p_new jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare h capital_entries%rowtype; v_n bigint; d jsonb; r jsonb; v_action text := case when p_new is null then 'cancel' else 'edit' end;
begin
  select * into h from capital_entries where company_id = p_company and id = p_id;
  v_n := cloud_cmd_begin(p_company, coalesce(h.kind, 'investment'), v_action);
  select * into h from capital_entries where company_id = p_company and id = p_id for update;
  if not found then raise exception 'NOT_FOUND: this entry does not exist'; end if;
  if h.status <> 'posted' then raise exception 'VALIDATION: this entry is already cancelled'; end if;
  if p_version is distinct from h.version then raise exception 'CONFLICT: someone else changed this entry. Open it again.'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'VALIDATION: write the reason'; end if;
  perform money_open(p_company, h.doc_date);
  select data into d from cloud_docs where company_id = p_company and coll = h.kind || 's' and id = p_id::text and not deleted;
  insert into money_versions (company_id, record_id, version, action, reason, doc, user_id) values (p_company, p_id, h.version, v_action, btrim(p_reason), coalesce(d, '{}'::jsonb), auth.uid());
  perform journal_reverse(p_company, h.entry_id);
  perform money_remove(p_company, h.kind || '-' || p_id, v_n);
  if p_new is null then
    if h.kind = 'investment' then perform money_must_cover(p_company, coalesce(h.bank_id, 'cash')); end if;
    perform cloud_cmd_del(p_company, h.kind || 's', p_id::text, auth.uid(), v_n);
    perform cloud_cmd_put(p_company, 'cancelled_' || h.kind || 's', p_id::text, coalesce(d, '{}'::jsonb) || jsonb_build_object('cancelled', true, 'cancelReason', btrim(p_reason)), auth.uid(), v_n);
    update capital_entries set status = 'cancelled', version = version + 1, entry_id = null where id = p_id;
    r := jsonb_build_object('id', p_id, 'status', 'cancelled', 'chg', v_n);
  else
    r := capital_post(p_company, p_new || jsonb_build_object('createdAt', d ->> 'createdAt'), h.kind, p_id, v_n, h.request_id, h.seq, h.doc_date);
    if h.kind = 'investment' then perform money_must_cover(p_company, coalesce(h.bank_id, 'cash')); end if;
  end if;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), h.kind || '.' || v_action, h.kind, p_id, jsonb_build_object('no', h.no, 'was', h.amount, 'reason', btrim(p_reason)));
  return r;
end $$;

-- ---------------------------------------------------------------- assets
create or replace function asset_doc(p_company uuid, p_id uuid, p_n bigint, p_extra jsonb default '{}') returns jsonb language plpgsql security definer set search_path = public as $$
declare a shop_assets%rowtype; d jsonb;
begin
  perform set_config('aryana.sale_cmd', 'on', true);
  select * into a from shop_assets where id = p_id and company_id = p_company;
  select data into d from cloud_docs where company_id = p_company and coll = 'assets' and id = p_id::text;
  d := coalesce(d, '{}'::jsonb) - 'saleOut' || jsonb_build_object('id', p_id::text, 'serverRef', true, 'no', a.no, 'title', a.title, 'note', a.note, 'method', a.method, 'bankId', a.bank_id,
        'bankName', case when a.bank_id is not null then (select data ->> 'name' from cloud_docs where company_id = p_company and coll = 'banks' and id = a.bank_id) end,
        'amount', a.cost, 'date', a.doc_date::text, 'createdAt', coalesce(d ->> 'createdAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')), 'status', case when a.status = 'sold' then 'sold' else 'active' end) || p_extra;
  perform cloud_cmd_put(p_company, 'assets', p_id::text, d, auth.uid(), p_n);
  return d;
end $$;
create or replace function asset_post(p_company uuid, p jsonb, p_id uuid, p_n bigint, p_req uuid, p_seq int, p_date date) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_amt numeric; v_title text := left(btrim(coalesce(p ->> 'title', '')), 80); v_note text := left(coalesce(p ->> 'note', ''), 300); v_acc text; v_seq int := p_seq; v_no text; v_e uuid;
begin
  perform money_open(p_company, p_date);
  if v_title = '' then raise exception 'VALIDATION: enter the asset name'; end if;
  v_amt := product_num(p ->> 'amount', 'Amount', 2);
  if v_amt <= 0 then raise exception 'VALIDATION: enter the amount'; end if;
  v_acc := money_acc(p ->> 'method', p ->> 'bankId'); perform money_name(p_company, v_acc);
  if v_seq is null then select coalesce(max(seq), 0) + 1 into v_seq from shop_assets where company_id = p_company; end if;
  v_no := 'AST-' || lpad(v_seq::text, greatest(4, length(v_seq::text)), '0');
  insert into shop_assets (id, company_id, request_id, seq, no, title, note, method, bank_id, cost, doc_date, created_by)
  values (p_id, p_company, p_req, v_seq, v_no, v_title, v_note, p ->> 'method', nullif(v_acc, 'cash'), v_amt, p_date, auth.uid())
  on conflict (id) do update set title = excluded.title, note = excluded.note, method = excluded.method, bank_id = excluded.bank_id, cost = excluded.cost, version = shop_assets.version + 1;
  perform money_move(p_company, v_acc, 'out', v_amt, 'Asset', v_title || ' — #' || v_no, v_note, 'asset-' || p_id, p_date, p_n);
  perform money_must_cover(p_company, v_acc);
  v_e := money_journal(p_company, p_date, 'Asset ' || v_no || ' - ' || v_title, 'asset', p_id, jsonb_build_array(jsonb_build_object('account', 'fixed_assets', 'debit', v_amt),
           jsonb_build_object('account', case when v_acc = 'cash' then 'cash' else 'bank' end, 'credit', v_amt, 'party', nullif(v_acc, 'cash'))));
  update shop_assets set entry_id = v_e where id = p_id;
  return jsonb_build_object('id', p_id, 'no', v_no, 'asset', asset_doc(p_company, p_id, p_n), 'chg', p_n);
end $$;
create or replace function asset_create(p_company uuid, p jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint; v_req uuid; old shop_assets%rowtype;
begin
  v_n := cloud_cmd_begin(p_company, 'assets', 'add');
  begin v_req := (p ->> 'requestId')::uuid; exception when others then v_req := null; end;
  if v_req is null then raise exception 'VALIDATION: requestId is required'; end if;
  select * into old from shop_assets where company_id = p_company and request_id = v_req;
  if found then return jsonb_build_object('id', old.id, 'no', old.no, 'repeat', true); end if;
  perform accounting_ensure(p_company);
  return asset_post(p_company, p, gen_random_uuid(), v_n, v_req, null, company_today(p_company));
end $$;
create or replace function asset_locked(p_company uuid, p_id uuid, p_version int, p_status text) returns shop_assets language plpgsql security definer set search_path = public as $$
declare a shop_assets%rowtype;
begin
  select * into a from shop_assets where company_id = p_company and id = p_id for update;
  if not found then raise exception 'NOT_FOUND: this asset does not exist'; end if;
  if a.status <> p_status then raise exception 'VALIDATION: this asset is %', a.status; end if;
  if p_version is distinct from a.version then raise exception 'CONFLICT: someone else changed this asset. Open it again.'; end if;
  return a;
end $$;
-- edit (p_new given) or cancel (p_new null) of an asset that is not sold
create or replace function asset_change(p_company uuid, p_id uuid, p_version int, p_reason text, p_new jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare a shop_assets%rowtype; v_n bigint; d jsonb; r jsonb; v_action text := case when p_new is null then 'cancel' else 'edit' end;
begin
  v_n := cloud_cmd_begin(p_company, 'assets', v_action);
  a := asset_locked(p_company, p_id, p_version, 'active');
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'VALIDATION: write the reason'; end if;
  perform money_open(p_company, a.doc_date);
  select data into d from cloud_docs where company_id = p_company and coll = 'assets' and id = p_id::text and not deleted;
  insert into money_versions (company_id, record_id, version, action, reason, doc, user_id) values (p_company, p_id, a.version, v_action, btrim(p_reason), coalesce(d, '{}'::jsonb), auth.uid());
  perform journal_reverse(p_company, a.entry_id);
  perform money_remove(p_company, 'asset-' || p_id, v_n);
  if p_new is null then
    perform cloud_cmd_del(p_company, 'assets', p_id::text, auth.uid(), v_n);
    perform cloud_cmd_put(p_company, 'cancelled_assets', p_id::text, coalesce(d, '{}'::jsonb) || jsonb_build_object('cancelled', true, 'cancelReason', btrim(p_reason)), auth.uid(), v_n);
    update shop_assets set status = 'cancelled', version = version + 1, entry_id = null where id = p_id;
    r := jsonb_build_object('id', p_id, 'status', 'cancelled', 'chg', v_n);
  else
    r := asset_post(p_company, p_new, p_id, v_n, a.request_id, a.seq, a.doc_date);
  end if;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'asset.' || v_action, 'asset', p_id, jsonb_build_object('no', a.no, 'was', a.cost, 'reason', btrim(p_reason)));
  return r;
end $$;
-- sell an asset: the difference to its book value is income or expense
create or replace function asset_sell(p_company uuid, p_id uuid, p_version int, p jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare a shop_assets%rowtype; v_n bigint; v_price numeric; v_acc text; v_date date := company_today(p_company); v_book numeric; v_e uuid;
begin
  v_n := cloud_cmd_begin(p_company, 'assets', 'edit');
  a := asset_locked(p_company, p_id, p_version, 'active');
  perform money_open(p_company, v_date);
  v_price := product_num(p ->> 'price', 'Sale price', 2);
  if v_price <= 0 then raise exception 'VALIDATION: enter the sale price'; end if;
  v_acc := money_acc(p ->> 'method', p ->> 'bankId'); perform money_name(p_company, v_acc);
  v_book := a.cost - a.accumulated_depreciation;
  perform money_move(p_company, v_acc, 'in', v_price, 'Asset Sale Out', a.title || ' — #' || a.no, left(coalesce(p ->> 'note', ''), 200), 'asset-saleout-' || p_id, v_date, v_n);
  v_e := money_journal(p_company, v_date, 'Asset sold ' || a.no || ' - ' || a.title, 'asset_sale', p_id, jsonb_build_array(
    jsonb_build_object('account', case when v_acc = 'cash' then 'cash' else 'bank' end, 'debit', v_price, 'party', nullif(v_acc, 'cash')),
    jsonb_build_object('account', 'expenses', 'debit', greatest(v_book - v_price, 0)),
    jsonb_build_object('account', 'fixed_assets', 'credit', v_book),
    jsonb_build_object('account', 'other_income', 'credit', greatest(v_price - v_book, 0))));
  update shop_assets set status = 'sold', version = version + 1, sale_price = v_price, sale_method = p ->> 'method', sale_bank = nullif(v_acc, 'cash'), sale_date = v_date, sale_entry_id = v_e where id = p_id;
  return jsonb_build_object('id', p_id, 'chg', v_n, 'asset', asset_doc(p_company, p_id, v_n, jsonb_build_object('saleOut', jsonb_build_object('price', v_price, 'method', p ->> 'method', 'bankId', nullif(v_acc, 'cash'),
    'date', v_date::text, 'note', left(coalesce(p ->> 'note', ''), 200), 'createdAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))));
end $$;
create or replace function asset_sale_cancel(p_company uuid, p_id uuid, p_version int, p_reason text) returns jsonb language plpgsql security definer set search_path = public as $$
declare a shop_assets%rowtype; v_n bigint; d jsonb;
begin
  v_n := cloud_cmd_begin(p_company, 'assets', 'cancel');
  a := asset_locked(p_company, p_id, p_version, 'sold');
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'VALIDATION: write the reason'; end if;
  perform money_open(p_company, a.sale_date);
  if coalesce((select settings -> 'payOpts' ->> 'sameDay' from companies where id = p_company), 'true') <> 'false' and a.sale_date <> company_today(p_company) then
    raise exception 'VALIDATION: the sale can be cancelled only on the day it was made';
  end if;
  select data into d from cloud_docs where company_id = p_company and coll = 'assets' and id = p_id::text;
  insert into money_versions (company_id, record_id, version, action, reason, doc, user_id) values (p_company, p_id, a.version, 'sale_cancel', btrim(p_reason), d, auth.uid());
  perform journal_reverse(p_company, a.sale_entry_id);
  perform money_remove(p_company, 'asset-saleout-' || p_id, v_n);
  perform money_must_cover(p_company, coalesce(a.sale_bank, 'cash'));
  update shop_assets set status = 'active', version = version + 1, sale_price = null, sale_method = null, sale_bank = null, sale_date = null, sale_entry_id = null where id = p_id;
  return jsonb_build_object('id', p_id, 'status', 'active', 'chg', v_n, 'asset', asset_doc(p_company, p_id, v_n));
end $$;

create or replace function bill_version(p_company uuid, p_id uuid) returns int language plpgsql stable security definer set search_path = public as $$
begin
  perform cmd_member(p_company);
  return coalesce((select version from sales where company_id = p_company and id = p_id), (select version from purchases where company_id = p_company and id = p_id),
                  (select version from sale_returns where company_id = p_company and id = p_id), (select version from purchase_returns where company_id = p_company and id = p_id),
                  (select version from party_payments where company_id = p_company and id = p_id), (select version from shop_expenses where company_id = p_company and id = p_id),
                  (select version from capital_entries where company_id = p_company and id = p_id), (select version from shop_assets where company_id = p_company and id = p_id));
end $$;

revoke all on function money_open(uuid, date), money_journal(uuid, date, text, text, uuid, jsonb), money_acc(text, text), capital_post(uuid, jsonb, text, uuid, bigint, uuid, int, date),
  asset_doc(uuid, uuid, bigint, jsonb), asset_post(uuid, jsonb, uuid, bigint, uuid, int, date), asset_locked(uuid, uuid, int, text) from public, anon, authenticated;
revoke all on function capital_create(uuid, jsonb), capital_change(uuid, uuid, int, text, jsonb), asset_create(uuid, jsonb), asset_change(uuid, uuid, int, text, jsonb), asset_sell(uuid, uuid, int, jsonb), asset_sale_cancel(uuid, uuid, int, text) from public, anon;
grant execute on function capital_create(uuid, jsonb), capital_change(uuid, uuid, int, text, jsonb), asset_create(uuid, jsonb), asset_change(uuid, uuid, int, text, jsonb), asset_sell(uuid, uuid, int, jsonb), asset_sale_cancel(uuid, uuid, int, text) to authenticated;
