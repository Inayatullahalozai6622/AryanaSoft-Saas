// The party screens talk to the server through src/lib/partnerApi.ts. These are its plain functions, tested without a screen or a browser.
// Run:  npx vitest run tests/ui/partner-api.test.ts --environment jsdom
import { describe, it, expect } from "vitest";
import { openingToNet, netToSides, partyNetFrom, areaIdByName, toPartnerPayload, legacyFromPartner } from "../../src/lib/partnerApi.ts";

describe("opening balance: one net number (debit - credit)", () => {
  it("debit = they owe us, credit = we owe them", () => {
    expect(openingToNet(500, 0)).toBe(500);
    expect(openingToNet(0, 300)).toBe(-300);
    expect(openingToNet("250.5", "")).toBe(250.5);
    expect(openingToNet(undefined, undefined)).toBe(0);
  });
  it("is exact to 2 decimals (no floating dust)", () => {
    expect(openingToNet(0.1 + 0.2, 0)).toBe(0.3);
    expect(openingToNet(1000.1, 0.2)).toBe(999.9);
  });
  it("the two boxes of the form round-trip every net value", () => {
    for (const n of [0, 1, -1, 500.5, -300, 0.01, -0.01, 99999999.99, -99999999.99]) {
      const s = netToSides(n); expect(openingToNet(s.debit, s.credit)).toBe(n);
      expect(s.debit > 0 && s.credit > 0).toBe(false);   // never both sides
    }
  });
});

describe("the net opening balance of a party, read from the old-shape lists", () => {
  const cust = (id: string, ob: number) => ({ id, openingBalance: ob });
  it("customer only: positive = they owe us", () => { expect(partyNetFrom([cust("a", 500)], [], "a")).toBe(500); expect(partyNetFrom([cust("a", -40)], [], "a")).toBe(-40); });
  it("supplier only: positive = WE owe them, so the net is negative", () => { expect(partyNetFrom([], [cust("s", 300)], "s")).toBe(-300); expect(partyNetFrom([], [cust("s", -50)], "s")).toBe(50); });
  it("a party that is both: the net sits on ONE side, and BOTH sides are read (the other half must never be lost on save)", () => {
    expect(partyNetFrom([cust("b", 500)], [cust("b", 0)], "b")).toBe(500);      // they owe us 500
    expect(partyNetFrom([cust("b", 0)], [cust("b", 200)], "b")).toBe(-200);     // we owe them 200
  });
  it("an unknown party is 0", () => { expect(partyNetFrom([], [], "zzz")).toBe(0); expect(partyNetFrom(undefined as any, undefined as any, "zzz")).toBe(0); });
});

describe("area id from the area name", () => {
  const areas = [{ id: "1", region: "North", area: "Market" }, { id: "2", region: "South", area: "Market" }, { id: "3", region: "North", area: "Gate" }];
  it("finds the area", () => { expect(areaIdByName(areas, "Gate")).toBe("3"); expect(areaIdByName(areas, " Gate ")).toBe("3"); });
  it("uses the region when two regions share the name", () => { expect(areaIdByName(areas, "Market", "South")).toBe("2"); expect(areaIdByName(areas, "Market")).toBe("1"); });
  it("no area, or an unknown one, is null (clears the area)", () => { expect(areaIdByName(areas, "")).toBeNull(); expect(areaIdByName(areas, "Nowhere")).toBeNull(); expect(areaIdByName([], "Gate")).toBeNull(); });
});

