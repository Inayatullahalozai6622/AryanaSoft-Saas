#!/bin/bash
# Migration 0024: STOCK AND COST BELONG TO THE SERVER. After every save that touches an item the server recomputes it with the costing engine and
# writes the stock / cost / value itself; the figures the browser sends are replaced; a difference is logged; a save the history makes impossible is refused.
# All saves are sent as the browser role (authenticated). Run after test_sale.sh (shops and users).
. "$(dirname "$0")/old_path_open.sh"
Q="psql -X -q -t -A -d aryana"
OWNER=11111111-1111-1111-1111-111111111111
CO=aaaaaaaa-0000-0000-0000-000000000001
F=0; pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }
has(){ [[ "$2" == *"$3"* ]] && pass "$1" || fail "$1 -> $2"; }
is(){ [[ "$2" == "$3" ]] && pass "$1" || fail "$1 -> got '$2', wanted '$3'"; }
val(){ $Q -c "$1" 2>&1; }
b(){ cat /proc/sys/kernel/random/uuid; }
ts(){ sleep 0.02; date -u +%Y-%m-%dT%H:%M:%S.%3NZ; }   # the browser always sends createdAt; the engine orders the lots by it
TODAY=$($Q -c "select company_today('$CO')")
commit(){ $Q -c "set role authenticated; set request.jwt.claim.sub='$OWNER'; select cloud_commit('$CO','$(b)','$1'::jsonb)" 2>&1 | grep -v '^SET$' | grep -v '^CONTEXT'; }
$Q -c "truncate journal_lines, journal_entries; delete from products where company_id='$CO'; delete from product_lists where company_id='$CO'" >/dev/null
item(){ $Q -c "set role authenticated; set request.jwt.claim.sub='$OWNER'; select product_save('$CO', \$j\$$1\$j\$::jsonb)" 2>&1 | grep -v '^SET$'; }
doc(){ val "select data->>'$3' from cloud_docs where company_id='$CO' and coll='$1' and id='$2' and not deleted"; }
rev(){ val "select rev from cloud_docs where company_id='$CO' and coll='$1' and id='$2'"; }
jdoc(){ val "select data::text from cloud_docs where company_id='$CO' and coll='$1' and id='$2' and not deleted"; }
OVR(){ val "select count(*) from audit_log where company_id='$CO' and action='stock.server_override'"; }
# a bill line the way the browser sends it, with the figures the browser says
line(){ echo "{\"itemId\":\"$1\",\"name\":\"$2\",\"qty\":$3,\"rate\":$4,\"amount\":$5$6}"; }
bill(){ # id type date lines-json total [base] [extra-json-fields]
  echo "{\"coll\":\"bills\",\"id\":\"$1\",\"op\":\"put\",\"base\":${6:-null},\"data\":{\"id\":\"$1\",\"no\":\"N-$1\",\"type\":\"$2\",\"date\":\"$3\",\"createdAt\":\"$(ts)\",\"items\":[$4],\"subTotal\":$5,\"discAmt\":0,\"netTotal\":$5$7}}"; }
inv(){ # item-id base stock avg value  -> an inventory put that carries the browser's figures (the item's other fields as the server has them)
  python3 -c "import sys,json; d=json.loads(sys.argv[1]); d['stock']=float(sys.argv[3]); d['avgCost']=float(sys.argv[4]); d['cp']=float(sys.argv[4]); d['stockValue']=float(sys.argv[5]); print(json.dumps({'coll':'inventory','id':sys.argv[2],'op':'put','base':int(sys.argv[6]),'data':d}))" "$(jdoc inventory $1 x)" "$1" "$2" "$3" "$4" "$5"; }

# ---------- start clean
$Q -c "update companies set status='active', trial_ends=null, features='{}' where id='$CO'; delete from cloud_docs where company_id='$CO'; delete from doc_counters where company_id='$CO'; delete from cloud_batches where company_id='$CO'; delete from cloud_clock where company_id='$CO'; delete from audit_log where action='stock.server_override'" >/dev/null

