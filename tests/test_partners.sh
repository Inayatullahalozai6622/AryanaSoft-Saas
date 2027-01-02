#!/bin/bash
# Partners (migration 0018): one record for customer / supplier / both, areas, opening balance in the journal, the single ledger (balance + statement).
# Run after test_sale.sh (it makes the shops and users) and after test_accounting.sh (migration 0017).
Q="psql -X -q -t -A -d aryana"
OWNER=11111111-1111-1111-1111-111111111111
CASHIER=22222222-2222-2222-2222-222222222222
OTHER=33333333-3333-3333-3333-333333333333
CO=aaaaaaaa-0000-0000-0000-000000000001
CO2=bbbbbbbb-0000-0000-0000-000000000002
F=0; pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }
has(){ [[ "$2" == *"$3"* ]] && pass "$1" || fail "$1 -> $2"; }
is(){ [[ "$2" == "$3" ]] && pass "$1" || fail "$1 -> got '$2', wanted '$3'"; }
val(){ $Q -c "$1" 2>&1; }
ov(){ as authenticated $OWNER "$1"; }                                                              # a query run as the owner of shop A
as(){ $Q -c "set role $1; set request.jwt.claim.sub='$2'; $3" 2>&1 | grep -v -e '^SET$' -e '^CONTEXT'; }
PS(){ as authenticated $OWNER "select partner_save('$CO', \$j\$$1\$j\$::jsonb)"; }          # as the owner of shop A
PSC(){ as authenticated $CASHIER "select partner_save('$CO', \$j\$$1\$j\$::jsonb)"; }       # as the cashier of shop A (no permissions)
PS2(){ as authenticated $OTHER "select partner_save('$CO2', \$j\$$1\$j\$::jsonb)"; }        # as the owner of shop B
pid(){ echo "$1" | sed -E 's/.*"partner": \{"id": "([^"]+)".*/\1/'; }
post(){ $Q -c "select journal_post('$CO', \$j\$$1\$j\$::jsonb)" 2>&1; }
bal(){ ov "select partner_balance('$CO','$1'::uuid, ${2:-null})->>'$3'" ; }
perms(){ $Q -c "update memberships set perms='$1'::jsonb where user_id='$CASHIER' and company_id='$CO'" >/dev/null; }
LONG=$(printf 'x%.0s' $(seq 1 121))

# ---------- start clean (the journal can not be deleted row by row - that is the point - so the test empties it as the database owner)
$Q -c "update companies set status='active', trial_ends=null, features='{}' where id in ('$CO','$CO2'); delete from accounting_locks; truncate journal_lines, journal_entries; delete from doc_counters where key='journal'; delete from partners where company_id in ('$CO','$CO2'); delete from areas where company_id in ('$CO','$CO2'); delete from cloud_docs where id like 'ptest-%'; delete from audit_log where action like 'party.%' or action like 'area.%'" >/dev/null
perms '{}'

