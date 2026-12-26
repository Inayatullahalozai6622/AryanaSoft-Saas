-- 0039: transport / freight is paid SEPARATELY (cash or a bank), not added to the supplier's bill.
-- It still goes into the cost of the goods. Needs 0031 and 0032.
do $$
declare d text; k text;
  olds text[] := array[
    'v_total := v_net + v_tax + v_extra;',
    'v_paid := v_cash + v_bank;',
    '''extraCharges'', v_extra,',
    'select coalesce(jsonb_agg(x), ''[]''::jsonb) into v_j from (',
    '(''stock'', v_total - v_tax, 0::numeric, null::text),',
    '(''cash'', 0, v_cash, null),',
    'v_due date; v_soa date;'];
begin
  d := pg_get_functiondef('purchase_post(uuid,jsonb,jsonb)'::regprocedure);
  if position('v_fb' in d) = 0 then
    foreach k in array olds loop
      if position(k in d) = 0 then raise exception 'purchase_post is not the one from 0031: %', k; end if;
    end loop;
    d := replace(d, olds[1], 'v_total := v_net + v_tax;');
    d := replace(d, olds[2], olds[2] || chr(10) ||
      '  v_fb := case when v_extra > 0 then nullif(p_bill ->> ''freightBankId'', '''') end;' || chr(10) ||
      '  if v_fb is not null and not exists (select 1 from cloud_docs where company_id = p_company and coll = ''banks'' and id = v_fb and not deleted) then raise exception ''VALIDATION: the bank does not exist''; end if;' || chr(10));
    d := replace(d, olds[3], '''freight'', v_extra, ''freightBankId'', coalesce(v_fb, ''''),');
    d := replace(d, olds[4],
      'if v_extra > 0 then' || chr(10) ||
      '    v_mid := gen_random_uuid()::text;' || chr(10) ||
      '    perform cloud_cmd_put(p_company, case when v_fb is null then ''cashbook'' else ''bank_transactions'' end, v_mid, jsonb_build_object(''id'', v_mid, ''type'', ''out'', ''amount'', v_extra,' || chr(10) ||
      '      ''transaction'', ''Transport / Freight'', ''detail'', ''Purchase #'' || v_no || '' — '' || v_sup.name, ''note'', v_doc ->> ''comments'', ''ref'', ''purchase-'' || v_id, ''date'', v_date::text, ''createdAt'', v_now)' || chr(10) ||
      '      || case when v_fb is null then ''{}''::jsonb else jsonb_build_object(''bankId'', v_fb) end, auth.uid(), v_n);' || chr(10) ||
      '    if v_fb is not null then perform sale_bank_add(p_company, v_fb, -v_extra, v_n); end if;' || chr(10) ||
      '  end if;' || chr(10) || '  ' || olds[4]);
    d := replace(d, olds[5], '(''stock'', v_total - v_tax + v_extra, 0::numeric, null::text),');
    d := replace(d, olds[6], '(''cash'', 0, v_cash + case when v_fb is null then v_extra else 0 end, null),' || chr(10) ||
      '      (''bank'', 0, case when v_fb is not null then v_extra else 0 end, v_fb),');
    d := replace(d, olds[7], olds[7] || ' v_fb text;');
    execute d;
  end if;
  d := pg_get_functiondef('sale_doc_guard()'::regprocedure);
  if position('''freight''' in d) = 0 then execute replace(d, '''extraCharges'']', '''extraCharges'', ''freight'']'); end if;
end $$;
