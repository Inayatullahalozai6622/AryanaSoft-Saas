#!/bin/bash
# Migration 0050: stock audit, stock count and scrap through the server, with journal entries
Q="psql -X -q -t -A -d aryana"; CO=cccccccc-0000-0000-0000-000000000050; O=99999999-0000-0000-0000-000000000501; C=99999999-0000-0000-0000-000000000502
F=0
$Q -c "delete from companies where id='$CO'" >/dev/null 2>&1
$Q -c "insert into companies(id,name,settings,status) values('$CO','Stk','{}','active');
 insert into memberships(company_id,user_id,name,role,perms) values('$CO','$O','Boss','owner','{}'),('$CO','$C','c','cashier','{}')" >/dev/null || exit 1
as(){ $Q -c "set role authenticated; set request.jwt.claim.sub='$1'; $2" 2>&1 | grep -v CONTEXT; }
eq(){ if [[ "$2" == "$3" ]]; then echo "PASS  $1"; else echo "FAIL  $1 -> '$2' wanted '$3'"; F=1; fi; }
has(){ if [[ "$2" == *"$3"* ]]; then echo "PASS  $1"; else echo "FAIL  $1 -> $2"; F=1; fi; }
bal(){ $Q -c "select coalesce(sum(l.debit-l.credit),0)::numeric(14,2) from journal_lines l join accounts a on a.id=l.account_id where l.company_id='$CO' and a.system_key='$1'"; }
r(){ $Q -c "select gen_random_uuid()"; }
as $O "select product_save('$CO','{\"name\":\"Rice\",\"purchasePrice\":20,\"salePrice\":30,\"openingStock\":10}')" >/dev/null
I=$($Q -c "select id from cloud_docs where company_id='$CO' and coll='inventory'")
stock(){ $Q -c "select (data->>'stock')::numeric(14,0) from cloud_docs where company_id='$CO' and coll='inventory' and id='$I'"; }
adj(){ echo "{\"requestId\":\"$1\",\"itemId\":\"$I\",\"type\":\"$2\",\"qty\":$3,\"reasonType\":\"$4\",\"note\":\"test\"}"; }
eq "opening stock value in the books" "$(bal stock)" 200.00
has "cashier can not adjust" "$(as $C "select stock_adjust('$CO','$(adj $(r) out 1 Lost)')")" NOT_ALLOWED
K=$(r); has "owner removes 2" "$(as $O "select stock_adjust('$CO','$(adj $K out 2 Lost)')")" id
has "same request once" "$(as $O "select stock_adjust('$CO','$(adj $K out 2 Lost)')")" repeat
eq "stock is 8" "$(stock)" 8
eq "journal: stock 160" "$(bal stock)" 160.00
eq "journal: loss 40" "$(bal stock_loss)" 40.00
has "can not remove more than there is" "$(as $O "select stock_adjust('$CO','$(adj $(r) out 99 Lost)')")" STOCK
as $O "select stock_adjust('$CO','$(adj $(r) out 3 Damaged)')" >/dev/null
eq "damaged units keep their value" "$(bal stock)" 160.00
LOT=$($Q -c "select x->>'id' from jsonb_array_elements(cloud_fifo_state('$CO','$I')->'lots') x where (x->>'dmgHeld')::numeric>0")
scr(){ echo "{\"requestId\":\"$(r)\",\"itemId\":\"$I\",\"lotId\":\"$LOT\",\"qty\":$1}"; }
has "can not scrap more than held" "$(as $O "select damaged_scrap('$CO','$(scr 9)')")" STOCK
has "scrap 1" "$(as $O "select damaged_scrap('$CO','$(scr 1)')")" id
eq "journal: stock 140 after scrap" "$(bal stock)" 140.00
SID=$($Q -c "select id from cloud_docs where company_id='$CO' and coll='damaged_scraps' and not deleted")
has "scrap cancelled" "$(as $O "select damaged_scrap_cancel('$CO','$SID')")" id
eq "journal: scrap reversed" "$(bal stock)" 160.00
CNT="{\"id\":\"c1\",\"no\":\"SC-001\",\"lines\":[{\"itemId\":\"$I\",\"counted\":7}]}"
has "count posts the difference" "$(as $O "select stock_count_post('$CO','$CNT')")" '"adjusted": 1'
eq "stock is now the counted figure" "$(stock)" 7
eq "journal: gain of 2 units" "$(bal stock)" 200.00
has "a count posts once" "$(as $O "select stock_count_post('$CO','$CNT')")" "already posted"
put(){ as $O "select cloud_commit('$CO', gen_random_uuid(), '[{\"op\":\"put\",\"coll\":\"$1\",\"id\":\"z\",\"data\":$2}]')"; }
has "browser can not scrap" "$(put damaged_scraps '{"id":"z","qty":1}')" LOCKED
has "browser can not adjust stock" "$(put stock_movements '{"id":"z","source":"audit","qty":5,"type":"in"}')" LOCKED
has "browser can not mark a count posted" "$(put stock_counts '{"id":"z","status":"posted"}')" LOCKED
has "a draft count still saves" "$(put stock_counts '{"id":"z","status":"draft"}')" "{"
$Q -c "set request.jwt.claim.sub='$O'; select lock_set('$CO','all',company_today('$CO'))" >/dev/null
has "lock date stops stock work" "$(as $O "select stock_adjust('$CO','$(adj $(r) in 1 Found)')")" LOCKED
exit $F
