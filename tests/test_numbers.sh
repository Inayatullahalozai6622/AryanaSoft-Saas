#!/bin/bash
# Document numbers are given by the server (migration 0012)
. "$(dirname "$0")/old_path_open.sh"
Q="psql -X -q -t -A -d aryana"
OWNER=11111111-1111-1111-1111-111111111111
CO=aaaaaaaa-0000-0000-0000-000000000001
CO2=aaaaaaaa-0000-0000-0000-000000000002
F=0; pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }
b(){ cat /proc/sys/kernel/random/uuid; }
$Q -c "update companies set status='active', trial_ends=null where id in ('$CO')" >/dev/null
# a second, empty shop for the "each shop counts on its own" check
OWNER2=77777777-7777-7777-7777-777777777777
$Q -c "insert into auth.users(id) values ('$OWNER2') on conflict do nothing; insert into companies(id, name, code, status) values ('$CO2','Second Shop','SECOND','active') on conflict (id) do update set status='active', settings='{}'::jsonb; insert into memberships(company_id, user_id, name, role, status) select '$CO2', '$OWNER2', 'Owner Two', 'owner', 'active' where not exists (select 1 from memberships where company_id='$CO2'); delete from cloud_docs where company_id='$CO2'; delete from doc_counters where company_id='$CO2'; delete from cloud_clock where company_id='$CO2'" >/dev/null
$Q -c "delete from cloud_docs where company_id='$CO'; delete from doc_counters where company_id='$CO'; delete from cloud_batches where company_id='$CO'; delete from cloud_clock where company_id='$CO'; update companies set settings='{}'::jsonb where id='$CO'" >/dev/null
TODAY=$($Q -c "select company_today('$CO')")
commit(){ $Q -c "set request.jwt.claim.sub='${AS:-$OWNER}'; select cloud_commit('${CID:-$CO}','$(b)','$1'::jsonb)" 2>&1; }
cpay(){ echo "{\"id\":\"$1\",\"refNo\":\"$2\",\"customerId\":\"c1\",\"mode\":\"receive\",\"method\":\"cash\",\"amount\":100,\"grossAmount\":100,\"deduction\":0,\"date\":\"$TODAY\"$3}"; }
op(){ echo "{\"coll\":\"$1\",\"id\":\"$2\",\"op\":\"put\",\"base\":${4:-null},\"data\":$3}"; }
no_of(){ $Q -c "select data->>'${3:-refNo}' from cloud_docs where company_id='${CID:-$CO}' and coll='$1' and id='$2' and not deleted"; }
is(){ [[ "$2" == "$3" ]] && pass "$1" || fail "$1 -> got '$2', wanted '$3'"; }

R=$(commit "[$(op customer_payments a1 "$(cpay a1 PAY-0001)")]")
is "first payment of a new shop is PAY-0001" "$(no_of customer_payments a1)" "PAY-0001"
R=$(commit "[$(op customer_payments a2 "$(cpay a2 PAY-9999)")]")
is "a wrong number suggested by the browser is replaced by the next number" "$(no_of customer_payments a2)" "PAY-0002"
[[ "$R" == *'"was": "PAY-9999"'* && "$R" == *'"no": "PAY-0002"'* ]] && pass "...and the browser is told (so the screen, cashbook text and receipt show the real number)" || fail "renumbered answer: $R"
R=$(commit "[$(op customer_payments a3 "$(cpay a3 PAY-0003)"),$(op customer_payments a4 "$(cpay a4 PAY-0003)")]")
is "two new payments in one save get 3 and 4 (first)" "$(no_of customer_payments a3)" "PAY-0003"
is "two new payments in one save get 3 and 4 (second)" "$(no_of customer_payments a4)" "PAY-0004"
R=$(commit "[$(op customer_payments a1 "$(cpay a1 PAY-0777)" 1)]")
is "an existing payment keeps its number even if the browser sends another" "$(no_of customer_payments a1)" "PAY-0001"
# cancel keeps the number and the number is never used again
R=$(commit "[{\"coll\":\"customer_payments\",\"id\":\"a4\",\"op\":\"del\",\"base\":1},$(op cancelled_payments a4 "$(cpay a4 PAY-0004 ',"kind":"customer","cancelled":true,"cancelReason":"wrong"')")]")
is "a cancelled payment keeps its number" "$(no_of cancelled_payments a4)" "PAY-0004"
R=$(commit "[$(op customer_payments a5 "$(cpay a5 PAY-0004)")]")
is "a cancelled number is never reused" "$(no_of customer_payments a5)" "PAY-0005"
# a refused save wastes no number
R=$(commit "[$(op customer_payments a6 "$(cpay a6 PAY-0006)"),$(op customer_payments a7 "$(cpay a7 PAY-0007 | sed 's/"amount":100/"amount":0/')")]")
[[ "$R" == *"above zero"* ]] && pass "a bad save is refused as a whole" || fail "refused: $R"
R=$(commit "[$(op customer_payments a6 "$(cpay a6 PAY-0006)")]")
is "a refused save wasted no number" "$(no_of customer_payments a6)" "PAY-0006"

