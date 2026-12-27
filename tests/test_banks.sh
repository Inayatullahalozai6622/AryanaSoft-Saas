#!/bin/bash
# Bank accounts are server commands (migration 0014)
Q="psql -X -q -t -A -d aryana"
OWNER=11111111-1111-1111-1111-111111111111
S=22222222-2222-2222-2222-222222222222
CO=aaaaaaaa-0000-0000-0000-000000000001
F=0; pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }
psql -X -q -d aryana -c "truncate journal_lines, journal_entries" >/dev/null 2>&1
b(){ cat /proc/sys/kernel/random/uuid; }
$Q -c "update companies set status='active', trial_ends=null, features='{}' where id='$CO'; update memberships set perms='{}', status='active' where user_id='$S'" >/dev/null
$Q -c "delete from cloud_docs where company_id='$CO'; delete from doc_counters where company_id='$CO'; delete from cloud_batches where company_id='$CO'; delete from cloud_clock where company_id='$CO'; update companies set settings='{}'::jsonb where id='$CO'" >/dev/null
call(){ $Q -c "set request.jwt.claim.sub='${AS:-$OWNER}'; select $1" 2>&1 | grep -vE "^SET$"; }
bank(){ call "bank_save('$CO', \$j\$$1\$j\$::jsonb)"; }
has(){ [[ "$2" == *"$3"* ]] && pass "$1" || fail "$1 -> $2"; }
is(){ [[ "$2" == "$3" ]] && pass "$1" || fail "$1 -> got '$2', wanted '$3'"; }
val(){ $Q -c "$1"; }
doc(){ $Q -c "select data->>'$3' from cloud_docs where company_id='$CO' and coll='$1' and id='$2' and not deleted"; }
idof(){ $Q -c "select id from cloud_docs where company_id='$CO' and coll='banks' and not deleted and data->>'name'='$1' limit 1"; }
commit(){ $Q -c "set request.jwt.claim.sub='${AS:-$OWNER}'; select cloud_commit('$CO','$(b)','$1'::jsonb)" 2>&1; }

R=$(bank '{"name":"HBL Main","number":"0123","accType":"Current","opening":5000}'); has "a bank is added" "$R" "HBL Main"
H=$(idof "HBL Main")
is "balance = opening" "$(doc banks $H balance)" "5000.00"
is "an opening deposit row is in the ledger (type in)" "$(val "select data->>'type'||'/'||(data->>'amount') from cloud_docs where company_id='$CO' and coll='bank_transactions' and data->>'bankId'='$H' and data->>'ref'='opening'")" "in/5000.00"
is "...dated by the server" "$(val "select (data->>'date') = company_today('$CO')::text from cloud_docs where company_id='$CO' and coll='bank_transactions' and data->>'bankId'='$H'")" "t"
R=$(bank '{"name":"Overdraft Bank","opening":-800}'); O=$(idof "Overdraft Bank")
is "a negative opening (overdraft) is allowed" "$(doc banks $O balance)" "-800.00"
is "...and it also gets a ledger row (type out)" "$(val "select data->>'type'||'/'||(data->>'amount') from cloud_docs where company_id='$CO' and coll='bank_transactions' and data->>'bankId'='$O'")" "out/800.00"
R=$(bank '{"name":"Zero Bank"}'); Z=$(idof "Zero Bank")
is "no opening = balance 0 and no ledger row" "$(doc banks $Z balance)|$(val "select count(*) from cloud_docs where company_id='$CO' and coll='bank_transactions' and data->>'bankId'='$Z'")" "0|0"
is "default type is Current, status active" "$(doc banks $Z accType)/$(doc banks $Z status)" "Current/active"
has "bank name is required" "$(bank '{"name":" "}')" "name is required"
has "the same name is blocked (spaces and capitals ignored)" "$(bank '{"name":"h b l  main"}')" "already exists"
has "a wrong account type is refused" "$(bank '{"name":"X1","accType":"Piggy"}')" "account type"
has "a wrong status is refused" "$(bank '{"name":"X1","status":"gone"}')" "status"
has "a non-number opening balance is refused" "$(bank '{"name":"X1","opening":"abc"}')" "opening balance"

# edit: only status and account type
R=$(bank "{\"id\":\"$H\",\"status\":\"inactive\",\"accType\":\"Savings\"}"); is "edit changes status" "$(doc banks $H status)" "inactive"
is "...and account type" "$(doc banks $H accType)" "Savings"
is "...and the balance is untouched" "$(doc banks $H balance)" "5000.00"
has "the bank name can not be changed" "$(bank "{\"id\":\"$H\",\"name\":\"Other Name\"}")" "name can not be changed"
has "the account number can not be changed" "$(bank "{\"id\":\"$H\",\"number\":\"999\"}")" "number can not be changed"
R=$(bank "{\"id\":\"$H\",\"name\":\"HBL Main\",\"number\":\"0123\",\"status\":\"active\"}"); is "sending the same name and number is fine" "$(doc banks $H status)" "active"
has "editing a missing bank is refused" "$(bank '{"id":"nope","status":"inactive"}')" "no longer exists"