R=$(item '{"name":"Rice","unit":"Kg","purchasePrice":20,"salePrice":30,"openingStock":10}')
A=$(val "select id from cloud_docs where company_id='$CO' and coll='inventory' and data->>'name'='Rice' and not deleted")
is "the item starts with its opening stock 10 at cost 20 (made by the server command)" "$(doc inventory $A stock)|$(doc inventory $A avgCost)" "10.000|20.0000"

# ---------- a purchase: the browser sends WRONG figures, the server replaces them
REV=$(rev inventory $A)
OPS="[$(bill p1 purchase $TODAY "$(line $A Rice 5 22 110)" 110),$(python3 -c "
import json,sys; d=json.loads('''$(jdoc inventory $A x)'''); d['stock']=999; d['avgCost']=1; d['cp']=1; d['stockValue']=1
print(json.dumps({'coll':'inventory','id':'$A','op':'put','base':$REV,'data':d}))")]"
R=$(commit "$OPS"); has "a purchase of 5 at 22 is saved even though the browser claimed stock 999" "$R" '"chg"'
is "the stock is the server's: 10 + 5 = 15 (not the browser's 999)" "$(doc inventory $A stock)" "15"
is "the stock value is the server's: 10 x 20 + 5 x 22 = 310 (not the browser's 1)" "$(doc inventory $A stockValue)" "310"
is "the cost is the server's average (310 / 15 = 20.666667), not 1" "$(val "select round((data->>'avgCost')::numeric, 6) from cloud_docs where company_id='$CO' and coll='inventory' and id='$A'")" "20.666667"
is "the difference was written to the audit log (one entry, what the browser said and what the server computed)" "$(OVR)" "1"
is "...with the browser's figure" "$(val "select detail->'figures'->'stock'->>'browser' from audit_log where company_id='$CO' and action='stock.server_override' order by id desc limit 1")" "999"
is "...and the server's" "$(val "select detail->'figures'->'stock'->>'server' from audit_log where company_id='$CO' and action='stock.server_override' order by id desc limit 1")" "15"

# ---------- a sale with no lots and a wrong cost: the server gives it its lots and its real cost
REV=$(rev inventory $A)
R=$(commit "[$(bill s1 sale $TODAY "$(line $A Rice 3 30 90 ',"cp":999')" 90),$(inv $A 12 20.666667 310 $REV)]")
has "a sale of 3 is saved (the browser's cost 999 and its stock 12 are wrong)" "$R" '"chg"'
is "the cost on the sale line is the real FIFO cost (the opening lot: 20), not 999" "$(val "select data->'items'->0->>'cp' from cloud_docs where company_id='$CO' and coll='bills' and id='s1'")" "20"
is "the sale line got its lots (taken from the opening lot)" "$(val "select data->'items'->0->'lots'->0->>'qty' from cloud_docs where company_id='$CO' and coll='bills' and id='s1'")" "3"
is "the stock is 15 - 3 = 12" "$(doc inventory $A stock)" "12"
is "the stock value follows the lots: 7 x 20 + 5 x 22 = 250" "$(doc inventory $A stockValue)" "250"

