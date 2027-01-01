-- 0050: stock audit, stock count and damaged scrap are server commands with a journal entry. Needs 0001-0049. Safe to run twice.
create table if not exists stock_adjustments (
  company_id uuid not null references companies(id) on delete cascade,
  request_id uuid not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (company_id, request_id)
);
alter table stock_adjustments enable row level security;
revoke all on stock_adjustments from public, anon, authenticated;

create or replace function stock_cmd_begin(p_company uuid) returns bigint language plpgsql security definer set search_path = public as $$
declare v_n bigint;
begin
  v_n := cloud_cmd_begin(p_company, 'inventory', null);
  if perm_level(p_company, 'inventory', 'edit') = 'no' then raise exception 'NOT_ALLOWED: you do not have permission to adjust stock' using errcode = '42501'; end if;
  perform accounting_ensure(p_company);
  perform money_open(p_company, company_today(p_company));       -- lock dates
  return v_n;
end $$;

-- what the item's stock is worth right now (good + damaged), from the server's own costing engine
create or replace function stock_worth(p_company uuid, p_item text) returns numeric language sql stable security definer set search_path = public as $$
  select round((coalesce((s ->> 'value')::numeric, 0) + coalesce((s ->> 'dmgValue')::numeric, 0)), 2) from (select cloud_fifo_state(p_company, p_item) s) x
$$;

