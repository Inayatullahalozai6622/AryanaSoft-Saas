-- 0041: EXPENSES, money transfers (cash <-> bank, bank -> bank), opening balances, journal (step 10a).
-- Cash and banks may not go below zero through these commands. Also renames the payments' internal ref. Needs 0040.
do $$ begin if to_regclass('party_payments') is null then raise exception 'RUN MIGRATION 0040 FIRST'; end if; end $$;

-- payments used ref "pay-…", which the old Banks screen reads as its own cash/bank entry (and offers to reverse it)
do $$ declare d text; f text; r record; begin
  foreach f in array array['payment_post(uuid,jsonb,jsonb)', 'payment_unpost(uuid,uuid,bigint)'] loop
    d := pg_get_functiondef(f::regprocedure);
    if position('''pay-''' in d) > 0 then execute replace(d, '''pay-''', '''ppay-'''); end if;
  end loop;
  for r in select company_id, coll, id, data from cloud_docs where not deleted and coll in ('cashbook', 'bank_transactions') and data ->> 'ref' ~ '^pay-[0-9a-f]{8}-' loop
    perform cloud_cmd_put(r.company_id, r.coll, r.id, r.data || jsonb_build_object('ref', 'p' || (r.data ->> 'ref')), null, partner_clock(r.company_id));
  end loop;
end $$;

create table if not exists expense_cats (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references companies(id) on delete cascade,
  name text not null check (length(name) between 1 and 60), created_at timestamptz not null default now());
create unique index if not exists expense_cats_name on expense_cats (company_id, party_norm(name));
create table if not exists shop_expenses (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references companies(id) on delete cascade,
  request_id uuid not null, seq int not null, no text not null,
  title text not null, note text not null default '', vendor text not null default '', ref_text text not null default '',
  method text not null check (method in ('cash', 'bank')), bank_id text, amount numeric(18,2) not null check (amount > 0),
  doc_date date not null, status text not null default 'posted' check (status in ('posted', 'cancelled')), version int not null default 1,
  entry_id uuid, cancel_reason text, created_at timestamptz not null default now(), created_by uuid,
  unique (company_id, request_id), unique (company_id, seq), unique (company_id, id));
create index if not exists shop_expenses_by_date on shop_expenses (company_id, doc_date desc);
create table if not exists expense_versions (
  company_id uuid not null, expense_id uuid not null, version int not null, action text not null, reason text not null, doc jsonb not null, user_id uuid, at timestamptz not null default now(),
  primary key (company_id, expense_id, version), foreign key (company_id, expense_id) references shop_expenses (company_id, id) on delete cascade);
create table if not exists money_transfers (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references companies(id) on delete cascade,
  request_id uuid not null, seq int not null, no text not null,
  from_acc text not null, to_acc text not null, amount numeric(18,2) not null check (amount > 0), note text not null default '',
  doc_date date not null, status text not null default 'posted' check (status in ('posted', 'cancelled')), version int not null default 1,
  entry_id uuid, cancel_reason text, created_at timestamptz not null default now(), created_by uuid,
  unique (company_id, request_id), unique (company_id, seq), unique (company_id, id));
