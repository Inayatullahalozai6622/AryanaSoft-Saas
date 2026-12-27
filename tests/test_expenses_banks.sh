#!/bin/bash
# Migration 0041: expenses, transfers, opening balances. Run after test_payments.sh.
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
cash(){ val "select money_have('$CO','cash')::float8"; }
bk(){ val "select money_have('$CO','$1')::float8"; }
CLEAN="truncate journal_lines, journal_entries; delete from party_payments where company_id='$CO'; delete from shop_expenses where company_id='$CO'; delete from money_transfers where company_id='$CO'; delete from expense_cats where company_id='$CO'; delete from accounting_locks; delete from cloud_docs where company_id='$CO'; update companies set status='active', trial_ends=null, features='{}', settings='{}' where id='$CO'"
$Q -c "$CLEAN" >/dev/null
B1=$(as $OWNER "select bank_save('$CO','{\"name\":\"AIB\",\"opening\":1000}')->'bank'->>'id'")
[[ ${#B1} -gt 5 && "$B1" != *ERROR* ]] || B1=$(val "select id from cloud_docs where company_id='$CO' and coll='banks' and not deleted and data->>'name'='AIB'")
as $OWNER "select bank_save('$CO','{\"name\":\"Azizi\"}')" >/dev/null
B2=$(val "select id from cloud_docs where company_id='$CO' and coll='banks' and not deleted and data->>'name'='Azizi'")
is "bank opening is in the books" "$(acc bank)/$(acc capital)" "1000/-1000"
E(){ as ${2:-$OWNER} "select expense_create('$CO', \$j\$$1\$j\$::jsonb)"; }
has "no cash, no cash expense" "$(E "{\"requestId\":\"$(rid)\",\"title\":\"Tea\",\"amount\":10,\"method\":\"cash\"}")" "not enough money"
has "opening cash" "$(as $OWNER "select cash_opening_set('$CO','500')")" '"amount": 500'
as $OWNER "select cash_opening_set('$CO','600')" >/dev/null
is "saving again replaces it" "$(cash)/$(acc cash)" "600/600"
has "staff can not set it" "$(as $CASHIER "select cash_opening_set('$CO','1')")" "NOT_ALLOWED"
R1=$(rid); R=$(E "{\"requestId\":\"$R1\",\"title\":\"Rent\",\"amount\":100,\"method\":\"cash\"}"); has "expense saved" "$R" '"EXP-0001"'
ID=$(val "select id from shop_expenses where company_id='$CO'")
has "same request twice" "$(E "{\"requestId\":\"$R1\",\"title\":\"Rent\",\"amount\":100,\"method\":\"cash\"}")" '"repeat": true'
is "cash, expense in books" "$(cash)/$(acc expenses)/$(acc cash)" "500/100/500"
U(){ as $OWNER "select expense_update('$CO','$ID', \$j\$$1\$j\$::jsonb)"; }
has "edit needs a reason" "$(U "{\"version\":1,\"title\":\"Rent\",\"amount\":50,\"method\":\"bank\",\"bankId\":\"$B1\"}")" "reason"
has "edited to the bank" "$(U "{\"version\":1,\"editReason\":\"paid by bank\",\"title\":\"Rent\",\"amount\":150,\"method\":\"bank\",\"bankId\":\"$B1\"}")" '"version": 2'
is "cash back, bank paid" "$(cash)/$(bk $B1)/$(acc expenses)" "600/850/150"
has "edit can not overdraw" "$(U "{\"version\":2,\"editReason\":\"big\",\"title\":\"Rent\",\"amount\":5000,\"method\":\"cash\"}")" "not enough money"
is "...nothing changed" "$(cash)/$(bk $B1)" "600/850"
commit(){ as $OWNER "select cloud_commit('$CO', gen_random_uuid(), '$1'::jsonb)"; }
has "browser can not delete a server expense" "$(commit "[{\"op\":\"del\",\"coll\":\"expenses\",\"id\":\"$ID\",\"base\":$(val "select rev from cloud_docs where company_id='$CO' and coll='expenses' and id='$ID'")}]")" "SERVER_BILL"
has "cancelled" "$(as $OWNER "select expense_cancel('$CO','$ID',2,'wrong')")" "cancelled"
is "money back" "$(bk $B1)/$(acc expenses)/$(acc bank)" "1000/0/1000"
T(){ as ${2:-$OWNER} "select transfer_create('$CO', jsonb_build_object('requestId','$(rid)',$1))"; }
has "cash into bank" "$(T "'from','cash','to','$B1','amount',200")" '"TRF-0001"'
has "bank to bank" "$(T "'from','$B1','to','$B2','amount',300")" '"TRF-0002"'
is "balances" "$(cash)/$(bk $B1)/$(bk $B2)" "400/900/300"
is "books agree" "$(acc cash)/$(acc bank)" "400/1200"
has "can not send more than there is" "$(T "'from','$B2','to','cash','amount',301")" "not enough money"
has "same account refused" "$(T "'from','cash','to','cash','amount',1")" "two different"
T2=$(val "select id from money_transfers where company_id='$CO' and no='TRF-0002'")
T "'from','$B2','to','cash','amount',250" >/dev/null
has "cancel refused if the money is gone" "$(as $OWNER "select transfer_cancel('$CO','$T2','mistake')")" "not enough money"
T1=$(val "select id from money_transfers where company_id='$CO' and no='TRF-0001'")
has "transfer cancelled" "$(as $OWNER "select transfer_cancel('$CO','$T1','mistake')")" "cancelled"
is "after cancel" "$(cash)/$(bk $B1)" "850/700"
has "category" "$(as $OWNER "select expense_category_save('$CO','Fuel')")" '"id"'
has "no duplicate category" "$(as $OWNER "select expense_category_save('$CO',' fuel ')")" "already exists"
is "trial balance is balanced" "$(as $OWNER "select trial_balance('$CO')->>'balanced'")" "true"
$Q -c "$CLEAN" >/dev/null
exit $F
