-- 0046: bills, returns and payments can be CREATED only by their server commands (which post the journal). Needs 0001-0045. Safe to run twice.
create or replace function cloud_no_new_documents(p_coll text, p_id text, p_old jsonb, p_new jsonb, p_kind text) returns void
language plpgsql immutable set search_path = public as $$
declare v_doc boolean;
begin
  if p_kind <> 'put' or p_coll not in ('bills', 'sale_returns', 'purchase_returns', 'customer_payments', 'supplier_payments') then return; end if;
  if p_id = '__blob__' then
    v_doc := p_new not in ('[]'::jsonb, '{}'::jsonb);
  elsif p_coll = 'bills' then
    v_doc := coalesce(p_new ->> 'type', 'sale') in ('sale', 'purchase') and (p_old is null or p_old ->> 'type' is distinct from p_new ->> 'type');
  else
    v_doc := p_old is null;
  end if;
  if v_doc then raise exception 'LOCKED: % can only be made from its own screen (server command)', p_coll using errcode = '42501'; end if;
end $$;
revoke all on function cloud_no_new_documents(text, text, jsonb, jsonb, text) from public, anon, authenticated;

do $patch$
declare v text := pg_get_functiondef('cloud_commit(uuid,uuid,jsonb)'::regprocedure);
  a text := 'perform cloud_write_guard(';
begin
  if position('cloud_no_new_documents' in v) > 0 then return; end if;
  if (length(v) - length(replace(v, a, ''))) / length(a) <> 1 then raise exception 'cloud_commit anchor not found exactly once'; end if;
  execute replace(v, a, 'perform cloud_no_new_documents(v_coll, v_id, case when v_found and not v_cur.deleted then v_cur.data end, v_data, v_kind);
    ' || a);
end $patch$;
