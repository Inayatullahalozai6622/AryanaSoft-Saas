#!/bin/bash
# Customers, Suppliers (linked "Both" parties) and Areas are server commands (migration 0013)
Q="psql -X -q -t -A -d aryana"
OWNER=11111111-1111-1111-1111-111111111111
S=22222222-2222-2222-2222-222222222222
CO=aaaaaaaa-0000-0000-0000-000000000001
F=0; pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }
b(){ cat /proc/sys/kernel/random/uuid; }
$Q -c "update companies set status='active', trial_ends=null, features='{}' where id='$CO'; update memberships set perms='{}', status='active' where user_id='$S'" >/dev/null
$Q -c "delete from cloud_docs where company_id='$CO'; delete from doc_counters where company_id='$CO'; delete from cloud_batches where company_id='$CO'; delete from cloud_clock where company_id='$CO'; update companies set settings='{}'::jsonb where id='$CO'" >/dev/null
call(){ $Q -c "set request.jwt.claim.sub='${AS:-$OWNER}'; select $1" 2>&1 | grep -vE "^SET$"; }
cust(){ call "party_save('$CO','customer', \$j\$$1\$j\$::jsonb)"; }
sup(){ call "party_save('$CO','supplier', \$j\$$1\$j\$::jsonb)"; }
has(){ [[ "$2" == *"$3"* ]] && pass "$1" || fail "$1 -> $2"; }
val(){ $Q -c "$1"; }
doc(){ $Q -c "select data->>'$3' from cloud_docs where company_id='$CO' and coll='$1' and id='$2' and not deleted"; }
idof(){ $Q -c "select id from cloud_docs where company_id='$CO' and coll='$1' and not deleted and data->>'name'='$2' limit 1"; }
is(){ [[ "$2" == "$3" ]] && pass "$1" || fail "$1 -> got '$2', wanted '$3'"; }

# ---- areas ----
R=$(call "area_save('$CO', '{\"region\":\"North\",\"area\":\"Mall Road\"}'::jsonb)"); has "an area is added" "$R" "Mall Road"
has "area needs a region" "$(call "area_save('$CO', '{\"region\":\" \",\"area\":\"X\"}'::jsonb)")" "Region is required"
has "area needs a name" "$(call "area_save('$CO', '{\"region\":\"North\",\"area\":\"\"}'::jsonb)")" "Area name is required"
has "the same Region + Area twice is blocked (capitals ignored)" "$(call "area_save('$CO', '{\"region\":\"north\",\"area\":\"MALL ROAD\"}'::jsonb)")" "already exists"
call "area_save('$CO', '{\"region\":\"South\",\"area\":\"Saddar\"}'::jsonb)" >/dev/null
AREA1=$(idof areas "" 2>/dev/null); AREA1=$($Q -c "select id from cloud_docs where company_id='$CO' and coll='areas' and data->>'area'='Mall Road'")

# ---- customer: add ----
R=$(cust '{"name":"Ali Khan","phone":"0300-1","address":"Lahore","area":"Mall Road","creditLimit":5000,"debit":1200}'); has "a customer is added" "$R" "Ali Khan"
CID=$(idof customers "Ali Khan")
is "the server gave it an id" "$([[ -n "$CID" ]] && echo yes)" "yes"
is "opening balance: debit = they owe us (+1200)" "$(doc customers $CID openingBalance)" "1200.00"
is "created date is set by the server" "$([[ "$(doc customers $CID createdAt)" == 20* ]] && echo yes)" "yes"
is "credit limit saved" "$(doc customers $CID creditLimit)" "5000"
has "the same name is blocked" "$(cust '{"name":"ali khan"}')" "already taken by an existing customer"
has "the same name with other spacing is blocked" "$(cust '{"name":"A l i  K h a n"}')" "already taken"
has "the same phone is blocked" "$(cust '{"name":"Someone Else","phone":"0300-1"}')" "Phone already used by: Ali Khan"
has "name is required" "$(cust '{"name":"  "}')" "name is required"
has "debit and credit together is refused" "$(cust '{"name":"Zed","debit":5,"credit":6}')" "only one side"
has "a negative credit limit is refused" "$(cust '{"name":"Zed","creditLimit":-5}')" "credit limit"
has "an unknown area is refused" "$(cust '{"name":"Zed","area":"Nowhere"}')" "does not exist"
has "a wrong status is refused" "$(cust '{"name":"Zed","status":"gone"}')" "status"
has "a wrong profile type is refused" "$(cust '{"name":"Zed","profileType":"alien"}')" "profile type"
R=$(cust '{"name":"Zed","credit":300}'); is "opening balance: credit = we owe them (-300)" "$(doc customers $(idof customers Zed) openingBalance)" "-300.00"

