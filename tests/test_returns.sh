#!/bin/bash
# Server rules for Sale Return / Purchase Return (migration 0009)
. "$(dirname "$0")/old_path_open.sh"
Q="psql -X -q -t -A -d aryana"
OWNER=11111111-1111-1111-1111-111111111111
S=22222222-2222-2222-2222-222222222222
CO=aaaaaaaa-0000-0000-0000-000000000001
F=0; pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }
err(){ grep -E "ERROR|^[0-9]+$" | head -1; }
b(){ cat /proc/sys/kernel/random/uuid; }
$Q -c "update companies set status='active', trial_ends=null, features='{}' where id='$CO'; update memberships set perms=test_perms('{}') where user_id='$S'" >/dev/null
$Q -c "delete from cloud_docs where company_id='$CO'; delete from doc_counters where company_id='$CO'; delete from cloud_batches where company_id='$CO'; delete from cloud_clock where company_id='$CO'" >/dev/null
TODAY=$($Q -c "select company_today('$CO')")
run(){ $Q -c "set request.jwt.claim.sub='${AS:-$OWNER}'; select cloud_commit('$CO','$(b)','$1'::jsonb)->'results'->0->>'rev'" 2>&1 | err; }
ok(){ R=$(run "$2"); [[ "$R" =~ ^[0-9]+$ ]] && pass "$1" || fail "$1 -> $R"; }
no(){ R=$(run "$2"); [[ "$R" == *"$3"* ]] && pass "$1" || fail "$1 -> $R"; }
# original bills: sale s1 has 10 normal + 4 damaged line of item i1 ; purchase p1 has 20 of i1
SB='[{"coll":"bills","id":"s1","op":"put","base":null,"data":{"id":"s1","no":"INV-0001","type":"sale","date":"'$TODAY'","items":[{"itemId":"i1","name":"Soap","qty":20,"rate":50,"amount":1000},{"itemId":"i1","name":"Soap","qty":4,"rate":20,"amount":80,"dmg":true}],"subTotal":1080,"discAmt":0,"netTotal":1080}}]'
PB='[{"coll":"bills","id":"p1","op":"put","base":null,"data":{"id":"p1","no":"PUR-0001","type":"purchase","date":"'$TODAY'","items":[{"itemId":"i1","name":"Soap","qty":20,"rate":30,"amount":600}],"subTotal":600,"discAmt":0,"netTotal":600}}]'
ok "sale bill saved" "$SB"; ok "purchase bill saved" "$PB"
ret(){ # coll id refNo billId qty rate sub disc net cash bank [dmgLine] [base] [date]
  local dl=""; [[ -n "${12}" ]] && dl=",\"dmgLine\":${12}"
  echo "[{\"coll\":\"$1\",\"id\":\"$2\",\"op\":\"put\",\"base\":${13:-null},\"data\":{\"id\":\"$2\",\"refNo\":\"$3\",\"billId\":\"$4\",\"date\":\"${14:-$TODAY}\",\"items\":[{\"itemId\":\"i1\",\"name\":\"Soap\",\"rate\":$6,\"returnQty\":$5,\"dmgQty\":0$dl}],\"subTotal\":$7,\"totalDisc\":$8,\"netRefundable\":$9,\"cashRefund\":${10},\"bankRefund\":${11}}}]"; }
