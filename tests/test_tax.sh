#!/bin/bash
# Migration 0021: tax rates, the two tax accounts, the tax arithmetic, the tax summary, and the tax / currency company options.
# Run after test_sale.sh (shops and users) and after test_accounting.sh / test_partners.sh.
Q="psql -X -q -t -A -d aryana"
OWNER=11111111-1111-1111-1111-111111111111
CASHIER=22222222-2222-2222-2222-222222222222
OTHER=33333333-3333-3333-3333-333333333333
CO=aaaaaaaa-0000-0000-0000-000000000001
CO2=bbbbbbbb-0000-0000-0000-000000000002
F=0; pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }
has(){ [[ "$2" == *"$3"* ]] && pass "$1" || fail "$1 -> $2"; }
is(){ [[ "$2" == "$3" ]] && pass "$1" || fail "$1 -> got '$2', wanted '$3'"; }
val(){ $Q -c "$1" 2>&1; }
as(){ $Q -c "set role $1; set request.jwt.claim.sub='$2'; $3" 2>&1 | grep -v -e '^SET$' -e '^CONTEXT'; }
TR(){ as authenticated $OWNER "select tax_rate_save('$CO', \$j\$$1\$j\$::jsonb)"; }
SET(){ as authenticated $OWNER "select save_company_settings('$CO', \$j\$$1\$j\$::jsonb)"; }
rid(){ echo "$1" | sed -E 's/.*"taxRate": \{"id": "([^"]+)".*/\1/'; }
calc(){ val "select tax_calc($1)"; }
post(){ $Q -c "select journal_post('$CO', \$j\$$1\$j\$::jsonb)" 2>&1; }
LONG=$(printf 'x%.0s' $(seq 1 41))

# ---------- start clean
$Q -c "update companies set status='active', trial_ends=null, features='{}', settings = settings - 'taxEnabled' - 'taxName' - 'pricesIncludeTax' - 'defaultTaxRateId' - 'currencyPosition' where id in ('$CO','$CO2'); delete from accounting_locks; truncate journal_lines, journal_entries; delete from doc_counters where key='journal'; delete from tax_rates where company_id in ('$CO','$CO2'); delete from cloud_docs where id like 'ttest-%'; delete from audit_log where action like 'tax.%'" >/dev/null

# ---------- the two tax accounts
is "every shop has the output tax account (2100)" "$(val "select code||':'||type from accounts where company_id='$CO' and system_key='tax_output'")" "2100:liability"
is "...and the input tax account (1600)" "$(val "select code||':'||type from accounts where company_id='$CO2' and system_key='tax_input'")" "1600:asset"
is "the chart has 22 accounts and no account was lost" "$(val "select count(*) from accounts where company_id='$CO'")" "22"

