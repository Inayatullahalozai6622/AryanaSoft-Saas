-- 0028: SALE BILL on the server (step 5a). sale_create does everything in ONE transaction: number, stock check (never below zero),
-- lots and cost (costing engine), discount, tax, cash / bank / credit, journal. It also writes the old-shape documents so the
-- present screens and reports show the sale. The screens do not use it yet (5c). Needs 0025.
do $$ begin if to_regclass('products') is null then raise exception 'RUN MIGRATION 0025 FIRST'; end if; end $$;

create table if not exists sales (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  request_id uuid not null,
  no text not null,
  doc_date date not null,
  posting_date date not null,
  partner_id uuid,
  customer_name text not null,
  status text not null default 'posted' check (status in ('posted', 'cancelled')),
  sub_total numeric(18,2) not null, discount numeric(18,2) not null, extra numeric(18,2) not null, tax numeric(18,2) not null,
  total numeric(18,2) not null check (total >= 0), paid numeric(18,2) not null check (paid >= 0), cost numeric(18,2) not null default 0,
  prices_include_tax boolean not null default false,
  entry_id uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  unique (company_id, request_id), unique (company_id, no), unique (company_id, id),
  foreign key (company_id, partner_id) references partners (company_id, id)
);
create index if not exists sales_by_date on sales (company_id, doc_date desc, id);
create index if not exists sales_by_partner on sales (company_id, partner_id) where partner_id is not null;

create table if not exists sale_lines (
  company_id uuid not null, sale_id uuid not null, line_no int not null,
  product_id uuid not null,
  name text not null,
  qty numeric(18,3) not null check (qty > 0),
  rate numeric(18,4) not null check (rate > 0),
  disc_pct numeric(7,4) not null default 0 check (disc_pct >= 0 and disc_pct <= 100),
  amount numeric(18,2) not null,
  bill_discount numeric(18,2) not null default 0,
  tax_rate numeric(7,4) not null default 0,
  tax numeric(18,2) not null default 0,
  unit_cost numeric(18,4) not null default 0,
  damaged boolean not null default false,
  primary key (company_id, sale_id, line_no),
  foreign key (company_id, sale_id) references sales (company_id, id) on delete cascade,
  foreign key (product_id) references products (id)
);
create index if not exists sale_lines_by_product on sale_lines (company_id, product_id);

alter table sales enable row level security;
alter table sale_lines enable row level security;
drop policy if exists read_own_company on sales;      create policy read_own_company on sales      for select using (is_member(company_id));
drop policy if exists read_own_company on sale_lines; create policy read_own_company on sale_lines for select using (is_member(company_id));
revoke all on sales, sale_lines from anon;
revoke insert, update, delete, truncate on sales, sale_lines from authenticated;

