-- =====================================================================
-- 0017: ACCOUNTING CORE (double-entry books)  -  step 1 of the new database design
--  What:   a chart of accounts per company, and journal entries (a header + two or more lines). Every entry must balance (total debit = total credit),
--          this is enforced by the DATABASE itself (a deferred trigger), not only by the code that posts.
--  Rules:  money is NUMERIC(18,2), at most 2 decimals, never floating;
--          a posted entry can never be changed or deleted - a mistake is fixed by a reversal entry (journal_reverse), so the history stays complete;
--          each posting can carry an idempotency key, so a double click or a retry after a bad network never posts twice;
--          a company can lock its books up to a date (accounting_lock_period); nothing can be posted on or before that date.
--  Who:    journal_post / journal_reverse are for the server's own commands (bill, payment, expense ...) and are NOT open to the browser.
--          The browser can only read (members) and ask for the trial balance (owner / manager / accountant).
--  Not yet used by any screen: bills, payments etc. will post here in the next steps. Nothing existing changes.
--  Needs:  0012 (doc_counters).
-- =====================================================================
do $$ begin
  if to_regclass('doc_counters') is null then
    raise exception 'RUN MIGRATION 0012 FIRST (20261212000012_doc_numbers.sql), then run this file again';
  end if;
end $$;

-- ---------------------------------------------------------------- chart of accounts
create table if not exists accounts (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies(id) on delete cascade,
  code        text not null,
  name        text not null,
  type        text not null check (type in ('asset', 'liability', 'equity', 'income', 'expense')),
  system_key  text,                                   -- the server finds its own accounts by this (cash, receivable, payable, stock ...)
  parent_id   uuid references accounts(id),
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (company_id, code),
  unique (company_id, id)
);
create unique index if not exists accounts_system_key on accounts (company_id, system_key) where system_key is not null;
create unique index if not exists accounts_name_unique on accounts (company_id, lower(btrim(name)));

-- Default chart. Banks, items, customers and suppliers are NOT accounts: they are tracked through the party / reference on each line.
create or replace function accounting_ensure(p_company uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from accounts where company_id = p_company and system_key = 'cash') then return; end if;
  insert into accounts (company_id, code, name, type, system_key) values
    (p_company, '1000', 'Cash in Hand',                    'asset',     'cash'),
    (p_company, '1010', 'Bank Accounts',                   'asset',     'bank'),
    (p_company, '1100', 'Accounts Receivable (Customers)', 'asset',     'receivable'),
    (p_company, '1200', 'Stock (Inventory)',               'asset',     'stock'),
    (p_company, '1300', 'Fixed Assets',                    'asset',     'fixed_assets'),
    (p_company, '1400', 'Staff Advances',                  'asset',     'staff_advances'),
    (p_company, '1500', 'Investments',                     'asset',     'investments'),
    (p_company, '2000', 'Accounts Payable (Suppliers)',    'liability', 'payable'),
    (p_company, '3000', 'Owner Capital',                   'equity',    'capital'),
    (p_company, '3100', 'Owner Drawings',                  'equity',    'drawings'),
    (p_company, '3200', 'Retained Earnings',               'equity',    'retained_earnings'),
    (p_company, '4000', 'Sales',                           'income',    'sales'),
    (p_company, '4100', 'Sales Returns',                   'income',    'sales_returns'),
    (p_company, '4200', 'Purchase Discount Received',      'income',    'purchase_discount'),
    (p_company, '4300', 'Other Income',                    'income',    'other_income'),
    (p_company, '5000', 'Cost of Goods Sold',              'expense',   'cogs'),
    (p_company, '5100', 'Sales Discount Given',            'expense',   'sales_discount'),
    (p_company, '5200', 'General Expenses',                'expense',   'expenses'),
    (p_company, '5300', 'Salaries',                        'expense',   'salaries'),
    (p_company, '5400', 'Stock Loss and Damage',           'expense',   'stock_loss')
  on conflict do nothing;
