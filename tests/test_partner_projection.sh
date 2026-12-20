#!/bin/bash
# Migration 0019: the server keeps the OLD lists (customers, suppliers, areas) in step with the NEW partners / areas tables, and imports old data once.
# Run after test_sale.sh (shops and users) and after test_partners.sh (migration 0018).
Q="psql -X -q -t -A -d aryana"
OWNER=11111111-1111-1111-1111-111111111111
CASHIER=22222222-2222-2222-2222-222222222222
OTHER=33333333-3333-3333-3333-333333333333
CO=aaaaaaaa-0000-0000-0000-000000000001
CI=cccccccc-0000-0000-0000-0000000000b1
F=0; pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }
has(){ [[ "$2" == *"$3"* ]] && pass "$1" || fail "$1 -> $2"; }
is(){ [[ "$2" == "$3" ]] && pass "$1" || fail "$1 -> got '$2', wanted '$3'"; }
val(){ $Q -c "$1" 2>&1; }
as(){ $Q -c "set role $1; set request.jwt.claim.sub='$2'; $3" 2>&1 | grep -v -e '^SET$' -e '^CONTEXT'; }
PS(){ as authenticated $OWNER "select partner_save('$CO', \$j\$$1\$j\$::jsonb)"; }
pid(){ echo "$1" | sed -E 's/.*"partner": \{"id": "([^"]+)".*/\1/'; }
# one field of one old-shape document (empty when the document does not exist or is deleted)
d(){ val "select data->>'$3' from cloud_docs where company_id='${4:-$CO}' and coll='$1' and id='$2' and not deleted"; }
live(){ val "select count(*) from cloud_docs where company_id='${3:-$CO}' and coll='$1' and id='$2' and not deleted"; }

# ---------- start clean
$Q -c "update companies set status='active', trial_ends=null, features='{}' where id in ('$CO'); delete from accounting_locks; truncate journal_lines, journal_entries; delete from doc_counters where key='journal'; delete from partners where company_id='$CO'; delete from areas where company_id='$CO'; delete from cloud_docs where company_id='$CO' and coll in ('customers','suppliers','areas'); delete from companies where id='$CI'; delete from audit_log where action like 'party.%' or action like 'area.%'" >/dev/null

# ---------- a customer becomes an old-shape customers document with the SAME id
AID=$(as authenticated $OWNER "select area_upsert('$CO','{\"region\":\"North\",\"area\":\"Market\"}'::jsonb)" | sed -E 's/.*"id": "([^"]+)".*/\1/')
is "an area becomes an old-shape areas document with the same id" "$(d areas $AID area)" "Market"
is "...with its region" "$(d areas $AID region)" "North"
R=$(PS '{"type":"customer","name":"Ahmed Khan","phone":"0300-1","creditLimit":5000,"priceLevel":"wholesale","openingBalance":500.50,"areaId":"'$AID'","notes":"vip","taxNo":"NTN-77","taxExempt":true}'); C1=$(pid "$R")
is "a customer is projected to the old customers list, same id" "$(d customers $C1 name)" "Ahmed Khan"
is "...profile type customer" "$(d customers $C1 profileType)" "customer"
is "...opening balance: positive = they owe us" "$(d customers $C1 openingBalance)" "500.50"
is "...credit limit" "$(d customers $C1 creditLimit)" "5000.00"
is "...price level" "$(d customers $C1 priceLevel)" "wholesale"
is "...the area by name, as the old screens expect" "$(d customers $C1 area)" "Market"
is "...status and notes" "$(d customers $C1 status)/$(d customers $C1 notes)" "active/vip"
is "...the tax registration number and the tax-exempt flag (for the party form)" "$(d customers $C1 taxNo)/$(d customers $C1 taxExempt)" "NTN-77/true"
is "...and nothing in the old suppliers list" "$(live suppliers $C1)" "0"

# ---------- opening balance conventions of the two sides
R=$(PS '{"type":"supplier","name":"Bashir Traders","openingBalance":-300}'); S1=$(pid "$R")
is "a supplier we owe 300: supplier opening balance +300 (positive = we owe them)" "$(d suppliers $S1 openingBalance)" "300.00"
is "...nothing in the old customers list" "$(live customers $S1)" "0"
R=$(PS '{"type":"supplier","name":"Owes Us Supplier","openingBalance":50}'); S2=$(pid "$R")
is "a supplier that owes us 50: supplier opening balance -50" "$(d suppliers $S2 openingBalance)" "-50.00"
R=$(PS '{"type":"customer","name":"We Owe Customer","openingBalance":-70}'); C2=$(pid "$R")
is "a customer we owe 70: customer opening balance -70" "$(d customers $C2 openingBalance)" "-70.00"