# ---------- areas
A1=$(as authenticated $OWNER "select area_upsert('$CO','{\"region\":\"North\",\"area\":\"Market\"}'::jsonb)")
has "an area (region + area) can be added" "$A1" '"region": "North"'
AID=$(echo "$A1" | sed -E 's/.*"id": "([^"]+)".*/\1/')
has "the same region + area is refused (capitals and spaces ignored)" "$(as authenticated $OWNER "select area_upsert('$CO','{\"region\":\" north \",\"area\":\"MARKET\"}'::jsonb)")" "already exists"
has "the same area name in another region is fine" "$(as authenticated $OWNER "select area_upsert('$CO','{\"region\":\"South\",\"area\":\"Market\"}'::jsonb)")" '"region": "South"'
has "a region is required" "$(as authenticated $OWNER "select area_upsert('$CO','{\"region\":\"\",\"area\":\"X\"}'::jsonb)")" "Region is required"
has "an area name is required" "$(as authenticated $OWNER "select area_upsert('$CO','{\"region\":\"R\",\"area\":\"  \"}'::jsonb)")" "Area name is required"
has "a too long name is refused" "$(as authenticated $OWNER "select area_upsert('$CO','{\"region\":\"R\",\"area\":\"$LONG\"}'::jsonb)")" "too long"
has "an area can be renamed" "$(as authenticated $OWNER "select area_upsert('$CO','{\"id\":\"$AID\",\"area\":\"Bazaar\"}'::jsonb)")" '"area": "Bazaar"'
has "a cashier with no permission can still add an area" "$(as authenticated $CASHIER "select area_upsert('$CO','{\"region\":\"East\",\"area\":\"Gate\"}'::jsonb)")" '"region": "East"'
has "...but can not change one" "$(as authenticated $CASHIER "select area_upsert('$CO','{\"id\":\"$AID\",\"area\":\"Nope\"}'::jsonb)")" "permission"
has "...or delete one" "$(as authenticated $CASHIER "select area_remove('$CO','$AID')")" "permission"
perms '{"areas.edit":"true","areas.cancel":"true"}'
has "with the Edit permission a cashier can change an area" "$(as authenticated $CASHIER "select area_upsert('$CO','{\"id\":\"$AID\",\"area\":\"Bazaar 2\"}'::jsonb)")" '"area": "Bazaar 2"'
perms '{}'
has "another shop's area can not be changed" "$(as authenticated $OTHER "select area_upsert('$CO2','{\"id\":\"$AID\",\"area\":\"Hack\"}'::jsonb)")" "no longer exists"
has "an area from another shop can not be used on a party" "$(PS2 "{\"type\":\"customer\",\"name\":\"Zed\",\"areaId\":\"$AID\"}")" "area does not exist"

# ---------- one record for customer / supplier / both
R=$(PS '{"type":"customer","name":"Ahmed Khan","phone":"0300-111","address":"Main road","creditLimit":5000,"priceLevel":"wholesale","taxNo":"NTN-77","areaId":"'$AID'"}')
has "a customer is saved" "$R" '"type": "customer"'; CID=$(pid "$R")
has "...with its credit limit, price level, tax number and area" "$R" '"creditLimit": 5000.00'
has "...and the tax number" "$R" '"taxNo": "NTN-77"'
has "...and the area name" "$R" '"area": "Bazaar 2"'
R=$(PS '{"type":"supplier","name":"Bashir Traders","phone":"0300-222"}'); SID=$(pid "$R"); has "a supplier is saved" "$R" '"type": "supplier"'
R=$(PS '{"type":"both","name":"Dawood Brothers","phone":"0300-333","taxExempt":true}'); BID=$(pid "$R"); has "a party that is both customer and supplier is saved" "$R" '"type": "both"'
is "...as ONE record, not two" "$(val "select count(*) from partners where company_id='$CO' and name='Dawood Brothers'")" "1"
has "...tax exempt is kept" "$R" '"taxExempt": true'
R=$(PS '{"name":"Default Type"}'); has "no type means customer" "$R" '"type": "customer"'; DID=$(pid "$R")

# ---------- checks on the fields
has "a name is required" "$(PS '{"type":"customer","name":"   "}')" "name is required"
has "a too long name is refused" "$(PS '{"type":"customer","name":"'$LONG'"}')" "too long"
has "a wrong type is refused" "$(PS '{"type":"friend","name":"Q1"}')" "customer, supplier or both"
has "a wrong status is refused" "$(PS '{"type":"customer","name":"Q2","status":"frozen"}')" "active or inactive"
has "a negative credit limit is refused" "$(PS '{"type":"customer","name":"Q3","creditLimit":-1}')" "can not be negative"
has "a credit limit with 3 decimals is refused" "$(PS '{"type":"customer","name":"Q4","creditLimit":1.005}')" "2 decimal"
has "a text credit limit is refused" "$(PS '{"type":"customer","name":"Q5","creditLimit":"abc"}')" "not a number"
has "a wrong price level is refused" "$(PS '{"type":"customer","name":"Q6","priceLevel":"!!"}')" "price level"
has "an area that does not exist is refused" "$(PS '{"type":"customer","name":"Q7","areaId":"'$(cat /proc/sys/kernel/random/uuid)'"}')" "area does not exist"
has "a bad area id is refused" "$(PS '{"type":"customer","name":"Q8","areaId":"nope"}')" "area is not valid"
has "a bad taxExempt is refused" "$(PS '{"type":"customer","name":"Q9","taxExempt":"maybe"}')" "true or false"
has "a party must be an object" "$(as authenticated $OWNER "select partner_save('$CO','[1]'::jsonb)")" "must be an object"
is "nothing was left behind by the refused ones" "$(val "select count(*) from partners where company_id='$CO'")" "4"

