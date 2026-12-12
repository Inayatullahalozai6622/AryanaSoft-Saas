// Server commands: every business action (save a customer, delete an area ...) is ONE call to a server function.
// The server checks permission and rules, does all the work in one transaction and answers; this device then pulls the new records.
// Nothing is changed on this device before the server has said yes.
import { supabase } from "./supabase.js";
import { pullNow, syncCompanyId } from "./sync.ts";

export type CmdResult<T = any> = { ok: true; data: T } | { ok: false; error: string };
const friendly = (e: unknown) => String((e as { message?: string })?.message || e).replace(/^[A-Z_]+: /, "");

export async function runCommand<T = any>(fn: string, args: Record<string, unknown>): Promise<CmdResult<T>> {
  if (!supabase) return { ok: false, error: "Not connected to the server." };
  const company = syncCompanyId();
  if (!company) return { ok: false, error: "Not logged in to a company." };
  try {
    const { data, error } = await supabase.rpc(fn, { p_company: company, ...args });
    if (error) throw error;
    try { await pullNow(); } catch { /* the periodic refresh will bring it */ }
    return { ok: true, data: data as T };
  } catch (e) { return { ok: false, error: friendly(e) }; }
}
