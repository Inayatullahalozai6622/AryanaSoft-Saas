#!/bin/bash
# Migration 0036: sale returns. Run after test_sales.sh.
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
n(){ val "select count(*) from cloud_docs where company_id='$CO' and coll='$1' and not deleted"; }
bal(){ val "select (data->>'balance')::float8 from cloud_docs where company_id='$CO' and id='bk1'"; }
CLEAN="truncate journal_lines, journal_entries; delete from sales where company_id='$CO'; delete from purchases where company_id='$CO'; delete from products where company_id='$CO'; delete from product_lists where company_id='$CO'; delete from partners where company_id='$CO'; delete from tax_rates where company_id='$CO'; delete from accounting_locks; delete from doc_counters where company_id='$CO'; delete from cloud_docs where company_id='$CO'; update companies set status='active', trial_ends=null, features='{}', settings='{}' where id='$CO'"
$Q -c "$CLEAN" >/dev/null
as $OWNER "select product_save('$CO','{\"name\":\"Rice\",\"purchasePrice\":60,\"salePrice\":100,\"openingStock\":20}')" >/dev/null
A=$(val "select doc_id from products where company_id='$CO' and name='Rice'")
CUS=$(as $OWNER "select partner_save('$CO','{\"type\":\"customer\",\"name\":\"Ahmad\"}')->'partner'->>'id'")
$Q -c "insert into cloud_docs (company_id,coll,id,data,chg) values ('$CO','banks','bk1','{\"id\":\"bk1\",\"name\":\"AIB\",\"balance\":0}',1)" >/dev/null
sale(){ as $OWNER "select sale_create('$CO',jsonb_build_object('requestId','$(rid)',$1))->>'id'"; }
# 10 pcs at 100, bill discount 100 -> the customer pays 900, so one piece is worth 90
S=$(sale "'customerId','$CUS','items',jsonb_build_array(jsonb_build_object('itemId','$A','qty',10,'rate',100)),'discType','flat','discVal',100,'cash',500")
RC(){ as ${2:-$OWNER} "select sale_return_create('$CO', \$j\$$1\$j\$::jsonb)"; }
BODY(){ echo "\"billId\":\"$S\",\"items\":[{\"itemId\":\"$A\",\"qty\":$1,\"dmgQty\":$2}],\"cashRefund\":$3,\"bankRefund\":$4,\"bankId\":\"bk1\""; }
has "more than sold is refused" "$(RC "{\"requestId\":\"$(rid)\",$(BODY 11 0 0 0)}")" "can still be returned"
has "refund above the value is refused" "$(RC "{\"requestId\":\"$(rid)\",$(BODY 1 0 100 0)}")" "can not be more"
R1=$(rid); R=$(RC "{\"requestId\":\"$R1\",$(BODY 4 1 100 50)}"); has "a return gives back what was charged" "$R" '"net": 360'
ID=$(val "select id from sale_returns where company_id='$CO'")
is "good stock and damaged stock" "$(inv $A stock)/$(inv $A dmgStock)" "13/1"
is "cash, bank, customer" "$(acc cash)/$(bal)/$(acc receivable)" "400/-50/190"
is "returns, cost, stock" "$(acc sales_returns)/$(acc cogs)/$(acc stock)" "360/360/840"
has "the same request twice makes one return" "$(RC "{\"requestId\":\"$R1\",$(BODY 4 1 100 50)}")" '"repeat": true'
has "a second return can not exceed the rest" "$(RC "{\"requestId\":\"$(rid)\",$(BODY 7 0 0 0)}")" "only 6"
has "a bill with a return can not be edited" "$(as $OWNER "select sale_cancel('$CO','$S',1,'mistake')")" "return"
has "the screen can ask the version" "$(as $OWNER "select bill_version('$CO','$ID')")" "1"
U(){ as ${2:-$OWNER} "select sale_return_update('$CO','$ID', \$j\$$1\$j\$::jsonb)"; }
has "edit needs a reason" "$(U "{\"version\":1,$(BODY 2 0 0 0)}")" "reason"
R=$(U "{\"version\":1,\"editReason\":\"wrong qty\",$(BODY 2 0 20 0),\"discRs\":10}"); has "a return is edited, same number" "$R" '"net": 170'
is "stock and money follow" "$(inv $A stock)/$(inv $A dmgStock)/$(bal)/$(acc cash)" "12/0/0/480"
is "deduction is income" "$(acc other_income)" "-10"
is "documents are not doubled" "$(n sale_returns)/$(n cashbook)/$(n bank_transactions)" "1/2/0"
has "old version number refused" "$(U "{\"version\":1,\"editReason\":\"again\",$(BODY 1 0 0 0)}")" "CONFLICT"
commit(){ as $OWNER "select cloud_commit('$CO', gen_random_uuid(), '$1'::jsonb)"; }
has "the old browser path can not delete a server return" "$(commit "[{\"op\":\"del\",\"coll\":\"sale_returns\",\"id\":\"$ID\",\"base\":$(val "select rev from cloud_docs where company_id='$CO' and coll='sale_returns' and id='$ID'")}]")" "SERVER_BILL"
has "staff without permission can not cancel" "$(as $CASHIER "select sale_return_cancel('$CO','$ID',2,'xxx')")" "NOT_ALLOWED"
# sell everything, including the returned goods: the return can then not be cancelled
S2=$(sale "'items',jsonb_build_array(jsonb_build_object('itemId','$A','qty',12,'rate',100)),'cash',1200")
has "returned goods sold again: cancel refused" "$(as $OWNER "select sale_return_cancel('$CO','$ID',2,'mistake')")" "ERROR"
is "...and nothing changed" "$(inv $A stock)/$(n sale_returns)" "0/1"
as $OWNER "select sale_cancel('$CO','$S2',1,'test')" >/dev/null
has "after that the return can be cancelled" "$(as $OWNER "select sale_return_cancel('$CO','$ID',2,'mistake')")" "cancelled"
is "stock, books are as after the sale" "$(inv $A stock)/$(acc sales_returns)/$(acc receivable)/$(acc cash)" "10/0/400/500"
is "moved to cancelled returns" "$(n sale_returns)/$(n cancelled_sale_returns)" "0/1"
# walk-in and tax
W=$(sale "'items',jsonb_build_array(jsonb_build_object('itemId','$A','qty',1,'rate',100)),'cash',100")
has "walk-in must be paid back in full" "$(RC "{\"requestId\":\"$(rid)\",\"billId\":\"$W\",\"items\":[{\"itemId\":\"$A\",\"qty\":1}]}")" "full refund"
TAX=$(as $OWNER "select tax_rate_save('$CO','{\"name\":\"GST\",\"rate\":10}')" | sed -E 's/.*"id": "([^"]+)".*/\1/')
$Q -c "update companies set settings=jsonb_build_object('taxEnabled',true,'defaultTaxRateId','$TAX') where id='$CO'" >/dev/null
T=$(sale "'items',jsonb_build_array(jsonb_build_object('itemId','$A','qty',3,'rate',100)),'cash',330")
has "tax comes back with the goods" "$(RC "{\"requestId\":\"$(rid)\",\"billId\":\"$T\",\"items\":[{\"itemId\":\"$A\",\"qty\":3}],\"cashRefund\":330}")" '"net": 330'
is "no tax is left owing" "$(acc tax_output)" "0"
is "trial balance is balanced" "$(as $OWNER "select trial_balance('$CO')->>'balanced'")" "true"
# ---------- 0037: two cost lots - the journal must follow the lots the engine refills, not an average
$Q -c "$CLEAN" >/dev/null
as $OWNER "select product_save('$CO','{\"name\":\"Lot Item\",\"purchasePrice\":10,\"salePrice\":30}')" >/dev/null
L=$(val "select doc_id from products where company_id='$CO'")
SUP=$(as $OWNER "select partner_save('$CO','{\"type\":\"supplier\",\"name\":\"S\"}')->'partner'->>'id'")
for r in 10 20; do as $OWNER "select purchase_create('$CO',jsonb_build_object('requestId','$(rid)','supplierId','$SUP','items',jsonb_build_array(jsonb_build_object('itemId','$L','qty',5,'rate',$r))))" >/dev/null; done
LS=$(as $OWNER "select sale_create('$CO',jsonb_build_object('requestId','$(rid)','items',jsonb_build_array(jsonb_build_object('itemId','$L','qty',8,'rate',30)),'cash',240))->>'id'")
value(){ val "select ((data->>'stockValue')::numeric + coalesce((data->>'dmgValue')::numeric,0))::float8 from cloud_docs where company_id='$CO' and coll='inventory' and id='$L'"; }
LR=$(as $OWNER "select sale_return_create('$CO',jsonb_build_object('requestId','$(rid)','billId','$LS','items',jsonb_build_array(jsonb_build_object('itemId','$L','qty',4,'dmgQty',1)),'cashRefund',120))->>'id'")
is "stock account = engine value after a lot-wise return" "$(acc stock)" "$(value)"
is "cost of goods sold is reduced by the same" "$(val "select (150 - $(value) - $(acc cogs))::float8")" "0"
as $OWNER "select sale_return_update('$CO','$LR',jsonb_build_object('version',1,'editReason','less','items',jsonb_build_array(jsonb_build_object('itemId','$L','qty',2)),'cashRefund',60))" >/dev/null
is "...also after an edit" "$(acc stock)" "$(value)"
as $OWNER "select sale_return_cancel('$CO','$LR',2,'mistake')" >/dev/null
is "...and after a cancel" "$(acc stock)" "$(value)"
$Q -c "$CLEAN" >/dev/null
exit $F
