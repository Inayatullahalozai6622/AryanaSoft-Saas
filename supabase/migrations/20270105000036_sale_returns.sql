-- 0036: SALE RETURN on the server (step 7a): create, edit, cancel. Always against a server sale. The customer gets back what was
-- really charged (line and bill discount, tax); goods come back at the cost they left at. Needs 0029.
do $$ begin if to_regclass('sale_versions') is null then raise exception 'RUN MIGRATION 0029 FIRST'; end if; end $$;

create table if not exists sale_returns (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  request_id uuid not null,
  no text not null,
  sale_id uuid not null,
  doc_date date not null, posting_date date not null,
  partner_id uuid,
  status text not null default 'posted' check (status in ('posted', 'cancelled')),
  version int not null default 1,
  gross numeric(18,2) not null, deduction numeric(18,2) not null, tax numeric(18,2) not null, net numeric(18,2) not null,
  cash numeric(18,2) not null, bank numeric(18,2) not null, balance_adjust numeric(18,2) not null, cost numeric(18,2) not null default 0,
  reason text not null default '', note text not null default '',
  entry_id uuid, cancelled_at timestamptz, cancel_reason text,
  created_at timestamptz not null default now(), created_by uuid,
  unique (company_id, request_id), unique (company_id, no), unique (company_id, id),
  foreign key (company_id, sale_id) references sales (company_id, id) on delete cascade
);
create index if not exists sale_returns_by_sale on sale_returns (company_id, sale_id);
create table if not exists sale_return_lines (
  company_id uuid not null, return_id uuid not null, line_no int not null,
  product_id uuid not null references products (id),
  name text not null,
  qty numeric(18,3) not null check (qty > 0),
  dmg_qty numeric(18,3) not null default 0 check (dmg_qty >= 0),
  damaged_line boolean not null default false,
  unit_price numeric(18,6) not null, amount numeric(18,2) not null, tax numeric(18,2) not null default 0, unit_cost numeric(18,4) not null default 0,
  primary key (company_id, return_id, line_no),
  foreign key (company_id, return_id) references sale_returns (company_id, id) on delete cascade
);
create index if not exists sale_return_lines_by_product on sale_return_lines (company_id, product_id);
create table if not exists sale_return_versions (
  company_id uuid not null, return_id uuid not null, version int not null, action text not null, reason text not null,
  doc jsonb not null, user_id uuid, at timestamptz not null default now(),
  primary key (company_id, return_id, version),
  foreign key (company_id, return_id) references sale_returns (company_id, id) on delete cascade
);
alter table sale_returns enable row level security; alter table sale_return_lines enable row level security; alter table sale_return_versions enable row level security;
drop policy if exists read_own_company on sale_returns; create policy read_own_company on sale_returns for select using (is_member(company_id));
drop policy if exists read_own_company on sale_return_lines; create policy read_own_company on sale_return_lines for select using (is_member(company_id));
drop policy if exists read_own_company on sale_return_versions; create policy read_own_company on sale_return_versions for select using (is_member(company_id));
revoke all on sale_returns, sale_return_lines, sale_return_versions from anon;
revoke insert, update, delete, truncate on sale_returns, sale_return_lines, sale_return_versions from authenticated;
drop trigger if exists sale_return_cmd_flag on sale_return_versions;
create trigger sale_return_cmd_flag before insert on sale_return_versions for each row execute function sale_unpost_flag();

