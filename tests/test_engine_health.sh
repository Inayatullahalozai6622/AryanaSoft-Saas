#!/bin/bash
# Server costing state + stock health check (migration 0016)
Q="psql -X -q -t -A -d aryana"
OWNER=11111111-1111-1111-1111-111111111111
S=22222222-2222-2222-2222-222222222222
CO=aaaaaaaa-0000-0000-0000-000000000001
F=0; pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }
$Q -c "update companies set status='active', trial_ends=null, features='{}', settings='{\"timezone\":\"UTC\"}'::jsonb where id='$CO'; update memberships set perms='{}', status='active' where user_id='$S'" >/dev/null
$Q -c "delete from cloud_docs where company_id='$CO'; delete from doc_counters where company_id='$CO'; delete from cloud_batches where company_id='$CO'; delete from cloud_clock where company_id='$CO'" >/dev/null
call(){ $Q -c "set request.jwt.claim.sub='${AS:-$OWNER}'; select $1" 2>&1 | grep -vE "^SET$"; }
has(){ [[ "$2" == *"$3"* ]] && pass "$1" || fail "$1 -> $2"; }
is(){ [[ "$2" == "$3" ]] && pass "$1" || fail "$1 -> got '$2', wanted '$3'"; }
ins(){ $Q -c "insert into cloud_docs(company_id,coll,id,data,rev,chg) values ('$CO','$1','$2',\$j\$$3\$j\$::jsonb,1,${4:-1}) on conflict (company_id,coll,id) do update set data=excluded.data" >/dev/null; }
st(){ $Q -c "select cloud_fifo_state('$CO','it1',${1:-null},'2026-12-20','UTC')->>'$2'"; }

# item: opening 10 @ 5.00; purchase 20 @ 7.50 (bill discount 10); sale of 12 (FIFO: 10 @ 5 + 2 @ 7.25)
ins inventory it1 '{"id":"it1","name":"Rice","openingStock":10,"openingCost":5,"createdAt":"2026-01-01T08:00:00.000Z"}' 1
ins bills p1 '{"id":"p1","no":"PUR-0001","type":"purchase","date":"2026-02-01","createdAt":"2026-02-01T09:00:00.000Z","discAmt":10,"items":[{"itemId":"it1","qty":20,"rate":7.5}]}' 2
ins bills s1 '{"id":"s1","no":"INV-0001","type":"sale","date":"2026-02-10","createdAt":"2026-02-10T09:00:00.000Z","items":[{"itemId":"it1","qty":12,"rate":20,"cp":4.7,"lots":[{"lotId":"O|it1","qty":10},{"lotId":"P|p1","qty":2}]}]}' 3
is "stock = 10 + 20 - 12 = 18" "$(st null stock)" "18"
is "the purchase discount is spread into the cost (7.5 x 20 = 150, less 10 = 140, so 7 each) and the stock value is 18 x 7 = 126" "$(st null value)" "126"
is "average cost = 7" "$(st null avgCost)" "7"
is "the sale of 12 cost 10 x 5 + 2 x 7 = 64" "$(st null saleLineCost | python3 -c "import sys,json; print(json.load(sys.stdin)['s1'])")" "64"
is "asking for an earlier date (as on 2026-01-15) gives only the opening stock" "$(st "'2026-01-15'" stock)" "10"
$Q -c "insert into cloud_docs(company_id,coll,id,data,rev,chg) values ('$CO','cost_method_log','m1','{\"effective\":\"2026-03-01\",\"method\":\"avg\"}'::jsonb,1,4)" >/dev/null
is "after switching to Average the stock quantity is unchanged" "$(st null stock)" "18"
is "...and the method in force today is reported" "$(st null costMethod)" "avg"
$Q -c "delete from cloud_docs where company_id='$CO' and coll='cost_method_log'" >/dev/null

# ---- health check ----
ins inventory it1 '{"id":"it1","name":"Rice","openingStock":10,"openingCost":5,"createdAt":"2026-01-01T08:00:00.000Z","stock":18,"stockValue":126,"avgCost":7,"dmgStock":0,"dmgValue":0}' 1
ins bills s1 '{"id":"s1","no":"INV-0001","type":"sale","date":"2026-02-10","createdAt":"2026-02-10T09:00:00.000Z","items":[{"itemId":"it1","qty":12,"rate":20,"cp":5.333333333333333,"lots":[{"lotId":"O|it1","qty":10},{"lotId":"P|p1","qty":2}]}]}' 3
R=$(call "stock_health('$CO')"); has "a consistent item has no problems" "$R" '"problems_found": 0'
ins inventory it1 '{"id":"it1","name":"Rice","openingStock":10,"openingCost":5,"createdAt":"2026-01-01T08:00:00.000Z","stock":18,"stockValue":126.01,"avgCost":7,"dmgStock":0,"dmgValue":0}' 1
R=$(call "stock_health('$CO')"); has "a stock value that is off by 0.01 IS caught" "$R" '"what": "stockValue"'
ins inventory it1 '{"id":"it1","name":"Rice","openingStock":10,"openingCost":5,"createdAt":"2026-01-01T08:00:00.000Z","stock":18,"stockValue":126.004,"avgCost":7,"dmgStock":0,"dmgValue":0}' 1
R=$(call "stock_health('$CO')"); has "a difference below half a cent (0.004) is not reported" "$R" '"problems_found": 0'
R=$(call "stock_health('$CO', 0.001)"); has "...unless the tolerance is made tighter" "$R" '"problems_found": 1'
ins inventory it1 '{"id":"it1","name":"Rice","openingStock":10,"openingCost":5,"createdAt":"2026-01-01T08:00:00.000Z","stock":17,"stockValue":126,"avgCost":7,"dmgStock":0,"dmgValue":0}' 1
R=$(call "stock_health('$CO')"); has "a wrong stock quantity is caught" "$R" '"what": "stock"'
ins inventory it1 '{"id":"it1","name":"Rice","openingStock":10,"openingCost":5,"createdAt":"2026-01-01T08:00:00.000Z","stock":18,"stockValue":126,"avgCost":7,"dmgStock":0,"dmgValue":0}' 1
ins bills s1 '{"id":"s1","no":"INV-0001","type":"sale","date":"2026-02-10","createdAt":"2026-02-10T09:00:00.000Z","items":[{"itemId":"it1","qty":12,"rate":20,"cp":5.34,"lots":[{"lotId":"O|it1","qty":10},{"lotId":"P|p1","qty":2}]}]}' 3
R=$(call "stock_health('$CO')"); has "a sale whose written cost is 0.08 off (5.34 x 12 = 64.08 against 64) is caught" "$R" '"what": "saleLineCost"'
AS=$S has "only the Owner can run the health check" "$(AS=$S call "stock_health('$CO')")" "only the Owner"
exit $F
