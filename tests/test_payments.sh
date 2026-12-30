#!/bin/bash
# Server rules for Customer Payment / Supplier Payment (migration 0010)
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
put(){ echo "[{\"coll\":\"$1\",\"id\":\"$2\",\"op\":\"put\",\"base\":${4:-null},\"data\":$3}]"; }
# customer payment: id refNo mode method amount deduction [extra json fields starting with a comma]
cpay(){ echo "{\"id\":\"$1\",\"refNo\":\"$2\",\"customerId\":\"c1\",\"mode\":\"$3\",\"method\":\"$4\",\"amount\":$5,\"grossAmount\":$5,\"deduction\":$6,\"date\":\"${DATE:-$TODAY}\"$7}"; }
# supplier payment: id refNo mode method amount deduction [extra]
spay(){ echo "{\"id\":\"$1\",\"refNo\":\"$2\",\"supplierId\":\"s1\",\"mode\":\"$3\",\"method\":\"$4\",\"amount\":$5,\"grossAmount\":$5,\"deduction\":$6,\"date\":\"${DATE:-$TODAY}\"$7}"; }

# parties and one bank exist (checked only when the lists are stored one record per row)
# customers and suppliers are saved by the server commands (tested in test_parties.sh): here they are simply put in place
$Q -c "insert into cloud_docs(company_id,coll,id,data,rev,chg) values ('$CO','customers','c1','{\"id\":\"c1\",\"name\":\"Ali\"}',1,900001),('$CO','suppliers','s1','{\"id\":\"s1\",\"name\":\"Bashir\"}',1,900002) on conflict do nothing" >/dev/null
$Q -c "insert into cloud_docs(company_id,coll,id,data,rev,chg) values ('$CO','banks','bk1','{\"id\":\"bk1\",\"name\":\"HBL\",\"balance\":0}',1,900003) on conflict do nothing" >/dev/null

# ---------- customer payments ----------
ok "valid customer cash receipt" "$(put customer_payments p1 "$(cpay p1 PAY-0001 receive cash 500 0)")"
ok "valid receipt with a discount (deduction)" "$(put customer_payments p2 "$(cpay p2 PAY-0002 receive cash 400 50)")"
ok "valid bank payment" "$(put customer_payments p3 "$(cpay p3 PAY-0003 receive bank 300 0 ',"bankId":"bk1"')")"
ok "valid payment sent to a customer" "$(put customer_payments p4 "$(cpay p4 PAY-0004 send cash 100 0)")"
no "zero amount is refused" "$(put customer_payments p5 "$(cpay p5 PAY-0005 receive cash 0 0)")" "above zero"
no "negative amount is refused" "$(put customer_payments p5 "$(cpay p5 PAY-0005 receive cash -20 0)")" "above zero"
no "negative deduction is refused" "$(put customer_payments p5 "$(cpay p5 PAY-0005 receive cash 100 -5)")" "negative"
no "deduction on money SENT is refused" "$(put customer_payments p5 "$(cpay p5 PAY-0005 send cash 100 10)")" "RECEIVED"
no "wrong payment type is refused" "$(put customer_payments p5 "$(cpay p5 PAY-0005 give cash 100 0)")" "Receive or Send"
no "customer payment can not use method customer" "$(put customer_payments p5 "$(cpay p5 PAY-0005 receive customer 100 0)")" "Cash or Bank"
no "bank payment without a bank is refused" "$(put customer_payments p5 "$(cpay p5 PAY-0005 receive bank 100 0)")" "bank account"
no "unknown bank is refused" "$(put customer_payments p5 "$(cpay p5 PAY-0005 receive bank 100 0 ',"bankId":"nope"')")" "bank account"
no "unknown customer is refused" "$(put customer_payments p5 "$(echo "$(cpay p5 PAY-0005 receive cash 100 0)" | sed 's/"c1"/"zz"/')")" "not found"
no "future date is refused" "$(DATE=2099-01-01 put customer_payments p5 "$(DATE=2099-01-01 cpay p5 PAY-0005 receive cash 100 0)")" "future"
no "gross amount that differs is refused" "$(put customer_payments p5 "$(cpay p5 PAY-0005 receive cash 100 0 | sed 's/"grossAmount":100/"grossAmount":90/')")" "gross"
no "wrong statement date is refused" "$(put customer_payments p5 "$(cpay p5 PAY-0005 receive cash 100 0 ',"soaDate":"yesterday"')")" "statement"
ok "valid back-dated statement date" "$(put customer_payments p6 "$(cpay p6 PAY-0006 receive cash 100 0 ',"soaDate":"2026-01-05"')")"

