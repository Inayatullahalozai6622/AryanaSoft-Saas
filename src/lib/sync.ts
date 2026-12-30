// Cloud Store (browser side).
// The software keeps working on a fast local copy (exactly as before). This file watches every save, works out which
// records changed, and sends them to the server in one all-or-nothing step. It also pulls other users' changes.
import { supabase } from "./supabase.js";
import { stopCompanySettings } from "./companySettings.ts";
import { staffShadowReset } from "../modules/permissions.jsx";
import { dbLoad, dbSave, dbSetSaveHook, dbSetCloudMode, CLOUD_LOCAL_KEYS } from "../modules/db.jsx";

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Rec = Record<string, unknown>;
type Op = { coll: string; id: string; op: "put" | "del"; data?: unknown; base: number | null };
type Batch = { id: string; ops: Op[]; hashes: Record<string, string> };
type Base = { rev: number; h: string };
type State = { chg: number; outbox: Batch[] };
type ServerDoc = { id: string; rev: number; data: unknown };
type CommitResult = { chg: number; results: { coll: string; id: string; rev: number; deleted?: boolean }[]; renumbered: { coll: string; id: string; no: string; was: string; field?: string }[] };
type ChangeRow = { coll: string; id: string; rev: number; deleted: boolean; data: unknown };

const SEP = "\u0001";
const BLOB = "__blob__";
// Must match cloud_local_only() on the server: these stay in this browser only
const LOCAL_ONLY: string[] = CLOUD_LOCAL_KEYS;
const POLL_MS = 6000, FLUSH_MS = 30, CHUNK = 500;

let company = "";
let ready = false, busy = false, stopped = true;
let state: State = { chg: 0, outbox: [] };
const base = new Map<string, Base>();
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let pollTimer: ReturnType<typeof setInterval> | undefined;

const emit = (name: string, detail: unknown) => { try { window.dispatchEvent(new CustomEvent(name, { detail })); } catch { /* ignore */ } };
const notice = (title: string, msg: string) => emit("as-notice", { title, msg });
// The save gate: while a change is on its way the screen is locked; if it fails the user is told plainly and nothing looks "saved"
let lastGate = { state: "idle", msg: "" };
const gate = (st: "idle" | "saving" | "neterr" | "rejected", msg?: string) => { lastGate = { state: st, msg: msg || "" }; emit("as-save-gate", lastGate); };
export const currentGate = () => lastGate;
export const syncCompanyId = () => company;
export const closeGate = () => gate("idle");

// ---------- stable hash (same record => same hash, whatever the key order) ----------
function stable(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
  if (typeof v === "object") {
    const o = v as Rec;
    return "{" + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + stable(o[k])).join(",") + "}";
  }
  if (typeof v === "number" && !isFinite(v)) return "null";
  return JSON.stringify(v);
}
function hash(v: unknown): string {
  const s = stable(v); let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36) + s.length.toString(36);
}
const uuid = (): string => (crypto && "randomUUID" in crypto) ? crypto.randomUUID() : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => { const r = Math.random() * 16 | 0; return (c === "x" ? r : (r & 3 | 8)).toString(16); });

// ---------- which lists are "one record per row" and which are one blob ----------
const isRec = (x: unknown): x is Rec => !!x && typeof x === "object" && !Array.isArray(x);
function docList(v: unknown): v is Rec[] {
  if (!Array.isArray(v)) return false;
  const seen = new Set<string>();
  for (const it of v) {
    if (!isRec(it)) return false;
    const id = it.id; if (typeof id !== "string" && typeof id !== "number") return false;
    const k = String(id); if (!k || k === BLOB || seen.has(k)) return false; seen.add(k);
  }
  return true;
}

// Nothing about the business data is kept in this browser: every login loads it fresh from the server.

