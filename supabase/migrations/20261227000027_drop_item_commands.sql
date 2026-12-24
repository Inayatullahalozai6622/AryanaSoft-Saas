-- 0027: REMOVE THE OLD ITEM COMMANDS (step 4c-3). The screens use product_* (0025). The browser still can not add,
-- change or delete an item through cloud_commit (0015 lock). Refuses to run while a shop has items that are not in "products".
do $$
declare v_left int;
begin
  select count(*) into v_left from cloud_docs d
   where d.coll = 'inventory' and not d.deleted and d.id <> '__blob__'
     and not exists (select 1 from products p where p.company_id = d.company_id and p.doc_id = d.id);
  if v_left > 0 then raise exception 'IMPORT FIRST: % old item(s) are not in products. Run select products_import_legacy(<company id>) for that shop.', v_left; end if;
end $$;
drop function if exists item_save(uuid, jsonb);
drop function if exists item_deactivate(uuid, text);
drop function if exists item_delete(uuid, text);
drop function if exists item_update_prices(uuid, jsonb, text, text);
drop function if exists item_list_save(uuid, text, text, text);
drop function if exists item_list_delete(uuid, text, text);
