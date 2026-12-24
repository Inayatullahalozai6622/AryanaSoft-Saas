-- =====================================================================
-- 0025: ITEMS MASTER on real tables (products + categories / brands / units)  -  step 4c-1
--  What:   one row per item with its tax rate and its opening stock. The opening stock is posted to the journal
--          (Debit Stock / Credit Owner Capital); a correction reverses the old entry and posts a new one.
--  Old screens: every command also writes the OLD documents (inventory, stock_movements, item_categories, item_brands,
--          price_history), so bills and the costing engine keep working. Stock and cost figures stay the engine's.
--  Nothing changes for the running screens: the old item_* commands stay until the screens are switched (4c-2),
--          then products_import_legacy(company) is run once, then the old commands are removed (4c-3).
--  Needs:  0017, 0021, 0024.
-- =====================================================================
do $$ begin
  if to_regclass('tax_rates') is null or to_regprocedure('cloud_recompute_items(uuid,text[],uuid,bigint)') is null then
    raise exception 'RUN MIGRATIONS 0021 AND 0024 FIRST, then run this file again';
  end if;
end $$;

create table if not exists product_lists (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies(id) on delete cascade,
  kind        text not null check (kind in ('category', 'brand', 'unit')),
  name        text not null check (length(name) between 1 and 60),
  norm_name   text generated always as (party_norm(name)) stored,
  created_at  timestamptz not null default now(),
  unique (company_id, kind, norm_name),
  unique (company_id, id)
);

create table if not exists products (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references companies(id) on delete cascade,
  doc_id          text not null,                       -- the id bills and stock documents use for this item
  name            text not null check (length(name) between 1 and 120),
  norm_name       text generated always as (party_norm(name)) stored,
  code            text not null default '',
  category_id     uuid,
  brand_id        uuid,
  unit_id         uuid not null,
  tax_rate_id     uuid,                                -- null = the company's default rate
  sale_price      numeric(18,4) not null default 0 check (sale_price >= 0),
  wholesale_price numeric(18,4) not null default 0 check (wholesale_price >= 0),
  special_price   numeric(18,4) not null default 0 check (special_price >= 0),
  purchase_price  numeric(18,4) not null default 0 check (purchase_price >= 0),
  opening_qty     numeric(18,3) not null default 0 check (opening_qty >= 0),
  opening_cost    numeric(18,4) not null default 0 check (opening_cost >= 0),
  opening_expiry  date,
  opening_entry   uuid,
  track_expiry    boolean not null default false,
  low_alert       numeric(18,3) not null default 0 check (low_alert >= 0),
  max_level       numeric(18,3) not null default 0 check (max_level >= 0),
  location        text not null default '',
  description     text not null default '',
  status          text not null default 'active' check (status in ('active', 'inactive')),
  created_at      timestamptz not null default now(),
  created_by      uuid,
  updated_at      timestamptz not null default now(),
  updated_by      uuid,
  unique (company_id, doc_id),
  unique (company_id, norm_name),
  foreign key (company_id, category_id) references product_lists (company_id, id),
  foreign key (company_id, brand_id)    references product_lists (company_id, id),
  foreign key (company_id, unit_id)     references product_lists (company_id, id),
  foreign key (company_id, tax_rate_id) references tax_rates (company_id, id)
);
create unique index if not exists products_code_unique on products (company_id, lower(code)) where code <> '';
create index if not exists products_list on products (company_id, norm_name, id);

alter table product_lists enable row level security;
alter table products enable row level security;
drop policy if exists read_own_company on product_lists; create policy read_own_company on product_lists for select using (is_member(company_id));
drop policy if exists read_own_company on products;      create policy read_own_company on products      for select using (is_member(company_id));
revoke all on product_lists, products from anon;
revoke insert, update, delete, truncate on product_lists, products from authenticated;

-- ---------------------------------------------------------------- helpers
create or replace function product_units_ensure(p_company uuid) returns void
language sql security definer set search_path = public as $$
  insert into product_lists (company_id, kind, name)
  select p_company, 'unit', u from unnest(array['Pcs','Kg','Box','Liter','Meter','Dozen','Pack','Set','Ton','Gram']) u
  on conflict do nothing;
$$;

-- the list entry with this name (created when missing); blank = none
create or replace function product_list_id(p_company uuid, p_kind text, p_name text, p_n bigint) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_name text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g'); v_id uuid;
begin
  if v_name = '' then return null; end if;
  if length(v_name) > 60 then raise exception 'VALIDATION: the % name is too long', p_kind; end if;
  select id into v_id from product_lists where company_id = p_company and kind = p_kind and norm_name = party_norm(v_name);
  if v_id is null then
    insert into product_lists (company_id, kind, name) values (p_company, p_kind, v_name) returning id into v_id;
    if p_kind <> 'unit' then perform cloud_master_ensure(p_company, case p_kind when 'category' then 'item_categories' else 'item_brands' end, v_name, auth.uid(), p_n); end if;
  end if;
  return v_id;
