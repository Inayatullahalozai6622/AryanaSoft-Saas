-- 0033: small read commands for the screens. The browser has NO right to read the tables directly, so the lookups the
-- item and bill screens need must be functions. Needs 0032.
create or replace function bill_version(p_company uuid, p_id uuid) returns int language plpgsql stable security definer set search_path = public as $$
begin
  perform cmd_member(p_company);
  return coalesce((select version from sales where company_id = p_company and id = p_id), (select version from purchases where company_id = p_company and id = p_id));
end $$;
create or replace function product_ref(p_company uuid, p_doc text) returns uuid language plpgsql stable security definer set search_path = public as $$
begin
  perform cmd_member(p_company);
  return (select id from products where company_id = p_company and doc_id = p_doc);
end $$;
create or replace function product_list_entries(p_company uuid, p_kind text) returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform cmd_member(p_company);
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name) from product_lists where company_id = p_company and kind = p_kind), '[]'::jsonb);
end $$;
revoke all on function bill_version(uuid, uuid), product_ref(uuid, text), product_list_entries(uuid, text) from public, anon;
grant execute on function bill_version(uuid, uuid), product_ref(uuid, text), product_list_entries(uuid, text) to authenticated;
