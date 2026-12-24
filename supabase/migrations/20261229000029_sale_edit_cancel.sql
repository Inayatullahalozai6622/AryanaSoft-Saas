-- 0029: SALE edit and cancel (step 5b), credit limit on the server, bank balance fix. Needs 0028.
alter table sales add column if not exists version int not null default 1;
alter table sales add column if not exists cancelled_at timestamptz;
alter table sales add column if not exists cancel_reason text;
create table if not exists sale_versions (        -- what the bill looked like before each edit / cancel
  company_id uuid not null, sale_id uuid not null, version int not null, action text not null, reason text not null,
  bill jsonb not null, user_id uuid, at timestamptz not null default now(),
  primary key (company_id, sale_id, version),
  foreign key (company_id, sale_id) references sales (company_id, id) on delete cascade
);
alter table sale_versions enable row level security;
drop policy if exists read_own_company on sale_versions; create policy read_own_company on sale_versions for select using (is_member(company_id));
revoke all on sale_versions from anon;
revoke insert, update, delete, truncate on sale_versions from authenticated;

-- what a customer owes now (same formula as the statement screen)
create or replace function partner_due(p_company uuid, p_partner uuid) returns numeric language plpgsql stable security definer set search_path = public as $$
declare c jsonb; v numeric; s jsonb; sid text; vs numeric := 0; pid text := p_partner::text;
begin
  select data into c from cloud_docs where company_id = p_company and coll = 'customers' and id = pid and not deleted;
  if c is null then return 0; end if;
  select coalesce(cloud_jnum(c -> 'openingBalance'), 0)::numeric + coalesce(sum(x), 0) into v from (
    select case d.coll
      when 'bills' then case when d.data ->> 'type' = 'sale' then coalesce(cloud_jnum(d.data -> 'netTotal'), 0) - coalesce(cloud_jnum(d.data -> 'netPaid'), 0)
             + case when d.data ->> 'returnCash' = 'true' then greatest(coalesce(cloud_jnum(d.data -> 'netPaid'), 0) - coalesce(cloud_jnum(d.data -> 'netTotal'), 0), 0) else 0 end end
      when 'sale_returns' then -coalesce(cloud_jnum(d.data -> 'soaAdjust'), 0)
      when 'customer_payments' then case when d.data ->> 'mode' = 'receive' then -(coalesce(cloud_jnum(d.data -> 'amount'), 0) + coalesce(cloud_jnum(d.data -> 'deduction'), 0)) else coalesce(cloud_jnum(d.data -> 'amount'), 0) end
      when 'dasti' then case d.data ->> 'type' when 'debit' then coalesce(cloud_jnum(d.data -> 'amount'), 0) when 'credit' then -coalesce(cloud_jnum(d.data -> 'amount'), 0) end
    end::numeric x
    from cloud_docs d where d.company_id = p_company and not d.deleted and d.coll in ('bills', 'sale_returns', 'customer_payments', 'dasti') and d.data ->> 'customerId' = pid) t;
  sid := c ->> 'linkedSupplierId';                 -- one party that is customer and supplier: the net position
  if coalesce(sid, '') <> '' then
    select data into s from cloud_docs where company_id = p_company and coll = 'suppliers' and id = sid and not deleted;
    if s is not null then
      select coalesce(cloud_jnum(s -> 'openingBalance'), 0)::numeric + coalesce(sum(x), 0) into vs from (
        select case d.coll
          when 'bills' then case when d.data ->> 'type' = 'purchase' then coalesce(cloud_jnum(d.data -> 'netTotal'), 0) - coalesce(cloud_jnum(d.data -> 'netPaid'), 0) end
          when 'purchase_returns' then -coalesce(cloud_jnum(d.data -> 'soaAdjust'), 0)
          when 'supplier_payments' then case when d.data ->> 'mode' = 'send' then -(coalesce(cloud_jnum(d.data -> 'grossAmount'), cloud_jnum(d.data -> 'amount'), 0) + coalesce(cloud_jnum(d.data -> 'deduction'), 0)) else coalesce(cloud_jnum(d.data -> 'amount'), 0) end
        end::numeric x
        from cloud_docs d where d.company_id = p_company and not d.deleted and d.coll in ('bills', 'purchase_returns', 'supplier_payments') and d.data ->> 'supplierId' = sid) t;
    end if;
  end if;
  return v - vs;
end $$;