# numbering: same refNo used twice -> second one is renumbered
$Q -c "set request.jwt.claim.sub='$OWNER'; select cloud_commit('$CO','$(b)','$(put customer_payments p7 "$(cpay p7 PAY-0001 receive cash 10 0)")'::jsonb)" >/dev/null 2>&1
R="refNo=$($Q -c "select data->>'refNo' from cloud_docs where company_id='$CO' and id='p7'")"
[[ "$R" == "refNo=PAY-0006" ]] && pass "a new payment always gets the next number of the counter (PAY-0006, no gaps)" || fail "renumber: $R"

# ---------- supplier payments ----------
ok "valid supplier cash payment" "$(put supplier_payments q1 "$(spay q1 SPY-0001 send cash 600 0)")"
ok "valid supplier payment with a discount" "$(put supplier_payments q2 "$(spay q2 SPY-0002 send cash 500 25)")"
ok "valid supplier payment by bank" "$(put supplier_payments q3 "$(spay q3 SPY-0003 send bank 200 0 ',"bankId":"bk1"')")"
ok "valid money received from a supplier" "$(put supplier_payments q4 "$(spay q4 SPY-0004 receive cash 80 0)")"
no "deduction on money RECEIVED from a supplier is refused" "$(put supplier_payments q5 "$(spay q5 SPY-0005 receive cash 100 10)")" "SENT"
no "supplier payment with zero amount is refused" "$(put supplier_payments q5 "$(spay q5 SPY-0005 send cash 0 0)")" "above zero"
no "supplier bank payment without a bank is refused" "$(put supplier_payments q5 "$(spay q5 SPY-0005 send bank 100 0)")" "bank account"
no "payment via customer without a customer is refused" "$(put supplier_payments q5 "$(spay q5 SPY-0005 send customer 100 0)")" "needs a customer"
no "unknown supplier is refused" "$(put supplier_payments q5 "$(spay q5 SPY-0005 send cash 100 0 | sed 's/"s1"/"zz"/')")" "not found"

# paid via customer: the supplier payment and its customer-side copy share ONE number
VIA='[{"coll":"supplier_payments","id":"v1","op":"put","base":null,"data":'"$(spay v1 SPY-0010 send customer 150 0 ',"customerId":"c1"')"'},{"coll":"customer_payments","id":"v1c","op":"put","base":null,"data":'"$(cpay v1c SPY-0010 receive cash 150 0 ',"viaSupplier":true,"supplierPayId":"v1"')"'}]'
ok "payment via customer (both records) is saved" "$VIA"
R="refNo=$($Q -c "select data->>'refNo' from cloud_docs where company_id='$CO' and id='v1c'")"
[[ "$R" == "refNo=SPY-0005" ]] && pass "the customer-side copy takes the number the server gave the supplier payment (SPY-0005)" || fail "via copy number: $R"
no "customer-side copy that is not linked is refused" "$(put customer_payments v2c "$(cpay v2c SPY-0011 receive cash 5 0 ',"viaSupplier":true')")" "not linked"
no "deduction on the customer-side copy is refused" "$(put customer_payments v2c "$(cpay v2c SPY-0011 receive cash 5 3 ',"viaSupplier":true,"supplierPayId":"v1"')")" "RECEIVED"
$Q -c "set request.jwt.claim.sub='$OWNER'; select cloud_commit('$CO','$(b)','$(put supplier_payments v3 "$(spay v3 SPY-0010 send cash 5 0)")'::jsonb)" >/dev/null 2>&1
R="refNo=$($Q -c "select data->>'refNo' from cloud_docs where company_id='$CO' and id='v3'")"
[[ "$R" == "refNo=SPY-0006" ]] && pass "the next supplier payment gets the next number (SPY-0006)" || fail "supplier renumber: $R"

# ---------- cancel = remove from list + put in cancelled list (a reason is needed) ----------
CAN='[{"coll":"customer_payments","id":"p4","op":"del","base":1},{"coll":"cancelled_payments","id":"p4","op":"put","base":null,"data":'"$(cpay p4 PAY-0004 send cash 100 0 ',"kind":"customer","cancelled":true,"cancelReason":"wrong party"')"'}]'
SHORT='[{"coll":"customer_payments","id":"p6","op":"del","base":1},{"coll":"cancelled_payments","id":"p6","op":"put","base":null,"data":'"$(cpay p6 PAY-0006 receive cash 100 0 ',"kind":"customer","cancelled":true,"cancelReason":"x"')"'}]'
no "cancel without a written reason is refused" "$SHORT" "reason"
ok "owner can cancel a customer payment" "$CAN"
R=$($Q -c "select count(*) from cloud_docs where company_id='$CO' and coll='customer_payments' and id='p4' and not deleted")
[[ "$R" == "0" ]] && pass "the cancelled payment is gone from the live list" || fail "cancel left it live: $R"

