-- =====================================================================
-- 0015: ITEMS (the item list, Category / Brand lists) are server commands
--  Before: the Inventory screen added / changed / deleted items in the browser (duplicate checks, opening stock entry, price history, delete rule,
--          category / brand lists, default low-stock alert) and a purchase bill created or re-priced items straight in the browser copy.
--  Now:    item_save, item_deactivate, item_delete, item_update_prices, item_list_save, item_list_delete and items_apply_default_alert do it on the
--          server, in one transaction. The browser may still save the figures that stock movements keep changing (stock, cost, value, damaged stock,
--          price mirrors) until the stock / cost engine itself moves to the server; it can no longer add, delete or change the details of an item.
--  Rules:  name required and unique (spaces / capitals ignored); code / barcode unique; unit from the list; prices, alert and max level not negative;
--          opening stock not negative, an expiry date is needed when expiry is tracked, an opening cost is needed when there is opening stock; the opening
--          stock and cost can be corrected only while the item has NO transaction (bills, returns, quotations, stock movements, dasti, damaged stock);
--          purchase price is locked after that (it follows purchase bills); every change of sale price is written to the price history; a category or
--          brand typed on an item is added to its list; renaming one renames it on every item; an item with transactions can only be made inactive;
--          staff: adding is open, changing / making inactive needs Inventory Edit, deleting needs Inventory Cancel; a purchase bill may re-price the
--          items it contains (Purchase Add or Inventory Edit); the default low-stock alert is Owner only.
--  Needs:  0014.
-- =====================================================================
do $$ begin
  if to_regprocedure('bank_save(uuid,jsonb)') is null then
    raise exception 'RUN MIGRATION 0014 FIRST (20261214000014_banks.sql), then run this file again';
  end if;
end $$;

create index if not exists cloud_docs_items_gin on cloud_docs using gin ((data -> 'items') jsonb_path_ops) where coll in ('bills','sale_returns','purchase_returns','quotations') and not deleted;
create index if not exists cloud_docs_item_name_idx on cloud_docs (company_id, (lower(regexp_replace(coalesce(data ->> 'name', ''), '[\s\u00A0]+', '', 'g')))) where coll = 'inventory' and not deleted;
create index if not exists cloud_docs_item_code_idx on cloud_docs (company_id, (lower(btrim(coalesce(data ->> 'code', ''))))) where coll = 'inventory' and not deleted;
create index if not exists cloud_docs_item_ref_idx on cloud_docs (company_id, coll, (data ->> 'itemId')) where coll in ('stock_movements', 'dasti', 'damaged_scraps') and not deleted;

-- everything that has ever touched an item (its opening-stock entry does not count): the opening stock can change and the item can be deleted only when this is 0
create or replace function cloud_item_history(p_company uuid, p_item text) returns int language sql stable security definer set search_path = public as $$
  select (select count(*) from cloud_docs d where d.company_id = p_company and not d.deleted and d.coll in ('bills','sale_returns','purchase_returns','quotations')
            and (d.data -> 'items') @> jsonb_build_array(jsonb_build_object('itemId', p_item)))::int
       + (select count(*) from cloud_docs d where d.company_id = p_company and not d.deleted and d.coll = 'stock_movements'
            and d.data ->> 'itemId' = p_item and coalesce(d.data ->> 'source', '') <> 'opening')::int
       + (select count(*) from cloud_docs d where d.company_id = p_company and not d.deleted and d.coll = 'dasti' and d.data ->> 'itemId' = p_item and d.data ->> 'kind' = 'stock')::int
       + (select count(*) from cloud_docs d where d.company_id = p_company and not d.deleted and d.coll = 'damaged_scraps' and d.data ->> 'itemId' = p_item)::int;
$$;

-- a category / brand typed on an item is added to its list when it is not there yet
create or replace function cloud_master_ensure(p_company uuid, p_coll text, p_name text, p_user uuid, p_n bigint) returns void
language plpgsql security definer set search_path = public as $$
declare v_id text;
begin
  if coalesce(btrim(p_name), '') = '' then return; end if;
  if exists (select 1 from cloud_docs d where d.company_id = p_company and d.coll = p_coll and not d.deleted and cloud_party_norm(d.data ->> 'name') = cloud_party_norm(p_name)) then return; end if;
  v_id := gen_random_uuid()::text;
  perform cloud_cmd_put(p_company, p_coll, v_id, jsonb_build_object('id', v_id, 'name', p_name), p_user, p_n);
end $$;

