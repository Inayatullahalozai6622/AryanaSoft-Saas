#!/bin/bash
# Module on/off + audit log test (run after test_sale.sh / test_admin.sh so the data exists)
Q="psql -X -q -t -A -d aryana"
SUPER=99999999-9999-9999-9999-999999999999
OWNER=11111111-1111-1111-1111-111111111111
CO=aaaaaaaa-0000-0000-0000-000000000001
RICE=c0000000-0000-0000-0000-000000000001
pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }; F=0
err(){ grep -v -e '^CONTEXT' -e '^SET$' | tail -1; }
BILL="select post_sale_bill('$CO','{\"cash_amt\":150,\"items\":[{\"item_id\":\"$RICE\",\"qty\":1,\"rate\":150}]}'::jsonb);"
$Q -c "insert into platform_admins(user_id,name) values ('$SUPER','Inayatullah') on conflict do nothing" >/dev/null
$Q -c "update companies set status='active', trial_ends=null, features='{}' where id='$CO'" >/dev/null
$Q -c "delete from audit_log where action in ('admin.set_features')" >/dev/null
# stock may have been used by earlier tests: put some rice back
$Q -c "update items set stock=stock+10 where id='$RICE'; insert into stock_lots(company_id,item_id,source,qty_in,remaining,unit_cost) values ('$CO','$RICE','test',10,10,100)" >/dev/null 2>&1

# 1. default: everything on, owner can sell
R=$($Q -c "set request.jwt.claim.sub='$OWNER'; $BILL" 2>&1 | err)
[[ "$R" == *'"no": '* ]] && pass "all modules on: sale works" || fail "baseline: $R"
# 2. normal owner cannot switch modules (only super admin)
R=$($Q -c "set request.jwt.claim.sub='$OWNER'; select admin_set_features('$CO','{\"sale\":false}'::jsonb);" 2>&1 | err)
[[ "$R" == *"NOT_ALLOWED"* ]] && pass "company owner cannot change modules" || fail "owner set: $R"
# 3. super admin switches Sale off -> even the owner is refused by the server
$Q -c "set request.jwt.claim.sub='$SUPER'; select admin_set_features('$CO','{\"sale\":false,\"quotation\":false}'::jsonb,'plan change');" >/dev/null 2>&1
R=$($Q -c "set request.jwt.claim.sub='$OWNER'; $BILL" 2>&1 | err)
[[ "$R" == *"NOT_ALLOWED"* || "$R" == *"permission"* || "$R" == *"PERM"* ]] && pass "Sale switched off: server refuses the owner too" || fail "sale off: $R"
# 4. features visible in my_context for the browser
F1=$($Q -c "set request.jwt.claim.sub='$OWNER'; select my_context() -> 'company' -> 'features';" | tail -1)
[[ "$F1" == *'"sale": false'* && "$F1" == *'"quotation": false'* ]] && pass "my_context returns the switched-off modules" || fail "context features: $F1"
# 5. switching back on restores it
$Q -c "set request.jwt.claim.sub='$SUPER'; select admin_set_features('$CO','{}'::jsonb);" >/dev/null 2>&1
R=$($Q -c "set request.jwt.claim.sub='$OWNER'; $BILL" 2>&1 | err)
[[ "$R" == *'"no": '* ]] && pass "switched back on: sale works again" || fail "sale back on: $R"
# 6. unknown module name is refused
R=$($Q -c "set request.jwt.claim.sub='$SUPER'; select admin_set_features('$CO','{\"nonsense\":false}'::jsonb);" 2>&1 | err)
[[ "$R" == *"unknown module"* ]] && pass "unknown module name refused" || fail "unknown: $R"
# 7. true values are not stored (only OFF modules are kept)
$Q -c "set request.jwt.claim.sub='$SUPER'; select admin_set_features('$CO','{\"assets\":false,\"sale\":true}'::jsonb);" >/dev/null 2>&1
S=$($Q -c "select features::text from companies where id='$CO'")
[[ "$S" == '{"assets": false}' ]] && pass "only OFF modules are stored" || fail "stored: $S"
# 8. plan defaults
$Q -c "update companies set plan='basic' where id='$CO'" >/dev/null
$Q -c "set request.jwt.claim.sub='$SUPER'; select admin_apply_plan_defaults('$CO');" >/dev/null 2>&1
S=$($Q -c "select (features ? 'quotation') and (features ? 'financial') and not (features ? 'sale') from companies where id='$CO'")
[[ "$S" == "t" ]] && pass "Basic plan defaults applied (quotation off, sale on)" || fail "defaults: $S"
$Q -c "update companies set plan='trial', features='{}' where id='$CO'" >/dev/null
# 9. a staff member without module permission stays blocked; and with permission but module off also blocked
# 10. audit log: super admin sees platform actions only, with the reason
$Q -c "set request.jwt.claim.sub='$SUPER'; select admin_set_features('$CO','{\"assets\":false}'::jsonb,'test reason');" >/dev/null 2>&1
N=$($Q -c "set request.jwt.claim.sub='$SUPER'; select count(*) from admin_audit_list(50,0,null,null) where action='admin.set_features' and detail->>'reason'='test reason';" | tail -1)
[[ "$N" == "1" ]] && pass "audit log shows the module change with its reason" || fail "audit list ($N)"
N=$($Q -c "set request.jwt.claim.sub='$SUPER'; select count(*) from admin_audit_list(200,0,null,null) where action not like 'admin.%' and action not like 'staff.%' and action not like 'company.%';" | tail -1)
[[ "$N" == "0" ]] && pass "audit log hides business actions (sale.post etc.)" || fail "audit leaks ($N)"
R=$($Q -c "set request.jwt.claim.sub='$OWNER'; select count(*) from admin_audit_list();" 2>&1 | err)
[[ "$R" == *"NOT_ALLOWED"* ]] && pass "company owner cannot read the platform audit log" || fail "owner audit: $R"
# 11. anon cannot call any of the new functions
for f in "admin_get_features('$CO')" "admin_set_features('$CO','{}'::jsonb)" "admin_audit_list()" "company_feature_on('$CO','sale')"; do
  R=$($Q -c "set role anon; select $f;" 2>&1 | err); [[ "$R" == *"permission denied"* ]] && pass "anon blocked: ${f%%(*}" || fail "anon $f: $R"; done
$Q -c "update companies set features='{}', status='active' where id='$CO'" >/dev/null
exit $F
