-- =====================================================================
-- 0019: PARTNERS -> the OLD collections (projection) + one-time import of the old customers / suppliers   -  step 3b-1
--  Why:    the bill, payment, SOA, ledger and report screens (and the server's bill rules) still read the OLD lists `customers`, `suppliers` and `areas`
--          (documents of cloud_docs). Until those modules move to the new design (steps 5-8), the server keeps those lists in step with the NEW
--          `partners` / `areas` tables by itself. The browser never writes them (cloud_commit already refuses that), so there is one owner of the truth.
--  What:   a database trigger writes, on every change of a partner or an area, the matching old-shape documents:
--            customers doc   (id = the party id) when the party is a customer   (opening balance: positive = they owe us)
--            suppliers doc   (id = the SAME party id) when the party is a supplier (opening balance: positive = WE owe them; negative = they owe us)
--            a party that is both gets both documents, linked to each other, with the SAME id. The net opening balance sits on one side only.
--            areas doc       (id = the area id; region + area).
--          A document of a side the party no longer has is deleted. A deleted party deletes its documents. The change counter of the shop is moved
--          so every other device receives the new documents with its next refresh.
--  Import: partners_import_legacy(company) turns the old customer / supplier documents of a shop into partners ONCE (refuses to run twice):
--            a linked customer + supplier pair becomes ONE party; the old supplier id is replaced by the party id inside every other document
--            (bills, payments, returns, notes ... exact id match, so a short id can never hit a different text);
--            opening balances go to the journal; a name or phone that is already taken gets a small suffix / is dropped and the result says so;
--            old documents that are no longer a party are deleted.
--          It is NOT run by this migration: it is run for a shop when the new screens go live (not open to the browser).
--  Removed later (step 3b-3): the old party_save / party_delete / party_deactivate / area_save / area_delete commands of 0013 and this projection,
--          when the last module stops reading the old lists.
--  Needs:  0013, 0018.
-- =====================================================================
do $$ begin
  if to_regclass('partners') is null or to_regprocedure('cloud_cmd_put(uuid,text,text,jsonb,uuid,bigint)') is null then
    raise exception 'RUN MIGRATIONS 0013 AND 0018 FIRST, then run this file again';
  end if;
end $$;

-- next change number of the shop (the same counter the other server commands use)
create or replace function partner_clock(p_company uuid) returns bigint
language plpgsql security definer set search_path = public as $$
declare v_n bigint;
begin
  insert into cloud_clock (company_id, n) values (p_company, 0) on conflict do nothing;
  update cloud_clock set n = n + 1 where company_id = p_company returning n into v_n;
  return v_n;
end $$;

-- write (or remove) the old-shape documents of ONE party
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
                               'createdAt', to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));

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

create or replace function partners_project_trg() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from companies where id = old.company_id) then perform partner_project(old.company_id, old.id); end if;   -- a company being removed takes its documents with it
    return old;
  end if;
  perform partner_project(new.company_id, new.id); return new;
end $$;
drop trigger if exists partners_project_ins on partners;
create trigger partners_project_ins after insert on partners for each row execute function partners_project_trg();
drop trigger if exists partners_project_upd on partners;
create trigger partners_project_upd after update of is_customer, is_supplier, name, phone, address, email, whatsapp, notes, area_id, price_level, credit_limit, opening_balance, status
  on partners for each row execute function partners_project_trg();
drop trigger if exists partners_project_del on partners;
create trigger partners_project_del after delete on partners for each row execute function partners_project_trg();

create or replace function areas_project_trg() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_n bigint; v_pid uuid;
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from companies where id = old.company_id) then perform cloud_cmd_del(old.company_id, 'areas', old.id::text, null, partner_clock(old.company_id)); end if;
    return old;
  end if;
  v_n := partner_clock(new.company_id);
  perform cloud_cmd_put(new.company_id, 'areas', new.id::text, jsonb_build_object('id', new.id::text, 'region', new.region, 'area', new.name), null, v_n);
  if tg_op = 'UPDATE' and new.name is distinct from old.name then       -- the old party documents carry the area NAME: they follow a rename
    for v_pid in select id from partners where company_id = new.company_id and area_id = new.id loop perform partner_project(new.company_id, v_pid, v_n); end loop;
  end if;
  return new;
