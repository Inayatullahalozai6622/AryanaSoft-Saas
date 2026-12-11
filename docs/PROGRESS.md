# AryanaSoft ERP - progress (updated after every module)

Rule for "module complete": prompt bugs fixed, server rules, confirm-before-success button flow, real-screen test on the real database, old tests pass, this file updated.

## Complete
- **Sale Bill (new, edit, cancel)** - server store, server rules (items, totals, discount, date, closed year/day, stock never negative, staff add/edit/cancel permission), Saving... button + success only after server confirmation, discount clamp, edit validation, credit limit in edit, quotation reopened when its bill is cancelled.
- **Purchase Bill (new, edit, cancel)** - same, plus duplicate supplier invoice warning in edit.
- **Sale Return + Purchase Return (new, edit, cancel)** - Saving... + success only after server accepts (also the shared Cancel box); server rules (migration 0009): return qty can never exceed bill qty (counting other returns, damaged line separate), totals/deduction/refund add up, dates, closed year/day, refNo unique (renumbered on clash), staff add/edit/cancel permission. Fixes: deduction can not exceed goods; purchase-return refund uses the bill's real cost even after average costing. Real-screen test: new/edit/cancel for both.
- **Customer Payment + Supplier Payment (new, edit, cancel)** - CODE WRITTEN, REAL-SCREEN TEST PENDING (the owner runs it and reports; see the checklist in the hand-over message). Saving... + success (sound, print, form reset) only after the server accepts, also in both edit screens and the Cancel box; mode switch clears the deduction; deduction forced to 0 unless money RECEIVED (customer) / SENT (supplier). Server rules (migration 0010): amount above zero, deduction not negative and only on receive (customer) / send (supplier), mode / method / bank / customer / supplier checked, no future date, closed year/day locks, cancel needs a reason, payment refNo unique (clash -> renumbered; the customer-side copy of a payment via customer keeps the supplier payment number), staff need cust_payment / sup_payment add / edit / cancel (the customer-side copy follows sup_payment). Tests: `tests/test_payments.sh` (49 checks). Full SQL suite run on a real Postgres 16 on 2026-12-11: 210 PASS, 0 FAIL (migrations 0001-0010). `vite build` of the whole project passes. Real-screen test still pending.
- Login, staff, Super Admin (companies, modules on/off, audit).

## Shared pieces
- `src/lib/sync.ts` - Cloud Store sync, `afterSave(fn)` (run success work only after the server accepted), save lock (`save-gate.jsx`, `useSaving()`).
- Migrations 0001-0010 (0004 and 0005 were recovered from the owner's phone on 2026-12-11; they had been run in Supabase but never saved to GitHub).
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
- Double-entry accounting: only after every module is complete; first run beside the current accounting (shadow mode) until the difference is 0.00 on every date, then switch.