-- a server return document changes only through the commands
create or replace function return_doc_guard() returns trigger language plpgsql set search_path = public as $$
declare k text;
begin
  if coalesce(current_setting('aryana.sale_cmd', true), '') = 'on' then return new; end if;
  if old.coll <> 'sale_returns' or old.deleted or coalesce(old.data ->> 'serverReturn', '') <> 'true' then return new; end if;
  if not new.deleted then
    foreach k in array array['serverReturn', 'refNo', 'date', 'billId', 'customerId', 'netRefundable', 'cashRefund', 'bankRefund', 'soaAdjust'] loop
      if new.data -> k is distinct from old.data -> k then raise exception 'SERVER_BILL: this return can only be changed with Edit on the Return History'; end if;
    end loop;
    if (select jsonb_agg(jsonb_build_array(x ->> 'itemId', (x ->> 'returnQty')::numeric, (x ->> 'dmgQty')::numeric) order by n) from jsonb_array_elements(new.data -> 'items') with ordinality t(x, n))
       is distinct from (select jsonb_agg(jsonb_build_array(x ->> 'itemId', (x ->> 'returnQty')::numeric, (x ->> 'dmgQty')::numeric) order by n) from jsonb_array_elements(old.data -> 'items') with ordinality t(x, n)) then
      raise exception 'SERVER_BILL: this return can only be changed with Edit on the Return History';
    end if;
    return new;
  end if;
  raise exception 'SERVER_BILL: this return can only be cancelled from the Return History';
end $$;
drop trigger if exists return_doc_guard on cloud_docs;
create trigger return_doc_guard before update on cloud_docs for each row execute function return_doc_guard();

