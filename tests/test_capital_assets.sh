#!/bin/bash
# Migration 0042: investment / withdrawal and assets. Run after test_expenses_banks.sh.
Q="psql -X -q -t -A -d aryana"
OWNER=11111111-1111-1111-1111-111111111111
CASHIER=22222222-2222-2222-2222-222222222222
CO=aaaaaaaa-0000-0000-0000-000000000001
F=0; pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }
has(){ [[ "$2" == *"$3"* ]] && pass "$1" || fail "$1 -> $2"; }
is(){ [[ "$2" == "$3" ]] && pass "$1" || fail "$1 -> got '$2', wanted '$3'"; }
val(){ $Q -c "$1" 2>&1; }
as(){ $Q -c "set role authenticated; set request.jwt.claim.sub='$1'; $2" 2>&1 | grep -v -e '^SET$' -e '^CONTEXT'; }
rid(){ cat /proc/sys/kernel/random/uuid; }
acc(){ val "select coalesce(sum(debit-credit),0)::float8 from journal_lines l join accounts a on a.id=l.account_id where l.company_id='$CO' and a.system_key='$1'"; }
cash(){ val "select money_have('$CO','cash')::float8"; }
CLEAN="truncate journal_lines, journal_entries; delete from capital_entries where company_id='$CO'; delete from shop_assets where company_id='$CO'; delete from money_versions where company_id='$CO'; delete from accounting_locks; delete from cloud_docs where company_id='$CO'; update companies set status='active', trial_ends=null, features='{}', settings='{}' where id='$CO'"
$Q -c "$CLEAN" >/dev/null
C(){ as ${2:-$OWNER} "select capital_create('$CO', jsonb_build_object('requestId','$(rid)',$1))"; }
has "no money, no withdrawal" "$(C "'kind','withdrawal','title','Home','amount',10,'method','cash'")" "not enough money"
has "investment" "$(C "'kind','investment','title','Start','amount',1000,'method','cash'")" '"INV-0001"'
has "withdrawal" "$(C "'kind','withdrawal','title','Home','amount',100,'method','cash'")" '"WDR-0001"'
is "cash, capital, drawings" "$(cash)/$(acc capital)/$(acc drawings)" "900/-1000/100"
has "staff refused" "$(C "'kind','investment','title','x','amount',1,'method','cash'" $CASHIER)" "NOT_ALLOWED"
I=$(val "select id from capital_entries where company_id='$CO' and kind='investment'"); W=$(val "select id from capital_entries where company_id='$CO' and kind='withdrawal'")
CH(){ as $OWNER "select capital_change('$CO','$1',$2,'$3',$4)"; }
has "edit needs a reason" "$(CH $W 1 '' "'{\"title\":\"Home\",\"amount\":50,\"method\":\"cash\"}'::jsonb")" "reason"
CH $W 1 'wrong amount' "'{\"title\":\"Home\",\"amount\":50,\"method\":\"cash\"}'::jsonb" >/dev/null
is "withdrawal edited" "$(cash)/$(acc drawings)" "950/50"
has "investment can not be cancelled once spent" "$(CH $I 1 'mistake' null)" "not enough money"
has "cancel withdrawal" "$(CH $W 2 'mistake' null)" "cancelled"
is "back" "$(cash)/$(acc drawings)" "1000/0"
A(){ as $OWNER "select asset_create('$CO', jsonb_build_object('requestId','$(rid)','title','Fridge','amount',$1,'method','cash'))"; }
has "asset can not overdraw" "$(A 2000)" "not enough money"
has "asset bought" "$(A 400)" '"AST-0001"'
ID=$(val "select id from shop_assets where company_id='$CO'")
is "money became an asset" "$(cash)/$(acc fixed_assets)" "600/400"
as $OWNER "select asset_change('$CO','$ID',1,'price',jsonb_build_object('title','Fridge','amount',500,'method','cash'))" >/dev/null
is "asset edited" "$(cash)/$(acc fixed_assets)" "500/500"
has "sold below value" "$(as $OWNER "select asset_sell('$CO','$ID',2,'{\"price\":300,\"method\":\"cash\"}'::jsonb)")" '"saleOut"'
is "loss is an expense" "$(cash)/$(acc fixed_assets)/$(acc expenses)" "800/0/200"
has "a sold asset can not be changed" "$(as $OWNER "select asset_change('$CO','$ID',3,'xxx',null)")" "sold"
has "sale cancelled" "$(as $OWNER "select asset_sale_cancel('$CO','$ID',3,'mistake')")" "active"
is "as before" "$(cash)/$(acc fixed_assets)/$(acc expenses)" "500/500/0"
as $OWNER "select asset_sell('$CO','$ID',4,'{\"price\":650,\"method\":\"cash\"}'::jsonb)" >/dev/null
is "profit is income" "$(cash)/$(acc other_income)" "1150/-150"
commit(){ as $OWNER "select cloud_commit('$CO', gen_random_uuid(), '$1'::jsonb)"; }
has "browser can not delete a server asset" "$(commit "[{\"op\":\"del\",\"coll\":\"assets\",\"id\":\"$ID\",\"base\":$(val "select rev from cloud_docs where company_id='$CO' and coll='assets' and id='$ID'")}]")" "SERVER_BILL"
has "dasti is closed" "$(commit "[{\"op\":\"put\",\"coll\":\"dasti\",\"id\":\"d1\",\"base\":0,\"data\":{\"id\":\"d1\",\"kind\":\"cash\",\"amount\":1}}]")" "ERROR"
as $OWNER "select asset_create('$CO', jsonb_build_object('requestId','$(rid)','title','Desk','amount',100,'method','cash','vendor','Ali','refText','R1'))" >/dev/null
D=$(val "select id from shop_assets where company_id='$CO' and title='Desk'")
is "vendor and reference are kept" "$(val "select (data->>'vendor')||'/'||(data->>'refText') from cloud_docs where company_id='$CO' and coll='assets' and id='$D'")" "Ali/R1"
as $OWNER "select asset_sell('$CO','$D',1,'{\"price\":80,\"method\":\"cash\",\"buyer\":\"Omar\"}'::jsonb)" >/dev/null
is "the sale shows loss and buyer" "$(val "select (data->'saleOut'->>'gainLoss')::float8||'/'||(data->'saleOut'->>'buyer') from cloud_docs where company_id='$CO' and coll='assets' and id='$D'")" "-20/Omar"
is "trial balance is balanced" "$(as $OWNER "select trial_balance('$CO')->>'balanced'")" "true"
$Q -c "$CLEAN" >/dev/null
exit $F
