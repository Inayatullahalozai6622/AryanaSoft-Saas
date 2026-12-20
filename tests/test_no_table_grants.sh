#!/bin/bash
# The browser role (authenticated) has NO direct rights on the new tables on Supabase. Every command the browser calls must still work, because the
# commands run with the rights of their owner. This test takes every table right away from authenticated, runs the commands, and gives the rights back.
# Run after test_sale.sh, test_accounting.sh, test_partners.sh and test_tax.sh (migrations 0017 - 0022).
Q="psql -X -q -t -A -d aryana"
OWNER=11111111-1111-1111-1111-111111111111
CASHIER=22222222-2222-2222-2222-222222222222
CO=aaaaaaaa-0000-0000-0000-000000000001
F=0; pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }
has(){ [[ "$2" == *"$3"* ]] && pass "$1" || fail "$1 -> $2"; }
not(){ [[ "$2" != *"permission denied"* ]] && pass "$1" || fail "$1 -> $2"; }
as(){ $Q -c "set role authenticated; set request.jwt.claim.sub='$1'; $2" 2>&1 | grep -v -e '^SET$' -e '^CONTEXT'; }
O(){ as $OWNER "$1"; }
pid(){ echo "$1" | sed -E 's/.*"partner": \{"id": "([^"]+)".*/\1/'; }
T="journal_lines, journal_entries, accounts, accounting_locks, partners, tax_rates, areas"
restore(){ $Q -c "grant select, references, trigger on $T to authenticated" >/dev/null 2>&1; }
trap restore EXIT

$Q -c "update companies set status='active', trial_ends=null, features='{}' where id='$CO'; delete from accounting_locks; truncate journal_lines, journal_entries; delete from doc_counters where key='journal'; delete from partners where company_id='$CO'; delete from areas where company_id='$CO'; delete from tax_rates where company_id='$CO'" >/dev/null
$Q -c "revoke all on $T from authenticated, anon" >/dev/null
has "the browser role really has no right on the tables (a direct read is refused)" "$(O "select count(*) from journal_lines")" "permission denied"

# ---------- the case that failed: a party saved WITH an opening balance
R=$(O "select partner_save('$CO','{\"type\":\"customer\",\"name\":\"Grant One\",\"openingBalance\":500}'::jsonb)"); P1=$(pid "$R")
has "a customer with an opening balance is saved" "$R" '"openingBalance": 500.00'
has "a supplier we owe money is saved" "$(O "select partner_save('$CO','{\"type\":\"supplier\",\"name\":\"Grant Two\",\"openingBalance\":-300}'::jsonb)")" '"openingBalance": -300.00'
R=$(O "select partner_save('$CO','{\"type\":\"both\",\"name\":\"Grant Both\",\"openingBalance\":-200}'::jsonb)"); P3=$(pid "$R"); has "a party that is both is saved" "$R" '"type": "both"'
has "the opening balance can be changed (the old entry is reversed, a new one posted)" "$(O "select partner_save('$CO','{\"id\":\"$P1\",\"openingBalance\":700}'::jsonb)")" '"openingBalance": 700.00'
has "...and set to zero" "$(O "select partner_save('$CO','{\"id\":\"$P1\",\"openingBalance\":0}'::jsonb)")" '"openingBalance": 0.00'
has "the party's balance can be read" "$(O "select partner_balance('$CO','$P3')")" '"net": -200.00'
has "the party's statement can be read" "$(O "select partner_statement('$CO','$P3')")" '"closing": -200.00'
has "the trial balance can be read" "$(O "select trial_balance('$CO')")" '"balanced": true'
has "a cashier (any member) can read a balance too" "$(as $CASHIER "select partner_balance('$CO','$P3')")" '"net": -200.00'
has "a party without a record can be deleted" "$(O "select partner_delete('$CO','$(echo "$(O "select partner_save('$CO','{\"type\":\"customer\",\"name\":\"Grant Temp\"}'::jsonb)")" | sed -E 's/.*"partner": \{"id": "([^"]+)".*/\1/')')")" '"deleted"'
has "a party can be deactivated" "$(O "select partner_set_status('$CO','$P3','inactive')")" '"status": "inactive"'
AID=$(O "select area_upsert('$CO','{\"region\":\"North\",\"area\":\"Market\"}'::jsonb)" | sed -E 's/.*"id": "([^"]+)".*/\1/')
has "an area can be added, renamed and deleted" "$(O "select area_upsert('$CO','{\"id\":\"$AID\",\"area\":\"Bazaar\"}'::jsonb)")$(O "select area_remove('$CO','$AID')")" '"deleted"'
has "the books can be locked" "$(O "select accounting_lock_period('$CO','2026-01-01')")" '"locked_through"'
$Q -c "delete from accounting_locks" >/dev/null
R=$(O "select tax_rate_save('$CO','{\"name\":\"GST 17%\",\"rate\":17}'::jsonb)"); TID=$(echo "$R" | sed -E 's/.*"taxRate": \{"id": "([^"]+)".*/\1/')
has "a tax rate can be added" "$R" '"rate": 17.0000'
has "...listed" "$(O "select tax_rate_list('$CO')")" '"name": "GST 17%"'
has "...and used as the default in the company options" "$(O "select save_company_settings('$CO','{\"taxEnabled\":true,\"defaultTaxRateId\":\"$TID\",\"currency\":\"PKR\",\"currencyPosition\":\"after\"}'::jsonb)")" '"currencyPosition": "after"'
has "...the tax summary can be read" "$(O "select tax_summary('$CO')")" '"payable": 0'
has "...and the rate deleted after the default is cleared" "$(O "select save_company_settings('$CO','{\"defaultTaxRateId\":null}'::jsonb)" >/dev/null; O "select tax_rate_remove('$CO','$TID')")" '"deleted"'
$Q -c "update companies set settings = settings - 'taxEnabled' - 'currencyPosition' where id='$CO'" >/dev/null
not "no command above was refused for missing table rights" "$(O "select partner_save('$CO','{\"id\":\"$P3\",\"notes\":\"last\"}'::jsonb)")"
restore
has "the rights are given back (a read works again)" "$(O "select count(*) > 0 from journal_lines")" "t"
[ $F = 0 ] && exit 0 || exit 1