end $$;

create or replace function accounting_seed_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
begin perform accounting_ensure(new.id); return new; end $$;
drop trigger if exists companies_seed_accounts on companies;
create trigger companies_seed_accounts after insert on companies for each row execute function accounting_seed_trigger();

-- ---------------------------------------------------------------- journal
create table if not exists journal_entries (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null references companies(id) on delete cascade,
  entry_no         bigint not null,
  entry_date       date not null,
  memo             text,
  source_type      text not null default 'manual',    -- purchase_bill, sale_bill, payment, expense, manual ...
  source_id        text,                               -- the id of the document that made this entry
  reverses_id      uuid references journal_entries(id),
  idempotency_key  text,
  created_by       uuid,
  created_at       timestamptz not null default now(),
  unique (company_id, entry_no),
  unique (company_id, idempotency_key),
  unique (company_id, id),
  unique (reverses_id)                                  -- an entry can be reversed only once
);
create index if not exists journal_entries_date on journal_entries (company_id, entry_date);
create index if not exists journal_entries_source on journal_entries (company_id, source_type, source_id);

create table if not exists journal_lines (
  id          bigint generated always as identity primary key,
  company_id  uuid not null references companies(id) on delete cascade,
  entry_id    uuid not null,
  line_no     int not null,
  account_id  uuid not null,
  entry_date  date not null,                            -- copied from the entry (entries never change), so reports need no join for dates
  debit       numeric(18,2) not null default 0 check (debit >= 0),
  credit      numeric(18,2) not null default 0 check (credit >= 0),
  party_ref   text,                                     -- customer / supplier / bank / item reference, for sub-ledgers
  memo        text,
  check ((debit > 0) <> (credit > 0)),                  -- exactly one side, and not zero
  unique (entry_id, line_no),
  foreign key (company_id, entry_id)   references journal_entries (company_id, id) on delete cascade,
  foreign key (company_id, account_id) references accounts (company_id, id)
);
create index if not exists journal_lines_account on journal_lines (company_id, account_id, entry_date);
create index if not exists journal_lines_entry   on journal_lines (entry_id);
create index if not exists journal_lines_party   on journal_lines (company_id, party_ref, entry_date) where party_ref is not null;

create table if not exists accounting_locks (
  company_id     uuid primary key references companies(id) on delete cascade,
  locked_through date not null,
  locked_by      uuid,
  locked_at      timestamptz not null default now()
);

-- ---------------------------------------------------------------- the database's own guards
-- 1. every entry has at least two lines and balances, checked when the transaction commits
create or replace function journal_check_balanced() returns trigger language plpgsql set search_path = public as $$
declare v_id uuid; v_d numeric; v_c numeric; v_n int;
begin
  if tg_table_name = 'journal_entries' then v_id := new.id; else v_id := new.entry_id; end if;
  select coalesce(sum(debit), 0), coalesce(sum(credit), 0), count(*) into v_d, v_c, v_n from journal_lines where entry_id = v_id;
  if v_n < 2 then raise exception 'ACCOUNTING: an entry needs at least two lines'; end if;
  if v_d <> v_c then raise exception 'ACCOUNTING: the entry does not balance (debit % , credit %)', v_d, v_c; end if;
  return null;
end $$;
drop trigger if exists journal_entries_balanced on journal_entries;
create constraint trigger journal_entries_balanced after insert on journal_entries deferrable initially deferred for each row execute function journal_check_balanced();
drop trigger if exists journal_lines_balanced on journal_lines;
create constraint trigger journal_lines_balanced after insert on journal_lines deferrable initially deferred for each row execute function journal_check_balanced();

-- 2. posted entries are history: no change, no delete (only the removal of a whole company clears them; the browser roles can not truncate at all)
create or replace function journal_immutable() returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from companies where id = old.company_id) then return old; end if;
  raise exception 'ACCOUNTING: a posted entry can not be changed or deleted - post a reversal instead';