-- writes a return completely. p_ctx: {id, n, req, no?, createdAt?, date}; the callers have checked the rights
create or replace function sale_return_post(p_company uuid, p_ret jsonb, p_ctx jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_n bigint := (p_ctx ->> 'n')::bigint; v_id uuid := (p_ctx ->> 'id')::uuid; v_no text := p_ctx ->> 'no'; v_date date := (p_ctx ->> 'date')::date; v_locked date;
  s sales%rowtype; l jsonb; a record; r_prev record; v_lines jsonb := '[]'::jsonb; v_q numeric; v_dq numeric; v_isd boolean; v_amt numeric; v_tax_l numeric; v_seen text[] := '{}';
  v_gross numeric := 0; v_tax numeric := 0; v_cost numeric := 0; v_ded numeric; v_net numeric; v_cash numeric; v_bank numeric; v_adj numeric; v_bk text; v_bn text;
  v_now text := coalesce(p_ctx ->> 'createdAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  v_doc jsonb; v_mid text; v_stock numeric; v_ids text[]; v_j jsonb; v_entry jsonb; v_i int := 0; v_detail text;
begin
  select locked_through into v_locked from accounting_locks where company_id = p_company;
  if v_locked is not null and v_date <= v_locked then raise exception 'LOCKED: the books are locked up to %', v_locked; end if;
  select * into s from sales where company_id = p_company and id::text = p_ret ->> 'billId' for update;
  if not found then raise exception 'VALIDATION: select the sale bill that is being returned'; end if;
  if s.status <> 'posted' then raise exception 'VALIDATION: this bill is cancelled'; end if;
  if v_date < s.doc_date then raise exception 'VALIDATION: a return can not be dated before its sale'; end if;
  if jsonb_typeof(p_ret -> 'items') is distinct from 'array' or jsonb_array_length(p_ret -> 'items') = 0 then raise exception 'VALIDATION: enter the return quantity for at least one item'; end if;

  for l in select * from jsonb_array_elements(p_ret -> 'items') loop
    v_isd := coalesce(l ->> 'dmgLine', 'false') = 'true';
    v_q := product_num(l ->> 'qty', 'Return quantity', 3);
    v_dq := case when v_isd then 0 else product_num(l ->> 'dmgQty', 'Damaged quantity', 3) end;
    if v_q <= 0 then continue; end if;
    if (coalesce(l ->> 'itemId', '') || v_isd::text) = any (v_seen) then raise exception 'VALIDATION: an item is listed twice'; end if;
    v_seen := v_seen || (coalesce(l ->> 'itemId', '') || v_isd::text);
    -- what was sold of this item on this bill (two lines of one item are added together)
    select p.id pid, p.doc_id, max(x.name) name, sum(x.qty) qty, sum(x.amount - x.bill_discount + case when s.prices_include_tax then 0 else x.tax end) charged,
           sum(x.tax) tax, sum(x.qty * x.unit_cost) cost
      into a from sale_lines x join products p on p.id = x.product_id
     where x.company_id = p_company and x.sale_id = s.id and p.doc_id = l ->> 'itemId' and x.damaged = v_isd group by p.id, p.doc_id;
    if not found then raise exception 'VALIDATION: this item is not on the bill'; end if;
    select coalesce(sum(x.qty), 0) qty, coalesce(sum(x.amount), 0) amount, coalesce(sum(x.tax), 0) tax into r_prev
      from sale_return_lines x join sale_returns h on h.company_id = x.company_id and h.id = x.return_id
     where x.company_id = p_company and h.sale_id = s.id and h.status = 'posted' and h.id <> v_id and x.product_id = a.pid and x.damaged_line = v_isd;
    if v_q > a.qty - r_prev.qty then raise exception 'VALIDATION: only % of % can still be returned', round(a.qty - r_prev.qty, 3), a.name; end if;
    if v_dq > v_q then raise exception 'VALIDATION: the damaged quantity of % is more than the returned quantity', a.name; end if;
    -- the last piece takes the rest, so rounding never loses or adds money
    if v_q = a.qty - r_prev.qty then v_amt := a.charged - r_prev.amount; v_tax_l := a.tax - r_prev.tax;
    else v_amt := round(a.charged * v_q / a.qty, 2); v_tax_l := round(a.tax * v_q / a.qty, 2); end if;
    v_gross := v_gross + v_amt; v_tax := v_tax + v_tax_l; v_cost := v_cost + v_q * (a.cost / a.qty);
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('pid', a.pid, 'itemId', a.doc_id, 'name', a.name, 'qty', v_q, 'dmg', v_dq, 'isd', v_isd,
      'price', round(v_amt / v_q, 6), 'amount', v_amt, 'tax', v_tax_l, 'cost', round(a.cost / a.qty, 4)));
  end loop;
  if jsonb_array_length(v_lines) = 0 then raise exception 'VALIDATION: enter the return quantity for at least one item'; end if;
  v_cost := round(v_cost, 2);

  v_ded := least(v_gross, round(product_num(p_ret ->> 'discRs', 'Deduction', 2) + v_gross * least(product_num(p_ret ->> 'discPct', 'Deduction percent', 4), 100) / 100, 2));
  v_net := v_gross - v_ded;
  v_cash := product_num(p_ret ->> 'cashRefund', 'Cash refund', 2); v_bank := product_num(p_ret ->> 'bankRefund', 'Bank refund', 2);
  if v_cash + v_bank > v_net then raise exception 'VALIDATION: cash + bank can not be more than the refundable amount %', v_net; end if;
  v_adj := v_net - v_cash - v_bank;
  if s.partner_id is null and v_adj <> 0 then raise exception 'VALIDATION: this was a walk-in sale, so the full refund % must be paid out now', v_net; end if;
  v_bk := null;
  if v_bank > 0 then
    v_bk := p_ret ->> 'bankId';
    select data ->> 'name' into v_bn from cloud_docs where company_id = p_company and coll = 'banks' and id = v_bk and not deleted;
    if not found then raise exception 'VALIDATION: the bank does not exist'; end if;
  end if;

  if v_no is null then v_no := cloud_next_number(p_company, 'sale_return'); end if;
  insert into sale_returns (id, company_id, request_id, no, sale_id, doc_date, posting_date, partner_id, gross, deduction, tax, net, cash, bank, balance_adjust, reason, note, created_by)
  values (v_id, p_company, (p_ctx ->> 'req')::uuid, v_no, s.id, v_date, v_date, s.partner_id, v_gross, v_ded, v_tax, v_net, v_cash, v_bank, v_adj,
          left(coalesce(p_ret ->> 'reason', ''), 120), left(coalesce(p_ret ->> 'note', ''), 500), auth.uid())
  on conflict (id) do update set gross = excluded.gross, deduction = excluded.deduction, tax = excluded.tax, net = excluded.net, cash = excluded.cash, bank = excluded.bank,
    balance_adjust = excluded.balance_adjust, reason = excluded.reason, note = excluded.note, version = sale_returns.version + 1;

  v_doc := jsonb_build_object('id', v_id::text, 'serverReturn', true, 'refNo', v_no, 'billId', s.id::text, 'billNo', s.no, 'customerId', coalesce(s.partner_id::text, 'walk-in'), 'customerName', s.customer_name,
    'items', (select jsonb_agg(jsonb_build_object('itemId', x ->> 'itemId', 'name', x ->> 'name', 'rate', (x ->> 'price')::numeric, 'returnQty', (x ->> 'qty')::numeric,
                 'dmgQty', (x ->> 'dmg')::numeric, 'dmgLine', (x ->> 'isd')::boolean, 'returnPrice', (x ->> 'amount')::numeric) order by n) from jsonb_array_elements(v_lines) with ordinality t(x, n)),
    'subTotal', v_gross, 'discRs', product_num(p_ret ->> 'discRs', 'Deduction', 2), 'discPct', product_num(p_ret ->> 'discPct', 'Deduction percent', 4), 'totalDisc', v_ded,
    'taxAmt', v_tax, 'netRefundable', v_net, 'cashRefund', v_cash, 'bankRefund', v_bank, 'bankId', v_bk, 'soaAdjust', v_adj,
    'reason', left(coalesce(p_ret ->> 'reason', ''), 120), 'note', left(coalesce(p_ret ->> 'note', ''), 500), 'date', v_date::text, 'createdAt', v_now)
    || case when coalesce(p_ret ->> 'soaDate', '') <> '' then jsonb_build_object('soaDate', p_ret ->> 'soaDate') else '{}'::jsonb end;
  perform cloud_cmd_put(p_company, 'sale_returns', v_id::text, v_doc, auth.uid(), v_n);

  for l in select * from jsonb_array_elements(v_lines) loop
    v_i := v_i + 1;
    insert into sale_return_lines (company_id, return_id, line_no, product_id, name, qty, dmg_qty, damaged_line, unit_price, amount, tax, unit_cost)
    values (p_company, v_id, v_i, (l ->> 'pid')::uuid, l ->> 'name', (l ->> 'qty')::numeric, (l ->> 'dmg')::numeric, (l ->> 'isd')::boolean, (l ->> 'price')::numeric,
            (l ->> 'amount')::numeric, (l ->> 'tax')::numeric, (l ->> 'cost')::numeric);
    v_q := case when (l ->> 'isd')::boolean then 0 else (l ->> 'qty')::numeric - (l ->> 'dmg')::numeric end;
    if v_q > 0 then
      select coalesce(cloud_jnum(data -> 'stock'), 0)::numeric into v_stock from cloud_docs where company_id = p_company and coll = 'inventory' and id = l ->> 'itemId';
      v_mid := gen_random_uuid()::text;
      perform cloud_cmd_put(p_company, 'stock_movements', v_mid, jsonb_build_object('id', v_mid, 'itemId', l ->> 'itemId', 'type', 'in', 'qty', v_q, 'source', 'sale_return',
        'sourceId', v_id::text, 'sourceNo', v_no, 'note', 'Sale Return #' || v_no || ' — ' || s.customer_name, 'prevStock', v_stock, 'newStock', v_stock + v_q,
        'date', v_date::text, 'createdAt', v_now), auth.uid(), v_n);
    end if;
  end loop;
  select array_agg(distinct x ->> 'itemId') into v_ids from jsonb_array_elements(v_lines) x;
  perform cloud_recompute_items(p_company, v_ids, auth.uid(), v_n);

  v_detail := s.customer_name || ' — Return #' || v_no || ' (Inv #' || s.no || ')';
  if v_cash > 0 then
    v_mid := gen_random_uuid()::text;
    perform cloud_cmd_put(p_company, 'cashbook', v_mid, jsonb_build_object('id', v_mid, 'type', 'out', 'amount', v_cash, 'transaction', 'Sale Return — Cash Refund',
      'detail', v_detail, 'note', 'Return #' || v_no, 'ref', 'sale-return-' || v_id, 'date', v_date::text, 'createdAt', v_now), auth.uid(), v_n);
  end if;
  if v_bank > 0 then
    v_mid := gen_random_uuid()::text;
    perform cloud_cmd_put(p_company, 'bank_transactions', v_mid, jsonb_build_object('id', v_mid, 'bankId', v_bk, 'type', 'out', 'amount', v_bank, 'transaction', 'Sale Return — Bank Refund',
      'detail', v_detail, 'note', 'Return #' || v_no, 'ref', 'sale-return-' || v_id, 'date', v_date::text, 'createdAt', v_now), auth.uid(), v_n);
    perform sale_bank_add(p_company, v_bk, -v_bank, v_n);
  end if;

  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_j from (
    select jsonb_build_object('account', acc, 'debit', d, 'credit', c, 'party', who) x from (values
      ('sales_returns', v_gross - v_tax, 0::numeric, null::text),
      ('tax_output', v_tax, 0, null),
      ('cash', 0, v_cash, null),
      ('bank', 0, v_bank, v_bk),
      ('receivable', 0, v_adj, s.partner_id::text),
      ('other_income', 0, v_ded, null),
      ('stock', v_cost, 0, null),
      ('cogs', 0, v_cost, null)) t(acc, d, c, who) where d > 0 or c > 0) y;
  if jsonb_array_length(v_j) > 0 then
    v_entry := journal_post(p_company, jsonb_build_object('date', v_date, 'memo', 'Sale Return ' || v_no || ' - ' || s.customer_name, 'source_type', 'sale_return', 'source_id', v_id::text, 'lines', v_j));
  end if;
  update sale_returns set cost = v_cost, entry_id = (v_entry ->> 'id')::uuid where company_id = p_company and id = v_id;
  return jsonb_build_object('id', v_id, 'no', v_no, 'net', v_net, 'return', v_doc, 'chg', v_n);
end $$;

create or replace function sale_return_create(p_company uuid, p_ret jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint; v_req uuid; old sale_returns%rowtype; v_id uuid := gen_random_uuid(); r jsonb; v_date date := company_today(p_company);
begin
  if p_ret is null or jsonb_typeof(p_ret) <> 'object' then raise exception 'VALIDATION: the return must be an object'; end if;
  v_n := cloud_cmd_begin(p_company, 'sale_return', 'add');
  begin v_req := (p_ret ->> 'requestId')::uuid; exception when others then v_req := null; end;
  if v_req is null then raise exception 'VALIDATION: requestId is required'; end if;
  select * into old from sale_returns where company_id = p_company and request_id = v_req;
  if found then return jsonb_build_object('id', old.id, 'no', old.no, 'net', old.net, 'repeat', true); end if;
  perform sale_date_check(p_company, v_date);
  r := sale_return_post(p_company, p_ret, jsonb_build_object('id', v_id, 'n', v_n, 'req', v_req, 'date', v_date));
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'sale_return.create', 'sale_return', v_id, jsonb_build_object('no', r ->> 'no', 'net', r -> 'net'));
  return r;
end $$;

-- take a return's journal, money and stock movements out (document and recompute are the caller's)
create or replace function sale_return_unpost(p_company uuid, p_id uuid, p_n bigint) returns void language plpgsql security definer set search_path = public as $$
declare v_entry uuid; d record;
begin
  select entry_id into v_entry from sale_returns where company_id = p_company and id = p_id;
  if v_entry is not null then perform journal_reverse(p_company, v_entry); end if;
  for d in select coll, id, data from cloud_docs where company_id = p_company and not deleted and coll in ('cashbook', 'bank_transactions') and data ->> 'ref' = 'sale-return-' || p_id loop
    if d.coll = 'bank_transactions' then
      perform sale_bank_add(p_company, d.data ->> 'bankId', case when d.data ->> 'type' = 'in' then -1 else 1 end * coalesce(cloud_jnum(d.data -> 'amount'), 0)::numeric, p_n);
    end if;
    perform cloud_cmd_del(p_company, d.coll, d.id, auth.uid(), p_n);
  end loop;
  for d in select id from cloud_docs where company_id = p_company and coll = 'stock_movements' and not deleted and data ->> 'sourceId' = p_id::text loop
    perform cloud_cmd_del(p_company, 'stock_movements', d.id, auth.uid(), p_n);
  end loop;
  update sale_returns set entry_id = null where company_id = p_company and id = p_id;