do $$ declare t text; begin
  foreach t in array array['expense_cats', 'shop_expenses', 'expense_versions', 'money_transfers'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists read_own_company on %I', t);
    execute format('create policy read_own_company on %I for select using (is_member(company_id))', t);
    execute format('revoke all on %I from anon', t);
    execute format('revoke insert, update, delete, truncate on %I from authenticated', t);
  end loop;
end $$;

-- server rows in cash book / bank / expenses change only through the commands
create or replace function money_doc_guard() returns trigger language plpgsql set search_path = public as $$
begin
  if coalesce(current_setting('aryana.sale_cmd', true), '') = 'on' then return new; end if;
  if old.coll not in ('cashbook', 'bank_transactions', 'expenses', 'expense_categories') or old.deleted or coalesce(old.data ->> 'serverRef', '') <> 'true' then return new; end if;
  if new.deleted or new.data is distinct from old.data then raise exception 'SERVER_BILL: this entry can only be changed from its own screen'; end if;
  return new;
end $$;
drop trigger if exists money_doc_guard on cloud_docs;
create trigger money_doc_guard before update on cloud_docs for each row execute function money_doc_guard();

create or replace function money_have(p_company uuid, p_acc text) returns numeric language sql stable security definer set search_path = public as $$
  select case when p_acc = 'cash' then
      (select coalesce(sum(case when data ->> 'type' = 'in' then 1 else -1 end * coalesce(cloud_jnum(data -> 'amount'), 0)), 0)::numeric from cloud_docs where company_id = p_company and coll = 'cashbook' and not deleted)
    else (select coalesce(cloud_jnum(data -> 'balance'), 0)::numeric from cloud_docs where company_id = p_company and coll = 'banks' and id = p_acc and not deleted) end;
$$;
create or replace function money_name(p_company uuid, p_acc text) returns text language plpgsql stable security definer set search_path = public as $$
declare v text;
begin
  if p_acc = 'cash' then return 'Cash'; end if;
  select data ->> 'name' into v from cloud_docs where company_id = p_company and coll = 'banks' and id = p_acc and not deleted;
  if v is null then raise exception 'VALIDATION: choose the bank'; end if;
  return v;
end $$;
-- one row in the cash book or a bank, with the bank's balance
create or replace function money_move(p_company uuid, p_acc text, p_type text, p_amount numeric, p_what text, p_detail text, p_note text, p_ref text, p_date date, p_n bigint) returns void
language plpgsql security definer set search_path = public as $$
declare v_id text := gen_random_uuid()::text; v_doc jsonb;
begin
  v_doc := jsonb_build_object('id', v_id, 'type', p_type, 'amount', p_amount, 'transaction', p_what, 'detail', p_detail, 'note', p_note, 'ref', p_ref, 'serverRef', true,
             'date', p_date::text, 'createdAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  if p_acc = 'cash' then perform cloud_cmd_put(p_company, 'cashbook', v_id, v_doc, auth.uid(), p_n);
  else
    perform cloud_cmd_put(p_company, 'bank_transactions', v_id, v_doc || jsonb_build_object('bankId', p_acc), auth.uid(), p_n);
    perform sale_bank_add(p_company, p_acc, case when p_type = 'in' then p_amount else -p_amount end, p_n);
  end if;
end $$;
create or replace function money_remove(p_company uuid, p_ref text, p_n bigint) returns void language plpgsql security definer set search_path = public as $$
declare d record;
begin
  perform set_config('aryana.sale_cmd', 'on', true);
  for d in select coll, id, data from cloud_docs where company_id = p_company and not deleted and coll in ('cashbook', 'bank_transactions') and data ->> 'ref' = p_ref loop
    if d.coll = 'bank_transactions' then perform sale_bank_add(p_company, d.data ->> 'bankId', case when d.data ->> 'type' = 'in' then -1 else 1 end * coalesce(cloud_jnum(d.data -> 'amount'), 0)::numeric, p_n); end if;
    perform cloud_cmd_del(p_company, d.coll, d.id, auth.uid(), p_n);
  end loop;
end $$;
create or replace function money_must_cover(p_company uuid, p_acc text) returns void language plpgsql security definer set search_path = public as $$
declare v numeric := money_have(p_company, p_acc);
begin
  if v < 0 then raise exception 'FUNDS: not enough money in % (short by %)', money_name(p_company, p_acc), round(-v, 2); end if;
end $$;

-- a bank's opening balance is owner capital in the journal (posted when the bank is made, reversed when it is removed)
create or replace function bank_opening_journal() returns trigger language plpgsql security definer set search_path = public as $$
declare v_amt numeric; v_in boolean; v_e uuid;
begin
  if new.coll <> 'bank_transactions' or coalesce(new.data ->> 'ref', '') <> 'opening' then return new; end if;
  v_amt := coalesce(cloud_jnum(new.data -> 'amount'), 0)::numeric; v_in := new.data ->> 'type' = 'in';
  select id into v_e from journal_entries e where company_id = new.company_id and source_type = 'bank_opening' and source_id = new.id
     and not exists (select 1 from journal_entries r where r.company_id = e.company_id and r.reverses_id = e.id) limit 1;
  if new.deleted then
    if v_e is not null then perform journal_reverse(new.company_id, v_e); end if;
  elsif v_e is null and v_amt > 0 then
    perform accounting_ensure(new.company_id);
    perform journal_post(new.company_id, jsonb_build_object('date', coalesce(new.data ->> 'date', company_today(new.company_id)::text), 'memo', 'Bank opening balance', 'source_type', 'bank_opening', 'source_id', new.id,
      'lines', case when v_in then jsonb_build_array(jsonb_build_object('account', 'bank', 'debit', v_amt, 'party', new.data ->> 'bankId'), jsonb_build_object('account', 'capital', 'credit', v_amt))
                    else jsonb_build_array(jsonb_build_object('account', 'capital', 'debit', v_amt), jsonb_build_object('account', 'bank', 'credit', v_amt, 'party', new.data ->> 'bankId')) end));
  end if;
  return new;
end $$;
drop trigger if exists bank_opening_journal on cloud_docs;
create trigger bank_opening_journal after insert or update on cloud_docs for each row execute function bank_opening_journal();
update cloud_docs set data = data where coll = 'bank_transactions' and not deleted and data ->> 'ref' = 'opening';   -- books the openings that already exist

-- ---------------------------------------------------------------- expenses
create or replace function expense_category_save(p_company uuid, p_name text) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint; v_name text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g'); v_id uuid;
begin
  v_n := cloud_cmd_begin(p_company, 'expenses', 'add');
  if v_name = '' or length(v_name) > 60 then raise exception 'VALIDATION: enter a category name'; end if;
  if exists (select 1 from expense_cats where company_id = p_company and party_norm(name) = party_norm(v_name)) then raise exception 'DUPLICATE: this category already exists'; end if;
  insert into expense_cats (company_id, name) values (p_company, v_name) returning id into v_id;
  perform cloud_cmd_put(p_company, 'expense_categories', v_id::text, jsonb_build_object('id', v_id, 'title', v_name, 'serverRef', true, 'createdAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')), auth.uid(), v_n);
  return jsonb_build_object('id', v_id, 'chg', v_n);
end $$;
create or replace function expense_category_remove(p_company uuid, p_id text) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint;
begin
  v_n := cloud_cmd_begin(p_company, 'expenses', 'edit');
  perform set_config('aryana.sale_cmd', 'on', true);
  delete from expense_cats where company_id = p_company and id::text = p_id;
  perform cloud_cmd_del(p_company, 'expense_categories', p_id, auth.uid(), v_n);
  return jsonb_build_object('removed', p_id, 'chg', v_n);
end $$;

create or replace function expense_post(p_company uuid, p_exp jsonb, p_id uuid, p_n bigint, p_req uuid, p_seq int, p_date date) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_amt numeric; v_title text := left(btrim(coalesce(p_exp ->> 'title', '')), 80); v_method text := coalesce(p_exp ->> 'method', 'cash'); v_acc text; v_seq int := p_seq; v_no text; v_note text := left(coalesce(p_exp ->> 'note', ''), 300);
  v_vendor text := left(btrim(coalesce(p_exp ->> 'vendor', '')), 80); v_reftext text := left(btrim(coalesce(p_exp ->> 'refText', '')), 60); v_locked date; v_doc jsonb; v_entry jsonb; v_created text;
begin
  select locked_through into v_locked from accounting_locks where company_id = p_company;
  if v_locked is not null and p_date <= v_locked then raise exception 'LOCKED: the books are locked up to %', v_locked; end if;
  if v_title = '' then raise exception 'VALIDATION: enter the expense title'; end if;
  v_amt := product_num(p_exp ->> 'amount', 'Amount', 2);
  if v_amt <= 0 then raise exception 'VALIDATION: enter the amount'; end if;
  if v_method not in ('cash', 'bank') then raise exception 'VALIDATION: cash or bank?'; end if;
  v_acc := case when v_method = 'cash' then 'cash' else p_exp ->> 'bankId' end;
  perform money_name(p_company, coalesce(v_acc, ''));
  if v_seq is null then select coalesce(max(seq), 0) + 1 into v_seq from shop_expenses where company_id = p_company; end if;
  v_no := 'EXP-' || lpad(v_seq::text, greatest(4, length(v_seq::text)), '0');
  insert into shop_expenses (id, company_id, request_id, seq, no, title, note, vendor, ref_text, method, bank_id, amount, doc_date, created_by)
  values (p_id, p_company, p_req, v_seq, v_no, v_title, v_note, v_vendor, v_reftext, v_method, case when v_method = 'bank' then v_acc end, v_amt, p_date, auth.uid())
  on conflict (id) do update set title = excluded.title, note = excluded.note, vendor = excluded.vendor, ref_text = excluded.ref_text, method = excluded.method, bank_id = excluded.bank_id,
    amount = excluded.amount, version = shop_expenses.version + 1;
  perform money_move(p_company, v_acc, 'out', v_amt, 'Expense', v_title || ' — #' || v_no, v_note, 'expense-' || p_id, p_date, p_n);
  perform money_must_cover(p_company, v_acc);
  v_created := coalesce(p_exp ->> 'createdAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  v_doc := jsonb_build_object('id', p_id::text, 'serverRef', true, 'no', v_no, 'title', v_title, 'note', v_note, 'method', v_method, 'bankId', case when v_method = 'bank' then v_acc end,
    'bankName', case when v_method = 'bank' then money_name(p_company, v_acc) end, 'amount', v_amt, 'vendor', v_vendor, 'refText', v_reftext, 'date', p_date::text, 'createdAt', v_created);
  perform cloud_cmd_put(p_company, 'expenses', p_id::text, v_doc, auth.uid(), p_n);
  v_entry := journal_post(p_company, jsonb_build_object('date', p_date, 'memo', 'Expense ' || v_no || ' - ' || v_title, 'source_type', 'expense', 'source_id', p_id::text,
    'lines', jsonb_build_array(jsonb_build_object('account', 'expenses', 'debit', v_amt), jsonb_build_object('account', case when v_method = 'cash' then 'cash' else 'bank' end, 'credit', v_amt, 'party', case when v_method = 'bank' then v_acc end))));
  update shop_expenses set entry_id = (v_entry ->> 'id')::uuid where id = p_id;
  return jsonb_build_object('id', p_id, 'no', v_no, 'expense', v_doc, 'chg', p_n);
end $$;

create or replace function expense_create(p_company uuid, p_exp jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint; v_req uuid; old shop_expenses%rowtype;
begin
  v_n := cloud_cmd_begin(p_company, 'expenses', 'add');
  begin v_req := (p_exp ->> 'requestId')::uuid; exception when others then v_req := null; end;
  if v_req is null then raise exception 'VALIDATION: requestId is required'; end if;
  select * into old from shop_expenses where company_id = p_company and request_id = v_req;
  if found then return jsonb_build_object('id', old.id, 'no', old.no, 'repeat', true); end if;
  perform accounting_ensure(p_company);
  perform sale_date_check(p_company, company_today(p_company));
  return expense_post(p_company, p_exp - 'createdAt', gen_random_uuid(), v_n, v_req, null, company_today(p_company));
end $$;

create or replace function expense_change(p_company uuid, p_id uuid, p_version int, p_reason text, p_action text, p_n bigint) returns shop_expenses language plpgsql security definer set search_path = public as $$
declare h shop_expenses%rowtype; v_locked date; d jsonb;
begin
  select * into h from shop_expenses where company_id = p_company and id = p_id for update;
  if not found then raise exception 'NOT_FOUND: this expense does not exist'; end if;
  if h.status <> 'posted' then raise exception 'VALIDATION: this expense is already cancelled'; end if;
  if p_version is distinct from h.version then raise exception 'CONFLICT: someone else changed this expense. Open it again.'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'VALIDATION: write the reason'; end if;
  select locked_through into v_locked from accounting_locks where company_id = p_company;
  if v_locked is not null and h.doc_date <= v_locked then raise exception 'LOCKED: the books are locked up to %', v_locked; end if;
  perform sale_date_check(p_company, h.doc_date);
  select data into d from cloud_docs where company_id = p_company and coll = 'expenses' and id = p_id::text and not deleted;
  insert into expense_versions (company_id, expense_id, version, action, reason, doc, user_id) values (p_company, p_id, h.version, p_action, btrim(p_reason), coalesce(d, '{}'::jsonb), auth.uid());
  if h.entry_id is not null then perform journal_reverse(p_company, h.entry_id); end if;
  perform money_remove(p_company, 'expense-' || p_id, p_n);
  return h;
end $$;
create or replace function expense_update(p_company uuid, p_id uuid, p_exp jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint; h shop_expenses%rowtype; v_ver int; v_created text; r jsonb;
begin
  v_n := cloud_cmd_begin(p_company, 'expenses', 'edit');
  begin v_ver := (p_exp ->> 'version')::int; exception when others then v_ver := null; end;
  select data ->> 'createdAt' into v_created from cloud_docs where company_id = p_company and coll = 'expenses' and id = p_id::text;
  h := expense_change(p_company, p_id, v_ver, p_exp ->> 'editReason', 'edit', v_n);
  r := expense_post(p_company, p_exp || jsonb_build_object('createdAt', v_created), p_id, v_n, h.request_id, h.seq, h.doc_date);
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'expense.edit', 'expense', p_id, jsonb_build_object('no', h.no, 'was', h.amount, 'reason', btrim(p_exp ->> 'editReason')));
  return r || jsonb_build_object('version', h.version + 1);
end $$;
create or replace function expense_cancel(p_company uuid, p_id uuid, p_version int, p_reason text) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint; h shop_expenses%rowtype; d jsonb;
begin
  v_n := cloud_cmd_begin(p_company, 'expenses', 'cancel');
  select data into d from cloud_docs where company_id = p_company and coll = 'expenses' and id = p_id::text and not deleted;
  h := expense_change(p_company, p_id, p_version, p_reason, 'cancel', v_n);
  perform cloud_cmd_del(p_company, 'expenses', p_id::text, auth.uid(), v_n);
  perform cloud_cmd_put(p_company, 'cancelled_expenses', p_id::text, coalesce(d, '{}'::jsonb) || jsonb_build_object('cancelled', true, 'cancelReason', btrim(p_reason), 'cancelledAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')), auth.uid(), v_n);
  update shop_expenses set status = 'cancelled', cancel_reason = btrim(p_reason), version = version + 1, entry_id = null where id = p_id;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'expense.cancel', 'expense', p_id, jsonb_build_object('no', h.no, 'amount', h.amount, 'reason', btrim(p_reason)));
  return jsonb_build_object('id', p_id, 'status', 'cancelled', 'chg', v_n);