# ---------- duplicates (one name per shop, on ONE table, so customer / supplier can not clash either)
has "the same name is refused (capitals and spaces ignored)" "$(PS '{"type":"customer","name":"  ahmed   KHAN "}')" "already used"
has "...even as a supplier" "$(PS '{"type":"supplier","name":"ahmedkhan"}')" "already used"
has "the same phone is refused" "$(PS '{"type":"customer","name":"Other Man","phone":"0300-222"}')" "phone is already used"
has "two parties with no phone are fine" "$(PS '{"type":"customer","name":"No Phone Two"}')" '"phone": ""'
has "another shop may use the same name and phone" "$(PS2 '{"type":"customer","name":"Ahmed Khan","phone":"0300-111"}')" '"type": "customer"'
has "a database-level duplicate is refused too" "$(val "insert into partners(company_id,name) values ('$CO','AHMED KHAN')")" "duplicate key"
has "a party with no role is refused by the database" "$(val "insert into partners(company_id,name,is_customer,is_supplier) values ('$CO','Roleless',false,false)")" "violates check"
is "the database makes the search name itself" "$(val "select norm_name from partners where id='$CID'")" "ahmedkhan"

# ---------- editing
R=$(PS '{"id":"'$CID'","notes":"likes tea"}')
has "a field that is not sent keeps its value" "$R" '"phone": "0300-111"'
has "...and the new one is saved" "$R" '"notes": "likes tea"'
has "a customer can become both" "$(PS '{"id":"'$CID'","type":"both"}')" '"type": "both"'
has "...and go back to customer while nothing was sold or bought" "$(PS '{"id":"'$CID'","type":"customer"}')" '"type": "customer"'
has "a party that no longer exists is refused" "$(PS '{"id":"'$(cat /proc/sys/kernel/random/uuid)'","name":"Ghost"}')" "no longer exists"
has "a party id that is not valid is refused" "$(PS '{"id":"zzz","name":"Ghost"}')" "party id is not valid"

# ---------- opening balance (goes to the journal)
R=$(PS '{"type":"customer","name":"Opening One","openingBalance":500.50}'); OID=$(pid "$R")
has "an opening balance is saved on the party" "$R" '"openingBalance": 500.50'
is "...and is in the books: Debit Receivable / Credit Owner Capital" "$(val "select string_agg(a.system_key||':'||l.debit||'/'||l.credit||'/'||coalesce(l.party_ref,'-'), ',' order by l.line_no) from journal_lines l join accounts a on a.id=l.account_id join journal_entries e on e.id=l.entry_id where e.source_type='party_opening' and e.source_id='$OID'")" "receivable:500.50/0.00/$OID,capital:0.00/500.50/-"
is "...so the party's position is 500.50 (it owes us)" "$(bal $OID null net)" "500.50"
R=$(PS '{"type":"supplier","name":"Opening Two","openingBalance":-300}'); O2=$(pid "$R")
is "a negative opening balance (we owe the party) is Debit Capital / Credit Payable" "$(val "select string_agg(a.system_key||':'||l.debit||'/'||l.credit, ',' order by l.line_no) from journal_lines l join accounts a on a.id=l.account_id join journal_entries e on e.id=l.entry_id where e.source_id='$O2'")" "capital:300.00/0.00,payable:0.00/300.00"
is "...position -300.00" "$(bal $O2 null net)" "-300.00"
has "an opening balance with 3 decimals is refused" "$(PS '{"type":"customer","name":"Op3","openingBalance":1.234}')" "2 decimal"
has "a text opening balance is refused" "$(PS '{"type":"customer","name":"Op4","openingBalance":"abc"}')" "not a number"
is "...and the refused ones left no party and no entry" "$(val "select count(*) from partners where name in ('Op3','Op4')")" "0"
R=$(PS '{"type":"customer","name":"Dated Opening","openingBalance":10,"openingDate":"2026-11-15"}')
is "the opening date is used" "$(val "select entry_date from journal_entries where source_id='$(pid "$R")'")" "2026-11-15"
has "a bad opening date is refused" "$(PS '{"type":"customer","name":"Bad Date","openingBalance":10,"openingDate":"31-31-2026"}')" "opening date is not valid"
R=$(PS '{"id":"'$OID'","openingBalance":700}')
has "the opening balance can change while there are no transactions" "$R" '"openingBalance": 700.00'
is "...position follows" "$(bal $OID null net)" "700.00"
is "...the old entry is reversed, not erased (3 entries in all)" "$(val "select count(*) from journal_entries where source_id='$OID'")" "3"
R=$(PS '{"id":"'$OID'","openingBalance":0}'); has "the opening balance can go back to zero" "$R" '"openingBalance": 0.00'
is "...position 0" "$(bal $OID null net)" "0.00"
$Q -c "insert into accounting_locks values ('$CO',company_today('$CO'))" >/dev/null
has "an opening balance inside locked books is refused" "$(PS '{"type":"customer","name":"Locked One","openingBalance":10}')" "LOCKED"
is "...and the party was not created either (all or nothing)" "$(val "select count(*) from partners where name='Locked One'")" "0"
$Q -c "delete from accounting_locks" >/dev/null