create or replace function sale_bank_add(p_company uuid, p_bank text, p_delta numeric, p_n bigint) returns void language plpgsql security definer set search_path = public as $$
declare d jsonb;
begin
  select data into d from cloud_docs where company_id = p_company and coll = 'banks' and id = p_bank and not deleted;
  if d is not null then perform cloud_cmd_put(p_company, 'banks', p_bank, d || jsonb_build_object('balance', coalesce(cloud_jnum(d -> 'balance'), 0)::numeric + p_delta), auth.uid(), p_n); end if;
end $$;

-- writes a sale completely. p_ctx: {id, n, req, no?, createdAt?, incl?, rates?, prevDue}; callers have checked rights
create or replace function sale_post(p_company uuid, p_sale jsonb, p_ctx jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_n bigint := (p_ctx ->> 'n')::bigint; v_id uuid := (p_ctx ->> 'id')::uuid; v_no text := p_ctx ->> 'no'; v_warn text := ''; v_limit numeric; v_after numeric; v_due_now numeric; v_today date := company_today(p_company); v_date date;
  v_set jsonb; v_taxon boolean; v_incl boolean; v_def text; v_locked date;
  v_partner partners%rowtype; v_pid uuid; v_name text; v_phone text; v_addr text;
  l jsonb; p products%rowtype; v_lines jsonb := '[]'::jsonb; v_i int := 0; v_qty numeric; v_rate numeric; v_dp numeric; v_amt numeric; v_dmg boolean;
  v_sub numeric := 0; v_disc numeric := 0; v_dv numeric; v_extra numeric; v_share numeric; v_left numeric; v_tr numeric; v_tc jsonb; v_tax numeric := 0; v_net numeric := 0; v_total numeric;
  v_cash numeric; v_bank numeric := 0; v_paid numeric; v_ret boolean; v_change numeric := 0; v_banks jsonb := '[]'::jsonb; b jsonb; v_bn text; v_a numeric;
  v_doc jsonb; v_now text := coalesce(p_ctx ->> 'createdAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')); v_ids text[]; v_stock numeric; r record;
  v_cost numeric := 0; v_cp numeric; v_got numeric; v_j jsonb := '[]'::jsonb; v_entry jsonb; v_mid text; v_due date; v_soa date; v_q jsonb;
begin
  begin v_date := coalesce(nullif(p_sale ->> 'date', '')::date, v_today); v_due := nullif(p_sale ->> 'dueDate', '')::date; v_soa := nullif(p_sale ->> 'soaDate', '')::date;
  exception when others then raise exception 'VALIDATION: the date is not valid'; end;
  if v_date > v_today then raise exception 'VALIDATION: the bill date can not be in the future'; end if;
  select locked_through into v_locked from accounting_locks where company_id = p_company;
  if v_locked is not null and v_date <= v_locked then raise exception 'LOCKED: the books are locked up to %', v_locked; end if;

  select coalesce(settings, '{}'::jsonb) into v_set from companies where id = p_company;
  v_taxon := coalesce(v_set ->> 'taxEnabled', 'false') = 'true';
  v_incl := v_taxon and coalesce(v_set ->> 'pricesIncludeTax', 'false') = 'true';
  if p_ctx ? 'incl' then v_incl := (p_ctx ->> 'incl')::boolean; end if;   -- an edit keeps the tax of the original bill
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
    if p_ctx -> 'rates' ? p.id::text then v_tr := (p_ctx -> 'rates' ->> p.id::text)::numeric; end if;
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

  -- ---- credit limit (Settings > Bill Options: off / warn / block)
  v_due_now := v_total - (v_paid - v_change);
  if v_pid is not null and v_due_now > 0 and coalesce(v_set -> 'billOpts' ->> 'creditLimitMode', 'warn') <> 'off' then
    v_limit := coalesce(v_partner.credit_limit, 0);
    v_after := partner_due(p_company, v_pid) + v_due_now;
    if v_limit > 0 and v_after > v_limit then
      v_warn := format('Credit limit exceeded. Limit %s, balance after this bill %s', round(v_limit, 2), round(v_after, 2));
      if v_set -> 'billOpts' ->> 'creditLimitMode' = 'block' and v_due_now > coalesce((p_ctx ->> 'prevDue')::numeric, 0) then raise exception 'CREDIT: %', v_warn; end if;
    end if;
  end if;

  if v_no is null then v_no := cloud_next_number(p_company, 'sale'); end if;
  insert into sales (id, company_id, request_id, no, doc_date, posting_date, partner_id, customer_name, sub_total, discount, extra, tax, total, paid, prices_include_tax, created_by)
  values (v_id, p_company, (p_ctx ->> 'req')::uuid, v_no, v_date, v_date, v_pid, v_name, v_sub, v_disc, v_extra, v_tax, v_total, v_paid - v_change, v_incl, auth.uid())
  on conflict (id) do update set doc_date = excluded.doc_date, posting_date = excluded.posting_date, partner_id = excluded.partner_id, customer_name = excluded.customer_name,
    sub_total = excluded.sub_total, discount = excluded.discount, extra = excluded.extra, tax = excluded.tax, total = excluded.total, paid = excluded.paid, version = sales.version + 1;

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
    perform sale_bank_add(p_company, b ->> 'bankId', (b ->> 'amount')::numeric, v_n);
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
  return jsonb_build_object('id', v_id, 'no', v_no, 'total', v_total, 'tax', v_tax, 'cost', v_cost, 'bill', v_doc, 'chg', v_n, 'warning', v_warn);
