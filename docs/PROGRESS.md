# AryanaSoft ERP - progress (updated after every module)

Rule for "module complete": prompt bugs fixed, server rules, confirm-before-success button flow, real-screen test on the real database, old tests pass, this file updated.

## Complete
- **Sale Bill (new, edit, cancel)** - server store, server rules (items, totals, discount, date, closed year/day, stock never negative, staff add/edit/cancel permission), Saving... button + success only after server confirmation, discount clamp, edit validation, credit limit in edit, quotation reopened when its bill is cancelled.
- **Purchase Bill (new, edit, cancel)** - same, plus duplicate supplier invoice warning in edit.
- Login, staff, Super Admin (companies, modules on/off, audit).

## Shared pieces
- `src/lib/sync.ts` - Cloud Store sync, `afterSave(fn)` (run success work only after the server accepted), save lock (`save-gate.jsx`, `useSaving()`).
- Migrations 0001-0008.
- Tests: `tests/run_all_tests.sh` (SQL) plus the browser tests in the Claude workspace (real bills against the real database).

## Next (in this order)
1. Sale Return + Purchase Return (+ edit/cancel)
2. Customer / Supplier Payments (+ edit)
3. Bank, Cashbook, Expenses, Assets, Dasti, Investment, Withdrawal
4. Customers, Suppliers, SOA, linked "Both" parties, Reports
5. HR, Shifts, Purchase Order, Print, UI items
6. Super Admin upgrades (2-step login, subscription expiry, backup), domain

## Known / later
- Records without a proper `id` make a whole list a single block on the server (weaker protection against two users editing the same list). Check every module's records.
- Success animation / sound only waits for the server in Sale and Purchase modules so far; each next module must use `afterSave`.
- Bill items "see cost" (cp) is still sent to staff browsers; server side hiding is a later step.
