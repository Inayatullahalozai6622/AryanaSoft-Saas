#!/bin/bash
# Items (inventory master data) are server commands (migration 0015)
Q="psql -X -q -t -A -d aryana"
OWNER=11111111-1111-1111-1111-111111111111
S=22222222-2222-2222-2222-222222222222
CO=aaaaaaaa-0000-0000-0000-000000000001
F=0; pass(){ echo "PASS  $1"; }; fail(){ echo "FAIL  $1"; F=1; }
b(){ cat /proc/sys/kernel/random/uuid; }
$Q -c "update companies set status='active', trial_ends=null, features='{}' where id='$CO'; update memberships set perms='{}', status='active' where user_id='$S'" >/dev/null
$Q -c "delete from cloud_docs where company_id='$CO'; delete from doc_counters where company_id='$CO'; delete from cloud_batches where company_id='$CO'; delete from cloud_clock where company_id='$CO'; update companies set settings='{}'::jsonb where id='$CO'" >/dev/null
call(){ $Q -c "set request.jwt.claim.sub='${AS:-$OWNER}'; select $1" 2>&1 | grep -vE "^SET$"; }
item(){ call "item_save('$CO', \$j\$$1\$j\$::jsonb)"; }
has(){ [[ "$2" == *"$3"* ]] && pass "$1" || fail "$1 -> $2"; }
is(){ [[ "$2" == "$3" ]] && pass "$1" || fail "$1 -> got '$2', wanted '$3'"; }
val(){ $Q -c "$1"; }
doc(){ $Q -c "select data->>'$3' from cloud_docs where company_id='$CO' and coll='$1' and id='$2' and not deleted"; }
idof(){ $Q -c "select id from cloud_docs where company_id='$CO' and coll='inventory' and not deleted and data->>'name'='$1' limit 1"; }
commit(){ $Q -c "set request.jwt.claim.sub='${AS:-$OWNER}'; select cloud_commit('$CO','$(b)','$1'::jsonb)" 2>&1; }
cnt(){ $Q -c "select count(*) from cloud_docs where company_id='$CO' and coll='$1' and not deleted and $2"; }

# ---- add ----
R=$(item '{"name":"Basmati Rice","code":"B-100","category":"Grocery","brand":"Super","unit":"Kg","purchasePrice":150,"salePrice":180,"wholesalePrice":170,"lowAlert":5,"openingStock":40}'); has "an item is added" "$R" "Basmati Rice"
I=$(idof "Basmati Rice")
is "sale price saved" "$(doc inventory $I salePrice)" "180"
is "opening stock 40 -> stock 40" "$(doc inventory $I stock)" "40"
is "opening cost = purchase price (cost 150, value 6000)" "$(doc inventory $I avgCost)|$(doc inventory $I stockValue)" "150|6000"
is "an opening-stock entry is in the stock book (type in, qty 40, source opening)" "$(val "select data->>'type'||'/'||(data->>'qty')||'/'||(data->>'source')||'/'||(data->>'sourceNo') from cloud_docs where company_id='$CO' and coll='stock_movements' and data->>'itemId'='$I'")" "in/40/opening/OPEN"
is "...dated by the server" "$(val "select (data->>'date') = company_today('$CO')::text from cloud_docs where company_id='$CO' and coll='stock_movements' and data->>'itemId'='$I'")" "t"
is "the first sale price is in the price history (Item created)" "$(val "select data->>'new'||'/'||(data->>'source') from cloud_docs where company_id='$CO' and coll='price_history' and data->>'itemId'='$I'")" "180/Item created"
is "the category was added to the Category list" "$(cnt item_categories "data->>'name'='Grocery'")" "1"
is "the brand was added to the Brand list" "$(cnt item_brands "data->>'name'='Super'")" "1"
R=$(item '{"name":"Plain Item","purchasePrice":10,"salePrice":15}'); P=$(idof "Plain Item")
is "an item with no opening stock has stock 0 and no stock-book entry" "$(doc inventory $P stock)|$(cnt stock_movements "data->>'itemId'='$P'")" "0|0"
is "default unit is Pcs, status active" "$(doc inventory $P unit)/$(doc inventory $P status)" "Pcs/active"
has "item name is required" "$(item '{"name":" ","purchasePrice":1,"salePrice":1}')" "name is required"
has "the same name is blocked (spaces and capitals ignored)" "$(item '{"name":"basmati  RICE","purchasePrice":1,"salePrice":1}')" "already taken"
has "the same code / barcode is blocked" "$(item '{"name":"Other","code":"b-100","purchasePrice":1,"salePrice":1}')" "already used by: Basmati Rice"
has "purchase price is required for a new item" "$(item '{"name":"Other","salePrice":1}')" "Purchase price required"
has "sale price is required" "$(item '{"name":"Other","purchasePrice":1}')" "Sale price required"
has "a negative price is refused" "$(item '{"name":"Other","purchasePrice":-1,"salePrice":1}')" "zero or more"
has "a negative opening stock is refused" "$(item '{"name":"Other","purchasePrice":1,"salePrice":1,"openingStock":-2}')" "cannot be negative"
has "a wrong unit is refused" "$(item '{"name":"Other","purchasePrice":1,"salePrice":1,"unit":"Bag"}')" "unit"
has "expiry date is required when expiry is tracked and there is opening stock" "$(item '{"name":"Milk","purchasePrice":1,"salePrice":2,"trackExpiry":true,"openingStock":5}')" "expiry date"
R=$(item '{"name":"Milk","purchasePrice":1,"salePrice":2,"trackExpiry":true,"openingStock":5,"openingExpiry":"2027-03-01"}'); M=$(idof Milk)
is "...and is saved on the item when given" "$(doc inventory $M openingExpiry)" "2027-03-01"

