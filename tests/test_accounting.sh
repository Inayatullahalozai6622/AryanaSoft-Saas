#!/bin/bash
# Accounting core (migration 0017): chart of accounts, balanced journal entries, reversal, lock, trial balance. Run after test_sale.sh (it makes the shops and users).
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
post(){ $Q -c "select journal_post('$CO', \$j\$$1\$j\$::jsonb)" 2>&1; }
as(){ $Q -c "set role $1; set request.jwt.claim.sub='$2'; $3" 2>&1 | grep -v -e '^SET$' -e '^CONTEXT'; }
jid(){ echo "$1" | sed -E 's/.*"id": "([^"]+)".*/\1/'; }

# start clean (the journal can not be deleted row by row - that is the point - so the test empties it as the database owner)
$Q -c "update companies set status='active', trial_ends=null where id in ('$CO','$CO2'); delete from accounting_locks; truncate journal_lines, journal_entries; delete from doc_counters where key='journal'; delete from audit_log where action='accounting.lock'; delete from companies where id='cccccccc-0000-0000-0000-000000000003'" >/dev/null

# ---------- the chart of accounts
is "every shop has the default chart (20 accounts)" "$(val "select count(*) from accounts where company_id='$CO'")" "20"
is "the other shop has its own chart" "$(val "select count(*) from accounts where company_id='$CO2'")" "20"
is "a new company gets its chart automatically" "$(val "insert into companies(id,name,status) values ('cccccccc-0000-0000-0000-000000000003','Shop C','active'); select count(*) from accounts where company_id='cccccccc-0000-0000-0000-000000000003'" | tail -1)" "20"
has "an account code can not repeat in a shop" "$(val "insert into accounts(company_id,code,name,type) values ('$CO','1000','Another','asset')")" "duplicate key"
has "an account name can not repeat (capitals and spaces ignored)" "$(val "insert into accounts(company_id,code,name,type) values ('$CO','9999','  cash IN hand ','asset')")" "duplicate key"
has "a wrong account type is refused" "$(val "insert into accounts(company_id,code,name,type) values ('$CO','9998','X','pretend')")" "violates check"

# ---------- posting
R=$(post '{"date":"2026-12-01","memo":"Owner puts money in","source_type":"manual","lines":[{"account":"cash","debit":5000},{"account":"capital","credit":5000}]}')
has "a balanced entry is posted" "$R" '"entry_no": 1'
E1=$(jid "$R")
is "...with its two lines" "$(val "select count(*) from journal_lines where entry_id='$E1'")" "2"
R=$(post '{"date":"2026-12-02","lines":[{"account":"1200","debit":300.50},{"account":"2000","credit":300.50,"party":"sup-1"}]}')
has "accounts can be named by code too, and the entry number goes up" "$R" '"entry_no": 2'
has "the entry date can be omitted (today)" "$(post '{"lines":[{"account":"cash","debit":1},{"account":"sales","credit":1}]}')" '"entry_no": 3'
is "...and the server dated it" "$(val "select entry_date = company_today('$CO') from journal_entries where company_id='$CO' and entry_no=3")" "t"

# ---------- refusals
has "unbalanced entry refused" "$(post '{"lines":[{"account":"cash","debit":100},{"account":"sales","credit":99.99}]}')" "does not balance"
has "one line only refused" "$(post '{"lines":[{"account":"cash","debit":100}]}')" "at least two lines"
has "no lines refused" "$(post '{"lines":[]}')" "at least two lines"
has "a line with both sides refused" "$(post '{"lines":[{"account":"cash","debit":5,"credit":5},{"account":"sales","credit":5}]}')" "either a debit or a credit"
has "a zero line refused" "$(post '{"lines":[{"account":"cash","debit":0},{"account":"sales","credit":0}]}')" "either a debit or a credit"
has "a negative amount refused" "$(post '{"lines":[{"account":"cash","debit":-5},{"account":"sales","credit":-5}]}')" "negative"
has "3 decimals refused (money has 2)" "$(post '{"lines":[{"account":"cash","debit":1.005},{"account":"sales","credit":1.005}]}')" "more than 2 decimal"
has "a text amount refused" "$(post '{"lines":[{"account":"cash","debit":"abc"},{"account":"sales","credit":5}]}')" "not a number"
has "NaN refused" "$(post '{"lines":[{"account":"cash","debit":"NaN"},{"account":"sales","credit":5}]}')" "not a number"
has "a huge amount refused" "$(post '{"lines":[{"account":"cash","debit":1000000000000000},{"account":"sales","credit":1000000000000000}]}')" "too large"
has "an unknown account refused" "$(post '{"lines":[{"account":"nope","debit":5},{"account":"sales","credit":5}]}')" "does not exist"
has "a bad date refused" "$(post '{"date":"31-31-2026","lines":[{"account":"cash","debit":5},{"account":"sales","credit":5}]}')" "date is not valid"
has "an account of another shop refused" "$(post "{\"lines\":[{\"account_id\":\"$(val "select id from accounts where company_id='$CO2' and system_key='cash'")\",\"debit\":5},{\"account\":\"sales\",\"credit\":5}]}")" "does not exist"
$Q -c "update accounts set is_active=false where company_id='$CO' and system_key='stock_loss'" >/dev/null
has "an inactive account refused" "$(post '{"lines":[{"account":"stock_loss","debit":5},{"account":"cash","credit":5}]}')" "not active"
$Q -c "update accounts set is_active=true where company_id='$CO' and system_key='stock_loss'" >/dev/null
is "refused entries left nothing behind" "$(val "select count(*) from journal_entries where company_id='$CO'")" "3"