# ---------- ONE ledger for a party that is both
R=$(PS '{"type":"both","name":"Both Ledger","openingBalance":100,"openingDate":"2026-12-01"}'); LID=$(pid "$R")
post '{"date":"2026-12-10","source_type":"sale","source_id":"s1","lines":[{"account":"receivable","debit":1000,"party":"'$LID'"},{"account":"sales","credit":1000}]}' >/dev/null
post '{"date":"2026-12-11","source_type":"purchase","source_id":"p1","lines":[{"account":"stock","debit":400},{"account":"payable","credit":400,"party":"'$LID'"}]}' >/dev/null
post '{"date":"2026-12-12","source_type":"payment","source_id":"r1","lines":[{"account":"cash","debit":300},{"account":"receivable","credit":300,"party":"'$LID'"}]}' >/dev/null
post '{"date":"2026-12-13","source_type":"setoff","source_id":"x1","lines":[{"account":"payable","debit":400,"party":"'$LID'"},{"account":"receivable","credit":400,"party":"'$LID'"}]}' >/dev/null
is "the party's position: sales side" "$(bal $LID null receivable)" "400.00"
is "...purchase side (fully set off)" "$(bal $LID null payable)" "0.00"
is "...ONE net position for the party (it owes us 400)" "$(bal $LID null net)" "400.00"
is "...as of 11 Dec (before the payment and the set-off): 1100 owed to us, 400 we owe = 700" "$(bal $LID "'2026-12-11'" net)" "700.00"
ST=$(as authenticated $OWNER "select partner_statement('$CO','$LID')")
is "the statement lists both sides in one list (6 lines)" "$(ov "select jsonb_array_length(partner_statement('$CO','$LID')->'rows')")" "6"
is "...the closing balance is 400.00" "$(echo "$ST" | sed -E 's/.*"closing": ([0-9.-]+).*/\1/')" "400.00"
is "...the running balance goes 100, 1100, 700, 400, 800, 400" "$(ov "select string_agg(r->>'balance', ',' order by ord) from jsonb_array_elements(partner_statement('$CO','$LID')->'rows') with ordinality t(r,ord)")" "100.00,1100.00,700.00,400.00,800.00,400.00"
is "...each line says which side it belongs to" "$(ov "select string_agg(r->>'side', ',' order by ord) from jsonb_array_elements(partner_statement('$CO','$LID')->'rows') with ordinality t(r,ord)")" "customer,customer,supplier,customer,supplier,customer"
is "a statement from 11 Dec starts with the balance carried forward (1100.00)" "$(ov "select partner_statement('$CO','$LID','2026-12-11')->>'opening'")" "1100.00"
is "...and has 4 lines" "$(ov "select jsonb_array_length(partner_statement('$CO','$LID','2026-12-11')->'rows')")" "4"
is "...closing is the same 400.00" "$(ov "select partner_statement('$CO','$LID','2026-12-11')->>'closing'")" "400.00"
is "a statement up to 11 Dec closes at 700.00" "$(ov "select partner_statement('$CO','$LID',null,'2026-12-11')->>'closing'")" "700.00"
P1=$(ov "select partner_statement('$CO','$LID',null,null,null,2)")
is "paging: the first page of 2 lines says there is more" "$(ov "select (partner_statement('$CO','$LID',null,null,null,2)->>'has_more')")" "true"
L2=$(ov "select partner_statement('$CO','$LID',null,null,null,2)->'rows'->1->>'line_id'")
is "...the next page continues with the right running balance (700.00)" "$(ov "select partner_statement('$CO','$LID',null,null,$L2,2)->'rows'->0->>'balance'")" "700.00"
L4=$(ov "select partner_statement('$CO','$LID',null,null,$L2,2)->'rows'->1->>'line_id'")
is "...and the last page says there is no more" "$(ov "select partner_statement('$CO','$LID',null,null,$L4,2)->>'has_more'")" "false"
post '{"date":"2026-12-14","lines":[{"account":"receivable","debit":0.10,"party":"'$SID'"},{"account":"sales","credit":0.10}]}' >/dev/null
post '{"date":"2026-12-14","lines":[{"account":"receivable","debit":0.20,"party":"'$SID'"},{"account":"sales","credit":0.20}]}' >/dev/null
is "0.10 + 0.20 owed is exactly 0.30" "$(bal $SID null net)" "0.30"
has "a cashier can read a balance (any member can)" "$(as authenticated $CASHIER "select partner_balance('$CO','$LID')")" '"net": 400.00'
has "another shop's owner can not read it" "$(as authenticated $OTHER "select partner_balance('$CO','$LID')")" "not a member"
has "...nor through his own shop" "$(as authenticated $OTHER "select partner_statement('$CO2','$LID')")" "no longer exists"
has "no login, no statement" "$(as anon "" "select partner_statement('$CO','$LID')")" "permission denied"