# ---------- the browser is RIGHT: the server writes nothing a second time (no false conflict later)
N_OVR=$(OVR); S1REV=$(rev bills s1); IREV=$(rev inventory $A); S1=$(jdoc bills s1 x); NOTE=$(python3 -c "
import json; d=json.loads('''$S1'''); d['comments']='checked'; print(json.dumps({'coll':'bills','id':'s1','op':'put','base':$S1REV,'data':d}))")
R=$(commit "[$NOTE,$(inv $A 12 "$(doc inventory $A avgCost)" 250 $IREV)]")
has "a harmless edit of the sale, with the stock figures exactly as the server has them, is saved" "$R" '"chg"'
is "the sale was written once (revision +1: the server did not rewrite it)" "$(rev bills s1)" "$((S1REV+1))"
is "the item was written once (revision +1: the server did not rewrite it)" "$(rev inventory $A)" "$((IREV+1))"
is "no difference was logged (the browser agreed with the server): the count did not move" "$(OVR)" "$N_OVR"

# ---------- impossible changes are refused
R=$(commit "[$(bill s2 sale $TODAY "$(line $A Rice 1000 30 30000)" 30000)]")
has "a sale of 1000 when 12 are left is refused" "$R" "short by"
is "...nothing of it was saved" "$(val "select count(*) from cloud_docs where company_id='$CO' and coll='bills' and id='s2'")" "0"
R=$(commit "[$(bill s3 sale $TODAY "$(line $A Rice 12 30 360)" 360)]"); has "selling the last 12 is fine (stock down to exactly zero)" "$R" '"chg"'
is "...stock 0" "$(doc inventory $A stock)" "0"
P1REV=$(rev bills p1)
R=$(commit "[{\"coll\":\"bills\",\"id\":\"p1\",\"op\":\"del\",\"base\":$P1REV}]")
has "cancelling the purchase the sales already used is refused (the stock it gave is gone)" "$R" "short by"
is "...the purchase is still there" "$(val "select count(*) from cloud_docs where company_id='$CO' and coll='bills' and id='p1' and not deleted")" "1"

# ---------- other documents that touch an item
M=$(b)
R=$(commit "[{\"coll\":\"stock_movements\",\"id\":\"$M\",\"op\":\"put\",\"base\":null,\"data\":{\"id\":\"$M\",\"itemId\":\"$A\",\"qty\":4,\"type\":\"in\",\"source\":\"audit\",\"date\":\"$TODAY\",\"note\":\"stock take\",\"createdAt\":\"$(ts)\"}}]")
has "a stock take (found 4 pieces) is saved" "$R" '"chg"'
is "the item's stock followed (0 + 4)" "$(doc inventory $A stock)" "4"
is "...and its value is what the engine says (the found pieces are valued at the last cost, 22: 4 x 22 = 88)" "$(doc inventory $A stockValue)" "$(val "select (cloud_fifo_state('$CO','$A',null,'$TODAY',null))->>'value'")"
is "...(and that is 88)" "$(doc inventory $A stockValue)" "88"
R=$(commit "[$(bill s4 sale $TODAY "$(line zzz Ghost 1 10 10)" 10)]"); has "a bill that names an item that does not exist does not break the save" "$R" '"chg"'

R=$(item '{"name":"Beans","unit":"Kg","purchasePrice":8,"salePrice":12,"openingStock":6}')
B=$(val "select id from cloud_docs where company_id='$CO' and coll='inventory' and data->>'name'='Beans' and not deleted")
R=$(commit "[{\"coll\":\"cost_method_log\",\"id\":\"cm1\",\"op\":\"put\",\"base\":null,\"data\":{\"id\":\"cm1\",\"effective\":\"2026-01-01\",\"method\":\"avg\",\"createdAt\":\"2026-01-01T00:00:00.000Z\"}}]")
has "the owner switches the cost method to Average (it touches every item)" "$R" '"chg"'
is "...Rice is still 4 pieces" "$(doc inventory $A stock)" "4"
is "...Beans is still 6 pieces at 8 (48)" "$(doc inventory $B stock)|$(doc inventory $B stockValue)" "6.000|48.0000000"

# ---------- the health check agrees with what the server wrote
$Q -c "insert into memberships(company_id,user_id,name,role,perms) values ('$CO','$OWNER','Owner','owner','{}') on conflict do nothing" >/dev/null
HC=$($Q -c "set request.jwt.claim.sub='$OWNER'; select stock_health('$CO')->>'problems_found'" 2>&1 | grep -v '^SET$')
is "the stock health check (every item against its history) finds 0 problems" "$HC" "0"
is "every stock figure in the shop is exactly what the engine says (2 items)" "$(val "select count(*) from cloud_docs i where i.company_id='$CO' and i.coll='inventory' and not i.deleted and i.id <> '__blob__' and (i.data->>'stock')::float8 = (cloud_fifo_state('$CO', i.id, null, '$TODAY', null)->>'stock')::float8")" "2"
is "the helpers are not open to the browser" "$($Q -c "set role authenticated; set request.jwt.claim.sub='$OWNER'; select cloud_recompute_items('$CO', array['$A'], '$OWNER', 1)" 2>&1 | grep -c 'permission denied')" "1"

[ $F = 0 ] && exit 0 || exit 1
