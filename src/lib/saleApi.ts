// Sale bills on the server (migrations 0028 / 0029). The screen sends what was typed; the SERVER gives the number,
// checks stock and credit, picks lots and cost, adds tax and writes cash, bank and journal in one transaction.
import { useEffect, useState } from "react";
import { supabase } from "./supabase.js";
import { syncCompanyId } from "./sync.ts";
import { runCommand, type CmdResult } from "./serverCommands.ts";
import { listTaxRates, taxDocument } from "./tax.ts";

const round = (n: number, d: number) => { const f = 10 ** d; return Math.round((n + Number.EPSILON) * f) / f; };
export const money = (n: number) => round(n, 2);

export const createSale = (sale: Record<string, unknown>): Promise<CmdResult<any>> => runCommand("sale_create", { p_sale: sale });

async function saleVersion(id: string): Promise<CmdResult<number>> {
  if (!supabase) return { ok: false, error: "Not connected to the server." };
  const { data, error } = await supabase.from("sales").select("version").eq("company_id", syncCompanyId()).eq("id", id).maybeSingle();
  if (error) return { ok: false, error: error.message };
  return data ? { ok: true, data: data.version } : { ok: false, error: "This bill was not found on the server." };
}
/** the version the user OPENED (ask when the edit / cancel window opens), so a change made meanwhile is not overwritten */
export function useSaleVersion(bill: any) {
  const [version, setVersion] = useState<number | null>(null);
  useEffect(() => { let on = true; if (bill?.serverSale) saleVersion(bill.id).then(r => { if (on && r.ok) setVersion(r.data!); }); return () => { on = false; }; }, [bill?.id]);
  return version;
}
export const updateSale = (id: string, version: number, reason: string, sale: Record<string, unknown>): Promise<CmdResult<any>> =>
  runCommand("sale_update", { p_id: id, p_sale: { ...sale, version, reason } });
export const cancelSale = (id: string, version: number, reason: string): Promise<CmdResult<any>> =>
  runCommand("sale_cancel", { p_id: id, p_version: version, p_reason: reason });

/** the tax the server will ADD on top of the screen's prices (0 when tax is off or already inside the price).
 *  old = the bill being edited: it keeps its own tax mode and rates. */
export function useSaleTax(company: any, items: any[], old?: any) {
  const [rates, setRates] = useState<any[]>([]);
  const on = company?.taxEnabled === true;
  useEffect(() => { let alive = true; if (on) listTaxRates().then(r => { if (alive && r.ok) setRates(r.data!.taxRates || []); }); return () => { alive = false; }; }, [on]);
  return (cart: any[], discAmt: number): { tax: number; added: number; subTotal: number; discount: number } => {
    const amounts = cart.map(r => money((Number(r.qty) || 0) * (Number(r.rate) || 0) * (100 - (Number(r.disc) || 0)) / 100));
    const subTotal = money(amounts.reduce((s, a) => s + a, 0));
    const discount = money(Math.max(0, Math.min(subTotal, discAmt)));
    const inclusive = old ? !!old.pricesIncludeTax : on && company?.pricesIncludeTax === true;
    let left = discount;
    const lines = cart.map((r, i) => {
      const share = i === cart.length - 1 ? left : subTotal > 0 ? Math.min(left, money(discount * amounts[i] / subTotal)) : 0;
      left = money(left - share);
      const kept = old?.items?.find((x: any) => x.itemId === r.itemId)?.taxRate;
      const id = items.find(x => x.id === r.itemId)?.taxRateId || company?.defaultTaxRateId;
      const rate = kept ?? (on ? rates.find(t => t.id === id)?.rate || 0 : 0);
      return { amount: money(Math.max(0, amounts[i] - share)), rate, inclusive };
    });
    const tax = lines.length ? taxDocument(lines).tax : 0;
    return { tax, added: inclusive ? 0 : tax, subTotal, discount };
  };
}