# ---------- roles can not be taken from a side that has transactions
has "the customer side can not be removed while it has transactions" "$(PS '{"id":"'$LID'","type":"supplier"}')" "must stay a customer"
has "the supplier side can not be removed while it has transactions" "$(PS '{"id":"'$LID'","type":"customer"}')" "must stay a supplier"
has "the opening balance can not change after transactions" "$(PS '{"id":"'$LID'","openingBalance":5}')" "already has"
has "...but sending the same opening balance again is fine" "$(PS '{"id":"'$LID'","openingBalance":100,"notes":"same"}')" '"notes": "same"'
has "a supplier-only party may carry a balance on the other side (an advance): it stays a supplier" "$(PS '{"id":"'$SID'","type":"supplier"}')" '"type": "supplier"'
has "a supplier can become both" "$(PS '{"id":"'$SID'","type":"both"}')" '"type": "both"'

# ---------- a corrected opening balance frees the side again
R=$(PS '{"type":"both","name":"Opening Mistake","openingBalance":-250}'); MID=$(pid "$R")
has "an opening balance on the supplier side keeps the supplier role" "$(PS '{"id":"'$MID'","type":"customer"}')" "must stay a supplier"
PS '{"id":"'$MID'","openingBalance":0}' >/dev/null
has "...once it is corrected to zero the role can go (the reversed entry does not count)" "$(PS '{"id":"'$MID'","type":"customer"}')" '"type": "customer"'
R=$(PS '{"type":"both","name":"Opening Right Side","openingBalance":250}'); RID=$(pid "$R")
has "an opening balance on the customer side keeps the customer role" "$(PS '{"id":"'$RID'","type":"supplier"}')" "must stay a customer"
has "...but the supplier role can go" "$(PS '{"id":"'$RID'","type":"customer"}')" '"type": "customer"'

