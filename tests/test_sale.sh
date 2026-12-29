#!/bin/bash
# Local test: PGHOST/PGPORT set karke chalayein. Database 'aryana' me schema + functions pehle se load hon.
# 0044 closed the old post_sale_bill to the browser; open it only while this test runs
psql -q -d aryana -c 'grant execute on function post_sale_bill(uuid,jsonb) to authenticated' >/dev/null
trap "psql -q -d aryana -c 'revoke execute on function post_sale_bill(uuid,jsonb) from authenticated' >/dev/null" EXIT
set -u
Q="psql -X -q -t -A -d aryana"
OWNER=11111111-1111-1111-1111-111111111111
CASHIER=22222222-2222-2222-2222-222222222222
OTHER=33333333-3333-3333-3333-333333333333
$Q <<SQL
truncate companies cascade;
insert into companies(id,name,settings,status) values
 ('aaaaaaaa-0000-0000-0000-000000000001','Shop A','{"creditLimitMode":"block"}','active'),
 ('bbbbbbbb-0000-0000-0000-000000000002','Shop B','{}','active');
insert into memberships(company_id,user_id,name,role,perms) values
 ('aaaaaaaa-0000-0000-0000-000000000001','$OWNER','Owner','owner','{}'),
 ('aaaaaaaa-0000-0000-0000-000000000001','$CASHIER','Cashier','cashier',test_perms()),   -- koi perm nahi
 ('bbbbbbbb-0000-0000-0000-000000000002','$OTHER','Other owner','owner','{}');
insert into items(id,company_id,name,stock) values
 ('c0000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','Rice',10),
 ('c0000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','Oil',100);
-- Rice: 2 lots (purana pehle): 4 @ 100, phir 6 @ 120
insert into stock_lots(id,company_id,item_id,source,qty_in,remaining,unit_cost,created_at) values
 (gen_random_uuid(),'aaaaaaaa-0000-0000-0000-000000000001','c0000000-0000-0000-0000-000000000001','opening',4,4,100,now()-interval '2 day'),
 (gen_random_uuid(),'aaaaaaaa-0000-0000-0000-000000000001','c0000000-0000-0000-0000-000000000001','purchase',6,6,120,now()-interval '1 day'),
 (gen_random_uuid(),'aaaaaaaa-0000-0000-0000-000000000001','c0000000-0000-0000-0000-000000000002','opening',100,100,50,now()-interval '2 day');
insert into banks(id,company_id,name) values ('b1000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','Bank X');
insert into parties(id,company_id,kind,name,norm_name,credit_limit) values
 ('d0000000-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001','customer','Ali','ali',1000);
SQL
CO=aaaaaaaa-0000-0000-0000-000000000001
RICE=c0000000-0000-0000-0000-000000000001
run(){ $Q -c "set request.jwt.claim.sub='$1'; select post_sale_bill('$CO','$2'::jsonb);" 2>&1 | grep -v -e '^CONTEXT' -e '^SET$' | tail -1; }
pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; FAILED=1; }; FAILED=0

# 1. Normal sale: 5 Rice @150, 10% line disc? -> disc 0; bill disc 10%; cash 400 + bank 100 ; customer Ali
R=$(run $OWNER '{"idempotency_key":"k1","party_id":"d0000000-0000-0000-0000-000000000001","disc_type":"pct","disc_val":10,"cash_amt":400,"bank_splits":[{"bank_id":"b1000000-0000-0000-0000-000000000001","amount":100}],"items":[{"item_id":"'$RICE'","qty":5,"rate":150}]}')
echo "$R"
[[ "$R" == *'"no": "INV-0001"'* ]] && pass "bill number INV-0001" || fail "bill number"
# 5*150=750, 10% = 75, net 675, paid 500, remaining 175
[[ "$R" == *'"net_total": 675.00'* && "$R" == *'"remaining": 175.00'* ]] && pass "net 675, remaining 175" || fail "totals"
# FIFO cost: 4@100 + 1@120 = 520 => 104 avg
C=$($Q -c "select cost_price from bill_items limit 1"); [[ "$C" == "104.000000" ]] && pass "FIFO cost 104" || fail "FIFO cost ($C)"
S=$($Q -c "select stock from items where id='$RICE'"); [[ "$S" == "5.000000" ]] && pass "stock 10 -> 5" || fail "stock ($S)"
L=$($Q -c "select string_agg(remaining::text, ',' order by created_at) from stock_lots where item_id='$RICE'"); [[ "$L" == "0.000000,5.000000" ]] && pass "lots 0 and 5 left" || fail "lots ($L)"
CB=$($Q -c "select amount from cashbook"); [[ "$CB" == "400.00" ]] && pass "cashbook 400" || fail "cashbook ($CB)"
BB=$($Q -c "select balance from banks"); [[ "$BB" == "100.00" ]] && pass "bank balance 100" || fail "bank ($BB)"
BAL=$($Q -c "select customer_balance('$CO','d0000000-0000-0000-0000-000000000001')"); [[ "$BAL" == "175.00" ]] && pass "customer balance 175" || fail "balance ($BAL)"

