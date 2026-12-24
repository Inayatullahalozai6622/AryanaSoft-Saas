-- 0026: the items import can be run again safely: it adds only the old items that are not in "products" yet. Needs 0025.
do $$
declare d text := pg_get_functiondef('products_import_legacy(uuid)'::regprocedure);
  a text := 'if exists (select 1 from products where company_id = p_company) then raise exception ''ALREADY_IMPORTED: this shop already has items in the new design''; end if;';
  b text := 'and not deleted and id <> ''__blob__'' order by';
begin
  if position('x.doc_id = c.id' in d) > 0 then return; end if;
  if position(a in d) = 0 or position(b in d) = 0 or position('for d in select id, data from cloud_docs where' in d) = 0 then raise exception 'the import function is not the one from 0025'; end if;
  d := replace(d, a, '');
  d := replace(d, 'for d in select id, data from cloud_docs where', 'for d in select id, data from cloud_docs c where not exists (select 1 from products x where x.company_id = p_company and x.doc_id = c.id) and');
  execute d;
end $$;