end $$;

create or replace function sale_return_changeable(p_company uuid, p_id uuid, p_version int, p_reason text) returns jsonb language plpgsql security definer set search_path = public as $$
declare h sale_returns%rowtype; v_locked date; d jsonb;
begin
  select * into h from sale_returns where company_id = p_company and id = p_id for update;
  if not found then raise exception 'NOT_FOUND: this return does not exist'; end if;
  if h.status <> 'posted' then raise exception 'VALIDATION: this return is already cancelled'; end if;
  if p_version is distinct from h.version then raise exception 'CONFLICT: someone else changed this return. Open it again.'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'VALIDATION: write the reason'; end if;
  select locked_through into v_locked from accounting_locks where company_id = p_company;
  if v_locked is not null and h.posting_date <= v_locked then raise exception 'LOCKED: the books are locked up to %', v_locked; end if;
  perform sale_date_check(p_company, h.doc_date);
  select data into d from cloud_docs where company_id = p_company and coll = 'sale_returns' and id = p_id::text and not deleted;
  if d is null then raise exception 'CONFLICT: this return was changed outside this screen'; end if;
  return d;
end $$;

create or replace function sale_return_stock_check(p_company uuid, p_items text[]) returns void language plpgsql security definer set search_path = public as $$
declare v_name text;
begin
  select data ->> 'name' into v_name from cloud_docs where company_id = p_company and coll = 'inventory' and id = any (p_items) and not deleted
     and (coalesce(cloud_jnum(data -> 'stock'), 0) < -0.000001 or coalesce(cloud_jnum(data -> 'dmgStock'), 0) < -0.000001) limit 1;
  if found then raise exception 'STOCK: the returned goods of % are already sold or used again', v_name; end if;
