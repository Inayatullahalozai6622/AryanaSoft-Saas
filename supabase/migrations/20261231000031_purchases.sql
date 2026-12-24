-- 0031: PURCHASE BILL on the server (step 6a). purchase_create does everything in ONE transaction: number, supplier,
-- duplicate supplier invoice (refused), stock lots with expiry, landed cost (discount and transport inside the cost),
-- input tax, cash / bank / credit, journal, and the new sale price of the items. Needs 0029.
do $$
declare d text; f regprocedure;
  a text := 'fifo_num(fifo_nn(it -> ''cp'', it -> ''rate'')) * factor';
  b text := 'case when it ? ''netCost'' then fifo_num(it -> ''netCost'') else fifo_num(fifo_nn(it -> ''cp'', it -> ''rate'')) * factor end';
begin
  if to_regclass('sale_versions') is null then raise exception 'RUN MIGRATION 0029 FIRST'; end if;
  -- the costing engine: a purchase line that carries its own landed unit cost is used as it is
  select oid::regprocedure into f from pg_proc where position(a in prosrc) > 0 limit 1;
  if f is null then raise exception 'the costing engine is not the expected one'; end if;
  d := pg_get_functiondef(f);
  if position('''netCost''' in d) = 0 then execute replace(d, a, b); end if;
end $$;

create table if not exists purchases (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  request_id uuid not null,
  no text not null,
  doc_date date not null,
  posting_date date not null,
  partner_id uuid not null,
  supplier_name text not null,
  supplier_invoice_no text not null default '',
  status text not null default 'posted' check (status in ('posted', 'cancelled')),
  version int not null default 1,
  sub_total numeric(18,2) not null, discount numeric(18,2) not null, extra numeric(18,2) not null, tax numeric(18,2) not null,
  total numeric(18,2) not null check (total >= 0), paid numeric(18,2) not null check (paid >= 0),
  prices_include_tax boolean not null default false,
  entry_id uuid,
  cancelled_at timestamptz, cancel_reason text,
  created_at timestamptz not null default now(), created_by uuid,
  unique (company_id, request_id), unique (company_id, no), unique (company_id, id),
  foreign key (company_id, partner_id) references partners (company_id, id)
);
create unique index if not exists purchases_supplier_invoice on purchases (company_id, partner_id, lower(supplier_invoice_no)) where supplier_invoice_no <> '' and status = 'posted';
create index if not exists purchases_by_date on purchases (company_id, doc_date desc, id);

create table if not exists purchase_lines (
  company_id uuid not null, purchase_id uuid not null, line_no int not null,
  product_id uuid not null references products (id),
  name text not null,
  qty numeric(18,3) not null check (qty > 0),
  rate numeric(18,4) not null check (rate > 0),
  amount numeric(18,2) not null,
  bill_discount numeric(18,2) not null default 0,
  extra_share numeric(18,2) not null default 0,
  tax_rate numeric(7,4) not null default 0,
  tax numeric(18,2) not null default 0,
  unit_cost numeric(18,6) not null,
  expiry date,
  primary key (company_id, purchase_id, line_no),
  foreign key (company_id, purchase_id) references purchases (company_id, id) on delete cascade
);
create index if not exists purchase_lines_by_product on purchase_lines (company_id, product_id);

alter table purchases enable row level security;
alter table purchase_lines enable row level security;
drop policy if exists read_own_company on purchases;      create policy read_own_company on purchases      for select using (is_member(company_id));
drop policy if exists read_own_company on purchase_lines; create policy read_own_company on purchase_lines for select using (is_member(company_id));
revoke all on purchases, purchase_lines from anon;
revoke insert, update, delete, truncate on purchases, purchase_lines from authenticated;