create or replace function item_save(p_company uuid, p_item jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid(); v_n bigint; v_id text; v_new boolean; v_cur jsonb; v_base jsonb; v_doc jsonb; v_mv jsonb; v_old record;
  v_name text; v_code text; v_cat text; v_brand text; v_unit text; v_status text; v_loc text; v_desc text; v_expiry text; v_src text; v_srcno text;
  v_pur numeric; v_sal numeric; v_ws numeric; v_sp numeric; v_low numeric; v_max numeric; v_openq numeric; v_track boolean;
  v_can_open boolean := true; v_hist int; v_dup text; v_now text; v_today text; v_oldsal numeric; v_mvdate text; v_mvcreated text; v_cost numeric;
begin
  if p_item is null or jsonb_typeof(p_item) <> 'object' then raise exception 'VALIDATION: the item must be an object'; end if;
  v_id := nullif(btrim(coalesce(p_item ->> 'id', '')), ''); v_new := v_id is null;
  v_n := cloud_cmd_begin(p_company, 'inventory', case when v_new then null else 'edit' end);   -- adding is open to every active member; changing needs the Edit permission
  v_now := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'); v_today := company_today(p_company)::text;
  v_src := left(btrim(coalesce(p_item ->> 'source', '')), 40); v_srcno := left(btrim(coalesce(p_item ->> 'sourceNo', '')), 40);
  if v_new then v_id := gen_random_uuid()::text; v_base := '{}'::jsonb;
  else
    select data into v_cur from cloud_docs where company_id = p_company and coll = 'inventory' and id = v_id and not deleted;
    if v_cur is null then raise exception 'NOT_FOUND: this item no longer exists'; end if;
    v_base := v_cur;
    v_hist := cloud_item_history(p_company, v_id); v_can_open := v_hist = 0;
  end if;

  v_name   := btrim(coalesce(p_item ->> 'name', v_base ->> 'name', ''));
  v_code   := btrim(coalesce(p_item ->> 'code', v_base ->> 'code', ''));
  v_cat    := regexp_replace(btrim(coalesce(p_item ->> 'category', v_base ->> 'category', '')), '\s+', ' ', 'g');
  v_brand  := regexp_replace(btrim(coalesce(p_item ->> 'brand', v_base ->> 'brand', '')), '\s+', ' ', 'g');
  v_unit   := btrim(coalesce(p_item ->> 'unit', v_base ->> 'unit', 'Pcs'));
  v_status := coalesce(p_item ->> 'status', v_base ->> 'status', 'active');
  v_loc    := btrim(coalesce(p_item ->> 'location', v_base ->> 'location', ''));
  v_desc   := btrim(coalesce(p_item ->> 'description', v_base ->> 'description', ''));
  v_pur    := cloud_jnum(coalesce(p_item -> 'purchasePrice', v_base -> 'purchasePrice'));
  v_sal    := cloud_jnum(coalesce(p_item -> 'salePrice', v_base -> 'salePrice'));
  v_ws     := coalesce(cloud_jnum(coalesce(p_item -> 'wholesalePrice', v_base -> 'wholesalePrice')), 0);
  v_sp     := coalesce(cloud_jnum(coalesce(p_item -> 'specialPrice', v_base -> 'specialPrice')), 0);
  v_low    := coalesce(cloud_jnum(coalesce(p_item -> 'lowAlert', v_base -> 'lowAlert')), 0);
  v_max    := coalesce(cloud_jnum(coalesce(p_item -> 'maxLevel', v_base -> 'maxLevel')), 0);
  v_track  := case when p_item ? 'trackExpiry' then coalesce(p_item ->> 'trackExpiry', 'false') in ('true', 't', '1') else coalesce(v_base ->> 'trackExpiry', 'false') in ('true', 't', '1') end;
  v_openq  := coalesce(cloud_jnum(coalesce(p_item -> 'openingStock', v_base -> 'openingStock')), 0);
  v_expiry := btrim(coalesce(p_item ->> 'openingExpiry', v_base ->> 'openingExpiry', ''));

  if v_name = '' then raise exception 'VALIDATION: Item name is required'; end if;
  if length(v_name) > 120 or length(v_code) > 60 or length(v_cat) > 60 or length(v_brand) > 60 or length(v_loc) > 120 or length(v_desc) > 500 then raise exception 'VALIDATION: one of the details is too long'; end if;
  if v_unit not in ('Pcs','Kg','Box','Liter','Meter','Dozen','Pack','Set','Ton','Gram') then raise exception 'VALIDATION: the unit is not valid'; end if;
  if v_status not in ('active', 'inactive') then raise exception 'VALIDATION: the status must be active or inactive'; end if;
  if v_new and v_pur is null then raise exception 'VALIDATION: Purchase price required'; end if;
  if v_sal is null then raise exception 'VALIDATION: Sale price required'; end if;
  if coalesce(v_pur, 0) < 0 or v_sal < 0 or v_ws < 0 or v_sp < 0 or v_low < 0 or v_max < 0 or greatest(coalesce(v_pur, 0), v_sal, v_ws, v_sp, v_low, v_max) > 1000000000000 then raise exception 'VALIDATION: prices, alert and maximum level must be zero or more'; end if;
  if v_openq < 0 or v_openq > 1000000000000 then raise exception 'VALIDATION: Opening stock cannot be negative'; end if;

  select d.data ->> 'name' into v_dup from cloud_docs d where d.company_id = p_company and d.coll = 'inventory' and not d.deleted and d.id <> v_id and cloud_party_norm(d.data ->> 'name') = cloud_party_norm(v_name) limit 1;
  if v_dup is not null then raise exception 'DUPLICATE: This item name is already taken: %', v_dup; end if;
  if v_code <> '' then
    select d.data ->> 'name' into v_dup from cloud_docs d where d.company_id = p_company and d.coll = 'inventory' and not d.deleted and d.id <> v_id and lower(btrim(coalesce(d.data ->> 'code', ''))) = lower(v_code) limit 1;
    if v_dup is not null then raise exception 'DUPLICATE: This code/barcode is already used by: %', v_dup; end if;
  end if;

  -- opening stock: set when the item is added, corrected only until its first transaction
  if not v_new and not v_can_open and (v_openq is distinct from coalesce(cloud_jnum(v_base -> 'openingStock'), 0)
        or (p_item ? 'openingExpiry' and v_expiry is distinct from btrim(coalesce(v_base ->> 'openingExpiry', '')))) then
    raise exception 'VALIDATION: the opening stock can not be changed because this item already has % transaction(s)', v_hist;
  end if;
  if (v_new or v_can_open) and v_track and v_openq > 0 and v_expiry !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'VALIDATION: Enter the expiry date of the opening stock'; end if;
  if (v_new or v_can_open) and v_openq > 0 and not coalesce(v_pur, 0) > 0 and not v_new then raise exception 'VALIDATION: Enter the opening cost (Purchase Price)'; end if;

  v_oldsal := cloud_jnum(v_base -> 'salePrice');
  v_doc := v_base || jsonb_build_object('id', v_id, 'name', v_name, 'code', v_code, 'category', v_cat, 'brand', v_brand, 'unit', v_unit, 'status', v_status,
             'salePrice', v_sal, 'wholesalePrice', v_ws, 'specialPrice', v_sp, 'lowAlert', v_low, 'maxLevel', v_max, 'location', v_loc, 'description', v_desc, 'trackExpiry', v_track);
  if v_doc ? 'rate' or v_new then v_doc := v_doc || jsonb_build_object('rate', v_sal); end if;
  if v_doc ? 'retailPrice' or v_new then v_doc := v_doc || jsonb_build_object('retailPrice', v_sal); end if;

  if v_new or v_can_open then
    v_cost := coalesce(v_pur, cloud_jnum(v_base -> 'purchasePrice'), 0);
    v_doc := v_doc || jsonb_build_object('openingStock', v_openq, 'openingCost', coalesce(v_pur, 0), 'openingExpiry', case when v_track then v_expiry else '' end, 'purchasePrice', v_cost);
    if v_openq > 0 then
      v_doc := v_doc || jsonb_build_object('stock', v_openq, 'cp', v_cost, 'avgCost', v_cost, 'nextCost', v_cost, 'stockValue', v_openq * v_cost, 'dmgStock', 0, 'dmgValue', 0);
    elsif v_new then
      v_doc := v_doc || jsonb_build_object('stock', 0, 'cp', v_cost);
    else
      v_doc := v_doc || jsonb_build_object('stock', 0, 'nextCost', coalesce(cloud_jnum(v_base -> 'cp'), cloud_jnum(v_base -> 'purchasePrice'), 0), 'avgCost', coalesce(cloud_jnum(v_base -> 'cp'), cloud_jnum(v_base -> 'purchasePrice'), 0), 'stockValue', 0, 'dmgStock', 0, 'dmgValue', 0);
    end if;
  end if;
  if v_new then v_doc := v_doc || jsonb_build_object('createdAt', v_now); end if;

  perform cloud_cmd_put(p_company, 'inventory', v_id, v_doc, v_user, v_n);

  -- the opening-stock entry in the stock book is rebuilt from the corrected quantity
  if v_new or v_can_open then
    v_mvdate := v_today; v_mvcreated := v_now;
    if not v_new then
      for v_old in select id, data from cloud_docs where company_id = p_company and coll = 'stock_movements' and not deleted and data ->> 'itemId' = v_id and data ->> 'source' = 'opening' loop
        v_mvdate := coalesce(v_old.data ->> 'date', v_mvdate); v_mvcreated := coalesce(v_old.data ->> 'createdAt', v_mvcreated);
        perform cloud_cmd_del(p_company, 'stock_movements', v_old.id, v_user, v_n);
      end loop;
    end if;
    if v_openq > 0 then
      v_mv := jsonb_build_object('id', gen_random_uuid()::text, 'itemId', v_id, 'type', 'in', 'qty', v_openq, 'source', 'opening', 'sourceId', '', 'sourceNo', 'OPEN',
                                 'note', 'Opening Stock', 'prevStock', 0, 'newStock', v_openq, 'date', v_mvdate, 'createdAt', v_mvcreated);
      perform cloud_cmd_put(p_company, 'stock_movements', v_mv ->> 'id', v_mv, v_user, v_n);
    end if;
  end if;

  -- price history (sale price)
  if v_oldsal is distinct from v_sal and (v_oldsal is null or abs(v_oldsal - v_sal) >= 0.0001) then
    perform cloud_cmd_put(p_company, 'price_history', gen_random_uuid()::text,
      jsonb_build_object('id', gen_random_uuid()::text, 'itemId', v_id, 'field', 'salePrice', 'old', v_oldsal, 'new', v_sal,
                         'source', case when v_src <> '' then v_src when v_new then 'Item created' else 'Item edit' end, 'sourceNo', v_srcno, 'date', v_today, 'createdAt', v_now), v_user, v_n);
  end if;
  perform cloud_master_ensure(p_company, 'item_categories', v_cat, v_user, v_n);
  perform cloud_master_ensure(p_company, 'item_brands', v_brand, v_user, v_n);
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, v_user, case when v_new then 'item.create' else 'item.edit' end, 'item', p_company, jsonb_build_object('id', v_id, 'name', v_name));
  return jsonb_build_object('item', v_doc, 'movement', v_mv, 'chg', v_n);