ok "valid sale return" "$(ret sale_returns r1 SRT-0001 s1 3 50 150 0 150 100 50)"
ok "valid purchase return" "$(ret purchase_returns q1 PRT-0001 p1 5 30 150 0 150 150 0)"
no "return qty above sold qty is refused" "$(ret sale_returns r2 SRT-0002 s1 18 50 900 0 900 900 0)" "can still be returned"
ok "normal line: 7 more can be returned" "$(ret sale_returns r2 SRT-0002 s1 7 50 350 0 350 350 0)"
ok "damaged line is counted on its own (4 allowed)" "$(ret sale_returns r3 SRT-0003 s1 4 20 80 0 80 80 0 true)"
no "damaged line above its qty is refused" "$(ret sale_returns r4 SRT-0004 s1 1 20 20 0 20 20 0 true)" "can still be returned"
no "purchase return above bought qty is refused" "$(ret purchase_returns q2 PRT-0002 p1 16 30 480 0 480 480 0)" "can still be returned"
ok "editing own return keeps its own qty out of the count (7 -> 7)" "$(ret sale_returns r2 SRT-0002 s1 7 50 350 0 350 300 50 '' 1)"
no "zero quantity is refused" "$(ret sale_returns r5 SRT-0005 s1 0 50 0 0 0 0 0)" "quantity"
no "sub total mismatch is refused" "$(ret sale_returns r5 SRT-0005 s1 1 50 999 0 999 0 0)" "sub total"
no "deduction above goods is refused" "$(ret sale_returns r5 SRT-0005 s1 1 50 50 80 0 0 0)" "deduction"
no "net refundable mismatch is refused" "$(ret sale_returns r5 SRT-0005 s1 1 50 50 10 50 0 0)" "net refundable"
no "cash + bank above net is refused" "$(ret sale_returns r5 SRT-0005 s1 1 50 50 0 50 40 40)" "cash + bank"
no "future date is refused" "$(ret sale_returns r5 SRT-0005 s1 1 50 50 0 50 50 0 '' null 2099-01-01)" "future"
no "return of a missing bill is refused" "$(ret sale_returns r5 SRT-0005 nobill 1 50 50 0 50 50 0)" "original bill"
# numbering: same refNo used twice -> second one is renumbered
$Q -c "set request.jwt.claim.sub='$OWNER'; select cloud_commit('$CO','$(b)','$(ret sale_returns r6 SRT-0001 s1 0.5 50 25 0 25 25 0)'::jsonb)" >/dev/null 2>&1
R="refNo=$($Q -c "select data->>'refNo' from cloud_docs where company_id='$CO' and id='r6'")"
[[ "$R" == "refNo=SRT-0004" ]] && pass "duplicate refNo is renumbered (SRT-0004)" || fail "renumber: $R"
# cancel = remove from list + put in cancelled list ; staff permissions
CAN='[{"coll":"sale_returns","id":"r3","op":"del","base":1},{"coll":"cancelled_sale_returns","id":"r3","op":"put","base":null,"data":{"id":"r3","refNo":"SRT-0003","billId":"s1","date":"'$TODAY'","items":[],"cancelReason":"x"}}]'
AS=$S no "staff without cancel perm can not cancel a return" "$CAN" "permission"
$Q -c "update memberships set perms=test_perms('{\"sale_return.cancel\":true}') where user_id='$S'" >/dev/null
R=$(AS=$S run "$CAN"); [[ "$R" =~ ^[0-9]+$ || "$R" == "" ]] && pass "staff with cancel perm can cancel a return" || fail "staff cancel: $R"
AS=$S no "staff without add perm can not add a return" "$(ret sale_returns r7 SRT-0007 s1 1 50 50 0 50 50 0)" "permission"
$Q -c "update memberships set perms=test_perms('{\"sale_return.add\":true}') where user_id='$S'" >/dev/null
AS=$S ok "staff with add perm can add a return" "$(ret sale_returns r7 SRT-0007 s1 1 50 50 0 50 50 0)"
# closed year / closed day
ok "old bill 2025" '[{"coll":"bills","id":"o1","op":"put","base":null,"data":{"id":"o1","no":"INV-0100","type":"sale","date":"2025-06-01","items":[{"itemId":"i1","name":"Soap","qty":5,"rate":10,"amount":50}],"subTotal":50,"discAmt":0,"netTotal":50}}]'
ok "old return 2025" "$(ret sale_returns o2 SRT-0100 o1 1 10 10 0 10 10 0 '' null 2025-06-02)"
# lock dates replace the old year close
$Q -c "insert into accounting_locks(company_id,locked_through,locked_by) values ('$CO','2025-12-31','00000000-0000-0000-0000-000000000000') on conflict (company_id) do update set locked_through=excluded.locked_through" >/dev/null
no "return inside closed year is refused" "$(ret sale_returns o3 SRT-0101 o1 1 10 10 0 10 10 0 '' null 2025-06-03)" "locked period"
no "cancel of a return of closed year is refused" '[{"coll":"sale_returns","id":"o2","op":"del","base":1}]' "locked period"
$Q -c "insert into accounting_locks(company_id,locked_through,locked_by) values ('$CO','$TODAY','00000000-0000-0000-0000-000000000000') on conflict (company_id) do update set locked_through=excluded.locked_through" >/dev/null
no "editing a return of a closed day is refused" "$(ret sale_returns r1 SRT-0001 s1 2 50 100 0 100 100 0 '' 1)" "locked period"
$Q -c "delete from accounting_locks where company_id='$CO'" >/dev/null
exit $F
