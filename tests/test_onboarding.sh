#!/bin/bash
# Company banana, login ke baad profile, staff. Pehle run_all_tests.sh ka database tayyar hona chahiye.
Q="psql -X -q -t -A -d aryana"
A=aaaa1111-0000-0000-0000-00000000000a; B=bbbb2222-0000-0000-0000-00000000000b; S1=cccc3333-0000-0000-0000-0000000000c1
S2=cccc3333-0000-0000-0000-0000000000c2; S3=cccc3333-0000-0000-0000-0000000000c3; S4=cccc3333-0000-0000-0000-0000000000c4
pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }; F=0
err(){ grep -v -e '^CONTEXT' -e '^SET$' -e '^RESET$' | tail -1; }
as(){ $Q -c "set role $1; set request.jwt.claim.sub='$2'; $3" 2>&1 | err; }
$Q -c "truncate companies cascade" >/dev/null

R=$(as anon "" "select company_code_available('inayat-shop');"); [[ "$R" == "t" ]] && pass "code khaali hai (bina login ke pooch sakte hain)" || fail "avail: $R"
R=$(as anon "" "select company_code_available('A b');"); [[ "$R" == "f" ]] && pass "ghalat shakal wala code: nahi" || fail "bad code: $R"
R=$(as anon "" "select create_company('x-shop','X','owner1','X');"); [[ "$R" == *"permission denied"* ]] && pass "bina login company nahi ban sakti" || fail "anon create: $R"

R=$(as authenticated $A "select create_company('inayat-shop','Inayat Shop','Inayat','Inayat Khan','{\"currency\":\"AFN\",\"fyStartMonth\":3}');")
[[ "$R" == *'"has_company": true'* && "$R" == *'"role": "owner"'* && "$R" == *'"username": "inayat"'* ]] && pass "company ban gayi, banane wala owner hai, username chhota (lowercase)" || fail "create: $R"
T=$($Q -c "select status||'/'||(trial_ends - current_date)||'/'||max_users||'/'||fy_start_month||'/'||currency from companies where code='inayat-shop'")
[[ "$T" == "trial/14/3/3/AFN" ]] && pass "14 din ka trial, 3 users ki had, saal March se, currency AFN" || fail "defaults: $T"
R=$(as anon "" "select company_code_available('inayat-shop');"); [[ "$R" == "f" ]] && pass "ab ye code khaali nahi" || fail "taken: $R"
R=$(as authenticated $A "select create_company('second-shop','Second','inayat2','I');"); [[ "$R" == *"ALREADY"* ]] && pass "ek account ki ek hi company" || fail "second co: $R"
R=$(as authenticated $B "select create_company('INAYAT-SHOP','Copy','bob','Bob');"); [[ "$R" == *"CODE_TAKEN"* ]] && pass "wahi code doosra nahi le sakta (capital se bhi nahi)" || fail "dup code: $R"
R=$(as authenticated $B "select create_company('b','Tiny','bob','Bob');"); [[ "$R" == *"VALIDATION"* ]] && pass "chhota/ghalat code reject" || fail "short code: $R"

CO=$($Q -c "select id from companies where code='inayat-shop'")
R=$(as authenticated $A "select my_context();")
[[ "$R" == *'"code": "inayat-shop"'* && "$R" == *'"active": true'* && "$R" == *'"staff": [{'* ]] && pass "login ke baad my_context: company, active, staff list" || fail "ctx: $R"
R=$(as authenticated $B "select my_context();"); [[ "$R" == *'"has_company": false'* ]] && pass "jis ki company nahi usay 'has_company: false'" || fail "no company ctx: $R"
R=$(as anon "" "select my_context();"); [[ "$R" == *"permission denied"* ]] && pass "bina login my_context band" || fail "anon ctx: $R"

# staff
R=$(as authenticated $A "select staff_add('$CO','$S1','Cashier1','Ali Cashier','cashier','{\"sale.add\":true}');"); [[ ${#R} -ge 36 ]] && pass "owner ne cashier jora" || fail "staff add: $R"
R=$(as authenticated $S1 "select staff_add('$CO','$S2','hack','Hack','manager');"); [[ "$R" == *"NOT_ALLOWED"* ]] && pass "cashier staff nahi jod sakta" || fail "cashier add: $R"
R=$(as authenticated $A "select staff_add('$CO','$S2','cashier1','Dup','cashier');"); [[ "$R" == *"EXISTS"* ]] && pass "same username dobara nahi" || fail "dup username: $R"
R=$(as authenticated $A "select staff_add('$CO','$S2','owner2','Boss','owner');"); [[ "$R" == *"role galat"* ]] && pass "staff ko 'owner' role nahi diya ja sakta" || fail "owner role: $R"
R=$(as authenticated $A "select staff_add('$CO','$A','selfie','Me','manager');"); [[ "$R" == *"EXISTS"* ]] && pass "ek account do baar member nahi" || fail "same acct: $R"
as authenticated $A "select staff_add('$CO','$S2','shop.man','Manager','manager');" >/dev/null
R=$(as authenticated $A "select staff_add('$CO','$S3','fourth','Fourth','salesman');"); [[ "$R" == *"LIMIT"* ]] && pass "3 users ki had: chautha reject" || fail "limit: $R"
# permissions milti hain
R=$(as authenticated $S1 "select my_context();"); [[ "$R" == *'"role": "cashier"'* && "$R" == *'"sale.add": true'* ]] && pass "cashier ko apni role aur ijazat milti hai" || fail "cashier ctx: $R"
# doosri company ka user (B) apni company banaye, A ke staff ko nahi dekh sakta
as authenticated $B "select create_company('bobs-shop','Bob Shop','bob','Bob');" >/dev/null
N=$($Q -c "set role authenticated; set request.jwt.claim.sub='$B'; select count(*) from memberships;" | tail -1); [[ "$N" == "1" ]] && pass "Bob sirf apna member dekhta hai (A ke 3 nahi)" || fail "rls members: $N"
R=$(as authenticated $B "select staff_update('$CO',(select id from memberships where username='cashier1'),null,null,null,'disabled');"); [[ "$R" == *"NOT_ALLOWED"* ]] && pass "doosri company ka owner meri staff nahi chhed sakta" || fail "cross staff: $R"
# disable
as authenticated $A "select staff_update('$CO',(select id from memberships where username='cashier1'),null,null,null,'disabled');" >/dev/null
R=$(as authenticated $S1 "select my_context();"); [[ "$R" == *"DISABLED"* ]] && pass "band kiya gaya staff login ke baad bhi andar nahi aa sakta" || fail "disabled: $R"
R=$(as authenticated $A "select staff_update('$CO',(select id from memberships where role='owner' and company_id='$CO'),null,'cashier');"); [[ "$R" == *"NOT_ALLOWED"* ]] && pass "owner ko demote nahi kar sakte" || fail "demote: $R"
# naye company par trial/active wale sale bill ke rules chalte hain
R=$($Q -c "select company_is_active('$CO')"); [[ "$R" == "t" ]] && pass "trial wali nayi company active hai (bill ban sakte hain)" || fail "active: $R"
exit $F