end $$;

-- number from the browser: blank = 0, not negative, limited decimals (never silently rounded)
create or replace function product_num(p text, p_what text, p_dec int) returns numeric language plpgsql immutable as $$
declare v numeric;
begin
  if p is null or btrim(p) = '' then return 0; end if;
  begin v := btrim(p)::numeric; exception when others then raise exception 'VALIDATION: % is not a number', p_what; end;
  if v::text in ('NaN', 'Infinity', '-Infinity') then raise exception 'VALIDATION: % is not a number', p_what; end if;
  if v < 0 then raise exception 'VALIDATION: % can not be negative', p_what; end if;
  if v >= 1000000000000 then raise exception 'VALIDATION: % is too large', p_what; end if;
  if round(v, p_dec) <> v then raise exception 'VALIDATION: % can have at most % decimal places', p_what, p_dec; end if;
  return v;
end $$;

create or replace function product_json(r products) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', r.id, 'docId', r.doc_id, 'name', r.name, 'code', r.code,
    'category', coalesce((select name from product_lists where id = r.category_id), ''),
    'brand', coalesce((select name from product_lists where id = r.brand_id), ''),
    'unit', (select name from product_lists where id = r.unit_id), 'taxRateId', r.tax_rate_id,
    'salePrice', r.sale_price, 'wholesalePrice', r.wholesale_price, 'specialPrice', r.special_price, 'purchasePrice', r.purchase_price,
    'openingStock', r.opening_qty, 'openingCost', r.opening_cost, 'openingExpiry', coalesce(r.opening_expiry::text, ''),
    'trackExpiry', r.track_expiry, 'lowAlert', r.low_alert, 'maxLevel', r.max_level, 'location', r.location,
    'description', r.description, 'status', r.status);
$$;

create or replace function product_history(p_company uuid, p_id uuid) returns int language sql stable security definer set search_path = public as $$
  select cloud_item_history(p_company, p.doc_id)
       + (select count(*)::int from journal_lines l join journal_entries e on e.company_id = l.company_id and e.id = l.entry_id
           where l.company_id = p_company and l.party_ref = p_id::text and e.source_type <> 'product_opening')
    from products p where p.company_id = p_company and p.id = p_id;
$$;