# ---- customer: edit and the opening balance rule ----
R=$(cust "{\"id\":\"$CID\",\"name\":\"Ali Khan Traders\",\"phone\":\"0300-9\",\"creditLimit\":7000}"); is "edit changes the details" "$(doc customers $CID name)" "Ali Khan Traders"
is "...and keeps what was not sent (area)" "$(doc customers $CID area)" "Mall Road"
is "...and the opening balance is untouched" "$(doc customers $CID openingBalance)" "1200.00"
R=$(cust "{\"id\":\"$CID\",\"debit\":900}"); is "opening balance can change while there are NO transactions" "$(doc customers $CID openingBalance)" "900.00"
$Q -c "insert into cloud_docs(company_id,coll,id,data,rev,chg) values ('$CO','bills','bb1','{\"id\":\"bb1\",\"type\":\"sale\",\"customerId\":\"$CID\"}',1,5000)" >/dev/null
has "opening balance can NOT change once the customer has a transaction" "$(cust "{\"id\":\"$CID\",\"debit\":100}")" "can not be changed"
R=$(cust "{\"id\":\"$CID\",\"name\":\"Ali Khan Traders\",\"debit\":900}"); is "sending the same opening balance again is fine" "$(doc customers $CID openingBalance)" "900.00"
has "editing a missing customer is refused" "$(cust '{"id":"nope","name":"X"}')" "no longer exists"

# ---- "Both": the linked supplier record ----
R=$(cust "{\"id\":\"$CID\",\"profileType\":\"both\",\"whatsapp\":\"0311\",\"notes\":\"VIP\"}")
SID=$(doc customers $CID linkedSupplierId)
is "choosing Both creates the linked supplier record" "$([[ -n "$SID" ]] && echo yes)" "yes"
is "...with the same name" "$(doc suppliers $SID name)" "Ali Khan Traders"
is "...pointing back to the customer" "$(doc suppliers $SID linkedCustomerId)" "$CID"
is "...with its own opening balance 0" "$(doc suppliers $SID openingBalance)" "0"
is "...and the shared extras (whatsapp)" "$(doc suppliers $SID whatsapp)" "0311"
R=$(cust "{\"id\":\"$CID\",\"name\":\"Ali Brothers\",\"phone\":\"0300-5\",\"area\":\"Saddar\",\"status\":\"active\",\"email\":\"a@b.c\"}")
is "editing one half keeps the other in step (name)" "$(doc suppliers $SID name)" "Ali Brothers"
is "...(phone)" "$(doc suppliers $SID phone)" "0300-5"
is "...(area)" "$(doc suppliers $SID area)" "Saddar"
is "...(email)" "$(doc suppliers $SID email)" "a@b.c"
R=$(sup "{\"id\":\"$SID\",\"address\":\"Karachi\"}"); is "editing from the supplier side also reaches the customer" "$(doc customers $CID address)" "Karachi"
is "credit limit stays on the customer only" "$([[ "$(doc suppliers $SID creditLimit)" == "" ]] && echo yes)" "yes"
has "a new supplier with the name of the linked supplier half is blocked" "$(sup '{"name":"Ali Brothers"}')" "already taken by an existing supplier"
R=$(cust "{\"id\":\"$CID\",\"profileType\":\"customer\"}"); is "switching back to Customer hides the supplier half (type follows)" "$(doc suppliers $SID profileType)" "customer"
is "...but the supplier record is not deleted" "$([[ "$(doc suppliers $SID name)" == "Ali Brothers" ]] && echo yes)" "yes"
R=$(cust "{\"id\":\"$CID\",\"profileType\":\"both\"}"); is "choosing Both again reuses the same supplier record" "$(doc customers $CID linkedSupplierId)" "$SID"

# a customer who becomes Both links an existing supplier of the same name instead of making a second one
sup '{"name":"Hamid Traders","phone":"111"}' >/dev/null; HS=$(idof suppliers "Hamid Traders")
R=$(cust '{"name":"Hamid Traders","profileType":"both"}'); HC=$(idof customers "Hamid Traders")
is "an existing supplier of the same name is linked, not duplicated" "$(doc customers $HC linkedSupplierId)" "$HS"
is "...and it points back" "$(doc suppliers $HS linkedCustomerId)" "$HC"
is "no second supplier named Hamid Traders" "$(val "select count(*) from cloud_docs where company_id='$CO' and coll='suppliers' and not deleted and data->>'name'='Hamid Traders'")" "1"

# ---- supplier add ----
R=$(sup '{"name":"Bashir Supplies","credit":800}'); BID=$(idof suppliers "Bashir Supplies")
is "supplier opening balance: credit = they owe us (+800)" "$(doc suppliers $BID openingBalance)" "800.00"
R=$(sup '{"name":"Rafiq Co","debit":400}'); is "supplier opening balance: debit = we owe them (-400)" "$(doc suppliers $(idof suppliers "Rafiq Co") openingBalance)" "-400.00"
has "a supplier name that a customer already has is blocked" "$(sup '{"name":"Zed"}')" "already exists in the Customer profile"

