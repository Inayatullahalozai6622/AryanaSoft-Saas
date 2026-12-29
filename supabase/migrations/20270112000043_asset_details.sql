-- 0043: assets keep vendor, reference and buyer; a sale records gain / loss for the profit report. Needs 0042.
alter table shop_assets add column if not exists vendor text not null default '';
alter table shop_assets add column if not exists ref_text text not null default '';
do $$
declare d text;
  a1 text := 'return jsonb_build_object(''id'', p_id, ''no'', v_no, ''asset'', asset_doc(p_company, p_id, p_n), ''chg'', p_n);';
  a2 text := '''amount'', a.cost, ''date'', a.doc_date::text,';
  a3 text := '''date'', v_date::text, ''note'', left(coalesce(p ->> ''note'', ''''), 200),';
begin
  d := pg_get_functiondef('asset_post(uuid,jsonb,uuid,bigint,uuid,integer,date)'::regprocedure);
  if position('ref_text' in d) = 0 then
    if position(a1 in d) = 0 then raise exception 'asset_post is not the one from 0042'; end if;
    execute replace(d, a1, 'update shop_assets set vendor = left(btrim(coalesce(p ->> ''vendor'', '''')), 80), ref_text = left(btrim(coalesce(p ->> ''refText'', '''')), 60) where id = p_id;' || chr(10) || '  ' || a1);
  end if;
  d := pg_get_functiondef('asset_doc(uuid,uuid,bigint,jsonb)'::regprocedure);
  if position('refText' in d) = 0 then
    if position(a2 in d) = 0 then raise exception 'asset_doc is not the one from 0042'; end if;
    execute replace(d, a2, a2 || ' ''vendor'', a.vendor, ''refText'', a.ref_text,');
  end if;
  d := pg_get_functiondef('asset_sell(uuid,uuid,integer,jsonb)'::regprocedure);
  if position('gainLoss' in d) = 0 then
    if position(a3 in d) = 0 then raise exception 'asset_sell is not the one from 0042'; end if;
    execute replace(d, a3, a3 || ' ''gainLoss'', v_price - v_book, ''buyer'', left(btrim(coalesce(p ->> ''buyer'', '''')), 80), ''bankName'', case when v_acc <> ''cash'' then money_name(p_company, v_acc) end,');
  end if;
end $$;