end $$;

create or replace function item_deactivate(p_company uuid, p_id text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_n bigint; v_cur jsonb;
begin
  v_n := cloud_cmd_begin(p_company, 'inventory', 'edit');
  select data into v_cur from cloud_docs where company_id = p_company and coll = 'inventory' and id = p_id and not deleted;
  if v_cur is null then raise exception 'NOT_FOUND: this item no longer exists'; end if;
  v_cur := v_cur || jsonb_build_object('status', 'inactive');
  perform cloud_cmd_put(p_company, 'inventory', p_id, v_cur, auth.uid(), v_n);
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'item.deactivate', 'item', p_company, jsonb_build_object('id', p_id, 'name', v_cur ->> 'name'));
  return jsonb_build_object('item', v_cur, 'chg', v_n);
end $$;

-- delete: only an item with NO transactions (its opening-stock entry is removed with it)
create or replace function item_delete(p_company uuid, p_id text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_n bigint; v_cur jsonb; v_hist int; r record;
begin
  v_n := cloud_cmd_begin(p_company, 'inventory', 'cancel');
  select data into v_cur from cloud_docs where company_id = p_company and coll = 'inventory' and id = p_id and not deleted;
  if v_cur is null then raise exception 'NOT_FOUND: this item no longer exists'; end if;
  v_hist := cloud_item_history(p_company, p_id);
  if v_hist > 0 then raise exception 'VALIDATION: % is used in % record(s), so it can not be deleted. Make it Inactive instead.', v_cur ->> 'name', v_hist; end if;
  for r in select id from cloud_docs where company_id = p_company and coll = 'stock_movements' and not deleted and data ->> 'itemId' = p_id loop
    perform cloud_cmd_del(p_company, 'stock_movements', r.id, auth.uid(), v_n);
  end loop;
  perform cloud_cmd_del(p_company, 'inventory', p_id, auth.uid(), v_n);
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'item.delete', 'item', p_company, jsonb_build_object('id', p_id, 'name', v_cur ->> 'name'));
  return jsonb_build_object('deleted', jsonb_build_array(jsonb_build_object('coll', 'inventory', 'id', p_id)), 'chg', v_n);
