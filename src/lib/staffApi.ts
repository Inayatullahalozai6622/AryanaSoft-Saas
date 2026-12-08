// Staff banana / badalna: server ke Edge Function "staff-admin" se (service_role key browser me kabhi nahi aati).
import { supabase } from "./supabase.js";
import { niceError, refreshContext } from "./cloud.js";

export type StaffInput = {
  username?: string; name: string; role: string; perms: Record<string, unknown>; password?: string; status?: "active" | "disabled";
};

async function call<T>(body: Record<string, unknown>): Promise<T> {
  if (!supabase) throw new Error("Cannot reach the server.");
  const { data, error } = await supabase.functions.invoke("staff-admin", { body });
  if (error) {
    // Function ka asal paigham response body me hota hai
    let msg = error.message;
    try { const j = await (error as { context?: Response }).context?.json(); if (j?.error) msg = j.error; } catch { /* ignore */ }
    throw new Error(niceError(new Error(msg)));
  }
  if (data?.error) throw new Error(niceError(new Error(data.error)));
  return data as T;
}

export async function createStaff(s: StaffInput): Promise<string> {
  const r = await call<{ id: string }>({ action: "create_staff", username: s.username, name: s.name, role: s.role, perms: s.perms, password: s.password });
  await refreshContext();
  return r.id;
}

export async function updateStaff(member: string, s: Partial<StaffInput>): Promise<void> {
  await call({ action: "update_staff", member, name: s.name, role: s.role, perms: s.perms, status: s.status, password: s.password || undefined });
  await refreshContext();
}

// Sirf super admin
export async function adminResetOwner(companyId: string, mode: "link" | "temp", password?: string) {
  return call<{ ok: boolean; mode: string; link: string | null; email: string }>({ action: "admin_reset_owner", company_id: companyId, mode, password });
}
