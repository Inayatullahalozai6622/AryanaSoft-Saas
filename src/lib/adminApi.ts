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

// ── Modules on/off per company ──────────────────────────────
export type FeatureInfo = { features: Record<string, boolean>; plan: string; plan_defaults: Record<string, boolean>; all_keys: string[] };

export async function getFeatures(id: string): Promise<FeatureInfo> {
  const { data, error } = await supabase!.rpc("admin_get_features", { p_company: id });
  if (error) throw new Error(niceError(error));
  return data as FeatureInfo;
}
export async function setFeatures(id: string, features: Record<string, boolean>, reason?: string): Promise<void> {
  const { error } = await supabase!.rpc("admin_set_features", { p_company: id, p_features: features, p_reason: reason ?? null });
  if (error) throw new Error(niceError(error));
}

// ── Audit log ───────────────────────────────────────────────
export type AuditRow = {
  id: number; at: string; company_id: string; company_name: string | null; actor_email: string | null;
  action: string; detail: Record<string, unknown> | null; total: number;
};
export async function listAudit(limit: number, offset: number, search: string): Promise<AuditRow[]> {
  const { data, error } = await supabase!.rpc("admin_audit_list", { p_limit: limit, p_offset: offset, p_company: null, p_search: search || null });
  if (error) throw new Error(niceError(error));
  return (data || []) as AuditRow[];
}
