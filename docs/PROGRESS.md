# AryanaSoft ERP - progress (updated after every module)

Rule for "module complete": prompt bugs fixed, server rules, confirm-before-success button flow, real-screen test on the real database, old tests pass, this file updated.

## Complete
- **Sale Bill (new, edit, cancel)** - server store, server rules (items, totals, discount, date, closed year/day, stock never negative, staff add/edit/cancel permission), Saving... button + success only after server confirmation, discount clamp, edit validation, credit limit in edit, quotation reopened when its bill is cancelled.
- **Purchase Bill (new, edit, cancel)** - same, plus duplicate supplier invoice warning in edit.
- **Sale Return + Purchase Return (new, edit, cancel)** - Saving... + success only after server accepts (also the shared Cancel box); server rules (migration 0009): return qty can never exceed bill qty (counting other returns, damaged line separate), totals/deduction/refund add up, dates, closed year/day, refNo unique (renumbered on clash), staff add/edit/cancel permission. Fixes: deduction can not exceed goods; purchase-return refund uses the bill's real cost even after average costing. Real-screen test: new/edit/cancel for both.
- Login, staff, Super Admin (companies, modules on/off, audit).

## Shared pieces
- `src/lib/sync.ts` - Cloud Store sync, `afterSave(fn)` (run success work only after the server accepted), save lock (`save-gate.jsx`, `useSaving()`).
- Migrations 0001-0009.
- Tests: `tests/run_all_tests.sh` (SQL) plus the browser tests in the Claude workspace (real bills against the real database).

## Next (in this order)
2. Customer / Supplier Payments (+ edit)
3. Bank, Cashbook, Expenses, Assets, Dasti, Investment, Withdrawal
4. Customers, Suppliers, SOA, linked "Both" parties, Reports
5. HR, Shifts, Purchase Order, Print, UI items
6. Super Admin upgrades (2-step login, subscription expiry, backup), domain

## Known / later
- Records without a proper `id` make a whole list a single block on the server (weaker protection against two users editing the same list). Check every module's records.
- Success animation / sound only waits for the server in Sale and Purchase modules so far; each next module must use `afterSave`.
- Bill items "see cost" (cp) is still sent to staff browsers; server side hiding is a later step.