# ---- edit ----
R=$(item "{\"id\":\"$I\",\"salePrice\":190,\"name\":\"Basmati Rice 5kg\",\"location\":\"Shelf 2\"}"); is "edit changes the details" "$(doc inventory $I name)|$(doc inventory $I location)" "Basmati Rice 5kg|Shelf 2"
is "...a changed sale price is logged (Item edit)" "$(val "select data->>'old'||'>'||(data->>'new') from cloud_docs where company_id='$CO' and coll='price_history' and data->>'itemId'='$I' and data->>'source'='Item edit'")" "180>190"
is "...and the stock is untouched" "$(doc inventory $I stock)" "40"
R=$(item "{\"id\":\"$I\",\"openingStock\":60,\"purchasePrice\":160}"); is "opening stock can be corrected while the item has NO transaction (stock 60)" "$(doc inventory $I stock)" "60"
is "...with the new opening cost (160, value 9600)" "$(doc inventory $I avgCost)|$(doc inventory $I stockValue)" "160|9600"
is "...and the stock book has ONE opening entry of 60" "$(val "select count(*)||'/'||max(data->>'qty') from cloud_docs where company_id='$CO' and coll='stock_movements' and not deleted and data->>'itemId'='$I' and data->>'source'='opening'")" "1/60"
has "an opening stock without a cost is refused on edit" "$(item "{\"id\":\"$I\",\"openingStock\":10,\"purchasePrice\":0}")" "opening cost"
R=$(item "{\"id\":\"$I\",\"openingStock\":0}"); is "opening stock can be set back to 0" "$(doc inventory $I stock)|$(cnt stock_movements "data->>'itemId'='$I'")" "0|0"
R=$(item "{\"id\":\"$I\",\"openingStock\":60,\"purchasePrice\":160}")
$Q -c "insert into cloud_docs(company_id,coll,id,data,rev,chg) values ('$CO','bills','bb1','{\"id\":\"bb1\",\"type\":\"sale\",\"items\":[{\"itemId\":\"$I\",\"qty\":2}]}',1,5000)" >/dev/null
has "after the first transaction the opening stock can NOT change" "$(item "{\"id\":\"$I\",\"openingStock\":10,\"purchasePrice\":160}")" "can not be changed"
R=$(item "{\"id\":\"$I\",\"openingStock\":60,\"salePrice\":195,\"purchasePrice\":999}"); is "...sending the same opening stock is fine, other details still change" "$(doc inventory $I salePrice)" "195"
is "...and the purchase price stays locked (it follows purchase bills)" "$(doc inventory $I purchasePrice)" "160"
has "editing a missing item is refused" "$(item '{"id":"nope","name":"X","salePrice":1}')" "no longer exists"
has "a name that another item has is refused on edit" "$(item "{\"id\":\"$I\",\"name\":\"Plain Item\"}")" "already taken"