end $$;

-- closed financial year, or dated before a costing method change: no new or changed bill
create or replace function sale_date_check(p_company uuid, p_date date) returns void language plpgsql stable security definer set search_path = public as $$
begin
  if exists (select 1 from cloud_docs where company_id = p_company and coll = 'year_closings' and not deleted and data ->> 'status' = 'closed'
              and p_date::text >= data ->> 'from' and p_date::text <= data ->> 'to') then raise exception 'LOCKED: this financial year is closed'; end if;
  if exists (select 1 from cloud_docs where company_id = p_company and coll = 'cost_method_log' and not deleted and data ->> 'effective' > p_date::text
              and data ->> 'effective' <= company_today(p_company)::text and data ->> 'effective' > '1970-01-01') then
    raise exception 'LOCKED: this date is before a costing method change';
  end if;
end $$;

-- take a sale out of the books, stock, cash and bank (the sales row and its history stay)
create or replace function sale_unpost(p_company uuid, p_id uuid, p_n bigint) returns void language plpgsql security definer set search_path = public as $$
declare s sales%rowtype; d record; v_ids text[]; refs text[] := array['sale-' || p_id, 'ret-' || p_id, 'edit-' || p_id, 'ret-edit-' || p_id];
begin
  select * into s from sales where company_id = p_company and id = p_id;
  select array_agg(distinct p.doc_id) into v_ids from sale_lines l join products p on p.id = l.product_id where l.company_id = p_company and l.sale_id = p_id;
  if s.entry_id is not null then perform journal_reverse(p_company, s.entry_id); end if;
  for d in select coll, id, data from cloud_docs where company_id = p_company and not deleted and coll in ('cashbook', 'bank_transactions') and data ->> 'ref' = any (refs) loop
    if d.coll = 'bank_transactions' then
      perform sale_bank_add(p_company, d.data ->> 'bankId', case when d.data ->> 'type' = 'in' then -1 else 1 end * coalesce(cloud_jnum(d.data -> 'amount'), 0)::numeric, p_n);
    end if;
    perform cloud_cmd_del(p_company, d.coll, d.id, auth.uid(), p_n);
  end loop;
  for d in select id from cloud_docs where company_id = p_company and coll = 'stock_movements' and not deleted and data ->> 'sourceId' = p_id::text loop
    perform cloud_cmd_del(p_company, 'stock_movements', d.id, auth.uid(), p_n);
  end loop;
  perform cloud_cmd_del(p_company, 'bills', p_id::text, auth.uid(), p_n);
  delete from sale_lines where company_id = p_company and sale_id = p_id;
  update sales set entry_id = null, cost = 0 where company_id = p_company and id = p_id;
  perform cloud_recompute_items(p_company, v_ids, auth.uid(), p_n);
end $$;

