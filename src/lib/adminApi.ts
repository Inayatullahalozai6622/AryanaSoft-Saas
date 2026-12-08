// Super admin calls. Every one of these is checked again on the server (is_platform_admin), so hiding a button is never the only protection.
import { supabase } from "./supabase.js";
import { niceError } from "./cloud.js";

export type AdminCompany = {
  id: string; name: string; status: "trial" | "active" | "suspended"; plan: string; trial_ends: string | null;
  max_users: number; users: number; bills: number; last_bill_at: string | null; created_at: string;
};
export type CompanyPatch = { status?: string; plan?: string; trial_ends?: string | null; max_users?: number; reason?: string };

export async function listCompanies(): Promise<AdminCompany[]> {
  const { data, error } = await supabase!.rpc("admin_list_companies");
  if (error) throw new Error(niceError(error));
  return (data || []) as AdminCompany[];
}

export async function updateCompany(id: string, p: CompanyPatch): Promise<void> {
  const { error } = await supabase!.rpc("admin_update_company", {
    p_company: id, p_status: p.status ?? null, p_plan: p.plan ?? null,
    p_trial_ends: p.trial_ends ?? null, p_max_users: p.max_users ?? null, p_reason: p.reason ?? null });
  if (error) throw new Error(niceError(error));
}