-- journal for a change of stock value: down = loss, up = the loss account is credited
create or replace function stock_value_post(p_company uuid, p_diff numeric, p_memo text, p_type text, p_id text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  if coalesce(p_diff, 0) = 0 then return null; end if;
  v := journal_post(p_company, jsonb_build_object('date', company_today(p_company), 'memo', p_memo, 'source_type', p_type, 'source_id', p_id, 'lines', jsonb_build_array(
    jsonb_build_object('account', case when p_diff < 0 then 'stock_loss' else 'stock' end, 'debit', abs(p_diff)),
    jsonb_build_object('account', case when p_diff < 0 then 'stock' else 'stock_loss' end, 'credit', abs(p_diff)))));
  return (v ->> 'id')::uuid;
end $$;

-- one audit movement (used by the single audit and by the stock count)
create or replace function stock_audit_move(p_company uuid, p_item text, p_type text, p_qty numeric, p_reason text, p_note text, p_src text, p_srcno text, p_n bigint)
returns text language plpgsql security definer set search_path = public as $$
declare v_item jsonb; v_st jsonb; v_have numeric; v_mid text := gen_random_uuid()::text; v_stock numeric; v_before numeric; v_got numeric; v_doc jsonb; v_today date := company_today(p_company);
begin
  select data into v_item from cloud_docs where company_id = p_company and coll = 'inventory' and id = p_item and not deleted;
  if v_item is null then raise exception 'VALIDATION: this item does not exist'; end if;
  v_st := cloud_fifo_state(p_company, p_item); v_have := coalesce((v_st ->> 'stock')::numeric, 0);
  if p_type = 'out' and p_qty > v_have then raise exception 'STOCK: only % of % is in stock', round(v_have, 3), v_item ->> 'name'; end if;
  v_stock := coalesce(cloud_jnum(v_item -> 'stock'), 0)::numeric;
  v_before := stock_worth(p_company, p_item);
  perform cloud_cmd_put(p_company, 'stock_movements', v_mid, jsonb_build_object('id', v_mid, 'serverRef', true, 'itemId', p_item, 'type', p_type, 'qty', p_qty, 'source', 'audit', 'sourceId', p_src, 'sourceNo', p_srcno,
      'note', p_note, 'prevStock', v_stock, 'newStock', v_stock + case when p_type = 'in' then p_qty else -p_qty end, 'date', v_today::text,
      'createdAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'reasonType', p_reason)
    || case when p_type = 'in' then jsonb_build_object('lotCost', coalesce(cloud_jnum(v_item -> 'cp'), cloud_jnum(v_item -> 'purchasePrice'), 0)) else '{}'::jsonb end
    || case when p_type = 'out' and p_reason = 'Damaged' then jsonb_build_object('toDamaged', true) else '{}'::jsonb end, auth.uid(), p_n);
  perform cloud_recompute_items(p_company, array[p_item], auth.uid(), p_n);
  if p_type = 'out' then
    select data into v_doc from cloud_docs where company_id = p_company and coll = 'stock_movements' and id = v_mid;
    select coalesce(sum((a ->> 'qty')::numeric), 0) into v_got from jsonb_array_elements(coalesce(v_doc -> 'lots', '[]'::jsonb)) a;
    if abs(v_got - p_qty) > 0.0001 then raise exception 'STOCK: not enough stock lots for %', v_item ->> 'name'; end if;
  end if;
  perform stock_value_post(p_company, stock_worth(p_company, p_item) - v_before, 'Stock audit (' || p_reason || ') - ' || coalesce(v_item ->> 'name', ''), 'stock_audit', v_mid);
  return v_mid;
end $$;

create or replace function stock_adjust(p_company uuid, p jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint := stock_cmd_begin(p_company); v_req uuid; r jsonb; v_qty numeric; v_note text := left(btrim(coalesce(p ->> 'note', '')), 300);
  v_reason text := left(btrim(coalesce(p ->> 'reasonType', '')), 40); v_type text := p ->> 'type'; v_id text;
begin
  begin v_req := (p ->> 'requestId')::uuid; exception when others then v_req := null; end;
  if v_req is null then raise exception 'VALIDATION: requestId is required'; end if;
  select result into r from stock_adjustments where company_id = p_company and request_id = v_req;
  if found then return r || '{"repeat":true}'; end if;
  if v_type is null or v_type not in ('in', 'out') then raise exception 'VALIDATION: add or remove?'; end if;
  v_qty := product_num(p ->> 'qty', 'Quantity', 3);
  if v_qty is null or v_qty <= 0 then raise exception 'VALIDATION: enter a valid quantity'; end if;
  if v_reason = '' or v_note = '' then raise exception 'VALIDATION: write the reason of this audit'; end if;
  v_id := stock_audit_move(p_company, p ->> 'itemId', v_type, v_qty, v_reason, 'Audit: ' || v_reason || ' — ' || v_note, '', '', v_n);
  r := jsonb_build_object('id', v_id);
  insert into stock_adjustments values (p_company, v_req, r);
  insert into audit_log (company_id, user_id, action, entity, detail) values (p_company, auth.uid(), 'stock.adjust', 'item', jsonb_build_object('itemId', p ->> 'itemId', 'type', v_type, 'qty', v_qty, 'reason', v_reason));
  return r;
end $$;

-- post a whole count: the server compares the counted figure with its own stock; all lines or nothing
create or replace function stock_count_post(p_company uuid, p jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint := stock_cmd_begin(p_company); v_id text := p ->> 'id'; v_doc jsonb; l jsonb; v_lines jsonb := '[]'::jsonb; v_cnt numeric; v_have numeric; v_var numeric; v_adj int := 0; v_item jsonb;
begin
  if coalesce(v_id, '') = '' or jsonb_typeof(p -> 'lines') is distinct from 'array' then raise exception 'VALIDATION: count not found'; end if;
  if jsonb_array_length(p -> 'lines') > 2000 then raise exception 'VALIDATION: at most 2000 lines in one count'; end if;
  select data into v_doc from cloud_docs where company_id = p_company and coll = 'stock_counts' and id = v_id and not deleted;
  if v_doc ->> 'status' = 'posted' then raise exception 'VALIDATION: this count is already posted'; end if;
  if (select count(*) <> count(distinct x ->> 'itemId') from jsonb_array_elements(p -> 'lines') x) then raise exception 'VALIDATION: an item is in the count twice'; end if;
  for l in select * from jsonb_array_elements(p -> 'lines') loop
    select data into v_item from cloud_docs where company_id = p_company and coll = 'inventory' and id = l ->> 'itemId' and not deleted;
    if v_item is null or coalesce(l ->> 'counted', '') = '' then v_lines := v_lines || l; continue; end if;
    v_cnt := product_num(l ->> 'counted', 'Counted quantity', 3);
    if v_cnt < 0 then raise exception 'VALIDATION: a counted quantity can not be negative'; end if;
    v_have := round(coalesce((cloud_fifo_state(p_company, l ->> 'itemId') ->> 'stock')::numeric, 0), 3);
    v_var := v_cnt - v_have;
    if v_var <> 0 then
      perform stock_audit_move(p_company, l ->> 'itemId', case when v_var < 0 then 'out' else 'in' end, abs(v_var), 'Count Correction',
        'Audit: Count Correction — ' || coalesce(p ->> 'no', ''), v_id, coalesce(p ->> 'no', ''), v_n);
      v_adj := v_adj + 1;
    end if;
    v_lines := v_lines || (l || jsonb_build_object('counted', v_cnt, 'system', v_have, 'variance', v_var, 'cost', coalesce(cloud_jnum(v_item -> 'cp'), cloud_jnum(v_item -> 'purchasePrice'), 0)));
  end loop;
  v_doc := coalesce(v_doc, p - 'lines') || jsonb_build_object('id', v_id, 'status', 'posted', 'serverRef', true, 'lines', v_lines, 'adjustments', v_adj,
    'postedAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'postedDate', company_today(p_company)::text);
  perform cloud_cmd_put(p_company, 'stock_counts', v_id, v_doc, auth.uid(), v_n);
  insert into audit_log (company_id, user_id, action, entity, detail) values (p_company, auth.uid(), 'stock.count', 'stock_count', jsonb_build_object('no', p ->> 'no', 'adjusted', v_adj));
  return jsonb_build_object('adjusted', v_adj);
end $$;

create or replace function damaged_scrap(p_company uuid, p jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint := stock_cmd_begin(p_company); v_req uuid; r jsonb; v_item text := p ->> 'itemId'; v_lot text := p ->> 'lotId'; v_qty numeric; v_held numeric; v_before numeric; v_id text := gen_random_uuid()::text; v_name text;
begin
  begin v_req := (p ->> 'requestId')::uuid; exception when others then v_req := null; end;
  if v_req is null then raise exception 'VALIDATION: requestId is required'; end if;
  select result into r from stock_adjustments where company_id = p_company and request_id = v_req;
  if found then return r || '{"repeat":true}'; end if;
  v_qty := product_num(p ->> 'qty', 'Quantity', 3);
  if v_qty is null or v_qty <= 0 then raise exception 'VALIDATION: enter a quantity'; end if;
  select data ->> 'name' into v_name from cloud_docs where company_id = p_company and coll = 'inventory' and id = v_item and not deleted;
  if not found then raise exception 'VALIDATION: this item does not exist'; end if;
  select (x ->> 'dmgHeld')::numeric into v_held from jsonb_array_elements(cloud_fifo_state(p_company, v_item) -> 'lots') x where x ->> 'id' = v_lot;
  if v_qty > coalesce(v_held, 0) then raise exception 'STOCK: only % damaged in this lot', round(coalesce(v_held, 0), 3); end if;
  v_before := stock_worth(p_company, v_item);
  perform cloud_cmd_put(p_company, 'damaged_scraps', v_id, jsonb_build_object('id', v_id, 'serverRef', true, 'itemId', v_item, 'qty', v_qty, 'lots', jsonb_build_array(jsonb_build_object('lotId', v_lot, 'qty', v_qty)),
    'note', left(btrim(coalesce(p ->> 'note', '')), 300), 'date', company_today(p_company)::text, 'createdAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')), auth.uid(), v_n);
  perform cloud_recompute_items(p_company, array[v_item], auth.uid(), v_n);
  perform stock_value_post(p_company, stock_worth(p_company, v_item) - v_before, 'Damaged stock scrapped - ' || coalesce(v_name, ''), 'scrap', v_id);
  r := jsonb_build_object('id', v_id);
  insert into stock_adjustments values (p_company, v_req, r);
  insert into audit_log (company_id, user_id, action, entity, detail) values (p_company, auth.uid(), 'stock.scrap', 'item', jsonb_build_object('itemId', v_item, 'qty', v_qty));
  return r;
end $$;

create or replace function damaged_scrap_cancel(p_company uuid, p_id text) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_n bigint := stock_cmd_begin(p_company); d jsonb; e record; v_done boolean := false;
begin
  select data into d from cloud_docs where company_id = p_company and coll = 'damaged_scraps' and id = p_id and not deleted;
  if d is null then raise exception 'NOT_FOUND: this scrap entry does not exist'; end if;
  perform money_open(p_company, (d ->> 'date')::date);
  perform cloud_cmd_del(p_company, 'damaged_scraps', p_id, auth.uid(), v_n);
  perform cloud_recompute_items(p_company, array[d ->> 'itemId'], auth.uid(), v_n);
  for e in select id from journal_entries j where j.company_id = p_company and j.source_type = 'scrap' and j.source_id = p_id and j.reverses_id is null
             and not exists (select 1 from journal_entries x where x.reverses_id = j.id) loop
    perform journal_reverse(p_company, e.id);
  end loop;
  insert into audit_log (company_id, user_id, action, entity, detail) values (p_company, auth.uid(), 'stock.scrap_cancel', 'item', jsonb_build_object('itemId', d ->> 'itemId', 'qty', d -> 'qty'));
  return jsonb_build_object('id', p_id);
end $$;

do $$ declare f text; begin
  foreach f in array array['stock_cmd_begin(uuid)','stock_worth(uuid,text)','stock_value_post(uuid,numeric,text,text,text)','stock_audit_move(uuid,text,text,numeric,text,text,text,text,bigint)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array['stock_adjust(uuid,jsonb)','stock_count_post(uuid,jsonb)','damaged_scrap(uuid,jsonb)','damaged_scrap_cancel(uuid,text)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- the browser can no longer make, remove or re-shape these
create or replace function cloud_no_stock_writes(p_coll text, p_old jsonb, p_new jsonb, p_kind text) returns void language plpgsql immutable set search_path = public as $$
declare v boolean := false;
begin
  if p_coll = 'damaged_scraps' then v := true;
  elsif p_coll = 'stock_counts' then v := coalesce(p_old ->> 'status' = 'posted', false) or (p_kind = 'put' and coalesce(p_new ->> 'status' = 'posted', false));
  elsif p_coll = 'stock_movements' and (p_old ->> 'source' = 'audit' or (p_kind = 'put' and p_new ->> 'source' = 'audit')) then
    v := p_old is null or p_kind <> 'put' or p_old -> 'qty' is distinct from p_new -> 'qty' or p_old -> 'type' is distinct from p_new -> 'type'
         or p_old -> 'itemId' is distinct from p_new -> 'itemId' or p_old -> 'source' is distinct from p_new -> 'source';
  end if;
  if v then raise exception 'LOCKED: % can only be changed by the server', p_coll using errcode = '42501'; end if;
end $$;
revoke all on function cloud_no_stock_writes(text, jsonb, jsonb, text) from public, anon, authenticated;
do $patch$
declare v text := pg_get_functiondef('cloud_commit(uuid,uuid,jsonb)'::regprocedure); a text := 'perform cloud_write_guard(';
begin
  if position('cloud_no_stock_writes' in v) > 0 then return; end if;
  if (length(v) - length(replace(v, a, ''))) / length(a) <> 1 then raise exception 'cloud_commit anchor not found exactly once'; end if;
  execute replace(v, a, 'perform cloud_no_stock_writes(v_coll, case when v_found and not v_cur.deleted then v_cur.data end, v_data, v_kind);
    ' || a);
end $patch$;