-- the checks an edit and a cancel share; returns the bill as it is now
create or replace function sale_changeable(p_company uuid, p_id uuid, p_version int, p_reason text) returns jsonb language plpgsql security definer set search_path = public as $$
declare s sales%rowtype; v_locked date; d jsonb;
begin
  select * into s from sales where company_id = p_company and id = p_id for update;
  if not found then raise exception 'NOT_FOUND: this sale does not exist'; end if;
  if s.status <> 'posted' then raise exception 'VALIDATION: this bill is already cancelled'; end if;
  if p_version is distinct from s.version then raise exception 'CONFLICT: someone else changed this bill. Open it again.'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'VALIDATION: write the reason'; end if;
  select locked_through into v_locked from accounting_locks where company_id = p_company;
  if v_locked is not null and s.posting_date <= v_locked then raise exception 'LOCKED: the books are locked up to %', v_locked; end if;
  perform sale_date_check(p_company, s.doc_date);
  if exists (select 1 from cloud_docs where company_id = p_company and coll = 'sale_returns' and not deleted and data ->> 'billId' = p_id::text) then
    raise exception 'VALIDATION: this bill has a return against it';
  end if;
  select data into d from cloud_docs where company_id = p_company and coll = 'bills' and id = p_id::text and not deleted;
  if d is null then raise exception 'CONFLICT: this bill was changed outside this screen'; end if;
  return d;
end $$;

create or replace function sale_create(p_company uuid, p_sale jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint; v_req uuid; old sales%rowtype; v_id uuid := gen_random_uuid(); r jsonb;
begin
  if p_sale is null or jsonb_typeof(p_sale) <> 'object' then raise exception 'VALIDATION: the sale must be an object'; end if;
  v_n := cloud_cmd_begin(p_company, 'sale', 'add');
  begin v_req := (p_sale ->> 'requestId')::uuid; exception when others then v_req := null; end;
  if v_req is null then raise exception 'VALIDATION: requestId is required'; end if;
  select * into old from sales where company_id = p_company and request_id = v_req;
  if found then return jsonb_build_object('id', old.id, 'no', old.no, 'total', old.total, 'repeat', true); end if;
  if nullif(p_sale ->> 'date', '') < company_today(p_company)::text and cmd_member(p_company) <> 'owner' then
    raise exception 'NOT_ALLOWED: only the owner can make a back-dated bill' using errcode = '42501';
  end if;
  perform sale_date_check(p_company, coalesce(nullif(p_sale ->> 'date', '')::date, company_today(p_company)));
  r := sale_post(p_company, p_sale, jsonb_build_object('id', v_id, 'n', v_n, 'req', v_req));
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail)
  values (p_company, auth.uid(), 'sale.create', 'sale', v_id, jsonb_build_object('no', r ->> 'no', 'total', r -> 'total', 'warning', r ->> 'warning'));
  return r;
end $$;

-- p_sale = the whole bill again, plus "reason" and "version" (the version that was opened)
create or replace function sale_update(p_company uuid, p_id uuid, p_sale jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint; s sales%rowtype; d jsonb; r jsonb; v_rates jsonb; v_ver int; v_date text;
begin
  if p_sale is null or jsonb_typeof(p_sale) <> 'object' then raise exception 'VALIDATION: the sale must be an object'; end if;
  v_n := cloud_cmd_begin(p_company, 'sale', 'edit');
  begin v_ver := (p_sale ->> 'version')::int; exception when others then v_ver := null; end;
  d := sale_changeable(p_company, p_id, v_ver, p_sale ->> 'reason');
  select * into s from sales where company_id = p_company and id = p_id;
  v_date := coalesce(nullif(p_sale ->> 'date', ''), s.doc_date::text);
  if v_date <> s.doc_date::text and cmd_member(p_company) <> 'owner' then raise exception 'NOT_ALLOWED: only the owner can change the bill date' using errcode = '42501'; end if;
  select coalesce(jsonb_object_agg(product_id, tax_rate), '{}'::jsonb) into v_rates from sale_lines where company_id = p_company and sale_id = p_id;
  insert into sale_versions (company_id, sale_id, version, action, reason, bill, user_id) values (p_company, p_id, s.version, 'edit', btrim(p_sale ->> 'reason'), d, auth.uid());
  perform sale_unpost(p_company, p_id, v_n);
  r := sale_post(p_company, p_sale || jsonb_build_object('date', v_date), jsonb_build_object('id', p_id, 'n', v_n, 'req', s.request_id, 'no', s.no, 'createdAt', d ->> 'createdAt',
         'incl', s.prices_include_tax, 'rates', v_rates, 'prevDue', case when coalesce(d ->> 'customerId', '') = coalesce(p_sale ->> 'customerId', '') then greatest(s.total - s.paid, 0) else 0 end));
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail)
  values (p_company, auth.uid(), 'sale.edit', 'sale', p_id, jsonb_build_object('no', s.no, 'was', s.total, 'now', r -> 'total', 'reason', btrim(p_sale ->> 'reason'), 'warning', r ->> 'warning'));
  return r || jsonb_build_object('version', s.version + 1);
