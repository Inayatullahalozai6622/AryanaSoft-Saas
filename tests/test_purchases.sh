#!/bin/bash
# Migration 0031: purchase_create. Run after test_sales.sh.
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
P(){ as ${2:-$OWNER} "select purchase_create('$CO', \$j\$$1\$j\$::jsonb)"; }
acc(){ val "select coalesce(sum(debit-credit),0)::float8 from journal_lines l join accounts a on a.id=l.account_id where l.company_id='$CO' and a.system_key='$1'"; }
inv(){ val "select (data->>'$2')::float8 from cloud_docs where company_id='$CO' and coll='inventory' and id='$1'"; }
n(){ val "select count(*) from cloud_docs where company_id='$CO' and coll='$1' and not deleted"; }
CLEAN="truncate journal_lines, journal_entries; delete from sales where company_id='$CO'; delete from purchases where company_id='$CO'; delete from products where company_id='$CO'; delete from product_lists where company_id='$CO'; delete from partners where company_id='$CO'; delete from tax_rates where company_id='$CO'; delete from accounting_locks; delete from doc_counters where company_id='$CO'; delete from cloud_docs where company_id='$CO'; update companies set status='active', trial_ends=null, features='{}', settings='{}' where id='$CO'"
$Q -c "$CLEAN" >/dev/null
for i in Rice Oil; do as $OWNER "select product_save('$CO','{\"name\":\"$i\",\"purchasePrice\":20,\"salePrice\":30}')" >/dev/null; done
A=$(val "select doc_id from products where company_id='$CO' and name='Rice'")
B=$(val "select doc_id from products where company_id='$CO' and name='Oil'")
SUP=$(as $OWNER "select partner_save('$CO','{\"type\":\"supplier\",\"name\":\"Karim\"}')->'partner'->>'id'")
$Q -c "insert into cloud_docs (company_id,coll,id,data,chg) values ('$CO','banks','bk1','{\"id\":\"bk1\",\"name\":\"AIB\",\"balance\":1000}',1)" >/dev/null

# 10 rice at 60 and 10 oil at 40 = 1000; discount 100; transport 50
R1=$(rid); BILL="{\"requestId\":\"$R1\",\"supplierId\":\"$SUP\",\"supplierInvoiceNo\":\"INV-77\",\"items\":[{\"itemId\":\"$A\",\"qty\":10,\"rate\":60,\"salePrice\":80},{\"itemId\":\"$B\",\"qty\":10,\"rate\":40}],\"discType\":\"flat\",\"discVal\":100,\"extra\":50,\"cash\":300,\"banks\":[{\"bankId\":\"bk1\",\"amount\":200}]}"
R=$(P "$BILL"); has "a purchase is saved" "$R" '"total": 950'
is "stock comes in" "$(inv $A stock)/$(inv $B stock)" "10/10"
is "landed cost has discount and transport" "$(inv $A cp)/$(inv $B cp)" "57/38"
is "stock account = engine value" "$(acc stock)" "950"
is "we paid cash and bank, we owe the rest" "$(acc cash)/$(acc bank)/$(acc payable)" "-300/-200/-450"
is "bank balance goes down" "$(val "select (data->>'balance')::float8 from cloud_docs where company_id='$CO' and id='bk1'")" "800"
is "new sale price on the item" "$(inv $A salePrice)" "80"
is "documents written" "$(n bills)/$(n cashbook)/$(n bank_transactions)/$(n stock_movements)" "1/1/1/2"
has "same request twice makes one bill" "$(P "$BILL")" '"repeat": true'
has "same supplier invoice refused" "$(P "${BILL/$R1/$(rid)}")" "already recorded"
is "a refused bill leaves nothing" "$(inv $A stock)/$(n bills)" "10/1"
ONE="\"supplierId\":\"$SUP\",\"items\":[{\"itemId\":\"$A\",\"qty\":1,\"rate\":10}]"
has "supplier is required" "$(P "{\"requestId\":\"$(rid)\",\"items\":[{\"itemId\":\"$A\",\"qty\":1,\"rate\":10}]}")" "select the supplier"
has "no price refused" "$(P "{\"requestId\":\"$(rid)\",\"supplierId\":\"$SUP\",\"items\":[{\"itemId\":\"$A\",\"qty\":1,\"rate\":0}]}")" "no purchase price"
has "unknown bank refused" "$(P "{\"requestId\":\"$(rid)\",$ONE,\"banks\":[{\"bankId\":\"x\",\"amount\":1}]}")" "bank does not exist"
has "staff without permission refused" "$(P "{\"requestId\":\"$(rid)\",$ONE}" $CASHIER)" "NOT_ALLOWED"
has "browser can not write purchases" "$(as $OWNER "update purchases set total=1")" "permission denied"
has "a purchased item can not be deleted" "$(as $OWNER "select product_delete('$CO',(select id from products where company_id='$CO' and doc_id='$A'))")" "can not be deleted"
TAX=$(as $OWNER "select tax_rate_save('$CO','{\"name\":\"GST\",\"rate\":10}')" | sed -E 's/.*"id": "([^"]+)".*/\1/')
$Q -c "update companies set settings=jsonb_build_object('taxEnabled',true,'defaultTaxRateId','$TAX') where id='$CO'" >/dev/null
R=$(P "{\"requestId\":\"$(rid)\",\"supplierId\":\"$SUP\",\"items\":[{\"itemId\":\"$A\",\"qty\":10,\"rate\":100}]}"); has "tax is added" "$R" '"total": 1100'
is "input tax is separate, not in cost" "$(acc tax_input)/$(acc stock)" "100/1950"
# then sell: cost comes from the landed lots
as $OWNER "select sale_create('$CO',jsonb_build_object('requestId','$(rid)','items',jsonb_build_array(jsonb_build_object('itemId','$B','qty',10,'rate',50)),'cash',550))" >/dev/null
is "selling uses the landed cost" "$(acc cogs)" "380"
is "trial balance is balanced" "$(as $OWNER "select trial_balance('$CO')->>'balanced'")" "true"
$Q -c "$CLEAN" >/dev/null
exit $F