end $$;
drop trigger if exists journal_entries_immutable on journal_entries;
create trigger journal_entries_immutable before update or delete on journal_entries for each row execute function journal_immutable();
drop trigger if exists journal_lines_immutable on journal_lines;
create trigger journal_lines_immutable before update or delete on journal_lines for each row execute function journal_immutable();

-- ---------------------------------------------------------------- posting (server commands only)
-- p_entry: { date, memo, source_type, source_id, key, lines: [ { account: "cash" | "1000", debit, credit, party, memo } ] }   (a line may use account_id instead of account)
create or replace function journal_post(p_company uuid, p_entry jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_lines jsonb; v_line jsonb; v_date date; v_key text; v_ex journal_entries%rowtype; v_no bigint; v_id uuid := gen_random_uuid();
  v_i int := 0; v_acc uuid; v_d numeric; v_c numeric; v_td numeric := 0; v_tc numeric := 0; v_locked date; v_memo text; v_rev uuid; v_ref text;
begin
  if p_entry is null or jsonb_typeof(p_entry) <> 'object' then raise exception 'VALIDATION: the entry must be an object'; end if;
  v_lines := p_entry -> 'lines';
  if v_lines is null or jsonb_typeof(v_lines) <> 'array' or jsonb_array_length(v_lines) < 2 then raise exception 'VALIDATION: an entry needs at least two lines'; end if;
  if jsonb_array_length(v_lines) > 500 then raise exception 'VALIDATION: too many lines in one entry'; end if;
  begin v_date := coalesce(nullif(btrim(coalesce(p_entry ->> 'date', '')), '')::date, company_today(p_company));
  exception when others then raise exception 'VALIDATION: the date is not valid'; end;
  v_memo := nullif(btrim(coalesce(p_entry ->> 'memo', '')), '');
  if length(coalesce(v_memo, '')) > 500 then raise exception 'VALIDATION: the memo is too long'; end if;
  begin v_rev := nullif(p_entry ->> 'reverses_id', '')::uuid; exception when others then raise exception 'VALIDATION: reverses_id is not valid'; end;

  select locked_through into v_locked from accounting_locks where company_id = p_company;
  if v_locked is not null and v_date <= v_locked then raise exception 'LOCKED: the books are locked up to % - nothing can be posted on or before that date', v_locked; end if;

  v_key := nullif(btrim(coalesce(p_entry ->> 'key', '')), '');
  if v_key is not null then
    select * into v_ex from journal_entries where company_id = p_company and idempotency_key = v_key;
    if found then return jsonb_build_object('id', v_ex.id, 'entry_no', v_ex.entry_no, 'repeat', true); end if;
  end if;

  perform accounting_ensure(p_company);
  insert into doc_counters (company_id, key, last) values (p_company, 'journal', 1)
    on conflict (company_id, key) do update set last = doc_counters.last + 1 returning last into v_no;

  insert into journal_entries (id, company_id, entry_no, entry_date, memo, source_type, source_id, reverses_id, idempotency_key, created_by)
  values (v_id, p_company, v_no, v_date, v_memo, coalesce(nullif(btrim(coalesce(p_entry ->> 'source_type', '')), ''), 'manual'),
          nullif(btrim(coalesce(p_entry ->> 'source_id', '')), ''), v_rev, v_key, auth.uid());

  for v_line in select value from jsonb_array_elements(v_lines) loop
    v_i := v_i + 1;
    if jsonb_typeof(v_line) <> 'object' then raise exception 'VALIDATION: line % must be an object', v_i; end if;
    begin
      v_d := coalesce(nullif(btrim(coalesce(v_line ->> 'debit', '')), '')::numeric, 0);
      v_c := coalesce(nullif(btrim(coalesce(v_line ->> 'credit', '')), '')::numeric, 0);
    exception when others then raise exception 'VALIDATION: line % has an amount that is not a number', v_i; end;
    if v_d::text in ('NaN', 'Infinity', '-Infinity') or v_c::text in ('NaN', 'Infinity', '-Infinity') then raise exception 'VALIDATION: line % has an amount that is not a number', v_i; end if;
    if v_d < 0 or v_c < 0 then raise exception 'VALIDATION: line % has a negative amount', v_i; end if;
    if v_d >= 1000000000000000 or v_c >= 1000000000000000 then raise exception 'VALIDATION: line % amount is too large', v_i; end if;
    if round(v_d, 2) <> v_d or round(v_c, 2) <> v_c then raise exception 'VALIDATION: line % has more than 2 decimal places', v_i; end if;
    if (v_d > 0) = (v_c > 0) then raise exception 'VALIDATION: line % must have either a debit or a credit (not both, not zero)', v_i; end if;

    v_acc := null;
    if nullif(v_line ->> 'account_id', '') is not null then
      select id into v_acc from accounts where company_id = p_company and is_active and id::text = (v_line ->> 'account_id');
    elsif nullif(v_line ->> 'account', '') is not null then
      select id into v_acc from accounts where company_id = p_company and is_active and (system_key = (v_line ->> 'account') or code = (v_line ->> 'account'));
    end if;
    if v_acc is null then raise exception 'VALIDATION: line % has an account that does not exist or is not active', v_i; end if;
    v_ref := nullif(btrim(coalesce(v_line ->> 'party', '')), '');
    if length(coalesce(v_ref, '')) > 100 then raise exception 'VALIDATION: line % party reference is too long', v_i; end if;

    insert into journal_lines (company_id, entry_id, line_no, account_id, entry_date, debit, credit, party_ref, memo)
    values (p_company, v_id, v_i, v_acc, v_date, v_d, v_c, v_ref, left(nullif(btrim(coalesce(v_line ->> 'memo', '')), ''), 500));
    v_td := v_td + v_d; v_tc := v_tc + v_c;
  end loop;
  if v_td <> v_tc then raise exception 'ACCOUNTING: the entry does not balance (debit % , credit %)', v_td, v_tc; end if;
  return jsonb_build_object('id', v_id, 'entry_no', v_no, 'repeat', false);
end $$;

-- Undo an entry by posting its mirror image. An entry can be reversed once; a reversal can not itself be reversed (post a new entry instead).
create or replace function journal_reverse(p_company uuid, p_entry uuid, p_date date default null, p_memo text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_e journal_entries%rowtype; v_lines jsonb; v_date date; v_locked date;
begin
  select * into v_e from journal_entries where company_id = p_company and id = p_entry;
  if not found then raise exception 'VALIDATION: that entry does not exist'; end if;
  if v_e.reverses_id is not null then raise exception 'VALIDATION: a reversal can not be reversed - post a new entry instead'; end if;
  if exists (select 1 from journal_entries where reverses_id = v_e.id) then raise exception 'VALIDATION: this entry is already reversed'; end if;
  select locked_through into v_locked from accounting_locks where company_id = p_company;
  v_date := coalesce(p_date, case when v_locked is null or v_e.entry_date > v_locked then v_e.entry_date else company_today(p_company) end);
  select jsonb_agg(jsonb_build_object('account_id', account_id, 'debit', credit, 'credit', debit, 'party', party_ref, 'memo', memo) order by line_no) into v_lines
    from journal_lines where entry_id = v_e.id;
  return journal_post(p_company, jsonb_build_object('date', v_date, 'memo', coalesce(p_memo, 'Reversal of entry ' || v_e.entry_no),
    'source_type', v_e.source_type, 'source_id', v_e.source_id, 'reverses_id', v_e.id, 'key', 'reverse:' || v_e.id, 'lines', v_lines));
end $$;

-- ---------------------------------------------------------------- what the browser may call
create or replace function accounting_lock_period(p_company uuid, p_through date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); v_role text; v_old date;
begin
  select role into v_role from memberships where company_id = p_company and user_id = v_user and status = 'active';
  if v_role is distinct from 'owner' then raise exception 'NOT_ALLOWED: only the owner can lock or reopen the books' using errcode = '42501'; end if;
  if p_through is null then raise exception 'VALIDATION: the date is required'; end if;
  select locked_through into v_old from accounting_locks where company_id = p_company;
  insert into accounting_locks (company_id, locked_through, locked_by) values (p_company, p_through, v_user)
    on conflict (company_id) do update set locked_through = excluded.locked_through, locked_by = excluded.locked_by, locked_at = now();
  insert into audit_log (company_id, user_id, action, detail) values (p_company, v_user, 'accounting.lock', jsonb_build_object('from', v_old, 'to', p_through));
  return jsonb_build_object('locked_through', p_through);
end $$;

-- Trial balance as of a date (default: today). Per account the net balance is shown on its debit or credit side; the two totals must be equal.
create or replace function trial_balance(p_company uuid, p_as_of date default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_role text; v_rows jsonb; v_td numeric; v_tc numeric; v_as date;
begin
  select role into v_role from memberships where company_id = p_company and user_id = auth.uid() and status = 'active';
  if v_role is null then raise exception 'NOT_ALLOWED: not a member of this company' using errcode = '42501'; end if;
  if v_role not in ('owner', 'manager', 'accountant') then raise exception 'NOT_ALLOWED: your role can not see the trial balance' using errcode = '42501'; end if;
  v_as := coalesce(p_as_of, company_today(p_company));
  with t as (
    select a.code, a.name, a.type, sum(l.debit) as d, sum(l.credit) as c
      from journal_lines l join accounts a on a.company_id = l.company_id and a.id = l.account_id
     where l.company_id = p_company and l.entry_date <= v_as
     group by a.code, a.name, a.type
  ), n as (
    select code, name, type, greatest(d - c, 0) as debit, greatest(c - d, 0) as credit from t where d <> c or d <> 0
  )
  select coalesce(jsonb_agg(jsonb_build_object('code', code, 'name', name, 'type', type, 'debit', debit, 'credit', credit) order by code), '[]'::jsonb),
         coalesce(sum(debit), 0), coalesce(sum(credit), 0)
    into v_rows, v_td, v_tc from n;
  return jsonb_build_object('as_of', v_as, 'rows', v_rows, 'total_debit', v_td, 'total_credit', v_tc, 'balanced', v_td = v_tc);
end $$;

-- ---------------------------------------------------------------- access
select accounting_ensure(id) from companies;

alter table accounts enable row level security;
alter table journal_entries enable row level security;
alter table journal_lines enable row level security;
alter table accounting_locks enable row level security;
drop policy if exists read_own_company on accounts;         create policy read_own_company on accounts         for select using (is_member(company_id));
drop policy if exists read_own_company on journal_entries;  create policy read_own_company on journal_entries  for select using (is_member(company_id));
drop policy if exists read_own_company on journal_lines;    create policy read_own_company on journal_lines    for select using (is_member(company_id));
drop policy if exists read_own_company on accounting_locks; create policy read_own_company on accounting_locks for select using (is_member(company_id));
revoke all on accounts, journal_entries, journal_lines, accounting_locks from anon;
revoke insert, update, delete, truncate on accounts, journal_entries, journal_lines, accounting_locks from authenticated;

revoke all on function accounting_ensure(uuid), accounting_seed_trigger(), journal_post(uuid, jsonb), journal_reverse(uuid, uuid, date, text),
                       accounting_lock_period(uuid, date), trial_balance(uuid, date) from public, anon, authenticated;
grant execute on function accounting_lock_period(uuid, date), trial_balance(uuid, date) to authenticated;
