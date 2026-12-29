#!/bin/bash
# Migration 0044: direct browser writes and role defaults
Q="psql -X -q -t -A -d aryana"; CO=cccccccc-0000-0000-0000-000000000044
O=99999999-0000-0000-0000-000000000441; CASH=99999999-0000-0000-0000-000000000442; MAN=99999999-0000-0000-0000-000000000443; STORE=99999999-0000-0000-0000-000000000444
F=0
$Q -c "delete from cloud_docs where company_id='$CO'; delete from memberships where company_id='$CO'; delete from companies where id='$CO';
 insert into companies(id,name,settings,status) values('$CO','Guard','{}','active');
 insert into memberships(company_id,user_id,name,role,perms) values('$CO','$O','o','owner','{}'),('$CO','$CASH','c','cashier','{}'),('$CO','$MAN','m','manager','{}'),('$CO','$STORE','s','storekeeper','{}')" >/dev/null || exit 1
as(){ $Q -c "set role authenticated; set request.jwt.claim.sub='$1'; $2" 2>&1 | grep -v CONTEXT; }
put(){ as $1 "select cloud_commit('$CO', gen_random_uuid(), '[{\"op\":\"put\",\"coll\":\"$2\",\"id\":\"$3\",\"data\":$4${5:+,\"base\":$5}}]')"; }
ok(){ if [[ "$2" != *ERROR* ]]; then echo "PASS  $1"; else echo "FAIL  $1 -> $2"; F=1; fi; }
no(){ if [[ "$2" == *ERROR*NOT_ALLOWED* || "$2" == *ERROR*LOCKED* || "$2" == *"permission denied"* ]]; then echo "PASS  $1"; else echo "FAIL  $1 -> $2"; F=1; fi; }
R='{"id":"x1","amount":5,"date":"2026-01-01"}'
for c in expenses investments withdrawals assets expense_categories cashbook bank_transactions stock_movements; do no "cashier can not add $c" "$(put $CASH $c x1 "$R")"; done
for c in investments withdrawals assets expense_categories; do no "owner can not add $c past the server" "$(put $O $c x1 "$R")"; done
no "a filled whole-list save is refused too" "$(put $O investments __blob__ '[{"amount":5}]')"
no "browser can not fake a server entry" "$(put $O expenses y1 '{"id":"y1","serverRef":true}')"
ok "owner salary path: expense" "$(put $O expenses s1 '{"id":"s1","amount":5}')"
ok "owner salary path: cash row" "$(put $O cashbook s2 '{"id":"s2","amount":5,"type":"out"}')"
no "cashier can not rewrite a record into investments" "$(put $CASH investments s1 "$R")"
ok "cashier closes a past day" "$(put $CASH closed_days __blob__ '[{"date":"2026-01-01"}]')"
REV=$($Q -c "select rev from cloud_docs where company_id='$CO' and coll='closed_days'")
no "cashier can not open it again" "$(put $CASH closed_days __blob__ '[]' $REV)"
no "cashier can not close the future" "$(put $CASH closed_days __blob__ '[{"date":"2026-01-01"},{"date":"2099-01-01"}]' $REV)"
ok "storekeeper (PIN level) stock adjust still saves" "$(put $STORE stock_movements m1 '{"id":"m1","itemId":"none","type":"in","qty":1}')"
for p in "$CASH sale add yes" "$CASH sale edit pin" "$CASH investment edit no" "$MAN purchase add yes" "$STORE sale add no"; do set -- $p
 g=$(as $1 "select perm_level('$CO','$2','$3')"); [[ $g == $4 ]] && echo "PASS  level $2.$3 = $4" || { echo "FAIL  level $2.$3 $g"; F=1; }; done
g=$(as $CASH "select has_perm('$CO','sale','add')::text||has_perm('$CO','sale','edit')::text"); [[ $g == truefalse ]] && echo "PASS  has_perm: add yes, PIN edit not a yes" || { echo "FAIL  has_perm $g"; F=1; }
no "old post_sale_bill is closed" "$(as $O "select post_sale_bill('$CO','{}')")"
g=$($Q -c "select count(*) from pg_proc p where pronamespace='public'::regnamespace and prokind='f' and not coalesce(array_to_string(proconfig,',') like '%search_path%',false) and not exists(select 1 from pg_depend d where d.objid=p.oid and d.deptype='e')"); [[ $g == 0 ]] && echo "PASS  every function has a search_path" || { echo "FAIL  $g without search_path"; F=1; }
exit $F