end $$;
drop trigger if exists areas_project_iu on areas;
create trigger areas_project_iu after insert or update of name, region on areas for each row execute function areas_project_trg();
drop trigger if exists areas_project_del on areas;
create trigger areas_project_del after delete on areas for each row execute function areas_project_trg();

-- 0018 counted a reversed opening entry as "used", so a corrected opening balance still blocked removing a role.
-- Now a side is used when it has a real transaction (not an opening-balance entry), or the CURRENT opening balance sits on that side
-- (positive = customer side / Receivable, negative = supplier side / Payable), or an old document of the old design names the party on that side.
create or replace function partner_role_used(p_company uuid, p_id uuid, p_role text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from journal_lines l join journal_entries e on e.company_id = l.company_id and e.id = l.entry_id
                   join accounts a on a.company_id = l.company_id and a.id = l.account_id
                  where l.company_id = p_company and l.party_ref = p_id::text and e.source_type <> 'party_opening'
                    and a.system_key = case when p_role = 'customer' then 'receivable' else 'payable' end)
      or exists (select 1 from partners p where p.company_id = p_company and p.id = p_id
                  and ((p_role = 'customer' and p.opening_balance > 0) or (p_role = 'supplier' and p.opening_balance < 0)))
      or partner_legacy_use(p_company, p_id, p_role) > 0;
