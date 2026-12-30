#!/bin/bash
# Migration 0048: the database keeps the change history of money documents
Q="psql -X -q -t -A -d aryana"; CO=cccccccc-0000-0000-0000-000000000048; O=99999999-0000-0000-0000-000000000481; C=99999999-0000-0000-0000-000000000482
F=0
$Q -c "delete from companies where id='$CO'" >/dev/null 2>&1
$Q -c "delete from memberships where company_id='$CO'; delete from doc_history where company_id='$CO';
 insert into companies(id,name,settings,status) values('$CO','Hist','{}','active');
 insert into memberships(company_id,user_id,name,role,perms) values('$CO','$O','Boss','owner','{}'),('$CO','$C','c','cashier','{}');
 insert into cloud_docs(company_id,coll,id,data,chg) values('$CO','expenses','e1','{\"id\":\"e1\",\"title\":\"Rent\",\"amount\":100,\"date\":\"2026-01-01\"}',1),('$CO','testlist','t1','{\"a\":1}',2)" >/dev/null || exit 1
as(){ $Q -c "set role authenticated; set request.jwt.claim.sub='$1'; $2" 2>&1 | grep -v CONTEXT; }
eq(){ if [[ "$2" == "$3" ]]; then echo "PASS  $1"; else echo "FAIL  $1 -> '$2' wanted '$3'"; F=1; fi; }
up(){ $Q -c "set request.jwt.claim.sub='$O'; update cloud_docs set $1 where company_id='$CO' and coll='$2' and id='$3'" >/dev/null; }
n(){ $Q -c "select count(*) from doc_history where company_id='$CO'"; }
eq "a new record is not history" "$(n)" 0
up "data = data || '{\"amount\":150}'" expenses e1
eq "a change is recorded" "$(n)" 1
eq "with the field that changed" "$($Q -c "select array_to_string(fields,',') from doc_history where company_id='$CO'")" amount
eq "and the old value is kept" "$($Q -c "select old_data->>'amount' from doc_history where company_id='$CO'")" 100
up "data = data || '{\"updatedAt\":\"x\"}'" expenses e1
up "data = data" testlist t1
eq "time stamps and other lists are not recorded" "$(n)" 1
up "deleted = true" expenses e1
eq "a removal is recorded" "$($Q -c "select action from doc_history where company_id='$CO' order by id desc limit 1")" removed
eq "owner reads it with names" "$(as $O "select (doc_history_list('$CO')->0->>'by') || ' ' || (doc_history_list('$CO')->0->>'ref')")" "Boss Rent"
[[ "$(as $C "select doc_history_list('$CO')")" == *NOT_ALLOWED* ]] && echo "PASS  staff can not read it" || { echo "FAIL  staff read"; F=1; }
eq "the browser gets no rows from the table" "$(as $O "select count(*) from doc_history" | grep -oE '^0$|permission denied' | head -1 | sed 's/permission denied/0/')" 0
exit $F