# ---------- both: two documents, linked, SAME id, the net opening on one side
R=$(PS '{"type":"both","name":"Dawood Brothers","openingBalance":500,"taxNo":"GST-9"}'); B1=$(pid "$R")
is "a party that is both gets a customers document" "$(live customers $B1)" "1"
is "...and a suppliers document with the SAME id" "$(live suppliers $B1)" "1"
is "...the tax number on both documents" "$(d customers $B1 taxNo)/$(d suppliers $B1 taxNo)" "GST-9/GST-9"
is "...profile type both on both" "$(d customers $B1 profileType)/$(d suppliers $B1 profileType)" "both/both"
is "...linked to each other" "$(d customers $B1 linkedSupplierId)/$(d suppliers $B1 linkedCustomerId)" "$B1/$B1"
is "...they owe us 500: customer side carries it, supplier side 0" "$(d customers $B1 openingBalance)/$(d suppliers $B1 openingBalance)" "500.00/0"
R=$(PS '{"id":"'$B1'","openingBalance":-200}')
is "...we owe them 200: supplier side carries it, customer side 0" "$(d customers $B1 openingBalance)/$(d suppliers $B1 openingBalance)" "0/200.00"

# ---------- changes follow
PS '{"id":"'$B1'","name":"Dawood Bros","status":"inactive"}' >/dev/null
is "a rename follows on both documents" "$(d customers $B1 name)/$(d suppliers $B1 name)" "Dawood Bros/Dawood Bros"
is "...and so does the status" "$(d customers $B1 status)/$(d suppliers $B1 status)" "inactive/inactive"
is "a party whose opening balance sits on the supplier side can not stop being a supplier" "$(PS '{"id":"'$B1'","type":"customer"}' | grep -c 'must stay a supplier')" "1"
PS '{"id":"'$B1'","openingBalance":0}' >/dev/null
PS '{"id":"'$B1'","status":"active","type":"customer"}' >/dev/null
is "a party that stops being a supplier loses its suppliers document" "$(live suppliers $B1)" "0"
is "...and the customers document drops the link" "$(d customers $B1 linkedSupplierId)" ""
is "...profile type customer again" "$(d customers $B1 profileType)" "customer"
PS '{"id":"'$B1'","type":"both"}' >/dev/null
is "a customer that becomes both gets the suppliers document back" "$(live suppliers $B1)" "1"
as authenticated $OWNER "select area_upsert('$CO','{\"id\":\"$AID\",\"area\":\"Bazaar\"}'::jsonb)" >/dev/null
is "an area rename reaches the areas document" "$(d areas $AID area)" "Bazaar"
is "...and the party documents that use the area" "$(d customers $C1 area)" "Bazaar"
UA=$(as authenticated $OWNER "select area_upsert('$CO','{\"region\":\"Tmp\",\"area\":\"Tmp\"}'::jsonb)" | sed -E 's/.*"id": "([^"]+)".*/\1/')
as authenticated $OWNER "select area_remove('$CO','$UA')" >/dev/null
is "a deleted area leaves the old list" "$(live areas $UA)" "0"
TMP=$(pid "$(PS '{"type":"both","name":"Delete Me"}')")
as authenticated $OWNER "select partner_delete('$CO','$TMP')" >/dev/null
is "a deleted party leaves both old lists" "$(live customers $TMP)$(live suppliers $TMP)" "00"
N0=$(val "select n from cloud_clock where company_id='$CO'")
R=$(PS '{"type":"customer","name":"Change Feed"}'); CF=$(pid "$R")
is "the shop's change counter moved" "$([[ "$(val "select n from cloud_clock where company_id='$CO'")" -gt $N0 ]] && echo yes)" "yes"
is "other devices receive the new document with their next refresh" "$(as authenticated $OWNER "select count(*) from jsonb_array_elements(cloud_changes('$CO', $N0)->'rows') r where r->>'coll'='customers' and r->>'id'='$CF'")" "1"
has "a full load (login) contains the projected party" "$(as authenticated $OWNER "select cloud_load('$CO')::text like '%$CF%'")" "t"
has "the browser still can not write the old lists directly" "$(as authenticated $OWNER "select cloud_commit('$CO', gen_random_uuid(), '[{\"coll\":\"customers\",\"id\":\"x\",\"op\":\"put\",\"data\":{\"id\":\"x\",\"name\":\"Hack\"},\"base\":null}]'::jsonb)")" "LOCKED"
has "the helpers are not open to the browser" "$(as authenticated $OWNER "select partner_project('$CO','$C1')")" "permission denied"