# ---------- staff permissions ----------
CAN2='[{"coll":"customer_payments","id":"p3","op":"del","base":1},{"coll":"cancelled_payments","id":"p3","op":"put","base":null,"data":'"$(cpay p3 PAY-0003 receive bank 300 0 ',"bankId":"bk1","kind":"customer","cancelled":true,"cancelReason":"duplicate"')"'}]'
AS=$S no "staff without cancel perm can not cancel a customer payment" "$CAN2" "permission"
$Q -c "update memberships set perms=test_perms('{\"cust_payment.cancel\":true}') where user_id='$S'" >/dev/null
R=$(AS=$S run "$CAN2"); [[ "$R" =~ ^[0-9]+$ || "$R" == "" ]] && pass "staff with cancel perm can cancel a customer payment" || fail "staff cancel: $R"
$Q -c "update memberships set perms=test_perms('{}') where user_id='$S'" >/dev/null
AS=$S no "staff without add perm can not add a customer payment" "$(put customer_payments p8 "$(cpay p8 PAY-0008 receive cash 20 0)")" "permission"
$Q -c "update memberships set perms=test_perms('{\"cust_payment.add\":true}') where user_id='$S'" >/dev/null
AS=$S ok "staff with add perm can add a customer payment" "$(put customer_payments p8 "$(cpay p8 PAY-0008 receive cash 20 0)")"
AS=$S no "customer payment perm does not allow a supplier payment" "$(put supplier_payments q8 "$(spay q8 SPY-0008 send cash 20 0)")" "permission"
AS=$S no "customer payment perm does not allow the customer-side copy of a supplier payment" "$(put customer_payments v4c "$(cpay v4c SPY-0013 receive cash 5 0 ',"viaSupplier":true,"supplierPayId":"v1"')")" "permission"
AS=$S no "staff without edit perm can not edit a customer payment" "$(put customer_payments p8 "$(cpay p8 PAY-0008 receive cash 25 0)" 1)" "permission"
$Q -c "update memberships set perms=test_perms('{\"cust_payment.edit\":true}') where user_id='$S'" >/dev/null
AS=$S ok "staff with edit perm can edit a customer payment" "$(put customer_payments p8 "$(cpay p8 PAY-0008 receive cash 25 0)" 1)"
$Q -c "update memberships set perms=test_perms('{\"sup_payment.add\":true}') where user_id='$S'" >/dev/null
AS=$S ok "staff with supplier-payment add perm can add a supplier payment" "$(put supplier_payments q9 "$(spay q9 SPY-0014 send cash 20 0)")"
AS=$S ok "...and its customer-side copy" "$(put customer_payments v5c "$(cpay v5c SPY-0014 receive cash 20 0 ',"viaSupplier":true,"supplierPayId":"q9"')")"

# ---------- closed year / closed day ----------
ok "old payment 2025" "$(DATE=2025-06-02 put customer_payments o2 "$(DATE=2025-06-02 cpay o2 PAY-0100 receive cash 10 0)")"
# lock dates replace the old year close
$Q -c "insert into accounting_locks(company_id,locked_through,locked_by) values ('$CO','2025-12-31','00000000-0000-0000-0000-000000000000') on conflict (company_id) do update set locked_through=excluded.locked_through" >/dev/null
no "payment inside closed year is refused" "$(DATE=2025-06-03 put customer_payments o3 "$(DATE=2025-06-03 cpay o3 PAY-0101 receive cash 10 0)")" "locked period"
no "cancel of a payment of a closed year is refused" '[{"coll":"customer_payments","id":"o2","op":"del","base":1}]' "locked period"
$Q -c "insert into accounting_locks(company_id,locked_through,locked_by) values ('$CO','$TODAY','00000000-0000-0000-0000-000000000000') on conflict (company_id) do update set locked_through=excluded.locked_through" >/dev/null
no "editing a payment of a closed day is refused" "$(put customer_payments p1 "$(cpay p1 PAY-0001 receive cash 999 0)" 1)" "locked period"
$Q -c "delete from accounting_locks where company_id='$CO'" >/dev/null
exit $F
