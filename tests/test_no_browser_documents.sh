#!/bin/bash
# Migration 0046: the browser can not create money documents
Q="psql -X -q -t -A -d aryana"; CO=cccccccc-0000-0000-0000-000000000046; O=99999999-0000-0000-0000-000000000461
F=0
$Q -c "delete from cloud_docs where company_id='$CO'; delete from memberships where company_id='$CO'; delete from companies where id='$CO';
 insert into companies(id,name,settings,status) values('$CO','Docs','{}','active');
 insert into memberships(company_id,user_id,name,role,perms) values('$CO','$O','o','owner','{}')" >/dev/null || exit 1
put(){ $Q -c "set role authenticated; set request.jwt.claim.sub='$O'; select cloud_commit('$CO', gen_random_uuid(), '[{\"op\":\"put\",\"coll\":\"$1\",\"id\":\"$2\",\"data\":$3}]')" 2>&1; }
for c in bills:sale bills:purchase sale_returns:x purchase_returns:x customer_payments:x supplier_payments:x; do
 R=$(put ${c%:*} n-${c#*:} "{\"id\":\"n-${c#*:}\",\"type\":\"${c#*:}\",\"netTotal\":10,\"amount\":10,\"date\":\"2026-01-01\"}")
 [[ "$R" == *"LOCKED"*"server command"* ]] && echo "PASS  owner can not create $c from the browser" || { echo "FAIL  $c -> $R"; F=1; }
done
R=$(put bills __blob__ '[{"type":"sale"}]'); [[ "$R" == *LOCKED* ]] && echo "PASS  whole-list save refused" || { echo "FAIL  blob $R"; F=1; }
N=$($Q -c "select count(*) from cloud_docs where company_id='$CO'"); [[ $N == 0 ]] && echo "PASS  nothing was stored" || { echo "FAIL  stored $N"; F=1; }
exit $F