end $$;

-- ---------------------------------------------------------------- transfers and cash opening
create or replace function transfer_create(p_company uuid, p_t jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint; v_req uuid; old money_transfers%rowtype; v_id uuid := gen_random_uuid(); v_from text := p_t ->> 'from'; v_to text := p_t ->> 'to'; v_amt numeric; v_seq int; v_no text; v_date date := company_today(p_company);
  v_fn text; v_tn text; v_ref text; v_what text; v_note text := left(coalesce(p_t ->> 'note', ''), 200); v_entry jsonb; v_locked date;
begin
  v_n := cloud_cmd_begin(p_company, 'banks', 'add');
  begin v_req := (p_t ->> 'requestId')::uuid; exception when others then v_req := null; end;
  if v_req is null then raise exception 'VALIDATION: requestId is required'; end if;
  select * into old from money_transfers where company_id = p_company and request_id = v_req;
  if found then return jsonb_build_object('id', old.id, 'no', old.no, 'repeat', true); end if;
  select locked_through into v_locked from accounting_locks where company_id = p_company;
  if v_locked is not null and v_date <= v_locked then raise exception 'LOCKED: the books are locked up to %', v_locked; end if;
  perform accounting_ensure(p_company); perform sale_date_check(p_company, v_date);
  v_amt := product_num(p_t ->> 'amount', 'Amount', 2);
  if v_amt <= 0 then raise exception 'VALIDATION: enter the amount'; end if;
  if v_from is null or v_to is null or v_from = v_to then raise exception 'VALIDATION: choose two different accounts'; end if;
  v_fn := money_name(p_company, v_from); v_tn := money_name(p_company, v_to);
  select coalesce(max(seq), 0) + 1 into v_seq from money_transfers where company_id = p_company;
  v_no := 'TRF-' || lpad(v_seq::text, greatest(4, length(v_seq::text)), '0');
  v_ref := case when 'cash' in (v_from, v_to) then 'pay-xfer-' else 'b2b-' end || v_id;
  v_what := case when v_from = 'cash' then 'Cash Deposit' when v_to = 'cash' then 'Cash Withdrawal' else 'Bank Transfer' end;
  insert into money_transfers (id, company_id, request_id, seq, no, from_acc, to_acc, amount, note, doc_date, created_by) values (v_id, p_company, v_req, v_seq, v_no, v_from, v_to, v_amt, v_note, v_date, auth.uid());
  perform money_move(p_company, v_from, 'out', v_amt, v_what, 'To ' || v_tn || ' — #' || v_no, v_note, v_ref, v_date, v_n);
  perform money_move(p_company, v_to, 'in', v_amt, v_what, 'From ' || v_fn || ' — #' || v_no, v_note, v_ref, v_date, v_n);
  perform money_must_cover(p_company, v_from);
  v_entry := journal_post(p_company, jsonb_build_object('date', v_date, 'memo', v_what || ' ' || v_no, 'source_type', 'transfer', 'source_id', v_id::text, 'lines', jsonb_build_array(
    jsonb_build_object('account', case when v_to = 'cash' then 'cash' else 'bank' end, 'debit', v_amt, 'party', nullif(v_to, 'cash')),
    jsonb_build_object('account', case when v_from = 'cash' then 'cash' else 'bank' end, 'credit', v_amt, 'party', nullif(v_from, 'cash')))));
  update money_transfers set entry_id = (v_entry ->> 'id')::uuid where id = v_id;
  return jsonb_build_object('id', v_id, 'no', v_no, 'chg', v_n);
end $$;
create or replace function transfer_cancel(p_company uuid, p_id uuid, p_reason text) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint; h money_transfers%rowtype; v_locked date;
begin
  v_n := cloud_cmd_begin(p_company, 'banks', 'cancel');
  select * into h from money_transfers where company_id = p_company and id = p_id for update;
  if not found then raise exception 'NOT_FOUND: this transfer does not exist'; end if;
  if h.status <> 'posted' then raise exception 'VALIDATION: this transfer is already cancelled'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'VALIDATION: write the reason'; end if;
  select locked_through into v_locked from accounting_locks where company_id = p_company;
  if v_locked is not null and h.doc_date <= v_locked then raise exception 'LOCKED: the books are locked up to %', v_locked; end if;
  perform sale_date_check(p_company, h.doc_date);
  perform journal_reverse(p_company, h.entry_id);
  perform money_remove(p_company, case when 'cash' in (h.from_acc, h.to_acc) then 'pay-xfer-' else 'b2b-' end || p_id, v_n);
  perform money_must_cover(p_company, h.to_acc);
  update money_transfers set status = 'cancelled', cancel_reason = btrim(p_reason), version = version + 1, entry_id = null where id = p_id;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'transfer.cancel', 'transfer', p_id, jsonb_build_object('no', h.no, 'amount', h.amount, 'reason', btrim(p_reason)));
  return jsonb_build_object('id', p_id, 'status', 'cancelled', 'chg', v_n);
