#!/bin/bash
# Migration 0051: server-only money rows, server-checked Approval PIN
Q="psql -X -q -t -A -d aryana"; CO=cccccccc-0000-0000-0000-000000000051; O=99999999-0000-0000-0000-000000000511; C=99999999-0000-0000-0000-000000000512
F=0
$Q -c "delete from companies where id='$CO'" >/dev/null 2>&1
$Q -c "insert into companies(id,name,settings,status) values('$CO','Pin','{}','active');
 insert into memberships(company_id,user_id,name,role,perms) values('$CO','$O','Boss','owner','{}'),('$CO','$C','c','cashier','{}')" >/dev/null || exit 1
as(){ $Q -c "set role authenticated; set request.jwt.claim.sub='$1'; $2" 2>&1 | grep -v CONTEXT; }
has(){ if [[ "$2" == *"$3"* ]]; then echo "PASS  $1"; else echo "FAIL  $1 -> $2"; F=1; fi; }
can(){ as $C "select has_perm('$CO','sale','edit')"; }
for c in cashbook bank_transactions banks; do has "owner can not write $c from the browser" "$(as $O "select cloud_commit('$CO', gen_random_uuid(), '[{\"op\":\"put\",\"coll\":\"$c\",\"id\":\"z\",\"data\":{\"id\":\"z\",\"balance\":5,\"amount\":5}}]')")" LOCKED; done
has "without a PIN the cashier can not edit" "$(can)" f
has "unlock says no PIN is set" "$(as $C "select approval_unlock('$CO','1234')")" '"set": false'
has "cashier can not set the PIN" "$(as $C "select approval_pin_set('$CO','1234')")" NOT_ALLOWED
has "PIN must be digits" "$(as $O "select approval_pin_set('$CO','ab')")" VALIDATION
as $O "select approval_pin_set('$CO','4321')" >/dev/null
has "wrong PIN" "$(as $C "select approval_unlock('$CO','0000')")" '"ok": false'
has "still closed" "$(can)" f
has "right PIN" "$(as $C "select approval_unlock('$CO','4321')")" '"ok": true'
has "now the edit is allowed" "$(can)" t
$Q -c "update approval_state set granted_until = now() - interval '1 second' where company_id='$CO'" >/dev/null
has "the permission ends" "$(can)" f
for i in 1 2 3 4 5; do as $C "select approval_unlock('$CO','0000')" >/dev/null; done
has "5 wrong tries block, even the right PIN" "$(as $C "select approval_unlock('$CO','4321')")" blocked
has "no table access" "$(as $C "select count(*) from approval_pins" | sed 's/^0$/none/;s/.*permission denied.*/none/')" none
exit $F
