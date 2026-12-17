// Oracle for the costing engine: builds random but realistic stock histories with the REAL local engine (src/modules/inventory-core.jsx)
// and records what that engine says. The server engine (SQL) must give exactly the same numbers.
// Run: TZ=UTC N=300 SEED0=1 npx vitest run tests/engine/gen-scenarios.test.ts --environment jsdom
import { describe, it, vi } from "vitest";
import fs from "node:fs";
import { DB } from "../../src/modules/db.jsx";
import { fifoState, fifoPlan, recomputeItemCost, FIFO_CONFLICTS } from "../../src/modules/inventory-core.jsx";

const N = parseInt(process.env.N || "300"), SEED0 = parseInt(process.env.SEED0 || "1");
const OUT = process.env.OUT || "/tmp/engine_scenarios.json";
const TODAY = "2026-12-20";
const LISTS = ["inventory", "bills", "sale_returns", "purchase_returns", "stock_movements", "dasti", "damaged_scraps", "cost_method_log"];

function mulberry(a: number) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const addDays = (d: string, n: number) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

function canon(st: any) {
  const lots = st.lots.map((l: any) => ({ id: l.id, qty: l.qty, cost: l.cost, origCost: l.origCost, remaining: l.remaining, dmgHeld: l.dmgHeld, purRet: l.purRet, sold: l.sold, other: l.other, dmgIn: l.dmgIn, pDmg: l.pDmg, sDmg: l.sDmg, scrap: l.scrap, expiry: l.expiry }));
  return JSON.parse(JSON.stringify({
    stock: st.stock, value: st.value, dmgStock: st.dmgStock, dmgValue: st.dmgValue, avgCost: st.avgCost, nextCost: st.nextCost, costMethod: st.costMethod,
    lots, saleLineCost: st.saleLineCost, saleReturnCost: st.saleReturnCost, unitByKey: st.unitByKey, auditCost: st.auditCost, scrapCost: st.scrapCost, evUnit: st.evUnit,
    issues: st.issues.map((i: any) => ({ type: i.type, lotId: i.lotId, doc: i.doc, remaining: i.remaining })), unallocated: st.unallocated.map((c: any) => c.docId),
  }));
}