# 2. Same key dobara -> duplicate, naya bill nahi
R=$(run $OWNER '{"idempotency_key":"k1","party_id":"d0000000-0000-0000-0000-000000000001","cash_amt":400,"items":[{"item_id":"'$RICE'","qty":5,"rate":150}]}')
N=$($Q -c "select count(*) from bills"); [[ "$R" == *'"duplicate": true'* && "$N" == "1" ]] && pass "double-click: sirf 1 bill" || fail "idempotency ($N)"

# 3. Zyada stock mangna -> error, kuch save nahi, number burn nahi
R=$(run $OWNER '{"cash_amt":9999,"items":[{"item_id":"'$RICE'","qty":6,"rate":150}]}')
[[ "$R" == *"STOCK"* ]] && pass "stock kam: bill reject" || fail "oversell allowed: $R"
S=$($Q -c "select stock from items where id='$RICE'"); L=$($Q -c "select last_no from doc_sequences"); N=$($Q -c "select count(*) from bills")
[[ "$S" == "5.000000" && "$L" == "1" && "$N" == "1" ]] && pass "rollback: stock 5, number 1, bills 1" || fail "rollback ($S/$L/$N)"

# 4. Bina ijazat wala cashier
R=$(run $CASHIER '{"cash_amt":150,"items":[{"item_id":"'$RICE'","qty":1,"rate":150}]}')
[[ "$R" == *"NOT_ALLOWED"* ]] && pass "cashier bina perm: reject" || fail "perm: $R"
$Q -c "update memberships set perms=test_perms('{\"sale.add\":true}') where user_id='$CASHIER'" >/dev/null
R=$(run $CASHIER '{"cash_amt":150,"items":[{"item_id":"'$RICE'","qty":1,"rate":150}]}')
[[ "$R" == *'"no": "INV-0002"'* ]] && pass "cashier perm milne par bill INV-0002" || fail "perm granted: $R"

# 5. walk-in udhaar nahi; credit limit block
R=$(run $OWNER '{"cash_amt":10,"items":[{"item_id":"'$RICE'","qty":1,"rate":150}]}')
[[ "$R" == *"walk-in"* ]] && pass "walk-in udhaar reject" || fail "walk-in: $R"
R=$(run $OWNER '{"party_id":"d0000000-0000-0000-0000-000000000001","cash_amt":0,"items":[{"item_id":"c0000000-0000-0000-0000-000000000002","qty":20,"rate":50}]}')
[[ "$R" == *"CREDIT_LIMIT"* ]] && pass "credit limit block" || fail "credit limit: $R"

# 6. Doosri company ka user data nahi dekh sakta (RLS)
$Q -c "grant usage on schema public to authenticated; grant select on all tables in schema public to authenticated;" >/dev/null
SEEN=$($Q -c "set role authenticated; set request.jwt.claim.sub='$OTHER'; select count(*) from bills;" | tail -1)
MINE=$($Q -c "set role authenticated; set request.jwt.claim.sub='$OWNER'; select count(*) from bills;" | tail -1)
$Q -c "set role authenticated; set request.jwt.claim.sub='$OWNER'; update bills set net_total=1;" >/dev/null 2>&1
CH=$($Q -c "select count(*) from bills where net_total=1")
[[ "$SEEN" == "0" && "$MINE" == "2" ]] && pass "RLS: Shop B ko 0 bills, Shop A owner ko 2" || fail "RLS ($SEEN/$MINE)"
[[ "$CH" == "0" ]] && pass "browser seedha bill badal nahi sakta" || fail "direct write changed $CH bills"

# 7. CONCURRENCY: 40 log ek sath, har ek 1 Oil. Stock 100 - 0 => sab 40 chalen, number sab alag
$Q -c "update items set stock=10 where id='c0000000-0000-0000-0000-000000000002'; update stock_lots set remaining=10 where item_id='c0000000-0000-0000-0000-000000000002'; update items set stock=100 where false;" >/dev/null
cat > /var/tmp/pgtest/conc.sql <<EOF
\set k random(1,1000000000)
set request.jwt.claim.sub='$OWNER';
select post_sale_bill('$CO', ('{"idempotency_key":"c'||:k||'","cash_amt":50,"items":[{"item_id":"c0000000-0000-0000-0000-000000000002","qty":1,"rate":50}]}')::jsonb);
EOF
pgbench -n -d aryana -c 40 -t 1 -f /var/tmp/pgtest/conc.sql >/var/tmp/pgtest/bench.txt 2>&1
OK=$($Q -c "select count(*) from bills where status='posted' and id in (select bill_id from bill_items where item_id='c0000000-0000-0000-0000-000000000002') and idempotency_key like 'c%'")
DUP=$($Q -c "select count(*)-count(distinct no) from bills")
ST=$($Q -c "select stock from items where id='c0000000-0000-0000-0000-000000000002'")
echo "      (10 stock, 40 log ek sath: successful bills=$OK, duplicate numbers=$DUP, stock bacha=$ST)"
[[ "$OK" == "10" && "$DUP" == "0" && "$ST" == "0.000000" ]] && pass "40 simultaneous: sirf 10 bike, 0 duplicate number, stock kabhi minus nahi" || fail "concurrency"
GAPS=$($Q -c "select max(substring(no from '[0-9]+')::int) - count(*) from bills")
[[ "$GAPS" == "0" ]] && pass "numbers gapless: INV-0001..INV-$(printf %04d $($Q -c 'select count(*) from bills'))" || fail "gaps ($GAPS)"
exit $FAILED