# ---- permissions ----
AS=$S has "staff may ADD a customer (adding is open, like the screens)" "$(AS=$S cust '{"name":"Walk In Buyer"}')" "Walk In Buyer"
AS=$S has "staff without Edit can not change a customer" "$(AS=$S cust "{\"id\":\"$CID\",\"notes\":\"hi\"}")" "permission"
$Q -c "update memberships set perms='{\"customers.edit\":true}' where user_id='$S'" >/dev/null
AS=$S has "staff with Customers Edit can change a customer" "$(AS=$S cust "{\"id\":\"$CID\",\"notes\":\"hi\"}")" "Ali Brothers"
AS=$S has "...but not a supplier (own permission)" "$(AS=$S sup "{\"id\":\"$BID\",\"notes\":\"hi\"}")" "permission"
AS=$S has "staff can not delete without Cancel" "$(AS=$S call "party_delete('$CO','customer','$(idof customers "Walk In Buyer")')")" "permission"
AS=$S has "staff can not deactivate without Edit on that side" "$(AS=$S call "party_deactivate('$CO','supplier','$BID')")" "permission"

# ---- delete / deactivate ----
has "a customer with a transaction can not be deleted" "$(call "party_delete('$CO','customer','$CID')")" "transaction"
has "a customer with an opening balance can not be deleted" "$(call "party_delete('$CO','customer','$(idof customers Zed)')")" "opening balance"
WB=$(idof customers "Walk In Buyer")
R=$(call "party_delete('$CO','customer','$WB')"); is "a customer with no history is deleted" "$(val "select count(*) from cloud_docs where company_id='$CO' and coll='customers' and id='$WB' and not deleted")" "0"
R=$(call "party_deactivate('$CO','customer','$CID')")
is "deactivate hides the customer" "$(doc customers $CID status)" "inactive"
is "...and its linked supplier half too" "$(doc suppliers $SID status)" "inactive"
R=$(cust "{\"id\":\"$CID\",\"status\":\"active\"}"); is "editing the status back to active works on both halves" "$(doc suppliers $SID status)" "active"
# a Both party with no history and no opening balance: delete removes both halves
sup '{"name":"Tmp Both","profileType":"both"}' >/dev/null; TS=$(idof suppliers "Tmp Both"); TC=$(doc suppliers $TS linkedCustomerId)
R=$(call "party_delete('$CO','supplier','$TS')")
is "deleting a Both party removes both halves" "$(val "select count(*) from cloud_docs where company_id='$CO' and not deleted and id in ('$TS','$TC')")" "0"

# ---- areas: rename follows, in-use delete blocked ----
AR=$($Q -c "select id from cloud_docs where company_id='$CO' and coll='areas' and data->>'area'='Saddar'")
has "an area used by parties can not be deleted" "$(call "area_delete('$CO','$AR')")" "used by"
R=$(call "area_save('$CO', '{\"id\":\"$AR\",\"region\":\"South\",\"area\":\"Saddar Bazaar\"}'::jsonb)")
is "renaming an area renames it on the customer" "$(doc customers $CID area)" "Saddar Bazaar"
is "...and on the linked supplier" "$(doc suppliers $SID area)" "Saddar Bazaar"
AS=$S has "staff without Area Cancel can not delete an area" "$(AS=$S call "area_delete('$CO','$AR')")" "permission"
call "area_save('$CO', '{\"region\":\"East\",\"area\":\"Unused\"}'::jsonb)" >/dev/null
UN=$($Q -c "select id from cloud_docs where company_id='$CO' and coll='areas' and data->>'area'='Unused'")
R=$(call "area_delete('$CO','$UN')"); is "an unused area is deleted" "$(val "select count(*) from cloud_docs where company_id='$CO' and coll='areas' and id='$UN' and not deleted")" "0"

# ---- the browser can no longer write these lists directly ----
for c in customers suppliers areas; do
  R=$($Q -c "set request.jwt.claim.sub='$OWNER'; select cloud_commit('$CO','$(b)','[{\"coll\":\"$c\",\"id\":\"hack1\",\"op\":\"put\",\"base\":null,\"data\":{\"id\":\"hack1\",\"name\":\"Hack\"}}]'::jsonb)" 2>&1)
  has "a direct browser save to $c is refused" "$R" "LOCKED"
done
R=$($Q -c "set request.jwt.claim.sub='$OWNER'; select cloud_commit('$CO','$(b)','[{\"coll\":\"customers\",\"id\":\"$CID\",\"op\":\"del\",\"base\":1}]'::jsonb)" 2>&1); has "a direct browser delete is refused too" "$R" "LOCKED"

# ---- audit and company state ----
[[ "$(val "select count(*) from audit_log where company_id='$CO' and action like 'party.%'")" -ge 8 ]] && pass "party changes are in the audit log" || fail "audit"
$Q -c "update companies set status='suspended' where id='$CO'" >/dev/null
has "a suspended company can not change parties" "$(cust '{"name":"Late Buyer"}')" "suspended"
$Q -c "update companies set status='active' where id='$CO'" >/dev/null
$Q -c "set request.jwt.claim.sub='$OWNER'; select 1" >/dev/null
exit $F
