-- =====================================================================
-- AryanaSoft ERP  -  PostgreSQL schema (multi-company SaaS)
-- Supabase ke sath chalta hai (auth.uid() use hota hai).
--
-- GOLDEN RULES (har table in par bana hai):
--  1. Har tenant table me company_id hai  -> ek company ko doosri ka data nazar nahi aata.
--  2. Paisa NUMERIC(18,2) me, quantity NUMERIC(18,6) me. Kabhi float nahi.
--  3. Browser/app sirf PARH sakta hai. Likhna sirf SECURITY DEFINER functions se (02_*.sql).
--  4. Number (INV-0001) doc_sequences table se aata hai, row-lock ke sath.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- companies
create table companies (
  id              uuid primary key default gen_random_uuid(),
  name            text not null,
  currency        text not null default 'AFN',
  fy_start_month  int  not null default 1 check (fy_start_month between 1 and 12),
  settings        jsonb not null default '{}'::jsonb,   -- numbering prefixes, bill options etc (aap ke company.numbering jaisa)
  -- Super admin in par control rakhta hai (03_platform_admin.sql)
  status          text not null default 'trial' check (status in ('trial','active','suspended')),
  plan            text not null default 'trial',
  trial_ends      date,
  max_users       int  not null default 3,
  created_at      timestamptz not null default now()
);

-- Kaun si company me kaun user, kis role me (owner/manager/cashier/...). Login Supabase Auth karta hai.
create table memberships (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies(id) on delete cascade,
  user_id     uuid not null,                       -- = auth.users.id
  name        text not null,
  role        text not null check (role in ('owner','manager','accountant','cashier','salesman','storekeeper')),
  perms       jsonb not null default '{}'::jsonb,  -- {"sale.add":true,"sale.edit":"pin",...}  (aap ke PERM_GROUPS jaisa)
  status      text not null default 'active' check (status in ('active','disabled')),
  created_at  timestamptz not null default now(),
  unique (company_id, user_id)
);
create index on memberships (user_id);

-- ---------------------------------------------------------------- numbering
-- Har company + har document type ka apna counter.  (INV, PUR, QTN, SRT, PRT, PAY ...)
create table doc_sequences (
  company_id uuid not null references companies(id) on delete cascade,
  doc_type   text not null,
  last_no    bigint not null default 0,
  primary key (company_id, doc_type)
);

-- ---------------------------------------------------------------- masters
create table areas (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  name text not null,
  unique (company_id, name)
);

-- customers + suppliers ek hi table (kind se alag). Naam dono me duplicate nahi ho sakta (aap ka rule).
create table parties (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references companies(id) on delete cascade,
  kind            text not null check (kind in ('customer','supplier')),
  name            text not null,
  norm_name       text not null,                 -- lower + trim + extra spaces hatay hue
  phone           text, address text,
  area_id         uuid references areas(id),
  opening_balance numeric(18,2) not null default 0,   -- + = wo hamein dene hain, - = hamein dene hain
  credit_limit    numeric(18,2) not null default 0,
  status          text not null default 'active',
  created_at      timestamptz not null default now(),
  unique (company_id, norm_name)                 -- customer/supplier dono me same naam nahi
);

create table items (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references companies(id) on delete cascade,
  name           text not null,
  sku            text,
  unit           text,
  purchase_price numeric(18,2) not null default 0,
  sale_price     numeric(18,2) not null default 0,
  stock          numeric(18,6) not null default 0 check (stock >= 0),     -- good stock (lots ka jama)
  dmg_stock      numeric(18,6) not null default 0 check (dmg_stock >= 0),
  status         text not null default 'active',
  created_at     timestamptz not null default now(),
  unique (company_id, name)
);

create table banks (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references companies(id) on delete cascade,
  name            text not null,
  opening_balance numeric(18,2) not null default 0,
  balance         numeric(18,2) not null default 0,       -- transactions ka jama; day-close isse match karta hai
  unique (company_id, name)
);