end $$;

-- a purchase bill may re-price the items it contains: p_updates = [{id, salePrice?, lowAlert?}, ...]
create or replace function item_update_prices(p_company uuid, p_updates jsonb, p_source text default 'Purchase Bill', p_source_no text default '') returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_n bigint; v_u jsonb; v_cur jsonb; v_sal numeric; v_low numeric; v_old numeric; v_cnt int := 0; v_role text; v_now text; v_today text;
begin
  if p_updates is null or jsonb_typeof(p_updates) <> 'array' then raise exception 'VALIDATION: the updates must be a list'; end if;
  if jsonb_array_length(p_updates) > 500 then raise exception 'VALIDATION: too many items in one update'; end if;
  v_n := cloud_cmd_begin(p_company, 'inventory', null);
  select role into v_role from memberships where company_id = p_company and user_id = auth.uid() and status = 'active';
  if v_role <> 'owner' and not (company_feature_on(p_company, 'purchase') and has_perm(p_company, 'purchase', 'add')) and not has_perm(p_company, 'inventory', 'edit') then
    raise exception 'NOT_ALLOWED: you do not have permission to change item prices' using errcode = '42501';
  end if;
  v_now := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'); v_today := company_today(p_company)::text;
  for v_u in select * from jsonb_array_elements(p_updates) loop
    select data into v_cur from cloud_docs where company_id = p_company and coll = 'inventory' and id = v_u ->> 'id' and not deleted;
    if v_cur is null then continue; end if;
    v_sal := cloud_jnum(v_u -> 'salePrice'); v_low := cloud_jnum(v_u -> 'lowAlert');
    if (v_sal is not null and (v_sal < 0 or v_sal > 1000000000000)) or (v_low is not null and (v_low < 0 or v_low > 1000000000000)) then raise exception 'VALIDATION: a price or alert is not valid'; end if;
    if v_sal is not null and v_sal > 0 then
      v_old := cloud_jnum(v_cur -> 'salePrice');
      v_cur := v_cur || jsonb_build_object('salePrice', v_sal, 'rate', v_sal, 'retailPrice', v_sal);
      if v_old is null or abs(v_old - v_sal) >= 0.0001 then
        perform cloud_cmd_put(p_company, 'price_history', gen_random_uuid()::text,
          jsonb_build_object('id', gen_random_uuid()::text, 'itemId', v_u ->> 'id', 'field', 'salePrice', 'old', v_old, 'new', v_sal, 'source', left(coalesce(p_source, ''), 40), 'sourceNo', left(coalesce(p_source_no, ''), 40), 'date', v_today, 'createdAt', v_now), auth.uid(), v_n);
      end if;
    end if;
    if v_low is not null and v_low > 0 then v_cur := v_cur || jsonb_build_object('lowAlert', v_low); end if;
    perform cloud_cmd_put(p_company, 'inventory', v_u ->> 'id', v_cur, auth.uid(), v_n); v_cnt := v_cnt + 1;
  end loop;
  return jsonb_build_object('updated', v_cnt, 'chg', v_n);
end $$;