end $$;

-- p_ret = the whole return again, plus "editReason" and "version". The sale bill of a return can not be changed.
create or replace function sale_return_update(p_company uuid, p_id uuid, p_ret jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint; h sale_returns%rowtype; d jsonb; r jsonb; v_ver int; v_items text[];
begin
  if p_ret is null or jsonb_typeof(p_ret) <> 'object' then raise exception 'VALIDATION: the return must be an object'; end if;
  v_n := cloud_cmd_begin(p_company, 'sale_return', 'edit');
  begin v_ver := (p_ret ->> 'version')::int; exception when others then v_ver := null; end;
  d := sale_return_changeable(p_company, p_id, v_ver, p_ret ->> 'editReason');
  select * into h from sale_returns where company_id = p_company and id = p_id;
  select array_agg(distinct i) into v_items from (select x ->> 'itemId' i from jsonb_array_elements(d -> 'items') x
     union all select x ->> 'itemId' from jsonb_array_elements(case when jsonb_typeof(p_ret -> 'items') = 'array' then p_ret -> 'items' else '[]'::jsonb end) x) t;
  insert into sale_return_versions (company_id, return_id, version, action, reason, doc, user_id) values (p_company, p_id, h.version, 'edit', btrim(p_ret ->> 'editReason'), d, auth.uid());
  perform sale_return_unpost(p_company, p_id, v_n);
  delete from sale_return_lines where company_id = p_company and return_id = p_id;
  r := sale_return_post(p_company, p_ret || jsonb_build_object('billId', h.sale_id), jsonb_build_object('id', p_id, 'n', v_n, 'req', h.request_id, 'no', h.no, 'createdAt', d ->> 'createdAt', 'date', h.doc_date));
  perform cloud_recompute_items(p_company, v_items, auth.uid(), v_n);
  perform sale_return_stock_check(p_company, v_items);
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'sale_return.edit', 'sale_return', p_id,
    jsonb_build_object('no', h.no, 'was', h.net, 'now', r -> 'net', 'reason', btrim(p_ret ->> 'editReason')));
  return r || jsonb_build_object('version', h.version + 1);
