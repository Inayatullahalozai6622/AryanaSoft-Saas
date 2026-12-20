// The two party forms, rendered for real (jsdom): the tax boxes show only when the company has tax switched on, they carry the saved values,
// and Save sends them to the server command. Run:  npx vitest run tests/ui/party-forms.test.tsx --environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

const calls: any[] = [];
vi.mock("../../src/lib/serverCommands.ts", () => ({
  runCommand: vi.fn(async (fn: string, args: any) => { calls.push({ fn, args }); return { ok: true, data: { partner: { id: "P", name: "x", type: "supplier" } } }; }),
}));
import { DB } from "../../src/modules/db.jsx";
import { SupplierFormModal } from "../../src/modules/suppliers.jsx";
import { CustomerFormModal } from "../../src/modules/customers.jsx";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const mount = async (el: React.ReactElement) => {
  const host = document.createElement("div"); document.body.appendChild(host); const root = createRoot(host);
  await act(async () => { root.render(el); }); return { host, root };
};
const setVal = (input: HTMLInputElement, v: string) => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!; set.call(input, v); input.dispatchEvent(new Event("input", { bubbles: true })); };

beforeEach(() => { calls.length = 0; document.body.innerHTML = ""; DB.setObj("customers", []); DB.setObj("suppliers", []); DB.setObj("areas", []); });

describe("supplier form", () => {
  it("hides the tax boxes when the company has tax off", async () => {
    DB.setObj("company", { name: "Shop", taxEnabled: false });
    const { host } = await mount(<SupplierFormModal editItem={null} cur="Rs." onClose={() => {}} onSaved={() => {}} />);
    expect(host.textContent).not.toContain("Tax registration no.");
    expect(host.textContent).not.toContain("Tax exempt");
  });
  it("shows them when tax is on, with the saved values, and sends them on Save", async () => {
    DB.setObj("company", { name: "Shop", taxEnabled: true });
    const item = { id: "S1", name: "Bashir", phone: "1", address: "", email: "", area: "", status: "active", profileType: "supplier", openingBalance: 0, taxNo: "NTN-77", taxExempt: true };
    const { host } = await mount(<SupplierFormModal editItem={item} cur="Rs." onClose={() => {}} onSaved={() => {}} />);
    expect(host.textContent).toContain("Tax registration no.");
    const taxInput = Array.from(host.querySelectorAll("input")).find((i) => (i as HTMLInputElement).defaultValue === "NTN-77") as HTMLInputElement;
    expect(taxInput).toBeTruthy();
    const box = host.querySelector('input[type="checkbox"]') as HTMLInputElement; expect(box.checked).toBe(true);
    await act(async () => { setVal(taxInput, "NTN-88"); });
    const save = Array.from(host.querySelectorAll("button")).find((b) => /save|update/i.test(b.textContent || "")) as HTMLButtonElement;
    expect(save).toBeTruthy();
    await act(async () => { save.click(); });
    const c = calls.find((x) => x.fn === "partner_save"); expect(c).toBeTruthy();
    expect(c.args.p_partner).toMatchObject({ id: "S1", type: "supplier", taxNo: "NTN-88", taxExempt: true });
  });
  it("sends no tax fields when tax is off (the server keeps what it has)", async () => {
    DB.setObj("company", { name: "Shop", taxEnabled: false });
    const item = { id: "S1", name: "Bashir", phone: "1", address: "", email: "", area: "", status: "active", profileType: "supplier", openingBalance: 0, taxNo: "NTN-77", taxExempt: true };
    const { host } = await mount(<SupplierFormModal editItem={item} cur="Rs." onClose={() => {}} onSaved={() => {}} />);
    const save = Array.from(host.querySelectorAll("button")).find((b) => /save|update/i.test(b.textContent || "")) as HTMLButtonElement;
    await act(async () => { save.click(); });
    const c = calls.find((x) => x.fn === "partner_save"); expect(c).toBeTruthy();
    expect("taxNo" in c.args.p_partner).toBe(false); expect("taxExempt" in c.args.p_partner).toBe(false);
  });
});

describe("customer form", () => {
  const item = { id: "C1", name: "Ahmed", phone: "1", address: "", email: "", area: "", status: "active", profileType: "customer", openingBalance: 0, creditLimit: 100, priceLevel: "retail", taxNo: "GST-5", taxExempt: false };
  const saveBtn = (host: HTMLElement) => Array.from(host.querySelectorAll("button")).find((b) => /save|update/i.test(b.textContent || "")) as HTMLButtonElement;
  it("hides the tax boxes when tax is off", async () => {
    DB.setObj("company", { name: "Shop", taxEnabled: false });
    const { host } = await mount(<CustomerFormModal editItem={null} cur="Rs." onClose={() => {}} onSaved={() => {}} />);
    expect(host.textContent).not.toContain("Tax registration no."); expect(host.textContent).not.toContain("Tax exempt");
  });
  it("shows them when tax is on and sends the changed values (the exempt box too)", async () => {
    DB.setObj("company", { name: "Shop", taxEnabled: true });
    const { host } = await mount(<CustomerFormModal editItem={item} cur="Rs." onClose={() => {}} onSaved={() => {}} />);
    expect(host.textContent).toContain("Tax registration no.");
    const taxInput = Array.from(host.querySelectorAll("input")).find((i) => (i as HTMLInputElement).defaultValue === "GST-5") as HTMLInputElement; expect(taxInput).toBeTruthy();
    const box = host.querySelector('input[type="checkbox"]') as HTMLInputElement; expect(box.checked).toBe(false);
    await act(async () => { setVal(taxInput, "GST-6"); box.click(); });
    await act(async () => { saveBtn(host).click(); });
    const c = calls.find((x) => x.fn === "partner_save"); expect(c).toBeTruthy();
    expect(c.args.p_partner).toMatchObject({ id: "C1", type: "customer", taxNo: "GST-6", taxExempt: true, creditLimit: 100 });
  });
  it("a party that is both: the net opening balance of BOTH records is read (nothing is lost on save)", async () => {
    DB.setObj("company", { name: "Shop", taxEnabled: false });
    DB.setObj("customers", [{ id: "B1", openingBalance: 0 }]); DB.setObj("suppliers", [{ id: "B1", openingBalance: 200 }]);   // we owe them 200, on the supplier side
    const both = { id: "B1", name: "Both", phone: "", address: "", email: "", area: "", status: "active", profileType: "both", openingBalance: 0, creditLimit: 0, priceLevel: "retail" };
    const { host } = await mount(<CustomerFormModal editItem={both} cur="Rs." onClose={() => {}} onSaved={() => {}} />);
    await act(async () => { saveBtn(host).click(); });
    const c = calls.find((x) => x.fn === "partner_save"); expect(c).toBeTruthy();
    expect(c.args.p_partner.openingBalance).toBe(-200);
  });
});