end $$;
-- the cash the shop starts with (owner only; saving again replaces it; 0 removes it)
create or replace function cash_opening_set(p_company uuid, p_amount text) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint; v_amt numeric; v_e uuid; v_date date := company_today(p_company);
begin
  v_n := cloud_cmd_begin(p_company, 'banks', 'edit');
  if cmd_member(p_company) <> 'owner' then raise exception 'NOT_ALLOWED: only the owner can set the opening cash' using errcode = '42501'; end if;
  v_amt := product_num(p_amount, 'Opening cash', 2);
  perform accounting_ensure(p_company); perform sale_date_check(p_company, v_date);
  select id into v_e from journal_entries e where company_id = p_company and source_type = 'cash_opening' and not exists (select 1 from journal_entries r where r.company_id = e.company_id and r.reverses_id = e.id) limit 1;
  if v_e is not null then perform journal_reverse(p_company, v_e); end if;
  perform money_remove(p_company, 'opening-cash', v_n);
  if v_amt > 0 then
    perform money_move(p_company, 'cash', 'in', v_amt, 'Opening Balance', 'Opening cash', '', 'opening-cash', v_date, v_n);
    perform journal_post(p_company, jsonb_build_object('date', v_date, 'memo', 'Opening cash', 'source_type', 'cash_opening', 'lines', jsonb_build_array(jsonb_build_object('account', 'cash', 'debit', v_amt), jsonb_build_object('account', 'capital', 'credit', v_amt))));
  end if;
  perform money_must_cover(p_company, 'cash');
  return jsonb_build_object('amount', v_amt, 'chg', v_n);
