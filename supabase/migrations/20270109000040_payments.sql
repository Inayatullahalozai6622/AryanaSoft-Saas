-- 0040: CUSTOMER / SUPPLIER PAYMENTS and CHEQUES on the server (step 9a). One number series PAY- for receive and send.
-- cash + bank + cheque together, discount, payment through the other party, settling bills, journal. Needs 0038.
do $$ begin if to_regclass('purchase_returns') is null then raise exception 'RUN MIGRATION 0038 FIRST'; end if; end $$;

create table if not exists party_payments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  request_id uuid not null,
  seq int not null, no text not null,
  party_kind text not null check (party_kind in ('customer', 'supplier')),
  partner_id uuid not null,
  direction text not null check (direction in ('receive', 'send')),
  via_partner_id uuid,                       -- supplier payment settled directly with a customer
  cash numeric(18,2) not null default 0, bank numeric(18,2) not null default 0, bank_id text, bank_ref text not null default '',
  cheque numeric(18,2) not null default 0, via numeric(18,2) not null default 0, discount numeric(18,2) not null default 0,
  note text not null default '',
  doc_date date not null,
  status text not null default 'posted' check (status in ('posted', 'cancelled')),
  version int not null default 1,
  entry_id uuid, cancel_reason text, cancelled_at timestamptz,
  created_at timestamptz not null default now(), created_by uuid,
  unique (company_id, request_id), unique (company_id, seq), unique (company_id, id),
  foreign key (company_id, partner_id) references partners (company_id, id),
  foreign key (company_id, via_partner_id) references partners (company_id, id)
);
create index if not exists party_payments_by_partner on party_payments (company_id, partner_id, doc_date desc);
create table if not exists payment_allocations (          -- which bill a payment settles
  company_id uuid not null, payment_id uuid not null, bill_id uuid not null, amount numeric(18,2) not null check (amount > 0),
  primary key (company_id, payment_id, bill_id),
  foreign key (company_id, payment_id) references party_payments (company_id, id) on delete cascade
);
create index if not exists payment_allocations_by_bill on payment_allocations (company_id, bill_id);
create table if not exists cheques (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null, payment_id uuid not null,
  direction text not null check (direction in ('in', 'out')),
  cheque_no text not null, drawer_bank text not null default '',
  bank_id text,                              -- our bank: for a cheque we wrote; for a received one set when it is deposited
  cheque_date date not null, amount numeric(18,2) not null check (amount > 0),
  status text not null default 'pending' check (status in ('pending', 'cleared', 'bounced', 'cancelled')),
  cleared_to text check (cleared_to in ('cash', 'bank')), settled_on date, reason text, entry_id uuid,
  created_at timestamptz not null default now(),
  unique (company_id, id),
  foreign key (company_id, payment_id) references party_payments (company_id, id) on delete cascade
);
create index if not exists cheques_by_status on cheques (company_id, status, cheque_date);
create table if not exists payment_versions (
  company_id uuid not null, payment_id uuid not null, version int not null, action text not null, reason text not null,
  doc jsonb not null, user_id uuid, at timestamptz not null default now(),
  primary key (company_id, payment_id, version),
  foreign key (company_id, payment_id) references party_payments (company_id, id) on delete cascade
);
do $$ declare t text; begin
  foreach t in array array['party_payments', 'payment_allocations', 'cheques', 'payment_versions'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists read_own_company on %I', t);
    execute format('create policy read_own_company on %I for select using (is_member(company_id))', t);
    execute format('revoke all on %I from anon', t);
    execute format('revoke insert, update, delete, truncate on %I from authenticated', t);
  end loop;
end $$;
drop trigger if exists payment_cmd_flag on payment_versions;
create trigger payment_cmd_flag before insert on payment_versions for each row execute function sale_unpost_flag();

-- server payment documents change only through the commands
create or replace function payment_doc_guard() returns trigger language plpgsql set search_path = public as $$
declare k text;
begin
  if coalesce(current_setting('aryana.sale_cmd', true), '') = 'on' then return new; end if;
  if old.coll not in ('customer_payments', 'supplier_payments') or old.deleted or coalesce(old.data ->> 'serverPayment', '') <> 'true' then return new; end if;
  if new.deleted then raise exception 'SERVER_BILL: this payment can only be cancelled from the Payment History'; end if;
  foreach k in array array['serverPayment', 'refNo', 'date', 'mode', 'method', 'amount', 'deduction', 'customerId', 'supplierId'] loop
    if new.data -> k is distinct from old.data -> k then raise exception 'SERVER_BILL: this payment can only be changed with Edit on the Payment History'; end if;
  end loop;
  return new;
end $$;
drop trigger if exists payment_doc_guard on cloud_docs;
create trigger payment_doc_guard before update on cloud_docs for each row execute function payment_doc_guard();

create or replace function payment_accounts(p_company uuid) returns void language sql security definer set search_path = public as $$
  select accounting_ensure(p_company);
  insert into accounts (company_id, code, name, type, system_key) values
    (p_company, '1020', 'Cheques in Hand (received)', 'asset', 'cheques_in_hand'),
    (p_company, '2010', 'Cheques Issued (not cleared)', 'liability', 'cheques_issued') on conflict do nothing;
$$;

-- what we owe a supplier now (same figures as the supplier statement)
create or replace function supplier_due(p_company uuid, p_partner uuid) returns numeric language sql stable security definer set search_path = public as $$
  select coalesce((select coalesce(cloud_jnum(data -> 'openingBalance'), 0)::numeric from cloud_docs where company_id = p_company and coll = 'suppliers' and id = p_partner::text and not deleted), 0)
       + coalesce((select sum(case d.coll
              when 'bills' then case when d.data ->> 'type' = 'purchase' then coalesce(cloud_jnum(d.data -> 'netTotal'), 0) - coalesce(cloud_jnum(d.data -> 'netPaid'), 0) else 0 end
              when 'purchase_returns' then -coalesce(cloud_jnum(d.data -> 'soaAdjust'), 0)
              when 'supplier_payments' then case when d.data ->> 'mode' = 'send' then -(coalesce(cloud_jnum(d.data -> 'amount'), 0) + coalesce(cloud_jnum(d.data -> 'deduction'), 0)) else coalesce(cloud_jnum(d.data -> 'amount'), 0) end
              else 0 end)::numeric from cloud_docs d where d.company_id = p_company and not d.deleted and d.coll in ('bills', 'purchase_returns', 'supplier_payments') and d.data ->> 'supplierId' = p_partner::text), 0);
$$;

-- unpaid part of one bill: total - paid at the counter - returns taken off the account - earlier payments
create or replace function bill_open(p_company uuid, p_kind text, p_bill uuid, p_except uuid) returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(case when p_kind = 'customer' then
              (select s.total - least(s.paid, s.total) - coalesce((select sum(balance_adjust) from sale_returns r where r.company_id = p_company and r.sale_id = s.id and r.status = 'posted'), 0)
                 from sales s where s.company_id = p_company and s.id = p_bill and s.status = 'posted')
            else
              (select s.total - least(s.paid, s.total) - coalesce((select sum(balance_adjust) from purchase_returns r where r.company_id = p_company and r.purchase_id = s.id and r.status = 'posted'), 0)
                 from purchases s where s.company_id = p_company and s.id = p_bill and s.status = 'posted') end, 0)
       - coalesce((select sum(amount) from payment_allocations where company_id = p_company and bill_id = p_bill and payment_id <> p_except), 0);
$$;

create or replace function payment_open_bills(p_company uuid, p_kind text, p_partner uuid, p_except uuid default null) returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform cmd_member(p_company);
  return coalesce((select jsonb_agg(jsonb_build_object('billId', id, 'no', no, 'date', doc_date, 'total', total, 'open', o) order by doc_date, no) from (
     select id, no, doc_date, total, bill_open(p_company, p_kind, id, coalesce(p_except, '00000000-0000-0000-0000-000000000000')) o
       from (select id, no, doc_date, total from sales where p_kind = 'customer' and company_id = p_company and partner_id = p_partner and status = 'posted'
             union all select id, no, doc_date, total from purchases where p_kind = 'supplier' and company_id = p_company and partner_id = p_partner and status = 'posted') b) x where o > 0), '[]'::jsonb);
end $$;

-- writes a payment completely. p_ctx: {id, n, req, seq?, createdAt?, date}; the callers have checked the rights
create or replace function payment_post(p_company uuid, p_pay jsonb, p_ctx jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_n bigint := (p_ctx ->> 'n')::bigint; v_id uuid := (p_ctx ->> 'id')::uuid; v_date date := (p_ctx ->> 'date')::date; v_locked date; v_seq int := (p_ctx ->> 'seq')::int; v_no text;
  v_kind text := p_pay ->> 'partyKind'; v_dir text := p_pay ->> 'mode'; par partners%rowtype; thru partners%rowtype; v_set jsonb;
  v_cash numeric; v_bank numeric; v_chq numeric; v_via numeric; v_disc numeric; v_money numeric; v_bk text; v_bn text; v_settles boolean; v_due numeric; v_warn text[] := '{}'; v_mode text; v_cashnow numeric; v_bkbal numeric;
  v_now text := coalesce(p_ctx ->> 'createdAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  v_note text; v_doc jsonb; v_mid text; v_cq jsonb; v_cqs jsonb; v_j jsonb; v_entry jsonb; v_chqsum numeric := 0; v_alloc jsonb := '[]'::jsonb; l jsonb; r record; v_left numeric; v_a numeric; v_o numeric;
  v_title text; v_detail text; v_cashdir text; v_coll text; v_method text;
begin
  select locked_through into v_locked from accounting_locks where company_id = p_company;
  if v_locked is not null and v_date <= v_locked then raise exception 'LOCKED: the books are locked up to %', v_locked; end if;
  if v_kind is null or v_kind not in ('customer', 'supplier') then raise exception 'VALIDATION: customer or supplier?'; end if;
  if v_dir is null or v_dir not in ('receive', 'send') then raise exception 'VALIDATION: receive or send?'; end if;
  select * into par from partners where company_id = p_company and id::text = p_pay ->> 'partyId' and case when v_kind = 'customer' then is_customer else is_supplier end;
  if not found then raise exception 'VALIDATION: select the %', v_kind; end if;
  v_cash := product_num(p_pay ->> 'cash', 'Cash', 2); v_bank := product_num(p_pay ->> 'bank', 'Bank amount', 2);
  v_via := product_num(p_pay ->> 'viaAmount', 'Amount', 2); v_disc := product_num(p_pay ->> 'discount', 'Discount', 2);
  v_cqs := case when jsonb_typeof(p_pay -> 'cheques') = 'array' then p_pay -> 'cheques' else '[]'::jsonb end;
  for v_cq in select * from jsonb_array_elements(v_cqs) loop
    if btrim(coalesce(v_cq ->> 'no', '')) = '' then raise exception 'VALIDATION: enter the cheque number'; end if;
    if product_num(v_cq ->> 'amount', 'Cheque amount', 2) <= 0 then raise exception 'VALIDATION: the cheque has no amount'; end if;
    if nullif(v_cq ->> 'date', '') is null then raise exception 'VALIDATION: enter the cheque date'; end if;
    if v_dir = 'send' and not exists (select 1 from cloud_docs where company_id = p_company and coll = 'banks' and id = v_cq ->> 'bankId' and not deleted) then raise exception 'VALIDATION: choose our bank for the cheque'; end if;
    v_chqsum := v_chqsum + (v_cq ->> 'amount')::numeric;
  end loop;
  v_chq := v_chqsum;
  if v_via > 0 then
    if v_kind <> 'supplier' then raise exception 'VALIDATION: payment through a customer is entered on the supplier'; end if;
    if v_cash + v_bank + v_chq > 0 then raise exception 'VALIDATION: a payment through a customer can not have cash, bank or cheque too'; end if;
    select * into thru from partners where company_id = p_company and id::text = p_pay ->> 'viaCustomerId' and is_customer;
    if not found then raise exception 'VALIDATION: select the customer'; end if;
    if thru.id = par.id then raise exception 'VALIDATION: the customer and supplier are the same party'; end if;
  end if;
  v_money := v_cash + v_bank + v_chq + v_via;
  if v_money <= 0 then raise exception 'VALIDATION: enter the amount'; end if;
  v_settles := (v_kind = 'customer' and v_dir = 'receive') or (v_kind = 'supplier' and v_dir = 'send');
  if v_disc > 0 and not v_settles then raise exception 'VALIDATION: a discount only goes with money that settles a balance'; end if;
  if v_bank > 0 then
    v_bk := p_pay ->> 'bankId';
    select data ->> 'name', coalesce(cloud_jnum(data -> 'balance'), 0)::numeric into v_bn, v_bkbal from cloud_docs where company_id = p_company and coll = 'banks' and id = v_bk and not deleted;
    if not found then raise exception 'VALIDATION: choose the bank'; end if;
  end if;

  -- the shop's own rules (Settings > Payment Options): off / warn / block
  select coalesce(settings -> 'payOpts', '{}'::jsonb) into v_set from companies where id = p_company;
  if v_settles then
    v_due := case when v_kind = 'customer' then partner_due(p_company, par.id) else supplier_due(p_company, par.id) end;
    v_mode := coalesce(v_set ->> 'overpay', 'warn');
    if v_mode <> 'off' and v_money + v_disc > greatest(v_due, 0) then
      if v_mode = 'block' then raise exception 'OVERPAY: the payment is % more than the balance', round(v_money + v_disc - greatest(v_due, 0), 2); end if;
      v_warn := v_warn || format('%s more than the balance, kept as advance', round(v_money + v_disc - greatest(v_due, 0), 2));
    end if;
  end if;
  v_mode := coalesce(v_set ->> 'funds', 'warn');
  if v_mode <> 'off' and v_dir = 'send' then
    select coalesce(sum(case when data ->> 'type' = 'in' then 1 else -1 end * coalesce(cloud_jnum(data -> 'amount'), 0)), 0)::numeric into v_cashnow from cloud_docs where company_id = p_company and coll = 'cashbook' and not deleted;
    if (v_cash > 0 and v_cashnow < v_cash) or (v_bank > 0 and v_bkbal < v_bank) then
      if v_mode = 'block' then raise exception 'FUNDS: there is not enough money in cash / bank'; end if;
      v_warn := v_warn || 'not enough money in cash / bank'::text;
    end if;
  end if;
  v_mode := coalesce(v_set ->> 'dup', 'warn');
  if v_mode <> 'off' and exists (select 1 from party_payments where company_id = p_company and partner_id = par.id and direction = v_dir and status = 'posted' and doc_date = v_date and id <> v_id and cash + bank + cheque + via = v_money) then
    if v_mode = 'block' then raise exception 'DUPLICATE: the same payment was already saved today'; end if;
    v_warn := v_warn || 'the same amount was already saved today'::text;
  end if;

  if v_seq is null then select coalesce(max(seq), 0) + 1 into v_seq from party_payments where company_id = p_company; end if;
  v_no := 'PAY-' || lpad(v_seq::text, greatest(4, length(v_seq::text)), '0');
  insert into party_payments (id, company_id, request_id, seq, no, party_kind, partner_id, direction, via_partner_id, cash, bank, bank_id, bank_ref, cheque, via, discount, note, doc_date, created_by)
  values (v_id, p_company, (p_ctx ->> 'req')::uuid, v_seq, v_no, v_kind, par.id, v_dir, thru.id, v_cash, v_bank, v_bk, left(coalesce(p_pay ->> 'bankRef', ''), 60), v_chq, v_via, v_disc, left(coalesce(p_pay ->> 'note', ''), 300), v_date, auth.uid())
  on conflict (id) do update set partner_id = excluded.partner_id, direction = excluded.direction, via_partner_id = excluded.via_partner_id, cash = excluded.cash, bank = excluded.bank, bank_id = excluded.bank_id,
    bank_ref = excluded.bank_ref, cheque = excluded.cheque, via = excluded.via, discount = excluded.discount, note = excluded.note, status = 'posted', version = party_payments.version + 1;

  -- settle bills: the ones chosen, or (auto) oldest first
  if v_settles then
    v_left := v_money + v_disc;
    if jsonb_typeof(p_pay -> 'bills') = 'array' then
      for l in select * from jsonb_array_elements(p_pay -> 'bills') loop
        v_a := product_num(l ->> 'amount', 'Bill amount', 2); continue when v_a = 0;
        v_o := bill_open(p_company, v_kind, (l ->> 'billId')::uuid, v_id);
        if not exists (select 1 from sales where v_kind = 'customer' and company_id = p_company and id::text = l ->> 'billId' and partner_id = par.id
                       union all select 1 from purchases where v_kind = 'supplier' and company_id = p_company and id::text = l ->> 'billId' and partner_id = par.id) then raise exception 'VALIDATION: this bill is not of this %', v_kind; end if;
        if v_a > v_o then raise exception 'VALIDATION: a bill has only % still unpaid', round(greatest(v_o, 0), 2); end if;
        if v_a > v_left then raise exception 'VALIDATION: the bills add up to more than the payment'; end if;
        insert into payment_allocations (company_id, payment_id, bill_id, amount) values (p_company, v_id, (l ->> 'billId')::uuid, v_a);
        v_left := v_left - v_a;
      end loop;
    elsif coalesce(p_pay ->> 'autoBills', 'true') = 'true' then
      for r in select (x ->> 'billId')::uuid b, (x ->> 'open')::numeric o from jsonb_array_elements(payment_open_bills(p_company, v_kind, par.id, v_id)) x loop
        exit when v_left <= 0;
        insert into payment_allocations (company_id, payment_id, bill_id, amount) values (p_company, v_id, r.b, least(r.o, v_left));
        v_left := v_left - least(r.o, v_left);
      end loop;
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('billId', bill_id, 'amount', amount)), '[]'::jsonb) into v_alloc from payment_allocations where company_id = p_company and payment_id = v_id;
  end if;

  -- documents for the statements and history screens
  v_method := case when v_via > 0 then 'customer' when v_chq > 0 and v_cash + v_bank = 0 then 'cheque' when v_bank > 0 and v_cash + v_chq = 0 then 'bank' when v_cash > 0 and v_bank + v_chq = 0 then 'cash' else 'split' end;
  v_note := left(coalesce(p_pay ->> 'note', ''), 300);
  v_coll := v_kind || '_payments';
  v_doc := jsonb_build_object('id', v_id::text, 'serverPayment', true, 'refNo', v_no, 'cashRef', v_id::text, 'mode', v_dir, 'method', v_method, 'amount', v_money, 'grossAmount', v_money, 'deduction', v_disc,
      'cashAmt', v_cash, 'bankAmt', v_bank, 'chequeAmt', v_chq, 'bankId', v_bk, 'bankName', v_bn, 'chequeNo', left(coalesce(p_pay ->> 'bankRef', ''), 60), 'cheques', v_cqs, 'bills', v_alloc,
      'note', case when v_via > 0 then case when v_dir = 'send' then 'Paid from Customer (' else 'Paid to Customer (' end || thru.name || ')' || case when v_note <> '' then ' | ' || v_note else '' end else v_note end,
      'date', v_date::text, 'createdAt', v_now)
    || case when v_kind = 'customer' then jsonb_build_object('customerId', par.id::text, 'customerName', par.name) else jsonb_build_object('supplierId', par.id::text, 'supplierName', par.name) end
    || case when v_via > 0 then jsonb_build_object('customerId', thru.id::text, 'customerName', thru.name) else '{}'::jsonb end
    || case when coalesce(p_pay ->> 'soaDate', '') <> '' then jsonb_build_object('soaDate', p_pay ->> 'soaDate') else '{}'::jsonb end;
  perform cloud_cmd_put(p_company, v_coll, v_id::text, v_doc, auth.uid(), v_n);
  if v_via > 0 then
    perform cloud_cmd_put(p_company, 'customer_payments', 'via-' || v_id, jsonb_build_object('id', 'via-' || v_id, 'serverPayment', true, 'viaSupplier', true, 'supplierPayId', v_id::text, 'refNo', v_no,
      'customerId', thru.id::text, 'customerName', thru.name, 'mode', case when v_dir = 'send' then 'receive' else 'send' end, 'method', 'cash', 'amount', v_money, 'grossAmount', v_money, 'deduction', 0,
      'note', case when v_dir = 'send' then 'Send to Supplier (' else 'Received from Supplier (' end || par.name || ')' || case when v_note <> '' then ' | ' || v_note else '' end,
      'date', v_date::text, 'createdAt', v_now), auth.uid(), v_n);
  end if;

  v_cashdir := case when v_dir = 'receive' then 'in' else 'out' end;
  v_title := case when v_dir = 'receive' then 'Received from ' else 'Payment to ' end || initcap(v_kind);
  v_detail := par.name || ' — #' || v_no;
  if v_cash > 0 then
    v_mid := gen_random_uuid()::text;
    perform cloud_cmd_put(p_company, 'cashbook', v_mid, jsonb_build_object('id', v_mid, 'type', v_cashdir, 'amount', v_cash, 'transaction', v_title, 'detail', v_detail, 'note', v_note, 'ref', 'pay-' || v_id, 'date', v_date::text, 'createdAt', v_now), auth.uid(), v_n);
  end if;
  if v_bank > 0 then
    v_mid := gen_random_uuid()::text;
    perform cloud_cmd_put(p_company, 'bank_transactions', v_mid, jsonb_build_object('id', v_mid, 'bankId', v_bk, 'type', v_cashdir, 'amount', v_bank, 'transaction', v_title, 'detail', v_detail, 'note', v_note, 'ref', 'pay-' || v_id, 'date', v_date::text, 'createdAt', v_now), auth.uid(), v_n);
    perform sale_bank_add(p_company, v_bk, case when v_dir = 'receive' then v_bank else -v_bank end, v_n);
  end if;
  for v_cq in select * from jsonb_array_elements(v_cqs) loop
    insert into cheques (company_id, payment_id, direction, cheque_no, drawer_bank, bank_id, cheque_date, amount)
    values (p_company, v_id, case when v_dir = 'receive' then 'in' else 'out' end, left(btrim(v_cq ->> 'no'), 40), left(coalesce(v_cq ->> 'drawerBank', ''), 60),
            case when v_dir = 'send' then v_cq ->> 'bankId' end, (v_cq ->> 'date')::date, (v_cq ->> 'amount')::numeric);
  end loop;
  if v_disc > 0 then
    perform cloud_cmd_put(p_company, 'discounts', 'payd-' || v_id, jsonb_build_object('id', 'payd-' || v_id, 'title', case when v_kind = 'customer' then 'Customer Discount' else 'Supplier Discount' end,
      'amount', case when v_kind = 'customer' then v_disc else -v_disc end, 'sourceType', case when v_kind = 'customer' then 'cust_payment_discount' else 'sup_payment_discount' end,
      'sourceId', v_id::text, 'refNo', v_no, 'party', par.name, 'note', v_note, 'date', v_date::text, 'createdAt', v_now), auth.uid(), v_n);
  end if;

  -- journal. Money in: cash / bank / cheques in hand. Money out: cash / bank / cheques issued. The party's account takes money + discount.
  select jsonb_agg(x) into v_j from (
    select jsonb_build_object('account', a, 'debit', case when dr then amt else 0 end, 'credit', case when dr then 0 else amt end, 'party', who) x from (values
      ('cash', v_cash, v_dir = 'receive', null::text),
      ('bank', v_bank, v_dir = 'receive', v_bk),
      (case when v_dir = 'receive' then 'cheques_in_hand' else 'cheques_issued' end, v_chq, v_dir = 'receive', null),
      (case when v_kind = 'customer' then 'receivable' else 'payable' end, v_money + v_disc, v_dir = 'send', par.id::text),
      (case when v_kind = 'customer' then 'sales_discount' else 'other_income' end, v_disc, v_kind = 'customer', null)) t(a, amt, dr, who) where amt > 0
    union all
    select jsonb_build_object('account', 'receivable', 'debit', case when v_dir = 'receive' then v_via else 0 end, 'credit', case when v_dir = 'send' then v_via else 0 end, 'party', thru.id::text) where v_via > 0) y;
  v_entry := journal_post(p_company, jsonb_build_object('date', v_date, 'memo', v_title || ' ' || v_no || ' - ' || par.name, 'source_type', 'payment', 'source_id', v_id::text, 'lines', v_j));
  update party_payments set entry_id = (v_entry ->> 'id')::uuid where company_id = p_company and id = v_id;
  return jsonb_build_object('id', v_id, 'no', v_no, 'payment', v_doc, 'warning', array_to_string(v_warn, '; '), 'chg', v_n);
end $$;

create or replace function payment_create(p_company uuid, p_pay jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint; v_req uuid; old party_payments%rowtype; v_id uuid := gen_random_uuid(); r jsonb; v_date date := company_today(p_company);
begin
  if p_pay is null or jsonb_typeof(p_pay) <> 'object' then raise exception 'VALIDATION: the payment must be an object'; end if;
  v_n := cloud_cmd_begin(p_company, case when p_pay ->> 'partyKind' = 'supplier' then 'sup_payment' else 'cust_payment' end, 'add');
  begin v_req := (p_pay ->> 'requestId')::uuid; exception when others then v_req := null; end;
  if v_req is null then raise exception 'VALIDATION: requestId is required'; end if;
  select * into old from party_payments where company_id = p_company and request_id = v_req;
  if found then return jsonb_build_object('id', old.id, 'no', old.no, 'repeat', true); end if;
  perform payment_accounts(p_company);
  perform sale_date_check(p_company, v_date);
  r := payment_post(p_company, p_pay, jsonb_build_object('id', v_id, 'n', v_n, 'req', v_req, 'date', v_date));
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'payment.create', 'payment', v_id, jsonb_build_object('no', r ->> 'no', 'warning', r ->> 'warning'));
  return r;
end $$;

-- take a payment's journal, money, discount and bill settlement out; with p_docs the documents too
create or replace function payment_unpost(p_company uuid, p_id uuid, p_n bigint) returns void language plpgsql security definer set search_path = public as $$
declare v_entry uuid; d record;
begin
  select entry_id into v_entry from party_payments where company_id = p_company and id = p_id;
  if v_entry is not null then perform journal_reverse(p_company, v_entry); end if;
  for d in select coll, id, data from cloud_docs where company_id = p_company and not deleted and coll in ('cashbook', 'bank_transactions') and data ->> 'ref' = 'pay-' || p_id loop
    if d.coll = 'bank_transactions' then
      perform sale_bank_add(p_company, d.data ->> 'bankId', case when d.data ->> 'type' = 'in' then -1 else 1 end * coalesce(cloud_jnum(d.data -> 'amount'), 0)::numeric, p_n);
    end if;
    perform cloud_cmd_del(p_company, d.coll, d.id, auth.uid(), p_n);
  end loop;
  for d in select coll, id from cloud_docs where company_id = p_company and not deleted and ((coll = 'discounts' and id = 'payd-' || p_id) or (coll = 'customer_payments' and id = 'via-' || p_id)
             or (coll in ('customer_payments', 'supplier_payments') and id = p_id::text)) loop
    perform cloud_cmd_del(p_company, d.coll, d.id, auth.uid(), p_n);
  end loop;
  delete from payment_allocations where company_id = p_company and payment_id = p_id;
  delete from cheques where company_id = p_company and payment_id = p_id;
  update party_payments set entry_id = null where company_id = p_company and id = p_id;
end $$;

create or replace function payment_changeable(p_company uuid, p_id uuid, p_version int, p_reason text) returns jsonb language plpgsql security definer set search_path = public as $$
declare h party_payments%rowtype; v_locked date; d jsonb;
begin
  select * into h from party_payments where company_id = p_company and id = p_id for update;
  if not found then raise exception 'NOT_FOUND: this payment does not exist'; end if;
  if h.status <> 'posted' then raise exception 'VALIDATION: this payment is already cancelled'; end if;
  if p_version is distinct from h.version then raise exception 'CONFLICT: someone else changed this payment. Open it again.'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'VALIDATION: write the reason'; end if;
  select locked_through into v_locked from accounting_locks where company_id = p_company;
  if v_locked is not null and h.doc_date <= v_locked then raise exception 'LOCKED: the books are locked up to %', v_locked; end if;
  perform sale_date_check(p_company, h.doc_date);
  if exists (select 1 from cheques where company_id = p_company and payment_id = p_id and status <> 'pending') then
    raise exception 'VALIDATION: a cheque of this payment is already cleared or bounced, so it can not be changed';
  end if;
  select data into d from cloud_docs where company_id = p_company and coll = h.party_kind || '_payments' and id = p_id::text and not deleted;
  if d is null then raise exception 'CONFLICT: this payment was changed outside this screen'; end if;
  return d;
end $$;

create or replace function payment_update(p_company uuid, p_id uuid, p_pay jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint; h party_payments%rowtype; d jsonb; r jsonb; v_ver int;
begin
  if p_pay is null or jsonb_typeof(p_pay) <> 'object' then raise exception 'VALIDATION: the payment must be an object'; end if;
  select * into h from party_payments where company_id = p_company and id = p_id;
  v_n := cloud_cmd_begin(p_company, case when h.party_kind = 'supplier' then 'sup_payment' else 'cust_payment' end, 'edit');
  begin v_ver := (p_pay ->> 'version')::int; exception when others then v_ver := null; end;
  d := payment_changeable(p_company, p_id, v_ver, p_pay ->> 'editReason');
  insert into payment_versions (company_id, payment_id, version, action, reason, doc, user_id) values (p_company, p_id, h.version, 'edit', btrim(p_pay ->> 'editReason'), d, auth.uid());
  perform payment_unpost(p_company, p_id, v_n);
  r := payment_post(p_company, p_pay || jsonb_build_object('partyKind', h.party_kind), jsonb_build_object('id', p_id, 'n', v_n, 'req', h.request_id, 'seq', h.seq, 'createdAt', d ->> 'createdAt', 'date', h.doc_date));
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'payment.edit', 'payment', p_id, jsonb_build_object('no', h.no, 'reason', btrim(p_pay ->> 'editReason')));
  return r || jsonb_build_object('version', h.version + 1);
end $$;

create or replace function payment_cancel(p_company uuid, p_id uuid, p_version int, p_reason text) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint; h party_payments%rowtype; d jsonb;
begin
  select * into h from party_payments where company_id = p_company and id = p_id;
  v_n := cloud_cmd_begin(p_company, case when h.party_kind = 'supplier' then 'sup_payment' else 'cust_payment' end, 'cancel');
  d := payment_changeable(p_company, p_id, p_version, p_reason);
  if coalesce((select settings -> 'payOpts' ->> 'sameDay' from companies where id = p_company), 'true') <> 'false' and h.doc_date <> company_today(p_company) then
    raise exception 'VALIDATION: this payment can be cancelled only on the day it was made';
  end if;
  insert into payment_versions (company_id, payment_id, version, action, reason, doc, user_id) values (p_company, p_id, h.version, 'cancel', btrim(p_reason), d, auth.uid());
  perform payment_unpost(p_company, p_id, v_n);
  update party_payments set status = 'cancelled', cancelled_at = now(), cancel_reason = btrim(p_reason), version = version + 1 where company_id = p_company and id = p_id;
  perform cloud_cmd_put(p_company, 'cancelled_payments', p_id::text, d || jsonb_build_object('cancelled', true, 'kind', h.party_kind, 'cancelReason', btrim(p_reason),
    'cancelledAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'cancelledBy', jsonb_build_object('id', auth.uid(), 'name', coalesce((select name from memberships where company_id = p_company and user_id = auth.uid()), 'Staff'))), auth.uid(), v_n);
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'payment.cancel', 'payment', p_id, jsonb_build_object('no', h.no, 'reason', btrim(p_reason)));
  return jsonb_build_object('id', p_id, 'no', h.no, 'status', 'cancelled', 'chg', v_n);
end $$;

-- a pending cheque clears (received: into CASH or one of our BANKS; written by us: out of its bank) or bounces
create or replace function cheque_settle(p_company uuid, p_cheque uuid, p_action text, p_to text default null, p_bank text default null, p_reason text default '') returns jsonb
language plpgsql security definer set search_path = public as $$
declare c cheques%rowtype; h party_payments%rowtype; v_n bigint; v_date date := company_today(p_company); v_locked date; v_to text; v_bk text; v_mid text; v_j jsonb; v_entry jsonb; v_party text; v_name text; v_dir text; d jsonb; v_amt numeric;
  v_now text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
begin
  select * into c from cheques where company_id = p_company and id = p_cheque;
  if not found then raise exception 'NOT_FOUND: this cheque does not exist'; end if;
  select * into h from party_payments where company_id = p_company and id = c.payment_id;
  v_n := cloud_cmd_begin(p_company, case when h.party_kind = 'supplier' then 'sup_payment' else 'cust_payment' end, 'edit');
  select * into c from cheques where company_id = p_company and id = p_cheque for update;
  if c.status <> 'pending' then raise exception 'VALIDATION: this cheque is already %', c.status; end if;
  if p_action is null or p_action not in ('clear', 'bounce') then raise exception 'VALIDATION: clear or bounce?'; end if;
  select locked_through into v_locked from accounting_locks where company_id = p_company;
  if v_locked is not null and v_date <= v_locked then raise exception 'LOCKED: the books are locked up to %', v_locked; end if;
  perform payment_accounts(p_company);
  v_party := case when h.party_kind = 'customer' then 'receivable' else 'payable' end;
  select name into v_name from partners where company_id = p_company and id = h.partner_id;
  if p_action = 'clear' then
    if c.cheque_date > v_date then raise exception 'VALIDATION: this cheque is dated %, it can not clear before that', c.cheque_date; end if;
    v_to := case when c.direction = 'out' then 'bank' else coalesce(p_to, '') end;
    if v_to not in ('cash', 'bank') then raise exception 'VALIDATION: was it received in cash or deposited in a bank?'; end if;
    v_dir := case when c.direction = 'in' then 'in' else 'out' end;
    if v_to = 'bank' then
      v_bk := case when c.direction = 'out' then c.bank_id else p_bank end;
      if not exists (select 1 from cloud_docs where company_id = p_company and coll = 'banks' and id = v_bk and not deleted) then raise exception 'VALIDATION: choose the bank'; end if;
    end if;
    v_mid := gen_random_uuid()::text;
    perform cloud_cmd_put(p_company, case when v_to = 'cash' then 'cashbook' else 'bank_transactions' end, v_mid, jsonb_build_object('id', v_mid, 'type', v_dir, 'amount', c.amount,
      'transaction', case when c.direction = 'in' then 'Cheque Received' else 'Cheque Paid' end, 'detail', v_name || ' — Cheque ' || c.cheque_no || ' (#' || h.no || ')', 'note', '', 'ref', 'chq-' || c.id, 'date', v_date::text, 'createdAt', v_now)
      || case when v_to = 'bank' then jsonb_build_object('bankId', v_bk) else '{}'::jsonb end, auth.uid(), v_n);
    if v_to = 'bank' then perform sale_bank_add(p_company, v_bk, case when c.direction = 'in' then c.amount else -c.amount end, v_n); end if;
    v_j := case when c.direction = 'in'
      then jsonb_build_array(jsonb_build_object('account', v_to, 'debit', c.amount, 'party', v_bk), jsonb_build_object('account', 'cheques_in_hand', 'credit', c.amount))
      else jsonb_build_array(jsonb_build_object('account', 'cheques_issued', 'debit', c.amount), jsonb_build_object('account', 'bank', 'credit', c.amount, 'party', v_bk)) end;
  else
    if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'VALIDATION: write why the cheque bounced'; end if;
    v_j := case when c.direction = 'in'
      then jsonb_build_array(jsonb_build_object('account', v_party, 'debit', c.amount, 'party', h.partner_id::text), jsonb_build_object('account', 'cheques_in_hand', 'credit', c.amount))
      else jsonb_build_array(jsonb_build_object('account', 'cheques_issued', 'debit', c.amount), jsonb_build_object('account', v_party, 'credit', c.amount, 'party', h.partner_id::text)) end;
    -- the party owes (or is owed) this money again, and the bills it had settled are open again
    select data into d from cloud_docs where company_id = p_company and coll = h.party_kind || '_payments' and id = h.id::text and not deleted;
    v_amt := coalesce(cloud_jnum(d -> 'amount'), 0)::numeric - c.amount;
    perform set_config('aryana.sale_cmd', 'on', true);
    perform cloud_cmd_put(p_company, h.party_kind || '_payments', h.id::text, d || jsonb_build_object('amount', v_amt, 'grossAmount', v_amt, 'bouncedAmt', coalesce(cloud_jnum(d -> 'bouncedAmt'), 0)::numeric + c.amount,
      'note', btrim(coalesce(d ->> 'note', '') || ' | Cheque ' || c.cheque_no || ' bounced'), 'bills', '[]'::jsonb), auth.uid(), v_n);
    delete from payment_allocations where company_id = p_company and payment_id = h.id;
  end if;
  v_entry := journal_post(p_company, jsonb_build_object('date', v_date, 'memo', 'Cheque ' || c.cheque_no || case when p_action = 'clear' then ' cleared - ' else ' bounced - ' end || v_name, 'source_type', 'cheque', 'source_id', c.id::text, 'lines', v_j));
  update cheques set status = case when p_action = 'clear' then 'cleared' else 'bounced' end, cleared_to = v_to, bank_id = coalesce(v_bk, bank_id), settled_on = v_date, reason = left(btrim(p_reason), 200), entry_id = (v_entry ->> 'id')::uuid where id = c.id;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'cheque.' || p_action, 'cheque', c.id, jsonb_build_object('no', c.cheque_no, 'amount', c.amount, 'to', v_to));
  return jsonb_build_object('id', c.id, 'status', case when p_action = 'clear' then 'cleared' else 'bounced' end, 'chg', v_n);
end $$;

create or replace function cheque_page(p_company uuid, p_status text default 'pending', p_limit int default 100) returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform cmd_member(p_company);
  return coalesce((select jsonb_agg(x) from (
    select jsonb_build_object('id', c.id, 'paymentNo', h.no, 'direction', c.direction, 'party', p.name, 'chequeNo', c.cheque_no, 'drawerBank', c.drawer_bank, 'bankId', c.bank_id, 'date', c.cheque_date,
             'amount', c.amount, 'status', c.status, 'clearedTo', c.cleared_to, 'settledOn', c.settled_on, 'reason', c.reason) x
      from cheques c join party_payments h on h.company_id = c.company_id and h.id = c.payment_id join partners p on p.company_id = h.company_id and p.id = h.partner_id
     where c.company_id = p_company and (p_status = 'all' or c.status = p_status) order by c.cheque_date, c.created_at limit least(greatest(coalesce(p_limit, 100), 1), 500)) t), '[]'::jsonb);
end $$;

create or replace function bill_version(p_company uuid, p_id uuid) returns int language plpgsql stable security definer set search_path = public as $$
begin
  perform cmd_member(p_company);
  return coalesce((select version from sales where company_id = p_company and id = p_id), (select version from purchases where company_id = p_company and id = p_id),
                  (select version from sale_returns where company_id = p_company and id = p_id), (select version from purchase_returns where company_id = p_company and id = p_id),
                  (select version from party_payments where company_id = p_company and id = p_id));
end $$;

-- a bill that a payment settles can not be edited or cancelled until that payment is changed
do $$
declare d text; f text; a text := 'return d;';
begin
  foreach f in array array['sale_changeable(uuid,uuid,integer,text)', 'purchase_changeable(uuid,uuid,integer,text)'] loop
    d := pg_get_functiondef(f::regprocedure);
    continue when position('payment_allocations' in d) > 0;
    d := replace(d, a, 'if exists (select 1 from payment_allocations where company_id = p_company and bill_id = p_id) then raise exception ''VALIDATION: a payment is applied to this bill. Cancel or edit that payment first.''; end if;' || chr(10) || '  ' || a);
    execute d;
  end loop;
end $$;

revoke all on function payment_accounts(uuid), supplier_due(uuid, uuid), bill_open(uuid, text, uuid, uuid), payment_post(uuid, jsonb, jsonb), payment_unpost(uuid, uuid, bigint), payment_changeable(uuid, uuid, int, text) from public, anon, authenticated;
revoke all on function payment_create(uuid, jsonb), payment_update(uuid, uuid, jsonb), payment_cancel(uuid, uuid, int, text), cheque_settle(uuid, uuid, text, text, text, text), cheque_page(uuid, text, int), payment_open_bills(uuid, text, uuid, uuid) from public, anon;
grant execute on function payment_create(uuid, jsonb), payment_update(uuid, uuid, jsonb), payment_cancel(uuid, uuid, int, text), cheque_settle(uuid, uuid, text, text, text, text), cheque_page(uuid, text, int), payment_open_bills(uuid, text, uuid, uuid) to authenticated;