# ---------- one-time import of the OLD customers / suppliers
c1=c1111111-0000-0000-0000-000000000001; s1=d1111111-0000-0000-0000-000000000001; c2=c2222222-0000-0000-0000-000000000002; s2=d2222222-0000-0000-0000-000000000002
c3=c3333333-0000-0000-0000-000000000003; s3=d3333333-0000-0000-0000-000000000003; s4=d4444444-0000-0000-0000-000000000004; c7=cust-legacy-7; AR1=e1111111-0000-0000-0000-000000000001
$Q -c "insert into companies(id,name,status) values ('$CI','Import Shop','active')" >/dev/null
doc(){ echo "insert into cloud_docs(company_id,coll,id,data,chg) values ('$CI','$1','$2',\$j\$$3\$j\$::jsonb,1);"; }
{
doc areas $AR1 '{"id":"'$AR1'","region":"North","area":"Market"}'
doc areas old-area-1 '{"id":"old-area-1","region":"","area":"Gate"}'
doc customers $c1 '{"id":"'$c1'","name":"Ali Traders","phone":"0300-1","profileType":"both","linkedSupplierId":"'$s1'","openingBalance":500,"creditLimit":1000,"priceLevel":"wholesale","area":"Market","createdAt":"2026-01-05T10:00:00.000Z","status":"active"}'
doc suppliers $s1 '{"id":"'$s1'","name":"Ali Traders","phone":"0300-1","profileType":"both","linkedCustomerId":"'$c1'","openingBalance":0,"status":"active"}'
doc customers $c2 '{"id":"'$c2'","name":"Cash Customer","phone":"111","profileType":"customer","openingBalance":-40}'
doc suppliers $s2 '{"id":"'$s2'","name":"Bashir","phone":"111","profileType":"supplier","openingBalance":300}'
doc customers $c3 '{"id":"'$c3'","name":"Zed","profileType":"supplier","linkedSupplierId":"'$s3'","openingBalance":0}'
doc suppliers $s3 '{"id":"'$s3'","name":"Zed","profileType":"supplier","linkedCustomerId":"'$c3'","openingBalance":0}'
doc suppliers $s4 '{"id":"'$s4'","name":"cash  customer","phone":"","profileType":"supplier","openingBalance":0}'
doc customers $c7 '{"id":"'$c7'","name":"Old Style","profileType":"customer","openingBalance":10}'
doc bills b1 '{"id":"b1","customerId":"'$c1'","total":100}'
doc bills b2 '{"id":"b2","supplierId":"'$s1'","total":60}'
doc bills b3 '{"id":"b3","customerId":"'$c3'","supplierId":"'$s3'","total":5}'
doc bills b4 '{"id":"b4","customerId":"'$c7'","total":7}'
doc soa_notes n1 '{"id":"n1","partyId":"'$s1'","text":"called"}'
} | $Q >/dev/null
has "the browser can not run the import" "$(as authenticated $OWNER "select partners_import_legacy('$CI')")" "permission denied"
R=$(val "select partners_import_legacy('$CI')")
has "the import runs" "$R" '"parties": 6'
has "...two linked pairs became one party each" "$R" '"merged_pairs": 2'
has "...four opening balances went to the books" "$R" '"opening_entries": 4'
has "...a second import is refused" "$(val "select partners_import_legacy('$CI')")" "ALREADY_IMPORTED"
is "the pair Ali Traders is ONE party that is both" "$(val "select is_customer::int::text||is_supplier::int::text||'/'||count(*) from partners where company_id='$CI' and name='Ali Traders' group by is_customer, is_supplier")" "11/1"
is "...it keeps the customer id" "$(val "select id from partners where name='Ali Traders' and company_id='$CI'")" "$c1"
is "...with its credit limit, price level and area" "$(val "select credit_limit||'/'||price_level||'/'||(select name from areas a where a.id=area_id) from partners where id='$c1'")" "1000.00/wholesale/Market"
is "...and its original creation date" "$(val "select created_at::date from partners where id='$c1'")" "2026-01-05"
is "a hidden counterpart + supplier pair becomes ONE supplier-only party (the supplier id)" "$(val "select is_customer::int::text||is_supplier::int::text from partners where id='$s3'")" "01"
is "...the hidden customer record is gone" "$(live customers $c3 $CI)" "0"
is "an old id that is not a uuid gets a new uuid" "$(val "select count(*) from partners where company_id='$CI' and name='Old Style' and id::text <> '$c7'")" "1"
is "a name that is taken gets a suffix and the clash is reported" "$(val "select count(*) from partners where company_id='$CI' and name like 'cash  customer (%'")" "1"
has "...in the result" "$R" '"name": "cash  customer"'
is "a phone that is taken is dropped and kept in the notes" "$(val "select count(*) from partners where company_id='$CI' and name like 'Bashir (%' and phone='' and notes like '%Old phone: 111%'")" "1"
NEW7=$(val "select id from partners where company_id='$CI' and name='Old Style'")
is "documents of the supplier half of a pair now name the party (bill b2)" "$(d bills b2 supplierId $CI)" "$c1"
is "...notes too (soa note n1)" "$(d soa_notes n1 partyId $CI)" "$c1"
is "...a sale to the hidden customer half now names the supplier-only party (bill b3)" "$(d bills b3 customerId $CI)/$(d bills b3 supplierId $CI)" "$s3/$s3"
is "...a document of the non-uuid party names the new uuid (bill b4)" "$(d bills b4 customerId $CI)" "$NEW7"
is "...a document that needed no change is untouched (bill b1)" "$(d bills b1 customerId $CI)" "$c1"
is "opening balances are in the books: 4 entries" "$(val "select count(*) from journal_entries where company_id='$CI' and source_type='party_opening'")" "4"
is "...Ali Traders' opening is dated like the old record (5 Jan 2026)" "$(val "select entry_date from journal_entries where company_id='$CI' and source_id='$c1' and source_type='party_opening'")" "2026-01-05"
is "...the parties' positions add up to 170 (500 - 40 - 300 + 10)" "$(val "select sum(l.debit-l.credit) from journal_lines l join accounts a on a.id=l.account_id where l.company_id='$CI' and a.system_key in ('receivable','payable')")" "170.00"
is "...every entry balances" "$(val "select count(*) from (select entry_id from journal_lines where company_id='$CI' group by entry_id having sum(debit)<>sum(credit)) x")" "0"
is "the old customers list now holds the 3 customer-side parties only" "$(val "select count(*) from cloud_docs where company_id='$CI' and coll='customers' and not deleted and id in ('$c1','$c2','$NEW7')")/$(val "select count(*) from cloud_docs where company_id='$CI' and coll='customers' and not deleted")" "3/3"
is "the old suppliers list: Ali Traders (same id), Bashir, Zed, and the renamed one" "$(val "select count(*) from cloud_docs where company_id='$CI' and coll='suppliers' and not deleted")" "4"
is "...the old supplier id of Ali Traders is gone" "$(live suppliers $s1 $CI)" "0"
is "...Ali Traders' documents carry the opening balance on the customer side" "$(d customers $c1 openingBalance $CI)/$(d suppliers $c1 openingBalance $CI)" "500.00/0"
is "...Bashir (we owe 300) on the supplier side" "$(d suppliers $s2 openingBalance $CI)" "300.00"
is "the old areas list follows the new table (same uuid kept, the non-uuid one replaced)" "$(val "select count(*) from cloud_docs where company_id='$CI' and coll='areas' and not deleted and id in (select id::text from areas where company_id='$CI')")" "2"
is "...no old area document is left over" "$(val "select count(*) from cloud_docs where company_id='$CI' and coll='areas' and not deleted and id not in (select id::text from areas where company_id='$CI')")" "0"
is "...the area with an empty region got a placeholder region" "$(val "select region from areas where company_id='$CI' and name='Gate'")" "-"
is "the import is written in the audit log" "$(val "select count(*) from audit_log where company_id='$CI' and action='party.import'")" "1"
is "every journal entry of the whole test database still balances" "$(val "select count(*) from (select entry_id from journal_lines group by entry_id having sum(debit)<>sum(credit)) x")" "0"
$Q -c "delete from companies where id='$CI'" >/dev/null 2>&1
is "removing the shop removes everything it imported" "$(val "select (select count(*) from partners where company_id='$CI')+(select count(*) from areas where company_id='$CI')+(select count(*) from cloud_docs where company_id='$CI')")" "0"

[ $F = 0 ] && exit 0 || exit 1