-- Categories / Brands lists. p_kind = 'category' or 'brand'. Add = open to every active member; rename needs Inventory Edit and renames the items that use it.
create or replace function item_list_save(p_company uuid, p_kind text, p_name text, p_id text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_coll text; v_field text; v_label text; v_n bigint; v_name text; v_old text; v_cur jsonb; v_dup text; v_doc jsonb; v_id text; r record; v_moved int := 0;
begin
  if p_kind not in ('category', 'brand') then raise exception 'VALIDATION: the list must be category or brand'; end if;
  v_coll := case when p_kind = 'category' then 'item_categories' else 'item_brands' end; v_field := p_kind; v_label := case when p_kind = 'category' then 'Category' else 'Brand' end;
  v_n := cloud_cmd_begin(p_company, 'inventory', case when p_id is null then null else 'edit' end);
  v_name := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  if v_name = '' then raise exception 'VALIDATION: Enter a % name.', lower(v_label); end if;
  if length(v_name) > 60 then raise exception 'VALIDATION: the name is too long'; end if;
  select d.data ->> 'name' into v_dup from cloud_docs d where d.company_id = p_company and d.coll = v_coll and not d.deleted and d.id is distinct from p_id and cloud_party_norm(d.data ->> 'name') = cloud_party_norm(v_name) limit 1;
  if v_dup is not null then raise exception 'DUPLICATE: "%" already exists.', v_dup; end if;
  if p_id is null then
    v_id := gen_random_uuid()::text; v_doc := jsonb_build_object('id', v_id, 'name', v_name);
    perform cloud_cmd_put(p_company, v_coll, v_id, v_doc, auth.uid(), v_n);
  else
    select data into v_cur from cloud_docs where company_id = p_company and coll = v_coll and id = p_id and not deleted;
    if v_cur is null then raise exception 'NOT_FOUND: this entry no longer exists'; end if;
    v_old := v_cur ->> 'name'; v_doc := v_cur || jsonb_build_object('name', v_name); v_id := p_id;
    perform cloud_cmd_put(p_company, v_coll, v_id, v_doc, auth.uid(), v_n);
    for r in select id, data from cloud_docs where company_id = p_company and coll = 'inventory' and not deleted and cloud_party_norm(data ->> v_field) = cloud_party_norm(v_old) loop
      perform cloud_cmd_put(p_company, 'inventory', r.id, r.data || jsonb_build_object(v_field, v_name), auth.uid(), v_n); v_moved := v_moved + 1;
    end loop;
  end if;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), case when p_id is null then 'item_list.add' else 'item_list.rename' end, 'item_list', p_company, jsonb_build_object('kind', p_kind, 'name', v_name, 'items_renamed', v_moved));
  return jsonb_build_object('entry', v_doc, 'items_renamed', v_moved, 'chg', v_n);
end $$;

-- deleting a name from the list leaves the text on the items that already use it (as before)
create or replace function item_list_delete(p_company uuid, p_kind text, p_id text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_coll text; v_n bigint; v_cur jsonb;
begin
  if p_kind not in ('category', 'brand') then raise exception 'VALIDATION: the list must be category or brand'; end if;
  v_coll := case when p_kind = 'category' then 'item_categories' else 'item_brands' end;
  v_n := cloud_cmd_begin(p_company, 'inventory', 'edit');
  select data into v_cur from cloud_docs where company_id = p_company and coll = v_coll and id = p_id and not deleted;
  if v_cur is null then raise exception 'NOT_FOUND: this entry no longer exists'; end if;
  perform cloud_cmd_del(p_company, v_coll, p_id, auth.uid(), v_n);
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'item_list.delete', 'item_list', p_company, jsonb_build_object('kind', p_kind, 'name', v_cur ->> 'name'));
  return jsonb_build_object('deleted', jsonb_build_array(jsonb_build_object('coll', v_coll, 'id', p_id)), 'chg', v_n);
end $$;

