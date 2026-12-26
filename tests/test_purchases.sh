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
R=$(P "$BILL"); has "a purchase is saved" "$R" '"total": 900'
is "stock comes in" "$(inv $A stock)/$(inv $B stock)" "10/10"
is "landed cost has discount and transport" "$(inv $A cp)/$(inv $B cp)" "57/38"
is "stock account = engine value" "$(acc stock)" "950"
is "we paid cash and bank, we owe the rest" "$(acc cash)/$(acc bank)/$(acc payable)" "-350/-200/-400"
is "bank balance goes down" "$(val "select (data->>'balance')::float8 from cloud_docs where company_id='$CO' and id='bk1'")" "800"
is "new sale price on the item" "$(inv $A salePrice)" "80"
is "documents written (transport has its own cash line)" "$(n bills)/$(n cashbook)/$(n bank_transactions)/$(n stock_movements)" "1/2/1/2"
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
# ---------- 0032: edit and cancel
$Q -c "$CLEAN" >/dev/null
for i in Rice Oil; do as $OWNER "select product_save('$CO','{\"name\":\"$i\",\"purchasePrice\":20,\"salePrice\":30}')" >/dev/null; done
A=$(val "select doc_id from products where company_id='$CO' and name='Rice'")
B=$(val "select doc_id from products where company_id='$CO' and name='Oil'")
SUP=$(as $OWNER "select partner_save('$CO','{\"type\":\"supplier\",\"name\":\"Karim\"}')->'partner'->>'id'")
$Q -c "insert into cloud_docs (company_id,coll,id,data,chg) values ('$CO','banks','bk1','{\"id\":\"bk1\",\"name\":\"AIB\",\"balance\":1000}',1)" >/dev/null
bal(){ val "select (data->>'balance')::float8 from cloud_docs where company_id='$CO' and id='bk1'"; }
ln(){ echo "{\"itemId\":\"$1\",\"qty\":$2,\"rate\":$3}"; }
BD(){ echo "\"supplierId\":\"$SUP\",\"items\":[$1],\"cash\":$2,\"banks\":[{\"bankId\":\"bk1\",\"amount\":$3}]"; }
ID=$(P "{\"requestId\":\"$(rid)\",$(BD "$(ln $A 10 100),$(ln $B 5 10)" 100 200)}" | sed -E 's/.*"id": "([0-9a-f-]{36})", "no".*/\1/')
U(){ as ${2:-$OWNER} "select purchase_update('$CO','$ID', \$j\$$1\$j\$::jsonb)"; }
is "the screen can ask the bill version" "$(as $OWNER "select bill_version('$CO','$ID')")" "1"
has "edit needs a reason" "$(U "{\"version\":1,$(BD "$(ln $A 8 100)" 0 0)}")" "reason"
R=$(U "{\"version\":1,\"reason\":\"wrong qty\",$(BD "$(ln $A 8 90)" 50 100)}"); has "an unused purchase is edited freely" "$R" '"total": 720'
is "stock, cost, removed item" "$(inv $A stock)/$(inv $A cp)/$(inv $B stock)" "8/90/0"
is "money and books hold only the new figures" "$(bal)/$(acc cash)/$(acc payable)/$(acc stock)" "900/-50/-570/720"
is "documents are not doubled" "$(n bills)/$(n cashbook)/$(n bank_transactions)/$(n stock_movements)" "1/1/1/1"
is "old version is kept" "$(val "select bill->>'netTotal' from purchase_versions where purchase_id='$ID'")" "1050.00"
has "an old version number is refused" "$(U "{\"version\":1,\"reason\":\"again\",$(BD "$(ln $A 8 90)" 0 0)}")" "CONFLICT"
commit(){ as $OWNER "select cloud_commit('$CO', gen_random_uuid(), '$1'::jsonb)"; }
has "the old browser path can not delete a server purchase" "$(commit "[{\"op\":\"del\",\"coll\":\"bills\",\"id\":\"$ID\",\"base\":$(val "select rev from cloud_docs where company_id='$CO' and coll='bills' and id='$ID'")}]")" "SERVER_BILL"

SID=$(as $OWNER "select sale_create('$CO',jsonb_build_object('requestId','$(rid)','items',jsonb_build_array(jsonb_build_object('itemId','$A','qty',3,'rate',150)),'cash',450))->>'id'")
has "used goods: quantity can not go below what is sold" "$(U "{\"version\":2,\"reason\":\"less\",$(BD "$(ln $A 2 90)" 0 0)}")" "would be short"
has "used goods: price can not change" "$(U "{\"version\":2,\"reason\":\"price\",$(BD "$(ln $A 8 95)" 0 0)}")" "USED:"
has "used goods: item can not be removed" "$(U "{\"version\":2,\"reason\":\"swap\",$(BD "$(ln $B 8 90)" 0 0)}")" "USED:"
has "used goods: bill can not be cancelled" "$(as $OWNER "select purchase_cancel('$CO','$ID',2,'mistake')")" "USED:"
is "...and nothing changed" "$(inv $A stock)/$(bal)/$(acc stock)" "5/900/450"
has "used goods: payment can still be corrected" "$(U "{\"version\":2,\"reason\":\"paid cash\",$(BD "$(ln $A 8 90)" 70 0)}")" '"version": 3'
is "...cost of the sale stays" "$(acc cogs)/$(bal)/$(inv $A stock)" "270/1000/5"
has "staff without permission can not cancel" "$(as $CASHIER "select purchase_cancel('$CO','$ID',3,'xxx')")" "NOT_ALLOWED"
as $OWNER "select sale_cancel('$CO','$SID',1,'test')" >/dev/null
# transport paid from a bank
T=$(P "{\"requestId\":\"$(rid)\",\"supplierId\":\"$SUP\",\"items\":[$(ln $B 2 10)],\"extra\":30,\"freightBankId\":\"bk1\"}")
has "supplier is owed only for the goods" "$T" '"total": 20'
is "...the bank paid the transport" "$(bal)" "970"
TID=$(echo "$T" | sed -E 's/.*"id": "([0-9a-f-]{36})", "no".*/\1/')
as $OWNER "select purchase_cancel('$CO','$TID',1,'wrong entry')" >/dev/null
is "cancel brings the transport money back" "$(bal)" "1000"
has "after the sale is cancelled the purchase can be cancelled" "$(as $OWNER "select purchase_cancel('$CO','$ID',3,'mistake')")" "cancelled"
is "stock, money, books are back" "$(inv $A stock)/$(bal)/$(acc cash)/$(acc payable)/$(acc stock)" "0/1000/0/0/0"
is "moved to cancelled bills" "$(val "select count(*) from cloud_docs where company_id='$CO' and id='$ID' and not deleted and coll='cancelled_bills'")" "1"
has "a cancelled bill stays cancelled" "$(as $OWNER "select purchase_cancel('$CO','$ID',4,'again')")" "already cancelled"
is "trial balance is balanced after all" "$(as $OWNER "select trial_balance('$CO')->>'balanced'")" "true"
$Q -c "$CLEAN" >/dev/null
exit $F
