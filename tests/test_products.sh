#!/bin/bash
# Migration 0025: items master on real tables. Every command runs as the browser role. Re-runnable; run after test_sale.sh.
Q="psql -X -q -t -A -d aryana"
OWNER=11111111-1111-1111-1111-111111111111
CASHIER=22222222-2222-2222-2222-222222222222
OTHER=33333333-3333-3333-3333-333333333333
CO=aaaaaaaa-0000-0000-0000-000000000001
F=0; pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }
has(){ [[ "$2" == *"$3"* ]] && pass "$1" || fail "$1 -> $2"; }
is(){ [[ "$2" == "$3" ]] && pass "$1" || fail "$1 -> got '$2', wanted '$3'"; }
val(){ $Q -c "$1" 2>&1; }
as(){ $Q -c "set role authenticated; set request.jwt.claim.sub='$1'; $2" 2>&1 | grep -v -e '^SET$' -e '^CONTEXT'; }
PS(){ as ${2:-$OWNER} "select product_save('$CO', \$j\$$1\$j\$::jsonb)"; }
pid(){ val "select id from products where company_id='$CO' and name='$1'"; }
d(){ val "select data->>'$2' from cloud_docs where company_id='$CO' and coll='inventory' and id='$1' and not deleted"; }
stockacc(){ val "select coalesce(sum(debit-credit),0) from journal_lines l join accounts a on a.id=l.account_id where l.company_id='$CO' and a.system_key='stock'"; }
$Q -c "update companies set status='active', trial_ends=null, features='{}' where id='$CO'; delete from accounting_locks; truncate journal_lines, journal_entries; delete from doc_counters where key='journal'; delete from products where company_id='$CO'; delete from product_lists where company_id='$CO'; delete from tax_rates where company_id='$CO'; delete from cloud_docs where company_id='$CO' and coll in ('inventory','stock_movements','item_categories','item_brands','price_history','bills','dasti','damaged_scraps')" >/dev/null

R=$(PS '{"name":"Solar Panel","code":"SP-1","category":"Solar","brand":"Longi","purchasePrice":"100.25","salePrice":"150","openingStock":"10"}')
has "an item is created" "$R" '"product"'
A=$(pid "Solar Panel")
is "opening stock value is in the books" "$(stockacc)" "1002.50"
is "the old document has the stock" "$(val "select (data->>'stock')::float8 || '/' || (data->>'stockValue')::float8 from cloud_docs where company_id='$CO' and coll='inventory' and id='$A'")" "10/1002.5"
is "one opening movement" "$(val "select count(*) from cloud_docs where coll='stock_movements' and not deleted and data->>'itemId'='$A'")" "1"
is "category and brand reach the old lists" "$(val "select count(*) from cloud_docs where company_id='$CO' and coll in ('item_categories','item_brands') and not deleted")" "2"
has "same name refused (spaces, capitals)" "$(PS '{"name":"solar  PANEL","purchasePrice":1,"salePrice":2}')" "DUPLICATE"
has "same code refused" "$(PS '{"name":"Other","code":"sp-1","purchasePrice":1,"salePrice":2}')" "DUPLICATE"
has "negative price refused" "$(PS '{"name":"X","purchasePrice":1,"salePrice":-2}')" "can not be negative"
has "too many decimals refused" "$(PS '{"name":"X","purchasePrice":"1.00001","salePrice":2}')" "decimal places"
has "unknown unit refused" "$(PS '{"name":"X","unit":"Bag","purchasePrice":1,"salePrice":2}')" "unit list"
has "opening stock without cost refused" "$(PS '{"name":"X","purchasePrice":0,"salePrice":2,"openingStock":3}')" "opening cost"
is "a refused save leaves nothing" "$(val "select count(*) from products where company_id='$CO'")/$(stockacc)" "1/1002.50"