create or replace function sale_create(p_company uuid, p_sale jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_n bigint; v_req uuid; old sales%rowtype; v_id uuid := gen_random_uuid(); v_no text; v_today date := company_today(p_company); v_date date;
  v_set jsonb; v_taxon boolean; v_incl boolean; v_def text; v_locked date;
  v_partner partners%rowtype; v_pid uuid; v_name text; v_phone text; v_addr text;
  l jsonb; p products%rowtype; v_lines jsonb := '[]'::jsonb; v_i int := 0; v_qty numeric; v_rate numeric; v_dp numeric; v_amt numeric; v_dmg boolean;
  v_sub numeric := 0; v_disc numeric := 0; v_dv numeric; v_extra numeric; v_share numeric; v_left numeric; v_tr numeric; v_tc jsonb; v_tax numeric := 0; v_net numeric := 0; v_total numeric;
  v_cash numeric; v_bank numeric := 0; v_paid numeric; v_ret boolean; v_change numeric := 0; v_banks jsonb := '[]'::jsonb; b jsonb; v_bn text; v_a numeric;
  v_doc jsonb; v_now text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'); v_ids text[]; v_stock numeric; r record;
  v_cost numeric := 0; v_cp numeric; v_got numeric; v_j jsonb := '[]'::jsonb; v_entry jsonb; v_mid text; v_due date; v_soa date; v_q jsonb;
begin
  if p_sale is null or jsonb_typeof(p_sale) <> 'object' then raise exception 'VALIDATION: the sale must be an object'; end if;
  v_n := cloud_cmd_begin(p_company, 'sale', 'add');
  begin v_req := (p_sale ->> 'requestId')::uuid; exception when others then v_req := null; end;
  if v_req is null then raise exception 'VALIDATION: requestId is required'; end if;
  select * into old from sales where company_id = p_company and request_id = v_req;
  if found then return jsonb_build_object('id', old.id, 'no', old.no, 'total', old.total, 'repeat', true); end if;

  begin v_date := coalesce(nullif(p_sale ->> 'date', '')::date, v_today); v_due := nullif(p_sale ->> 'dueDate', '')::date; v_soa := nullif(p_sale ->> 'soaDate', '')::date;
  exception when others then raise exception 'VALIDATION: the date is not valid'; end;
  if v_date > v_today then raise exception 'VALIDATION: the bill date can not be in the future'; end if;
  if v_date < v_today and cmd_member(p_company) <> 'owner' then raise exception 'NOT_ALLOWED: only the owner can make a back-dated bill' using errcode = '42501'; end if;
  select locked_through into v_locked from accounting_locks where company_id = p_company;
  if v_locked is not null and v_date <= v_locked then raise exception 'LOCKED: the books are locked up to %', v_locked; end if;

  select coalesce(settings, '{}'::jsonb) into v_set from companies where id = p_company;
  v_taxon := coalesce(v_set ->> 'taxEnabled', 'false') = 'true';
  v_incl := v_taxon and coalesce(v_set ->> 'pricesIncludeTax', 'false') = 'true';
  v_def := v_set ->> 'defaultTaxRateId';

  -- ---- customer
  if nullif(p_sale ->> 'customerId', '') is not null and p_sale ->> 'customerId' <> 'walk-in' then
    select * into v_partner from partners where company_id = p_company and id::text = p_sale ->> 'customerId' and is_customer;
    if not found then raise exception 'VALIDATION: this customer does not exist'; end if;
    if v_partner.status <> 'active' then raise exception 'VALIDATION: this customer is inactive'; end if;
    v_pid := v_partner.id; v_name := v_partner.name;
  else
    v_name := left(coalesce(nullif(btrim(p_sale ->> 'customerName'), ''), 'Walk In Customer'), 120);
  end if;
  v_phone := left(coalesce(p_sale ->> 'phone', v_partner.phone, ''), 40);
  v_addr := left(coalesce(p_sale ->> 'address', v_partner.address, ''), 300);

  -- ---- lines
  if jsonb_typeof(p_sale -> 'items') is distinct from 'array' or jsonb_array_length(p_sale -> 'items') = 0 then raise exception 'VALIDATION: add at least one item'; end if;
  if jsonb_array_length(p_sale -> 'items') > 300 then raise exception 'VALIDATION: too many lines on one bill'; end if;
  for l in select * from jsonb_array_elements(p_sale -> 'items') loop
    v_i := v_i + 1;
    select * into p from products where company_id = p_company and doc_id = l ->> 'itemId';
    if not found then raise exception 'VALIDATION: line %: this item does not exist', v_i; end if;
    if p.status <> 'active' then raise exception 'VALIDATION: % is inactive', p.name; end if;
    v_qty := product_num(l ->> 'qty', 'Quantity', 3); v_rate := product_num(l ->> 'rate', 'Sale price', 4); v_dp := product_num(l ->> 'disc', 'Discount', 4);
    if v_qty <= 0 then raise exception 'VALIDATION: % has no quantity', p.name; end if;
    if v_rate <= 0 then raise exception 'VALIDATION: % has no sale price', p.name; end if;
    if v_dp > 100 then raise exception 'VALIDATION: the discount can not be more than 100 percent'; end if;
    v_amt := round(v_qty * v_rate * (100 - v_dp) / 100, 2); v_sub := v_sub + v_amt;
    v_tr := 0;
    if v_taxon then select coalesce((select rate from tax_rates where company_id = p_company and id::text = coalesce(p.tax_rate_id::text, v_def)), 0) into v_tr; end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('no', v_i, 'pid', p.id, 'itemId', p.doc_id, 'name', p.name, 'qty', v_qty, 'rate', v_rate, 'disc', v_dp,
      'amount', v_amt, 'taxRate', v_tr, 'dmg', coalesce(l ->> 'dmg', 'false') = 'true'));
  end loop;

  -- ---- stock: NEVER below zero (two lines of one item are added together)
  for r in select x ->> 'itemId' item, (x ->> 'dmg')::boolean dmg, sum((x ->> 'qty')::numeric) qty, max(x ->> 'name') name from jsonb_array_elements(v_lines) x group by 1, 2 loop
    select coalesce(cloud_jnum(data -> case when r.dmg then 'dmgStock' else 'stock' end), 0)::numeric into v_stock from cloud_docs where company_id = p_company and coll = 'inventory' and id = r.item and not deleted;
    if coalesce(v_stock, 0) + 0.0000001 < r.qty then raise exception 'STOCK: not enough stock of % (available %, needed %)', r.name, round(coalesce(v_stock, 0), 3), r.qty; end if;
  end loop;

  -- ---- totals. The bill discount is shared over the lines so tax is charged on the discounted price
  v_dv := product_num(p_sale ->> 'discVal', 'Discount', 4); v_extra := product_num(p_sale ->> 'extra', 'Extra charges', 2);
  v_disc := least(v_sub, round(case when coalesce(p_sale ->> 'discType', 'pct') = 'pct' then v_sub * v_dv / 100 else v_dv end, 2));
  v_left := v_disc;
  for v_i in 0 .. jsonb_array_length(v_lines) - 1 loop
    l := v_lines -> v_i; v_amt := (l ->> 'amount')::numeric;
    v_share := case when v_i = jsonb_array_length(v_lines) - 1 then v_left when v_sub > 0 then least(v_left, round(v_disc * v_amt / v_sub, 2)) else 0 end;
    v_left := v_left - v_share;
    v_tc := tax_calc(greatest(v_amt - v_share, 0), (l ->> 'taxRate')::numeric, v_incl);
    v_tax := v_tax + (v_tc ->> 'tax')::numeric; v_net := v_net + (v_tc ->> 'net')::numeric;
    v_lines := jsonb_set(v_lines, array[v_i::text], l || jsonb_build_object('share', v_share, 'tax', (v_tc ->> 'tax')::numeric));
  end loop;
  v_total := v_net + v_tax + v_extra;

  -- ---- money
  v_cash := product_num(p_sale ->> 'cash', 'Cash', 2);
  for b in select * from jsonb_array_elements(case when jsonb_typeof(p_sale -> 'banks') = 'array' then p_sale -> 'banks' else '[]'::jsonb end) loop
    v_a := product_num(b ->> 'amount', 'Bank amount', 2); continue when v_a = 0;
    select data ->> 'name' into v_bn from cloud_docs where company_id = p_company and coll = 'banks' and id = b ->> 'bankId' and not deleted;
    if not found then raise exception 'VALIDATION: the bank does not exist'; end if;
    v_bank := v_bank + v_a; v_banks := v_banks || jsonb_build_array(jsonb_build_object('bankId', b ->> 'bankId', 'amount', v_a, 'name', v_bn));
  end loop;
  if v_bank > v_total then raise exception 'VALIDATION: the bank amount is more than the bill total'; end if;
  v_paid := v_cash + v_bank;
  v_ret := coalesce(p_sale ->> 'returnCash', 'false') = 'true';
  if v_ret and v_paid > v_total then v_change := v_paid - v_total; end if;
  if v_change > v_cash then raise exception 'VALIDATION: the change is more than the cash received'; end if;
  if v_pid is null and v_paid - v_change <> v_total then raise exception 'VALIDATION: a walk-in sale must be paid in full (no credit, no advance)'; end if;

  v_no := cloud_next_number(p_company, 'sale');
  insert into sales (id, company_id, request_id, no, doc_date, posting_date, partner_id, customer_name, sub_total, discount, extra, tax, total, paid, prices_include_tax, created_by)
  values (v_id, p_company, v_req, v_no, v_date, v_date, v_pid, v_name, v_sub, v_disc, v_extra, v_tax, v_total, v_paid - v_change, v_incl, auth.uid());

  -- ---- old-shape documents
  v_doc := jsonb_build_object('id', v_id::text, 'no', v_no, 'type', 'sale', 'serverSale', true, 'customerId', coalesce(v_pid::text, 'walk-in'), 'customerName', v_name,
    'phone', v_phone, 'address', v_addr, 'area', coalesce(p_sale ->> 'area', ''),
    'items', (select jsonb_agg(jsonb_build_object('itemId', x ->> 'itemId', 'name', x ->> 'name', 'qty', (x ->> 'qty')::numeric, 'rate', (x ->> 'rate')::numeric, 'disc', (x ->> 'disc')::numeric,
                 'amount', (x ->> 'amount')::numeric, 'taxRate', (x ->> 'taxRate')::numeric, 'tax', (x ->> 'tax')::numeric)
                 || case when (x ->> 'dmg')::boolean then '{"dmg":true}'::jsonb else '{}'::jsonb end order by (x ->> 'no')::int) from jsonb_array_elements(v_lines) x),
    'subTotal', v_sub, 'discType', coalesce(p_sale ->> 'discType', 'pct'), 'discVal', v_dv, 'discAmt', v_disc, 'taxAmt', v_tax, 'pricesIncludeTax', v_incl, 'netTotal', v_total,
    'netPaid', v_paid, 'splitEnabled', v_cash > 0 and v_bank > 0, 'cashAmt', v_cash, 'bankAmt', v_bank, 'bankId', coalesce(v_banks -> 0 ->> 'bankId', ''),
    'bankSplits', (select coalesce(jsonb_agg(x - 'name'), '[]'::jsonb) from jsonb_array_elements(v_banks) x), 'returnCash', v_ret, 'remaining', v_total - (v_paid - v_change),
    'comments', left(coalesce(p_sale ->> 'comments', ''), 500), 'printSize', coalesce(p_sale ->> 'printSize', ''), 'date', v_date::text, 'createdAt', v_now)
    || case when v_extra > 0 then jsonb_build_object('extraCharges', v_extra) else '{}'::jsonb end
    || case when v_soa is not null then jsonb_build_object('soaDate', v_soa::text) else '{}'::jsonb end
    || case when v_due is not null then jsonb_build_object('dueDate', v_due::text) else '{}'::jsonb end;
  perform cloud_cmd_put(p_company, 'bills', v_id::text, v_doc, auth.uid(), v_n);

  for l in select * from jsonb_array_elements(v_lines) loop
    continue when (l ->> 'dmg')::boolean;
    select coalesce(cloud_jnum(data -> 'stock'), 0)::numeric into v_stock from cloud_docs where company_id = p_company and coll = 'inventory' and id = l ->> 'itemId';
    v_mid := gen_random_uuid()::text;
    perform cloud_cmd_put(p_company, 'stock_movements', v_mid, jsonb_build_object('id', v_mid, 'itemId', l ->> 'itemId', 'type', 'out', 'qty', (l ->> 'qty')::numeric, 'source', 'sale',
      'sourceId', v_id::text, 'sourceNo', v_no, 'note', 'Sale Bill #' || v_no, 'prevStock', v_stock, 'newStock', v_stock - (l ->> 'qty')::numeric, 'date', v_date::text, 'createdAt', v_now), auth.uid(), v_n);
  end loop;

  select array_agg(distinct x ->> 'itemId') into v_ids from jsonb_array_elements(v_lines) x;
  perform cloud_recompute_items(p_company, v_ids, auth.uid(), v_n);

  -- ---- the engine gave every line its lots and cost: check them, keep them
  select data into v_doc from cloud_docs where company_id = p_company and coll = 'bills' and id = v_id::text;
  for v_i in 0 .. jsonb_array_length(v_lines) - 1 loop
    l := v_lines -> v_i; b := v_doc -> 'items' -> v_i;
    select coalesce(sum((a ->> 'qty')::numeric), 0) into v_got from jsonb_array_elements(coalesce(b -> 'lots', '[]'::jsonb)) a;
    if abs(v_got - (l ->> 'qty')::numeric) > 0.0001 then raise exception 'STOCK: not enough stock lots for %', l ->> 'name'; end if;
    v_cp := round(coalesce(cloud_jnum(b -> 'cp'), 0)::numeric, 4);
    v_cost := v_cost + (l ->> 'qty')::numeric * v_cp;
    insert into sale_lines (company_id, sale_id, line_no, product_id, name, qty, rate, disc_pct, amount, bill_discount, tax_rate, tax, unit_cost, damaged)
    values (p_company, v_id, v_i + 1, (l ->> 'pid')::uuid, l ->> 'name', (l ->> 'qty')::numeric, (l ->> 'rate')::numeric, (l ->> 'disc')::numeric, (l ->> 'amount')::numeric,
            (l ->> 'share')::numeric, (l ->> 'taxRate')::numeric, (l ->> 'tax')::numeric, v_cp, (l ->> 'dmg')::boolean);
  end loop;
  v_cost := round(v_cost, 2);

  -- ---- cashbook and bank
  if v_cash > 0 then
    v_mid := gen_random_uuid()::text;
    perform cloud_cmd_put(p_company, 'cashbook', v_mid, jsonb_build_object('id', v_mid, 'type', 'in', 'amount', v_cash, 'transaction', 'Received from Customer',
      'detail', v_name || ' — #' || v_no, 'note', v_doc ->> 'comments', 'ref', 'sale-' || v_id, 'date', v_date::text, 'createdAt', v_now), auth.uid(), v_n);
  end if;
  for b in select * from jsonb_array_elements(v_banks) loop
    v_mid := gen_random_uuid()::text;
    perform cloud_cmd_put(p_company, 'bank_transactions', v_mid, jsonb_build_object('id', v_mid, 'bankId', b ->> 'bankId', 'type', 'in', 'amount', (b ->> 'amount')::numeric,
      'transaction', 'Received from Customer', 'detail', v_name || ' — #' || v_no || ' (' || coalesce(b ->> 'name', 'Bank') || ')', 'note', v_doc ->> 'comments', 'ref', 'sale-' || v_id,
      'date', v_date::text, 'createdAt', v_now), auth.uid(), v_n);
  end loop;
  if v_change > 0 then
    v_mid := gen_random_uuid()::text;
    perform cloud_cmd_put(p_company, 'cashbook', v_mid, jsonb_build_object('id', v_mid, 'type', 'out', 'amount', v_change, 'transaction', 'Cash Return to Customer',
      'detail', v_name || ' — #' || v_no, 'note', 'Change returned', 'ref', 'ret-' || v_id, 'date', v_date::text, 'createdAt', v_now), auth.uid(), v_n);
  end if;

  -- ---- journal (one balanced entry; lines that are zero are left out)
  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_j from (
    select jsonb_build_object('account', a, 'debit', d, 'credit', c, 'party', who) x from (values
      ('cash', greatest(v_cash - v_change, 0), 0::numeric, null::text),
      ('receivable', greatest(v_total - (v_paid - v_change), 0), greatest((v_paid - v_change) - v_total, 0), v_pid::text),
      ('sales_discount', v_disc, 0, null),
      ('sales', 0, v_total - v_extra - v_tax + v_disc, null),
      ('tax_output', 0, v_tax, null),
      ('other_income', 0, v_extra, null),
      ('cogs', v_cost, 0, null),
      ('stock', 0, v_cost, null)) t(a, d, c, who) where d > 0 or c > 0
    union all
    select jsonb_build_object('account', 'bank', 'debit', (z ->> 'amount')::numeric, 'credit', 0, 'party', z ->> 'bankId') from jsonb_array_elements(v_banks) z) y;
  if jsonb_array_length(v_j) > 0 then
    v_entry := journal_post(p_company, jsonb_build_object('date', v_date, 'memo', 'Sale ' || v_no || ' - ' || v_name, 'source_type', 'sale', 'source_id', v_id::text, 'lines', v_j));
  end if;
  update sales set cost = v_cost, entry_id = (v_entry ->> 'id')::uuid where company_id = p_company and id = v_id;

  if nullif(p_sale ->> 'quotationId', '') is not null then
    select data into v_q from cloud_docs where company_id = p_company and coll = 'quotations' and id = p_sale ->> 'quotationId' and not deleted;
    if found then
      if v_q ->> 'status' = 'converted' then raise exception 'VALIDATION: this quotation is already converted'; end if;
      perform cloud_cmd_put(p_company, 'quotations', p_sale ->> 'quotationId', v_q || jsonb_build_object('status', 'converted', 'convertedBillId', v_id::text), auth.uid(), v_n);
    end if;
  end if;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail)
  values (p_company, auth.uid(), 'sale.create', 'sale', v_id, jsonb_build_object('no', v_no, 'total', v_total, 'customer', v_name));
  return jsonb_build_object('id', v_id, 'no', v_no, 'total', v_total, 'tax', v_tax, 'cost', v_cost, 'bill', v_doc, 'chg', v_n);
end $$;
revoke all on function sale_create(uuid, jsonb) from public, anon;
grant execute on function sale_create(uuid, jsonb) to authenticated;