-- ---------------------------------------------------------------- FIFO lots
-- Har purchase line / opening stock = 1 lot. Sale lot se purana pehle uthati hai (FIFO).
create table stock_lots (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references companies(id) on delete cascade,
  item_id      uuid not null references items(id),
  source       text not null,                 -- purchase | opening | audit | dasti
  source_id    uuid,
  source_no    text,
  qty_in       numeric(18,6) not null check (qty_in > 0),
  remaining    numeric(18,6) not null check (remaining >= 0),   -- DB lock ke andar update hota hai
  dmg_held     numeric(18,6) not null default 0 check (dmg_held >= 0),
  unit_cost    numeric(18,6) not null,
  created_at   timestamptz not null default now()
);
create index on stock_lots (company_id, item_id, created_at) where remaining > 0;

create table stock_movements (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies(id) on delete cascade,
  item_id     uuid not null references items(id),
  type        text not null check (type in ('in','out','audit')),
  qty         numeric(18,6) not null,
  source      text not null,                  -- purchase | sale | opening | audit | sale_return ...
  source_id   uuid, source_no text, note text,
  prev_stock  numeric(18,6) not null,
  new_stock   numeric(18,6) not null,
  mv_date     date not null,
  created_at  timestamptz not null default now(),
  created_by  uuid
);
create index on stock_movements (company_id, item_id, created_at);

-- ---------------------------------------------------------------- bills
-- Sale aur Purchase dono bills. Cancel hone par row delete nahi hoti, status='cancelled' hota hai.
create table bills (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null references companies(id) on delete cascade,
  kind             text not null check (kind in ('sale','purchase')),
  no               text not null,
  party_id         uuid references parties(id),     -- NULL = walk-in (sirf poora paid hone par)
  party_name       text not null,
  bill_date        date not null,
  soa_date         date,
  sub_total        numeric(18,2) not null,
  disc_type        text not null default 'pct' check (disc_type in ('pct','amt')),
  disc_val         numeric(18,2) not null default 0,
  disc_amt         numeric(18,2) not null default 0,
  extra_charges    numeric(18,2) not null default 0,
  net_total        numeric(18,2) not null check (net_total >= 0),
  net_paid         numeric(18,2) not null default 0 check (net_paid >= 0),
  cash_amt         numeric(18,2) not null default 0,
  bank_amt         numeric(18,2) not null default 0,
  return_cash      boolean not null default false,
  remaining        numeric(18,2) not null,
  due_date         date,
  comments         text,
  status           text not null default 'posted' check (status in ('posted','cancelled')),
  idempotency_key  text,                             -- double-click / net slow retry se double bill nahi banta
  created_by       uuid, created_at timestamptz not null default now(),
  updated_by       uuid, updated_at timestamptz,
  cancelled_by     uuid, cancelled_at timestamptz, cancel_reason text,
  unique (company_id, kind, no),
  unique (company_id, idempotency_key)
);
create index on bills (company_id, kind, bill_date);
create index on bills (company_id, party_id);

create table bill_items (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies(id) on delete cascade,
  bill_id     uuid not null references bills(id) on delete cascade deferrable initially deferred,  -- bill baad me banti hai, same transaction me
  item_id     uuid not null references items(id),
  name        text not null,
  qty         numeric(18,6) not null check (qty > 0),
  rate        numeric(18,2) not null,
  disc_pct    numeric(9,4) not null default 0,
  cost_price  numeric(18,6) not null default 0,     -- FIFO se nikla average cost (profit ke liye)
  amount      numeric(18,2) not null,
  is_damaged  boolean not null default false
);
create index on bill_items (bill_id);

-- Har sale line ne kaun se lot se kitna uthaya (aap ke lots:[{lotId,qty}] jaisa)
create table bill_item_lots (
  company_id   uuid not null references companies(id) on delete cascade,
  bill_item_id uuid not null references bill_items(id) on delete cascade,
  lot_id       uuid not null references stock_lots(id),
  qty          numeric(18,6) not null,
  cost         numeric(18,6) not null,
  primary key (bill_item_id, lot_id)
);

-- ---------------------------------------------------------------- paisa: cashbook / bank
create table cashbook (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies(id) on delete cascade,
  type        text not null check (type in ('in','out')),
  amount      numeric(18,2) not null check (amount > 0),
  transaction text not null, detail text, note text,
  ref         text,                            -- 'sale-<bill_id>'  (cancel par isi se dhoondte hain)
  entry_date  date not null,
  created_at  timestamptz not null default now(),
  created_by  uuid
);
create index on cashbook (company_id, entry_date);
create index on cashbook (company_id, ref);

