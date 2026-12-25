// Items master (server tables "products" / "product_lists", migration 0025). Every change is a server command;
// this file only finds the server's id for what the screen is showing (bills still use the old item id = doc_id).
import { supabase } from "./supabase.js";
import { syncCompanyId } from "./sync.ts";
import { runCommand, type CmdResult } from "./serverCommands.ts";

export type ListKind = "category" | "brand" | "unit";
export const STANDARD_UNITS = ["Pcs", "Kg", "Box", "Liter", "Meter", "Dozen", "Pack", "Set", "Ton", "Gram"];
const norm = (s: unknown) => String(s || "").toLowerCase().replace(/\s+/g, "");
const NOT_MOVED = "This item is not in the new item list yet (import pending). Please contact support.";

// the browser can not read tables directly: every lookup is a server function (migration 0033)
export async function productId(docId: string): Promise<CmdResult<string>> {
  if (!supabase) return { ok: false, error: "Not connected to the server." };
  const { data, error } = await supabase.rpc("product_ref", { p_company: syncCompanyId(), p_doc: docId });
  if (error) return { ok: false, error: error.message };
  return data ? { ok: true, data } : { ok: false, error: NOT_MOVED };
}

export async function listEntries(kind: ListKind): Promise<{ id: string; name: string }[]> {
  if (!supabase) return [];
  const { data } = await supabase.rpc("product_list_entries", { p_company: syncCompanyId(), p_kind: kind });
  return data || [];
}

/** item.id is the screen's (old) id; leave it out for a new item */
export async function saveProduct(item: Record<string, unknown>): Promise<CmdResult<any>> {
  const { id: docId, ...rest } = item;
  if (!docId) return runCommand("product_save", { p_item: rest });
  const k = await productId(String(docId));
  return k.ok ? runCommand("product_save", { p_item: { ...rest, id: k.data } }) : k;
}
export async function setProductStatus(docId: string, status: "active" | "inactive"): Promise<CmdResult<any>> {
  const k = await productId(docId);
  return k.ok ? runCommand("product_set_status", { p_id: k.data, p_status: status }) : k;
}
export async function deleteProduct(docId: string): Promise<CmdResult<any>> {
  const k = await productId(docId);
  return k.ok ? runCommand("product_delete", { p_id: k.data }) : k;
}
export const updatePrices = (updates: { id: string; salePrice?: number; lowAlert?: number }[], source: string, sourceNo: unknown): Promise<CmdResult<any>> =>
  runCommand("product_update_prices", { p_updates: updates.map(({ id, ...u }) => ({ docId: id, ...u })), p_source: source, p_source_no: String(sourceNo || "") });

export const addListEntry = (kind: ListKind, name: string): Promise<CmdResult<any>> => runCommand("product_list_save", { p_kind: kind, p_name: name });
/** rename / remove by the name shown on the screen */
export async function renameListEntry(kind: ListKind, oldName: string, newName: string): Promise<CmdResult<any>> {
  const e = (await listEntries(kind)).find(x => norm(x.name) === norm(oldName));
  return e ? runCommand("product_list_save", { p_kind: kind, p_name: newName, p_id: e.id }) : { ok: false, error: "This entry is not on the server yet." };
}
export async function removeListEntry(kind: ListKind, name: string): Promise<CmdResult<any>> {
  const e = (await listEntries(kind)).find(x => norm(x.name) === norm(name));
  return e ? runCommand("product_list_remove", { p_id: e.id }) : { ok: false, error: "This entry is not on the server yet." };
}
