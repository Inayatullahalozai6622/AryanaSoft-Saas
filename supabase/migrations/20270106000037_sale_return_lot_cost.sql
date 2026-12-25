-- 0037: the cost of a sale return in the journal = what the costing engine really put back (exact lots), not the
-- average of the sale line. Needs 0036.
do $$
declare d text;
  function_missing constant text := 'sale_return_post is not the one from 0036';
  val constant text := '(select coalesce(sum(coalesce(cloud_jnum(data -> ''stockValue''), 0) + coalesce(cloud_jnum(data -> ''dmgValue''), 0)), 0) from cloud_docs where company_id = p_company and coll = ''inventory'' and id = any (v_ids) and not deleted)';
  a1 constant text := 'if v_no is null then v_no := cloud_next_number(p_company, ''sale_return''); end if;';
  a2 constant text := 'select array_agg(distinct x ->> ''itemId'') into v_ids from jsonb_array_elements(v_lines) x;';
  a3 constant text := 'perform cloud_recompute_items(p_company, v_ids, auth.uid(), v_n);';
  u1 constant text := '''createdAt'', d ->> ''createdAt'', ''date'', h.doc_date)';
begin
  d := pg_get_functiondef('sale_return_post(uuid,jsonb,jsonb)'::regprocedure);
  if position('v_before' in d) = 0 then
    if position(a1 in d) = 0 or position(a2 in d) = 0 or position(a3 in d) = 0 then raise exception '%', function_missing; end if;
    d := replace(d, a2, '');
    d := replace(d, a1, a1 || chr(10) ||
      '  select array_agg(distinct i) into v_ids from (select x ->> ''itemId'' i from jsonb_array_elements(v_lines) x union all select jsonb_array_elements_text(coalesce(p_ctx -> ''items'', ''[]''::jsonb))) t;' || chr(10) ||
      '  v_before := ' || val || ';');
    d := replace(d, a3, a3 || chr(10) || '  v_cost := round(coalesce((p_ctx ->> ''oldCost'')::numeric, 0) + ' || val || ' - v_before, 2);');
    d := replace(d, 'v_i int := 0; v_detail text;', 'v_i int := 0; v_detail text; v_before numeric;');
    execute d;
  end if;
  d := pg_get_functiondef('sale_return_update(uuid,uuid,jsonb)'::regprocedure);
  if position('oldCost' in d) = 0 then
    if position(u1 in d) = 0 then raise exception 'sale_return_update is not the one from 0036'; end if;
    d := replace(d, u1, '''createdAt'', d ->> ''createdAt'', ''date'', h.doc_date, ''oldCost'', h.cost, ''items'', to_jsonb(v_items))');
    execute d;
  end if;
end $$;
