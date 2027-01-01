// Stock audit, count and scrap: server commands (they check stock and lock dates and post the journal).
// Every function answers "" on success, or the message to show.
import { runCommand } from "./serverCommands.ts";
import { flushNow } from "./sync.ts";

let busy = false;
let pending: { key: string; requestId: string } | null = null;   // same form again after a lost answer = same request, saved once

async function run(fn: string, args: Record<string, unknown>): Promise<string> {
  if (busy) return "Please wait, the last entry is still being saved.";
  busy = true;
  try {
    await flushNow();                      // a draft count still on its way is saved first
    const res = await runCommand(fn, args);
    return res.ok ? "" : res.error;
  } finally { busy = false; }
}

async function once(fn: string, input: object): Promise<string> {
  const key = fn + JSON.stringify(input);
  if (pending?.key !== key) pending = { key, requestId: crypto.randomUUID() };
  const error = await run(fn, { p: { ...input, requestId: pending.requestId } });
  if (!error) pending = null;
  return error;
}

export interface AdjustInput { itemId: string; type: "in" | "out"; qty: number; reasonType: string; note: string }
export interface ScrapInput { itemId: string; lotId: string; qty: number; note: string }
export interface CountInput { id: string; no: string; scope?: string; note?: string; date?: string; lines: { itemId: string; counted: number | string | null }[] }

export const adjustStock = (input: AdjustInput) => once("stock_adjust", input);
export const scrapDamaged = (input: ScrapInput) => once("damaged_scrap", input);
export const cancelScrap = (id: string) => run("damaged_scrap_cancel", { p_id: id });
export const postCount = (count: CountInput) => run("stock_count_post", { p: count });