# ---- deactivate / delete ----
has "an item with transactions can not be deleted" "$(call "item_delete('$CO','$I')")" "can not be deleted"
R=$(call "item_deactivate('$CO','$I')"); is "...it can be made inactive" "$(doc inventory $I status)" "inactive"
R=$(item "{\"id\":\"$I\",\"status\":\"active\"}"); is "...and active again by editing" "$(doc inventory $I status)" "active"
R=$(call "item_delete('$CO','$M')"); is "an item with no transactions is deleted" "$(val "select count(*) from cloud_docs where company_id='$CO' and coll='inventory' and id='$M' and not deleted")" "0"
is "...with its opening-stock entry" "$(cnt stock_movements "data->>'itemId'='$M'")" "0"

# ---- category / brand lists ----
R=$(call "item_list_save('$CO','category','Beverages')"); has "a category is added to the list" "$R" "Beverages"
has "the same category again is blocked" "$(call "item_list_save('$CO','category','  beverages ')")" "already exists"
BID=$($Q -c "select id from cloud_docs where company_id='$CO' and coll='item_categories' and data->>'name'='Grocery'")
R=$(call "item_list_save('$CO','category','Groceries','$BID')"); is "renaming a category renames it on every item that uses it" "$(doc inventory $I category)" "Groceries"
has "renaming to an existing name is blocked" "$(call "item_list_save('$CO','category','Beverages','$BID')")" "already exists"
R=$(call "item_list_save('$CO','brand','Local')"); has "a brand is added" "$R" "Local"
R=$(call "item_list_delete('$CO','category','$BID')"); is "deleting a name leaves the text on the items" "$(doc inventory $I category)" "Groceries"
has "a wrong list kind is refused" "$(call "item_list_save('$CO','colour','Red')")" "category or brand"

# ---- default low-stock alert (Owner) ----
has "default alert needs a default in Settings first" "$(call "items_apply_default_alert('$CO')")" "default low-stock alert"
call "save_company_settings('$CO', '{\"defaultLowAlert\":7}'::jsonb)" >/dev/null
R=$(call "items_apply_default_alert('$CO')"); has "default alert is applied to items that have none" "$R" '"updated"'
is "...Plain Item got 7" "$(doc inventory $P lowAlert)" "7"
is "...Basmati keeps its own 5" "$(doc inventory $I lowAlert)" "5"
AS=$S has "only the Owner can apply the default alert" "$(AS=$S call "items_apply_default_alert('$CO')")" "only the Owner"

# ---- a purchase bill re-prices items ----
$Q -c "update memberships set perms='{\"purchase.add\":true}' where user_id='$S'" >/dev/null
R=$(AS=$S call "item_update_prices('$CO', '[{\"id\":\"$P\",\"salePrice\":22,\"lowAlert\":9}]'::jsonb, 'Purchase Bill', 'PUR-0001')")
is "a purchase bill (Purchase Add) can re-price an item" "$(doc inventory $P salePrice)|$(doc inventory $P lowAlert)" "22|9"
is "...and the mirrors follow" "$(doc inventory $P rate)|$(doc inventory $P retailPrice)" "22|22"
is "...and the price history names the bill" "$(val "select data->>'source'||'/'||(data->>'sourceNo') from cloud_docs where company_id='$CO' and coll='price_history' and data->>'itemId'='$P' and data->>'new'='22'")" "Purchase Bill/PUR-0001"
$Q -c "update memberships set perms='{}' where user_id='$S'" >/dev/null
AS=$S has "staff with no purchase / inventory permission can not re-price" "$(AS=$S call "item_update_prices('$CO', '[{\"id\":\"$P\",\"salePrice\":1}]'::jsonb)")" "permission"

# ---- permissions ----
AS=$S has "staff may ADD an item (adding is open, like the screens)" "$(AS=$S item '{"name":"Staff Item","purchasePrice":1,"salePrice":2}')" "Staff Item"
AS=$S has "staff without Edit can not change an item" "$(AS=$S item "{\"id\":\"$P\",\"location\":\"x\"}")" "permission"
$Q -c "update memberships set perms='{\"inventory.edit\":true}' where user_id='$S'" >/dev/null
AS=$S has "staff with Inventory Edit can change an item" "$(AS=$S item "{\"id\":\"$P\",\"location\":\"x\"}")" "Plain Item"
SI=$(idof "Staff Item")
AS=$S has "staff can not delete without Cancel" "$(AS=$S call "item_delete('$CO','$SI')")" "permission"
$Q -c "update memberships set perms='{\"inventory.cancel\":true}' where user_id='$S'" >/dev/null
AS=$S has "staff with Inventory Cancel can delete an unused item" "$(AS=$S call "item_delete('$CO','$SI')")" "deleted"
$Q -c "update memberships set perms='{}' where user_id='$S'" >/dev/null

