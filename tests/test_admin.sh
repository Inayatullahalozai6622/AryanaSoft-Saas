#!/bin/bash
# Super admin test. Pehle test_sale.sh chala lein (company aur data wahi se aata hai).
Q="psql -X -q -t -A -d aryana"
SUPER=99999999-9999-9999-9999-999999999999
OWNER=11111111-1111-1111-1111-111111111111
CO=aaaaaaaa-0000-0000-0000-000000000001
RICE=c0000000-0000-0000-0000-000000000001
pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }; F=0
err(){ grep -v -e '^CONTEXT' -e '^SET$' | tail -1; }
$Q -c "delete from audit_log where action='admin.update_company'" >/dev/null
$Q -c "insert into platform_admins(user_id,name) values ('$SUPER','Inayatullah') on conflict do nothing" >/dev/null
$Q -c "update companies set status='active' where id='$CO'" >/dev/null

# 1. Company ka aam owner super admin function nahi chala sakta
R=$($Q -c "set request.jwt.claim.sub='$OWNER'; select count(*) from admin_list_companies();" 2>&1 | err)
[[ "$R" == *"NOT_ALLOWED"* ]] && pass "company owner super admin list nahi dekh sakta" || fail "owner list: $R"
# 2. Super admin ko list milti hai (2 companies), lekin us me paisa nahi
N=$($Q -c "set request.jwt.claim.sub='$SUPER'; select count(*) from admin_list_companies();" | tail -1)
[[ "$N" == "2" ]] && pass "super admin ko 2 companies nazar aayin" || fail "list count ($N)"
# 3. Super admin seedha bills nahi dekh sakta (RLS), sirf functions se
$Q -c "grant select on all tables in schema public to authenticated" >/dev/null
B=$($Q -c "set role authenticated; set request.jwt.claim.sub='$SUPER'; select count(*) from bills;" | tail -1)
[[ "$B" == "0" ]] && pass "super admin seedha bills nahi parh sakta (privacy)" || fail "super sees bills ($B)"
# 4. Suspend -> sale bill band
$Q -c "set request.jwt.claim.sub='$SUPER'; select admin_update_company('$CO','suspended',null,null,null,'payment nahi mili');" >/dev/null 2>&1
R=$($Q -c "set request.jwt.claim.sub='$OWNER'; select post_sale_bill('$CO','{\"cash_amt\":150,\"items\":[{\"item_id\":\"$RICE\",\"qty\":1,\"rate\":150}]}'::jsonb);" 2>&1 | err)
[[ "$R" == *"COMPANY_SUSPENDED"* ]] && pass "suspend ke baad naya bill band" || fail "suspend: $R"
# 5. Activate -> dobara chalta hai
$Q -c "set request.jwt.claim.sub='$SUPER'; select admin_update_company('$CO','active');" >/dev/null 2>&1
R=$($Q -c "set request.jwt.claim.sub='$OWNER'; select post_sale_bill('$CO','{\"cash_amt\":150,\"items\":[{\"item_id\":\"$RICE\",\"qty\":1,\"rate\":150}]}'::jsonb);" 2>&1 | err)
[[ "$R" == *'"no": '* ]] && pass "activate ke baad bill dobara ban gaya" || fail "activate: $R"
# 6. Trial khatam
$Q -c "set request.jwt.claim.sub='$SUPER'; select admin_update_company('$CO','trial',null,current_date-1);" >/dev/null 2>&1
R=$($Q -c "set request.jwt.claim.sub='$OWNER'; select post_sale_bill('$CO','{\"cash_amt\":150,\"items\":[{\"item_id\":\"$RICE\",\"qty\":1,\"rate\":150}]}'::jsonb);" 2>&1 | err)
[[ "$R" == *"COMPANY_SUSPENDED"* ]] && pass "trial ki tareekh guzar gayi: bill band" || fail "trial: $R"
# 7. Har super admin amal ka nishan
A=$($Q -c "select count(*) from audit_log where action='admin.update_company'")
[[ "$A" == "3" ]] && pass "3 admin amal audit_log me likhe gaye" || fail "audit ($A)"
# 8. Ghalat user suspend nahi kar sakta
R=$($Q -c "set request.jwt.claim.sub='$OWNER'; select admin_update_company('$CO','active');" 2>&1 | err)
[[ "$R" == *"NOT_ALLOWED"* ]] && pass "company owner khud ko unsuspend nahi kar sakta" || fail "self-unsuspend: $R"
exit $F