has "a unit can be added" "$(as $OWNER "select product_list_save('$CO','unit','Bag')")" '"Bag"'
TAX=$(as $OWNER "select tax_rate_save('$CO','{\"name\":\"GST 17\",\"rate\":17}'::jsonb)" | sed -E 's/.*"id": "([^"]+)".*/\1/')
has "an item takes a tax rate" "$(PS "{\"id\":\"$A\",\"taxRateId\":\"$TAX\"}")" "$TAX"
is "the old document carries the rate" "$(d $A taxRateId)" "$TAX"
has "a tax rate used by an item can not be deleted" "$(as $OWNER "select tax_rate_remove('$CO','$TAX')")" "in use"
has "an unknown tax rate is refused" "$(PS "{\"id\":\"$A\",\"taxRateId\":\"$A\"}")" "tax rate does not exist"

PS "{\"id\":\"$A\",\"openingStock\":4}" >/dev/null
is "opening correction: books follow" "$(stockacc)" "401.00"
is "...and the stock" "$(d $A stock)" "4.000"
PS "{\"id\":\"$A\",\"salePrice\":160}" >/dev/null
is "a price change posts nothing new" "$(val "select count(*) from journal_entries where company_id='$CO'")" "3"
is "...and is in the price history" "$(val "select count(*) from cloud_docs where company_id='$CO' and coll='price_history' and not deleted")" "2"

$Q -c "insert into cloud_docs (company_id,coll,id,data,chg) values ('$CO','dasti','d-prod',jsonb_build_object('id','d-prod','kind','stock','itemId','$A','qty',1,'type','out','date','2026-12-01','createdAt','2030-01-01T00:00:00.000Z'),1) on conflict (company_id,coll,id) do update set deleted=false, data=excluded.data" >/dev/null
has "used item: opening stock is locked" "$(PS "{\"id\":\"$A\",\"openingStock\":9}")" "can not be changed"
has "used item: purchase price is locked" "$(PS "{\"id\":\"$A\",\"purchasePrice\":1}")" "follows purchase bills"
has "used item: other details can change" "$(PS "{\"id\":\"$A\",\"location\":\"Shelf 2\"}")" "Shelf 2"
has "used item can not be deleted" "$(as $OWNER "select product_delete('$CO','$A')")" "can not be deleted"

CAT=$(val "select id from product_lists where company_id='$CO' and kind='category'")
as $OWNER "select product_list_save('$CO','category','Solar Energy','$CAT')" >/dev/null
is "renaming a category follows on the item" "$(d $A category)" "Solar Energy"
has "a used category can not be removed" "$(as $OWNER "select product_list_remove('$CO','$CAT')")" "used by"
as $OWNER "select product_update_prices('$CO','[{\"docId\":\"$A\",\"salePrice\":170,\"lowAlert\":2}]'::jsonb)" >/dev/null
is "a purchase re-price reaches table and document" "$(val "select sale_price::float8 from products where id='$A'")/$(d $A salePrice)" "170/170.0000"
has "a page of items with stock" "$(as $OWNER "select product_page('$CO','solar')")" '"stock": 4'

PS '{"name":"Delete Me","purchasePrice":50,"salePrice":60,"openingStock":2}' >/dev/null; B=$(pid "Delete Me")
is "second item adds to the books" "$(stockacc)" "501.00"
as $OWNER "select product_delete('$CO','$B')" >/dev/null
is "deleting an unused item reverses its opening" "$(stockacc)" "401.00"
is "...and removes the old document" "$(d $B name)" ""

has "another shop's owner can not save here" "$(PS '{"name":"Hack","purchasePrice":1,"salePrice":1}' $OTHER)" "NOT_ALLOWED"
has "staff without permission can not edit" "$(PS "{\"id\":\"$A\",\"name\":\"Z\"}" $CASHIER)" "NOT_ALLOWED"
has "staff without permission can not delete" "$(as $CASHIER "select product_delete('$CO','$A')")" "NOT_ALLOWED"
has "the browser can not write the table" "$(as $OWNER "update products set sale_price=1")" "permission denied"
has "the browser can not run the import" "$(as $OWNER "select products_import_legacy('$CO')")" "permission denied"

