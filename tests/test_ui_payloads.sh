#!/bin/bash
# The payloads built by the screens' own functions (src/lib/partnerApi.ts) are sent to the real SQL commands. Needs: npx vitest (see tests/engine/run.sh). Run after test_sale.sh.
cd "$(dirname "$0")/.."
Q="psql -X -q -t -A -d aryana"
OWNER=11111111-1111-1111-1111-111111111111
CO=aaaaaaaa-0000-0000-0000-000000000001
F=0; pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }
has(){ [[ "$2" == *"$3"* ]] && pass "$1" || fail "$1 -> $2"; }
is(){ [[ "$2" == "$3" ]] && pass "$1" || fail "$1 -> got '$2', wanted '$3'"; }
val(){ $Q -c "$1" 2>&1; }
cmd(){ $Q -c "set role authenticated; set request.jwt.claim.sub='$OWNER'; select $1" 2>&1 | grep -v -e '^SET$'; }
J(){ python3 -c "import json,sys; d=json.load(open('/tmp/ui_payloads.json')); print(json.dumps(d['payloads']['$1']).replace('__AREA__','$AID').replace('__BOTH__','$BID'))"; }
d(){ val "select data->>'$3' from cloud_docs where company_id='$CO' and coll='$1' and id='$2' and not deleted"; }

$Q -c "update companies set status='active', trial_ends=null, features='{}' where id='$CO'; delete from accounting_locks; truncate journal_lines, journal_entries; delete from doc_counters where key='journal'; delete from partners where company_id='$CO'; delete from areas where company_id='$CO'; delete from cloud_docs where company_id='$CO' and coll in ('customers','suppliers','areas')" >/dev/null
PAYLOAD_OUT=/tmp/ui_payloads.json TZ=UTC npx vitest run tests/ui/payloads.test.ts --environment jsdom >/dev/null 2>&1
[ -s /tmp/ui_payloads.json ] && pass "the screens' payloads were built by the real functions" || { fail "no payload file (is vitest installed?)"; exit 1; }
is "the net opening of a both-party opened from the customer list is -200 (read from BOTH records)" "$(python3 -c "import json; print(json.load(open('/tmp/ui_payloads.json'))['net'])")" "-200"

AID=$(cmd "area_upsert('$CO','{\"region\":\"North\",\"area\":\"Market\"}'::jsonb)" | sed -E 's/.*"id": "([^"]+)".*/\1/')
R=$(cmd "partner_save('$CO', \$j\$$(J newCustomer)\$j\$::jsonb)"); has "a new customer from the customer form is saved" "$R" '"openingBalance": 500.50'
CID=$(echo "$R" | sed -E 's/.*"partner": \{"id": "([^"]+)".*/\1/')
has "...with the area" "$R" '"area": "Market"'
is "...and the old customers list shows it as the old screens expect" "$(d customers $CID name)/$(d customers $CID openingBalance)/$(d customers $CID creditLimit)/$(d customers $CID priceLevel)" "UI Customer/500.50/5000.00/wholesale"
R=$(cmd "partner_save('$CO', \$j\$$(J newSupplier)\$j\$::jsonb)"); SID=$(echo "$R" | sed -E 's/.*"partner": \{"id": "([^"]+)".*/\1/')
is "a new supplier with 300 in the credit box: we owe 300 (supplier opening +300)" "$(d suppliers $SID openingBalance)" "300.00"
R=$(cmd "partner_save('$CO', \$j\$$(J newBoth)\$j\$::jsonb)"); BID=$(echo "$R" | sed -E 's/.*"partner": \{"id": "([^"]+)".*/\1/')
is "a new party that is both, 200 in the credit box: supplier side carries 200, customer side 0" "$(d suppliers $BID openingBalance)/$(d customers $BID openingBalance)" "200.00/0"
R=$(cmd "partner_save('$CO', \$j\$$(J bothEditedFromCustomerForm)\$j\$::jsonb)")
has "the same party edited from the CUSTOMER form is saved" "$R" '"creditLimit": 900.00'
is "...and the supplier-side opening balance was NOT lost" "$(d suppliers $BID openingBalance)/$(d customers $BID openingBalance)" "200.00/0"
R=$(cmd "partner_save('$CO', \$j\$$(J bothEditedFromSupplierForm)\$j\$::jsonb)")
has "edited from the SUPPLIER form: renamed on both lists" "$(d customers $BID name)/$(d suppliers $BID name)" "UI Both Renamed/UI Both Renamed"
is "...the credit limit set on the customer form is untouched (the supplier form does not send it)" "$(d customers $BID creditLimit)" "900.00"
is "...still 200 on the supplier side" "$(d suppliers $BID openingBalance)" "200.00"
R=$(cmd "partner_save('$CO', \$j\$$(J quickAddCustomer)\$j\$::jsonb)"); has "a customer quick-added inside the sale bill is saved" "$R" '"name": "Walk In"'
$Q -c "select journal_post('$CO', \$j\$[]\$j\$::jsonb)" >/dev/null 2>&1
$Q -c "select journal_post('$CO', \$j\${\"date\":\"2026-12-10\",\"lines\":[{\"account\":\"receivable\",\"debit\":50,\"party\":\"$BID\"},{\"account\":\"sales\",\"credit\":50}]}\$j\$::jsonb)" >/dev/null
R=$(cmd "partner_save('$CO', \$j\$$(J editWithoutOpeningBox)\$j\$::jsonb)")
has "a party with transactions: the form hides the opening box and the save goes through" "$R" '"name": "UI Both Renamed"'
is "...and its opening balance is unchanged (the box was hidden, nothing was sent)" "$(val "select opening_balance from partners where id='$BID'")" "-200.00"
is "every entry of the books balances" "$(val "select count(*) from (select entry_id from journal_lines group by entry_id having sum(debit)<>sum(credit)) x")" "0"
[ $F = 0 ] && exit 0 || exit 1
