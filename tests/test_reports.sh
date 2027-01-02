#!/bin/bash
# Migration 0052: reports from the journal and year closing
Q="psql -X -q -t -A -d aryana"; CO=cccccccc-0000-0000-0000-000000000052; O=99999999-0000-0000-0000-000000000521; C=99999999-0000-0000-0000-000000000522
F=0
$Q -c "delete from companies where id='$CO'" >/dev/null 2>&1
$Q -c "insert into companies(id,name,settings,status) values('$CO','Rep','{}','active');
 insert into memberships(company_id,user_id,name,role,perms) values('$CO','$O','Boss','owner','{}'),('$CO','$C','c','cashier','{}')" >/dev/null || exit 1
as(){ $Q -c "set role authenticated; set request.jwt.claim.sub='$1'; $2" 2>&1 | grep -v CONTEXT; }
has(){ if [[ "$2" == *"$3"* ]]; then echo "PASS  $1"; else echo "FAIL  $1 -> $2"; F=1; fi; }
eq(){ if [[ "$2" == "$3" ]]; then echo "PASS  $1"; else echo "FAIL  $1 -> '$2' wanted '$3'"; F=1; fi; }
post(){ $Q -c "set request.jwt.claim.sub='$O'; select journal_post('$CO','{\"date\":\"$1\",\"lines\":[{\"account\":\"$2\",\"debit\":$4},{\"account\":\"$3\",\"credit\":$4}]}')" >/dev/null; }
bal(){ $Q -c "select coalesce(sum(l.debit-l.credit),0)::numeric(14,2) from journal_lines l join accounts a on a.id=l.account_id where l.company_id='$CO' and a.system_key='$1'"; }
$Q -c "set request.jwt.claim.sub='$O'; select accounting_ensure('$CO')" >/dev/null
post 2025-03-01 cash sales 1000; post 2025-04-01 expenses cash 300
val(){ as $O "select $1 from (select acc_report('$CO','2025-01-01','2025-12-31') r) x"; }
has "cashier can not see the accounts" "$(as $C "select acc_report('$CO','2025-01-01','2025-12-31')")" NOT_ALLOWED
eq "trial balance: debits equal credits" "$(val "(select sum((a->>'debit')::numeric)-sum((a->>'credit')::numeric) from jsonb_array_elements(r->'accounts') a)")" 0.00
eq "sales activity" "$(val "(select a->>'activity' from jsonb_array_elements(r->'accounts') a where a->>'code'='4000')")" -1000.00
$Q -c "update memberships set perms='{\"profit_loss.view\":true}' where company_id='$CO' and user_id='$C'" >/dev/null
has "the Profit & Loss permission opens the reports" "$(as $C "select acc_report('$CO','2025-01-01','2025-12-31')")" accounts
has "cashier can not close" "$(as $C "select year_close('$CO','2025-12-31')")" NOT_ALLOWED
has "a year that has not ended" "$(as $O "select year_close('$CO','2099-12-31')")" "not ended"
$Q -c "set request.jwt.claim.sub='$O'; select lock_set('$CO','all','2025-12-31')" >/dev/null
has "closes even when the months are already locked" "$(as $O "select year_close('$CO','2025-12-31')")" '"profit": 700'
eq "income is emptied" "$(bal sales)" 0.00
eq "profit is in retained earnings" "$(bal retained_earnings)" -700.00
eq "P&L of the closed year still shows the sales" "$(val "(select a->>'activity' from jsonb_array_elements(r->'accounts') a where a->>'code'='4000')")" -1000.00
has "can not close twice" "$(as $O "select year_close('$CO','2025-12-31')")" "already closed"
has "the year is locked" "$($Q -c "set request.jwt.claim.sub='$O';  select journal_post('$CO','{\"date\":\"2025-06-01\",\"lines\":[{\"account\":\"cash\",\"debit\":1},{\"account\":\"sales\",\"credit\":1}]}')" 2>&1)" LOCKED
has "reopen needs a reason" "$(as $O "select year_reopen('$CO','2025-12-31','')")" reason
has "owner reopens" "$(as $O "select year_reopen('$CO','2025-12-31','forgot a bill')")" yearEnd
eq "retained earnings back to zero" "$(bal retained_earnings)" 0.00
has "and closes again" "$(as $O "select year_close('$CO','2025-12-31')")" profit
exit $F
