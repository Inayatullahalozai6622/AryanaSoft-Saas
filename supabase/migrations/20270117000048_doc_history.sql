-- 0048: change history of money documents, written by the database itself. Needs 0001-0047. Safe to run twice.
create table if not exists doc_history (
  id bigint generated always as identity primary key,
  company_id uuid not null references companies(id) on delete cascade,
  coll text not null,
  doc_id text not null,
  at timestamptz not null default now(),
  user_id uuid,
  action text not null check (action in ('changed', 'removed')),
  fields text[] not null default '{}',
  old_data jsonb not null,
  new_data jsonb
);
create index if not exists doc_history_recent on doc_history (company_id, id desc);
alter table doc_history enable row level security;
revoke all on doc_history from public, anon, authenticated;

-- what counts as a change: cost figures and time stamps the server refreshes by itself do not
create or replace function doc_history_view(p jsonb) returns jsonb language sql immutable set search_path = public as $$
  select case when jsonb_typeof(p -> 'items') = 'array'
    then jsonb_set(p, '{items}', coalesce((select jsonb_agg(case when jsonb_typeof(i) = 'object' then i - 'cost' - 'unitCost' - 'costAmt' else i end order by n)
                                             from jsonb_array_elements(p -> 'items') with ordinality t(i, n)), '[]'::jsonb))
    else p end - 'updatedAt' - 'costAt'
$$;

create or replace function doc_history_write() returns trigger language plpgsql security definer set search_path = public as $$
declare v_gone boolean; a jsonb; b jsonb; f text[];
begin
  if tg_op = 'UPDATE' then
    if old.deleted then return null; end if;
    v_gone := new.deleted;
    if not v_gone then
      a := doc_history_view(old.data); b := doc_history_view(new.data);
      select array_agg(k order by k) into f
        from (select jsonb_object_keys(a) k union select jsonb_object_keys(b)) keys
       where a -> k is distinct from b -> k;
      if f is null then return null; end if;
    end if;
  else
    if old.deleted or not exists (select 1 from companies where id = old.company_id) then return null; end if;
    v_gone := true;
  end if;
  insert into doc_history (company_id, coll, doc_id, user_id, action, fields, old_data, new_data)
    values (old.company_id, old.coll, old.id, auth.uid(), case when v_gone then 'removed' else 'changed' end,
            coalesce(f, '{}'), old.data, case when v_gone then null else new.data end);
  return null;
end $$;
revoke all on function doc_history_write() from public, anon, authenticated;

drop trigger if exists doc_history on cloud_docs;
drop trigger if exists doc_history_del on cloud_docs;
create trigger doc_history after update on cloud_docs for each row
  when (old.coll in ('bills','sale_returns','purchase_returns','customer_payments','supplier_payments','expenses','investments','withdrawals','assets'))
  execute function doc_history_write();
create trigger doc_history_del after delete on cloud_docs for each row
  when (old.coll in ('bills','sale_returns','purchase_returns','customer_payments','supplier_payments','expenses','investments','withdrawals','assets'))
  execute function doc_history_write();

-- newest first, 50 at a time, Owner only
create or replace function doc_history_list(p_company uuid, p_before bigint default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from memberships where company_id = p_company and user_id = auth.uid() and status = 'active' and role = 'owner')
     or not company_is_active(p_company) then
    raise exception 'NOT_ALLOWED: only the owner can see the change history' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', h.id, 'at', h.at, 'kind', h.coll, 'action', h.action, 'fields', h.fields,
      'by', coalesce(m.name, 'System'),
      'ref', coalesce(h.old_data ->> 'billNo', h.old_data ->> 'no', h.old_data ->> 'refNo', h.old_data ->> 'title', h.doc_id),
      'oldAmount', coalesce(h.old_data ->> 'netTotal', h.old_data ->> 'amount'),
      'newAmount', coalesce(h.new_data ->> 'netTotal', h.new_data ->> 'amount'),
      'oldDate', h.old_data ->> 'date', 'newDate', h.new_data ->> 'date') order by h.id desc)
    from (select * from doc_history where company_id = p_company and (p_before is null or id < p_before) order by id desc limit 50) h
    left join memberships m on m.company_id = h.company_id and m.user_id = h.user_id), '[]'::jsonb);
end $$;
revoke all on function doc_history_list(uuid, bigint) from public, anon;
grant execute on function doc_history_list(uuid, bigint) to authenticated;
