#!/bin/bash
# Migration 0038: purchase returns. Run after test_purchases.sh.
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
inv(){ val "select (data->>'$2')::float8 from cloud_docs where company_id='$CO' and coll='inventory' and id='$1'"; }
value(){ val "select coalesce(sum((data->>'stockValue')::numeric + coalesce((data->>'dmgValue')::numeric,0)),0)::float8 from cloud_docs where company_id='$CO' and coll='inventory' and not deleted"; }
n(){ val "select count(*) from cloud_docs where company_id='$CO' and coll='$1' and not deleted"; }
bal(){ val "select (data->>'balance')::float8 from cloud_docs where company_id='$CO' and id='bk1'"; }
CLEAN="truncate journal_lines, journal_entries; delete from sales where company_id='$CO'; delete from purchases where company_id='$CO'; delete from products where company_id='$CO'; delete from product_lists where company_id='$CO'; delete from partners where company_id='$CO'; delete from tax_rates where company_id='$CO'; delete from accounting_locks; delete from doc_counters where company_id='$CO'; delete from cloud_docs where company_id='$CO'; update companies set status='active', trial_ends=null, features='{}', settings='{}' where id='$CO'"
$Q -c "$CLEAN" >/dev/null
as $OWNER "select product_save('$CO','{\"name\":\"Rice\",\"purchasePrice\":1,\"salePrice\":200}')" >/dev/null
A=$(val "select doc_id from products where company_id='$CO'")
SUP=$(as $OWNER "select partner_save('$CO','{\"type\":\"supplier\",\"name\":\"Karim\"}')->'partner'->>'id'")
$Q -c "insert into cloud_docs (company_id,coll,id,data,chg) values ('$CO','banks','bk1','{\"id\":\"bk1\",\"name\":\"AIB\",\"balance\":0}',1)" >/dev/null
# 10 at 100, discount 100, transport 50: paid price 90 each, landed cost 95 each
P=$(as $OWNER "select purchase_create('$CO',jsonb_build_object('requestId','$(rid)','supplierId','$SUP','items',jsonb_build_array(jsonb_build_object('itemId','$A','qty',10,'rate',100)),'discType','flat','discVal',100,'extra',50))->>'id'")
RC(){ as ${2:-$OWNER} "select purchase_return_create('$CO', \$j\$$1\$j\$::jsonb)"; }
BODY(){ echo "\"billId\":\"$P\",\"items\":[{\"itemId\":\"$A\",\"qty\":$1}],\"cashRefund\":$2,\"bankRefund\":$3,\"bankId\":\"bk1\""; }
has "more than bought is refused" "$(RC "{\"requestId\":\"$(rid)\",$(BODY 11 0 0)}")" "can still be returned"
has "refund above the value is refused" "$(RC "{\"requestId\":\"$(rid)\",$(BODY 1 100 0)}")" "can not be more"
R1=$(rid); R=$(RC "{\"requestId\":\"$R1\",$(BODY 4 100 50)}"); has "supplier owes the price paid, not transport" "$R" '"net": 360'
ID=$(val "select id from purchase_returns where company_id='$CO'")
is "stock and value" "$(inv $A stock)/$(value)" "6/570"
is "cash, bank, we owe less" "$(acc cash)/$(bal)/$(acc payable)" "50/50/-690"
is "transport part is a loss" "$(acc stock_loss)" "20"
is "stock account = engine value" "$(acc stock)" "$(value)"
is "loss is in the old profit list" "$(val "select (data->>'amount')::float8 from cloud_docs where company_id='$CO' and coll='discounts' and not deleted")" "20"
has "the same request twice makes one return" "$(RC "{\"requestId\":\"$R1\",$(BODY 4 100 50)}")" '"repeat": true'
has "a bill with a return can not be cancelled" "$(as $OWNER "select purchase_cancel('$CO','$P',1,'mistake')")" "return"
has "the screen can ask the version" "$(as $OWNER "select bill_version('$CO','$ID')")" "1"
U(){ as ${2:-$OWNER} "select purchase_return_update('$CO','$ID', \$j\$$1\$j\$::jsonb)"; }
has "edit needs a reason" "$(U "{\"version\":1,$(BODY 2 0 0)}")" "reason"
R=$(U "{\"version\":1,\"editReason\":\"wrong qty\",$(BODY 2 0 0),\"discRs\":10}"); has "a return is edited" "$R" '"net": 170'
is "stock and money follow" "$(inv $A stock)/$(bal)/$(acc cash)/$(acc payable)" "8/0/-50/-730"
is "loss now has transport and deduction" "$(acc stock_loss)/$(acc stock)" "20/760"
is "documents are not doubled" "$(n purchase_returns)/$(n discounts)/$(n cashbook)/$(n bank_transactions)" "1/1/1/0"
has "old version number refused" "$(U "{\"version\":1,\"editReason\":\"again\",$(BODY 1 0 0)}")" "CONFLICT"
commit(){ as $OWNER "select cloud_commit('$CO', gen_random_uuid(), '$1'::jsonb)"; }
has "the old browser path can not delete it" "$(commit "[{\"op\":\"del\",\"coll\":\"purchase_returns\",\"id\":\"$ID\",\"base\":$(val "select rev from cloud_docs where company_id='$CO' and coll='purchase_returns' and id='$ID'")}]")" "SERVER_BILL"
has "staff without permission can not cancel" "$(as $CASHIER "select purchase_return_cancel('$CO','$ID',2,'xxx')")" "NOT_ALLOWED"
has "a return is cancelled" "$(as $OWNER "select purchase_return_cancel('$CO','$ID',2,'mistake')")" "cancelled"
is "everything is back" "$(inv $A stock)/$(value)/$(acc stock)/$(acc stock_loss)/$(acc payable)" "10/950/950/0/-900"
is "moved to cancelled returns" "$(n purchase_returns)/$(n cancelled_purchase_returns)/$(n discounts)" "0/1/0"
# sold goods can not go back to the supplier
as $OWNER "select sale_create('$CO',jsonb_build_object('requestId','$(rid)','items',jsonb_build_array(jsonb_build_object('itemId','$A','qty',7,'rate',200)),'cash',1400))" >/dev/null
has "only the unsold rest can be returned" "$(RC "{\"requestId\":\"$(rid)\",$(BODY 4 0 0)}")" "is left"
has "the rest can" "$(RC "{\"requestId\":\"$(rid)\",$(BODY 3 0 0)}")" '"net": 270'
is "stock account = engine value at the end" "$(acc stock)" "$(value)"
is "trial balance is balanced" "$(as $OWNER "select trial_balance('$CO')->>'balanced'")" "true"
$Q -c "$CLEAN" >/dev/null
exit $F