end $$;

create or replace function bill_version(p_company uuid, p_id uuid) returns int language plpgsql stable security definer set search_path = public as $$
begin
  perform cmd_member(p_company);
  return coalesce((select version from sales where company_id = p_company and id = p_id), (select version from purchases where company_id = p_company and id = p_id),
                  (select version from sale_returns where company_id = p_company and id = p_id), (select version from purchase_returns where company_id = p_company and id = p_id),
                  (select version from party_payments where company_id = p_company and id = p_id), (select version from shop_expenses where company_id = p_company and id = p_id));
end $$;

revoke all on function money_have(uuid, text), money_name(uuid, text), money_move(uuid, text, text, numeric, text, text, text, text, date, bigint), money_remove(uuid, text, bigint), money_must_cover(uuid, text),
  bank_opening_journal(), expense_post(uuid, jsonb, uuid, bigint, uuid, int, date), expense_change(uuid, uuid, int, text, text, bigint) from public, anon, authenticated;
revoke all on function expense_category_save(uuid, text), expense_category_remove(uuid, text), expense_create(uuid, jsonb), expense_update(uuid, uuid, jsonb), expense_cancel(uuid, uuid, int, text),
  transfer_create(uuid, jsonb), transfer_cancel(uuid, uuid, text), cash_opening_set(uuid, text) from public, anon;
grant execute on function expense_category_save(uuid, text), expense_category_remove(uuid, text), expense_create(uuid, jsonb), expense_update(uuid, uuid, jsonb), expense_cancel(uuid, uuid, int, text),
  transfer_create(uuid, jsonb), transfer_cancel(uuid, uuid, text), cash_opening_set(uuid, text) to authenticated;