# ---------- exact money
post '{"date":"2026-12-03","lines":[{"account":"cash","debit":0.10},{"account":"sales","credit":0.10}]}' >/dev/null
post '{"date":"2026-12-03","lines":[{"account":"cash","debit":0.20},{"account":"sales","credit":0.20}]}' >/dev/null
is "0.10 + 0.20 is exactly 0.30 (no floating error)" "$(val "select sum(debit) from journal_lines l join accounts a on a.id=l.account_id where l.company_id='$CO' and l.entry_date='2026-12-03' and a.system_key='cash'")" "0.30"

# ---------- double click / retry
R1=$(post '{"key":"bill-777","lines":[{"account":"cash","debit":40},{"account":"sales","credit":40}]}')
R2=$(post '{"key":"bill-777","lines":[{"account":"cash","debit":40},{"account":"sales","credit":40}]}')
is "the same key posts only once" "$(jid "$R1")" "$(jid "$R2")"
has "...and the repeat says so" "$R2" '"repeat": true'
is "...one entry in the books" "$(val "select count(*) from journal_entries where company_id='$CO' and idempotency_key='bill-777'")" "1"

# ---------- the database's own guard (even code that tries to cheat is stopped)
X=$(cat /proc/sys/kernel/random/uuid)
has "an unbalanced entry written straight into the tables is stopped at commit" "$(val "begin; insert into journal_entries(id,company_id,entry_no,entry_date) values ('$X','$CO',900001,current_date); insert into journal_lines(company_id,entry_id,line_no,account_id,entry_date,debit) select '$CO','$X',1,id,current_date,5 from accounts where company_id='$CO' and system_key='cash'; insert into journal_lines(company_id,entry_id,line_no,account_id,entry_date,credit) select '$CO','$X',2,id,current_date,4 from accounts where company_id='$CO' and system_key='sales'; commit")" "does not balance"
has "an entry with no lines is stopped at commit" "$(val "begin; insert into journal_entries(id,company_id,entry_no,entry_date) values ('$(cat /proc/sys/kernel/random/uuid)','$CO',900002,current_date); commit")" "at least two lines"
is "...nothing of them stayed" "$(val "select count(*) from journal_entries where entry_no >= 900000")" "0"
has "a posted line can not be changed" "$(val "update journal_lines set debit=1 where entry_id='$E1'")" "can not be changed or deleted"
has "a posted line can not be deleted" "$(val "delete from journal_lines where entry_id='$E1'")" "can not be changed or deleted"
has "a posted entry can not be changed" "$(val "update journal_entries set memo='x' where id='$E1'")" "can not be changed or deleted"
has "a posted entry can not be deleted" "$(val "delete from journal_entries where id='$E1'")" "can not be changed or deleted"

# ---------- reversal
R=$(val "select journal_reverse('$CO','$E1')"); has "an entry can be reversed" "$R" '"repeat": false'
is "...the reversal mirrors it (cash is credited now)" "$(val "select string_agg(a.system_key||':'||l.debit||'/'||l.credit, ',' order by l.line_no) from journal_lines l join accounts a on a.id=l.account_id where l.entry_id='$(jid "$R")'")" "cash:0.00/5000.00,capital:5000.00/0.00"
has "...and it is linked to the original" "$(val "select count(*) from journal_entries where reverses_id='$E1'")" "1"
has "reversing twice is refused" "$(val "select journal_reverse('$CO','$E1')")" "already reversed"
has "a reversal can not be reversed" "$(val "select journal_reverse('$CO','$(jid "$R")')")" "can not be reversed"
has "a missing entry is refused" "$(val "select journal_reverse('$CO','$(cat /proc/sys/kernel/random/uuid)')")" "does not exist"
has "another shop's entry can not be reversed from this shop" "$(val "select journal_reverse('$CO2','$(jid "$(post '{"lines":[{"account":"cash","debit":7},{"account":"sales","credit":7}]}')")')")" "does not exist"

