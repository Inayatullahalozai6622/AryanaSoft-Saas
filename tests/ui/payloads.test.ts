// Writes the payloads that the party screens would send (built by the REAL functions of src/lib/partnerApi.ts) to a file,
// so tests/test_ui_payloads.sh can send them to the REAL SQL commands. Does nothing unless PAYLOAD_OUT is set.
import { it } from "vitest";
import { writeFileSync } from "node:fs";
import { toPartnerPayload, partyNetFrom, netToSides } from "../../src/lib/partnerApi.ts";

it("writes the payloads", () => {
  const out = process.env.PAYLOAD_OUT; if (!out) return;
  const areas = [{ id: "__AREA__", region: "North", area: "Market" }];
  // the screen of a party that is both, opened from the CUSTOMER list: the net opening (we owe 200) lives on the supplier record
  const net = partyNetFrom([{ id: "__BOTH__", openingBalance: 0 }], [{ id: "__BOTH__", openingBalance: 200 }], "__BOTH__");
  const sides = netToSides(net);
  const payloads = {
    newCustomer: toPartnerPayload({ type: "customer", name: "UI Customer", phone: "0311-1", address: "Main road", area: "Market", creditLimit: 5000, priceLevel: "wholesale", status: "active", whatsapp: "0311-1", notes: "from the form", showOpening: true, debit: 500.5, credit: 0 }, areas),
    newSupplier: toPartnerPayload({ type: "supplier", name: "UI Supplier", phone: "0322-2", address: "", area: "", status: "active", showOpening: true, debit: 0, credit: 300 }, areas),
    newBoth: toPartnerPayload({ type: "both", name: "UI Both", phone: "0333-3", area: "Market", creditLimit: 100, priceLevel: "retail", status: "active", showOpening: true, debit: 0, credit: 200 }, areas),
    bothEditedFromCustomerForm: toPartnerPayload({ id: "__BOTH__", type: "both", name: "UI Both", phone: "0333-3", area: "Market", creditLimit: 900, priceLevel: "special", status: "active", showOpening: true, debit: sides.debit, credit: sides.credit }, areas),
    bothEditedFromSupplierForm: toPartnerPayload({ id: "__BOTH__", type: "both", name: "UI Both Renamed", phone: "0333-3", area: "Market", status: "active", showOpening: true, debit: sides.debit, credit: sides.credit }, areas),
    quickAddCustomer: toPartnerPayload({ type: "customer", name: "Walk In", phone: "", address: "", area: "", status: "active", creditLimit: 0 }, areas),
    editWithoutOpeningBox: toPartnerPayload({ id: "__BOTH__", type: "both", name: "UI Both Renamed", showOpening: false, debit: 12345, credit: 0 }, areas),
  };
  writeFileSync(out, JSON.stringify({ net, payloads }, null, 1));
});
