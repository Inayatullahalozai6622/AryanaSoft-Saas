-- 0030: a sale bill made by sale_create can be changed or removed only by the sale commands (step 5c). Needs 0029.
-- The commands set a flag for their own transaction; the browser has no way to set it.
create or replace function sale_doc_guard() returns trigger language plpgsql set search_path = public as $$
declare k text;
begin
  if coalesce(current_setting('aryana.sale_cmd', true), '') = 'on' then return new; end if;
  if old.coll <> 'bills' or old.deleted or coalesce(old.data ->> 'serverSale', '') <> 'true' then return new; end if;
  if not new.deleted then
    foreach k in array array['type', 'serverSale', 'no', 'date', 'customerId', 'netTotal', 'netPaid', 'taxAmt', 'discAmt'] loop
      if new.data -> k is distinct from old.data -> k then raise exception 'SERVER_BILL: this bill can only be changed with Edit on the Bills Record'; end if;
    end loop;
    if (select jsonb_agg(jsonb_build_array(x ->> 'itemId', (x ->> 'qty')::numeric, (x ->> 'rate')::numeric) order by n) from jsonb_array_elements(new.data -> 'items') with ordinality t(x, n))
       is distinct from (select jsonb_agg(jsonb_build_array(x ->> 'itemId', (x ->> 'qty')::numeric, (x ->> 'rate')::numeric) order by n) from jsonb_array_elements(old.data -> 'items') with ordinality t(x, n)) then
      raise exception 'SERVER_BILL: this bill can only be changed with Edit on the Bills Record';
    end if;
    return new;
  end if;
  raise exception 'SERVER_BILL: this bill can only be cancelled from the Bills Record';
end $$;
drop trigger if exists sale_doc_guard on cloud_docs;
create trigger sale_doc_guard before update on cloud_docs for each row execute function sale_doc_guard();

create or replace function sale_unpost_flag() returns trigger language plpgsql set search_path = public as $$
begin perform set_config('aryana.sale_cmd', 'on', true); return new; end $$;
-- every edit / cancel first stores the old version: that is where the flag is set
drop trigger if exists sale_cmd_flag on sale_versions;
create trigger sale_cmd_flag before insert on sale_versions for each row execute function sale_unpost_flag();
