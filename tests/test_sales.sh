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
$Q -c "update memberships set perms=test_perms() where user_id='$CASHIER'" >/dev/null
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
# ---------- 0029: bank balance, edit, cancel, credit limit
$Q -c "$CLEAN" >/dev/null
as $OWNER "select product_save('$CO','{\"name\":\"Rice\",\"purchasePrice\":20,\"salePrice\":30,\"openingStock\":10}')" >/dev/null
A=$(val "select doc_id from products where company_id='$CO' and name='Rice'")
CUS=$(as $OWNER "select partner_save('$CO','{\"type\":\"customer\",\"name\":\"Ahmad\",\"creditLimit\":100}')->'partner'->>'id'")
$Q -c "insert into cloud_docs (company_id,coll,id,data,chg) values ('$CO','banks','bk1','{\"id\":\"bk1\",\"name\":\"AIB\",\"balance\":0}',1)" >/dev/null
bal(){ val "select (data->>'balance')::float8 from cloud_docs where company_id='$CO' and coll='banks' and id='bk1'"; }
B(){ echo "\"customerId\":\"$CUS\",\"items\":[{\"itemId\":\"$A\",\"qty\":$1,\"rate\":30}],\"cash\":$2,\"banks\":[{\"bankId\":\"bk1\",\"amount\":$3}]"; }
R=$(S "{\"requestId\":\"$(rid)\",$(B 4 10 20)}"); ID=$(echo "$R" | sed -E 's/.*"id": "([0-9a-f-]{36})", "no".*/\1/')
is "bank balance follows a sale" "$(bal)" "20"
U(){ as ${2:-$OWNER} "select sale_update('$CO','$ID', \$j\$$1\$j\$::jsonb)"; }
is "the screen can ask the bill version" "$(as $OWNER "select bill_version('$CO','$ID')")" "1"
has "edit needs a reason" "$(U "{\"version\":1,$(B 2 10 20)}")" "reason"
R=$(U "{\"version\":1,\"reason\":\"wrong qty\",$(B 2 10 5)}"); has "a bill is edited, same number" "$R" '"no": "INV-0001"'
is "stock, bank, cash after edit" "$(stock $A)/$(bal)/$(acc cash)" "8/5/10"
is "books hold only the new figures" "$(acc sales)/$(acc receivable)/$(acc cogs)" "-60/45/40"
is "documents are not doubled" "$(n bills)/$(n cashbook)/$(n bank_transactions)/$(n stock_movements)" "1/1/1/2"
is "the old version is kept" "$(val "select bill->>'netTotal' from sale_versions where sale_id='$ID' and version=1")" "120.00"
has "an old version number is refused" "$(U "{\"version\":1,\"reason\":\"again\",$(B 1 0 0)}")" "CONFLICT"
has "edit can not take more than stock" "$(U "{\"version\":2,\"reason\":\"more\",$(B 11 0 0)}")" "not enough stock"
is "...and nothing changed" "$(stock $A)/$(bal)" "8/5"
has "staff without permission can not edit" "$(U "{\"version\":2,\"reason\":\"xxx\",$(B 1 0 0)}" $CASHIER)" "NOT_ALLOWED"

# credit limit 100, already owes 45
has "warn mode saves and warns" "$(S "{\"requestId\":\"$(rid)\",$(B 3 0 0)}")" "Credit limit exceeded"
$Q -c "update companies set settings='{\"billOpts\":{\"creditLimitMode\":\"block\"}}' where id='$CO'" >/dev/null
has "block mode refuses" "$(S "{\"requestId\":\"$(rid)\",$(B 1 0 0)}")" "CREDIT:"
has "block mode allows a fully paid bill" "$(S "{\"requestId\":\"$(rid)\",$(B 1 30 0)}")" '"total": 30'
has "block mode allows an edit that lowers the debt" "$(U "{\"version\":2,\"reason\":\"paid more\",$(B 2 50 5)}")" '"version": 3'
$Q -c "update companies set settings='{\"billOpts\":{\"creditLimitMode\":\"off\"}}' where id='$CO'" >/dev/null
has "off mode: no warning" "$(S "{\"requestId\":\"$(rid)\",$(B 1 0 0)}")" '"warning": ""'

before=$(stock $A)
C(){ as ${2:-$OWNER} "select sale_cancel('$CO','$ID',$1,'customer refused')"; }
# the old browser path can not change a server bill
commit(){ as $OWNER "select cloud_commit('$CO', gen_random_uuid(), '$1'::jsonb)"; }
has "browser can not delete a server bill" "$(commit "[{\"op\":\"del\",\"coll\":\"bills\",\"id\":\"$ID\",\"base\":$(val "select rev from cloud_docs where company_id='$CO' and coll='bills' and id='$ID'")}]")" "SERVER_BILL"
has "nor change it directly" "$(val "update cloud_docs set data=data || '{\"netTotal\":1}' where company_id='$CO' and coll='bills' and id='$ID'")" "SERVER_BILL"

has "staff without permission can not cancel" "$(C 3 $CASHIER)" "NOT_ALLOWED"
has "a bill is cancelled" "$(C 3)" "cancelled"
is "stock comes back" "$(stock $A)" "$((before+2))"
is "bank money is taken out" "$(bal)" "0"
is "moved to cancelled bills" "$(val "select count(*) from cloud_docs where company_id='$CO' and id='$ID' and not deleted and coll='cancelled_bills'")" "1"
is "the sale row stays with its number" "$(val "select no||'/'||status from sales where id='$ID'")" "INV-0001/cancelled"
is "journal entries of the bill net to zero" "$(val "select coalesce(sum(debit-credit),0)::float8 from journal_lines l join journal_entries e on e.id=l.entry_id join accounts a on a.id=l.account_id where e.source_id='$ID' and a.system_key='sales'")" "0"
has "a cancelled bill can not be cancelled again" "$(C 4)" "already cancelled"
has "a sold item can not be deleted" "$(as $OWNER "select product_delete('$CO',(select id from products where company_id='$CO' and doc_id='$A'))")" "can not be deleted"
OLD=$(S "{\"requestId\":\"$(rid)\",\"date\":\"2026-01-05\",$(B 1 30 0)}" | sed -E 's/.*"id": "([0-9a-f-]{36})", "no".*/\1/')
has "an older bill is not cancelled (same day only)" "$(as $OWNER "select sale_cancel('$CO','$OLD',1,'late')")" "only on the day"
$Q -c "insert into accounting_locks(company_id,locked_through,locked_by) values ('$CO','2026-01-31','00000000-0000-0000-0000-000000000000') on conflict (company_id) do update set locked_through=excluded.locked_through" >/dev/null
has "a locked period refuses edit" "$(as $OWNER "select sale_update('$CO','$OLD', \$j\${\"version\":1,\"reason\":\"late fix\",$(B 1 30 0)}\$j\$::jsonb)")" "locked"
has "a locked period refuses a new bill" "$(S "{\"requestId\":\"$(rid)\",\"date\":\"2026-01-06\",$(B 1 30 0)}")" "locked"
$Q -c "delete from accounting_locks where company_id='$CO'" >/dev/null
is "trial balance is balanced after all" "$(as $OWNER "select trial_balance('$CO')->>'balanced'")" "true"
$Q -c "$CLEAN" >/dev/null
exit $F