end $$;

create or replace function sale_return_cancel(p_company uuid, p_id uuid, p_version int, p_reason text) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint; h sale_returns%rowtype; d jsonb; v_items text[];
begin
  v_n := cloud_cmd_begin(p_company, 'sale_return', 'cancel');
  d := sale_return_changeable(p_company, p_id, p_version, p_reason);
  select * into h from sale_returns where company_id = p_company and id = p_id;
  if coalesce((select settings -> 'payOpts' ->> 'sameDay' from companies where id = p_company), 'true') <> 'false' and h.doc_date <> company_today(p_company) then
    raise exception 'VALIDATION: this return can be cancelled only on the day it was made';
  end if;
  select array_agg(distinct x ->> 'itemId') into v_items from jsonb_array_elements(d -> 'items') x;
  insert into sale_return_versions (company_id, return_id, version, action, reason, doc, user_id) values (p_company, p_id, h.version, 'cancel', btrim(p_reason), d, auth.uid());
  perform sale_return_unpost(p_company, p_id, v_n);
  update sale_returns set status = 'cancelled', cancelled_at = now(), cancel_reason = btrim(p_reason), version = version + 1 where company_id = p_company and id = p_id;
  perform cloud_cmd_del(p_company, 'sale_returns', p_id::text, auth.uid(), v_n);
  perform cloud_recompute_items(p_company, v_items, auth.uid(), v_n);
  perform sale_return_stock_check(p_company, v_items);
  perform cloud_cmd_put(p_company, 'cancelled_sale_returns', p_id::text, d || jsonb_build_object('cancelled', true, 'cancelReason', btrim(p_reason),
    'cancelledAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'cancelledBy', jsonb_build_object('id', auth.uid(), 'name', coalesce((select name from memberships where company_id = p_company and user_id = auth.uid()), 'Staff'))), auth.uid(), v_n);
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'sale_return.cancel', 'sale_return', p_id, jsonb_build_object('no', h.no, 'net', h.net, 'reason', btrim(p_reason)));
  return jsonb_build_object('id', p_id, 'no', h.no, 'status', 'cancelled', 'chg', v_n);
end $$;

-- the screens ask the version of a bill or a return here
create or replace function bill_version(p_company uuid, p_id uuid) returns int language plpgsql stable security definer set search_path = public as $$
begin
  perform cmd_member(p_company);
  return coalesce((select version from sales where company_id = p_company and id = p_id), (select version from purchases where company_id = p_company and id = p_id),
                  (select version from sale_returns where company_id = p_company and id = p_id));
end $$;

revoke all on function sale_return_post(uuid, jsonb, jsonb), sale_return_unpost(uuid, uuid, bigint), sale_return_changeable(uuid, uuid, int, text), sale_return_stock_check(uuid, text[]) from public, anon, authenticated;
revoke all on function sale_return_create(uuid, jsonb), sale_return_update(uuid, uuid, jsonb), sale_return_cancel(uuid, uuid, int, text) from public, anon;
grant execute on function sale_return_create(uuid, jsonb), sale_return_update(uuid, uuid, jsonb), sale_return_cancel(uuid, uuid, int, text) to authenticated;
