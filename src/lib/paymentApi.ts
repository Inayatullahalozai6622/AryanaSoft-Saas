// Customer / supplier payments and cheques on the server (migration 0040).
import { supabase } from "./supabase.js";
import { syncCompanyId } from "./sync.ts";
import { runCommand, type CmdResult } from "./serverCommands.ts";

export const createPayment = (p: Record<string, unknown>): Promise<CmdResult<any>> => runCommand("payment_create", { p_pay: p });
export const updatePayment = (id: string, p: Record<string, unknown>): Promise<CmdResult<any>> => runCommand("payment_update", { p_id: id, p_pay: p });
export const cancelPayment = (id: string, version: number, reason: string): Promise<CmdResult<any>> => runCommand("payment_cancel", { p_id: id, p_version: version, p_reason: reason });
export const settleCheque = (id: string, action: "clear" | "bounce", to: string | null, bank: string | null, reason: string): Promise<CmdResult<any>> =>
  runCommand("cheque_settle", { p_cheque: id, p_action: action, p_to: to, p_bank: bank, p_reason: reason });

async function read(fn: string, args: Record<string, unknown>): Promise<CmdResult<any>> {
  if (!supabase) return { ok: false, error: "Not connected to the server." };
  const { data, error } = await supabase.rpc(fn, { p_company: syncCompanyId(), ...args });
  return error ? { ok: false, error: error.message } : { ok: true, data };
}
export const openBills = (kind: string, partner: string, except: string | null) => read("payment_open_bills", { p_kind: kind, p_partner: partner, p_except: except });
export const chequeList = (status: string) => read("cheque_page", { p_status: status, p_limit: 500 });
export const paymentVersion = (id: string) => read("bill_version", { p_id: id });