# ---------- the old design still names a party: it counts as history too
R=$(PS '{"type":"customer","name":"Legacy Friend"}'); GID=$(pid "$R")
$Q -c "insert into cloud_docs(company_id,coll,id,data,chg) values ('$CO','bills','ptest-1','{\"customerId\":\"$GID\"}'::jsonb, 999999)" >/dev/null
has "a party named by an old bill can not lose its customer side" "$(PS '{"id":"'$GID'","type":"supplier"}')" "must stay a customer"
has "...can not be deleted" "$(as authenticated $OWNER "select partner_delete('$CO','$GID')")" "accounting records"
$Q -c "delete from cloud_docs where id='ptest-1'" >/dev/null

# ---------- deactivate and delete
has "a party can be deactivated" "$(as authenticated $OWNER "select partner_set_status('$CO','$DID','inactive')")" '"status": "inactive"'
has "...and activated again" "$(as authenticated $OWNER "select partner_set_status('$CO','$DID','active')")" '"status": "active"'
has "a wrong status is refused" "$(as authenticated $OWNER "select partner_set_status('$CO','$DID','gone')")" "active or inactive"
has "a party with no records can be deleted" "$(as authenticated $OWNER "select partner_delete('$CO','$DID')")" '"deleted"'
is "...and is gone" "$(val "select count(*) from partners where id='$DID'")" "0"
has "a party with an opening balance can not be deleted" "$(as authenticated $OWNER "select partner_delete('$CO','$O2')")" "accounting records"
has "...not even when the opening balance went back to zero (history stays)" "$(as authenticated $OWNER "select partner_delete('$CO','$OID')")" "accounting records"
has "a party with transactions can not be deleted" "$(as authenticated $OWNER "select partner_delete('$CO','$LID')")" "accounting records"
has "a deleted party can not be deleted again" "$(as authenticated $OWNER "select partner_delete('$CO','$DID')")" "no longer exists"
has "an area that is used can not be deleted" "$(as authenticated $OWNER "select area_remove('$CO','$AID')")" "used by 1"
UA=$(as authenticated $OWNER "select area_upsert('$CO','{\"region\":\"Tmp\",\"area\":\"Tmp\"}'::jsonb)" | sed -E 's/.*"id": "([^"]+)".*/\1/')
has "an area that nobody uses can be deleted" "$(as authenticated $OWNER "select area_remove('$CO','$UA')")" '"deleted"'

# ---------- permissions (adding is open, changing needs Edit of a side the party has, deleting needs Cancel)
has "a cashier with no permission can add a party" "$(PSC '{"type":"customer","name":"By Cashier"}')" '"type": "customer"'
has "...but can not change one" "$(PSC '{"id":"'$CID'","notes":"x"}')" "permission"
has "...nor deactivate one" "$(as authenticated $CASHIER "select partner_set_status('$CO','$CID','inactive')")" "permission"
has "...nor delete one" "$(as authenticated $CASHIER "select partner_delete('$CO','$(val "select id from partners where name='By Cashier'")')")" "permission"
PURE=$(pid "$(PS '{"type":"supplier","name":"Pure Supplier"}')")
perms '{"customers.edit":"true"}'
has "with Customers Edit a cashier can change a customer" "$(PSC '{"id":"'$CID'","notes":"by cashier"}')" '"notes": "by cashier"'
has "...but not a supplier" "$(PSC '{"id":"'$PURE'","notes":"x"}')" "permission"
has "...a party that is both can be changed (one side is enough)" "$(PSC '{"id":"'$BID'","notes":"by cashier"}')" '"notes": "by cashier"'
has "...but he can not add the supplier side to a customer" "$(PSC '{"id":"'$CID'","type":"both"}')" "permission"
has "...and Customers Edit can deactivate a customer" "$(as authenticated $CASHIER "select partner_set_status('$CO','$CID','inactive')")" '"status": "inactive"'
as authenticated $OWNER "select partner_set_status('$CO','$CID','active')" >/dev/null
perms '{"customers.cancel":"true"}'
TMPC=$(pid "$(PS '{"type":"customer","name":"To Delete"}')")
has "with Customers Cancel a cashier can delete a customer" "$(as authenticated $CASHIER "select partner_delete('$CO','$TMPC')")" '"deleted"'
perms '{}'
$Q -c "update companies set features='{\"suppliers\":false}' where id='$CO'" >/dev/null
has "a supplier can not be added when the Suppliers module is off" "$(PS '{"type":"supplier","name":"Off Module"}')" "not included in your plan"
has "...nor a party that is both" "$(PS '{"type":"both","name":"Off Module 2"}')" "not included in your plan"
has "...a customer still can" "$(PS '{"type":"customer","name":"Still Fine"}')" '"type": "customer"'
$Q -c "update companies set features='{}' where id='$CO'" >/dev/null
$Q -c "update companies set status='suspended' where id='$CO'" >/dev/null
has "a suspended company can not add parties" "$(PS '{"type":"customer","name":"Suspended Man"}')" "COMPANY_SUSPENDED"
$Q -c "update companies set status='active' where id='$CO'" >/dev/null
has "another shop's owner can not change our party" "$(as authenticated $OTHER "select partner_save('$CO','{\"id\":\"$CID\",\"notes\":\"x\"}'::jsonb)")" "not a member"
has "...nor through his own shop (the id is not found there)" "$(PS2 '{"id":"'$CID'","notes":"x"}')" "no longer exists"
has "...nor delete it" "$(as authenticated $OTHER "select partner_delete('$CO2','$CID')")" "no longer exists"