// ---------- what changed locally since the last sync ----------
function computeOps(): { ops: Op[]; hashes: Record<string, string> } {
  const d = dbLoad() as Rec; const puts: Op[] = [], dels: Op[] = []; const hashes: Record<string, string> = {}; const seen = new Set<string>();
  for (const coll of Object.keys(d)) {
    if (LOCAL_ONLY.indexOf(coll) >= 0) continue;
    const v = d[coll]; if (v === undefined) continue;
    const items: [string, unknown][] = docList(v) ? v.map((it) => [String(it.id), it] as [string, unknown]) : [[BLOB, v]];
    for (const [id, data] of items) {
      const k = coll + SEP + id; seen.add(k); const h = hash(data); const bs = base.get(k);
      if (!bs || bs.h !== h) { puts.push({ coll, id, op: "put", data, base: bs ? bs.rev : null }); hashes[k] = h; }
    }
  }
  base.forEach((bs, k) => { if (!seen.has(k)) { const [coll, id] = k.split(SEP); dels.push({ coll, id, op: "del", base: bs.rev }); } });
  return { ops: dels.concat(puts), hashes };   // removals first: a bill moved to "cancelled" must free its number before it is re-used
}
export function pendingCount(): number { return ready ? computeOps().ops.length + state.outbox.reduce((n, b) => n + b.ops.length, 0) : 0; }

// ---------- applying server data to the local copy ----------
function wipeLocalSynced(d: Rec) {
  for (const k of Object.keys(d)) { if (LOCAL_ONLY.indexOf(k) >= 0) continue; if (Array.isArray(d[k])) d[k] = []; else delete d[k]; }
}
function setDoc(d: Rec, coll: string, id: string, data: unknown) {
  if (id === BLOB) { d[coll] = data; return; }
  let arr = d[coll]; if (!Array.isArray(arr)) { arr = []; d[coll] = arr; }
  const a = arr as Rec[]; const i = a.findIndex((x) => isRec(x) && String(x.id) === id);
  if (i >= 0) a[i] = data as Rec; else a.push(data as Rec);
}
function dropDoc(d: Rec, coll: string, id: string) {
  if (id === BLOB) { delete d[coll]; return; }
  const arr = d[coll]; if (!Array.isArray(arr)) return;
  const i = (arr as Rec[]).findIndex((x) => isRec(x) && String(x.id) === id); if (i >= 0) arr.splice(i, 1);
}
const localHash = (d: Rec, coll: string, id: string): string | null => {
  if (id === BLOB) return d[coll] === undefined ? null : hash(d[coll]);
  const arr = d[coll]; if (!Array.isArray(arr)) return null;
  const r = (arr as Rec[]).find((x) => isRec(x) && String(x.id) === id); return r ? hash(r) : null;
};

async function fullLoad(keepLocalIfEmpty = false): Promise<{ empty: boolean }> {
  const { data, error } = await supabase!.rpc("cloud_load", { p_company: company });
  if (error) throw error;
  const res = data as { chg: number; colls: Record<string, { blob: boolean; docs: ServerDoc[] }> };
  const d = dbLoad() as Rec; const names = Object.keys(res.colls || {});
  if (keepLocalIfEmpty && names.length === 0) { base.clear(); state = { chg: res.chg || 0, outbox: [] }; return { empty: true }; }
  wipeLocalSynced(d); base.clear();
  for (const coll of names) {
    const c = res.colls[coll];
    if (c.blob) { const doc = c.docs.find((x) => x.id === BLOB) || c.docs[0]; d[coll] = doc.data; base.set(coll + SEP + BLOB, { rev: doc.rev, h: hash(doc.data) }); }
    else { d[coll] = c.docs.map((x) => x.data); c.docs.forEach((x) => base.set(coll + SEP + x.id, { rev: x.rev, h: hash(x.data) })); }
  }
  state = { chg: res.chg || 0, outbox: [] }; dbSave(); staffShadowReset();
  return { empty: names.length === 0 };
}

