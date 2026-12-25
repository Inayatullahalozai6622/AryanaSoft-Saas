-- 0032: PURCHASE edit and cancel (step 6b). Goods that are already sold or used protect their purchase: an edit / cancel
-- that would change the lot or cost of any other document is refused as a whole. Needs 0031.
do $$ begin if to_regclass('purchases') is null then raise exception 'RUN MIGRATION 0031 FIRST'; end if; end $$;

create table if not exists purchase_versions (
  company_id uuid not null, purchase_id uuid not null, version int not null, action text not null, reason text not null,
  bill jsonb not null, user_id uuid, at timestamptz not null default now(),
  primary key (company_id, purchase_id, version),
  foreign key (company_id, purchase_id) references purchases (company_id, id) on delete cascade
);
alter table purchase_versions enable row level security;
drop policy if exists read_own_company on purchase_versions; create policy read_own_company on purchase_versions for select using (is_member(company_id));
revoke all on purchase_versions from anon;
revoke insert, update, delete, truncate on purchase_versions from authenticated;
drop trigger if exists purchase_cmd_flag on purchase_versions;
create trigger purchase_cmd_flag before insert on purchase_versions for each row execute function sale_unpost_flag();

-- server bills (sale and purchase) change only through their commands
create or replace function sale_doc_guard() returns trigger language plpgsql set search_path = public as $$
declare k text;
begin
  if coalesce(current_setting('aryana.sale_cmd', true), '') = 'on' then return new; end if;
  if old.coll <> 'bills' or old.deleted or (coalesce(old.data ->> 'serverSale', '') <> 'true' and coalesce(old.data ->> 'serverPurchase', '') <> 'true') then return new; end if;
  if not new.deleted then
    foreach k in array array['type', 'serverSale', 'serverPurchase', 'no', 'date', 'customerId', 'supplierId', 'netTotal', 'netPaid', 'taxAmt', 'discAmt', 'extraCharges'] loop
      if new.data -> k is distinct from old.data -> k then raise exception 'SERVER_BILL: this bill can only be changed with Edit on the Bills Record'; end if;
    end loop;
    if (select jsonb_agg(jsonb_build_array(x ->> 'itemId', (x ->> 'qty')::numeric, (x ->> 'rate')::numeric, x -> 'netCost') order by n) from jsonb_array_elements(new.data -> 'items') with ordinality t(x, n))
       is distinct from (select jsonb_agg(jsonb_build_array(x ->> 'itemId', (x ->> 'qty')::numeric, (x ->> 'rate')::numeric, x -> 'netCost') order by n) from jsonb_array_elements(old.data -> 'items') with ordinality t(x, n)) then
      raise exception 'SERVER_BILL: this bill can only be changed with Edit on the Bills Record';
    end if;
    return new;
  end if;
  raise exception 'SERVER_BILL: this bill can only be cancelled from the Bills Record';
end $$;

-- lot and cost of every line, in any document, that used one of these items (the purchase itself not included)
create or replace function purchase_used(p_company uuid, p_items text[], p_self text) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_array(d.coll, d.id, x.o ->> 'itemId', x.o -> 'lots', round(coalesce(cloud_jnum(x.o -> 'cp'), 0)::numeric, 4)) order by d.coll, d.id, x.o ->> 'itemId', x.o::text), '[]'::jsonb)
    from cloud_docs d cross join lateral jsonb_path_query(d.data, 'strict $.** ? (@.itemId.type() == "string")') x(o)
   where d.company_id = p_company and not d.deleted and d.id <> p_self and d.coll <> 'cancelled_bills'
     and x.o ->> 'itemId' = any (p_items) and jsonb_typeof(x.o -> 'lots') = 'array';
$$;

-- after the change: nothing that was sold / used may have moved, and no stock may be below zero
create or replace function purchase_verify(p_company uuid, p_id uuid, p_items text[], p_before jsonb, p_new jsonb) returns void language plpgsql security definer set search_path = public as $$
declare r record; v_name text;
begin
  for r in select u.x ->> 2 item, sum((a ->> 'qty')::numeric) used from jsonb_array_elements(p_before) u(x), jsonb_array_elements(u.x -> 3) a
            where a ->> 'lotId' = 'P|' || p_id group by 1 loop
    if coalesce((select sum((l ->> 'qty')::numeric) from jsonb_array_elements(coalesce(p_new, '[]'::jsonb)) l where l ->> 'itemId' = r.item), 0) + 0.0000001 < r.used then
      select name into v_name from products where company_id = p_company and doc_id = r.item;
      raise exception 'USED: % of % from this bill is already sold or used, so the quantity can not be less than that', round(r.used, 3), coalesce(v_name, 'an item');
    end if;
  end loop;
  if purchase_used(p_company, p_items, p_id::text) is distinct from p_before then
    raise exception 'USED: goods of this bill are already sold or used; this change would alter the cost of those documents. Make a purchase return instead.';
  end if;
  select data ->> 'name' into v_name from cloud_docs where company_id = p_company and coll = 'inventory' and id = any (p_items) and not deleted
     and (coalesce(cloud_jnum(data -> 'stock'), 0) < -0.000001 or coalesce(cloud_jnum(data -> 'dmgStock'), 0) < -0.000001) limit 1;
  if found then raise exception 'STOCK: the stock of % would go below zero', v_name; end if;
