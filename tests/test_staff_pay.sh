#!/bin/bash
# Migration 0049: salary and advance through the server, with journal entries
Q="psql -X -q -t -A -d aryana"; CO=cccccccc-0000-0000-0000-000000000049; O=99999999-0000-0000-0000-000000000491; C=99999999-0000-0000-0000-000000000492
F=0
$Q -c "delete from companies where id='$CO'" >/dev/null 2>&1
$Q -c "insert into companies(id,name,settings,status) values('$CO','Pay','{}','active');
 insert into memberships(company_id,user_id,name,role,perms) values('$CO','$O','Boss','owner','{}'),('$CO','$C','c','cashier','{}')" >/dev/null || exit 1
as(){ $Q -c "set role authenticated; set request.jwt.claim.sub='$1'; $2" 2>&1 | grep -v CONTEXT; }
eq(){ if [[ "$2" == "$3" ]]; then echo "PASS  $1"; else echo "FAIL  $1 -> '$2' wanted '$3'"; F=1; fi; }
has(){ if [[ "$2" == *"$3"* ]]; then echo "PASS  $1"; else echo "FAIL  $1 -> $2"; F=1; fi; }
bal(){ $Q -c "select coalesce(sum(l.debit-l.credit),0)::numeric(14,2) from journal_lines l join accounts a on a.id=l.account_id where l.company_id='$CO' and a.system_key='$1'"; }
r(){ $Q -c "select gen_random_uuid()"; }
pay(){ as ${2:-$O} "select staff_pay_create('$CO','$1')"; }
# money in the drawer first
$Q -c "set request.jwt.claim.sub='$O'; select accounting_ensure('$CO'); select money_move('$CO','cash','in',10000,'Test','t','','t-1',company_today('$CO'),1)" >/dev/null
M=$($Q -c "select to_char(company_today('$CO'),'YYYY-MM')")
adv(){ echo "{\"requestId\":\"$1\",\"kind\":\"advance\",\"empId\":\"e1\",\"empName\":\"Ali\",\"amount\":$2,\"method\":\"cash\"}"; }
sal(){ echo "{\"requestId\":\"$1\",\"kind\":\"salary\",\"empId\":\"e1\",\"empName\":\"Ali\",\"ym\":\"$M\",\"gross\":$2,\"bonus\":0,\"otherDed\":0,\"advRec\":$3,\"method\":\"cash\"}"; }
has "staff can not pay" "$(pay "$(adv $(r) 500)" $C)" NOT_ALLOWED
K=$(r); has "owner gives an advance" "$(pay "$(adv $K 500)")" ADV-0001
has "the same request twice is saved once" "$(pay "$(adv $K 500)")" '"repeat": true'
eq "journal: advance is an asset" "$(bal staff_advances)" 500.00
eq "journal: cash went out" "$(bal cash)" -500.00
has "can not recover more than given" "$(pay "$(sal $(r) 3000 600)")" outstanding
has "can not pay more than the money" "$(pay "$(adv $(r) 999999)")" FUNDS
has "salary with recovery" "$(pay "$(sal $(r) 3000 500)")" SAL-0001
eq "journal: full salary is the expense" "$(bal salaries)" 3000.00
eq "journal: advance fully recovered" "$(bal staff_advances)" 0.00
eq "journal: cash = advance + net" "$(bal cash)" -3000.00
has "one salary per month" "$(pay "$(sal $(r) 3000 0)")" "already paid"
AID=$($Q -c "select id from staff_pay where company_id='$CO' and kind='advance'"); SID=$($Q -c "select id from staff_pay where company_id='$CO' and kind='salary'")
has "a recovered advance can not be cancelled" "$(as $O "select staff_pay_cancel('$CO','$AID','mistake')")" "Cancel that salary first"
has "cancel the salary" "$(as $O "select staff_pay_cancel('$CO','$SID','mistake')")" cancelled
eq "journal: salary reversed" "$(bal salaries)" 0.00
has "then the advance" "$(as $O "select staff_pay_cancel('$CO','$AID','mistake')")" cancelled
eq "journal: cash is back" "$(bal cash)" 0.00
eq "no expense left on the screen list" "$($Q -c "select count(*) from cloud_docs where company_id='$CO' and coll='expenses' and not deleted")" 0
$Q -c "set request.jwt.claim.sub='$O'; select lock_set('$CO','all',company_today('$CO'))" >/dev/null
has "a lock date stops salary work" "$(pay "$(adv $(r) 10)")" LOCKED
has "the browser can not write the list" "$(as $O "select cloud_commit('$CO', gen_random_uuid(), '[{\"op\":\"put\",\"coll\":\"staff_advances\",\"id\":\"x\",\"data\":{\"id\":\"x\",\"amount\":1}}]')")" "only be changed by the server"
exit $F