end $$;

create or replace function sale_cancel(p_company uuid, p_id uuid, p_version int, p_reason text) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint; s sales%rowtype; d jsonb; v_doc jsonb; q record;
begin
  v_n := cloud_cmd_begin(p_company, 'sale', 'cancel');
  d := sale_changeable(p_company, p_id, p_version, p_reason);
  select * into s from sales where company_id = p_company and id = p_id;
  if coalesce((select settings -> 'payOpts' ->> 'sameDay' from companies where id = p_company), 'true') <> 'false' and s.doc_date <> company_today(p_company) then
    raise exception 'VALIDATION: this bill can be cancelled only on the day it was made. Make a return instead.';
  end if;
  insert into sale_versions (company_id, sale_id, version, action, reason, bill, user_id) values (p_company, p_id, s.version, 'cancel', btrim(p_reason), d, auth.uid());
  perform sale_unpost(p_company, p_id, v_n);
  -- the lines stay with the cancelled sale, as a record
  insert into sale_lines (company_id, sale_id, line_no, product_id, name, qty, rate, disc_pct, amount, tax_rate, tax, unit_cost, damaged)
  select p_company, p_id, x.n::int, p.id, x.l ->> 'name', (x.l ->> 'qty')::numeric, (x.l ->> 'rate')::numeric, coalesce((x.l ->> 'disc')::numeric, 0), (x.l ->> 'amount')::numeric,
         coalesce((x.l ->> 'taxRate')::numeric, 0), coalesce((x.l ->> 'tax')::numeric, 0), round(coalesce((x.l ->> 'cp')::numeric, 0), 4), coalesce(x.l ->> 'dmg', 'false') = 'true'
    from jsonb_array_elements(d -> 'items') with ordinality x(l, n) join products p on p.company_id = p_company and p.doc_id = x.l ->> 'itemId';
  v_doc := d || jsonb_build_object('cancelled', true, 'cancelReason', btrim(p_reason), 'cancelledAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
             'cancelledBy', jsonb_build_object('id', auth.uid(), 'name', coalesce((select name from memberships where company_id = p_company and user_id = auth.uid()), 'Staff')));
  perform cloud_cmd_put(p_company, 'cancelled_bills', p_id::text, v_doc, auth.uid(), v_n);
  for q in select id, data from cloud_docs where company_id = p_company and coll = 'quotations' and not deleted and data ->> 'convertedBillId' = p_id::text loop
    perform cloud_cmd_put(p_company, 'quotations', q.id, (q.data - 'convertedBillId') || '{"status":"open"}'::jsonb, auth.uid(), v_n);
  end loop;
  update sales set status = 'cancelled', cancelled_at = now(), cancel_reason = btrim(p_reason), version = version + 1 where company_id = p_company and id = p_id;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'sale.cancel', 'sale', p_id, jsonb_build_object('no', s.no, 'total', s.total, 'reason', btrim(p_reason)));
  return jsonb_build_object('id', p_id, 'no', s.no, 'status', 'cancelled', 'chg', v_n);
end $$;

-- an item that is on any sale (also a cancelled one) can not be deleted
create or replace function product_history(p_company uuid, p_id uuid) returns int language sql stable security definer set search_path = public as $$
  select cloud_item_history(p_company, p.doc_id)
       + (select count(*)::int from journal_lines l join journal_entries e on e.company_id = l.company_id and e.id = l.entry_id
           where l.company_id = p_company and l.party_ref = p_id::text and e.source_type <> 'product_opening')
       + (select count(*)::int from sale_lines x where x.company_id = p_company and x.product_id = p_id)
    from products p where p.company_id = p_company and p.id = p_id;
$$;

revoke all on function partner_due(uuid, uuid), sale_bank_add(uuid, text, numeric, bigint), sale_post(uuid, jsonb, jsonb), sale_unpost(uuid, uuid, bigint), sale_changeable(uuid, uuid, int, text), sale_date_check(uuid, date) from public, anon, authenticated;
revoke all on function sale_create(uuid, jsonb), sale_update(uuid, uuid, jsonb), sale_cancel(uuid, uuid, int, text) from public, anon;
grant execute on function sale_create(uuid, jsonb), sale_update(uuid, uuid, jsonb), sale_cancel(uuid, uuid, int, text) to authenticated;
