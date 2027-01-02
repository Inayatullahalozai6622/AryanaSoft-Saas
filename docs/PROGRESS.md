# AryanaSoft ERP - progress (updated after every module)

Rule for "module complete": prompt bugs fixed, server rules, confirm-before-success button flow, real-screen test on the real database, old tests pass, this file updated.

## Complete
- **Sale Bill (new, edit, cancel)** - server store, server rules (items, totals, discount, date, closed year/day, stock never negative, staff add/edit/cancel permission), Saving... button + success only after server confirmation, discount clamp, edit validation, credit limit in edit, quotation reopened when its bill is cancelled.
- **Purchase Bill (new, edit, cancel)** - same, plus duplicate supplier invoice warning in edit.
- **Sale Return + Purchase Return (new, edit, cancel)** - Saving... + success only after server accepts (also the shared Cancel box); server rules (migration 0009): return qty can never exceed bill qty (counting other returns, damaged line separate), totals/deduction/refund add up, dates, closed year/day, refNo unique (renumbered on clash), staff add/edit/cancel permission. Fixes: deduction can not exceed goods; purchase-return refund uses the bill's real cost even after average costing. Real-screen test: new/edit/cancel for both.
- **Customer Payment + Supplier Payment (new, edit, cancel)** - CODE WRITTEN, REAL-SCREEN TEST PENDING (the owner runs it and reports; see the checklist in the hand-over message). Saving... + success (sound, print, form reset) only after the server accepts, also in both edit screens and the Cancel box; mode switch clears the deduction; deduction forced to 0 unless money RECEIVED (customer) / SENT (supplier). Server rules (migration 0010): amount above zero, deduction not negative and only on receive (customer) / send (supplier), mode / method / bank / customer / supplier checked, no future date, closed year/day locks, cancel needs a reason, payment refNo unique (clash -> renumbered; the customer-side copy of a payment via customer keeps the supplier payment number), staff need cust_payment / sup_payment add / edit / cancel (the customer-side copy follows sup_payment). Tests: `tests/test_payments.sh` (49 checks). Full SQL suite run on a real Postgres 16 on 2026-12-11: 210 PASS, 0 FAIL (migrations 0001-0010). `vite build` of the whole project passes. Real-screen test still pending.
- **A1 Company options on the server (migration 0011, `src/lib/companySettings.ts`)** - CODE + TESTS DONE, REAL-SCREEN TEST PENDING. Before: Settings changes stayed in the browser only and were overwritten at the next login. Now (v2, SERVER-FIRST: Save waits for the server, "Saved" only after the server accepted, a refusal changes nothing on the device): only the Owner saves (`save_company_settings`, changed options only, group replaced as a whole, audit log, change number `settings_rev`), all devices pull the latest (`company_settings_get`, every 20 s), name / currency / fyStartMonth live in their own columns, features / code / plan / status can never be injected. DEVICE-ONLY (stay per device): soundEnabled, successAnim, sidebarStyle, listStyle, displaySize, numColors, dashPeriod, dashOpts, defaultListRange, kpiShort, calcOpts (list in companySettings.ts). SQL tests: tests/test_company_options.sh. Browser test: tests/browser/company-options.test.ts (fake server, 4 checks). The server rules in cloud_commit do not READ the options yet (numbering prefix, payOpts, creditLimitMode, cost method are next steps that will use them).
- **A3 Server-only document numbers (migration 0012)** - CODE + TESTS DONE, REAL-SCREEN TEST PENDING. Before: the browser suggested "highest it can see + 1" and the server scanned the whole shop to check it (save time grew with the shop: 4 ms at 1,000 payments, 21 ms at 10,000, 206 ms at 100,000, 627 ms at 300,000; 5 employees together in a 100,000-payment shop ~1 s each). Now: counter table `doc_counters` per shop and kind, number given inside the same save transaction (refused save wastes no number), same speed at any size (~1 ms), each shop counts from 1 on its own, existing documents keep their number, cancelled numbers never reused, prefix / length from the saved company options (numbering.salePrefix, purchasePrefix, quotationPrefix, poPrefix, padLength; payments PAY-/SPY-, returns SRT-/PRT-), customer-side copy of a supplier payment takes the supplier payment's number. Kinds covered: sale bill, purchase bill, sale return, purchase return, customer payment, supplier payment, quotation, purchase order. Other lists still use the old scan until their module is converted. Found by the load test: Postgres lpad() CUTS long numbers (100075 -> 1000); fixed in 0012 (also in the old clash path) and tested at 9999 / 10000 / 10001. Tests: tests/test_numbers.sh. The browser's own number is now only a guess; sync.ts already updates the screen, cashbook text and receipt when the server's number differs (the 'Document number changed' notice appears in that case).
- **A2 (part 1) Customers, Suppliers ("Both" parties) and Areas as SERVER COMMANDS (migration 0013, `src/lib/serverCommands.ts`)** - CODE + TESTS DONE, REAL-SCREEN TEST PENDING. Commands: party_save, party_deactivate, party_delete, area_save, area_delete. cloud_commit now REFUSES direct browser writes to customers / suppliers / areas (LOCKED), so no browser path is left (grep shows no DB.set of these lists). Rules on the server: name required; same name blocked (spaces / capitals ignored) on the same side and on the other side unless it is the deliberate Both link; same phone blocked; area must exist; status / profile type / price level checked; credit limit not negative; opening balance on ONE side only and changeable only while the party has NO transactions (bills, payments, returns, dasti, quotations, statement notes; counted on both halves of a Both party) - the edit screen shows the opening balance fields only in that case; linked record created / linked by name / kept in step (name, phone, address, email, area, status, profile type, whatsapp, notes; credit limit, price level and opening balances stay separate); switching back to one side only updates the other half's profile type; deactivate and delete act on both halves; delete only with no transactions and no opening balance; renaming an area renames it on every party that uses it; an area in use can not be deleted; staff: adding is open (as the screens), changing / deactivating needs Edit, deleting needs Cancel (Customers / Suppliers / Area List); every change in the audit log; sale and purchase bills create a typed-in new customer / supplier through party_save BEFORE saving the bill (server checks duplicates and phone). Indexes added for name, phone and history look-ups. Tests: tests/test_parties.sh (69 checks), tests/browser/server-commands.test.ts. NOT DONE in A2 yet: Banks, Items / Inventory (opening stock); party list filters / search / pages and the staff VIEW permission are still browser-side (reads still come from the in-memory copy loaded at login: moving reads to server queries is part of finishing each module). The local dup hints in the bill screens (sameDup message) remain as early UI hints; the server is the authority.
- **A2 (part 2) Bank accounts as SERVER COMMANDS (migration 0014)** - CODE + TESTS DONE, APPLIED TO THE LIVE SUPABASE ON 2026-12-14 (by Claude through the Supabase connection; rolled-back smoke test passed), REAL-SCREEN TEST PENDING. Commands: bank_save (add / edit), bank_delete, bank_fix_balances. Rules: name required and unique (spaces / capitals ignored); type Current / Savings / Mobile Wallet / Other; opening balance (negative allowed) creates its own Opening Balance ledger row dated by the server; later only Status and Account Type can change; delete only with no ledger rows and zero balance; fix balances recomputes every balance from the ledger on the server; staff: add open, change Banks Edit, delete Banks Cancel, fix balances Banks Edit; audit log. FIELD-LEVEL LOCK in cloud_commit: the browser can still save the running `balance` of an existing bank (12 modules update it with each money entry) but can not add, delete or change the details of a bank. NOT DONE: the balance itself is still computed by the browser in each money module (moves to the server with the cash / bank ledger step); Items / Inventory (A2 part 3).
- **A2 (part 3) ITEMS as SERVER COMMANDS (migration 0015)** - CODE + TESTS DONE, APPLIED TO THE LIVE SUPABASE ON 2026-12-15 (by Claude; every new function matches the tested version byte for byte, rolled-back smoke test passed), REAL-SCREEN TEST PENDING. Commands: item_save, item_deactivate, item_delete, item_update_prices, item_list_save, item_list_delete, items_apply_default_alert. Rules: name required and unique, code / barcode unique, unit list, prices / alert / max level not negative, opening stock not negative, expiry date needed when expiry is tracked, opening cost needed with opening stock (edit); opening stock + cost correctable only while the item has NO transaction (bills, returns, quotations, stock movements, dasti, damaged stock), purchase price then follows purchase bills; each sale-price change goes to the price history (server writes it); category / brand typed on an item is added to its list, renaming renames every item; item with transactions can only be made inactive, an unused item is deleted with its opening-stock entry; a purchase bill (new or edited) re-prices its items through item_update_prices AFTER the server accepted the bill (Purchase Add or Inventory Edit), a new item typed into a purchase bill is created by the server first; default low-stock alert Owner only; staff add open, change Inventory Edit, delete Inventory Cancel. LOCK in cloud_commit: the browser may still save only stock, cp, nextCost, avgCost, stockValue, dmgStock, dmgValue, purchasePrice, rate, retailPrice of an existing item (the stock / cost engine still runs in the browser: moving it to the server is the next big step, together with bills); it can no longer add, delete or change details of an item; Category / Brand lists fully locked. Tests: tests/test_items.sh (71 checks). 
- **LESSON (2026-12-15):** every migration file that touches cloud_commit REPLACES the whole function. Running an OLD file again (for example 0013) removes the locks added by newer files (the bank lock was lost this way and was restored). Rule: run only the newest migration, never an old one again; 0015 contains every lock (parties, banks, items) and all older rules.
- **A4 (steps 1-3) COSTING ENGINE on the server (migration 0016, `tests/engine/`)** - CODE + PARITY PROOF DONE; NOT YET APPLIED TO THE LIVE SUPABASE (nothing calls it yet). Line-by-line SQL ports of the local engine, all in DOUBLE PRECISION in the same order as the JavaScript: `cloud_fifo_state` (fifoState + costReplay: lots from opening / purchase bills with discount spread / dasti in / audit in; consumption by sales incl. damaged bucket, dasti out, audit, purchase returns, sale returns, scrap; FIFO / Average / avg->fifo re-pricing), `fifo_plan` (fifoPlan: which lots a sale takes, with old allocation, cutoff, damaged bucket), `fifo_reallocate` + `cloud_recompute_item` (fifoEnsureAllocations + fifoReallocate + recomputeItemCost: re-derive every allocation after an edit / cancel, give old documents lots, refresh the cost frozen on sale lines and dasti-out, write stock / cost / value on the item; impossible changes return the same conflict message; a failed self-check undoes its writes like the local snapshot restore). PROOF (`tests/engine/run.sh`, REAL local engine as oracle, ZERO tolerance, random histories with purchases, sales incl. damaged lines, sale / purchase returns, audit, dasti, scrap, Average switches, fractional quantities, discounts): 3,000 states + 3,000 edit / cancel / old-data recalculations (1,289 of them impossible-change conflicts reported identically) + 6,000 lot allocations in the last run, and earlier 4,500 + 900 + 1,800 + 300: ALL identical. Harness sensitivity checked with mutations (1-ulp change, 1e-12 change of the discount maths, `<=` -> `<` in the plan cutoff: all caught). `stock_health(company, tol=0.005)` (Owner only): recomputes every item and reports ANY difference of 0.01 or more in stock value / damaged value / the cost on a sale line, and quantity / average-cost differences above 1e-6 (tests/test_engine_health.sh). Local behaviours copied on purpose (on the bug list, to be changed only as a deliberate step): a bill with a normal and a damaged line of one item counts the bill's returns on both lines; purchase returns / scraps are read without the as-on date in the replay; `fifoEnsureAllocations` writes the first line of an item in a bill even for the second (damaged) line. Local engine facts found: its own replay self-check can fail (7 of 300 perturbed cases) and then keeps the previous allocation; the server does the same. NEXT: wire `cloud_recompute_item` into the purchase bill command, then sale bill, returns, dasti / audit / scrap, cost-method switch (see HANDOVER.md). NOTE the server's "today" and the opening lot's date use the company timezone (options key `timezone`, default Asia/Kabul): set it to the shop's real timezone before the engine is used.
- **B1 ACCOUNTING CORE (migration 0017, `tests/test_accounting.sh`, 69 checks)** - CODE + TESTS DONE; APPLIED TO THE LIVE SUPABASE ON 2026-12-18 (by Claude through the Supabase connection, as migrations accounting_core_0017 and accounting_core_0017b_fix_search_path; checked on live with a rolled-back test post: 0.10 + 0.20 = 0.30, unbalanced / change / double reversal refused, nothing left behind); NO SCREEN USES IT YET. Chart of accounts (20 default accounts per company, created automatically for every new company), journal entries with lines, `journal_post` / `journal_reverse` (server commands only, the browser can not call them), `accounting_lock_period` (owner), `trial_balance` (owner / manager / accountant). The DATABASE itself refuses an entry that does not balance, has under two lines, or is changed / deleted after posting; money is NUMERIC(18,2) with at most 2 decimals; an idempotency key stops double posting. Corrections are reversal entries. Design: see the Claude doc "AryanaSoft: Kamzoriyan aur Naya Database Design" (2026-12-17). Suite after this step: 522 PASS, 0 FAIL; costing parity unchanged (0 different).
- **B2 SPEED TEST (`tests/perf/`, README there has the numbers)** - DONE 2026-12-18, scratch database only, nothing changed on live. 7 lakh entries / 22.4 lakh lines: reads 0.1-50 ms, trial balance of the big company 0.5 s, posting 1,150 entries per second, 8 parallel clients with no duplicate numbers and no unbalanced entry. OLD design: 51 MB and 4 s at login with 100,000 bills, server out of memory at 300,000. Findings and rules: HANDOVER "DESIGN RULES FROM THE SPEED TEST".
- **B3a PARTNERS = ONE party record (migration 0018, `tests/test_partners.sh`, 134 checks)** - DATABASE + SERVER COMMANDS DONE and LIVE (applied 2026-12-18 as `partners_0018`; checked on live with a rolled-back test, nothing left behind). A party is ONE row with two role flags (customer / supplier / both); no more linked records. Table `partners` (the old unused `parties` of 0001 stays until the bills move), real `areas` (region + area). Commands: `partner_save`, `partner_set_status`, `partner_delete`, `area_upsert`, `area_remove`; reads: `partner_balance`, `partner_statement` (ONE statement with one running balance for both sides, paged). Opening balance is a journal entry (Debit Receivable / Credit Owner Capital, or Debit Capital / Credit Payable). Setting one side off against the other is a journal entry (Debit Payable / Credit Receivable). All the 0013 rules are kept (duplicate name / phone, area must exist, opening balance only while no transactions, a side with transactions can not be removed, a party with any accounting record can only be deactivated, permissions and plan modules). Fields for later steps already there: tax_no, tax_exempt. Old documents (cloud_docs) that still name a party count as its history. STILL TO DO for step 3: 3b = the screens (customers / suppliers / SOA / payments' party pickers) switched to these commands, with a temporary read-only adapter so the old bill screens keep working; the old 0013 commands and the linked-record code are removed at the end of 3b. Suite after 3a: 656 PASS, 0 FAIL.
- **B3b-1 PARTNERS -> OLD LISTS + IMPORT (migration 0019, `tests/test_partner_projection.sh`, 71 checks)** - DONE and LIVE (applied 2026-12-19 as `partner_projection_0019`; checked on live with a rolled-back test and a rolled-back DRY RUN of the import on the real demo data). A database trigger keeps the old lists `customers`, `suppliers`, `areas` (cloud_docs) in step with the new `partners` / `areas` tables: a party that is both gets a customers AND a suppliers document with the SAME id (linked to each other), the net opening balance sits on one side (customer: positive = they owe us; supplier: positive = WE owe them), a side the party no longer has is deleted, a rename of an area follows, the shop's change counter moves so other devices get it. So the bill / payment / SOA / ledger screens and the server bill rules keep working unchanged until their modules move. `partners_import_legacy(company)` converts the OLD customers / suppliers of a shop into partners ONCE (a linked pair becomes one party, the old supplier id is replaced inside every other document, opening balances go to the journal, name / phone clashes get a suffix and are reported). It is NOT run yet on live: it must run at the moment the new screens are deployed (3b-2). Also fixed: a corrected opening balance now frees the customer / supplier side again (`partner_role_used`), and removing a company is not blocked by the projection. Suite: 731 PASS, 0 FAIL. STILL TO DO for step 3: 3b-2 = the screens (Customers, Suppliers, Areas, quick-add inside the sale / purchase bill) call partner_save / partner_set_status / partner_delete / area_upsert / area_remove, then run the import on live; 3b-3 = remove the old 0013 commands (party_save, party_delete, party_deactivate, area_save, area_delete) and their old tests.
- **B3b-2 SCREENS ON THE NEW PARTY COMMANDS** - CODE + TESTS DONE; NOT DEPLOYED YET, IMPORT NOT RUN YET (so step 3 is still open). New `src/lib/partnerApi.ts` (form -> partner_save payload, opening balance as ONE net number = debit - credit, area name -> area id, answer -> old-shape record) and the screens switched: Customers + Suppliers forms (one Customer / Supplier / Both choice), delete / deactivate, Areas, and the quick-add party inside the Sale bill and the Purchase bill. No file under `src` calls the old party_save / party_delete / party_deactivate / area_save / area_delete any more. A trap that was found and closed: a party that is both keeps its net opening balance on ONE side, so a form must read BOTH records (partyNet) or saving from the customer form would erase the supplier-side opening balance. Tests: `tests/ui/partner-api.test.ts` (18, plain functions), `tests/test_ui_payloads.sh` (16: the payloads built by the real JavaScript are sent to the real SQL commands, including the both-party trap and the hidden-opening-box case). The build passes. NOT tested: the screens in a real browser (no browser here): the owner tests them. NEXT: deploy the new screens -> run `partners_import_legacy` for each shop on live (Claude does it through the Supabase connection) -> owner's screen test -> 3b-3 removes the old commands.
- **STEP 3 PARTIES (ONE party record) - ALL PARTS DONE AND LIVE, waiting only for the owner's screen test.** 3b-2 deployed by the owner (Cloudflare) on 2026-12-19. The import `partners_import_legacy` was run on live for shop 'inayatullah traders' (7 parties: 3 customers, 4 suppliers, 0 pairs, 6 documents got a new party id, no orphan reference, the other 39 documents unchanged; a copy of the shop's 143 documents is in the table `backup_cloud_docs_before_partners_20261219` - drop it once the owner has tested the screens). 3b-3 = migration 0020 (applied live as `remove_old_party_commands_0020`): the old party_save / party_deactivate / party_delete / area_save / area_delete / cloud_party_history and their two indexes are gone, `tests/test_parties.sh` is replaced by test_partners.sh + test_partner_projection.sh. Suite: 660 PASS, 0 FAIL. Still in place on purpose: the projection of 0019 (bills, payments, SOA, ledger and reports still read the old lists) - it goes when those modules move (steps 5-8). The owner's test list for the screens: add / edit / deactivate / delete a Customer, a Supplier and a Both party; area add / rename / delete; quick-add a customer inside a sale bill and a supplier inside a purchase bill; open an old bill and an SOA of an imported party.
- **STEP 3c TAX (GST / VAT) FOUNDATION + CURRENCY DISPLAY (migration 0021) and HOTFIX 0022** - DONE and LIVE (applied 2026-12-19/20 as `tax_and_currency_0021`, `fix_journal_trigger_privileges_0022`; checked on live as the browser role, rolled back). 0021: table `tax_rates` + commands tax_rate_save / tax_rate_remove / tax_rate_list (only the Owner), accounts 2100 Sales Tax / VAT Payable (tax_output) and 1600 Input Tax Receivable (tax_input) in every chart (22 accounts), ONE tax rule `tax_calc` (exclusive: tax = round(net x rate / 100, 2); inclusive: tax = round(gross x rate / (100 + rate), 2); half away from zero, PER LINE; document tax = sum of line taxes; net + tax = gross exactly), `tax_summary` (output tax, input tax, payable from the journal), checked company options taxEnabled / taxName / pricesIncludeTax / defaultTaxRateId / currencyPosition (before / after). The currency itself (any symbol or code up to 12 characters) was already a server option. Browser: `src/lib/tax.ts` (the same rule on whole numbers with BigInt, tax-rate commands, formatMoney), Settings: new card Tax (GST / VAT) (on/off, name, prices include tax, registration no., default rate, rates list add / edit / activate / delete) and the Company card has more currencies ($, PKR, AFN, EUR, GBP, AED, SAR, INR, Rs., USD) and a position (before / after) with an example. Tests: test_tax.sh (93), tests/ui/tax.test.ts (14), test_tax_parity.sh (browser rule vs server rule on 6,018 random and edge cases: 0 different). HOTFIX 0022: 'permission denied for table journal_lines' when a party was saved with an opening balance. The constraint trigger that checks Debit = Credit fires AT COMMIT as the logged-in role, which has no rights on the new tables on Supabase; the earlier tests ran with a role that could read every table, so they did not see it. The two journal trigger functions now run as their owner. New permanent test `tests/test_no_table_grants.sh` takes every table right away from the browser role and runs the browser commands (it fails without 0022 with the owner's exact error). RULE for every later step: tests must run the browser commands with NO table rights. Suite: 774 PASS, 0 FAIL. NOT built yet (planned): the tax rate on items (step 4), the tax lines on bills (steps 5-6), party form fields tax no. / exempt, tax report screens (step 8).
- **STEP 3d PARTY TAX FIELDS** - DONE and LIVE (migration 0023 applied 2026-12-20 as `partner_tax_fields_0023`; the owner must deploy the screens). The Customer and Supplier forms show 'Tax registration no.' and 'Tax exempt' when the company has tax switched on (Settings > Tax), they carry the saved values and send them to partner_save; the projection of 0019 now carries taxNo / taxExempt into the old-shape documents (every existing party re-projected: 10 of 10 documents have them). Tests: projection test (+2), `tests/ui/party-forms.test.tsx` (6 REAL renders of both forms in jsdom: boxes hidden when tax is off, saved values shown, Save sends them, tax off sends none, and a party that is both keeps its supplier-side opening balance when saved from the customer form), partner-api unit test (+1). Suite 776 PASS, 40 UI tests, 16 payload checks. 
- **DECISIONS 2026-12-20 (owner):** tax is computed AFTER the discount; SERVER-AUTHORITY rule: anything that does not belong in the browser (business rules, money arithmetic, permissions, stock, cost, balances) must not stay in the browser while a module is moved.
- **BROWSER-AUTHORITY MAP (counted from `src/modules`, 2026-12-20):** still writing their data from the browser (DB.set / dbTxn, no server command): dasti, expenses, sale-return, investment-withdrawal, customer-payment, assets, supplier-payment, purchase-return, customer-soa (notes), debit-credit-lists, quotation, dates-entries, locks / permissions screens' data, and the bill screens for everything except quick-add party / item commands (sale-bill, purchase-bill, purchase-bill-record, bill-common). Already server-owned: customers, suppliers, areas (partners), banks, items (item commands), company options, tax rates. Next: step 4 (items and stock on the new design), then purchase, sale, payments, expenses ... until this list is empty.
- **STEP 4b STOCK AND COST BELONG TO THE SERVER** - DONE and LIVE (2026-12-21). (1) The costing engine 0016 is now on live (it was only in the repo): applied in 3 parts `cost_engine_0016_part1_helpers`, `..._part2a_fifo_state`, `..._part2b_plan_reallocate`, `..._part3_recompute_health`; EVERY function was verified by fingerprint (md5 of its body, settings, security, volatility) against the tested local copy: 19 of 19 identical. `stock_health` on the live data: 5 items, 0 problems. (2) Migration 0024 (applied as `stock_authority_0024`): after every `cloud_commit` that touches an item (bills, cancelled bills, sale / purchase returns, dasti, stock_movements, the item itself, or a change of the cost method = all items) the SERVER recomputes the item with the engine and writes stock, cost, nextCost, avgCost, stockValue, damaged stock / value and the cost frozen on sale lines. The figures the browser sent are replaced; when they differed, an audit_log row `stock.server_override` {itemId, name, figures: {stock: {browser, server}, ...}} is written (the Owner can see if the browser was ever wrong: look for that action); when they agree NOTHING is written a second time (no false revision conflict: tested, revision +1 only); a history that makes the change impossible (a sale of more than the stock, cancelling a purchase whose stock was sold) refuses the whole save with the engine's message. cloud_commit was patched from its own deployed text with 3 anchors (each found exactly once, else the migration stops); cloud_recompute_item no longer rewrites an unchanged item. Tests: `tests/test_stock_authority.sh` (34 checks, all saves as the browser role); two old tests were corrected for the new rule (test_items: the browser's 33 / 12.5 is no longer kept; test_bill_rules: the fixture item has a real opening stock). Suite 812 PASS, 0 FAIL; engine parity re-run on a new seed: 3600 / 3600 / 7200 identical. Live proof (rolled back): the browser sent stock 999 for item 9kw, the server wrote 46 (value 2300, avg 50) and logged it; a sale of 5000 was refused (short by 4954). RULES FOR TEST DATA from now on: an item needs a real history (an opening stock or a purchase) and every bill / movement needs createdAt, exactly like the browser sends them, because the engine orders the lots by createdAt. STILL browser-computed: the bill totals, the party balances, the payments (steps 5-7). NEXT: 4c items master on real tables (`products`) with the tax rate per item.
- Login, staff, Super Admin (companies, modules on/off, audit).