# ---------- locking the books
has "a staff member can not lock the books" "$(as authenticated $CASHIER "select accounting_lock_period('$CO','2026-12-02')")" "only the owner"
has "another shop's owner can not lock our books" "$(as authenticated $OTHER "select accounting_lock_period('$CO','2026-12-02')")" "only the owner"
has "the owner can lock the books" "$(as authenticated $OWNER "select accounting_lock_period('$CO','2026-12-02')")" '"locked_through"'
has "posting on a locked date is refused" "$(post '{"date":"2026-12-02","lines":[{"account":"cash","debit":5},{"account":"sales","credit":5}]}')" "LOCKED"
has "posting after the lock date is fine" "$(post '{"date":"2026-12-04","lines":[{"account":"cash","debit":5},{"account":"sales","credit":5}]}')" '"entry_no"'
E2=$(val "select id from journal_entries where company_id='$CO' and entry_no=2")
has "a locked entry is reversed on a later date" "$(val "select journal_reverse('$CO','$E2')")" '"repeat": false'
is "...dated today, not inside the locked period" "$(val "select entry_date = company_today('$CO') from journal_entries where reverses_id='$E2'")" "t"
is "locking is written in the audit log" "$(val "select count(*) from audit_log where company_id='$CO' and action='accounting.lock'")" "1"
$Q -c "delete from accounting_locks" >/dev/null

# ---------- trial balance
TB=$(as authenticated $OWNER "select trial_balance('$CO')")
has "the owner gets a trial balance" "$TB" '"balanced": true'
is "...debit equals credit" "$(val "select (j->>'total_debit') = (j->>'total_credit') from (select '$(echo "$TB" | tr -d '\n' | sed "s/'/''/g")'::jsonb as j) x")" "t"
is "...and it equals the plain sum of the lines" "$(val "select sum(debit)=sum(credit) from journal_lines where company_id='$CO'")" "t"
has "a cashier can not see it" "$(as authenticated $CASHIER "select trial_balance('$CO')")" "can not see the trial balance"
has "another shop's owner can not see it" "$(as authenticated $OTHER "select trial_balance('$CO')")" "not a member"
has "no login, no trial balance" "$(as anon "" "select trial_balance('$CO')")" "permission denied"
is "as of 2 Dec: the 1 Dec entry and its same-day reversal cancel out, only entry 2 (stock 300.50) is left" "$(as authenticated $OWNER "select (trial_balance('$CO','2026-12-02')->>'total_debit')")" "300.50"
is "as of 30 Nov there is nothing" "$(as authenticated $OWNER "select (trial_balance('$CO','2026-11-30')->>'total_debit')")" "0"

# ---------- who can touch what
has "the browser can not post entries" "$(as authenticated $OWNER "select journal_post('$CO','{\"lines\":[]}'::jsonb)")" "permission denied"
has "the browser can not reverse entries" "$(as authenticated $OWNER "select journal_reverse('$CO','$E1')")" "permission denied"
has "the browser can not insert into the journal" "$(as authenticated $OWNER "insert into journal_entries(company_id,entry_no,entry_date) values ('$CO',555,current_date)")" "permission denied"
has "the browser can not add accounts directly" "$(as authenticated $OWNER "insert into accounts(company_id,code,name,type) values ('$CO','7777','Hack','asset')")" "permission denied"
is "a member can read their own journal" "$([[ "$(as authenticated $OWNER "select count(*) from journal_lines")" -gt 0 ]] && echo yes)" "yes"
is "the other shop's owner sees none of it" "$(as authenticated $OTHER "select count(*) from journal_lines")" "0"
is "...nor the accounts of our shop" "$(as authenticated $OTHER "select count(*) from accounts where company_id='$CO'")" "0"
is "an anonymous visitor sees nothing" "$(as anon "" "select count(*) from journal_lines" | head -1 | grep -o 'permission denied')" "permission denied"

# ---------- removing a company removes its books (and only then)
$Q -c "select journal_post('cccccccc-0000-0000-0000-000000000003', \$j\${\"lines\":[{\"account\":\"cash\",\"debit\":9},{\"account\":\"sales\",\"credit\":9}]}\$j\$::jsonb)" >/dev/null
$Q -c "delete from companies where id='cccccccc-0000-0000-0000-000000000003'" >/dev/null 2>&1
is "deleting a company clears its entries, lines and accounts" "$(val "select (select count(*) from journal_entries where company_id='cccccccc-0000-0000-0000-000000000003') + (select count(*) from journal_lines where company_id='cccccccc-0000-0000-0000-000000000003') + (select count(*) from accounts where company_id='cccccccc-0000-0000-0000-000000000003')")" "0"

[ $F = 0 ] && exit 0 || exit 1