-- writes a purchase completely. p_ctx: {id, n, req, no?, createdAt?, incl?, rates?}; the callers have checked the rights
create or replace function purchase_post(p_company uuid, p_bill jsonb, p_ctx jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_n bigint := (p_ctx ->> 'n')::bigint; v_id uuid := (p_ctx ->> 'id')::uuid; v_no text := p_ctx ->> 'no'; v_today date := company_today(p_company); v_date date; v_locked date;
  v_set jsonb; v_taxon boolean; v_incl boolean; v_def text; v_sup partners%rowtype; v_inv text; v_dupno text;
  l jsonb; p products%rowtype; v_lines jsonb := '[]'::jsonb; v_i int; v_qty numeric; v_rate numeric; v_amt numeric; v_tr numeric; v_tc jsonb; v_exp date; v_sp numeric; v_low numeric;
  v_sub numeric := 0; v_disc numeric; v_dv numeric; v_extra numeric; v_share numeric; v_left numeric; v_ex numeric; v_exleft numeric;
  v_tax numeric := 0; v_net numeric := 0; v_total numeric; v_cash numeric; v_bank numeric := 0; v_paid numeric; v_banks jsonb := '[]'::jsonb; b jsonb; v_bn text; v_a numeric;
  v_now text := coalesce(p_ctx ->> 'createdAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  v_doc jsonb; v_mid text; v_stock numeric; v_ids text[]; v_j jsonb; v_entry jsonb; v_due date; v_soa date;
begin
  begin v_date := coalesce(nullif(p_bill ->> 'date', '')::date, v_today); v_due := nullif(p_bill ->> 'dueDate', '')::date; v_soa := nullif(p_bill ->> 'soaDate', '')::date;
  exception when others then raise exception 'VALIDATION: the date is not valid'; end;
  if v_date > v_today then raise exception 'VALIDATION: the bill date can not be in the future'; end if;
  select locked_through into v_locked from accounting_locks where company_id = p_company;
  if v_locked is not null and v_date <= v_locked then raise exception 'LOCKED: the books are locked up to %', v_locked; end if;

  select coalesce(settings, '{}'::jsonb) into v_set from companies where id = p_company;
  v_taxon := coalesce(v_set ->> 'taxEnabled', 'false') = 'true';
  v_incl := v_taxon and coalesce(v_set ->> 'pricesIncludeTax', 'false') = 'true';
  if p_ctx ? 'incl' then v_incl := (p_ctx ->> 'incl')::boolean; end if;
  v_def := v_set ->> 'defaultTaxRateId';

  select * into v_sup from partners where company_id = p_company and id::text = p_bill ->> 'supplierId' and is_supplier;
  if not found then raise exception 'VALIDATION: select the supplier'; end if;
  if v_sup.status <> 'active' then raise exception 'VALIDATION: this supplier is inactive'; end if;
  v_inv := left(btrim(coalesce(p_bill ->> 'supplierInvoiceNo', '')), 60);
  if v_inv <> '' then
    select no into v_dupno from purchases where company_id = p_company and partner_id = v_sup.id and lower(supplier_invoice_no) = lower(v_inv) and status = 'posted' and id <> v_id;
    if found then raise exception 'DUPLICATE: supplier invoice % is already recorded for % (bill %)', v_inv, v_sup.name, v_dupno; end if;
  end if;

  if jsonb_typeof(p_bill -> 'items') is distinct from 'array' or jsonb_array_length(p_bill -> 'items') = 0 then raise exception 'VALIDATION: add at least one item'; end if;
  if jsonb_array_length(p_bill -> 'items') > 300 then raise exception 'VALIDATION: too many lines on one bill'; end if;
  v_i := 0;
  for l in select * from jsonb_array_elements(p_bill -> 'items') loop
    v_i := v_i + 1;
    select * into p from products where company_id = p_company and doc_id = l ->> 'itemId';
    if not found then raise exception 'VALIDATION: line %: this item does not exist', v_i; end if;
    if p.status <> 'active' then raise exception 'VALIDATION: % is inactive', p.name; end if;
    v_qty := product_num(l ->> 'qty', 'Quantity', 3); v_rate := product_num(l ->> 'rate', 'Purchase price', 4);
    v_sp := product_num(l ->> 'salePrice', 'Sale price', 4); v_low := product_num(l ->> 'lowAlert', 'Low stock alert', 3);
    if v_qty <= 0 then raise exception 'VALIDATION: % has no quantity', p.name; end if;
    if v_rate <= 0 then raise exception 'VALIDATION: % has no purchase price', p.name; end if;
    begin v_exp := nullif(l ->> 'expiry', '')::date; exception when others then raise exception 'VALIDATION: the expiry date of % is not valid', p.name; end;
    if p.track_expiry and v_exp is null then raise exception 'VALIDATION: enter the expiry date of %', p.name; end if;
    v_amt := round(v_qty * v_rate, 2); v_sub := v_sub + v_amt;
    v_tr := 0;
    if v_taxon then select coalesce((select rate from tax_rates where company_id = p_company and id::text = coalesce(p.tax_rate_id::text, v_def)), 0) into v_tr; end if;
    if p_ctx -> 'rates' ? p.id::text then v_tr := (p_ctx -> 'rates' ->> p.id::text)::numeric; end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('pid', p.id, 'itemId', p.doc_id, 'name', p.name, 'qty', v_qty, 'rate', v_rate, 'amount', v_amt,
      'taxRate', v_tr, 'expiry', coalesce(v_exp::text, ''), 'sp', v_sp, 'low', v_low));
  end loop;

  v_dv := product_num(p_bill ->> 'discVal', 'Discount', 4); v_extra := product_num(p_bill ->> 'extra', 'Transport / extra', 2);
  v_disc := least(v_sub, round(case when coalesce(p_bill ->> 'discType', 'pct') = 'pct' then v_sub * v_dv / 100 else v_dv end, 2));
  v_left := v_disc; v_exleft := v_extra;
  for v_i in 0 .. jsonb_array_length(v_lines) - 1 loop
    l := v_lines -> v_i; v_amt := (l ->> 'amount')::numeric;
    if v_i = jsonb_array_length(v_lines) - 1 then v_share := v_left; v_ex := v_exleft;
    else
      v_share := case when v_sub > 0 then least(v_left, round(v_disc * v_amt / v_sub, 2)) else 0 end;
      v_ex := case when v_sub > 0 then least(v_exleft, round(v_extra * v_amt / v_sub, 2)) else 0 end;
    end if;
    v_left := v_left - v_share; v_exleft := v_exleft - v_ex;
    v_tc := tax_calc(greatest(v_amt - v_share, 0), (l ->> 'taxRate')::numeric, v_incl);
    v_tax := v_tax + (v_tc ->> 'tax')::numeric; v_net := v_net + (v_tc ->> 'net')::numeric;
    v_lines := jsonb_set(v_lines, array[v_i::text], l || jsonb_build_object('share', v_share, 'ex', v_ex, 'tax', (v_tc ->> 'tax')::numeric,
      'netCost', round(((v_tc ->> 'net')::numeric + v_ex) / (l ->> 'qty')::numeric, 6)));
  end loop;
  v_total := v_net + v_tax + v_extra;

  v_cash := product_num(p_bill ->> 'cash', 'Cash', 2);
  for b in select * from jsonb_array_elements(case when jsonb_typeof(p_bill -> 'banks') = 'array' then p_bill -> 'banks' else '[]'::jsonb end) loop
    v_a := product_num(b ->> 'amount', 'Bank amount', 2); continue when v_a = 0;
    select data ->> 'name' into v_bn from cloud_docs where company_id = p_company and coll = 'banks' and id = b ->> 'bankId' and not deleted;
    if not found then raise exception 'VALIDATION: the bank does not exist'; end if;
    v_bank := v_bank + v_a; v_banks := v_banks || jsonb_build_array(jsonb_build_object('bankId', b ->> 'bankId', 'amount', v_a, 'name', v_bn));
  end loop;
  v_paid := v_cash + v_bank;       -- more than the total = advance to the supplier

  if v_no is null then v_no := cloud_next_number(p_company, 'purchase'); end if;
  insert into purchases (id, company_id, request_id, no, doc_date, posting_date, partner_id, supplier_name, supplier_invoice_no, sub_total, discount, extra, tax, total, paid, prices_include_tax, created_by)
  values (v_id, p_company, (p_ctx ->> 'req')::uuid, v_no, v_date, v_date, v_sup.id, v_sup.name, v_inv, v_sub, v_disc, v_extra, v_tax, v_total, v_paid, v_incl, auth.uid())
  on conflict (id) do update set doc_date = excluded.doc_date, posting_date = excluded.posting_date, partner_id = excluded.partner_id, supplier_name = excluded.supplier_name,
    supplier_invoice_no = excluded.supplier_invoice_no, sub_total = excluded.sub_total, discount = excluded.discount, extra = excluded.extra, tax = excluded.tax,
    total = excluded.total, paid = excluded.paid, version = purchases.version + 1;

  v_doc := jsonb_build_object('id', v_id::text, 'no', v_no, 'type', 'purchase', 'serverPurchase', true, 'supplierId', v_sup.id::text, 'supplierName', v_sup.name,
    'phone', left(coalesce(p_bill ->> 'phone', v_sup.phone, ''), 40), 'address', left(coalesce(p_bill ->> 'address', v_sup.address, ''), 300),
    'items', (select jsonb_agg(jsonb_build_object('itemId', x ->> 'itemId', 'name', x ->> 'name', 'qty', (x ->> 'qty')::numeric, 'rate', (x ->> 'rate')::numeric, 'cp', (x ->> 'rate')::numeric,
                 'rp', (x ->> 'sp')::numeric, 'amount', (x ->> 'amount')::numeric, 'netCost', (x ->> 'netCost')::numeric, 'taxRate', (x ->> 'taxRate')::numeric, 'tax', (x ->> 'tax')::numeric)
                 || case when x ->> 'expiry' <> '' then jsonb_build_object('expiry', x ->> 'expiry') else '{}'::jsonb end order by n) from jsonb_array_elements(v_lines) with ordinality t(x, n)),
    'subTotal', v_sub, 'discType', coalesce(p_bill ->> 'discType', 'pct'), 'discVal', v_dv, 'discAmt', v_disc, 'extraCharges', v_extra, 'taxAmt', v_tax, 'pricesIncludeTax', v_incl,
    'netTotal', v_total, 'netPaid', v_paid, 'splitEnabled', v_cash > 0 and v_bank > 0, 'cashAmt', v_cash, 'bankAmt', v_bank, 'bankId', coalesce(v_banks -> 0 ->> 'bankId', ''),
    'bankSplits', (select coalesce(jsonb_agg(x - 'name'), '[]'::jsonb) from jsonb_array_elements(v_banks) x), 'remaining', v_total - v_paid,
    'comments', left(coalesce(p_bill ->> 'comments', ''), 500), 'printOpt', coalesce(p_bill ->> 'printSize', ''), 'date', v_date::text, 'createdAt', v_now)
    || case when v_inv <> '' then jsonb_build_object('supplierInvoiceNo', v_inv) else '{}'::jsonb end
    || case when v_soa is not null then jsonb_build_object('soaDate', v_soa::text) else '{}'::jsonb end
    || case when v_due is not null then jsonb_build_object('dueDate', v_due::text) else '{}'::jsonb end
    || case when nullif(p_bill ->> 'poId', '') is not null then jsonb_build_object('poId', p_bill ->> 'poId', 'poNo', coalesce(p_bill ->> 'poNo', '')) else '{}'::jsonb end;
  perform cloud_cmd_put(p_company, 'bills', v_id::text, v_doc, auth.uid(), v_n);

  v_i := 0;
  for l in select * from jsonb_array_elements(v_lines) loop
    v_i := v_i + 1;
    insert into purchase_lines (company_id, purchase_id, line_no, product_id, name, qty, rate, amount, bill_discount, extra_share, tax_rate, tax, unit_cost, expiry)
    values (p_company, v_id, v_i, (l ->> 'pid')::uuid, l ->> 'name', (l ->> 'qty')::numeric, (l ->> 'rate')::numeric, (l ->> 'amount')::numeric, (l ->> 'share')::numeric,
            (l ->> 'ex')::numeric, (l ->> 'taxRate')::numeric, (l ->> 'tax')::numeric, (l ->> 'netCost')::numeric, nullif(l ->> 'expiry', '')::date);

    select coalesce(cloud_jnum(data -> 'stock'), 0)::numeric into v_stock from cloud_docs where company_id = p_company and coll = 'inventory' and id = l ->> 'itemId';
    v_stock := coalesce(v_stock, 0) + coalesce((select sum((x ->> 'qty')::numeric) from jsonb_array_elements(v_lines) with ordinality t(x, n) where x ->> 'itemId' = l ->> 'itemId' and n < v_i), 0);
    v_mid := gen_random_uuid()::text;
    perform cloud_cmd_put(p_company, 'stock_movements', v_mid, jsonb_build_object('id', v_mid, 'itemId', l ->> 'itemId', 'type', 'in', 'qty', (l ->> 'qty')::numeric, 'source', 'purchase',
      'sourceId', v_id::text, 'sourceNo', v_no, 'note', 'Purchase #' || v_no || ' — ' || v_sup.name, 'prevStock', v_stock, 'newStock', v_stock + (l ->> 'qty')::numeric,
      'date', v_date::text, 'createdAt', v_now), auth.uid(), v_n);

    -- a new sale price / low-stock alert typed on the bill
    v_sp := (l ->> 'sp')::numeric; v_low := (l ->> 'low')::numeric;
    if v_sp > 0 or v_low > 0 then
      select * into p from products where company_id = p_company and id = (l ->> 'pid')::uuid;
      update products set sale_price = case when v_sp > 0 then v_sp else sale_price end, low_alert = case when v_low > 0 then v_low else low_alert end,
        updated_at = now(), updated_by = auth.uid() where company_id = p_company and id = p.id;
      perform product_project(p_company, p.id, v_n, false);
      if v_sp > 0 then perform product_price_log(p_company, p.doc_id, p.sale_price, v_sp, 'Purchase Bill', v_no, v_n); end if;
    end if;
  end loop;

  select array_agg(distinct x ->> 'itemId') into v_ids from jsonb_array_elements(v_lines) x;
  perform cloud_recompute_items(p_company, v_ids, auth.uid(), v_n);

  if v_cash > 0 then
    v_mid := gen_random_uuid()::text;
    perform cloud_cmd_put(p_company, 'cashbook', v_mid, jsonb_build_object('id', v_mid, 'type', 'out', 'amount', v_cash, 'transaction', 'Payment to Supplier',
      'detail', v_sup.name || ' — #' || v_no, 'note', v_doc ->> 'comments', 'ref', 'purchase-' || v_id, 'date', v_date::text, 'createdAt', v_now), auth.uid(), v_n);
  end if;
  for b in select * from jsonb_array_elements(v_banks) loop
    v_mid := gen_random_uuid()::text;
    perform cloud_cmd_put(p_company, 'bank_transactions', v_mid, jsonb_build_object('id', v_mid, 'bankId', b ->> 'bankId', 'type', 'out', 'amount', (b ->> 'amount')::numeric,
      'transaction', 'Payment to Supplier', 'detail', v_sup.name || ' — #' || v_no || ' (' || coalesce(b ->> 'name', 'Bank') || ')', 'note', v_doc ->> 'comments',
      'ref', 'purchase-' || v_id, 'date', v_date::text, 'createdAt', v_now), auth.uid(), v_n);
    perform sale_bank_add(p_company, b ->> 'bankId', -(b ->> 'amount')::numeric, v_n);
  end loop;

  -- journal: stock at landed cost + input tax = cash + bank + what we still owe (an overpayment is our advance)
  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_j from (
    select jsonb_build_object('account', a, 'debit', d, 'credit', c, 'party', who) x from (values
      ('stock', v_total - v_tax, 0::numeric, null::text),
      ('tax_input', v_tax, 0, null),
      ('cash', 0, v_cash, null),
      ('payable', greatest(v_paid - v_total, 0), greatest(v_total - v_paid, 0), v_sup.id::text)) t(a, d, c, who) where d > 0 or c > 0
    union all
    select jsonb_build_object('account', 'bank', 'debit', 0, 'credit', (z ->> 'amount')::numeric, 'party', z ->> 'bankId') from jsonb_array_elements(v_banks) z) y;
  if jsonb_array_length(v_j) > 0 then
    v_entry := journal_post(p_company, jsonb_build_object('date', v_date, 'memo', 'Purchase ' || v_no || ' - ' || v_sup.name, 'source_type', 'purchase', 'source_id', v_id::text, 'lines', v_j));
  end if;
  update purchases set entry_id = (v_entry ->> 'id')::uuid where company_id = p_company and id = v_id;

  select data into v_doc from cloud_docs where company_id = p_company and coll = 'bills' and id = v_id::text;
  return jsonb_build_object('id', v_id, 'no', v_no, 'total', v_total, 'tax', v_tax, 'bill', v_doc, 'chg', v_n);
end $$;

create or replace function purchase_create(p_company uuid, p_bill jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint; v_req uuid; old purchases%rowtype; v_id uuid := gen_random_uuid(); r jsonb;
begin
  if p_bill is null or jsonb_typeof(p_bill) <> 'object' then raise exception 'VALIDATION: the bill must be an object'; end if;
  v_n := cloud_cmd_begin(p_company, 'purchase', 'add');
  begin v_req := (p_bill ->> 'requestId')::uuid; exception when others then v_req := null; end;
  if v_req is null then raise exception 'VALIDATION: requestId is required'; end if;
  select * into old from purchases where company_id = p_company and request_id = v_req;
  if found then return jsonb_build_object('id', old.id, 'no', old.no, 'total', old.total, 'repeat', true); end if;
  if nullif(p_bill ->> 'date', '') < company_today(p_company)::text and cmd_member(p_company) <> 'owner' then
    raise exception 'NOT_ALLOWED: only the owner can make a back-dated bill' using errcode = '42501';
  end if;
  perform sale_date_check(p_company, coalesce(nullif(p_bill ->> 'date', '')::date, company_today(p_company)));
  r := purchase_post(p_company, p_bill, jsonb_build_object('id', v_id, 'n', v_n, 'req', v_req));
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail)
  values (p_company, auth.uid(), 'purchase.create', 'purchase', v_id, jsonb_build_object('no', r ->> 'no', 'total', r -> 'total'));
  return r;
end $$;

-- an item that is on a purchase can not be deleted
create or replace function product_history(p_company uuid, p_id uuid) returns int language sql stable security definer set search_path = public as $$
  select cloud_item_history(p_company, p.doc_id)
       + (select count(*)::int from journal_lines l join journal_entries e on e.company_id = l.company_id and e.id = l.entry_id
           where l.company_id = p_company and l.party_ref = p_id::text and e.source_type <> 'product_opening')
       + (select count(*)::int from sale_lines x where x.company_id = p_company and x.product_id = p_id)
       + (select count(*)::int from purchase_lines x where x.company_id = p_company and x.product_id = p_id)
    from products p where p.company_id = p_company and p.id = p_id;
$$;

revoke all on function purchase_post(uuid, jsonb, jsonb) from public, anon, authenticated;
revoke all on function purchase_create(uuid, jsonb) from public, anon;
grant execute on function purchase_create(uuid, jsonb) to authenticated;
