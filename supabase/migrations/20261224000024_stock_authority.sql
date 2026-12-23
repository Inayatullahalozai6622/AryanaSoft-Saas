-- =====================================================================
-- 0024: STOCK AND COST BELONG TO THE SERVER  -  step 4b
--  Until now the browser worked out the stock, the cost and the stock value of every item after a bill / return / stock document and SAVED those
--  figures; the server only kept them. Now the server decides:
--    * after every save (cloud_commit) that touches an item (a bill, a return, a dasti, a stock movement, the item itself, or the cost method),
--      the server recomputes that item with the costing engine of 0016 (the same engine, proven identical to the local one on thousands of cases)
--      and WRITES the stock, cost, stock value and damaged stock itself, plus the cost frozen on sale lines;
--    * whatever stock / cost figures the browser sent are replaced by the server's. When they differed, the difference is written to the audit log
--      ("stock.server_override": item, what the browser said, what the server computed), so the Owner can see if the browser was ever wrong;
--    * when the two agree (the normal case) nothing is written a second time, so the browser never gets a false "someone else changed it" conflict;
--    * if the history makes a change impossible (the engine's own conflict, e.g. a sale larger than the stock), the whole save is refused.
--  The browser may still show a preview with its own copy of the rule; the saved figures are the server's.
--  How:   two helper functions, a small change of cloud_recompute_item (do not rewrite an item when nothing changed) and three small additions to
--         cloud_commit made on the function AS IT IS DEPLOYED (patched from its own text, each anchor must be found exactly once, else this file stops).
--  Needs: 0016 (the engine) and 0015 (cloud_commit with the item rules).
-- =====================================================================
do $$ begin
  if to_regprocedure('cloud_recompute_item(uuid,text,uuid,bigint,text,text)') is null then raise exception 'RUN MIGRATION 0016 FIRST (the costing engine), then run this file again'; end if;
  if to_regprocedure('cloud_commit(uuid,uuid,jsonb)') is null then raise exception 'cloud_commit is missing'; end if;
end $$;

-- which items does a document touch?   '*' = every item (a change of the cost method)
create or replace function cloud_stock_items(p_coll text, p_data jsonb) returns text[] language sql immutable as $$
  select case
    when p_data is null or jsonb_typeof(p_data) <> 'object' then '{}'::text[]
    when p_coll = 'cost_method_log' then array['*']
    when p_coll = 'inventory' then case when p_data ->> 'id' is not null then array[p_data ->> 'id'] else '{}'::text[] end
    when p_coll in ('bills', 'cancelled_bills', 'sale_returns', 'purchase_returns', 'cancelled_sale_returns', 'cancelled_purchase_returns') then
      coalesce((select array_agg(distinct z ->> 'itemId') filter (where z ->> 'itemId' is not null)
                  from jsonb_array_elements(case when jsonb_typeof(p_data -> 'items') = 'array' then p_data -> 'items' else '[]'::jsonb end) z where jsonb_typeof(z) = 'object'), '{}'::text[])
    when p_coll in ('dasti', 'stock_movements') then case when p_data ->> 'itemId' is not null then array[p_data ->> 'itemId'] else '{}'::text[] end
    else '{}'::text[] end;
$$;

-- recompute every touched item; write the server's figures; log a difference; refuse an impossible history
create or replace function cloud_recompute_items(p_company uuid, p_items text[], p_user uuid, p_n bigint) returns int
language plpgsql security definer set search_path = public as $$
declare
  v_id text; v_ids text[]; v_pre jsonb; v_post jsonb; v_res jsonb; v_k text; v_diff jsonb; v_cnt int := 0;
  v_keys constant text[] := array['stock', 'cp', 'nextCost', 'avgCost', 'stockValue', 'dmgStock', 'dmgValue', 'purchasePrice'];
begin
  if p_items is null or cardinality(p_items) = 0 then return 0; end if;
  if '*' = any (p_items) then
    select array_agg(distinct d.id) into v_ids from cloud_docs d where d.company_id = p_company and d.coll = 'inventory' and not d.deleted and d.id <> '__blob__';
  else
    select array_agg(distinct x) into v_ids from unnest(p_items) x where x is not null and x <> '__blob__';
  end if;
  foreach v_id in array coalesce(v_ids, '{}'::text[]) loop
    select data into v_pre from cloud_docs where company_id = p_company and coll = 'inventory' and id = v_id and not deleted;
    continue when v_pre is null;                                   -- a document that names an item that does not exist (any more)
    v_res := cloud_recompute_item(p_company, v_id, p_user, p_n);
    if not coalesce((v_res ->> 'ok')::boolean, false) then
      raise exception 'VALIDATION: %', coalesce(nullif(v_res ->> 'conflict', ''), nullif(v_res ->> 'msg', ''), 'the stock of this item could not be calculated');
    end if;
    v_cnt := v_cnt + 1;
    select data into v_post from cloud_docs where company_id = p_company and coll = 'inventory' and id = v_id and not deleted;
    -- did the browser send figures that the server had to correct?
    v_diff := '{}'::jsonb;
    foreach v_k in array v_keys loop
      if v_pre ? v_k and v_post ? v_k and abs(coalesce(cloud_jnum(v_pre -> v_k), 0) - coalesce(cloud_jnum(v_post -> v_k), 0)) > 0.000001 then
        v_diff := v_diff || jsonb_build_object(v_k, jsonb_build_object('browser', v_pre -> v_k, 'server', v_post -> v_k));
      end if;
    end loop;
    if v_diff <> '{}'::jsonb then
      insert into audit_log (company_id, user_id, action, entity, detail)
      values (p_company, p_user, 'stock.server_override', 'item', jsonb_build_object('itemId', v_id, 'name', v_post ->> 'name', 'figures', v_diff));
    end if;
  end loop;
  return v_cnt;
end $$;
revoke all on function cloud_stock_items(text, jsonb), cloud_recompute_items(uuid, text[], uuid, bigint) from public, anon, authenticated;

-- ---------------------------------------------------------------- patch 1: the engine does not rewrite an item that did not change
do $$
declare v_def text; v_old text := 'perform cloud_cmd_put(p_company, ''inventory'', p_item, inv, p_user, p_n);'; v_new text; v_n int;
begin
  v_def := pg_get_functiondef('cloud_recompute_item(uuid,text,uuid,bigint,text,text)'::regprocedure);
  v_n := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
  if v_n <> 1 then raise exception 'ANCHOR: cloud_recompute_item final write found % times, expected 1', v_n; end if;
  v_new := replace(v_def, v_old, 'if inv is distinct from (select z.data from cloud_docs z where z.company_id = p_company and z.coll = ''inventory'' and z.id = p_item and not z.deleted) then ' || v_old || ' end if;');
  execute v_new;
end $$;

-- ---------------------------------------------------------------- patch 2: cloud_commit collects the items it touches and has the server recompute them
do $$
declare
  v_def text; v_new text; v_n int;
  a1 constant text := 'v_no text; v_pref text;';
  a2 constant text := 'v_found := found;';
  a3 constant text := 'v_prev := jsonb_build_object(''chg'', v_n, ''results'', v_results, ''renumbered'', v_renum);';
begin
  v_def := pg_get_functiondef('cloud_commit(uuid,uuid,jsonb)'::regprocedure);
  if position('cloud_recompute_items' in v_def) > 0 then raise exception 'cloud_commit already has the stock hook'; end if;
  v_n := (length(v_def) - length(replace(v_def, a1, ''))) / length(a1); if v_n <> 1 then raise exception 'ANCHOR 1 (declare) found % times, expected 1', v_n; end if;
  v_n := (length(v_def) - length(replace(v_def, a2, ''))) / length(a2); if v_n <> 1 then raise exception 'ANCHOR 2 (found) found % times, expected 1', v_n; end if;
  v_n := (length(v_def) - length(replace(v_def, a3, ''))) / length(a3); if v_n <> 1 then raise exception 'ANCHOR 3 (result) found % times, expected 1', v_n; end if;
  v_new := replace(v_def, a1, 'v_touch text[] := ''{}''; ' || a1);
  v_new := replace(v_new, a2, a2 || E'\n    -- 0024: remember the items this document touches, as it was and as it becomes (a deleted document has no data afterwards)\n'
                              || E'    v_touch := v_touch || cloud_stock_items(v_coll, case when v_found and not v_cur.deleted then v_cur.data end) || cloud_stock_items(v_coll, v_data);');
  v_new := replace(v_new, a3, E'-- 0024: STOCK AND COST BELONG TO THE SERVER: recompute every touched item, write the server\'s figures over the browser\'s\n'
                              || E'  perform cloud_recompute_items(p_company, v_touch, v_user, v_n);\n\n  ' || a3);
  execute v_new;
end $$;
