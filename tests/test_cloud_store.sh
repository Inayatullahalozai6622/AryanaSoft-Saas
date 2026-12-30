#!/bin/bash
# Cloud Store test: save, conflict, numbering, isolation, permissions, retry safety
. "$(dirname "$0")/old_path_open.sh"
Q="psql -X -q -t -A -d aryana"
OWNER=11111111-1111-1111-1111-111111111111
CO=aaaaaaaa-0000-0000-0000-000000000001
pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }; F=0
err(){ grep -v -e '^CONTEXT' -e '^SET$' | tail -1; }
u(){ echo "set request.jwt.claim.sub='$OWNER'; "; }
b(){ cat /proc/sys/kernel/random/uuid; }
$Q -c "update companies set status='active', trial_ends=null, features='{}' where id='$CO'" >/dev/null
$Q -c "delete from cloud_docs where company_id='$CO'; delete from doc_counters where company_id='$CO'; delete from cloud_batches where company_id='$CO'; delete from cloud_clock where company_id='$CO'" >/dev/null

# 1 create + load
R=$($Q -c "$(u) select cloud_commit('$CO','$(b)','[{\"coll\":\"testlist\",\"id\":\"c1\",\"op\":\"put\",\"data\":{\"id\":\"c1\",\"name\":\"Ali\"},\"base\":null}]'::jsonb)->'results'->0->>'rev'" 2>&1 | err)
[[ "$R" == "1" ]] && pass "new record saved with revision 1" || fail "create: $R"
R=$($Q -c "$(u) select cloud_load('$CO')->'colls'->'testlist'->'docs'->0->'data'->>'name'" | tail -1)
[[ "$R" == "Ali" ]] && pass "load returns the record" || fail "load: $R"
# 2 update with correct base
R=$($Q -c "$(u) select cloud_commit('$CO','$(b)','[{\"coll\":\"testlist\",\"id\":\"c1\",\"op\":\"put\",\"data\":{\"id\":\"c1\",\"name\":\"Ali K\"},\"base\":1}]'::jsonb)->'results'->0->>'rev'" 2>&1 | err)
[[ "$R" == "2" ]] && pass "update with right base works" || fail "update: $R"
# 3 stale base -> conflict, nothing saved
R=$($Q -c "$(u) select cloud_commit('$CO','$(b)','[{\"coll\":\"testlist\",\"id\":\"c1\",\"op\":\"put\",\"data\":{\"id\":\"c1\",\"name\":\"STALE\"},\"base\":1},{\"coll\":\"testlist\",\"id\":\"c2\",\"op\":\"put\",\"data\":{\"id\":\"c2\",\"name\":\"X\"},\"base\":null}]'::jsonb)" 2>&1 | err)
[[ "$R" == *CONFLICT* ]] && pass "stale save refused (CONFLICT)" || fail "conflict: $R"
N=$($Q -c "select count(*) from cloud_docs where company_id='$CO' and id='c2'"); [[ "$N" == "0" ]] && pass "conflict batch saved nothing (all or nothing)" || fail "partial save $N"
# 4 numbering: two bills with same number -> second renumbered
TODAY=$($Q -c "select company_today('$CO')")
BD="\"date\":\"$TODAY\",\"items\":[{\"itemId\":\"i\",\"name\":\"X\",\"qty\":1,\"rate\":10,\"amount\":10}],\"subTotal\":10,\"discAmt\":0,\"netTotal\":10"
mk(){ echo "[{\"coll\":\"bills\",\"id\":\"$1\",\"op\":\"put\",\"data\":{\"id\":\"$1\",\"type\":\"sale\",\"no\":\"INV-0001\",$BD},\"base\":null}]"; }
$Q -c "$(u) select cloud_commit('$CO','$(b)','$(mk b1)'::jsonb)" >/dev/null 2>&1
R=$($Q -c "$(u) select cloud_commit('$CO','$(b)','$(mk b2)'::jsonb)->'renumbered'->0->>'no'" 2>&1 | err)
[[ "$R" == "INV-0002" ]] && pass "duplicate number moved to next free (INV-0002)" || fail "renum: $R"
R=$($Q -c "$(u) select cloud_commit('$CO','$(b)','$(mk b3)'::jsonb)->'renumbered'->0->>'no'" 2>&1 | err)
[[ "$R" == "INV-0003" ]] && pass "third duplicate gets INV-0003" || fail "renum3: $R"
# purchase has its own line
R=$($Q -c "$(u) select cloud_commit('$CO','$(b)','[{\"coll\":\"bills\",\"id\":\"p1\",\"op\":\"put\",\"data\":{\"id\":\"p1\",\"type\":\"purchase\",\"no\":\"INV-0001\",$BD},\"base\":null}]'::jsonb)->'renumbered'->0->>'no'" 2>&1 | err)
[[ "$R" == "PUR-0001" ]] && pass "purchase has its own counter and prefix (PUR-0001), separate from sale numbers" || fail "purchase line: $R"
# 5 retry same batch not applied twice
BID=$(b)
$Q -c "$(u) select cloud_commit('$CO','$BID','[{\"coll\":\"testlist\",\"id\":\"c9\",\"op\":\"put\",\"data\":{\"id\":\"c9\"},\"base\":null}]'::jsonb)" >/dev/null 2>&1
R=$($Q -c "$(u) select cloud_commit('$CO','$BID','[{\"coll\":\"testlist\",\"id\":\"c9\",\"op\":\"put\",\"data\":{\"id\":\"c9\"},\"base\":null}]'::jsonb)->>'duplicate'" 2>&1 | err)
[[ "$R" == "true" ]] && pass "retry of the same batch is harmless" || fail "dup batch: $R"
# 6 delete + changes feed
R=$($Q -c "$(u) select cloud_commit('$CO','$(b)','[{\"coll\":\"testlist\",\"id\":\"c9\",\"op\":\"del\",\"base\":1}]'::jsonb)->'results'->0->>'deleted'" 2>&1 | err)
[[ "$R" == "true" ]] && pass "delete works" || fail "del: $R"
R=$($Q -c "$(u) select count(*) from jsonb_array_elements(cloud_changes('$CO',0)->'rows') r where r->>'id'='c9' and (r->>'deleted')::boolean" | tail -1)
[[ "$R" == "1" ]] && pass "changes feed carries deletions" || fail "feed: $R"
# 7 local-only collection refused
R=$($Q -c "$(u) select cloud_commit('$CO','$(b)','[{\"coll\":\"staff_users\",\"id\":\"x\",\"op\":\"put\",\"data\":{\"a\":1},\"base\":null}]'::jsonb)" 2>&1 | err)
[[ "$R" == *NOT_ALLOWED* ]] && pass "staff_users cannot be written through the store" || fail "local-only: $R"
# 8 other company / stranger blocked
R=$($Q -c "set request.jwt.claim.sub='77777777-7777-7777-7777-777777777777'; select cloud_load('$CO')" 2>&1 | err)
[[ "$R" == *NOT_ALLOWED* ]] && pass "non-member cannot load" || fail "stranger load: $R"
R=$($Q -c "set request.jwt.claim.sub='77777777-7777-7777-7777-777777777777'; select cloud_commit('$CO','$(b)','[]'::jsonb)" 2>&1 | err)
[[ "$R" == *NOT_ALLOWED* ]] && pass "non-member cannot save" || fail "stranger save: $R"
# 9 module off blocks
$Q -c "update companies set features='{\"expenses\":false}' where id='$CO'" >/dev/null
R=$($Q -c "$(u) select cloud_commit('$CO','$(b)','[{\"coll\":\"expenses\",\"id\":\"c5\",\"op\":\"put\",\"data\":{\"id\":\"c5\"},\"base\":null}]'::jsonb)" 2>&1 | err)
[[ "$R" == *NOT_ALLOWED* ]] && pass "switched-off module refused by server" || fail "feature: $R"
$Q -c "update companies set features='{}' where id='$CO'" >/dev/null
# 10 suspended
$Q -c "update companies set status='suspended' where id='$CO'" >/dev/null
R=$($Q -c "$(u) select cloud_commit('$CO','$(b)','[]'::jsonb)" 2>&1 | err)
[[ "$R" == *SUSPENDED* ]] && pass "suspended company cannot save" || fail "suspended: $R"
$Q -c "update companies set status='active' where id='$CO'" >/dev/null
# 10b staff permission on bills
S=22222222-2222-2222-2222-222222222222
$Q -c "update memberships set perms=test_perms('{}') where user_id='$S'" >/dev/null
R=$($Q -c "set request.jwt.claim.sub='$S'; select cloud_commit('$CO','$(b)','$(mk st1)'::jsonb)" 2>&1 | err)
[[ "$R" == *"permission"* ]] && pass "staff without sale.add cannot save a sale bill" || fail "staff noperm: $R"
$Q -c "update memberships set perms=test_perms('{\"sale.add\":true}') where user_id='$S'" >/dev/null
R=$($Q -c "set request.jwt.claim.sub='$S'; select cloud_commit('$CO','$(b)','$(mk st2)'::jsonb)->'results'->0->>'rev'" 2>&1 | err)
[[ "$R" == "1" ]] && pass "staff with sale.add can save a sale bill" || fail "staff perm: $R"
R=$($Q -c "set request.jwt.claim.sub='$S'; select cloud_commit('$CO','$(b)','[{\"coll\":\"cashbook\",\"id\":\"k1\",\"op\":\"put\",\"data\":{\"id\":\"k1\",\"amt\":5},\"base\":null}]'::jsonb)->'results'->0->>'rev'" 2>&1 | err)
[[ "$($Q -c "select count(*) from cloud_docs where company_id='$CO' and coll='cashbook' and id='k1'")" == "0" ]] && pass "staff can not add a cashbook line from the browser (0044)" || fail "staff cashbook: $R"
R=$($Q -c "set request.jwt.claim.sub='$S'; select cloud_commit('$CO','$(b)','[{\"coll\":\"year_closings\",\"id\":\"y\",\"op\":\"put\",\"data\":{\"a\":1},\"base\":null}]'::jsonb)" 2>&1 | err)
[[ "$R" == *"only the owner"* ]] && pass "staff cannot touch owner-only data" || fail "owner-only: $R"
# 11 anon blocked; direct table write blocked
R=$($Q -c "set role anon; select cloud_load('$CO')" 2>&1 | err); [[ "$R" == *"permission denied"* ]] && pass "anon blocked" || fail "anon: $R"
R=$($Q -c "$(u) set role authenticated; insert into cloud_docs(company_id,coll,id,data,chg) values ('$CO','x','y','{}',1)" 2>&1 | err)
[[ "$R" == *"permission denied"* || "$R" == *"row-level"* ]] && pass "direct table insert blocked" || fail "direct insert: $R"
# 12 concurrency: 30 parallel saves of the same number -> all distinct
$Q -c "delete from cloud_docs where company_id='$CO' and coll='bills'; delete from doc_counters where company_id='$CO' and key in ('sale','purchase')" >/dev/null
for i in $(seq 1 30); do ( $Q -c "$(u) select cloud_commit('$CO','$(b)','$(mk par$i)'::jsonb)" >/dev/null 2>&1 ) & done; wait
R=$($Q -c "select count(*)||'/'||count(distinct data->>'no') from cloud_docs where company_id='$CO' and coll='bills' and not deleted")
[[ "$R" == "30/30" ]] && pass "30 users at once: 30 bills, 30 different numbers" || fail "parallel: $R"
exit $F
