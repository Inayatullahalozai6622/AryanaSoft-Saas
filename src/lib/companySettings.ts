// Company options (Settings screen) <-> server. THE SERVER IS THE ONLY SOURCE OF TRUTH.
//  * Saving = a server command (save_company_settings). The screen shows "saved" only after the server accepted it; if the server
//    refuses, nothing changes on this device and the reason is shown. There is no "keep it on the device and retry later".
//  * Reading = the options come from the server at login and every 20 seconds (company_settings_get); this device only holds
//    an in-memory copy for drawing the screen.
//  * Only the Owner can change business options; the server refuses everyone else.
//  * Device-only options (sound, animation, sidebar, list style, display size ...) are screen preferences and never go to the server.
import { supabase } from "./supabase.js";
import { dbLoad, dbSave, DB } from "../modules/db.jsx";

type Obj = Record<string, unknown>;
export const DEVICE_ONLY_KEYS = ["soundEnabled", "successAnim", "sidebarStyle", "listStyle", "displaySize", "numColors", "dashPeriod", "dashOpts", "defaultListRange", "kpiShort", "calcOpts"];
const DERIVED_KEYS = ["code", "features", "cloud"];          // come from the company record at login, never sent as options
const COLUMN_KEYS = ["name", "currency", "fyStartMonth"];    // own columns on the server; can not be removed
const POLL_MS = 20000;

let cid = "", owner = false, rev = -1, needFirstPush = false, busy = false;
let synced: Record<string, string> = {};   // what the server has, per option name (JSON text)
let pollTimer: ReturnType<typeof setInterval> | undefined, firstTimer: ReturnType<typeof setTimeout> | undefined;

const j = (v: unknown) => JSON.stringify(v === undefined ? null : v);
const notice = (title: string, msg: string) => { try { window.dispatchEvent(new CustomEvent("as-notice", { detail: { title, msg } })); } catch { /* ignore */ } };
const friendly = (e: unknown) => String((e as { message?: string })?.message || e).replace(/^[A-Z_]+: /, "");

function businessOf(co: Obj): Obj {
  const o: Obj = {};
  for (const k of Object.keys(co || {})) { if (DEVICE_ONLY_KEYS.includes(k) || DERIVED_KEYS.includes(k) || co[k] === undefined) continue; o[k] = co[k]; }
  return o;
}
function serverBase(s: { settings?: Obj; name?: string; currency?: string; fy_start_month?: number }): Obj {
  const b: Obj = { ...(s.settings || {}) };
  if (s.name !== undefined) b.name = s.name;
  if (s.currency !== undefined) b.currency = s.currency;
  if (s.fy_start_month !== undefined) b.fyStartMonth = s.fy_start_month;
  return b;
}
const makeSynced = (b: Obj) => { const m: Record<string, string> = {}; for (const k of Object.keys(b)) m[k] = j(b[k]); return m; };
function patchFor(next: Obj): Obj {   // only the options that differ from the server
  const cur = businessOf(next), patch: Obj = {};
  for (const k of Object.keys(cur)) if (synced[k] !== j(cur[k])) patch[k] = cur[k];
  for (const k of Object.keys(synced)) if (!(k in cur) && !COLUMN_KEYS.includes(k)) patch[k] = null;
  return patch;
}
// put the server's options into this device's in-memory copy (device-only and derived options are kept as they are)
function applyServer(s: { rev: number; settings: Obj; name: string; currency: string; fy_start_month: number }) {
  const base = serverBase(s), d = dbLoad(), co: Obj = { ...((d.company || {}) as Obj) };
  for (const k of Object.keys(businessOf(co))) if (!(k in base)) delete co[k];
  Object.assign(co, base);
  d.company = co; dbSave();
  rev = s.rev; synced = makeSynced(base);
  try { window.dispatchEvent(new Event("as-company-changed")); } catch { /* ignore */ }
}

// The Settings screen calls this. Resolves {ok:true} only after the server has accepted the change.
export async function saveCompanyOptions(next: Obj): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!supabase || !cid) { DB.setObj("company", next); return { ok: true }; }   // not connected to a server (old single-computer mode)
  const patch = patchFor(next);
  if (!Object.keys(patch).length) return { ok: true };
  try {
    const { data, error } = await supabase.rpc("save_company_settings", { p_company: cid, p_patch: patch });
    if (error) throw error;
    const s = data as { rev: number; settings: Obj; name: string; currency: string; fy_start_month: number };
    applyServer(s);
    return { ok: true };
  } catch (e) { return { ok: false, error: friendly(e) }; }
}

async function pull(): Promise<void> {
  if (!supabase || !cid || busy) return;
  busy = true;
  try {
    if (owner && needFirstPush) {   // one time after this update: options this device already had but the server never saw
      const r = await saveCompanyOptions((dbLoad().company || {}) as Obj);
      if (r.ok) needFirstPush = false; else { notice("Options not saved on the server", r.error); return; }
    }
    const { data, error } = await supabase.rpc("company_settings_get", { p_company: cid });
    if (error || !data) return;
    const s = data as { rev: number; settings: Obj; name: string; currency: string; fy_start_month: number };
    if (s.rev !== rev) applyServer(s);
  } finally { busy = false; }
}

// Called once after login. serverState = what the server holds right now (from my_context).
export function initCompanySettings(companyId: string, isOwner: boolean, serverState: { settings?: Obj; name?: string; currency?: string; fy_start_month?: number }) {
  stopCompanySettings();
  cid = companyId; owner = isOwner; rev = -1; busy = false;
  synced = makeSynced(serverBase(serverState));
  needFirstPush = owner && Object.keys(patchFor((dbLoad().company || {}) as Obj)).length > 0;
  pollTimer = setInterval(() => { if (typeof document === "undefined" || !document.hidden) void pull(); }, POLL_MS);
  firstTimer = setTimeout(() => { void pull(); }, 1000);
}

export function stopCompanySettings() {
  clearTimeout(firstTimer); clearInterval(pollTimer);
  cid = ""; owner = false; rev = -1; synced = {}; needFirstPush = false; busy = false;
}