## Shared pieces
- `src/lib/sync.ts` - Cloud Store sync, `afterSave(fn)` (run success work only after the server accepted), save lock (`save-gate.jsx`, `useSaving()`).
- Migrations 0001-0017 (0016 not yet on the live Supabase; 0017 is live) (0004 and 0005 were recovered from the owner's phone on 2026-12-11; they had been run in Supabase but never saved to GitHub).
- Tests: `tests/run_all_tests.sh` (SQL) plus the browser tests in the Claude workspace (real bills against the real database).

## Next (in this order)
2. Customer / Supplier Payments: finish the real-screen test, then the items under Known / later below
3. Bank, Cashbook, Expenses, Assets, Dasti, Investment, Withdrawal
4. Customers, Suppliers, SOA, linked "Both" parties, Reports
5. HR, Shifts, Purchase Order, Print, UI items
6. Super Admin upgrades (2-step login, subscription expiry, backup), domain

## Known / later
- Records without a proper `id` make a whole list a single block on the server (weaker protection against two users editing the same list). Check every module's records.
- Success animation / sound only waits for the server in Sale and Purchase modules so far; each next module must use `afterSave`.
- Bill items "see cost" (cp) is still sent to staff browsers; server side hiding is a later step.
- Payments not done yet: (a) edit screens do not run the overpay / funds / duplicate warning (payCheck); (b) overpay, cash/bank funds and same-day duplicate BLOCK options are enforced in the browser only (the server needs the balance engine of the accounting step); (c) editing a Supplier Payment does not check soaDate against the linked customer's createdAt; (d) when the server renumbers a payment, sync.ts already replaces the old number in the other records of the same save (cashbook, bank, linked copy): check this once on the real screen; (e) cancel is still allowed only same day via the browser option (sameDay), not on the server.
- Prompt items already fine in the code before this build: PayEditModal deduction box is disabled unless Receive; SupPayEditModal already strips the duplicated "Paid from Customer" prefix. Multi-table saves are all-or-nothing on the server (one save = one transaction).
- Local file `AryanaSoft_Erp_Software (4).jsx` is ~112 lines newer than `legacy/App.original.jsx` (e.g. opening balance logic near line 1551). Port those lines when the module they belong to is reached; owner confirmed to leave them for now.
- Double-entry accounting: **DECISION CHANGED 2026-12-17 (owner approved, all data is demo)**: the journal (0017) is the foundation and every new server command posts into it from the start. No shadow mode; the old browser accounting is replaced module by module. See HANDOVER "OWNER DECISION 2026-12-17".
- 2026-12-11 LESSON: 0010 replaces cloud_commit, which calls the return rules of 0009. Running 0010 on a database where 0009 was never run made EVERY save fail ("function cloud_validate_return ... does not exist"). Fix: `supabase/RUN_THIS_IN_SUPABASE_0009_and_0010.sql` (0009 + 0010 in one file, safe to run twice); 0010 now stops with a clear message if 0009 is missing. Rule from now on: before giving a migration, list which earlier migrations it needs, and give the owner a one-line check query for them.
- **RULE (owner, 2026-12-12): the browser keeps NO business logic and NO business data of its own.** Every business action is a server command (validation, calculation, numbering, cash/bank/stock effects, permission, audit, one transaction; the screen shows success only after the server answers). Every read comes from the server. Only what the server cannot do stays in the browser: drawing the screens, form drafts, printing / PDF, sounds and animations, display preferences (the DEVICE_ONLY_KEYS). Each converted module also gets its collections LOCKED on the server (cloud_commit refuses direct browser writes to them), so no browser path is left. Reads: today the screens still read an in-memory copy loaded from the server; moving every screen to server queries (lists, search, pages, reports) is part of converting each module.

## Step 4c-1 — Items master ka database aur server commands (2026-12-24) ✅
- Migration `supabase/migrations/20261225000025_products.sql`: `products`, `product_lists` (category/brand/unit), har item ka tax rate, opening stock journal mein (Dr Stock / Cr Owner Capital; correction = reverse + nayi entry).
- Commands: `product_save`, `product_set_status`, `product_delete`, `product_update_prices`, `product_list_save/remove`, `product_page` (50-50 ke pages), `products_import_legacy` (sirf server se).
- Har command purane documents bhi likhti hai, is liye mojooda screens aur cost engine chalte rahenge.
- Test: `tests/test_products.sh`; poora suite 857 PASS. Live apply + function checksum match + import dry-run (rollback) OK.
- **Abhi screens purani `item_*` commands hi use karti hain.** Live tables khaali hain.

## Agla: Step 4c-2
1. Items screens (aur purchase bill ka price update) ko `product_*` commands par lagao, tax rate / units / brands ke fields ke sath.
2. Deploy ke BAAD har company ke liye `products_import_legacy(company)` ek baar chalao (pehle nahi).
3. Phir 4c-3: purani `item_*` commands hatao.

Note: companies ki `timezone` setting khaali hai — aaj ki tareekh wale kaam se pehle set karni chahiye.

## Step 4c-2 — Items screens server commands par (2026-12-24) ✅ (deploy aur import baqi)
- `src/lib/productApi.ts` naya; Items form/list/delete aur Purchase Bill ab `product_*` commands use karte hain.
- Item form mein Tax Rate; "Item Lists & Tax Rates" mein Units aur Tax Rates tabs.
- Migration 0026 (live): `products_import_legacy` dobara chalana mehfooz hai (sirf missing items).
- 860 tests PASS, build OK, import dry-run (rollback) OK. Screens browser mein click karke abhi test nahi huin.
- **Deploy ke foran baad:** har company ke liye `products_import_legacy(company)` chalao, phir screens check karo.
- Phir 4c-3: purani `item_*` commands hatao. Timezone setting bhi set karni hai.

## Step 4c-3 — Purani item commands hata di (2026-12-24) ✅
- 4c-2 deploy ho chuka, import chala (6/6 items), timezone sab companies par Asia/Kabul.
- Migration 0027 (live): `item_*` commands hata di gayin. `tests/test_items.sh` hata diya (repo se bhi delete karein).
- Items lists se extra Tax tab hataya; tax rates sirf Settings → Tax mein. 791 tests PASS, build OK.
- Note: bills par tax abhi lagta nahi.

## Agla: Step 5 — Sale bill server par
Pehle design: tables (sales, sale_lines), ek command jo number, stock/lots, cost, tax, discount, payment aur journal ek hi transaction mein kare; phir edit/cancel; phir screen; purane bills ka import.

## Step 5a — Sale bill ka database aur `sale_create` (2026-12-24) ✅
- Migration 0028 (live): `sales`, `sale_lines`, `sale_create` — number, stock (minus BLOCK), lots/cost, discount, tax, cash/bank/udhaar, journal; ek hi transaction; `requestId` se double-save band.
- 815 tests PASS; live checksum match + dry-run (rollback) OK. Screen abhi purana raasta use karti hai.
- Faislay: negative stock block; phone check jaisa hai; posted bill edit = reversal + nayi entry; cancel = reversal, delete nahi.
- 5c se pehle baqi: credit limit (warn/block) ka faisla server par; screen se server sale ke baad purane edit/cancel raaste band karna.

## Agla: 5b — sale edit aur cancel

## Step 5b — Sale edit / cancel + udhaar limit (2026-12-24) ✅
- Migration 0029 (live): `sale_update`, `sale_cancel`, `sale_versions` (purana bill mehfooz), reason aur version lazmi.
- Edit = purani entry reverse + nayi, number wahi. Cancel = reverse, `cancelled_bills` mein, delete nahi.
- Band: return wala bill, locked books / band saal / costing change se pehle; cancel "same day" (Payment Options) ke mutabiq.
- Udhaar limit server par: Settings > Bill Options off / warn / block.
- 5a ka bug theek: bank balance ab update hota hai.
- 844 tests PASS; live checksum match + create/edit/cancel dry-run (rollback) OK.

## Agla: 5c — Sale screen ko `sale_create/update/cancel` par lagao
- serverSale bills par browser ka purana edit/cancel/cloud_commit raasta band karo.

## Step 5c — Sale screen server commands par (2026-12-24) ✅ (deploy aur screen test baqi)
- `src/lib/saleApi.ts`; New Sale, Edit (reason lazmi) aur Cancel ab `sale_create/update/cancel`. Screen aur receipt par Tax line.
- Migration 0030 (live): server wala bill purane browser raaste se na badle ga na delete hoga.
- 846 tests PASS, build OK. Screen browser mein click karke test nahi hui.
- Purane (browser wale) bills abhi purane raaste se edit/cancel hote hain.
- Server bill ki edit history `sale_versions` mein hai; bill page par dikhana baqi.

## Agla: 5d — purane sale bills ka import, sale returns/payments server par, phir browser se naye sale bill banana band

## Step 6a — Purchase bill ka database aur `purchase_create` (2026-12-24) ✅
- Pehle 2026-12-24 ko live ka sara business data delete kiya (companies, users, settings, tax rate, accounts baqi).
- Migration 0031 (live): `purchases`, `purchase_lines`, `purchase_create` — supplier, duplicate supplier invoice band, expiry, landed cost (discount + transport), input tax, cash/bank/udhaar, journal, naya sale price.
- Cost engine (server + browser) `netCost` use karta hai.
- 0030 ki file repo upload mein reh gayi thi, is step ke zip mein shamil.
- 867 tests PASS, engine parity OK, live checksum + dry-run (rollback) OK.

## Agla: 6b — purchase edit/cancel (bika hua maal kam nahi ho sakta; cancel "same day"), server purchase bill ka guard. Phir 6c screen.

## Step 6b — Purchase edit / cancel (2026-12-24) ✅
- Migration 0032 (live): `purchase_update`, `purchase_cancel`, `purchase_versions`; server purchase bill par bhi guard.
- Bika / use hua maal: quantity us se kam nahi, cost badalne wala edit aur cancel band (purchase return karein). Payment / comments theek ho sakte hain.
- Cancel "same day" setting ke mutabiq. Cancel naya sale price wapas nahi karta.
- 888 tests PASS; live checksum + dry-run (rollback) OK.

## Agla: 6c — Purchase screen ko `purchase_create/update/cancel` par lagao (transport field, supplier invoice, tax line, edit reason)

## Step 6c — Purchase screen server commands par (2026-12-24) ✅ (deploy aur screen test baqi)
- `src/lib/purchaseApi.ts`; New Purchase, Edit (reason lazmi) aur Cancel ab `purchase_create/update/cancel`.
- Naya: "Transport / Extra" field aur Tax line. Duplicate supplier invoice hamesha block.
- Server (database) mein tabdeeli nahi. Build + lint OK; screen browser mein click karke test nahi hui.

## Agla: maalik ka Sale + Purchase test, phir returns (sale/purchase) aur payments server par

## Fix (2026-12-24): bill edit/cancel aur item edit ka error
- Wajah: screen `sales/purchases/products/product_lists` seedha parh rahi thi; browser ko table par haq nahi.
- Migration 0033 (live): `bill_version`, `product_ref`, `product_list_entries`. Naya test `test_screen_lookups.sh`. 896 PASS.
- Usool: screen kabhi naye tables ko `supabase.from` se na parhe.
- Baqi: app mein Journal dekhne ki screen nahi hai.

## Faisle (2026-12-24)
- Client ki books private: super admin wala Books page upload nahi hua; 0034 ki functions 0035 se live se hata di gayin. Journal / Trial Balance baad mein client ke software mein, super admin sirf on/off.
- Returns: hamesha asli bill se; sale return ki deduction income; purchase return ka transport nuksan.

## Step 7a — Sale Return server par (2026-12-24) ✅
- Migration 0036 (live): `sale_returns` + lines + versions; `sale_return_create/update/cancel`; return doc par guard; `bill_version` returns ke liye bhi.
- Wapsi = jo customer se waqai liya (discount, tax); maal usi cost par; walk-in ko poora refund; maal dobara bik chuka ho to cancel band.
- 923 tests PASS; live checksum + dry-run (rollback) OK.

## Agla: 7b — Sale Return screen (`src/modules/sale-return.jsx`, cancel/edit) in commands par

## Step 7b — Sale Return screen server par (2026-12-24) ✅ (deploy aur screen test baqi)
- 0037 (live): return ki journal cost = engine ne jo lots wapas bhare (average nahi). Maalik ke lot wale sawal se ye bug mila.
- `src/lib/returnApi.ts`; New / Edit (reason lazmi) / Cancel server par. Screen ab wahi raqam dikhati hai jo customer se li thi; bill discount do baar nahi kat-ta.
- 927 tests PASS, build OK. Screen browser mein click karke test nahi hui.

## Agla: maalik ka sale return test, phir 8a Purchase Return server

## Step 8a — Purchase Return server par (2026-12-24) ✅
- Maalik ne 7b test kiya: theek.
- Migration 0038 (live): `purchase_returns` + lines + versions; `purchase_return_create/update/cancel`; guard aur `bill_version`.
- Sirf us purchase ke bache hue lot se (good / damaged). Supplier: ada qeemat + tax (transport nahi); baqi farq `stock_loss` aur P&L ki "Purchase Return Deduction" entry.
- 953 tests PASS; live checksum + dry-run (rollback) OK.

## Agla: 8b — Purchase Return screen (`src/modules/purchase-return.jsx`, `returnApi.ts`, P&L) in commands par

## Faisla: transport / freight supplier ke bill se ALAG (2026-12-24)
- 0039 (live): kiraya cash (ya chune hue bank) se ada, supplier ka udhaar nahi barhta; maal ki cost mein shamil. Doc field `freight`.

## Step 8b — Purchase Return screen server par (2026-12-24) ✅ (deploy aur screen test baqi)
- New / Edit (reason lazmi) / Cancel server commands par; raqam = supplier ko di hui qeemat.
- 956 tests PASS, build OK; live checksum + dry-run OK. Screens browser mein click karke test nahi hui.

## Agla: maalik ka test, phir customer / supplier payments server par

## Step 9a — Payments aur Cheques server par (2026-12-24) ✅
- Faislay: receive aur send ka aik number (PAY-); mila cheque clear par cash ya bank; diya cheque apne bank se; payment bill ke khilaf; cash+bank+cheque aik sath.
- Migration 0040 (live): `payment_create/update/cancel`, `cheque_settle`, `cheque_page`, `payment_open_bills`; accounts 1020 / 2010.
- Payment lagi ho to us bill ka edit/cancel band. Clear ya bounce cheque wali payment lock.
- 971 tests PASS; live checksum + dry-run (rollback) OK. Screens abhi purani.

## Agla: 9b — Customer / Supplier Payment screens server par, naya "Cheques" module (global menu + icon)

## Step 9b — Payment screens aur Cheques module (2026-12-24) ✅ (deploy aur screen test baqi)
- `src/modules/server-payment.jsx`, `src/lib/paymentApi.ts`: New / Edit / Cancel server par; cash + bank + cheque, discount, through customer, bill allocation.
- Cheques module (menu + icon): pending / cleared / bounced, Clear / Bounce.
- Purana payment entry/edit code hata diya; purani entries sirf cancel.
- Build + lint OK; screens browser mein click karke test nahi hui.

## Baad mein (maalik ka faisla): sab modules ke baad URL routing + har screen ka page-wise data server se

## Payment screen: aik panel (2026-12-24)
- Party search + form + party info + Save aik hi panel mein; list kam az kam 1 harf likhne par; "through customer" mein bhi search; upar cash / bank balances.

## Step 10a — Expenses aur Banks server par (2026-12-24) ✅
- Migration 0041 (live): `expense_create/update/cancel`, categories, `transfer_create/cancel`, `cash_opening_set`, bank opening journal mein. Cash / bank minus BLOCK.
- Fix: payments ka ref `ppay-` (purani Banks screen `pay-` ko apna samajhti thi). Purani `tests/test_payments.sh` wapas; nayi `test_party_payments.sh`.
- 1017 tests PASS; live checksum + dry-run (rollback) OK.

## Agla: 10b — Expenses aur Banks screens in commands par ("Fix balances" hatana, opening cash ka button)

## Step 10b — Expenses aur Banks screens server par (2026-12-24) ✅ (deploy aur screen test baqi)
- `src/lib/moneyApi.ts`; expense new/edit(reason)/cancel, categories, cash↔bank, bank↔bank, transfer reverse server par.
- "Fix balances" button hataya; "Opening Cash" button (owner). Build OK; browser mein click test nahi hua.

## Agla: Assets, Investment / Withdrawal, Dasti server par

## Step 11a — Investment / Withdrawal, Assets (server) aur Dasti khatam (2026-12-24) ✅
- Dasti software se nikal di (maalik ka faisla). Repo se `src/modules/dasti.jsx` DELETE karein. Engine aur history labels mein purana dasti code baqi hai (koi data nahi).
- Migration 0042 (live): `capital_create/change`, `asset_create/change/sell/sale_cancel`; dasti browser writes band. Depreciation abhi nahi (column mojood).
- 1040 tests PASS; live checksum + dry-run (rollback) OK.

## Agla: 11b — Investment / Withdrawal aur Assets screens in commands par

## Step 11b — Investment / Withdrawal aur Assets screens server par (2026-12-24) ✅ (deploy aur screen test baqi)
- New / Edit (reason) / Cancel (reason), Asset Sale Out aur Cancel Sale server commands par.
- Migration 0043 (live): asset vendor / reference / buyer / gain-loss.
- Repo se `src/modules/dasti.jsx` delete karna baqi ho to karein.
- 1042 tests PASS, build OK.

## Agla: Staff salary / advance server par

## Step 12a — Security: browser ke seedhe raaste band (2026-12-29) ✅ (live laga; screen test baqi)
- Migration 0044 (live: `write_guard_0044` + `write_guard_0044b_perm_level_grant`): `cloud_write_guard` cloud_commit ke andar.
  - investments / withdrawals / assets / expense_categories: browser se naya record koi nahi bana sakta.
  - Staff: expense, cashbook, bank entry browser se nahi bana sakta; badalne / mitane ke liye ijazat lazmi; band din wapas nahi khol sakta.
- BUG theek: server staff ke role ki default ijazat nahi samajhta tha (`perm_role_defaults`, `perm_level`, `has_perm`). `ROLE_DEFS` (permissions.jsx) badlo to nayi migration bhi banao.
- post_sale_bill aur trigger functions API se band; har function par search_path.
- Poora SQL suite PASS. Live par rollback wala probe: sab jaali writes blocked.
- Abhi BAQI (kamzoriyan): (1) 'PIN' wali edit/cancel ijazat server commands par staff ko refuse hoti hai (PIN server par nahi); (2) ijazat wala staff purane raaste se bill / return / payment bina journal bana sakta hai; (3) owner / ijazat wala staff bank balance aur purani cash rows browser se badal sakta hai; (4) Leaked password protection dashboard se on karni hai.

## Agla: Step 12b — PIN server par, purane bill/payment raaste band. Phir staff salary / advance server par.

## Step 12b — Lock dates (bare ERP jaisa) (2026-12-29) ✅ (live laga; screen test baqi)
- Migration 0045 (live: `lock_dates_0045`): sales / purchase / all / hard lock; waqti exception (max 7 din, wajah lazmi); 19 posting commands ab `lock_through()` se poochti hain.
- Settings → "Lock Dates" card (`src/modules/lock-dates.jsx`, sirf Owner ko).
- SQL suite 1094 PASS; `tests/test_lock_dates.sh`. Browser tests 47 PASS. Card screen par abhi click karke test nahi hua.
- BAQI: lock sirf server commands par lagta hai (purane browser raaste, salary/advance nahi). Purana Day / Year close abhi mojood hai; naya poora hone par hatega.
## Agla: Step 12c — Correct (reverse + nayi entry) aur purane browser raaste band.

## Step 12c — Purane browser raaste band (2026-12-30) ✅ (live laga)
- Migration 0046 (live: `no_browser_documents_0046`): bill, sale/purchase return, customer/supplier payment ab sirf server command se banta hai (journal ke sath). Owner bhi browser se nahi bana sakta.
- Lagane se pehle live check: purane tareeqe ka koi record nahi tha.
- SQL suite 1102 PASS. Purane browser-rule tests `tests/old_path_open.sh` se sirf apne chalne tak raasta kholte hain.
- BAQI: purane records ko browser se badalna (legacy edit), salary/advance, bank balance.
## Agla: Step 12d — "Correct" button aur badlao ki history.

## Step 12d — Purana Day / Year close hataya (2026-12-30) ✅ (live laga; screen test baqi)
- Migration 0047 (live: `remove_day_year_locks_0047`): `cloud_day_locked` / `cloud_year_locked` khatam; har jagah sirf Lock Dates.
- Screen se hata: auto day close, Close Day, reopen password / banner / trail panel, year close table. Daily Summary popup (sirf dekhne ke liye) aur "Financial Year start month" mojood.
- Costing-method change se pehle wali entries ka lock mojood (`isMethodLocked`).
- SQL suite 1089 PASS, browser tests 47 PASS, build pass.
- DHYAN: ab purani tareekh ki entry ijazat wala badal sakta hai jab tak Lock Date na lagayi jaye.
- BAQI: Owner / approval password abhi browser wala hai; saal ki closing entry (Retained Earnings) abhi nahi bani.
## Agla: Step 12e — Correct button + badlao ki history.

## Step 12e — Badlao ki history (2026-12-30) ✅ (live laga; screen test baqi)
- Migration 0048 (live: `doc_history_0048`): bill, return, payment, expense, investment, asset ka har badlao / cancel database khud `doc_history` mein likhta hai (purani aur nayi value). Browser mita nahi sakta.
- Settings → "Change History" card (`src/modules/change-history.jsx`, sirf Owner).
- SQL suite 1098 PASS, build pass.
## Agla: Step 13 — Approval system (browser wala Owner password hata kar).

## Step 13 — TypeScript check (2026-12-30) ✅
- `tsconfig.json`, `npm run typecheck`, build = `tsc -p . && vite build`. Sirf type annotations; screens ka behaviour nahi badla. Plan: `docs/ROADMAP.md`.

## Step 2a — Staff salary / advance server par (2026-12-31) ✅ (live laga; screen test baqi)
- Migration 0049 (live: `staff_pay_0049`): `staff_pay_create` / `staff_pay_cancel` (sirf Owner). Journal: advance = Dr Staff Advances; salary = Dr Salaries, Cr Staff Advances (wapsi), Cr Cash/Bank.
- Server rokta hai: ek mahine ki double salary, baqi advance se zyada wapsi, paisa kam, lock date, double click.
- `src/lib/staffPayApi.ts`; screens ki shakal wahi. SQL 1118 PASS, browser 47 PASS, build PASS.
- Note: hazri (attendance) se salary ka hisab abhi browser karta hai. Screen ke purane reports advance ko expense dikhate hain, journal asset.
## Agla: Step 2b — scrap aur stock audit journal ke sath.

## Step 2b — Stock audit / count / scrap server par (2026-12-31) ✅ (live laga; screen test baqi)
- Migration 0050 (live: `stock_adjust_0050`): `stock_adjust`, `stock_count_post`, `damaged_scrap`, `damaged_scrap_cancel`. Journal ki raqam server ke costing engine se (stock value pehle/baad): kami = Dr Stock Loss, izafa = Cr Stock Loss. "Damaged" mein daalne se value nahi badalti.
- Browser ab audit movement, scrap ya posted count nahi bana / badal sakta. `src/lib/stockApi.ts`.
- SQL 1141 PASS, browser 47 PASS, build PASS.
## Agla: Step 3 — baqi security (bank balance / purani cash entries, PIN wali Edit/Cancel).

## Step 3 — Cash/bank rows server-only + Approval PIN server par (2027-01-02) ✅ (live laga; screen test baqi)
- Migration 0051 (live: `money_pin_0051`): cashbook, bank_transactions aur bank balance ab browser se nahi badalte (owner bhi nahi).
- `approval_pin_set` / `approval_unlock`: PIN hashed; sahi PIN 5 minute ke liye 'PIN' wali ijazat kholta hai; 5 ghalat = 15 minute block.
- DHYAN: Owner ko Approval PIN dobara Save karni hai. Approver staff ki apni PIN aur Owner password server par abhi kuch nahi kholte (Version 2).
- SQL 1155 PASS, browser 47 PASS, build PASS. `test_partners` ka pakki tareekh wala lock test theek kiya.
## Agla: Step 4 — Trial Balance, P&L, Balance Sheet journal se + saal ki closing.

## Step 3b — Purana browser wala paisay ka code hataya (2027-01-02) ✅
- 8 screens se purane Save / Cancel / Reverse raaste aur un ke helpers hataye (~840 lines). Browser ab cashbook / bank / balance kahin nahi likhta. Purani entry par sirf paigham (`src/lib/oldEntry.ts`).
- Rakha: costing engine (screens usse figures dikhati hain), `db.jsx` (screens ka data).
- SQL 1155 PASS, browser 47 PASS, build PASS. Screen test baqi.
## Agla: Step 4 — reports journal se + saal ki closing.

## Step 4 — Journal se reports + saal ki closing (2027-01-02) ✅ (live laga; screen test baqi)
- Migration 0052 (live: `reports_year_close_0052`): `acc_report` (Trial Balance / P&L / Balance Sheet), `year_close` / `year_reopen` (sirf Owner, munafa Retained Earnings mein, books lock).
- Financial screen ke upar "Books from the journal" panel (`src/modules/books.tsx`). Purane reports waise hi.
- SQL 1170 PASS, browser 47 PASS, build PASS.
## Agla: Step 5 — backup + restore test, staging Supabase.

## Step 4b — Purane browser wale P&L / Financial screens hataye (2027-01-02) ✅ (screen test baqi)
- "Profit & Loss" aur "Financial" menu ab journal wali screen (`books.tsx`) kholte hain; CSV download. ~630 lines hati.
- `plCalc` abhi dashboard ke liye browser mein hai.
- Migration 0053 (live: `report_permission_0053`): profit_loss ijazat bhi reports kholti hai. SQL 1171 PASS, browser 47 PASS.
## Agla: Step 5 — backup + restore test, staging Supabase.