# ---------- who can touch what
is "a member can read his own shop's parties" "$([[ "$(as authenticated $OWNER "select count(*) from partners")" -gt 0 ]] && echo yes)" "yes"
is "the other shop's owner sees none of them" "$(as authenticated $OTHER "select count(*) from partners where company_id='$CO'")" "0"
has "the browser can not write into partners directly" "$(as authenticated $OWNER "insert into partners(company_id,name) values ('$CO','Hack')")" "permission denied"
has "...nor change one" "$(as authenticated $OWNER "update partners set name='Hack' where id='$CID'")" "permission denied"
has "...nor write areas directly" "$(as authenticated $OWNER "insert into areas(company_id,region,name) values ('$CO','x','y')")" "permission denied"
has "the helpers are not open to the browser" "$(as authenticated $OWNER "select cmd_member('$CO')")" "permission denied"
has "an anonymous visitor can not save a party" "$(as anon "" "select partner_save('$CO','{\"name\":\"x\"}'::jsonb)")" "permission denied"
is "an anonymous visitor sees no parties" "$(as anon "" "select count(*) from partners" | head -1 | grep -o 'permission denied')" "permission denied"

# ---------- the books stay in order
is "every journal entry still balances" "$(val "select count(*) from (select entry_id from journal_lines group by entry_id having sum(debit)<>sum(credit)) x")" "0"
is "every party named in the journal exists" "$(val "select count(*) from journal_lines l where l.party_ref is not null and not exists (select 1 from partners p where p.id::text=l.party_ref)")" "0"
is "the audit log recorded the changes" "$([[ "$(val "select count(*) from audit_log where action in ('party.create','party.edit','party.delete','party.deactivate','area.create','area.edit','area.delete')")" -ge 20 ]] && echo yes)" "yes"

# ---------- removing a company removes its parties and areas
$Q -c "insert into companies(id,name,status) values ('cccccccc-0000-0000-0000-000000000009','Shop Z','active'); insert into areas(id,company_id,region,name) values ('cccccccc-0000-0000-0000-0000000000a1','cccccccc-0000-0000-0000-000000000009','r','a'); insert into partners(company_id,name,area_id) values ('cccccccc-0000-0000-0000-000000000009','Zed','cccccccc-0000-0000-0000-0000000000a1'); delete from companies where id='cccccccc-0000-0000-0000-000000000009'" >/dev/null 2>&1
is "deleting a company clears its parties and areas" "$(val "select (select count(*) from partners where company_id='cccccccc-0000-0000-0000-000000000009')+(select count(*) from areas where company_id='cccccccc-0000-0000-0000-000000000009')")" "0"

[ $F = 0 ] && exit 0 || exit 1
