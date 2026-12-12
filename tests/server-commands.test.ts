// Browser-side test of src/lib/serverCommands.ts against a fake server.
import { describe, it, expect, vi, beforeEach } from "vitest";
const calls: any[] = []; let reply: any = { data: { party: { id: "p1" } }, error: null }; let pulled = 0;
vi.mock("../../src/lib/supabase.js", () => ({ supabase: { rpc: async (fn: string, args: any) => { calls.push({ fn, args }); return reply; } } }));
vi.mock("../../src/lib/sync.ts", () => ({ pullNow: async () => { pulled++; }, syncCompanyId: () => "co-1" }));
describe("server commands", () => {
  beforeEach(() => { calls.length = 0; pulled = 0; reply = { data: { party: { id: "p1" } }, error: null }; });
  it("sends the company id with the arguments, then pulls the new records", async () => {
    const { runCommand } = await import("../../src/lib/serverCommands.ts");
    const r: any = await runCommand("party_save", { p_kind: "customer", p_party: { name: "Ali" } });
    expect(r.ok).toBe(true); expect(r.data.party.id).toBe("p1");
    expect(calls[0]).toEqual({ fn: "party_save", args: { p_company: "co-1", p_kind: "customer", p_party: { name: "Ali" } } });
    expect(pulled).toBe(1);
  });
  it("a refusal returns the plain reason and nothing is pulled", async () => {
    reply = { data: null, error: { message: "DUPLICATE: This name is already taken by an existing customer: Ali" } };
    const { runCommand } = await import("../../src/lib/serverCommands.ts");
    const r: any = await runCommand("party_save", { p_kind: "customer", p_party: { name: "Ali" } });
    expect(r.ok).toBe(false); expect(r.error).toBe("This name is already taken by an existing customer: Ali"); expect(pulled).toBe(0);
  });
});