# ---- the browser may save stock / cost figures only ----
REV=$(val "select rev from cloud_docs where company_id='$CO' and coll='inventory' and id='$P'")
FULL=$($Q -c "select data::text from cloud_docs where company_id='$CO' and coll='inventory' and id='$P'")
NEWDOC=$(echo "$FULL" | python3 -c "import sys,json; d=json.load(sys.stdin); d['stock']=33; d['avgCost']=12.5; d['stockValue']=412.5; d['dmgStock']=1; print(json.dumps(d))")
R=$(commit "[{\"coll\":\"inventory\",\"id\":\"$P\",\"op\":\"put\",\"base\":$REV,\"data\":$NEWDOC}]"); [[ "$R" != *ERROR* ]] && pass "the browser may still SEND stock and cost figures (the save is accepted)" || fail "stock save: $R"
# since 0024 the SERVER decides: whatever the browser sent is replaced by what the item's history says
is "...but the stock and the cost in the item are the SERVER's (the browser's 33 / 12.5 is not kept)" "$(doc inventory $P stock)|$(doc inventory $P avgCost)" "$(val "select (cloud_fifo_state('$CO','$P'))->>'stock'")|$(val "select (cloud_fifo_state('$CO','$P'))->>'avgCost'")"
[[ "$(doc inventory $P stock)" != "33" ]] && pass "...(it is really not 33)" || fail "the browser's stock figure was kept"
is "...and the difference is written to the audit log (what the browser said and what the server computed)" "$(val "select count(*) from audit_log where company_id='$CO' and action='stock.server_override' and detail->>'itemId'='$P' and detail->'figures'->'stock'->>'browser'='33'")" "1"
BAD=$(echo "$NEWDOC" | python3 -c "import sys,json; d=json.load(sys.stdin); d['name']='Hacked'; print(json.dumps(d))")
R=$(commit "[{\"coll\":\"inventory\",\"id\":\"$P\",\"op\":\"put\",\"base\":null,\"data\":$BAD}]"); has "the browser can not change an item's name" "$R" "LOCKED"
BAD=$(echo "$NEWDOC" | python3 -c "import sys,json; d=json.load(sys.stdin); d['salePrice']=1; print(json.dumps(d))")
R=$(commit "[{\"coll\":\"inventory\",\"id\":\"$P\",\"op\":\"put\",\"base\":null,\"data\":$BAD}]"); has "...or its sale price" "$R" "LOCKED"
R=$(commit "[{\"coll\":\"inventory\",\"id\":\"brandnew\",\"op\":\"put\",\"base\":null,\"data\":{\"id\":\"brandnew\",\"name\":\"Hack\",\"stock\":5}}]"); has "the browser can not add an item" "$R" "LOCKED"
R=$(commit "[{\"coll\":\"inventory\",\"id\":\"$P\",\"op\":\"del\",\"base\":1}]"); has "the browser can not delete an item" "$R" "LOCKED"
BAD=$(echo "$NEWDOC" | python3 -c "import sys,json; d=json.load(sys.stdin); d['stock']='lots'; print(json.dumps(d))")
R=$(commit "[{\"coll\":\"inventory\",\"id\":\"$P\",\"op\":\"put\",\"base\":null,\"data\":$BAD}]"); has "a stock figure that is not a number is refused" "$R" "must be a number"
for c in item_categories item_brands; do R=$(commit "[{\"coll\":\"$c\",\"id\":\"zz\",\"op\":\"put\",\"base\":null,\"data\":{\"id\":\"zz\",\"name\":\"Hack\"}}]"); has "a direct browser save to $c is refused" "$R" "LOCKED"; done

[[ "$(val "select count(*) from audit_log where company_id='$CO' and action like 'item%'")" -ge 8 ]] && pass "item changes are in the audit log" || fail "audit"
$Q -c "update companies set status='suspended' where id='$CO'" >/dev/null
has "a suspended company can not change items" "$(item '{"name":"Late Item","purchasePrice":1,"salePrice":2}')" "suspended"
$Q -c "update companies set status='active' where id='$CO'" >/dev/null
exit $F