# supplier payment + its customer-side copy share one number
VIA="[$(op supplier_payments s1 "{\"id\":\"s1\",\"refNo\":\"SPY-0001\",\"supplierId\":\"s9\",\"mode\":\"send\",\"method\":\"customer\",\"customerId\":\"c1\",\"amount\":50,\"grossAmount\":50,\"deduction\":0,\"date\":\"$TODAY\"}"),$(op customer_payments s1c "$(cpay s1c SPY-0099 ',"viaSupplier":true,"supplierPayId":"s1"')")]"
R=$(commit "$VIA")
is "supplier payments have their own counter (SPY-0001)" "$(no_of supplier_payments s1)" "SPY-0001"
is "the customer-side copy takes the supplier payment's number" "$(no_of customer_payments s1c)" "SPY-0001"
is "...and did not use up a customer payment number" "$(no_of customer_payments a8 >/dev/null; commit "[$(op customer_payments a8 "$(cpay a8 PAY-0008)")]" >/dev/null; no_of customer_payments a8)" "PAY-0007"

# each shop counts on its own
R=$(CID=$CO2 AS=$OWNER2 commit "[$(op customer_payments x1 "$(cpay x1 PAY-0001)")]")
is "a second shop starts from PAY-0001 on its own" "$(CID=$CO2 no_of customer_payments x1)" "PAY-0001"
is "...and the first shop is not affected" "$($Q -c "select last from doc_counters where company_id='$CO' and key='cust_payment'")" "7"

# a shop with old data (before this update) continues after its highest number
$Q -c "insert into cloud_docs(company_id, coll, id, data, rev, chg) values ('$CO','sale_returns','old1','{\"id\":\"old1\",\"refNo\":\"SRT-0041\"}',1,900000)" >/dev/null
R=$(commit "[$(op sale_returns r1 "{\"id\":\"r1\",\"refNo\":\"SRT-0001\"}")]" )
no_of sale_returns r1 >/dev/null
echo "$R" | grep -q "ERROR" && echo "   (sale return needs a real bill; checking the counter directly)" 
$Q -c "delete from doc_counters where company_id='$CO' and key='sale_return'; select 1" >/dev/null
is "counter starts after the highest existing number (SRT-0042)" "$($Q -c "select cloud_next_number('$CO','sale_return')")" "SRT-0042"

# prefix and length come from the options saved on the server
$Q -c "set request.jwt.claim.sub='$OWNER'; select save_company_settings('$CO', '{\"numbering\":{\"quotationPrefix\":\"qt\",\"poPrefix\":\"ORD\",\"padLength\":6}}'::jsonb)" >/dev/null
R=$(commit "[$(op quotations q1 "{\"id\":\"q1\",\"no\":\"QTN-0001\"}")]")
is "quotation uses the saved prefix and length" "$(no_of quotations q1 no)" "QT-000001"
R=$(commit "[$(op purchase_orders o1 "{\"id\":\"o1\",\"no\":\"PO-0001\"}")]")
is "purchase order uses its saved prefix" "$(no_of purchase_orders o1 no)" "ORD-000001"
R=$(commit "[$(op quotations q2 "{\"id\":\"q2\",\"no\":\"QTN-0001\"}")]")
is "the next quotation continues the count" "$(no_of quotations q2 no)" "QT-000002"
$Q -c "set request.jwt.claim.sub='$OWNER'; select save_company_settings('$CO', '{\"numbering\":{\"quotationPrefix\":\"bad prefix!\",\"padLength\":99}}'::jsonb)" >/dev/null
R=$(commit "[$(op quotations q3 "{\"id\":\"q3\",\"no\":\"x\"}")]")
is "a bad prefix / length falls back to the defaults" "$(no_of quotations q3 no)" "QTN-0003"
$Q -c "update companies set settings='{}'::jsonb where id='$CO'" >/dev/null

# numbers longer than the padding are kept whole (a plain lpad would cut 10000 to 1000 and repeat numbers)
$Q -c "update doc_counters set last = 9998 where company_id='$CO' and key='cust_payment'" >/dev/null
commit "[$(op customer_payments z1 "$(cpay z1 PAY-0001)")]" >/dev/null; commit "[$(op customer_payments z2 "$(cpay z2 PAY-0001)")]" >/dev/null; commit "[$(op customer_payments z3 "$(cpay z3 PAY-0001)")]" >/dev/null
is "9999 is still 4 digits" "$(no_of customer_payments z1)" "PAY-9999"
is "10000 is kept whole, not cut to 1000" "$(no_of customer_payments z2)" "PAY-10000"
is "and the next one continues (10001)" "$(no_of customer_payments z3)" "PAY-10001"
is "no two payments share a number" "$($Q -c "select count(*) - count(distinct data->>'refNo') from cloud_docs where company_id='$CO' and coll='customer_payments' and not deleted")" "0"
$Q -c "delete from doc_counters where company_id='$CO' and key='cust_payment'; insert into doc_counters values ('$CO','cust_payment',7)" >/dev/null

# nobody outside the server can touch the counters (row security hides them even where a table right exists)
SEEN=$($Q -c "set role authenticated; set request.jwt.claim.sub='$OWNER'; select count(*) from doc_counters" 2>&1 | grep -E "^[0-9]+$|denied" | head -1)
$Q -c "set role authenticated; set request.jwt.claim.sub='$OWNER'; update doc_counters set last = 0" >/dev/null 2>&1
LAST=$($Q -c "select last from doc_counters where company_id='$CO' and key='cust_payment'")
[[ ( "$SEEN" == "0" || "$SEEN" == *denied* ) && "$LAST" == "7" ]] && pass "browsers can not read or change the counters" || fail "counters are exposed (saw: $SEEN, counter now $LAST)"
exit $F