$$;
revoke all on function partner_role_used(uuid, uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------- one-time import of the old customers / suppliers
create or replace function partners_import_legacy(p_company uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_n bigint := partner_clock(p_company); r record; pr record; v_uuid text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_pid uuid; v_name text; v_phone text; v_area uuid; v_open numeric; v_date date; v_entry uuid; v_cust boolean; v_supp boolean; v_pri jsonb; v_cd jsonb; v_sd jsonb; v_created timestamptz;
  v_np int := 0; v_pairs int := 0; v_ren jsonb := '[]'::jsonb; v_ph int := 0; v_remap int := 0; v_open_n int := 0; v_cnt int; v_old text; v_new text; v_dropped int := 0;
begin
  if exists (select 1 from partners where company_id = p_company) then raise exception 'ALREADY_IMPORTED: this shop already has parties in the new design'; end if;

  -- areas: same id when it is a uuid, otherwise a new one (parties name their area by NAME, so nothing else points at an area id)
  for r in select id, data from cloud_docs where company_id = p_company and coll = 'areas' and not deleted and id <> '__blob__' loop
    continue when btrim(coalesce(r.data ->> 'area', '')) = '';
    insert into areas (id, company_id, region, name)
    values (case when r.id ~ v_uuid then r.id::uuid else gen_random_uuid() end, p_company, coalesce(nullif(btrim(r.data ->> 'region'), ''), '-'), btrim(r.data ->> 'area'))
    on conflict do nothing;
  end loop;

  create temp table _imp_c on commit drop as select id, data from cloud_docs where company_id = p_company and coll = 'customers' and not deleted and id <> '__blob__';
  create temp table _imp_s on commit drop as select id, data from cloud_docs where company_id = p_company and coll = 'suppliers' and not deleted and id <> '__blob__';
  -- one row per party: a linked customer + supplier pair is ONE party
  create temp table _imp_p on commit drop as
    with pairs as (
      select distinct on (c.id) c.id as cid, s.id as sid from _imp_c c join _imp_s s on s.id = c.data ->> 'linkedSupplierId' or c.id = s.data ->> 'linkedCustomerId' order by c.id, s.id),
    pairs2 as (select distinct on (sid) cid, sid from pairs order by sid, cid)
    select cid, sid from pairs2
    union all select c.id, null from _imp_c c where not exists (select 1 from pairs2 p where p.cid = c.id)
    union all select null, s.id from _imp_s s where not exists (select 1 from pairs2 p where p.sid = s.id);

  for pr in select p.cid, p.sid, cd.data as cdata, sd.data as sdata
             from _imp_p p left join _imp_c cd on cd.id = p.cid left join _imp_s sd on sd.id = p.sid
            order by coalesce(cd.data ->> 'createdAt', sd.data ->> 'createdAt'), coalesce(p.cid, p.sid) loop
    v_cd := pr.cdata; v_sd := pr.sdata;
    v_cust := v_cd is not null and coalesce(v_cd ->> 'profileType', 'customer') in ('customer', 'both');
    v_supp := v_sd is not null and coalesce(v_sd ->> 'profileType', 'supplier') in ('supplier', 'both');
    if not v_cust and not v_supp then v_cust := v_cd is not null; v_supp := v_sd is not null and not v_cust; end if;   -- only hidden halves left: keep the party
    v_pri := case when v_cust then v_cd else v_sd end;
    v_old := case when v_cust then pr.cid else pr.sid end;                                                             -- the id the party keeps (when it is a uuid)
    v_pid := case when v_old ~ v_uuid then v_old::uuid else gen_random_uuid() end;
    v_name := btrim(coalesce(v_pri ->> 'name', '')); if v_name = '' then v_name := 'Unnamed ' || left(v_pid::text, 6); end if;
    v_phone := btrim(coalesce(v_pri ->> 'phone', ''));
    select id into v_area from areas where company_id = p_company and lower(btrim(name)) = lower(btrim(coalesce(v_pri ->> 'area', ''))) order by created_at limit 1;
    v_open := coalesce(case when v_cust then cloud_jnum(v_cd -> 'openingBalance') end, 0) - coalesce(case when v_supp then cloud_jnum(v_sd -> 'openingBalance') end, 0);
    v_created := now();
    begin if (v_pri ->> 'createdAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' then v_created := (v_pri ->> 'createdAt')::timestamptz; end if; exception when others then v_created := now(); end;
    if length(v_name) > 120 then v_name := left(v_name, 120); end if;
    if length(v_phone) > 40 then v_phone := ''; end if;
    v_open := round(v_open, 2);

    begin
      insert into partners (id, company_id, is_customer, is_supplier, name, phone, address, email, whatsapp, notes, area_id, price_level, credit_limit, opening_balance, status, created_at)
      values (v_pid, p_company, v_cust, v_supp, v_name, v_phone, left(coalesce(v_pri ->> 'address', ''), 300), left(coalesce(v_pri ->> 'email', ''), 120), left(coalesce(v_pri ->> 'whatsapp', ''), 40),
              left(coalesce(v_pri ->> 'notes', ''), 1000), v_area,
              coalesce(nullif(case when v_cust and (coalesce(v_cd ->> 'priceLevel', '') ~ '^[A-Za-z0-9_ -]{1,20}$') then v_cd ->> 'priceLevel' end, ''), 'retail'),
              greatest(coalesce(case when v_cust then cloud_jnum(v_cd -> 'creditLimit') end, 0), 0), v_open,
              case when v_pri ->> 'status' = 'inactive' then 'inactive' else 'active' end, v_created);
    exception when unique_violation then
      -- the name (or phone) is already taken by another party: keep both, tell the owner
      begin
        insert into partners (id, company_id, is_customer, is_supplier, name, phone, address, email, whatsapp, notes, area_id, price_level, credit_limit, opening_balance, status, created_at)
        values (v_pid, p_company, v_cust, v_supp, left(v_name, 110) || ' (' || left(v_pid::text, 4) || ')', '', left(coalesce(v_pri ->> 'address', ''), 300), left(coalesce(v_pri ->> 'email', ''), 120),
                left(coalesce(v_pri ->> 'whatsapp', ''), 40), left('Imported: name or phone was already used. Old phone: ' || v_phone || '. ' || coalesce(v_pri ->> 'notes', ''), 1000), v_area,
                coalesce(nullif(case when v_cust and (coalesce(v_cd ->> 'priceLevel', '') ~ '^[A-Za-z0-9_ -]{1,20}$') then v_cd ->> 'priceLevel' end, ''), 'retail'),
                greatest(coalesce(case when v_cust then cloud_jnum(v_cd -> 'creditLimit') end, 0), 0), v_open,
                case when v_pri ->> 'status' = 'inactive' then 'inactive' else 'active' end, v_created);
        v_ren := v_ren || jsonb_build_array(jsonb_build_object('id', v_pid, 'name', v_name, 'phone', v_phone));
      end;
    end;
    v_np := v_np + 1;

    -- every other id this party had becomes the party id inside all the other documents (exact string match, quotes included)
    foreach v_old in array array[pr.cid, pr.sid] loop
      continue when v_old is null or v_old = v_pid::text;
      update cloud_docs set data = replace(data::text, '"' || v_old || '"', '"' || v_pid::text || '"')::jsonb, rev = rev + 1, chg = v_n, updated_at = now()
       where company_id = p_company and not deleted and coll not in ('customers', 'suppliers', 'areas') and data::text like '%"' || v_old || '"%';
      get diagnostics v_cnt = row_count; v_remap := v_remap + v_cnt;
    end loop;
    if pr.cid is not null and pr.sid is not null then v_pairs := v_pairs + 1; end if;

    if v_open <> 0 then
      v_date := coalesce(v_created at time zone 'UTC', now())::date;
      begin v_entry := partner_post_opening(p_company, v_pid, v_open, v_date);
      exception when others then v_entry := partner_post_opening(p_company, v_pid, v_open, company_today(p_company)); end;   -- the date was inside locked books
      update partners set opening_entry = v_entry where id = v_pid; v_open_n := v_open_n + 1;
    end if;
  end loop;

  -- old documents that are no longer a party disappear (the projection already rewrote the ones that are)
  for r in select id from cloud_docs where company_id = p_company and coll = 'customers' and not deleted and id <> '__blob__'
              and not exists (select 1 from partners p where p.company_id = p_company and p.is_customer and p.id::text = cloud_docs.id) loop
    perform cloud_cmd_del(p_company, 'customers', r.id, null, v_n); v_dropped := v_dropped + 1; end loop;
  for r in select id from cloud_docs where company_id = p_company and coll = 'suppliers' and not deleted and id <> '__blob__'
              and not exists (select 1 from partners p where p.company_id = p_company and p.is_supplier and p.id::text = cloud_docs.id) loop
    perform cloud_cmd_del(p_company, 'suppliers', r.id, null, v_n); v_dropped := v_dropped + 1; end loop;
  for r in select id from cloud_docs where company_id = p_company and coll = 'areas' and not deleted and id <> '__blob__'
              and not exists (select 1 from areas a where a.company_id = p_company and a.id::text = cloud_docs.id) loop
    perform cloud_cmd_del(p_company, 'areas', r.id, null, v_n); v_dropped := v_dropped + 1; end loop;

  insert into audit_log (company_id, user_id, action, entity, detail) values (p_company, auth.uid(), 'party.import', 'partner',
    jsonb_build_object('parties', v_np, 'merged_pairs', v_pairs, 'renamed', jsonb_array_length(v_ren), 'documents_remapped', v_remap, 'opening_entries', v_open_n));
  return jsonb_build_object('parties', v_np, 'merged_pairs', v_pairs, 'opening_entries', v_open_n, 'documents_remapped', v_remap, 'old_documents_removed', v_dropped, 'name_or_phone_clashes', v_ren);
end $$;

-- ---------------------------------------------------------------- access (none of this is for the browser)
revoke all on function partner_clock(uuid), partner_project(uuid, uuid, bigint), partners_project_trg(), areas_project_trg(), partners_import_legacy(uuid) from public, anon, authenticated;