# ---------- tax rates
R=$(TR '{"name":"GST 17%","rate":17}'); G17=$(rid "$R")
has "the Owner can add a tax rate" "$R" '"rate": 17.0000'
has "...with its name and active flag" "$R" '"isActive": true'
R=$(TR '{"name":"VAT 5%","rate":5.5}'); V5=$(rid "$R"); has "a rate may have up to 4 decimals" "$(TR '{"name":"Odd","rate":12.3456}')" '"rate": 12.3456'
has "a zero rate (zero-rated / exempt) is allowed" "$(TR '{"name":"Exempt","rate":0}')" '"rate": 0.0000'
has "a name is required" "$(TR '{"name":"  ","rate":5}')" "name is required"
has "a too long name is refused" "$(TR '{"name":"'$LONG'","rate":5}')" "too long"
has "a rate that is not a number is refused" "$(TR '{"name":"Bad","rate":"abc"}')" "not a number"
has "a missing rate is refused" "$(TR '{"name":"Bad"}')" "rate is required"
has "a negative rate is refused" "$(TR '{"name":"Bad","rate":-1}')" "between 0 and 100"
has "a rate over 100 is refused" "$(TR '{"name":"Bad","rate":100.0001}')" "between 0 and 100"
has "5 decimals are refused" "$(TR '{"name":"Bad","rate":1.23456}')" "4 decimal"
has "NaN is refused" "$(TR '{"name":"Bad","rate":"NaN"}')" "required"
has "the same name is refused (capitals and spaces ignored)" "$(TR '{"name":" gst  17% ","rate":17}')" "already exists"
has "a bad id is refused" "$(TR '{"id":"zzz","name":"X","rate":1}')" "id is not valid"
has "an id that does not exist is refused" "$(TR '{"id":"'$(cat /proc/sys/kernel/random/uuid)'","name":"X","rate":1}')" "no longer exists"
has "isActive must be true or false" "$(TR '{"id":"'$G17'","isActive":"maybe"}')" "true or false"
has "a rate can be edited (only what is sent changes)" "$(TR '{"id":"'$G17'","rate":18}')" '"name": "GST 17%"'
has "...the new rate is saved" "$(val "select rate from tax_rates where id='$G17'")" "18.0000"
TR '{"id":"'$G17'","rate":17}' >/dev/null
has "the audit log keeps the old value of an edit" "$(val "select detail->'was'->>'rate' from audit_log where action='tax.rate.edit' order by id desc limit 1")" "18.0000"
has "a cashier can not add a rate" "$(as authenticated $CASHIER "select tax_rate_save('$CO','{\"name\":\"By Cashier\",\"rate\":1}'::jsonb)")" "only the Owner"
has "another shop's owner can not edit our rate" "$(as authenticated $OTHER "select tax_rate_save('$CO','{\"id\":\"$G17\",\"rate\":1}'::jsonb)")" "not a member"
has "...nor through his own shop" "$(as authenticated $OTHER "select tax_rate_save('$CO2','{\"id\":\"$G17\",\"rate\":1}'::jsonb)")" "no longer exists"
has "another shop may use the same name" "$(as authenticated $OTHER "select tax_rate_save('$CO2','{\"name\":\"GST 17%\",\"rate\":17}'::jsonb)")" '"rate": 17.0000'
has "a suspended company can not change rates" "$($Q -c "update companies set status='suspended' where id='$CO'" >/dev/null; TR '{"name":"S","rate":1}')" "COMPANY_SUSPENDED"
$Q -c "update companies set status='active' where id='$CO'" >/dev/null
has "any member can read the list" "$(as authenticated $CASHIER "select tax_rate_list('$CO')")" '"name": "GST 17%"'
is "...4 rates in the list" "$(as authenticated $CASHIER "select jsonb_array_length(tax_rate_list('$CO')->'taxRates')")" "4"
has "another shop's owner can not read our list" "$(as authenticated $OTHER "select tax_rate_list('$CO')")" "not a member"
TR '{"id":"'$V5'","isActive":false}' >/dev/null
is "an inactive rate goes to the end of the list" "$(as authenticated $OWNER "select tax_rate_list('$CO')->'taxRates'->3->>'name'")" "VAT 5%"