function scenario(seed: number) {
  const rnd = mulberry(seed * 7919 + 13);
  const r = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
  const money = () => rnd() < 0.7 ? r(1, 50000) / 100 : Math.round(rnd() * 1000000) / 1000;
  const qtyF = () => rnd() < 0.8 ? r(1, 40) : r(1, 4000) / 100;
  LISTS.forEach(k => DB.set(k, []));
  const itemId = "it1";
  let day = 0, sec = 0, n = 0;
  const stamp = () => { sec += r(1, 3000); const date = addDays("2026-01-01", day + Math.floor(sec / 80000)); const s = sec % 80000; const hh = String(Math.floor(s / 3600)).padStart(2, "0"), mm = String(Math.floor(s % 3600 / 60)).padStart(2, "0"), ss = String(s % 60).padStart(2, "0"); return { date, createdAt: `${date}T${hh}:${mm}:${ss}.${String(r(0, 999)).padStart(3, "0")}Z` }; };
  const id = (p: string) => p + (++n).toString(36) + r(100, 999).toString(36);
  const push = (k: string, doc: any) => { const L = DB.get(k) || []; L.push(doc); DB.set(k, L); };
  const openingQ = rnd() < 0.6 ? qtyF() : 0;
  const created = `2026-01-01T0${r(0, 9)}:00:00.000Z`;
  DB.set("inventory", [{ id: itemId, name: "X", openingStock: openingQ, openingCost: money(), openingExpiry: rnd() < 0.3 ? "2027-05-01" : "", createdAt: created, cp: money(), purchasePrice: money() },
                       { id: "it2", name: "Y", openingStock: 0, openingCost: 0, createdAt: created }]);
  const useAvg = rnd() < 0.5;
  const ops = r(6, 45);
  for (let o = 0; o < ops; o++) {
    if (rnd() < 0.15) day += r(0, 3);
    const st = fifoState(itemId);
    const t = stamp();
    const x = rnd();
    if (x < 0.22) {                                   // purchase bill (sometimes several lines of the item, a filler item and a bill discount)
      const lines: any[] = [];
      const nl = rnd() < 0.2 ? 2 : 1;
      for (let i = 0; i < nl; i++) { const rate = money(); lines.push({ itemId, qty: qtyF(), rate, ...(rnd() < 0.4 ? { cp: rate } : {}), ...(rnd() < 0.2 ? { expiry: `2027-0${r(1, 9)}-15` } : {}) }); }
      if (rnd() < 0.3) lines.push({ itemId: "it2", qty: r(1, 10), rate: money() });
      const sub = lines.reduce((s, l) => s + l.qty * (l.cp ?? l.rate), 0);
      push("bills", { id: id("p"), no: "PUR-" + n, type: "purchase", ...t, items: lines, discAmt: rnd() < 0.3 ? Math.round(sub * rnd() * 30) / 100 : 0 });
    } else if (x < 0.46) {                            // sale bill (good stock, sometimes also a damaged-bucket line)
      const lines: any[] = [];
      const q1 = Math.min(qtyF(), st.stock); 
      if (q1 > 0.0001) { const pl = fifoPlan({ itemId, qty: q1, cutoff: t.createdAt, oldAlloc: [], st, dmg: false }); if (pl.ok) lines.push({ itemId, qty: pl.qty, rate: money(), cp: pl.cost, lots: pl.lots }); }
      if (st.dmgStock > 0 && rnd() < 0.3) { const q2 = Math.min(qtyF(), st.dmgStock); const pl = fifoPlan({ itemId, qty: q2, cutoff: t.createdAt, oldAlloc: [], st, dmg: true }); if (pl.ok) lines.push({ itemId, qty: pl.qty, rate: money(), cp: pl.cost, lots: pl.lots, dmg: true }); }
      if (lines.length) push("bills", { id: id("s"), no: "INV-" + n, type: "sale", customerId: "c1", ...t, items: lines });
    } else if (x < 0.56) {                            // sale return
      const sales = (DB.get("bills") || []).filter((b: any) => b.type === "sale" && b.items.some((i: any) => i.itemId === itemId));
      if (sales.length) { const b = sales[r(0, sales.length - 1)]; const sold = b.items.filter((i: any) => i.itemId === itemId).reduce((s: number, i: any) => s + i.qty, 0);
        const got = (DB.get("sale_returns") || []).filter((x: any) => x.billId === b.id).reduce((s: number, x: any) => s + x.items.reduce((a: number, i: any) => a + i.returnQty, 0), 0);
        const left = sold - got; if (left > 0.001) { const q = Math.min(left, rnd() < 0.5 ? left : Math.max(0.01, Math.round(left * rnd() * 100) / 100)); push("sale_returns", { id: id("r"), billId: b.id, ...t, items: [{ itemId, returnQty: q, dmgQty: rnd() < 0.4 ? Math.round(q * rnd() * 100) / 100 : 0 }] }); } }
    } else if (x < 0.64) {                            // purchase return (good units, damaged-bucket units, damaged units straight from good stock)
      const L = st.lots.filter((l: any) => l.id.startsWith("P|") && (l.remaining > 0.001 || l.dmgHeld > 0.001));
      if (L.length) { const l = L[r(0, L.length - 1)]; const bid = l.id.slice(2);
        const dd = Math.min(l.remaining, rnd() < 0.3 ? Math.round(l.remaining * rnd() * 100) / 100 : 0), g = Math.min(l.remaining - dd, Math.round((l.remaining - dd) * rnd() * 100) / 100), b = Math.min(l.dmgHeld, rnd() < 0.5 ? Math.round(l.dmgHeld * rnd() * 100) / 100 : 0);
        const q = g + dd + b; if (q > 0.001) push("purchase_returns", { id: id("pr"), billId: bid, ...t, items: [{ itemId, returnQty: q, dmgQty: b + dd, dmgDirect: dd }] }); }
    } else if (x < 0.70) {                            // audit: found stock
      push("stock_movements", { id: id("m"), itemId, source: "audit", type: "in", qty: qtyF(), lotCost: money(), ...t });
    } else if (x < 0.78) {                            // audit: missing stock (or good -> damaged)
      const q = Math.min(qtyF(), st.stock); if (q > 0.0001) { const pl = fifoPlan({ itemId, qty: q, cutoff: t.createdAt, oldAlloc: [], st, dmg: false }); if (pl.ok) push("stock_movements", { id: id("m"), itemId, source: "audit", type: "out", qty: pl.qty, lots: pl.lots, ...(rnd() < 0.4 ? { toDamaged: true } : {}), ...t }); }
    } else if (x < 0.84) {                            // dasti: stock handed to / received from another shop
      if (rnd() < 0.5) push("dasti", { id: id("d"), kind: "stock", itemId, direction: "in", qty: qtyF(), lotCost: money(), refNo: "DS-" + n, returned: 0, ...t });
      else { const q = Math.min(qtyF(), st.stock); if (q > 0.0001) { const pl = fifoPlan({ itemId, qty: q, cutoff: t.createdAt, oldAlloc: [], st, dmg: false }); if (pl.ok) push("dasti", { id: id("d"), kind: "stock", itemId, direction: "out", qty: pl.qty, lots: pl.lots, unitCost: pl.cost, refNo: "DS-" + n, returned: 0, ...t }); } }
    } else if (x < 0.88) {                            // dasti return
      const L = DB.get("dasti") || []; if (L.length) { const d = L[r(0, L.length - 1)]; const room = d.qty - (d.returned || 0); if (room > 0.001) { d.returned = Math.round(((d.returned || 0) + Math.min(room, Math.round(room * rnd() * 100) / 100 + 0.01)) * 100) / 100; DB.set("dasti", L); } }
    } else if (x < 0.93) {                            // scrap damaged units
      const L = st.lots.filter((l: any) => l.dmgHeld > 0.001); if (L.length) { const l = L[r(0, L.length - 1)]; const q = Math.min(l.dmgHeld, Math.round(l.dmgHeld * (0.3 + rnd() * 0.7) * 100) / 100 || l.dmgHeld); if (q > 0.0001) push("damaged_scraps", { id: id("x"), itemId, lots: [{ lotId: l.id, qty: q }], ...t }); }
    } else if (useAvg) {                              // costing method change
      const L = DB.get("cost_method_log") || []; L.push({ effective: t.date, method: L.length % 2 === 0 ? "avg" : "fifo" }); DB.set("cost_method_log", L);
    }
  }
  if (useAvg && !(DB.get("cost_method_log") || []).length) DB.set("cost_method_log", [{ effective: addDays("2026-01-01", r(0, 120)), method: "avg" }]);
  const docs: any = {}; LISTS.forEach(k => docs[k] = JSON.parse(JSON.stringify(DB.get(k) || [])));
  const asOns: (string | null)[] = [null, addDays("2026-01-01", r(10, 150)), addDays("2026-01-01", r(150, 300))];
  // allocation questions ("which lots would this sale take?") asked of the final state, with the real fifoPlan
  const stF = fifoState(itemId); const plans: any[] = [];
  for (let i = 0; i < 6; i++) {
    const dmg = rnd() < 0.3; const pool = dmg ? stF.dmgStock : stF.stock;
    const qty = rnd() < 0.15 ? pool + r(1, 50) / 10 : Math.round(Math.max(0.01, pool * rnd()) * 100) / 100 || 1;
    let cutoff: string | null = rnd() < 0.5 ? null : addDays("2026-01-01", r(5, 330)) + "T" + String(r(0, 23)).padStart(2, "0") + ":00:00.000Z";
    if (rnd() < 0.35 && stF.lots.length) cutoff = stF.lots[r(0, stF.lots.length - 1)].createdAt || null;   // exactly the moment a lot was created (the edge of the rule)
    let oldAlloc: any[] = []; if (rnd() < 0.4 && stF.lots.length) { const l = stF.lots[r(0, stF.lots.length - 1)]; oldAlloc = [{ lotId: l.id, qty: Math.round(Math.max(0.01, (dmg ? l.dmgHeld : l.remaining) * rnd()) * 100) / 100 }]; if (rnd() < 0.3) oldAlloc.push({ lotId: "ghost|1", qty: 1.5, cost: 9.25 }); }
    const res = fifoPlan({ itemId, qty, cutoff: cutoff || undefined, oldAlloc, st: stF, dmg });
    plans.push({ qty, cutoff, oldAlloc, dmg, expected: JSON.parse(JSON.stringify(res)) });
  }
  const qs = asOns.map(a => ({ asOn: a, expected: canon(fifoState(itemId, a || undefined)) }));   // (before the edit cases: the local engine can leave traces in what it caches)
  // edit / cancel / legacy-data cases: damage the history in a way the app can (edit a purchase, cancel a document, edit a sale quantity, old records without lots or costs),
  // run the REAL recomputeItemCost and record every document it leaves behind (or the conflict it reports)
  const rcs: any[] = [];
  const clone = (x: any) => JSON.parse(JSON.stringify(x));
  const RC_LISTS = ["bills", "dasti", "stock_movements", "inventory"];
  for (let k = 0; k < 3; k++) {
    const work: any = clone(docs); const muts: string[] = [];
    const nm = r(1, 3);
    for (let mi = 0; mi < nm; mi++) {
      const y = rnd();
      if (y < 0.25) { const L = work.bills.filter((b: any) => b.type === "purchase"); if (L.length) { const b = L[r(0, L.length - 1)]; const it = b.items.find((i: any) => i.itemId === itemId); if (it) { if (rnd() < 0.6) it.qty = Math.round(it.qty * (0.3 + rnd() * 1.4) * 100) / 100 || 1; else it.rate = money(); if (it.cp !== undefined) it.cp = it.rate; muts.push("editPurchase"); } } }
      else if (y < 0.5) { const keys = ["bills", "sale_returns", "purchase_returns", "dasti", "stock_movements", "damaged_scraps"].filter(kk => work[kk].length); if (keys.length) { const kk = keys[r(0, keys.length - 1)]; work[kk].splice(r(0, work[kk].length - 1), 1); muts.push("cancel:" + kk); } }
      else if (y < 0.65) { const L = work.bills.filter((b: any) => b.type === "sale"); if (L.length) { const b = L[r(0, L.length - 1)]; const it = b.items.find((i: any) => i.itemId === itemId); if (it) { it.qty = Math.round(it.qty * (0.5 + rnd()) * 100) / 100 || 1; muts.push("editSaleQty"); } } }
      else if (y < 0.85) { const cons: any[] = []; work.bills.filter((b: any) => b.type === "sale").forEach((b: any) => b.items.forEach((i: any) => { if (i.itemId === itemId && i.lots) cons.push(i); })); work.dasti.filter((d: any) => d.direction === "out" && d.lots).forEach((d: any) => cons.push(d)); work.stock_movements.filter((m: any) => m.type === "out" && m.lots).forEach((m: any) => cons.push(m));
        if (cons.length) { const c = cons[r(0, cons.length - 1)]; delete c.lots; muts.push("stripLots"); } }
      else if (y < 0.93) { const L = work.stock_movements.filter((m: any) => m.type === "in").concat(work.dasti.filter((d: any) => d.direction === "in")); if (L.length) { const c = L[r(0, L.length - 1)]; delete c.lotCost; muts.push("stripCost"); } }
      else { const L = work.bills.filter((b: any) => b.type === "sale"); if (L.length) { const b = L[r(0, L.length - 1)]; const d0 = addDays(b.date, -r(1, 60)); b.date = d0; b.createdAt = d0 + b.createdAt.slice(10); muts.push("backdate"); } }
    }
    LISTS.forEach(kk => DB.set(kk, clone(work[kk])));
    delete FIFO_CONFLICTS[itemId];
    recomputeItemCost(itemId);
    const after: any = {}; RC_LISTS.forEach(kk => after[kk] = clone(DB.get(kk) || []));
    rcs.push({ muts, before: work, after, conflict: FIFO_CONFLICTS[itemId] ? (FIFO_CONFLICTS[itemId] as any).msg || null : null });
  }
  LISTS.forEach(kk => DB.set(kk, clone(docs[kk])));
  return { seed, itemId, today: TODAY, docs, queries: qs, plans, rcs };
}

describe("oracle", () => {
  it("generates scenarios with the real engine", () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date(TODAY + "T09:00:00Z"));
    const out: any[] = [];
    for (let s = SEED0; s < SEED0 + N; s++) out.push(scenario(s));
    fs.writeFileSync(OUT, JSON.stringify(out));
    const withAvg = out.filter(s => (s.docs.cost_method_log || []).some((e: any) => e.method === "avg")).length;
    const nd = out.reduce((a, s) => a + Object.values(s.docs).reduce((b: number, l: any) => b + l.length, 0), 0);
    console.log(`scenarios=${out.length} withAvg=${withAvg} docs=${nd}`);
  });
});
