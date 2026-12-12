// Browser-side test of src/lib/companySettings.ts against a fake server (the server is the only source of truth).
// Run: npm install --no-save vitest@2 jsdom   then   npx vitest run tests/browser --environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
const calls: { fn: string; args: any }[] = [];
let serverRev = 0, serverSettings: any = {}, refuse = "";
vi.mock("../../src/lib/supabase.js", () => ({
  supabase: { rpc: async (fn: string, args: any) => {
    calls.push({ fn, args });
    const view = () => { const { name, currency, fyStartMonth, ...rest } = serverSettings; return { rev: serverRev, settings: rest, name: name ?? "Shop", currency: currency ?? "Rs.", fy_start_month: fyStartMonth ?? 1 }; };
    if (fn === "save_company_settings") {
      if (refuse) { const m = refuse; refuse = ""; return { data: null, error: { message: m } }; }
      serverSettings = { ...serverSettings, ...args.p_patch }; for (const k of Object.keys(args.p_patch)) if (args.p_patch[k] === null) delete serverSettings[k];
      serverRev++; return { data: view(), error: null };
    }
    if (fn === "company_settings_get") return { data: view(), error: null };
    return { data: null, error: null };
  } },
}));
const load = async () => ({ db: await import("../../src/modules/db.jsx"), cs: await import("../../src/lib/companySettings.ts") });
describe("company options: the server is the only source of truth", () => {
  beforeEach(() => { calls.length = 0; serverRev = 0; serverSettings = {}; refuse = ""; localStorage.clear(); vi.useFakeTimers(); });
  it("save waits for the server and sends only the changed business options", async () => {
    const { db, cs } = await load(); db.dbSetCloudMode(true);
    db.dbLoad().company = { name: "Shop", currency: "Rs.", fyStartMonth: 1, payOpts: { overpay: "warn" }, soundEnabled: true, features: { hr: true }, code: "x", cloud: true };
    serverSettings = { payOpts: { overpay: "warn" } };
    cs.initCompanySettings("c1", true, { settings: { payOpts: { overpay: "warn" } }, name: "Shop", currency: "Rs.", fy_start_month: 1 });
    await vi.advanceTimersByTimeAsync(1500);
    expect(calls.filter(c => c.fn === "save_company_settings").length).toBe(0);   // nothing differs -> nothing sent
    const r = await cs.saveCompanyOptions({ ...(db.DB.getObj("company") as object), payOpts: { overpay: "block" }, soundEnabled: false });
    expect(r.ok).toBe(true);
    const saves = calls.filter(c => c.fn === "save_company_settings");
    expect(saves.length).toBe(1); expect(saves[0].args.p_patch).toEqual({ payOpts: { overpay: "block" } });   // sound is device-only
    expect((db.DB.getObj("company") as any).payOpts.overpay).toBe("block");        // this device changed only after the server accepted
    expect((db.DB.getObj("company") as any).soundEnabled).toBe(true);              // device-only option untouched by the server copy
    cs.stopCompanySettings();
  });
  it("a refused save changes nothing on this device and returns the reason", async () => {
    const { db, cs } = await load(); db.dbSetCloudMode(true);
    db.dbLoad().company = { name: "Shop", currency: "Rs.", fyStartMonth: 1, payOpts: { overpay: "warn" } };
    cs.initCompanySettings("c1", false, { settings: { payOpts: { overpay: "warn" } }, name: "Shop", currency: "Rs.", fy_start_month: 1 });
    refuse = "NOT_ALLOWED: only the Owner can change company options";
    const r: any = await cs.saveCompanyOptions({ ...(db.DB.getObj("company") as object), payOpts: { overpay: "off" } });
    expect(r.ok).toBe(false); expect(r.error).toContain("only the Owner");
    expect((db.DB.getObj("company") as any).payOpts.overpay).toBe("warn");   // unchanged
    cs.stopCompanySettings();
  });
  it("owner: options this device had but the server never saw are sent once", async () => {
    const { db, cs } = await load(); db.dbSetCloudMode(true);
    db.dbLoad().company = { name: "Shop", currency: "Rs.", fyStartMonth: 1, billOpts: { dup: "warn" }, numbering: { salePrefix: "SL" } };
    cs.initCompanySettings("c1", true, { settings: {}, name: "Shop", currency: "Rs.", fy_start_month: 1 });
    await vi.advanceTimersByTimeAsync(1500);
    const saves = calls.filter(c => c.fn === "save_company_settings");
    expect(saves.length).toBe(1); expect(Object.keys(saves[0].args.p_patch).sort()).toEqual(["billOpts", "numbering"]);
    await vi.advanceTimersByTimeAsync(45000);
    expect(calls.filter(c => c.fn === "save_company_settings").length).toBe(1);   // not repeated
    cs.stopCompanySettings();
  });
  it("every device follows the server (device-only options kept)", async () => {
    const { db, cs } = await load(); db.dbSetCloudMode(true);
    db.dbLoad().company = { name: "Shop", currency: "Rs.", fyStartMonth: 1, payOpts: { overpay: "warn" }, soundEnabled: true };
    cs.initCompanySettings("c1", false, { settings: { payOpts: { overpay: "warn" } }, name: "Shop", currency: "Rs.", fy_start_month: 1 });
    serverSettings = { payOpts: { overpay: "block" }, numbering: { salePrefix: "SL" } }; serverRev = 3;   // the owner changed things on another device
    await vi.advanceTimersByTimeAsync(2000);
    const co: any = db.DB.getObj("company");
    expect(co.payOpts.overpay).toBe("block"); expect(co.numbering.salePrefix).toBe("SL"); expect(co.soundEnabled).toBe(true);
    expect(calls.filter(c => c.fn === "save_company_settings").length).toBe(0);                          // staff never send
    cs.stopCompanySettings();
  });
  it("a change typed straight into this device (not through the server) is overwritten by the server's version", async () => {
    const { db, cs } = await load(); db.dbSetCloudMode(true);
    db.dbLoad().company = { name: "Shop", currency: "Rs.", fyStartMonth: 1, payOpts: { overpay: "warn" } };
    serverSettings = { payOpts: { overpay: "warn" } }; serverRev = 1;
    cs.initCompanySettings("c1", false, { settings: { payOpts: { overpay: "warn" } }, name: "Shop", currency: "Rs.", fy_start_month: 1 });
    await vi.advanceTimersByTimeAsync(1500);
    db.DB.setObj("company", { ...(db.DB.getObj("company") as object), payOpts: { overpay: "off" } }); serverRev = 2;   // somebody bypassed the screen
    await vi.advanceTimersByTimeAsync(25000);
    expect((db.DB.getObj("company") as any).payOpts.overpay).toBe("warn");
    cs.stopCompanySettings();
  });
});