// ---------- sending ----------
function escapeRe(s: string) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
function deepReplace(v: unknown, re: RegExp, to: string): unknown {
  if (typeof v === "string") return re.test(v) ? v.replace(re, to) : v;
  if (Array.isArray(v)) { v.forEach((x, i) => { v[i] = deepReplace(x, re, to); }); return v; }
  if (isRec(v)) { for (const k of Object.keys(v)) v[k] = deepReplace(v[k], re, to); return v; }
  return v;
}
function applyCommit(batch: Batch, r: CommitResult) {
  const d = dbLoad() as Rec;
  for (const x of r.results) {
    const k = x.coll + SEP + x.id;
    if (x.deleted) base.delete(k); else base.set(k, { rev: x.rev, h: batch.hashes[k] || "" });
  }
  // The server gave a different document number because another user used it first: update the local copy everywhere
  for (const n of r.renumbered || []) {
    const arr = d[n.coll] as Rec[] | undefined; const rec = Array.isArray(arr) ? arr.find((x) => isRec(x) && String(x.id) === n.id) : undefined;
    if (rec) {
      rec[n.field || "no"] = n.no; base.set(n.coll + SEP + n.id, { rev: base.get(n.coll + SEP + n.id)?.rev || 1, h: hash(rec) });
      const re = new RegExp("(?<![\\w-])" + escapeRe(n.was) + "(?![\\w-])", "g");
      for (const op of batch.ops) {   // linked records saved together with the bill (cashbook, stock history ...) mention its number too
        if (op.op !== "put" || (op.coll === n.coll && op.id === n.id)) continue;
        const lrec = (docListArr(d, op.coll)).find((x) => String(x.id) === op.id); if (lrec) deepReplace(lrec, re, n.no);
      }
    }
    notice("Document number changed", "Another user saved a document with number " + n.was + " at the same moment, so yours was saved as " + n.no + ".");
  }
  // Move the "seen up to" counter only when nobody else saved in between; otherwise the next pull must fetch their changes too
  if (r.chg === state.chg + 1) state.chg = r.chg;
}
const docListArr = (d: Rec, coll: string): Rec[] => (Array.isArray(d[coll]) ? (d[coll] as unknown[]).filter(isRec) as Rec[] : []);

const msgOf = (e: unknown): string => String((e && (e as { message?: string }).message) || e || "");
// A request that never answers (wifi with no internet) must not freeze the screen: after 20 seconds it counts as "no connection".
// Trying again later is safe: the same batch number is never applied twice by the server.
const withTimeout = <T,>(p: PromiseLike<T>, ms: number): Promise<T> => new Promise<T>((res, rej) => { const t = setTimeout(() => rej(new Error("Network timeout")), ms); Promise.resolve(p).then((v) => { clearTimeout(t); res(v); }, (e) => { clearTimeout(t); rej(e); }); });
const isNetwork = (m: string) => !m || /fetch|network|timeout|load failed|abort|offline|connection/i.test(m);

// The server refused (or another user changed the same record): throw the local change away, load the server's version, tell the user
async function revertToServer(why: string) {
  state.outbox = []; afterQ = [];
  try { await fullLoad(); emit("as-cloud-refresh", {}); gate("rejected", why); }
  catch { gate("neterr", "No internet connection. Your last change is NOT saved."); }
}

export async function flushNow(): Promise<void> {
  if (!ready || busy || stopped) return;
  busy = true;
  try {
    for (let guard = 0; guard < 400; guard++) {
      if (!state.outbox.length) {
        const { ops, hashes } = computeOps(); if (!ops.length) break;
        for (let i = 0; i < ops.length; i += CHUNK) {
          const part = ops.slice(i, i + CHUNK); const hs: Record<string, string> = {};
          part.forEach((o) => { const k = o.coll + SEP + o.id; if (hashes[k]) hs[k] = hashes[k]; });
          state.outbox.push({ id: uuid(), ops: part, hashes: hs });
        }
      }
      const batch = state.outbox[0]; gate("saving");
      const { data, error } = await withTimeout<{ data: unknown; error: unknown }>(supabase!.rpc("cloud_commit", { p_company: company, p_batch: batch.id, p_ops: batch.ops }), 20000);
      if (error) {
        const m = msgOf(error);
        if (/CONFLICT/.test(m)) { await revertToServer("Another user changed the same record at the same moment, so your last change was NOT saved. The latest data has been loaded. Please check it and repeat your change."); return; }
        if (/NOT_ALLOWED|VALIDATION|LOCKED|COMPANY_SUSPENDED/.test(m)) { await revertToServer("The server did not accept your last change, so it was NOT saved: " + m.replace(/^[A-Z_]+:\s*/, "")); return; }
        if (isNetwork(m)) { gate("neterr", "No internet connection. Your last change is NOT saved yet."); return; }
        gate("neterr", "Server problem: " + m + ". Your last change is NOT saved yet."); return;
      }
      state.outbox.shift(); applyCommit(batch, data as CommitResult); dbSave(); staffShadowReset();
      if ((data as CommitResult).renumbered?.length) emit("as-cloud-refresh", {});
    }
    if (lastGate.state === "saving") gate("idle");   // never hide an error message that is still waiting for the user
    if (lastGate.state === "idle") drainAfterSave();
  } catch (e) {
    gate("neterr", isNetwork(msgOf(e)) ? "No internet connection. Your last change is NOT saved yet." : "Server problem: " + msgOf(e) + ". Your last change is NOT saved yet.");
  } finally { busy = false; }
}