# ---------- company options: tax and currency display
has "tax can be switched on" "$(SET '{"taxEnabled":true}')" '"taxEnabled": true'
has "...only on or off is accepted" "$(SET '{"taxEnabled":"yes"}')" "on or off"
has "prices-include-tax is on / off" "$(SET '{"pricesIncludeTax":true}')" '"pricesIncludeTax": true'
has "...and refuses text" "$(SET '{"pricesIncludeTax":1}')" "on or off"
has "the tax name is saved without spaces around it" "$(SET '{"taxName":"  GST  "}')" '"taxName": "GST"'
has "an empty tax name is refused" "$(SET '{"taxName":"  "}')" "1 to 20"
has "a tax name over 20 characters is refused" "$(SET '{"taxName":"123456789012345678901"}')" "1 to 20"
has "the currency symbol can be \$" "$(SET '{"currency":"$"}')" '"currency": "$"'
has "...or a code like PKR" "$(SET '{"currency":"PKR"}')" '"currency": "PKR"'
has "...or AFN" "$(SET '{"currency":"AFN"}')" '"currency": "AFN"'
has "a currency over 12 characters is refused" "$(SET '{"currency":"1234567890123"}')" "1 to 12"
has "the currency can go after the amount" "$(SET '{"currencyPosition":"after"}')" '"currencyPosition": "after"'
has "...or before it" "$(SET '{"currencyPosition":"before"}')" '"currencyPosition": "before"'
has "...nothing else" "$(SET '{"currencyPosition":"middle"}')" "before or after"
has "a default tax rate must be an active rate of this shop" "$(SET '{"defaultTaxRateId":"'$G17'"}')" '"defaultTaxRateId"'
has "...an inactive one is refused" "$(SET '{"defaultTaxRateId":"'$V5'"}')" "not active"
has "...one that does not exist is refused" "$(SET '{"defaultTaxRateId":"'$(cat /proc/sys/kernel/random/uuid)'"}')" "does not exist"
has "...another shop's rate is refused" "$(SET '{"defaultTaxRateId":"'$(val "select id from tax_rates where company_id='$CO2' limit 1")'"}')" "does not exist"
has "...text that is not an id is refused" "$(SET '{"defaultTaxRateId":"nope"}')" "does not exist"
has "a cashier can not change these options" "$(as authenticated $CASHIER "select save_company_settings('$CO','{\"taxEnabled\":false}'::jsonb)")" "only the Owner"
has "the default rate can not be deactivated" "$(TR '{"id":"'$G17'","isActive":false}')" "default tax rate"
has "...nor deleted" "$(as authenticated $OWNER "select tax_rate_remove('$CO','$G17')")" "in use"
has "the default can be cleared (null)" "$(SET '{"defaultTaxRateId":null}')" '"settings"'
is "...it is really gone" "$(val "select settings ? 'defaultTaxRateId' from companies where id='$CO'")" "f"
is "an option written before this step (company name) still works" "$(SET '{"name":"Shop A"}' | grep -c '"name": "Shop A"')" "1"
is "the changes are in the audit log" "$([[ "$(val "select count(*) from audit_log where action='settings.update' and company_id='$CO'")" -ge 10 ]] && echo yes)" "yes"

# ---------- deleting a rate
OLD=$(rid "$(TR '{"name":"Old rate","rate":3}')")
$Q -c "insert into cloud_docs(company_id,coll,id,data,chg) values ('$CO','inventory','ttest-item','{\"id\":\"ttest-item\",\"taxRateId\":\"$OLD\"}'::jsonb, 999999)" >/dev/null
has "a rate named by an item or bill can not be deleted" "$(as authenticated $OWNER "select tax_rate_remove('$CO','$OLD')")" "in use"
$Q -c "delete from cloud_docs where id='ttest-item'" >/dev/null
has "a rate nobody uses can be deleted" "$(as authenticated $OWNER "select tax_rate_remove('$CO','$OLD')")" '"deleted"'
has "a cashier can not delete a rate" "$(as authenticated $CASHIER "select tax_rate_remove('$CO','$G17')")" "only the Owner"
has "a rate that is already gone is refused" "$(as authenticated $OWNER "select tax_rate_remove('$CO','$OLD')")" "no longer exists"

# ---------- the tax arithmetic (the ONE rule)
is "exclusive: 100 at 17% = 17.00 tax, 117.00 total" "$(calc "100, 17")" '{"net": 100, "tax": 17.00, "gross": 117.00}'
is "inclusive: 117 at 17% = 17.00 tax, 100.00 net" "$(calc "117, 17, true")" '{"net": 100.00, "tax": 17.00, "gross": 117}'
is "half a paisa rounds up: 0.05 at 10% = 0.01" "$(val "select tax_calc(0.05, 10)->>'tax'")" "0.01"
is "99.99 at 5% = 4.9995 rounds to 5.00" "$(val "select tax_calc(99.99, 5)->>'tax'")" "5.00"
is "inclusive 0.05 at 10% = 0.0045.. rounds to 0.00" "$(val "select tax_calc(0.05, 10, true)->>'tax'")" "0.00"
is "a zero rate has no tax" "$(val "select tax_calc(123.45, 0)->>'tax'")" "0.00"
is "100% inclusive: half is tax" "$(val "select tax_calc(10, 100, true)->>'tax'")" "5.00"
is "a rate with 4 decimals: 1000 at 12.3456% = 123.46" "$(val "select tax_calc(1000, 12.3456)->>'tax'")" "123.46"
is "net + tax is always the total (1000 random cases)" "$(val "select count(*) from (select a, r, tax_calc(a, r, i) c from (select round((random()*100000)::numeric, 2) a, round((random()*100)::numeric, 4) r, random() < 0.5 i from generate_series(1, 1000)) s) t where (c->>'net')::numeric + (c->>'tax')::numeric <> (c->>'gross')::numeric")" "0"
is "inclusive then exclusive on the net gives back the total (1000 random cases)" "$(val "select count(*) from (select a, r, tax_calc(a, r, true) c from (select round((random()*100000)::numeric, 2) a, round((random()*30)::numeric, 2) r from generate_series(1, 1000)) s) t where (c->>'net')::numeric + (c->>'tax')::numeric <> a")" "0"
has "a negative amount is refused" "$(calc "-1, 5")" "can not be negative"
has "3 decimals in the amount are refused" "$(calc "1.005, 5")" "2 decimal"
has "a rate over 100 is refused" "$(calc "10, 101")" "0 to 100"
has "a rate with 5 decimals is refused" "$(calc "10, 1.23456")" "0 to 100"
has "a missing rate is refused" "$(calc "10, null")" "required"
has "the browser can not call it (the arithmetic lives in the server commands and in src/lib/tax.ts)" "$(as authenticated $OWNER "select tax_calc(1,1)")" "permission denied"

