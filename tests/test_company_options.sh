#!/bin/bash
# Company options on the server (migration 0011)
Q="psql -X -q -t -A -d aryana"
OWNER=11111111-1111-1111-1111-111111111111
S=22222222-2222-2222-2222-222222222222
OUT=99999999-9999-9999-9999-999999999999
CO=aaaaaaaa-0000-0000-0000-000000000001
F=0; pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }
$Q -c "update companies set status='active', trial_ends=null where id='$CO'; update memberships set status='active' where user_id='$S'" >/dev/null
OLD_SET=$($Q -c "select settings::text from companies where id='$CO'"); OLD_NAME=$($Q -c "select name from companies where id='$CO'")
OLD_CUR=$($Q -c "select currency from companies where id='$CO'"); OLD_FY=$($Q -c "select fy_start_month from companies where id='$CO'")
$Q -c "update companies set settings='{}'::jsonb, settings_rev=0 where id='$CO'; delete from audit_log where company_id='$CO' and action='settings.update'" >/dev/null
call(){ $Q -c "set request.jwt.claim.sub='${AS:-$OWNER}'; select $1" 2>&1 | grep -vE "^SET$"; }
save(){ call "save_company_settings('$CO', \$j\$$1\$j\$::jsonb)"; }
has(){ [[ "$2" == *"$3"* ]] && pass "$1" || fail "$1 -> $2"; }
val(){ $Q -c "$1"; }

R=$(save '{"payOpts":{"overpay":"block","funds":"block"}}'); has "owner saves an option group" "$R" '"rev": 1'
[[ "$(val "select settings->'payOpts'->>'overpay' from companies where id='$CO'")" == "block" ]] && pass "the option is stored on the server" || fail "stored"
R=$(save '{"billOpts":{"dup":"warn"},"numbering":{"salePrefix":"SL","padLength":5}}'); has "a second save moves the number" "$R" '"rev": 2'
[[ "$(val "select settings->'payOpts'->>'funds' from companies where id='$CO'")" == "block" && "$(val "select settings #>> '{numbering,salePrefix}' from companies where id='$CO'")" == "SL" ]] && pass "earlier options are kept, new ones added (the server sees the sale prefix)" || fail "merge"
R=$(save '{"payOpts":{"overpay":"warn"}}'); [[ "$(val "select settings->'payOpts'->>'funds' is null from companies where id='$CO'")" == "t" ]] && pass "an option group is replaced as a whole" || fail "group replace"
R=$(save '{"billOpts":null}'); [[ "$(val "select settings ? 'billOpts' from companies where id='$CO'")" == "f" ]] && pass "an option sent as null is removed" || fail "remove"
R=$(save '{}'); has "an empty change does not move the number" "$R" '"rev": 4'
R=$(save '{"features":{"hr":true},"code":"hacked","cloud":false,"plan":"pro","status":"active"}')
A=$(val "select (settings ? 'features') or (settings ? 'code') or (settings ? 'plan') or (settings ? 'status') or (settings ? 'cloud') from companies where id='$CO'")
B=$(val "select code is distinct from 'hacked' from companies where id='$CO'")
[[ "$A" == "f" && "$B" == "t" ]] && pass "features / code / plan / status can not be injected" || fail "reserved keys: A=$A B=$B"

R=$(save '{"name":"  New Shop Name  ","currency":"PKR","fyStartMonth":7}')
[[ "$(val "select name||'|'||currency||'|'||fy_start_month from companies where id='$CO'")" == "New Shop Name|PKR|7" ]] && pass "name / currency / year start go to their own columns (name trimmed)" || fail "columns: $R"
[[ "$(val "select (settings ? 'name') or (settings ? 'currency') or (settings ? 'fyStartMonth') from companies where id='$CO'")" == "f" ]] && pass "...and are not copied into the options" || fail "no duplicate"
has "empty company name is refused" "$(save '{"name":"   "}')" "company name"
has "year start month 13 is refused" "$(save '{"fyStartMonth":13}')" "1 to 12"
has "year start month 0 is refused" "$(save '{"fyStartMonth":0}')" "1 to 12"
has "year start month 1.5 is refused" "$(save '{"fyStartMonth":1.5}')" "1 to 12"
has "a bad option name is refused" "$(save '{"bad name":1}')" "not allowed"
has "a non-object is refused" "$(call "save_company_settings('$CO', '[1,2]'::jsonb)")" "must be an object"
head -c 210000 /dev/zero | tr '\0' 'x' > /tmp/big.txt
{ echo "set request.jwt.claim.sub='$OWNER';"; printf "select save_company_settings('$CO', jsonb_build_object('big','"; cat /tmp/big.txt; echo "'));"; } > /tmp/big.sql
has "a huge change is refused" "$($Q -f /tmp/big.sql 2>&1)" "too large"

AS=$S has "staff can not change company options" "$(AS=$S save '{"payOpts":{"overpay":"off"}}')" "only the Owner"
AS=$OUT has "someone outside the company can not change them" "$(AS=$OUT save '{"payOpts":{"overpay":"off"}}')" "not a member"
AS=$OUT has "someone outside the company can not read them" "$(AS=$OUT call "company_settings_get('$CO')")" "not a member"
R=$(AS=$S call "company_settings_get('$CO')"); has "staff can read the options (same number as the owner)" "$R" '"rev": 5'
$Q -c "update memberships set status='disabled' where user_id='$S'" >/dev/null
has "a disabled staff member can not read them" "$(AS=$S call "company_settings_get('$CO')")" "not a member"
$Q -c "update memberships set status='active' where user_id='$S'; update companies set status='suspended' where id='$CO'" >/dev/null
has "a suspended company can not change options" "$(save '{"payOpts":{"overpay":"off"}}')" "suspended"
$Q -c "update companies set status='active' where id='$CO'" >/dev/null

N=$(val "select count(*) from audit_log where company_id='$CO' and action='settings.update'")
[[ "$N" -ge 5 ]] && pass "every change is in the audit log ($N entries)" || fail "audit ($N)"
[[ "$(val "select detail->>'rev' from audit_log where company_id='$CO' and action='settings.update' order by id desc limit 1")" == "5" ]] && pass "the audit entry carries the change number" || fail "audit rev"

# put everything back as it was
$Q -c "update companies set settings=\$s\$$OLD_SET\$s\$::jsonb, name=\$n\$$OLD_NAME\$n\$, currency=\$c\$$OLD_CUR\$c\$, fy_start_month=$OLD_FY, settings_rev=0 where id='$CO'" >/dev/null
exit $F
