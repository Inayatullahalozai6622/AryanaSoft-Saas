-- =====================================================================
-- 0020: REMOVE THE OLD PARTY COMMANDS  -  step 3b-3 (the last part of step 3)
--  The screens now use the commands of 0018 (partner_save, partner_set_status, partner_delete, area_upsert, area_remove) and no file under `src`
--  calls the old ones. The old party_save / party_deactivate / party_delete / area_save / area_delete of 0013 (they kept a customer and a supplier
--  as two linked records) and their helper cloud_party_history go, with the two indexes only they used.
--  KEPT on purpose: cloud_party_norm (the item commands use it), the indexes by customerId / supplierId / partyId (the history checks use them),
--  and the projection of 0019 (the bill, payment and report screens still read the old lists until those modules move: steps 5-8).
--  Safety: refuses to run when a shop still has old customers / suppliers that are not yet parties (run partners_import_legacy for that shop first).
--  Needs: 0018, 0019 and the import done on every shop that has old parties.
-- =====================================================================
do $$
declare v_left int;
begin
  if to_regclass('partners') is null then raise exception 'RUN MIGRATION 0018 FIRST'; end if;
  select count(*) into v_left from cloud_docs d
   where d.coll in ('customers', 'suppliers') and not d.deleted and d.id <> '__blob__'
     and not exists (select 1 from partners p where p.company_id = d.company_id and p.id::text = d.id);
  if v_left > 0 then
    raise exception 'IMPORT FIRST: % old customer / supplier record(s) are not parties yet. Run select partners_import_legacy(<company id>) for that shop, then run this file again.', v_left;
  end if;
end $$;

drop function if exists party_save(uuid, text, jsonb);
drop function if exists party_deactivate(uuid, text, text);
drop function if exists party_delete(uuid, text, text);
drop function if exists area_save(uuid, jsonb);
drop function if exists area_delete(uuid, text);
drop function if exists cloud_party_history(uuid, text[]);
drop index if exists cloud_docs_party_name_idx;
drop index if exists cloud_docs_party_phone_idx;