// ---------- "do this only after the server said yes" ----------
// Modules put their success work (sound, print, animation, clearing the form) into afterSave(). It runs once every pending change
// is confirmed by the server. If the server refuses, or the user discards the change, it never runs.
let afterQ: Array<() => void> = [];
export function afterSave(fn: () => void): void {
  if (!ready || stopped) { fn(); return; }          // not in cloud mode: nothing to wait for
  afterQ.push(fn); clearTimeout(flushTimer); flushTimer = setTimeout(() => { void flushNow(); }, 0);
}
function drainAfterSave() {
  if (!afterQ.length || state.outbox.length || computeOps().ops.length) return;
  const q = afterQ; afterQ = []; q.forEach((f) => { try { f(); } catch { /* a screen problem must not stop the others */ } });
}

// Buttons of the lock screen
export function retrySave() { gate("saving"); void flushNow(); }
export function hasUnsaved(): boolean { return ready && (state.outbox.length > 0 || computeOps().ops.length > 0); }

// ---------- receiving other users' changes ----------
export async function pullNow(): Promise<void> {
  if (!ready || busy || stopped || state.outbox.length) return;
  busy = true;
  try {
    const { data, error } = await supabase!.rpc("cloud_changes", { p_company: company, p_since: state.chg });
    if (error) throw error;
    const res = data as { chg: number; rows: ChangeRow[] }; if (!res.rows.length) { state.chg = res.chg; return; }
    const d = dbLoad() as Rec; let touched = false;
    for (const row of res.rows) {
      const k = row.coll + SEP + row.id; const bs = base.get(k); const lh = localHash(d, row.coll, row.id);
      const dirty = bs ? (lh !== bs.h) : (lh !== null);   // changed here and not yet sent: leave it, the server will tell us at save time
      if (dirty) continue;
      if (row.deleted) { dropDoc(d, row.coll, row.id); base.delete(k); }
      else { setDoc(d, row.coll, row.id, row.data); base.set(k, { rev: row.rev, h: hash(row.data) }); }
      touched = true;
    }
    state.chg = res.chg;
    if (touched) { dbSave(); staffShadowReset(); emit("as-cloud-refresh", {}); }
  } catch { /* offline: try again on the next round */ } finally { busy = false; }
}

// ---------- start / stop ----------
export async function startSync(companyId: string): Promise<void> {
  stopSync(); company = companyId; stopped = false; dbSetCloudMode(true);
  const r = await fullLoad(true);   // always the server's version. If the server is still empty, whatever this browser holds is uploaded once (first-time move).
  ready = true;
  if (r.empty) await flushNow();
  dbSetSaveHook(() => { if (!ready || stopped) return; clearTimeout(flushTimer); flushTimer = setTimeout(() => { void flushNow(); }, FLUSH_MS); });
  pollTimer = setInterval(() => { if (typeof document === "undefined" || !document.hidden) void pullNow(); }, POLL_MS);
  window.addEventListener("online", onOnline); document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("beforeunload", onUnload);
}
const onOnline = () => { void pullNow(); };
const onVisible = () => { if (!document.hidden) void pullNow(); };
const onUnload = (e: BeforeUnloadEvent) => { if (hasUnsaved()) { e.preventDefault(); e.returnValue = ""; } };

export function stopSync() {
  stopCompanySettings();
  stopped = true; ready = false; dbSetCloudMode(false); clearTimeout(flushTimer); clearInterval(pollTimer); dbSetSaveHook(null as unknown as () => void);
  try { window.removeEventListener("online", onOnline); document.removeEventListener("visibilitychange", onVisible); window.removeEventListener("beforeunload", onUnload); } catch { /* ignore */ }
}
export type { Json };
