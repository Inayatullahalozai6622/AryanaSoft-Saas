#!/bin/bash
# The screens never read a table directly (the browser role has no right to). 0033 gives them functions instead.
Q="psql -X -q -t -A -d aryana"
OWNER=11111111-1111-1111-1111-111111111111
OTHER=33333333-3333-3333-3333-333333333333
CO=aaaaaaaa-0000-0000-0000-000000000001
F=0; pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }
has(){ [[ "$2" == *"$3"* ]] && pass "$1" || fail "$1 -> $2"; }
as(){ $Q -c "set role authenticated; set request.jwt.claim.sub='$1'; $2" 2>&1 | grep -v -e '^SET$' -e '^CONTEXT'; }
SRC="$(dirname "$0")/../src"
R=$(grep -rnE "supabase\.from\(\"(sales|sale_lines|purchases|purchase_lines|products|product_lists|partners|journal_entries)\"" "$SRC" || true)
[[ -z "$R" ]] && pass "no screen reads a new table directly" || fail "direct table read: $R"
T="sales, purchases, products, product_lists"
restore(){ $Q -c "grant select, references, trigger on $T to authenticated" >/dev/null 2>&1; $Q -c "delete from product_lists where company_id='$CO' and name='Lookup Unit'" >/dev/null 2>&1; }
trap restore EXIT
$Q -c "update companies set status='active', trial_ends=null, features='{}' where id='$CO'; insert into product_lists (company_id,kind,name) values ('$CO','unit','Lookup Unit') on conflict do nothing; revoke all on $T from authenticated, anon" >/dev/null
has "a direct read is refused" "$(as $OWNER "select count(*) from products")" "permission denied"
has "list entries can be read through the function" "$(as $OWNER "select product_list_entries('$CO','unit')")" "Lookup Unit"
R=$(as $OWNER "select product_save('$CO','{\"name\":\"Lookup Item\",\"purchasePrice\":1,\"salePrice\":2}')->'product'->>'id'")
D=$($Q -c "select doc_id from products where company_id='$CO' and id='$R'")
has "an item is found by its screen id" "$(as $OWNER "select product_ref('$CO','$D')")" "$R"
[[ "$(as $OWNER "select coalesce(bill_version('$CO', gen_random_uuid()), -1)")" == "-1" ]] && pass "an unknown bill has no version" || fail "unknown bill version"
has "another shop's user is refused" "$(as $OTHER "select product_ref('$CO','$D')")" "NOT_ALLOWED"
as $OWNER "select product_delete('$CO','$R')" >/dev/null
exit $F
