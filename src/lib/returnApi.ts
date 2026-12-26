// Sale returns on the server (migrations 0036 / 0037).
import { useEffect, useState } from "react";
import { supabase } from "./supabase.js";
import { syncCompanyId } from "./sync.ts";
import { runCommand, type CmdResult } from "./serverCommands.ts";

export const createSaleReturn = (ret: Record<string, unknown>): Promise<CmdResult<any>> => runCommand("sale_return_create", { p_ret: ret });
export const updateSaleReturn = (id: string, version: number, editReason: string, ret: Record<string, unknown>): Promise<CmdResult<any>> =>
  runCommand("sale_return_update", { p_id: id, p_ret: { ...ret, version, editReason } });
export const cancelSaleReturn = (id: string, version: number, reason: string): Promise<CmdResult<any>> =>
  runCommand("sale_return_cancel", { p_id: id, p_version: version, p_reason: reason });

/** the version the user OPENED, so a change made by someone else meanwhile is not overwritten */
export function useReturnVersion(ret: any) {
  const [version, setVersion] = useState<number | null>(null);
  useEffect(() => {
    let on = true; setVersion(null);
    if (ret?.serverReturn && supabase) supabase.rpc("bill_version", { p_company: syncCompanyId(), p_id: ret.id }).then(({ data }: any) => { if (on && data) setVersion(data); });
    return () => { on = false; };
  }, [ret?.id]);
  return version;
}

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
/** the lines of a server sale as the server sees them: one row per item (and damaged flag); "rate" is what the
 *  customer REALLY paid per unit (after line and bill discount, with tax) and "charged" the total for the row */
export function paidLines(bill: any): any[] {
  const items = bill.items || [], sub = Number(bill.subTotal) || 0, disc = Number(bill.discAmt) || 0;
  let left = disc; const map = new Map<string, any>();
  items.forEach((it: any, i: number) => {
    const share = i === items.length - 1 ? left : sub > 0 ? Math.min(left, r2(disc * it.amount / sub)) : 0;
    left = r2(left - share);
    const charged = r2(it.amount - share + (bill.pricesIncludeTax ? 0 : Number(it.tax) || 0));
    const k = it.itemId + (it.dmg ? "~d" : ""), g = map.get(k);
    if (g) { g.qty += it.qty; g.charged = r2(g.charged + charged); }
    else map.set(k, { ...it, charged });
  });
  return [...map.values()].map(g => ({ ...g, rate: g.qty > 0 ? g.charged / g.qty : 0 }));
}
/** money for returning q of a row when "done" units (worth doneAmount) were returned before */
export const returnAmount = (row: any, q: number, done: number, doneAmount: number) =>
  q <= 0 ? 0 : Math.abs(q - (row.qty - done)) < 1e-9 ? r2(row.charged - doneAmount) : r2(row.charged * q / row.qty);

// ── Purchase returns (migration 0038) ─────────────────────
export const createPurchaseReturn = (ret: Record<string, unknown>): Promise<CmdResult<any>> => runCommand("purchase_return_create", { p_ret: ret });
export const updatePurchaseReturn = (id: string, version: number, editReason: string, ret: Record<string, unknown>): Promise<CmdResult<any>> =>
  runCommand("purchase_return_update", { p_id: id, p_ret: { ...ret, version, editReason } });
export const cancelPurchaseReturn = (id: string, version: number, reason: string): Promise<CmdResult<any>> =>
  runCommand("purchase_return_cancel", { p_id: id, p_version: version, p_reason: reason });
