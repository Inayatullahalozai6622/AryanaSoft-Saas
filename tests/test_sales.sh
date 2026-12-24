#!/bin/bash
# Migration 0028: sale_create. Run after test_sale.sh.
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
S(){ as ${2:-$OWNER} "select sale_create('$CO', \$j\$$1\$j\$::jsonb)"; }
acc(){ val "select coalesce(sum(debit-credit),0)::float8 from journal_lines l join accounts a on a.id=l.account_id where l.company_id='$CO' and a.system_key='$1'"; }
stock(){ val "select (data->>'stock')::float8 from cloud_docs where company_id='$CO' and coll='inventory' and id='$1'"; }
n(){ val "select count(*) from cloud_docs where company_id='$CO' and coll='$1' and not deleted"; }
CLEAN="truncate journal_lines, journal_entries; delete from sales where company_id='$CO'; delete from products where company_id='$CO'; delete from product_lists where company_id='$CO'; delete from partners where company_id='$CO'; delete from tax_rates where company_id='$CO'; delete from accounting_locks; delete from doc_counters where company_id='$CO'; delete from cloud_docs where company_id='$CO'; update companies set status='active', trial_ends=null, features='{}', settings='{}' where id='$CO'"
$Q -c "$CLEAN" >/dev/null
as $OWNER "select product_save('$CO','{\"name\":\"Rice\",\"purchasePrice\":20,\"salePrice\":30,\"openingStock\":10}')" >/dev/null
A=$(val "select doc_id from products where company_id='$CO' and name='Rice'")
CUS=$(as $OWNER "select partner_save('$CO','{\"type\":\"customer\",\"name\":\"Ahmad\",\"phone\":\"0700\"}')->'partner'->>'id'")
$Q -c "insert into cloud_docs (company_id,coll,id,data,chg) values ('$CO','banks','bk1','{\"id\":\"bk1\",\"name\":\"AIB\"}',1)" >/dev/null

R1=$(rid); SALE="{\"requestId\":\"$R1\",\"customerId\":\"$CUS\",\"items\":[{\"itemId\":\"$A\",\"qty\":4,\"rate\":30}],\"discType\":\"flat\",\"discVal\":20,\"cash\":50,\"banks\":[{\"bankId\":\"bk1\",\"amount\":10}]}"
R=$(S "$SALE"); has "a credit sale is saved" "$R" '"total": 100'
is "stock goes down" "$(stock $A)" "6"
is "cash / bank / customer owes" "$(acc cash)/$(acc bank)/$(acc receivable)" "50/10/40"
is "sales, discount, cost" "$(acc sales)/$(acc sales_discount)/$(acc cogs)" "-120/20/80"
is "stock account = 200 opening - 80" "$(acc stock)" "120"
is "old documents written" "$(n bills)/$(n cashbook)/$(n bank_transactions)" "1/1/1"
is "the bill line has lots and cost" "$(val "select (data->'items'->0->>'cp')::float8 || '/' || jsonb_array_length(data->'items'->0->'lots') from cloud_docs where company_id='$CO' and coll='bills'")" "20/1"
has "the same request twice makes one bill" "$(S "$SALE")" '"repeat": true'
is "...and takes stock once" "$(stock $A)/$(n bills)" "6/1"

L="\"items\":[{\"itemId\":\"$A\",\"qty\":4,\"rate\":30},{\"itemId\":\"$A\",\"qty\":3,\"rate\":30}]"
has "negative stock is blocked (two lines added together)" "$(S "{\"requestId\":\"$(rid)\",\"customerId\":\"$CUS\",$L}")" "not enough stock"
is "a refused sale leaves nothing behind" "$(stock $A)/$(n bills)/$(val "select count(*) from journal_entries where company_id='$CO' and source_type='sale'")" "6/1/1"
ONE="\"items\":[{\"itemId\":\"$A\",\"qty\":1,\"rate\":30}]"
has "walk-in must pay in full" "$(S "{\"requestId\":\"$(rid)\",$ONE,\"cash\":10}")" "paid in full"
has "unknown bank refused" "$(S "{\"requestId\":\"$(rid)\",$ONE,\"banks\":[{\"bankId\":\"x\",\"amount\":30}]}")" "bank does not exist"
has "no price refused" "$(S "{\"requestId\":\"$(rid)\",\"items\":[{\"itemId\":\"$A\",\"qty\":1,\"rate\":0}]}")" "no sale price"
has "future date refused" "$(S "{\"requestId\":\"$(rid)\",\"date\":\"2999-01-01\",$ONE,\"cash\":30}")" "future"
has "staff without permission refused" "$(S "{\"requestId\":\"$(rid)\",$ONE,\"cash\":30}" $CASHIER)" "NOT_ALLOWED"
has "browser can not write sales" "$(as $OWNER "update sales set total=1")" "permission denied"

R=$(S "{\"requestId\":\"$(rid)\",$ONE,\"cash\":50,\"returnCash\":true}"); has "walk-in with change" "$R" '"total": 30'
is "cash keeps only the price" "$(acc cash)" "80"

TAX=$(as $OWNER "select tax_rate_save('$CO','{\"name\":\"GST\",\"rate\":10}')" | sed -E 's/.*"id": "([^"]+)".*/\1/')
$Q -c "update companies set settings=jsonb_build_object('taxEnabled',true,'pricesIncludeTax',false,'defaultTaxRateId','$TAX') where id='$CO'" >/dev/null
R=$(S "{\"requestId\":\"$(rid)\",$ONE,\"cash\":33}"); has "tax is added to the price" "$R" '"total": 33'
is "tax is owed to government" "$(acc tax_output)" "-3"
$Q -c "update companies set settings=settings || '{\"pricesIncludeTax\":true}' where id='$CO'" >/dev/null
R=$(S "{\"requestId\":\"$(rid)\",$ONE,\"cash\":30}"); has "tax inside the price" "$R" '"tax": 2.73'
is "trial balance is balanced" "$(as $OWNER "select trial_balance('$CO')->>'balanced'")" "true"
is "stock health: figures match the engine" "$(stock $A)" "3"
$Q -c "$CLEAN" >/dev/null
exit $F
