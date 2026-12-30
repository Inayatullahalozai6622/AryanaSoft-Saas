#!/bin/bash
# Migration 0045: lock dates per module, hard lock, time-limited exceptions
Q="psql -X -q -t -A -d aryana"; CO=cccccccc-0000-0000-0000-000000000045; O=99999999-0000-0000-0000-000000000451; C=99999999-0000-0000-0000-000000000452
F=0
$Q -c "delete from lock_exceptions where company_id='$CO'; delete from accounting_locks where company_id='$CO'; delete from memberships where company_id='$CO'; delete from companies where id='$CO';
 insert into companies(id,name,settings,status) values('$CO','Locks','{}','active');
 insert into memberships(company_id,user_id,name,role,perms) values('$CO','$O','o','owner','{}'),('$CO','$C','c','cashier','{}')" >/dev/null || exit 1
as(){ $Q -c "set role authenticated; set request.jwt.claim.sub='$1'; $2" 2>&1 | grep -v CONTEXT; }
ok(){ if [[ "$2" != *ERROR* ]]; then echo "PASS  $1"; else echo "FAIL  $1 -> $2"; F=1; fi; }
no(){ if [[ "$2" == *ERROR* && "$2" == *"$3"* ]]; then echo "PASS  $1"; else echo "FAIL  $1 -> $2"; F=1; fi; }
eq(){ if [[ "$2" == "$3" ]]; then echo "PASS  $1"; else echo "FAIL  $1 -> '$2' wanted '$3'"; F=1; fi; }
thr(){ $Q -c "set request.jwt.claim.sub='$1'; select lock_through('$CO','$2')"; }
no "cashier can not set a lock" "$(as $C "select lock_set('$CO','all','2026-01-31')")" NOT_ALLOWED
no "no future lock date" "$(as $O "select lock_set('$CO','all','2099-01-01')")" future
ok "owner locks sales to 31 Mar" "$(as $O "select lock_set('$CO','sales','2026-03-31')")"
ok "owner locks all to 31 Jan" "$(as $O "select lock_set('$CO','all','2026-01-31')")"
eq "sales sees the later date" "$(thr $C sales)" 2026-03-31
eq "purchase sees only the all-lock" "$(thr $C purchase)" 2026-01-31
no "reopen needs a reason" "$(as $O "select lock_set('$CO','sales','2026-02-28')")" reason
ok "reopen with a reason" "$(as $O "select lock_set('$CO','sales','2026-02-28','wrong entry')")"
ok "exception for the cashier" "$(as $O "select lock_exception_grant('$CO','$C','sales',30,'fix a bill')")"
eq "exception lifts the sales lock only" "$(thr $C sales)" 2026-01-31
eq "nobody else gets it" "$(thr $O sales)" 2026-02-28
no "cashier can not grant himself" "$(as $C "select lock_exception_grant('$CO','$C','all',30,'x')")" NOT_ALLOWED
no "not longer than 7 days" "$(as $O "select lock_exception_grant('$CO','$C','all',20000,'x')")" VALIDATION
ok "hard lock" "$(as $O "select lock_set('$CO','hard','2026-01-15')")"
no "hard lock never moves back" "$(as $O "select lock_set('$CO','hard',null,'please')")" "hard lock"
ok "all-exception" "$(as $O "select lock_exception_grant('$CO','$C','all',30,'audit')")"
eq "no exception passes the hard lock" "$(thr $C purchase)" 2026-01-15
ID=$($Q -c "select id from lock_exceptions where company_id='$CO' and scope='all'")
ok "owner ends the exception" "$(as $O "select lock_exception_revoke('$CO','$ID')")"
eq "the lock is back" "$(thr $C purchase)" 2026-01-31
ok "status for the owner screen" "$(as $O "select lock_status('$CO')")"
eq "table gives the browser no rows" "$(as $O "select count(*) from lock_exceptions")" 0
no "lock_through closed to the browser" "$(as $O "select lock_through('$CO','all')")" "permission denied"
G=$($Q -c "select count(*) from pg_proc where pronamespace='public'::regnamespace and prosrc ~ 'lock_through\(p_company, ''sales''\)'"); [[ $G -ge 4 ]] && echo "PASS  $G sales commands use the sales lock" || { echo "FAIL  sales commands $G"; F=1; }
exit $F