create table bank_transactions (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies(id) on delete cascade,
  bank_id     uuid not null references banks(id),
  type        text not null check (type in ('in','out')),
  amount      numeric(18,2) not null check (amount > 0),
  transaction text not null, detail text, note text, ref text,
  entry_date  date not null,
  created_at  timestamptz not null default now(),
  created_by  uuid
);
create index on bank_transactions (company_id, entry_date);
create index on bank_transactions (company_id, ref);

-- Customer / Supplier payments (receive / pay)
create table payments (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies(id) on delete cascade,
  party_id    uuid not null references parties(id),
  no          text not null,
  mode        text not null check (mode in ('receive','pay')),
  amount      numeric(18,2) not null check (amount > 0),
  deduction   numeric(18,2) not null default 0,    -- discount jo balance ghatata hai
  pay_date    date not null,
  soa_date    date,
  status      text not null default 'posted' check (status in ('posted','cancelled')),
  note        text,
  created_by  uuid, created_at timestamptz not null default now(),
  unique (company_id, no)
);

-- Returns (header + lines ek jsonb me; detail baad me alag table banayenge jab module banega)
create table returns (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies(id) on delete cascade,
  kind        text not null check (kind in ('sale_return','purchase_return')),
  no          text not null,
  bill_id     uuid references bills(id),
  party_id    uuid references parties(id),
  ret_date    date not null,
  soa_adjust  numeric(18,2) not null default 0,
  lines       jsonb not null default '[]'::jsonb,
  status      text not null default 'posted',
  created_by  uuid, created_at timestamptz not null default now(),
  unique (company_id, no)
);

create table expenses (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  category text, amount numeric(18,2) not null check (amount > 0),
  exp_date date not null, note text,
  status text not null default 'posted',
  created_by uuid, created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- closing / audit
create table closed_days (
  company_id uuid not null references companies(id) on delete cascade,
  day date not null,
  cash numeric(18,2), bank numeric(18,2),
  issues jsonb not null default '[]'::jsonb,
  closed_by uuid, closed_at timestamptz not null default now(), auto boolean not null default false,
  reopened_until timestamptz,                 -- owner password ke baad 30 min ka window
  primary key (company_id, day)
);

create table year_closings (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  from_date date not null, to_date date not null,
  closed_by uuid, closed_at timestamptz not null default now(), reopened_at timestamptz
);

-- Har badlao ka nishan (aap ke trail / staff_log ki jagah). Sirf INSERT, kabhi update/delete nahi.
create table audit_log (
  id         bigint generated always as identity primary key,
  company_id uuid not null,
  user_id    uuid,
  action     text not null,           -- 'sale.post', 'sale.cancel', ...
  entity     text, entity_id uuid,
  detail     jsonb,
  at         timestamptz not null default now()
);
create index on audit_log (company_id, at desc);

-- Baaki jo abhi module-by-module banenge (aap ki file me maujood hain):
--   quotations, purchase_orders, dasti, assets, investments, withdrawals, staff_attendance, staff_salaries,
--   staff_advances, soa_notes, stock_counts, damaged_scraps, discounts, price_history, held_bills.

-- =====================================================================
-- ROW LEVEL SECURITY  -  "company ka data sirf us ke members ko"
-- =====================================================================
create or replace function is_member(p_company uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from memberships m
                 where m.company_id = p_company and m.user_id = auth.uid() and m.status = 'active');
$$;

-- Har table jis me company_id hai: RLS on, aur sirf SELECT policy. INSERT/UPDATE/DELETE ki policy nahi
-- => browser se koi likh nahi sakta; sirf SECURITY DEFINER functions likhte hain.
do $$
declare t text;
begin
  for t in
    select c.table_name from information_schema.columns c
    where c.table_schema = 'public' and c.column_name = 'company_id'
      and c.table_name <> 'companies'
  loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy read_own_company on %I for select using (is_member(company_id))', t);
  end loop;
end $$;

alter table companies enable row level security;
create policy read_own_company on companies for select using (is_member(id));

revoke all on function is_member(uuid) from public, anon;
grant execute on function is_member(uuid) to authenticated;
