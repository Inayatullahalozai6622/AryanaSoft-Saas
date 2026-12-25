// Purchase bills on the server (migrations 0031 / 0032). The screen sends what was typed; the SERVER gives the number,
// adds stock lots with their landed cost (discount + transport), input tax, cash, bank and journal in one transaction.
import { useEffect, useState } from "react";
import { supabase } from "./supabase.js";
import { syncCompanyId } from "./sync.ts";
import { runCommand, type CmdResult } from "./serverCommands.ts";

export const createPurchase = (bill: Record<string, unknown>): Promise<CmdResult<any>> => runCommand("purchase_create", { p_bill: bill });
export const updatePurchase = (id: string, version: number, reason: string, bill: Record<string, unknown>): Promise<CmdResult<any>> =>
  runCommand("purchase_update", { p_id: id, p_bill: { ...bill, version, reason } });
export const cancelPurchase = (id: string, version: number, reason: string): Promise<CmdResult<any>> =>
  runCommand("purchase_cancel", { p_id: id, p_version: version, p_reason: reason });

/** the version the user OPENED, so a change made by someone else meanwhile is not overwritten */
export function usePurchaseVersion(bill: any) {
  const [version, setVersion] = useState<number | null>(null);
  useEffect(() => {
    let on = true;
    if (bill?.serverPurchase && supabase) supabase.from("purchases").select("version").eq("company_id", syncCompanyId()).eq("id", bill.id).maybeSingle()
      .then(({ data }: any) => { if (on && data) setVersion(data.version); });
    return () => { on = false; };
  }, [bill?.id]);
  return version;
}
