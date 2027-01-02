// The Approval PIN is checked by the server: a right PIN opens the staff member's "with PIN" permissions for 5 minutes.
import { supabase } from "./supabase.js";
import { syncCompanyId } from "./sync.ts";

export type Unlock = "ok" | "wrong" | "blocked" | "unset" | "offline";

export async function unlockApproval(pin: string): Promise<Unlock> {
  const company = syncCompanyId();
  if (!supabase || !company) return "unset";
  const { data, error } = await supabase.rpc("approval_unlock", { p_company: company, p_pin: pin });
  if (error) return "offline";
  const r = data as { ok: boolean; set: boolean; blocked?: boolean };
  return r.ok ? "ok" : !r.set ? "unset" : r.blocked ? "blocked" : "wrong";
}

/** Owner only. Answers "" on success, or the message to show. */
export async function saveApprovalPin(pin: string): Promise<string> {
  const company = syncCompanyId();
  if (!supabase || !company) return "";
  const { error } = await supabase.rpc("approval_pin_set", { p_company: company, p_pin: pin });
  return error ? error.message.replace(/^[A-Z_]+: /, "") : "";
}