-- opening stock in the books: reverse what is there, post what it should be now
create or replace function product_post_opening(p_company uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r products%rowtype; v_amt numeric; v_new numeric; v_r jsonb; v_date date; v_locked date;
begin
  select * into r from products where company_id = p_company and id = p_id;
  v_new := round(r.opening_qty * r.opening_cost, 2);
  if r.opening_entry is not null then
    select sum(debit) into v_amt from journal_lines where company_id = p_company and entry_id = r.opening_entry;
    if v_amt = v_new then return; end if;
    perform journal_reverse(p_company, r.opening_entry);
  end if;
  v_r := null;
  if v_new > 0 then
    v_date := (r.created_at at time zone 'UTC')::date;
    select locked_through into v_locked from accounting_locks where company_id = p_company;
    if v_locked is not null and v_date <= v_locked then v_date := company_today(p_company); end if;
    v_r := journal_post(p_company, jsonb_build_object('date', v_date, 'memo', 'Opening stock: ' || r.name, 'source_type', 'product_opening', 'source_id', p_id::text,
      'lines', jsonb_build_array(jsonb_build_object('account', 'stock', 'debit', v_new, 'party', p_id::text), jsonb_build_object('account', 'capital', 'credit', v_new))));
  end if;
  update products set opening_entry = (v_r ->> 'id')::uuid where company_id = p_company and id = p_id;
end $$;

-- write the old-shape item document. Stock / cost figures are kept; only when the opening stock changed are they rebuilt
create or replace function product_project(p_company uuid, p_id uuid, p_n bigint, p_opening boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r products%rowtype; v_cur jsonb; v_doc jsonb; v_j jsonb; v_old record; v_mv jsonb; v_date text; v_created text;
begin
  select * into r from products where company_id = p_company and id = p_id;
  select data into v_cur from cloud_docs where company_id = p_company and coll = 'inventory' and id = r.doc_id and not deleted;
  v_created := coalesce(v_cur ->> 'createdAt', to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  v_j := product_json(r) - array['id', 'docId', 'openingStock', 'openingCost', 'openingExpiry', 'purchasePrice'];
  v_doc := coalesce(v_cur, '{}'::jsonb) || v_j || jsonb_build_object('id', r.doc_id, 'createdAt', v_created, 'taxRateId', coalesce(r.tax_rate_id::text, ''),
             'rate', r.sale_price, 'retailPrice', r.sale_price);
  if p_opening or v_cur is null then
    v_doc := v_doc || jsonb_build_object('openingStock', r.opening_qty, 'openingCost', r.opening_cost, 'openingExpiry', coalesce(r.opening_expiry::text, ''),
               'purchasePrice', r.purchase_price, 'stock', r.opening_qty, 'cp', r.purchase_price, 'avgCost', r.purchase_price, 'nextCost', r.purchase_price,
               'stockValue', r.opening_qty * r.opening_cost, 'dmgStock', 0, 'dmgValue', 0);
  end if;
  perform cloud_cmd_put(p_company, 'inventory', r.doc_id, v_doc, auth.uid(), p_n);
  if p_opening then
    v_date := company_today(p_company)::text;
    for v_old in select id, data from cloud_docs where company_id = p_company and coll = 'stock_movements' and not deleted and data ->> 'itemId' = r.doc_id and data ->> 'source' = 'opening' loop
      v_date := coalesce(v_old.data ->> 'date', v_date);
      perform cloud_cmd_del(p_company, 'stock_movements', v_old.id, auth.uid(), p_n);
    end loop;
    if r.opening_qty > 0 then
      v_mv := jsonb_build_object('id', gen_random_uuid()::text, 'itemId', r.doc_id, 'type', 'in', 'qty', r.opening_qty, 'source', 'opening', 'sourceId', '', 'sourceNo', 'OPEN',
                                 'note', 'Opening Stock', 'prevStock', 0, 'newStock', r.opening_qty, 'date', v_date, 'createdAt', v_created);
      perform cloud_cmd_put(p_company, 'stock_movements', v_mv ->> 'id', v_mv, auth.uid(), p_n);
    end if;
    perform cloud_recompute_items(p_company, array[r.doc_id], auth.uid(), p_n);
  end if;
  select data into v_doc from cloud_docs where company_id = p_company and coll = 'inventory' and id = r.doc_id;
  return v_doc;
end $$;

create or replace function product_price_log(p_company uuid, p_doc text, p_old numeric, p_new numeric, p_source text, p_no text, p_n bigint) returns void
language plpgsql security definer set search_path = public as $$
declare v_id text := gen_random_uuid()::text;
begin
  if p_old is not distinct from p_new then return; end if;
  perform cloud_cmd_put(p_company, 'price_history', v_id, jsonb_build_object('id', v_id, 'itemId', p_doc, 'field', 'salePrice', 'old', p_old, 'new', p_new,
    'source', left(coalesce(p_source, ''), 40), 'sourceNo', left(coalesce(p_no, ''), 40), 'date', company_today(p_company)::text,
    'createdAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')), auth.uid(), p_n);
end $$;

-- ---------------------------------------------------------------- commands
-- p_item: { id?, name, code, category, brand, unit, taxRateId, salePrice, wholesalePrice, specialPrice, purchasePrice, openingStock,
--           openingExpiry, trackExpiry, lowAlert, maxLevel, location, description, status, source, sourceNo }  (a field not sent keeps its value)
create or replace function product_save(p_company uuid, p_item jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_n bigint; v_id uuid; v_new boolean; cur products%rowtype; r products%rowtype; j jsonb; v_dup text; v_hist int := 0; v_opening boolean; v_doc jsonb; v_tax text;
begin
  if p_item is null or jsonb_typeof(p_item) <> 'object' then raise exception 'VALIDATION: the item must be an object'; end if;
  begin v_id := nullif(btrim(coalesce(p_item ->> 'id', '')), '')::uuid; exception when others then raise exception 'VALIDATION: the item id is not valid'; end;
  v_new := v_id is null;
  v_n := cloud_cmd_begin(p_company, 'inventory', case when v_new then null else 'edit' end);
  perform product_units_ensure(p_company);
  if v_new then
    v_id := gen_random_uuid(); r.id := v_id; r.company_id := p_company; r.doc_id := v_id::text; r.created_at := now(); r.created_by := auth.uid();
    if btrim(coalesce(p_item ->> 'purchasePrice', '')) = '' then raise exception 'VALIDATION: Purchase price required'; end if;
    if btrim(coalesce(p_item ->> 'salePrice', '')) = '' then raise exception 'VALIDATION: Sale price required'; end if;
    j := jsonb_build_object('unit', 'Pcs', 'status', 'active') || p_item;
  else
    select * into cur from products where company_id = p_company and id = v_id for update;
    if not found then raise exception 'NOT_FOUND: this item no longer exists'; end if;
    r := cur; v_hist := product_history(p_company, v_id);
    j := product_json(cur) || p_item;
  end if;

  r.name := regexp_replace(btrim(coalesce(j ->> 'name', '')), '\s+', ' ', 'g');
  r.code := btrim(coalesce(j ->> 'code', ''));
  r.location := btrim(coalesce(j ->> 'location', ''));
  r.description := btrim(coalesce(j ->> 'description', ''));
  r.status := coalesce(j ->> 'status', 'active');
  if r.name = '' then raise exception 'VALIDATION: Item name is required'; end if;
  if length(r.name) > 120 or length(r.code) > 60 or length(r.location) > 120 or length(r.description) > 500 then raise exception 'VALIDATION: one of the details is too long'; end if;
  if r.status not in ('active', 'inactive') then raise exception 'VALIDATION: the status must be active or inactive'; end if;
  r.sale_price      := product_num(j ->> 'salePrice', 'Sale price', 4);
  r.wholesale_price := product_num(j ->> 'wholesalePrice', 'Wholesale price', 4);
  r.special_price   := product_num(j ->> 'specialPrice', 'Special price', 4);
  r.purchase_price  := product_num(j ->> 'purchasePrice', 'Purchase price', 4);
  r.low_alert       := product_num(j ->> 'lowAlert', 'Low stock alert', 3);
  r.max_level       := product_num(j ->> 'maxLevel', 'Maximum level', 3);
  r.opening_qty     := product_num(j ->> 'openingStock', 'Opening stock', 3);
  r.track_expiry    := coalesce(j ->> 'trackExpiry', 'false') in ('true', 't', '1');
  begin r.opening_expiry := case when r.track_expiry then nullif(btrim(coalesce(j ->> 'openingExpiry', '')), '')::date end;
  exception when others then raise exception 'VALIDATION: the expiry date is not valid'; end;

  -- the opening stock and its cost can change only while nothing else has used the item
  if v_new then v_opening := true; r.opening_cost := r.purchase_price;
  else
    if v_hist > 0 then
      if r.opening_qty <> cur.opening_qty or (p_item ? 'openingExpiry' and r.opening_expiry is distinct from cur.opening_expiry) then
        raise exception 'VALIDATION: the opening stock can not be changed because this item already has % transaction(s)', v_hist;
      end if;
      if r.purchase_price <> cur.purchase_price then raise exception 'VALIDATION: the purchase price follows purchase bills once the item has transactions'; end if;
    else r.opening_cost := r.purchase_price;
    end if;
    v_opening := v_hist = 0 and (r.opening_qty, r.opening_cost, r.opening_expiry) is distinct from (cur.opening_qty, cur.opening_cost, cur.opening_expiry);
  end if;
  if v_opening and r.opening_qty > 0 then
    if r.track_expiry and r.opening_expiry is null then raise exception 'VALIDATION: Enter the expiry date of the opening stock'; end if;
    if r.opening_cost <= 0 then raise exception 'VALIDATION: Enter the opening cost (Purchase Price)'; end if;
  end if;

  select name into v_dup from products where company_id = p_company and id <> v_id and norm_name = party_norm(r.name) limit 1;
  if v_dup is not null then raise exception 'DUPLICATE: This item name is already taken: %', v_dup; end if;
  if r.code <> '' then
    select name into v_dup from products where company_id = p_company and id <> v_id and lower(code) = lower(r.code) limit 1;
    if v_dup is not null then raise exception 'DUPLICATE: This code/barcode is already used by: %', v_dup; end if;
  end if;

  r.category_id := product_list_id(p_company, 'category', j ->> 'category', v_n);
  r.brand_id    := product_list_id(p_company, 'brand', j ->> 'brand', v_n);
  select id into r.unit_id from product_lists where company_id = p_company and kind = 'unit' and norm_name = party_norm(j ->> 'unit');
  if r.unit_id is null then raise exception 'VALIDATION: the unit is not in your unit list'; end if;

  v_tax := btrim(coalesce(j ->> 'taxRateId', ''));
  if v_tax = '' then r.tax_rate_id := null;
  else
    select id into r.tax_rate_id from tax_rates where company_id = p_company and id::text = v_tax and (is_active or id = cur.tax_rate_id);
    if r.tax_rate_id is null then raise exception 'VALIDATION: the tax rate does not exist or is not active'; end if;
  end if;
  r.updated_at := now(); r.updated_by := auth.uid();

  begin
    if v_new then
      insert into products (id, company_id, doc_id, name, code, category_id, brand_id, unit_id, tax_rate_id, sale_price, wholesale_price, special_price, purchase_price,
        opening_qty, opening_cost, opening_expiry, track_expiry, low_alert, max_level, location, description, status, created_at, created_by, updated_at, updated_by)
      values (r.id, r.company_id, r.doc_id, r.name, r.code, r.category_id, r.brand_id, r.unit_id, r.tax_rate_id, r.sale_price, r.wholesale_price, r.special_price, r.purchase_price,
        r.opening_qty, r.opening_cost, r.opening_expiry, r.track_expiry, r.low_alert, r.max_level, r.location, r.description, r.status, r.created_at, r.created_by, r.updated_at, r.updated_by);
    else
      update products set name = r.name, code = r.code, category_id = r.category_id, brand_id = r.brand_id, unit_id = r.unit_id, tax_rate_id = r.tax_rate_id,
        sale_price = r.sale_price, wholesale_price = r.wholesale_price, special_price = r.special_price, purchase_price = r.purchase_price,
        opening_qty = r.opening_qty, opening_cost = r.opening_cost, opening_expiry = r.opening_expiry, track_expiry = r.track_expiry, low_alert = r.low_alert,
        max_level = r.max_level, location = r.location, description = r.description, status = r.status, updated_at = r.updated_at, updated_by = r.updated_by
      where company_id = p_company and id = v_id;
    end if;
  exception when unique_violation then raise exception 'DUPLICATE: this item name or code is already used';
  end;

  if v_opening then perform product_post_opening(p_company, v_id); end if;
  select * into r from products where company_id = p_company and id = v_id;
  v_doc := product_project(p_company, v_id, v_n, v_opening);
  perform product_price_log(p_company, r.doc_id, case when v_new then null else cur.sale_price end, r.sale_price,
            coalesce(nullif(p_item ->> 'source', ''), case when v_new then 'Item created' else 'Item edit' end), p_item ->> 'sourceNo', v_n);
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail)
  values (p_company, auth.uid(), case when v_new then 'product.create' else 'product.edit' end, 'product', v_id,
          jsonb_build_object('name', r.name, 'was', case when v_new then null else product_json(cur) end, 'now', product_json(r)));
  return jsonb_build_object('product', product_json(r), 'item', v_doc, 'chg', v_n);
end $$;

create or replace function product_set_status(p_company uuid, p_id uuid, p_status text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_n bigint; r products%rowtype; v_doc jsonb;
begin
  v_n := cloud_cmd_begin(p_company, 'inventory', 'edit');
  if p_status is null or p_status not in ('active', 'inactive') then raise exception 'VALIDATION: the status must be active or inactive'; end if;
  update products set status = p_status, updated_at = now(), updated_by = auth.uid() where company_id = p_company and id = p_id returning * into r;
  if not found then raise exception 'NOT_FOUND: this item no longer exists'; end if;
  v_doc := product_project(p_company, p_id, v_n, false);
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'product.status', 'product', p_id, jsonb_build_object('name', r.name, 'status', p_status));
  return jsonb_build_object('product', product_json(r), 'item', v_doc, 'chg', v_n);
end $$;

create or replace function product_delete(p_company uuid, p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_n bigint; r products%rowtype; v_hist int; m record;
begin
  v_n := cloud_cmd_begin(p_company, 'inventory', 'cancel');
  select * into r from products where company_id = p_company and id = p_id for update;
  if not found then raise exception 'NOT_FOUND: this item no longer exists'; end if;
  v_hist := product_history(p_company, p_id);
  if v_hist > 0 then raise exception 'VALIDATION: % is used in % record(s), so it can not be deleted. Make it Inactive instead.', r.name, v_hist; end if;
  if r.opening_entry is not null then perform journal_reverse(p_company, r.opening_entry); end if;
  for m in select id from cloud_docs where company_id = p_company and coll = 'stock_movements' and not deleted and data ->> 'itemId' = r.doc_id loop
    perform cloud_cmd_del(p_company, 'stock_movements', m.id, auth.uid(), v_n);
  end loop;
  perform cloud_cmd_del(p_company, 'inventory', r.doc_id, auth.uid(), v_n);
  delete from products where company_id = p_company and id = p_id;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'product.delete', 'product', p_id, product_json(r));
  return jsonb_build_object('deleted', jsonb_build_array(jsonb_build_object('coll', 'inventory', 'id', r.doc_id)), 'chg', v_n);
end $$;

-- a purchase bill may re-price its items: p_updates = [{docId, salePrice?, lowAlert?}]
create or replace function product_update_prices(p_company uuid, p_updates jsonb, p_source text default 'Purchase Bill', p_source_no text default '') returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_n bigint; u jsonb; r products%rowtype; v_sale numeric; v_low numeric; v_cnt int := 0;
begin
  if p_updates is null or jsonb_typeof(p_updates) <> 'array' then raise exception 'VALIDATION: the updates must be a list'; end if;
  if jsonb_array_length(p_updates) > 500 then raise exception 'VALIDATION: too many items in one update'; end if;
  v_n := cloud_cmd_begin(p_company, 'inventory', null);
  if cmd_member(p_company) <> 'owner' and not (company_feature_on(p_company, 'purchase') and has_perm(p_company, 'purchase', 'add')) and not has_perm(p_company, 'inventory', 'edit') then
    raise exception 'NOT_ALLOWED: you do not have permission to change item prices' using errcode = '42501';
  end if;
  for u in select * from jsonb_array_elements(p_updates) loop
    select * into r from products where company_id = p_company and doc_id = u ->> 'docId' for update;
    continue when not found;
    v_sale := product_num(u ->> 'salePrice', 'Sale price', 4); v_low := product_num(u ->> 'lowAlert', 'Low stock alert', 3);
    update products set sale_price = case when v_sale > 0 then v_sale else sale_price end, low_alert = case when v_low > 0 then v_low else low_alert end,
      updated_at = now(), updated_by = auth.uid() where company_id = p_company and id = r.id;
    perform product_project(p_company, r.id, v_n, false);
    if v_sale > 0 then
      perform product_price_log(p_company, r.doc_id, r.sale_price, v_sale, p_source, p_source_no, v_n);
      if v_sale <> r.sale_price then
        insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'product.price', 'product', r.id, jsonb_build_object('name', r.name, 'was', r.sale_price, 'now', v_sale));
      end if;
    end if;
    v_cnt := v_cnt + 1;
  end loop;
  return jsonb_build_object('updated', v_cnt, 'chg', v_n);
end $$;

-- categories / brands / units. Add = any member; rename and remove need Inventory Edit
create or replace function product_list_save(p_company uuid, p_kind text, p_name text, p_id uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_n bigint; v_name text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g'); cur product_lists%rowtype; v_id uuid; v_doc record; p record; v_coll text; v_moved int := 0;
begin
  if p_kind is null or p_kind not in ('category', 'brand', 'unit') then raise exception 'VALIDATION: the list must be category, brand or unit'; end if;
  v_n := cloud_cmd_begin(p_company, 'inventory', case when p_id is null then null else 'edit' end);
  perform product_units_ensure(p_company);
  if v_name = '' then raise exception 'VALIDATION: Enter a % name.', p_kind; end if;
  if length(v_name) > 60 then raise exception 'VALIDATION: the name is too long'; end if;
  if exists (select 1 from product_lists where company_id = p_company and kind = p_kind and norm_name = party_norm(v_name) and id is distinct from p_id) then
    raise exception 'DUPLICATE: "%" already exists.', v_name;
  end if;
  v_coll := case p_kind when 'category' then 'item_categories' when 'brand' then 'item_brands' end;
  if p_id is null then v_id := product_list_id(p_company, p_kind, v_name, v_n);
  else
    select * into cur from product_lists where company_id = p_company and id = p_id and kind = p_kind for update;
    if not found then raise exception 'NOT_FOUND: this entry no longer exists'; end if;
    update product_lists set name = v_name where company_id = p_company and id = p_id; v_id := p_id;
    if v_coll is not null then
      for v_doc in select id, data from cloud_docs where company_id = p_company and coll = v_coll and not deleted and party_norm(data ->> 'name') = party_norm(cur.name) loop
        perform cloud_cmd_put(p_company, v_coll, v_doc.id, v_doc.data || jsonb_build_object('name', v_name), auth.uid(), v_n);
      end loop;
    end if;
    for p in select id from products where company_id = p_company and p_id in (category_id, brand_id, unit_id) loop
      perform product_project(p_company, p.id, v_n, false); v_moved := v_moved + 1;
    end loop;
  end if;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'product_list.save', 'product_list', v_id,
    jsonb_build_object('kind', p_kind, 'name', v_name, 'was', cur.name, 'items', v_moved));
  return jsonb_build_object('entry', jsonb_build_object('id', v_id, 'kind', p_kind, 'name', v_name), 'items_renamed', v_moved, 'chg', v_n);
end $$;

-- only an entry that no item uses can be removed
create or replace function product_list_remove(p_company uuid, p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_n bigint; cur product_lists%rowtype; v_used int; d record; v_coll text;
begin
  v_n := cloud_cmd_begin(p_company, 'inventory', 'edit');
  select * into cur from product_lists where company_id = p_company and id = p_id for update;
  if not found then raise exception 'NOT_FOUND: this entry no longer exists'; end if;
  select count(*) into v_used from products where company_id = p_company and p_id in (category_id, brand_id, unit_id);
  if v_used > 0 then raise exception 'VALIDATION: "%" is used by % item(s), so it can not be removed.', cur.name, v_used; end if;
  delete from product_lists where company_id = p_company and id = p_id;
  v_coll := case cur.kind when 'category' then 'item_categories' when 'brand' then 'item_brands' end;
  if v_coll is not null then
    for d in select id from cloud_docs where company_id = p_company and coll = v_coll and not deleted and party_norm(data ->> 'name') = party_norm(cur.name) loop
      perform cloud_cmd_del(p_company, v_coll, d.id, auth.uid(), v_n);
    end loop;
  end if;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'product_list.remove', 'product_list', p_id, jsonb_build_object('kind', cur.kind, 'name', cur.name));
  return jsonb_build_object('removed', p_id, 'chg', v_n);
end $$;

-- one page of items (keyset paging on name), stock from the engine's document
create or replace function product_page(p_company uuid, p_search text default '', p_after_name text default null, p_after_id uuid default null, p_limit int default 50) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_q text := party_norm(p_search); v_lim int := least(greatest(coalesce(p_limit, 50), 1), 200); v_rows jsonb;
begin
  perform cmd_member(p_company);
  if not company_feature_on(p_company, 'inventory') then raise exception 'NOT_ALLOWED: this module is not included in your plan (inventory)' using errcode = '42501'; end if;
  select coalesce(jsonb_agg(x.j order by x.norm_name, x.id), '[]'::jsonb) into v_rows from (
    select p.norm_name, p.id, product_json(p) || jsonb_build_object('stock', coalesce(cloud_jnum(d.data -> 'stock'), 0), 'stockValue', coalesce(cloud_jnum(d.data -> 'stockValue'), 0), 'sortName', p.norm_name) as j
      from (select * from products where company_id = p_company
              and (v_q = '' or position(v_q in norm_name) > 0 or lower(code) = lower(btrim(p_search)))
              and (p_after_name is null or (norm_name, id) > (p_after_name, p_after_id))
             order by norm_name, id limit v_lim) p
      left join cloud_docs d on d.company_id = p.company_id and d.coll = 'inventory' and d.id = p.doc_id and not d.deleted) x;
  return jsonb_build_object('rows', v_rows);
end $$;

-- ---------------------------------------------------------------- one-time import of the old items (run for a shop when the new screens go live)
create or replace function products_import_legacy(p_company uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  d record; r products%rowtype; v_n bigint := partner_clock(p_company); v_cnt int := 0; v_open int := 0; v_ren jsonb := '[]'::jsonb; j jsonb; v_exp text;
begin
  if exists (select 1 from products where company_id = p_company) then raise exception 'ALREADY_IMPORTED: this shop already has items in the new design'; end if;
  perform product_units_ensure(p_company);
  insert into product_lists (company_id, kind, name)
  select p_company, case coll when 'item_categories' then 'category' else 'brand' end, left(btrim(data ->> 'name'), 60)
    from cloud_docs where company_id = p_company and coll in ('item_categories', 'item_brands') and not deleted and btrim(coalesce(data ->> 'name', '')) <> ''
  on conflict do nothing;

  for d in select id, data from cloud_docs where company_id = p_company and coll = 'inventory' and not deleted and id <> '__blob__' order by data ->> 'createdAt', id loop
    j := d.data;
    r.id := case when d.id ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then d.id::uuid else gen_random_uuid() end;
    r.name := left(btrim(coalesce(j ->> 'name', '')), 110); if r.name = '' then r.name := 'Unnamed ' || left(r.id::text, 6); end if;
    r.code := left(btrim(coalesce(j ->> 'code', '')), 60);
    if exists (select 1 from products where company_id = p_company and norm_name = party_norm(r.name)) then
      v_ren := v_ren || jsonb_build_array(jsonb_build_object('name', r.name, 'problem', 'name already used'));
      r.name := r.name || ' (' || left(r.id::text, 4) || ')';
    end if;
    if r.code <> '' and exists (select 1 from products where company_id = p_company and lower(code) = lower(r.code)) then
      v_ren := v_ren || jsonb_build_array(jsonb_build_object('name', r.name, 'problem', 'code already used: ' || r.code)); r.code := '';
    end if;
    r.category_id := product_list_id(p_company, 'category', left(j ->> 'category', 60), v_n);
    r.brand_id := product_list_id(p_company, 'brand', left(j ->> 'brand', 60), v_n);
    r.unit_id := product_list_id(p_company, 'unit', coalesce(nullif(btrim(left(j ->> 'unit', 60)), ''), 'Pcs'), v_n);
    r.tax_rate_id := null;
    r.opening_qty := greatest(round(coalesce(cloud_jnum(j -> 'openingStock'), 0), 3), 0);
    r.opening_cost := greatest(round(coalesce(cloud_jnum(j -> 'openingCost'), cloud_jnum(j -> 'purchasePrice'), 0), 4), 0);
    v_exp := btrim(coalesce(j ->> 'openingExpiry', ''));
    r.opening_expiry := null;
    if v_exp ~ '^\d{4}-\d{2}-\d{2}$' then begin r.opening_expiry := v_exp::date; exception when others then r.opening_expiry := null; end; end if;
    r.created_at := now();
    if (j ->> 'createdAt') ~ '^\d{4}-\d{2}-\d{2}' then begin r.created_at := (j ->> 'createdAt')::timestamptz; exception when others then r.created_at := now(); end; end if;
    insert into products (id, company_id, doc_id, name, code, category_id, brand_id, unit_id, sale_price, wholesale_price, special_price, purchase_price,
        opening_qty, opening_cost, opening_expiry, track_expiry, low_alert, max_level, location, description, status, created_at)
    values (r.id, p_company, d.id, r.name, r.code, r.category_id, r.brand_id, r.unit_id,
        greatest(round(coalesce(cloud_jnum(j -> 'salePrice'), 0), 4), 0), greatest(round(coalesce(cloud_jnum(j -> 'wholesalePrice'), 0), 4), 0),
        greatest(round(coalesce(cloud_jnum(j -> 'specialPrice'), 0), 4), 0), greatest(round(coalesce(cloud_jnum(j -> 'purchasePrice'), 0), 4), 0),
        r.opening_qty, r.opening_cost, r.opening_expiry, coalesce(j ->> 'trackExpiry', 'false') in ('true', 't', '1'),
        greatest(round(coalesce(cloud_jnum(j -> 'lowAlert'), 0), 3), 0), greatest(round(coalesce(cloud_jnum(j -> 'maxLevel'), 0), 3), 0),
        left(coalesce(j ->> 'location', ''), 120), left(coalesce(j ->> 'description', ''), 500), case when j ->> 'status' = 'inactive' then 'inactive' else 'active' end, r.created_at);
    if round(r.opening_qty * r.opening_cost, 2) > 0 then perform product_post_opening(p_company, r.id); v_open := v_open + 1; end if;
    -- only the name / code may have changed; every stock and cost figure stays exactly as it is
    perform cloud_cmd_put(p_company, 'inventory', d.id, j || jsonb_build_object('name', r.name, 'code', r.code), null, v_n);
    v_cnt := v_cnt + 1;
  end loop;
  insert into audit_log (company_id, user_id, action, entity, detail) values (p_company, auth.uid(), 'product.import', 'product',
    jsonb_build_object('items', v_cnt, 'opening_entries', v_open, 'changed', v_ren));
  return jsonb_build_object('items', v_cnt, 'opening_entries', v_open, 'changed', v_ren);
end $$;

-- ---------------------------------------------------------------- access
revoke all on function product_units_ensure(uuid), product_list_id(uuid, text, text, bigint), product_num(text, text, int), product_json(products), product_history(uuid, uuid),
  product_post_opening(uuid, uuid), product_project(uuid, uuid, bigint, boolean), product_price_log(uuid, text, numeric, numeric, text, text, bigint), products_import_legacy(uuid)
  from public, anon, authenticated;
revoke all on function product_save(uuid, jsonb), product_set_status(uuid, uuid, text), product_delete(uuid, uuid), product_update_prices(uuid, jsonb, text, text),
  product_list_save(uuid, text, text, uuid), product_list_remove(uuid, uuid), product_page(uuid, text, text, uuid, int) from public, anon;
grant execute on function product_save(uuid, jsonb), product_set_status(uuid, uuid, text), product_delete(uuid, uuid), product_update_prices(uuid, jsonb, text, text),
  product_list_save(uuid, text, text, uuid), product_list_remove(uuid, uuid), product_page(uuid, text, text, uuid, int) to authenticated;