# ---------- the tax summary, from the books
post '{"date":"2026-12-10","source_type":"sale","lines":[{"account":"receivable","debit":117,"party":"p1"},{"account":"sales","credit":100},{"account":"tax_output","credit":17}]}' >/dev/null
post '{"date":"2026-12-11","source_type":"purchase","lines":[{"account":"stock","debit":50},{"account":"tax_input","debit":8.50},{"account":"payable","credit":58.50,"party":"p2"}]}' >/dev/null
SUM=$(as authenticated $OWNER "select tax_summary('$CO')")
has "output tax is what was charged on sales" "$SUM" '"outputTax": 17.00'
has "input tax is what was paid on purchases" "$SUM" '"inputTax": 8.50'
has "payable = output - input" "$SUM" '"payable": 8.50'
is "a period only counts its own entries" "$(as authenticated $OWNER "select tax_summary('$CO','2026-12-11','2026-12-31')->>'payable'")" "-8.50"
is "...(only the purchase is in it: a refund is due)" "$(as authenticated $OWNER "select tax_summary('$CO','2026-12-11','2026-12-31')->>'outputTax'")" "0"
is "...and before any entry it is nothing" "$(as authenticated $OWNER "select tax_summary('$CO',null,'2026-12-01')->>'payable'")" "0"
$Q -c "select journal_reverse('$CO', (select id from journal_entries where company_id='$CO' and entry_no=1))" >/dev/null
is "a reversed sale takes its tax back" "$(as authenticated $OWNER "select tax_summary('$CO')->>'outputTax'")" "0.00"
has "a cashier can not see the tax summary" "$(as authenticated $CASHIER "select tax_summary('$CO')")" "can not see the tax summary"
has "another shop's owner can not" "$(as authenticated $OTHER "select tax_summary('$CO')")" "not a member"
has "no login, no summary" "$(as anon "" "select tax_summary('$CO')")" "permission denied"

# ---------- who can touch what
has "the browser can not write tax rates directly" "$(as authenticated $OWNER "insert into tax_rates(company_id,name,rate) values ('$CO','Hack',1)")" "permission denied"
has "...nor change one" "$(as authenticated $OWNER "update tax_rates set rate=1 where id='$G17'")" "permission denied"
is "the other shop's owner sees none of our rates" "$(as authenticated $OTHER "select count(*) from tax_rates where company_id='$CO'")" "0"
has "an anonymous visitor can not save a rate" "$(as anon "" "select tax_rate_save('$CO','{\"name\":\"x\",\"rate\":1}'::jsonb)")" "permission denied"
is "every journal entry still balances" "$(val "select count(*) from (select entry_id from journal_lines group by entry_id having sum(debit)<>sum(credit)) x")" "0"
$Q -c "insert into companies(id,name,status) values ('cccccccc-0000-0000-0000-000000000008','Shop T','active'); insert into tax_rates(company_id,name,rate) values ('cccccccc-0000-0000-0000-000000000008','T',1); delete from companies where id='cccccccc-0000-0000-0000-000000000008'" >/dev/null 2>&1
is "deleting a company clears its tax rates" "$(val "select count(*) from tax_rates where company_id='cccccccc-0000-0000-0000-000000000008'")" "0"

[ $F = 0 ] && exit 0 || exit 1
