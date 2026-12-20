-- =====================================================================
-- 0023: the party's tax registration number and tax-exempt flag reach the old-shape documents  -  step 3d
--  The party forms now show "Tax registration no." and "Tax exempt" (when the company has tax switched on). The server already stores them in
--  `partners` (tax_no, tax_exempt, since 0018); the screens read the old-shape lists (the projection of 0019), so the projection now carries
--  taxNo and taxExempt too, and every existing party is projected once more so its documents get the two fields.
--  Needs: 0019.
-- =====================================================================
do $$ begin
  if to_regprocedure('partner_project(uuid,uuid,bigint)') is null then raise exception 'RUN MIGRATION 0019 FIRST, then run this file again'; end if;
end $$;

create or replace function partner_project(p_company uuid, p_id uuid, p_n bigint default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  r partners%rowtype; v_n bigint := coalesce(p_n, partner_clock(p_company)); v_type text; v_area text; v_base jsonb; v_cur jsonb; v_net numeric; v_co numeric := 0; v_so numeric := 0;
begin
  select * into r from partners where company_id = p_company and id = p_id;
  if not found then
    perform cloud_cmd_del(p_company, 'customers', p_id::text, null, v_n);
    perform cloud_cmd_del(p_company, 'suppliers', p_id::text, null, v_n);
    return;
  end if;
  v_type := case when r.is_customer and r.is_supplier then 'both' when r.is_customer then 'customer' else 'supplier' end;
  select a.name into v_area from areas a where a.id = r.area_id;
  v_net := r.opening_balance;
  -- one side carries the opening balance: a single-role party its own side; a "both" party the customer side when it owes us, the supplier side when we owe it
  if r.is_customer and (not r.is_supplier or v_net > 0) then v_co := v_net; end if;
  if r.is_supplier and (not r.is_customer or v_net < 0) then v_so := -v_net; end if;
  v_base := jsonb_build_object('id', p_id::text, 'name', r.name, 'phone', r.phone, 'address', r.address, 'email', r.email, 'area', coalesce(v_area, ''),
                               'status', r.status, 'profileType', v_type, 'whatsapp', r.whatsapp, 'notes', r.notes,
                               'createdAt', to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                               'taxNo', r.tax_no, 'taxExempt', r.tax_exempt);

  if r.is_customer then
    select data into v_cur from cloud_docs where company_id = p_company and coll = 'customers' and id = p_id::text and not deleted;
    perform cloud_cmd_put(p_company, 'customers', p_id::text,
      (coalesce(v_cur, '{}'::jsonb) - 'linkedSupplierId') || v_base || jsonb_build_object('openingBalance', v_co, 'creditLimit', r.credit_limit, 'priceLevel', r.price_level)
        || case when r.is_supplier then jsonb_build_object('linkedSupplierId', p_id::text) else '{}'::jsonb end, r.updated_by, v_n);
  else perform cloud_cmd_del(p_company, 'customers', p_id::text, r.updated_by, v_n); end if;

  if r.is_supplier then
    select data into v_cur from cloud_docs where company_id = p_company and coll = 'suppliers' and id = p_id::text and not deleted;
    perform cloud_cmd_put(p_company, 'suppliers', p_id::text,
      (coalesce(v_cur, '{}'::jsonb) - 'linkedCustomerId') || v_base || jsonb_build_object('openingBalance', v_so)
        || case when r.is_customer then jsonb_build_object('linkedCustomerId', p_id::text) else '{}'::jsonb end, r.updated_by, v_n);
  else perform cloud_cmd_del(p_company, 'suppliers', p_id::text, r.updated_by, v_n); end if;
end $$;


revoke all on function partner_project(uuid, uuid, bigint) from public, anon, authenticated;
select partner_project(company_id, id) from partners;