describe("form -> partner_save payload", () => {
  const areas = [{ id: "A1", region: "North", area: "Market" }];
  it("a new customer: no id, the area becomes an id, the opening balance is the net", () => {
    const p = toPartnerPayload({ type: "customer", name: "Ali", phone: "1", area: "Market", creditLimit: 5000, priceLevel: "wholesale", status: "active", showOpening: true, debit: 500, credit: 0 }, areas);
    expect(p).toMatchObject({ type: "customer", name: "Ali", areaId: "A1", creditLimit: 5000, priceLevel: "wholesale", openingBalance: 500, status: "active" });
    expect("id" in p).toBe(false);
  });
  it("an edit sends the id; when the opening balance box is hidden (the party has transactions) it is NOT sent, so the server keeps it", () => {
    const p = toPartnerPayload({ id: "X", type: "both", name: "Ali", showOpening: false, debit: 999, credit: 0 }, areas);
    expect(p.id).toBe("X"); expect("openingBalance" in p).toBe(false);
  });
  it("a supplier form sends no credit limit / price level (they stay as the server has them)", () => {
    const p = toPartnerPayload({ id: "X", type: "supplier", name: "Bashir", showOpening: true, debit: 0, credit: 300 }, areas);
    expect("creditLimit" in p).toBe(false); expect("priceLevel" in p).toBe(false); expect(p.openingBalance).toBe(-300);
  });
  it("an empty area clears the area; whatsapp / notes are sent only when the form has them", () => {
    const a = toPartnerPayload({ type: "customer", name: "N", area: "" }, areas); expect(a.areaId).toBeNull(); expect("whatsapp" in a).toBe(false);
    const b = toPartnerPayload({ type: "customer", name: "N", whatsapp: "9", notes: "x" }, areas); expect(b).toMatchObject({ whatsapp: "9", notes: "x" });
  });
  it("the tax number and the exempt flag are sent only when the form has them", () => {
    const a = toPartnerPayload({ type: "customer", name: "N", taxNo: "NTN-1", taxExempt: true }, areas); expect(a).toMatchObject({ taxNo: "NTN-1", taxExempt: true });
    const b = toPartnerPayload({ type: "customer", name: "N" }, areas); expect("taxNo" in b).toBe(false); expect("taxExempt" in b).toBe(false);
    expect(toPartnerPayload({ type: "customer", name: "N", taxNo: "", taxExempt: false }, areas)).toMatchObject({ taxNo: "", taxExempt: false });   // clearing is a value too
  });
  it("a zero opening balance is sent as 0 (so an old opening balance can be cleared)", () => {
    expect(toPartnerPayload({ id: "X", type: "customer", name: "N", showOpening: true, debit: 0, credit: 0 }, areas).openingBalance).toBe(0);
  });
});

describe("the answer of partner_save as an old-shape record (same rule as the server's projection)", () => {
  const base = { id: "P", name: "N", phone: "1", address: "", email: "", area: "Market", status: "active", whatsapp: "", notes: "", createdAt: "2026-01-01T00:00:00.000Z", priceLevel: "retail", creditLimit: 100 };
  it("customer: opening balance is the net, linked nothing", () => {
    const d = legacyFromPartner({ ...base, type: "customer", openingBalance: 500 }, "customer");
    expect(d).toMatchObject({ id: "P", profileType: "customer", openingBalance: 500, creditLimit: 100, priceLevel: "retail", area: "Market" }); expect("linkedSupplierId" in d).toBe(false);
  });
  it("supplier: positive = we owe, so the net is turned around", () => {
    expect(legacyFromPartner({ ...base, type: "supplier", openingBalance: -300 }, "supplier").openingBalance).toBe(300);
    expect(legacyFromPartner({ ...base, type: "supplier", openingBalance: 50 }, "supplier").openingBalance).toBe(-50);
  });
  it("both: linked with the SAME id, the net on one side only", () => {
    const c = legacyFromPartner({ ...base, type: "both", openingBalance: 500 }, "customer"), s = legacyFromPartner({ ...base, type: "both", openingBalance: 500 }, "supplier");
    expect(c).toMatchObject({ profileType: "both", linkedSupplierId: "P", openingBalance: 500 }); expect(s).toMatchObject({ profileType: "both", linkedCustomerId: "P", openingBalance: 0 });
    const c2 = legacyFromPartner({ ...base, type: "both", openingBalance: -200 }, "customer"), s2 = legacyFromPartner({ ...base, type: "both", openingBalance: -200 }, "supplier");
    expect(c2.openingBalance).toBe(0); expect(s2.openingBalance).toBe(200);
  });
});