# the item form sends numbers
has "the form payload saves" "$(PS '{"name":"Form Item","code":"","category":"","brand":"","unit":"Pcs","status":"active","taxRateId":"","salePrice":12.5,"wholesalePrice":0,"specialPrice":0,"lowAlert":0,"location":"","description":"","maxLevel":0,"trackExpiry":false,"purchasePrice":10,"openingStock":0,"openingExpiry":""}')" '"product"'
has "an empty sale price is refused for a new item" "$(PS '{"name":"No Price","purchasePrice":1,"salePrice":null}')" "Sale price required"

# the browser can not change items around the commands, and the old commands are gone
commit(){ as $OWNER "select cloud_commit('$CO', gen_random_uuid(), '$1'::jsonb)"; }
has "browser can not add an item" "$(commit '[{"op":"put","coll":"inventory","id":"hack1","base":0,"data":{"id":"hack1","name":"Hack"}}]')" "LOCKED"
has "browser can not delete an item" "$(commit "[{\"op\":\"del\",\"coll\":\"inventory\",\"id\":\"$A\",\"base\":0}]")" "LOCKED"
has "browser can not add a category" "$(commit '[{"op":"put","coll":"item_categories","id":"hack2","base":0,"data":{"id":"hack2","name":"Hack"}}]')" "LOCKED"
is "old item commands are removed" "$(val "select count(*) from pg_proc where proname in ('item_save','item_delete','item_deactivate','item_update_prices','item_list_save','item_list_delete')")" "0"

# ---------- import of old items
$Q -c "delete from products where company_id='$CO'; delete from product_lists where company_id='$CO'; truncate journal_lines, journal_entries; delete from cloud_docs where company_id='$CO' and coll in ('inventory','stock_movements','dasti');
insert into cloud_docs (company_id,coll,id,data,chg) values
 ('$CO','inventory','short123','{\"id\":\"short123\",\"name\":\"9kw\",\"salePrice\":52.5,\"purchasePrice\":50,\"stock\":46,\"stockValue\":2300}',1),
 ('$CO','inventory','old-2','{\"id\":\"old-2\",\"name\":\"Sauger\",\"code\":\"6622\",\"unit\":\"Pcs\",\"salePrice\":150,\"purchasePrice\":100,\"openingStock\":5,\"openingCost\":100,\"stock\":5}',1),
 ('$CO','inventory','old-3','{\"id\":\"old-3\",\"name\":\"SAUGER\",\"code\":\"6622\",\"unit\":\"Roll\",\"salePrice\":1,\"stock\":0}',1)" >/dev/null
R=$(val "select products_import_legacy('$CO')")
has "all old items imported" "$R" '"items": 3'
is "old ids are kept" "$(val "select string_agg(doc_id, ',' order by doc_id) from products where company_id='$CO'")" "old-2,old-3,short123"
is "stock figures are untouched" "$(d short123 stock)/$(d short123 stockValue)" "46/2300"
is "only real opening stock goes to the books" "$(stockacc)" "500.00"
has "clashes are reported" "$R" "already used"
is "an unknown old unit is kept" "$(val "select count(*) from product_lists where company_id='$CO' and kind='unit' and name='Roll'")" "1"
is "running the import again adds nothing" "$(val "select products_import_legacy('$CO')->>'items'")" "0"
$Q -c "insert into cloud_docs (company_id,coll,id,data,chg) values ('$CO','inventory','late-4','{\"id\":\"late-4\",\"name\":\"Late Item\",\"salePrice\":5}',1)" >/dev/null
is "...and later only the missing item" "$(val "select products_import_legacy('$CO')->>'items'")" "1"
is "trial balance stays balanced" "$(as $OWNER "select trial_balance('$CO')->>'balanced'")" "true"
# leave no rows behind for the next test files
$Q -c "delete from products where company_id='$CO'; delete from product_lists where company_id='$CO'; delete from tax_rates where company_id='$CO'; truncate journal_lines, journal_entries; delete from doc_counters where key='journal'; delete from cloud_docs where company_id='$CO' and coll in ('inventory','stock_movements','item_categories','item_brands','price_history','dasti')" >/dev/null
exit $F
