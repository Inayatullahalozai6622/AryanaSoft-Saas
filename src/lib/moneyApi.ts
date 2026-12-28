// Expenses, money transfers and opening cash on the server (migration 0041).
import { runCommand, type CmdResult } from "./serverCommands.ts";
import { paymentVersion } from "./paymentApi.ts";

export const createExpense = (e: Record<string, unknown>): Promise<CmdResult<any>> => runCommand("expense_create", { p_exp: e });
export const updateExpense = (id: string, e: Record<string, unknown>): Promise<CmdResult<any>> => runCommand("expense_update", { p_id: id, p_exp: e });
export async function cancelExpense(id: string, version: number | null, reason: string): Promise<string> {
  if (!version) { const v = await paymentVersion(id); if (!v.ok) return v.error; version = v.data; }
  const r = await runCommand("expense_cancel", { p_id: id, p_version: version, p_reason: reason });
  return r.ok ? "" : r.error;
}
export const expenseVersion = paymentVersion;
export const addExpenseCategory = (name: string): Promise<CmdResult<any>> => runCommand("expense_category_save", { p_name: name });
export const removeExpenseCategory = (id: string): Promise<CmdResult<any>> => runCommand("expense_category_remove", { p_id: id });
export const createTransfer = (t: Record<string, unknown>): Promise<CmdResult<any>> => runCommand("transfer_create", { p_t: t });
export async function cancelTransfer(ref: string, reason: string): Promise<string> {
  const r = await runCommand("transfer_cancel", { p_id: ref.replace(/^(pay-xfer|b2b)-/, ""), p_reason: reason });
  return r.ok ? "" : r.error;
}
export const setOpeningCash = (amount: string): Promise<CmdResult<any>> => runCommand("cash_opening_set", { p_amount: amount });
