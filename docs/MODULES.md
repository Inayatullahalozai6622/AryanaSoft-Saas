# AryanaSoft: file ka naksha (kaun si file me kya hai)

Pehle poori software ek hi file (`App.jsx`, 26,598 lines) me thi. Ab wo `src/modules/` ki 45 chhoti files me hai. Code waisa hi hai, sirf jagah badli hai.
Purani poori file `legacy/App.original.jsx` me mehfooz hai (software isay istemal nahi karti).

| File (`src/modules/`) | Isme kya hai |
|---|---|
| layout | Rang, logo, sidebar icons, font |
| auth-crypto | Password ka hash, recovery key, login lock |
| locks | Din band karna (day close), saal band karna (year close), nishan (trail) |
| permissions | Staff, roles, ijazatein, approval PIN, tankhwah/advance |
| db | Database (abhi browser me), save/load, cancel ka nishan |
| dates-entries | Tareekh ke madadgar, cashbook/bank ki entry |
| ledger | Customer/supplier ka hisaab (SOA balance) |
| format-utils | Raqam aur tareekh ki shakal |
| sounds-discounts | Awaazein, discount ka hisaab |
| calculator | Calculator aur note popup |
| print-options | Print ki options, held bills, due date |
| toast | Message / success animation |
| bill-common | Bill cancel popup, payment fields, held bills |
| print | Print ka poora system (bill, SOA, report) |
| ui-kit | Button, Modal, Table jaise chhote parts |
| shell-widgets | Back button, KPI, din ka taala, sidebar |
| auth-screens | Setup wizard aur login screen |
| area, banks, cashbook | Area, Banks, Cashbook |
| dashboard | Dashboard |
| settings | Settings (sab sections) |
| inventory-core, inventory-ui | Stock aur costing, aur Inventory screens |
| customers, suppliers | Customers, Suppliers |
| sale-bill | New Bill (Sale) |
| customer-soa, supplier-soa | Customer / Supplier SOA |
| customer-payment, supplier-payment | Payments |
| sale-return, purchase-return | Returns |
| purchase-bill, purchase-bill-record | Purchase Bill aur uska record |
| debit-credit-lists | Debit/Credit lists |
| expenses, dasti, assets | Expenses, Dasti, Assets |
| investment-withdrawal | Investment, Withdrawal |
| quotation | Quotation |
| daily-activities | Daily Activities |
| profit-loss, financial-reports | Profit & Loss, Balance Sheet, Reports |
| app-shell | Software ka dhaancha (sidebar, top bar, navigation) |

`src/App.jsx` sirf sab se upar ka hissa hai.

**Shared variables:** kuch variables poori software ke liye saanjhe hain (jaise `CUR_ID` login ka user, `_dbCache` database ki memory). Doosri file unhein seedha badal nahi sakti, isliye unke liye `__set_...` naam ke chhote functions bane hain. Ye jaan boojh kar hai.
