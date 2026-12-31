// Salary and advance: one server command each (it posts the journal, moves cash / bank and checks lock dates).
// Every function answers "" on success, or the message to show.
import { runCommand } from "./serverCommands.ts";

export interface AdvanceInput { empId: string; empName: string; amount: number; method: "cash" | "bank"; bankId?: string; note?: string }
export interface SalaryInput {
  empId: string; empName: string; ym: string; gross: number; bonus: number; otherDed: number; advRec: number;
  method: "cash" | "bank"; bankId?: string; note?: string;
  /** shown on the pay slip only; the server does not calculate with it */
  detail: { salaryType: string; baseSalary: number; counts: Record<string, number> };
}

let busy = false;
let pending: { key: string; requestId: string } | null = null;   // same form again after a lost answer = same request, saved once

async function create(kind: "advance" | "salary", input: AdvanceInput | SalaryInput): Promise<string> {
  if (busy) return "Please wait, the last entry is still being saved.";
  const key = kind + JSON.stringify(input);
  if (pending?.key !== key) pending = { key, requestId: crypto.randomUUID() };
  busy = true;
  try {
    const res = await runCommand("staff_pay_create", { p: { ...input, kind, requestId: pending.requestId } });
    if (!res.ok) return res.error;
    pending = null;
    return "";
  } finally { busy = false; }
}

export const giveAdvance = (input: AdvanceInput) => create("advance", input);
export const paySalary = (input: SalaryInput) => create("salary", input);

export async function cancelStaffPay(id: string, reason: string): Promise<string> {
  const res = await runCommand("staff_pay_cancel", { p_id: id, p_reason: reason });
  return res.ok ? "" : res.error;
}
