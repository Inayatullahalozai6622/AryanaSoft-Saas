#!/bin/bash
# Migration 0040: payments and cheques. Run after test_purchase_returns.sh.
Q="psql -X -q -t -A -d aryana"
OWNER=11111111-1111-1111-1111-111111111111
CASHIER=22222222-2222-2222-2222-222222222222
CO=aaaaaaaa-0000-0000-0000-000000000001
F=0; pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }
has(){ [[ "$2" == *"$3"* ]] && pass "$1" || fail "$1 -> $2"; }
is(){ [[ "$2" == "$3" ]] && pass "$1" || fail "$1 -> got '$2', wanted '$3'"; }
val(){ $Q -c "$1" 2>&1; }
as(){ $Q -c "set role authenticated; set request.jwt.claim.sub='$1'; $2" 2>&1 | grep -v -e '^SET$' -e '^CONTEXT'; }
rid(){ cat /proc/sys/kernel/random/uuid; }
acc(){ val "select coalesce(sum(debit-credit),0)::float8 from journal_lines l join accounts a on a.id=l.account_id where l.company_id='$CO' and a.system_key='$1'"; }
bal(){ val "select (data->>'balance')::float8 from cloud_docs where company_id='$CO' and id='bk1'"; }
n(){ val "select count(*) from cloud_docs where company_id='$CO' and coll='$1' and not deleted"; }
CLEAN="truncate journal_lines, journal_entries; delete from party_payments where company_id='$CO'; delete from sales where company_id='$CO'; delete from purchases where company_id='$CO'; delete from products where company_id='$CO'; delete from product_lists where company_id='$CO'; delete from partners where company_id='$CO'; delete from tax_rates where company_id='$CO'; delete from accounting_locks; delete from doc_counters where company_id='$CO'; delete from cloud_docs where company_id='$CO'; update companies set status='active', trial_ends=null, features='{}', settings='{}' where id='$CO'"
$Q -c "$CLEAN" >/dev/null
$Q -c "update memberships set perms=test_perms() where user_id='$CASHIER'" >/dev/null
as $OWNER "select product_save('$CO','{\"name\":\"Rice\",\"purchasePrice\":60,\"salePrice\":100,\"openingStock\":100}')" >/dev/null
A=$(val "select doc_id from products where company_id='$CO'")
CUS=$(as $OWNER "select partner_save('$CO','{\"type\":\"customer\",\"name\":\"Ahmad\"}')->'partner'->>'id'")
SUP=$(as $OWNER "select partner_save('$CO','{\"type\":\"supplier\",\"name\":\"Karim\"}')->'partner'->>'id'")
$Q -c "insert into cloud_docs (company_id,coll,id,data,chg) values ('$CO','banks','bk1','{\"id\":\"bk1\",\"name\":\"AIB\",\"balance\":0}',1)" >/dev/null
sale(){ as $OWNER "select sale_create('$CO',jsonb_build_object('requestId','$(rid)','customerId','$CUS','items',jsonb_build_array(jsonb_build_object('itemId','$A','qty',$1,'rate',100))))->>'id'"; }
S1=$(sale 5); S2=$(sale 3)
as $OWNER "select purchase_create('$CO',jsonb_build_object('requestId','$(rid)','supplierId','$SUP','items',jsonb_build_array(jsonb_build_object('itemId','$A','qty',10,'rate',60))))" >/dev/null
open(){ val "select bill_open('$CO','customer','$1','00000000-0000-0000-0000-000000000000')::float8"; }
P(){ as ${2:-$OWNER} "select payment_create('$CO', \$j\$$1\$j\$::jsonb)"; }
pid(){ sed -E 's/.*"id": "([0-9a-f-]{36})", "no".*/\1/'; }
R1=$(rid); BODY="{\"requestId\":\"$R1\",\"partyKind\":\"customer\",\"mode\":\"receive\",\"partyId\":\"$CUS\",\"cash\":200,\"bank\":300,\"bankId\":\"bk1\",\"discount\":50}"
R=$(P "$BODY"); has "a split payment with discount is received" "$R" '"PAY-0001"'
ID=$(echo "$R" | pid)
is "cash, bank, customer, discount" "$(acc cash)/$(acc bank)/$(acc receivable)/$(acc sales_discount)" "200/300/250/50"
is "oldest bill settled first" "$(open $S1)/$(open $S2)" "0/250"
is "bank balance follows" "$(bal)" "300"
has "same request twice" "$(P "$BODY")" '"repeat": true'
has "a settled bill can not be cancelled" "$(as $OWNER "select sale_cancel('$CO','$S1',1,'mistake')")" "payment is applied"
has "no amount refused" "$(P "{\"requestId\":\"$(rid)\",\"partyKind\":\"customer\",\"mode\":\"receive\",\"partyId\":\"$CUS\"}")" "enter the amount"
has "bill can not be over-settled" "$(P "{\"requestId\":\"$(rid)\",\"partyKind\":\"customer\",\"mode\":\"receive\",\"partyId\":\"$CUS\",\"cash\":300,\"bills\":[{\"billId\":\"$S2\",\"amount\":260}]}")" "still unpaid"
has "staff without permission refused" "$(P "{\"requestId\":\"$(rid)\",\"partyKind\":\"customer\",\"mode\":\"receive\",\"partyId\":\"$CUS\",\"cash\":1}" $CASHIER)" "NOT_ALLOWED"
U(){ as $OWNER "select payment_update('$CO','$ID', \$j\$$1\$j\$::jsonb)"; }
has "edit needs a reason" "$(U "{\"version\":1,\"mode\":\"receive\",\"partyId\":\"$CUS\",\"cash\":100}")" "reason"
R=$(U "{\"version\":1,\"editReason\":\"wrong amount\",\"mode\":\"receive\",\"partyId\":\"$CUS\",\"cash\":100}"); has "edited, same number" "$R" '"PAY-0001"'
is "money and books follow the edit" "$(acc cash)/$(acc bank)/$(bal)/$(acc receivable)/$(acc sales_discount)/$(open $S1)" "100/0/0/700/0/400"
commit(){ as $OWNER "select cloud_commit('$CO', gen_random_uuid(), '$1'::jsonb)"; }
has "the old browser path can not delete it" "$(commit "[{\"op\":\"del\",\"coll\":\"customer_payments\",\"id\":\"$ID\",\"base\":$(val "select rev from cloud_docs where company_id='$CO' and coll='customer_payments' and id='$ID'")}]")" "SERVER_BILL"
has "cancelled" "$(as $OWNER "select payment_cancel('$CO','$ID',2,'mistake')")" "cancelled"
is "all back" "$(acc cash)/$(acc receivable)/$(open $S1)/$(n customer_payments)/$(n cashbook)/$(n cancelled_payments)" "0/800/500/0/0/1"
# cheques
TODAY=$(val "select company_today('$CO')")
CQ="{\"requestId\":\"$(rid)\",\"partyKind\":\"customer\",\"mode\":\"receive\",\"partyId\":\"$CUS\",\"cheques\":[{\"no\":\"C1\",\"date\":\"$TODAY\",\"amount\":500},{\"no\":\"C2\",\"date\":\"2999-01-01\",\"amount\":100}]}"
R=$(P "$CQ"); has "cheques received, next number" "$R" '"PAY-0002"'; CID=$(echo "$R" | pid)
is "no cash or bank yet" "$(acc cheques_in_hand)/$(acc cash)/$(bal)/$(acc receivable)" "600/0/0/200"
C1=$(val "select id from cheques where cheque_no='C1' and company_id='$CO'"); C2=$(val "select id from cheques where cheque_no='C2' and company_id='$CO'")
has "a future cheque can not clear" "$(as $OWNER "select cheque_settle('$CO','$C2','clear','cash')")" "can not clear before"
has "cash or bank must be said" "$(as $OWNER "select cheque_settle('$CO','$C1','clear')")" "cash or deposited"
has "cleared into cash" "$(as $OWNER "select cheque_settle('$CO','$C1','clear','cash')")" "cleared"
is "cash now" "$(acc cash)/$(acc cheques_in_hand)" "500/100"
has "not twice" "$(as $OWNER "select cheque_settle('$CO','$C1','clear','cash')")" "already cleared"
has "a cleared cheque locks the payment" "$(as $OWNER "select payment_cancel('$CO','$CID',1,'mistake')")" "already cleared"
has "the other bounces" "$(as $OWNER "select cheque_settle('$CO','$C2','bounce',null,null,'no money')")" "bounced"
is "customer owes it again" "$(acc cheques_in_hand)/$(acc receivable)/$(val "select partner_due('$CO','$CUS')::float8")" "0/300/300"
has "cheque list" "$(as $OWNER "select cheque_page('$CO','bounced')")" '"C2"'
# supplier: our own cheque, then paid through the customer
has "our cheque needs our bank" "$(P "{\"requestId\":\"$(rid)\",\"partyKind\":\"supplier\",\"mode\":\"send\",\"partyId\":\"$SUP\",\"cheques\":[{\"no\":\"O1\",\"date\":\"$TODAY\",\"amount\":100}]}")" "our bank"
P "{\"requestId\":\"$(rid)\",\"partyKind\":\"supplier\",\"mode\":\"send\",\"partyId\":\"$SUP\",\"cheques\":[{\"no\":\"O1\",\"date\":\"$TODAY\",\"amount\":100,\"bankId\":\"bk1\"}]}" >/dev/null
is "we owe less, bank untouched" "$(acc payable)/$(acc cheques_issued)/$(bal)" "-500/-100/0"
O1=$(val "select id from cheques where cheque_no='O1' and company_id='$CO'"); as $OWNER "select cheque_settle('$CO','$O1','clear')" >/dev/null
is "our cheque leaves our bank" "$(bal)/$(acc cheques_issued)" "-100/0"
R=$(P "{\"requestId\":\"$(rid)\",\"partyKind\":\"supplier\",\"mode\":\"send\",\"partyId\":\"$SUP\",\"viaCustomerId\":\"$CUS\",\"viaAmount\":200}"); has "customer pays the supplier" "$R" 'Paid from Customer'
is "both balances fall, no money of ours" "$(acc payable)/$(acc receivable)/$(acc cash)" "-300/100/500"
$Q -c "update companies set settings='{\"payOpts\":{\"overpay\":\"block\"}}' where id='$CO'" >/dev/null
has "overpay can be blocked" "$(P "{\"requestId\":\"$(rid)\",\"partyKind\":\"supplier\",\"mode\":\"send\",\"partyId\":\"$SUP\",\"cash\":9999}")" "OVERPAY"
is "trial balance is balanced" "$(as $OWNER "select trial_balance('$CO')->>'balanced'")" "true"
$Q -c "$CLEAN; delete from accounts where system_key in ('cheques_in_hand','cheques_issued')" >/dev/null
exit $F
