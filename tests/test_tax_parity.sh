#!/bin/bash
# The browser's tax rule (src/lib/tax.ts) against the server's (tax_calc, migration 0021) on thousands of random and edge cases: zero tolerance.
# Needs: npx vitest (see tests/engine/run.sh), python3, psql. Run after the migrations are applied to the aryana database.
cd "$(dirname "$0")/.."
Q="psql -X -q -t -A -d aryana"
F=0; pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }
is(){ [[ "$2" == "$3" ]] && pass "$1" || fail "$1 -> got '$2', wanted '$3'"; }
rm -f /tmp/tax_cases.csv
TAX_OUT=/tmp/tax_cases.csv TZ=UTC npx vitest run tests/ui/tax.test.ts --environment jsdom >/dev/null 2>&1
[ -s /tmp/tax_cases.csv ] && pass "the browser produced its answers" || { fail "no case file (is vitest installed?)"; exit 1; }
N=$(grep -c "" /tmp/tax_cases.csv)
$Q <<SQL >/dev/null
drop table if exists tax_parity; create table tax_parity(a numeric, r numeric, inc boolean, net numeric, tax numeric, gross numeric);
\copy tax_parity from '/tmp/tax_cases.csv' csv
SQL
is "all $N cases are in the database" "$($Q -c "select count(*) from tax_parity")" "$N"
is "cases where the server's net, tax or total differs from the browser's" "$($Q -c "select count(*) from tax_parity p, lateral (select tax_calc(p.a, p.r, p.inc) c) x where (x.c->>'net')::numeric <> p.net or (x.c->>'tax')::numeric <> p.tax or (x.c->>'gross')::numeric <> p.gross")" "0"
is "...of which inclusive prices" "$($Q -c "select count(*) from tax_parity p, lateral (select tax_calc(p.a, p.r, p.inc) c) x where p.inc and (x.c->>'tax')::numeric <> p.tax")" "0"
$Q -c "drop table tax_parity" >/dev/null
[ $F = 0 ] && exit 0 || exit 1
