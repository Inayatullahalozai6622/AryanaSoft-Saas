#!/bin/bash
# Supabase jaisa maahol: browser 'authenticated' ya 'anon' role se aata hai (superuser se nahi). Pehle test_sale.sh chalayein.
# 0044 closed the old post_sale_bill to the browser; open it only while this test runs
psql -q -d aryana -c 'grant execute on function post_sale_bill(uuid,jsonb) to authenticated' >/dev/null
trap "psql -q -d aryana -c 'revoke execute on function post_sale_bill(uuid,jsonb) from authenticated' >/dev/null" EXIT
Q="psql -X -q -t -A -d aryana"
OWNER=11111111-1111-1111-1111-111111111111
OTHER=33333333-3333-3333-3333-333333333333
CO=aaaaaaaa-0000-0000-0000-000000000001
RICE=c0000000-0000-0000-0000-000000000001
pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }; F=0
err(){ grep -v -e '^CONTEXT' -e '^SET$' | tail -1; }
as(){ $Q -c "set role $1; set request.jwt.claim.sub='$2'; $3" 2>&1 | err; }
$Q -c "update companies set status='active' where id='$CO'" >/dev/null
SALE="select post_sale_bill('$CO','{\"cash_amt\":150,\"items\":[{\"item_id\":\"$RICE\",\"qty\":1,\"rate\":150}]}'::jsonb);"

R=$(as authenticated $OWNER "$SALE"); [[ "$R" == *'"no": '* ]] && pass "login-shuda owner: sale bill chalta hai (authenticated role se)" || fail "authenticated sale: $R"
R=$(as anon "" "$SALE"); [[ "$R" == *"permission denied"* ]] && pass "bina login (anon): sale bill band" || fail "anon sale: $R"
R=$(as authenticated $OTHER "$SALE"); [[ "$R" == *"NOT_ALLOWED"* ]] && pass "doosri company ka owner meri company me bill nahi bana sakta" || fail "cross-company: $R"
R=$(as authenticated $OWNER "select next_doc_no('$CO','sale','INV',4);"); [[ "$R" == *"permission denied"* ]] && pass "next_doc_no bahar se band (number chura nahi sakte)" || fail "next_doc_no open: $R"
R=$(as authenticated $OWNER "select customer_balance('$CO','d0000000-0000-0000-0000-000000000001');"); [[ "$R" == *"permission denied"* ]] && pass "customer_balance bahar se band" || fail "balance open: $R"
R=$(as authenticated $OWNER "insert into bills(company_id,kind,no,party_name,bill_date,sub_total,net_total,remaining) values ('$CO','sale','HACK','x',current_date,1,1,1);"); [[ "$R" == *"row-level security"* ]] && pass "browser seedha bill INSERT nahi kar sakta" || fail "direct insert: $R"
CB1=$($Q -c "select count(*) from cashbook"); as authenticated $OWNER "delete from cashbook;" >/dev/null; CB2=$($Q -c "select count(*) from cashbook")
[[ "$CB1" == "$CB2" && "$CB1" != "0" ]] && pass "browser cashbook delete nahi kar sakta ($CB1 entries salamat)" || fail "direct delete ($CB1 -> $CB2)"
as authenticated $OWNER "update items set stock=999999 where company_id='$CO';" >/dev/null; BIG=$($Q -c "select count(*) from items where stock=999999")
[[ "$BIG" == "0" ]] && pass "browser seedha stock nahi badal sakta" || fail "direct stock changed"
R=$(as authenticated $OTHER "select count(*) from items;"); [[ "$R" == "0" ]] && pass "doosri company ko items nazar nahi aate" || fail "item leak: $R"
R=$(as anon "" "select count(*) from items;"); [[ "$R" == "0" || "$R" == *"permission denied"* ]] && pass "anon ko kuch nazar nahi aata" || fail "anon leak: $R"
exit $F
