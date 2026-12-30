#!/bin/bash
# Server rules for sale / purchase bills and stock (migration 0007)
. "$(dirname "$0")/old_path_open.sh"
Q="psql -X -q -t -A -d aryana"
OWNER=11111111-1111-1111-1111-111111111111
CO=aaaaaaaa-0000-0000-0000-000000000001
F=0; pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }
err(){ grep -E "ERROR|^[0-9]+$" | head -1; }
u(){ echo "set request.jwt.claim.sub='$OWNER'; "; }
b(){ cat /proc/sys/kernel/random/uuid; }
$Q -c "update companies set status='active', trial_ends=null, features='{}' where id='$CO'" >/dev/null
$Q -c "delete from cloud_docs where company_id='$CO'; delete from doc_counters where company_id='$CO'; delete from cloud_batches where company_id='$CO'; delete from cloud_clock where company_id='$CO'" >/dev/null
TODAY=$($Q -c "select company_today('$CO')")
bill(){ # id type date qty rate sub disc net [extra]
  local ex=""; [[ -n "$9" ]] && ex=",\"extraCharges\":$9"
  echo "[{\"coll\":\"bills\",\"id\":\"$1\",\"op\":\"put\",\"base\":${BASE:-null},\"data\":{\"id\":\"$1\",\"no\":\"N-$1\",\"type\":\"$2\",\"date\":\"$3\",\"items\":[{\"itemId\":\"i1\",\"name\":\"Soap\",\"qty\":$4,\"rate\":$5,\"amount\":$6}],\"subTotal\":$6,\"discAmt\":$7,\"netTotal\":$8$ex}}]"; }
run(){ $Q -c "$(u) select cloud_commit('$CO','$(b)','$1'::jsonb)->'results'->0->>'rev'" 2>&1 | err; }
expect_ok(){ R=$(run "$2"); [[ "$R" =~ ^[0-9]+$ ]] && pass "$1" || fail "$1 -> $R"; }
expect_no(){ R=$(run "$2"); [[ "$R" == *"$3"* ]] && pass "$1" || fail "$1 -> $R"; }

expect_ok "valid sale bill is saved" "$(bill s1 sale $TODAY 2 50 100 10 90)"
expect_ok "valid sale bill with extra charges" "$(bill s2 sale $TODAY 1 100 100 0 120 20)"
expect_ok "valid purchase bill is saved" "$(bill p1 purchase $TODAY 4 25 100 100 0)"
expect_no "quantity zero is refused" "$(bill s3 sale $TODAY 0 50 0 0 0)" "quantity"
expect_no "negative price is refused" "$(bill s4 sale $TODAY 1 -5 -5 0 0)" "price"
expect_no "discount above sub total is refused" "$(bill s5 purchase $TODAY 1 100 100 150 0)" "discount"
expect_no "net total that does not match is refused" "$(bill s6 sale $TODAY 1 100 100 0 50)" "does not match"
expect_no "sub total that does not match the lines is refused" '[{"coll":"bills","id":"s7","op":"put","base":null,"data":{"id":"s7","no":"N-s7","type":"sale","date":"'$TODAY'","items":[{"itemId":"i1","name":"Soap","qty":1,"rate":100,"amount":100}],"subTotal":500,"discAmt":0,"netTotal":500}}]' "sub total"
expect_no "future date is refused" "$(bill s8 sale 2099-01-01 1 100 100 0 100)" "future"
expect_no "broken date is refused" "$(bill s9 sale 'abc' 1 100 100 0 100)" "date"
expect_no "bill without items is refused" '[{"coll":"bills","id":"e1","op":"put","base":null,"data":{"id":"e1","no":"N-e1","type":"sale","date":"'$TODAY'","items":[],"subTotal":0,"netTotal":0}}]' "at least one item"
# stock
$Q -c "insert into cloud_docs(company_id,coll,id,data,rev,chg) values ('$CO','inventory','i1',\$j\${\"id\":\"i1\",\"name\":\"Soap\",\"stock\":5,\"dmgStock\":0,\"openingStock\":100,\"openingCost\":10}\$j\$::jsonb,1,800001) on conflict (company_id,coll,id) do update set data=excluded.data, rev=1, deleted=false" >/dev/null; pass "stock of 5 is in place (items are added by the server command, see test_items)"
expect_no "negative stock is refused" '[{"coll":"inventory","id":"i1","op":"put","base":1,"data":{"id":"i1","name":"Soap","openingStock":100,"openingCost":10,"stock":-1,"dmgStock":0}}]' "negative"
expect_no "negative damaged stock is refused" '[{"coll":"inventory","id":"i1","op":"put","base":1,"data":{"id":"i1","name":"Soap","openingStock":100,"openingCost":10,"stock":2,"dmgStock":-3}}]' "negative"
expect_ok "stock down to exactly zero is fine" '[{"coll":"inventory","id":"i1","op":"put","base":1,"data":{"id":"i1","name":"Soap","openingStock":100,"openingCost":10,"stock":0,"dmgStock":0}}]'
# closed financial year
expect_ok "an old bill (2025) before the year is closed" "$(bill old1 sale 2025-06-01 1 100 100 0 100)"
# lock dates replace the old year close
$Q -c "insert into accounting_locks(company_id,locked_through,locked_by) values ('$CO','2025-12-31','00000000-0000-0000-0000-000000000000') on conflict (company_id) do update set locked_through=excluded.locked_through" >/dev/null
expect_no "new bill inside the closed year is refused" "$(bill old2 sale 2025-07-01 1 100 100 0 100)" "locked period"
BASE=1 expect_no "editing a bill of the closed year is refused" "$(BASE=1 bill old1 sale 2025-06-01 2 100 200 0 200)" "locked period"
expect_no "cancelling (deleting) a bill of the closed year is refused" '[{"coll":"bills","id":"old1","op":"del","base":1}]' "locked period"
# closed day
$Q -c "insert into accounting_locks(company_id,locked_through,locked_by) values ('$CO','$TODAY','00000000-0000-0000-0000-000000000000') on conflict (company_id) do update set locked_through=excluded.locked_through" >/dev/null
expect_no "editing a bill of a closed day is refused" "$(BASE=1 bill s1 sale $TODAY 3 50 150 10 140)" "locked period"
expect_no "cancelling a bill of a closed day is refused" '[{"coll":"bills","id":"s1","op":"del","base":1}]' "locked period"
$Q -c "delete from accounting_locks where company_id='$CO'" >/dev/null
# other collections are untouched
expect_ok "other lists are not affected by bill rules" '[{"coll":"testlist","id":"c1","op":"put","base":null,"data":{"id":"c1","name":"Ali"}}]'
exit $F