# delete
has "a bank with ledger history can not be deleted" "$(call "bank_delete('$CO','$H')")" "history"
R=$(call "bank_delete('$CO','$Z')"); is "an empty bank is deleted" "$(val "select count(*) from cloud_docs where company_id='$CO' and coll='banks' and id='$Z' and not deleted")" "0"
bank '{"name":"Has Balance"}' >/dev/null; HB=$(idof "Has Balance")
$Q -c "update cloud_docs set data = data || '{\"balance\": 25}' where company_id='$CO' and coll='banks' and id='$HB'" >/dev/null
has "a bank with a balance can not be deleted" "$(call "bank_delete('$CO','$HB')")" "has a balance"

# the browser may save the balance only
REV=$(val "select rev from cloud_docs where company_id='$CO' and coll='banks' and id='$H'")
R=$(commit "[{\"coll\":\"banks\",\"id\":\"$H\",\"op\":\"put\",\"base\":$REV,\"data\":{\"id\":\"$H\",\"name\":\"HBL Main\",\"number\":\"0123\",\"accType\":\"Savings\",\"balance\":5500,\"status\":\"active\",\"createdAt\":\"$(doc banks $H createdAt)\"}}]")
[[ "$R" != *ERROR* ]] && pass "a money entry can still update the running balance from the browser" || fail "balance save: $R"
is "...and the balance changed" "$(doc banks $H balance)" "5500"
R=$(commit "[{\"coll\":\"banks\",\"id\":\"$H\",\"op\":\"put\",\"base\":null,\"data\":{\"id\":\"$H\",\"name\":\"Renamed\",\"number\":\"0123\",\"accType\":\"Savings\",\"balance\":5500,\"status\":\"active\",\"createdAt\":\"x\"}}]"); has "the browser can not change a bank's details" "$R" "LOCKED"
R=$(commit "[{\"coll\":\"banks\",\"id\":\"brandnew\",\"op\":\"put\",\"base\":null,\"data\":{\"id\":\"brandnew\",\"name\":\"Hack\",\"balance\":0}}]"); has "the browser can not add a bank" "$R" "LOCKED"
R=$(commit "[{\"coll\":\"banks\",\"id\":\"$H\",\"op\":\"del\",\"base\":1}]"); has "the browser can not delete a bank" "$R" "LOCKED"
R=$(commit "[{\"coll\":\"banks\",\"id\":\"$H\",\"op\":\"put\",\"base\":null,\"data\":{\"id\":\"$H\",\"name\":\"HBL Main\",\"number\":\"0123\",\"accType\":\"Savings\",\"balance\":\"lots\",\"status\":\"active\",\"createdAt\":\"$(doc banks $H createdAt)\"}}]"); has "a balance that is not a number is refused" "$R" "must be a number"

# fix balances
R=$(call "bank_fix_balances('$CO')")
is "fix balances recomputes from the ledger (HBL back to 5000)" "$(doc banks $H balance)" "5000.00"
is "...and the overdraft bank stays -800" "$(doc banks $O balance)" "-800.00"
is "...and says how many were corrected" "$(echo "$R" | grep -c '"fixed"')" "1"

# permissions
AS=$S has "staff may ADD a bank (adding is open, like the screens)" "$(AS=$S bank '{"name":"Staff Bank"}')" "Staff Bank"
AS=$S has "staff without Edit can not change a bank" "$(AS=$S bank "{\"id\":\"$O\",\"status\":\"inactive\"}")" "permission"
$Q -c "update memberships set perms='{\"banks.edit\":true}' where user_id='$S'" >/dev/null
AS=$S has "staff with Banks Edit can change a bank" "$(AS=$S bank "{\"id\":\"$O\",\"status\":\"inactive\"}")" "Overdraft Bank"
AS=$S has "staff with Banks Edit can run fix balances" "$(AS=$S call "bank_fix_balances('$CO')")" "fixed"
SB=$(idof "Staff Bank")
AS=$S has "staff can not delete without Cancel" "$(AS=$S call "bank_delete('$CO','$SB')")" "permission"
$Q -c "update memberships set perms='{\"banks.cancel\":true}' where user_id='$S'" >/dev/null
AS=$S has "staff with Banks Cancel can delete an empty bank" "$(AS=$S call "bank_delete('$CO','$SB')")" "deleted"
$Q -c "update memberships set perms='{}' where user_id='$S'" >/dev/null

[[ "$(val "select count(*) from audit_log where company_id='$CO' and action like 'bank.%'")" -ge 6 ]] && pass "bank changes are in the audit log" || fail "audit"
$Q -c "update companies set status='suspended' where id='$CO'" >/dev/null
has "a suspended company can not change banks" "$(bank '{"name":"Late Bank"}')" "suspended"
$Q -c "update companies set status='active' where id='$CO'" >/dev/null
exit $F