-- Settings > "apply the default low-stock alert to items that have none" (Owner only; the default is the saved company option defaultLowAlert)
create or replace function items_apply_default_alert(p_company uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_n bigint; v_role text; v_def numeric; v_cnt int := 0; r record;
begin
  v_n := cloud_cmd_begin(p_company, 'inventory', null);
  select role into v_role from memberships where company_id = p_company and user_id = auth.uid() and status = 'active';
  if v_role <> 'owner' then raise exception 'NOT_ALLOWED: only the Owner can do this' using errcode = '42501'; end if;
  select cloud_jnum(settings -> 'defaultLowAlert') into v_def from companies where id = p_company;
  if v_def is null or v_def <= 0 then raise exception 'VALIDATION: set a default low-stock alert in Settings first'; end if;
  for r in select id, data from cloud_docs where company_id = p_company and coll = 'inventory' and not deleted and id <> '__blob__' and not coalesce(cloud_jnum(data -> 'lowAlert'), 0) > 0 loop
    perform cloud_cmd_put(p_company, 'inventory', r.id, r.data || jsonb_build_object('lowAlert', v_def), auth.uid(), v_n); v_cnt := v_cnt + 1;
  end loop;
  insert into audit_log (company_id, user_id, action, entity, entity_id, detail) values (p_company, auth.uid(), 'item.default_alert', 'item', p_company, jsonb_build_object('alert', v_def, 'items', v_cnt));
  return jsonb_build_object('updated', v_cnt, 'alert', v_def, 'chg', v_n);
end $$;

-- existing shops: every category / brand already typed on an item gets its list entry now (the browser used to add these itself)
do $seed$
declare c record; v_n bigint; r record;
begin
  for c in select distinct company_id from cloud_docs where coll = 'inventory' and not deleted loop
    insert into cloud_clock (company_id, n) values (c.company_id, 0) on conflict do nothing;
    update cloud_clock set n = n + 1 where company_id = c.company_id returning n into v_n;
    for r in select distinct on (cloud_party_norm(data ->> 'category')) data ->> 'category' as nm from cloud_docs
              where company_id = c.company_id and coll = 'inventory' and not deleted and btrim(coalesce(data ->> 'category', '')) <> '' loop
      perform cloud_master_ensure(c.company_id, 'item_categories', r.nm, null, v_n);
    end loop;
    for r in select distinct on (cloud_party_norm(data ->> 'brand')) data ->> 'brand' as nm from cloud_docs
              where company_id = c.company_id and coll = 'inventory' and not deleted and btrim(coalesce(data ->> 'brand', '')) <> '' loop
      perform cloud_master_ensure(c.company_id, 'item_brands', r.nm, null, v_n);
    end loop;
  end loop;
end $seed$;

revoke all on function cloud_item_history(uuid, text), cloud_master_ensure(uuid, text, text, uuid, bigint) from public, anon, authenticated;
revoke all on function item_save(uuid, jsonb), item_deactivate(uuid, text), item_delete(uuid, text), item_update_prices(uuid, jsonb, text, text),
  item_list_save(uuid, text, text, text), item_list_delete(uuid, text, text), items_apply_default_alert(uuid) from public, anon;
grant execute on function item_save(uuid, jsonb), item_deactivate(uuid, text), item_delete(uuid, text), item_update_prices(uuid, jsonb, text, text),
  item_list_save(uuid, text, text, text), item_list_delete(uuid, text, text), items_apply_default_alert(uuid) to authenticated;

create or replace function cloud_commit(p_company uuid, p_batch uuid, p_ops jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_op jsonb; v_coll text; v_id text; v_kind text; v_data jsonb; v_base bigint;
  v_cur cloud_docs%rowtype; v_n bigint; v_feat text;
  v_results jsonb := '[]'::jsonb; v_renum jsonb := '[]'::jsonb; v_conf jsonb := '[]'::jsonb;
  v_prev jsonb; v_role text; v_found boolean;
  v_no text; v_pref text; v_len int; v_max bigint; v_new_no text; v_scope text[]; v_type text; v_nf text; v_isret boolean; v_ispay boolean; v_key text; v_k text;
begin
  if v_user is null then raise exception 'NOT_ALLOWED: please sign in' using errcode = '42501'; end if;
  select role into v_role from memberships where company_id = p_company and user_id = v_user and status = 'active';
  if v_role is null then raise exception 'NOT_ALLOWED: not a member of this company' using errcode = '42501'; end if;
  if not company_is_active(p_company) then raise exception 'COMPANY_SUSPENDED: this company is suspended or its trial has ended' using errcode = '42501'; end if;
  if jsonb_typeof(p_ops) <> 'array' then raise exception 'VALIDATION: ops must be a list'; end if;
  if jsonb_array_length(p_ops) > 2000 then raise exception 'VALIDATION: too many changes in one save'; end if;

  -- same batch sent again after a network failure: give back the first answer, apply nothing twice
  select result into v_prev from cloud_batches where company_id = p_company and batch_id = p_batch;
  if found then return v_prev || jsonb_build_object('duplicate', true); end if;

  -- one save at a time per company (this is also what makes numbering safe)
  insert into cloud_clock (company_id, n) values (p_company, 0) on conflict do nothing;
  update cloud_clock set n = n + 1 where company_id = p_company returning n into v_n;

  for v_op in select * from jsonb_array_elements(p_ops) loop
    v_coll := v_op ->> 'coll'; v_id := v_op ->> 'id'; v_kind := v_op ->> 'op'; v_data := v_op -> 'data';
    v_base := nullif(v_op ->> 'base', '')::bigint;
    if v_coll is null or v_id is null or length(v_coll) > 60 or length(v_id) > 120 or v_kind not in ('put', 'del') then
      raise exception 'VALIDATION: bad change';
    end if;
    -- customers, suppliers and areas are changed ONLY by the server commands party_save / party_delete / party_deactivate / area_save / area_delete
    if v_coll in ('customers', 'suppliers', 'areas') then
      raise exception 'LOCKED: customers, suppliers and areas can only be changed from their own screens (server commands), not saved directly from the browser' using errcode = '42501';
    end if;
    if cloud_local_only(v_coll) then raise exception 'NOT_ALLOWED: % is not stored on the server', v_coll using errcode = '42501'; end if;
    if cloud_owner_only(v_coll) and v_role <> 'owner' then
      raise exception 'NOT_ALLOWED: only the owner can change %', v_coll using errcode = '42501';
    end if;
    if v_kind = 'put' and (v_data is null or jsonb_typeof(v_data) = 'null') then raise exception 'VALIDATION: empty record'; end if;

    v_feat := cloud_feature_of(v_coll, coalesce(v_data, (select data from cloud_docs where company_id = p_company and coll = v_coll and id = v_id)));
    if v_feat is not null and not company_feature_on(p_company, v_feat) then
      raise exception 'NOT_ALLOWED: this module is not included in your plan (%)', v_feat using errcode = '42501';
    end if;

    select * into v_cur from cloud_docs where company_id = p_company and coll = v_coll and id = v_id for update;
    v_found := found;
    v_isret := v_coll in ('sale_returns','purchase_returns','cancelled_sale_returns','cancelled_purchase_returns');
    v_ispay := v_coll in ('customer_payments','supplier_payments','cancelled_payments');

    -- business rules the server enforces on its own (the browser is never the only guard)
    perform cloud_validate_doc(p_company, v_coll, v_id, case when v_found and not v_cur.deleted then v_cur.data end, v_data, v_kind);

    perform cloud_validate_return(p_company, v_coll, v_id, case when v_found and not v_cur.deleted then v_cur.data end, v_data, v_kind);

    perform cloud_validate_payment(p_company, v_coll, v_id, case when v_found and not v_cur.deleted then v_cur.data end, v_data, v_kind);

    -- ITEMS: the browser may only save the figures that stock movements keep changing (stock, cost, value, damaged stock, price mirrors).
    -- An item is added, changed, made inactive or deleted ONLY by the server commands item_save / item_deactivate / item_delete / item_update_prices,
    -- and the Category / Brand lists only by item_list_save / item_list_delete.
    if v_coll in ('item_categories', 'item_brands') then
      raise exception 'LOCKED: categories and brands can only be changed from the Categories & Brands screen (server commands)' using errcode = '42501';
    end if;
    if v_coll = 'inventory' and v_id <> '__blob__' then
      if v_kind = 'del' then raise exception 'LOCKED: an item can only be deleted from the Inventory screen (server command)' using errcode = '42501'; end if;
      if not v_found or v_cur.deleted then raise exception 'LOCKED: an item can only be added from the Inventory screen (server command)' using errcode = '42501'; end if;
      if jsonb_typeof(v_data) <> 'object' or (v_data - array['stock','cp','nextCost','avgCost','stockValue','dmgStock','dmgValue','purchasePrice','rate','retailPrice'])
           is distinct from (v_cur.data - array['stock','cp','nextCost','avgCost','stockValue','dmgStock','dmgValue','purchasePrice','rate','retailPrice']) then
        raise exception 'LOCKED: the details of an item can only be changed from the Inventory screen (server command)' using errcode = '42501';
      end if;
      foreach v_k in array array['stock','cp','nextCost','avgCost','stockValue','dmgStock','dmgValue','purchasePrice','rate','retailPrice'] loop
        if v_data ? v_k and cloud_jnum(v_data -> v_k) is null then raise exception 'VALIDATION: the item figure "%" must be a number', v_k; end if;
      end loop;
    end if;

    -- BANK ACCOUNTS: only the running balance may be saved from the browser (money entries update it). A bank is added, changed or deleted
    -- only by the server commands bank_save / bank_delete, and a wrong balance is corrected by bank_fix_balances.
    if v_coll = 'banks' and v_id <> '__blob__' then
      if v_kind = 'del' then raise exception 'LOCKED: a bank account can only be deleted from the Banks screen (server command)' using errcode = '42501'; end if;
      if not v_found or v_cur.deleted then raise exception 'LOCKED: a bank account can only be added from the Banks screen (server command)' using errcode = '42501'; end if;
      if jsonb_typeof(v_data) <> 'object' or (v_data - 'balance') is distinct from (v_cur.data - 'balance') then
        raise exception 'LOCKED: the details of a bank account can only be changed from the Banks screen (server command)' using errcode = '42501';
      end if;
      if cloud_jnum(v_data -> 'balance') is null then raise exception 'VALIDATION: the bank balance must be a number'; end if;
    end if;

    -- bills: staff need the matching permission (stock, cashbook, customer balances change as a side effect of a sale,
    -- so those lists are open to every active member; the bill itself is what the permission protects)
    if v_role <> 'owner' and (v_coll in ('bills', 'cancelled_bills') or v_isret or v_ispay) and v_feat is not null then
      if not has_perm(p_company, v_feat, case when v_coll in ('cancelled_bills','cancelled_sale_returns','cancelled_purchase_returns','cancelled_payments') or v_kind = 'del' then 'cancel' when v_found and not v_cur.deleted then 'edit' else 'add' end) then
        raise exception 'NOT_ALLOWED: you do not have permission for this action (%)', v_feat using errcode = '42501';
      end if;
    end if;

    -- someone else changed this record after the browser last saw it?
    if v_found and not v_cur.deleted then
      if v_base is distinct from v_cur.rev then v_conf := v_conf || jsonb_build_array(jsonb_build_object('coll', v_coll, 'id', v_id)); continue; end if;
    elsif v_base is not null and (not v_found) then
      -- the browser thinks it exists but it does not (removed by someone else)
      if v_kind = 'put' then v_conf := v_conf || jsonb_build_array(jsonb_build_object('coll', v_coll, 'id', v_id)); continue; end if;
    end if;

    if v_kind = 'del' then
      if v_found and not v_cur.deleted then
        update cloud_docs set deleted = true, data = 'null'::jsonb, rev = rev + 1, chg = v_n, updated_at = now(), updated_by = v_user
          where company_id = p_company and coll = v_coll and id = v_id returning rev into v_base;
        v_results := v_results || jsonb_build_array(jsonb_build_object('coll', v_coll, 'id', v_id, 'rev', v_base, 'deleted', true));
      end if;
      continue;
    end if;

    -- document number must be unique inside its list (bills + cancelled bills share one number line)
    v_nf := case when v_isret or v_ispay then 'refNo' else 'no' end;
    v_no := case when jsonb_typeof(v_data) = 'object' then v_data ->> v_nf else null end;
    -- DOCUMENT NUMBERS ARE GIVEN BY THE SERVER ONLY (counter per company and document kind). The number the browser suggests is just a guess:
    -- a new document always gets the next number of its counter; an existing document keeps the number it has.
    v_key := null;
    if v_kind = 'put' and v_id <> '__blob__' and jsonb_typeof(v_data) = 'object' then v_key := cloud_number_key(v_coll, v_data); end if;
    if v_key is not null then
      if v_found and not v_cur.deleted then
        if (v_cur.data ->> v_nf) is not null and (v_cur.data ->> v_nf) is distinct from v_no then
          v_data := jsonb_set(v_data, array[v_nf], to_jsonb(v_cur.data ->> v_nf));
          if coalesce(v_no, '') <> '' then
            v_renum := v_renum || jsonb_build_array(jsonb_build_object('coll', v_coll, 'id', v_id, 'no', v_cur.data ->> v_nf, 'was', v_no, 'field', v_nf));
          end if;
        end if;
      elsif v_key = 'sup_via' then
        -- the customer-side copy of a supplier payment carries the number of that supplier payment
        select s.data ->> 'refNo' into v_new_no from cloud_docs s where s.company_id = p_company and s.coll = 'supplier_payments' and s.id = v_data ->> 'supplierPayId' and not s.deleted;
        if v_new_no is not null and v_new_no is distinct from v_no then v_data := jsonb_set(v_data, array[v_nf], to_jsonb(v_new_no)); end if;
      else
        v_new_no := cloud_next_number(p_company, v_key);
        if v_new_no is distinct from v_no then
          v_data := jsonb_set(v_data, array[v_nf], to_jsonb(v_new_no));
          if coalesce(v_no, '') <> '' then
            v_renum := v_renum || jsonb_build_array(jsonb_build_object('coll', v_coll, 'id', v_id, 'no', v_new_no, 'was', v_no, 'field', v_nf));
          end if;
        end if;
      end if;
    else
      if v_id <> '__blob__' and v_no is not null and v_no <> ''
         and v_coll not in ('cancelled_bills', 'cancelled_sale_returns', 'cancelled_purchase_returns', 'cancelled_payments')
         and (not v_found or v_cur.deleted or (v_cur.data ->> v_nf) is distinct from v_no) then
        v_type := case when jsonb_typeof(v_data) = 'object' then v_data ->> 'type' else null end;
        v_scope := case when v_coll in ('bills', 'cancelled_bills') then array['bills', 'cancelled_bills']
                        when v_coll in ('sale_returns','cancelled_sale_returns') then array['sale_returns','cancelled_sale_returns']
                        when v_coll in ('purchase_returns','cancelled_purchase_returns') then array['purchase_returns','cancelled_purchase_returns']
                        when v_ispay then array['customer_payments','supplier_payments','cancelled_payments']
                        else array[v_coll] end;
        if exists (select 1 from cloud_docs d where d.company_id = p_company and d.coll = any (v_scope) and not d.deleted and d.id <> v_id
                   and d.data ->> v_nf = v_no and not coalesce((d.data ->> 'viaSupplier')::boolean, false)
                   and (v_coll not in ('bills', 'cancelled_bills') or d.data ->> 'type' is not distinct from v_type)) then
          v_pref := regexp_replace(v_no, '\d+\s*$', ''); v_len := length(substring(v_no from '(\d+)\s*$'));
          if v_pref is null or v_pref = '' and false then v_pref := v_no || '-'; v_len := 4; end if;
          select coalesce(max((substring(d.data ->> v_nf from '(\d+)\s*$'))::bigint), 0) into v_max
            from cloud_docs d where d.company_id = p_company and d.coll = any (v_scope) and not d.deleted
             and (v_coll not in ('bills', 'cancelled_bills') or d.data ->> 'type' is not distinct from v_type)
             and not coalesce((d.data ->> 'viaSupplier')::boolean, false)
             and d.data ->> v_nf ~ '^.*\d+\s*$' and regexp_replace(d.data ->> v_nf, '\d+\s*$', '') = v_pref;
          v_new_no := v_pref || case when length((v_max + 1)::text) >= v_len then (v_max + 1)::text else lpad((v_max + 1)::text, v_len, '0') end;
          v_data := jsonb_set(v_data, array[v_nf], to_jsonb(v_new_no));
          v_renum := v_renum || jsonb_build_array(jsonb_build_object('coll', v_coll, 'id', v_id, 'no', v_new_no, 'was', v_no, 'field', v_nf));
        end if;
      end if;
    end if;

    if v_found then
      update cloud_docs set data = v_data, rev = rev + 1, deleted = false, chg = v_n, updated_at = now(), updated_by = v_user
        where company_id = p_company and coll = v_coll and id = v_id returning rev into v_base;
    else
      insert into cloud_docs (company_id, coll, id, data, rev, chg, updated_by) values (p_company, v_coll, v_id, v_data, 1, v_n, v_user) returning rev into v_base;
    end if;
    v_results := v_results || jsonb_build_array(jsonb_build_object('coll', v_coll, 'id', v_id, 'rev', v_base));
  end loop;

  if jsonb_array_length(v_conf) > 0 then
    -- nothing is saved: the whole batch is cancelled and the browser is told which records changed
    raise exception 'CONFLICT: %', v_conf::text using errcode = '40001';
  end if;

  v_prev := jsonb_build_object('chg', v_n, 'results', v_results, 'renumbered', v_renum);
  insert into cloud_batches (company_id, batch_id, result) values (p_company, p_batch, v_prev);
  return v_prev;
end $$;


revoke all on function cloud_commit(uuid, uuid, jsonb) from public, anon;
grant execute on function cloud_commit(uuid, uuid, jsonb) to authenticated;