end $$;

-- take the money, journal and stock movements of a purchase out (the document and the recompute are the caller's)
create or replace function purchase_unpost(p_company uuid, p_id uuid, p_n bigint) returns void language plpgsql security definer set search_path = public as $$
declare v_entry uuid; d record;
begin
  select entry_id into v_entry from purchases where company_id = p_company and id = p_id;
  if v_entry is not null then perform journal_reverse(p_company, v_entry); end if;
  for d in select coll, id, data from cloud_docs where company_id = p_company and not deleted and coll in ('cashbook', 'bank_transactions') and data ->> 'ref' = 'purchase-' || p_id loop
    if d.coll = 'bank_transactions' then
      perform sale_bank_add(p_company, d.data ->> 'bankId', case when d.data ->> 'type' = 'in' then -1 else 1 end * coalesce(cloud_jnum(d.data -> 'amount'), 0)::numeric, p_n);
    end if;
    perform cloud_cmd_del(p_company, d.coll, d.id, auth.uid(), p_n);
  end loop;
  for d in select id from cloud_docs where company_id = p_company and coll = 'stock_movements' and not deleted and data ->> 'sourceId' = p_id::text loop
    perform cloud_cmd_del(p_company, 'stock_movements', d.id, auth.uid(), p_n);
  end loop;
  update purchases set entry_id = null where company_id = p_company and id = p_id;
end $$;

create or replace function purchase_changeable(p_company uuid, p_id uuid, p_version int, p_reason text) returns jsonb language plpgsql security definer set search_path = public as $$
declare s purchases%rowtype; v_locked date; d jsonb;
begin
  select * into s from purchases where company_id = p_company and id = p_id for update;
  if not found then raise exception 'NOT_FOUND: this purchase does not exist'; end if;
  if s.status <> 'posted' then raise exception 'VALIDATION: this bill is already cancelled'; end if;
  if p_version is distinct from s.version then raise exception 'CONFLICT: someone else changed this bill. Open it again.'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'VALIDATION: write the reason'; end if;
  select locked_through into v_locked from accounting_locks where company_id = p_company;
  if v_locked is not null and s.posting_date <= v_locked then raise exception 'LOCKED: the books are locked up to %', v_locked; end if;
  perform sale_date_check(p_company, s.doc_date);
  if exists (select 1 from cloud_docs where company_id = p_company and coll = 'purchase_returns' and not deleted and data ->> 'billId' = p_id::text) then
    raise exception 'VALIDATION: this bill has a return against it';
  end if;
  select data into d from cloud_docs where company_id = p_company and coll = 'bills' and id = p_id::text and not deleted;
  if d is null then raise exception 'CONFLICT: this bill was changed outside this screen'; end if;
  return d;
end $$;

-- p_bill = the whole bill again, plus "reason" and "version"
create or replace function purchase_update(p_company uuid, p_id uuid, p_bill jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint; s purchases%rowtype; d jsonb; r jsonb; v_rates jsonb; v_ver int; v_date text; v_old text[]; v_all text[]; v_before jsonb; m record; v_q numeric;
begin
  if p_bill is null or jsonb_typeof(p_bill) <> 'object' then raise exception 'VALIDATION: the bill must be an object'; end if;
  v_n := cloud_cmd_begin(p_company, 'purchase', 'edit');
  begin v_ver := (p_bill ->> 'version')::int; exception when others then v_ver := null; end;
  d := purchase_changeable(p_company, p_id, v_ver, p_bill ->> 'reason');
  select * into s from purchases where company_id = p_company and id = p_id;
  v_date := coalesce(nullif(p_bill ->> 'date', ''), s.doc_date::text);
  if v_date <> s.doc_date::text then
    if cmd_member(p_company) <> 'owner' then raise exception 'NOT_ALLOWED: only the owner can change the bill date' using errcode = '42501'; end if;
    perform sale_date_check(p_company, v_date::date);
  end if;
  select array_agg(distinct x ->> 'itemId') into v_old from jsonb_array_elements(d -> 'items') x;
  select array_agg(distinct i) into v_all from (select unnest(v_old) i union all select x ->> 'itemId' from jsonb_array_elements(case when jsonb_typeof(p_bill -> 'items') = 'array' then p_bill -> 'items' else '[]'::jsonb end) x) t;
  v_before := purchase_used(p_company, v_all, p_id::text);
  select coalesce(jsonb_object_agg(product_id, tax_rate), '{}'::jsonb) into v_rates from purchase_lines where company_id = p_company and purchase_id = p_id;

  insert into purchase_versions (company_id, purchase_id, version, action, reason, bill, user_id) values (p_company, p_id, s.version, 'edit', btrim(p_bill ->> 'reason'), d, auth.uid());
  perform purchase_unpost(p_company, p_id, v_n);
  delete from purchase_lines where company_id = p_company and purchase_id = p_id;
  r := purchase_post(p_company, p_bill || jsonb_build_object('date', v_date), jsonb_build_object('id', p_id, 'n', v_n, 'req', s.request_id, 'no', s.no, 'createdAt', d ->> 'createdAt',
         'incl', s.prices_include_tax, 'rates', v_rates));
  perform cloud_recompute_items(p_company, v_all, auth.uid(), v_n);
  perform purchase_verify(p_company, p_id, v_all, v_before, r -> 'bill' -> 'items');
  -- the new movement lines were written while the old quantity was still in the stock figure
  for m in select id, data from cloud_docs where company_id = p_company and coll = 'stock_movements' and not deleted and data ->> 'sourceId' = p_id::text loop
    select coalesce(sum((x ->> 'qty')::numeric), 0) into v_q from jsonb_array_elements(d -> 'items') x where x ->> 'itemId' = m.data ->> 'itemId';
    perform cloud_cmd_put(p_company, 'stock_movements', m.id, m.data || jsonb_build_object('prevStock', cloud_jnum(m.data -> 'prevStock') - v_q, 'newStock', cloud_jnum(m.data -> 'newStock') - v_q), auth.uid(), v_n);
  end loop;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail)
  values (p_company, auth.uid(), 'purchase.edit', 'purchase', p_id, jsonb_build_object('no', s.no, 'was', s.total, 'now', r -> 'total', 'reason', btrim(p_bill ->> 'reason')));
  return r || jsonb_build_object('version', s.version + 1);
end $$;

create or replace function purchase_cancel(p_company uuid, p_id uuid, p_version int, p_reason text) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint; s purchases%rowtype; d jsonb; v_items text[]; v_before jsonb;
begin
  v_n := cloud_cmd_begin(p_company, 'purchase', 'cancel');
  d := purchase_changeable(p_company, p_id, p_version, p_reason);
  select * into s from purchases where company_id = p_company and id = p_id;
  if coalesce((select settings -> 'payOpts' ->> 'sameDay' from companies where id = p_company), 'true') <> 'false' and s.doc_date <> company_today(p_company) then
    raise exception 'VALIDATION: this bill can be cancelled only on the day it was made. Make a return instead.';
  end if;
  select array_agg(distinct x ->> 'itemId') into v_items from jsonb_array_elements(d -> 'items') x;
  v_before := purchase_used(p_company, v_items, p_id::text);
  insert into purchase_versions (company_id, purchase_id, version, action, reason, bill, user_id) values (p_company, p_id, s.version, 'cancel', btrim(p_reason), d, auth.uid());
  perform purchase_unpost(p_company, p_id, v_n);
  perform cloud_cmd_del(p_company, 'bills', p_id::text, auth.uid(), v_n);
  perform cloud_recompute_items(p_company, v_items, auth.uid(), v_n);
  perform purchase_verify(p_company, p_id, v_items, v_before, '[]'::jsonb);
  perform cloud_cmd_put(p_company, 'cancelled_bills', p_id::text, d || jsonb_build_object('cancelled', true, 'cancelReason', btrim(p_reason),
    'cancelledAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'cancelledBy', jsonb_build_object('id', auth.uid(), 'name', coalesce((select name from memberships where company_id = p_company and user_id = auth.uid()), 'Staff'))), auth.uid(), v_n);
  update purchases set status = 'cancelled', cancelled_at = now(), cancel_reason = btrim(p_reason), version = version + 1 where company_id = p_company and id = p_id;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'purchase.cancel', 'purchase', p_id, jsonb_build_object('no', s.no, 'total', s.total, 'reason', btrim(p_reason)));
  return jsonb_build_object('id', p_id, 'no', s.no, 'status', 'cancelled', 'chg', v_n);
end $$;

revoke all on function purchase_used(uuid, text[], text), purchase_verify(uuid, uuid, text[], jsonb, jsonb), purchase_unpost(uuid, uuid, bigint), purchase_changeable(uuid, uuid, int, text) from public, anon, authenticated;
revoke all on function purchase_update(uuid, uuid, jsonb), purchase_cancel(uuid, uuid, int, text) from public, anon;
grant execute on function purchase_update(uuid, uuid, jsonb), purchase_cancel(uuid, uuid, int, text) to authenticated;
