// AryanaSoft: module "format-utils" (auto-split from the original single file; code unchanged)

import { useEffect, useState } from "react";
import { DB } from "./db.jsx";
import { fifoCostMaps, stockAdjustments } from "./inventory-core.jsx";

// Computes the "Daily Closing" snapshot for a single given date.
// Cash & Bank are cumulative-as-of-that-date (a running position);
// Sales / Expenses / Profit are for THAT SINGLE DAY only.
export function computeDailyClosing(dateStr) {
  const upTo = d => d <= dateStr;
  const onDay = d => d === dateStr;

  const cashbook = DB.get("cashbook")||[];
  const availableCash = cashbook.filter(e=>upTo(e.date))
    .reduce((s,e)=>s+(e.type==="in"?e.amount:-e.amount),0);

  const banks = DB.get("banks")||[];
  const bankTx = DB.get("bank_transactions")||[];
  const availableBank = banks.reduce((sum,b)=>{
    const txs = bankTx.filter(t=>t.bankId===b.id && upTo(t.date));
    return sum + (b.openingBalance||0) + txs.reduce((s,t)=>s+(t.type==="in"?t.amount:-t.amount),0);
  },0);

  const saleBills = (DB.get("bills")||[]).filter(b=>b.type==="sale" && onDay(b.date));
  const todaySales = saleBills.reduce((s,b)=>s+(b.netTotal||0),0);

  const todayExpenses = (DB.get("expenses")||[]).filter(e=>onDay(e.date))
    .reduce((s,e)=>s+(e.amount||0),0);
  const todayDiscNet = (DB.get("discounts")||[]).filter(e=>onDay(e.date))
    .reduce((s,e)=>s+(e.amount||0),0);   // + allowed / − received

  const inventory = DB.get("inventory")||[];
  let cogs = 0;
  const fcm = fifoCostMaps();
  saleBills.forEach(b=>(b.items||[]).forEach(it=>{
    const k=`${b.id}|${it.itemId}`;
    const cp = it.cp ?? (inventory.find(i=>i.id===it.itemId)?.cp||0);   // a cost of 0 is a real cost (was replaced by today's inventory cost)
    cogs += (fcm.line[k]!==undefined) ? fcm.line[k] : cp*(it.qty||0);
  }));
  // goods that came back on a sale return today also give their cost back
  (DB.get("sale_returns")||[]).filter(r=>onDay(r.date)).forEach(r=>(r.items||[]).forEach(it=>{
    const k=`${r.id}|${it.itemId}`;
    if(fcm.ret[k]!==undefined){ cogs -= fcm.ret[k]; return; }
    const ob=(DB.get("bills")||[]).find(b=>b.id===r.billId); const oi=ob&&(ob.items||[]).find(i=>i.itemId===it.itemId);
    cogs -= ((oi&&oi.cp)||(inventory.find(i=>i.id===it.itemId)?.cp||0))*(it.returnQty||0);
  }));
  const saleReturnToday = (DB.get("sale_returns")||[]).filter(r=>onDay(r.date))
    .reduce((s,r)=>s+(r.netRefundable||0),0);
  const purReturnToday = (DB.get("purchase_returns")||[]).filter(r=>onDay(r.date))
    .reduce((s,r)=>s+(r.netRefundable||0),0);
  const todayProfit = (todaySales - saleReturnToday) - Math.max(0,cogs) - todayExpenses - todayDiscNet + purReturnToday + stockAdjustments(onDay).net;

  return { date: dateStr, availableCash, availableBank, todaySales, todayExpenses, todayProfit };
}


// ── HELPERS ───────────────────────────────────────────────────
export const pad    = n => String(n).padStart(2,"0");

const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

const DAYS   = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];

export const fmtDate = d => {
  if(!d) return "—";
  const dt=new Date(d);
  const dd=pad(dt.getDate()), mm=pad(dt.getMonth()+1), yyyy=dt.getFullYear();
  const fmt = DB.getObj("company").dateFormat || "DD MMM YYYY";
  if (fmt==="DD-MM-YYYY") return `${dd}-${mm}-${yyyy}`;
  if (fmt==="MM-DD-YYYY") return `${mm}-${dd}-${yyyy}`;
  if (fmt==="YYYY-MM-DD") return `${yyyy}-${mm}-${dd}`;
  return `${dd} ${MONTHS[dt.getMonth()]} ${yyyy}`;
};

export const fmtDateTime = (d, createdAt) => {
  if(!d) return "—";
  const base = createdAt || d;
  const dt = new Date(base);
  const dateStr = `${pad(dt.getDate())} ${MONTHS[dt.getMonth()]} ${dt.getFullYear()}`;
  if (!createdAt) return dateStr; // no time info available
  let h = dt.getHours(); const m = pad(dt.getMinutes());
  const ampm = h>=12?"PM":"AM"; h = h%12; if(h===0)h=12;
  return `${dateStr} · ${h}:${m} ${ampm}`;
};

// Relative time — "Today" / "N Days Ago" / "N Months Ago" / "N Years Ago",
// used wherever a "last activity" style date is shown instead of a raw date.
export const timeAgo = d => {
  if(!d) return "—";
  const then = new Date(d); then.setHours(0,0,0,0);
  const now  = new Date(); now.setHours(0,0,0,0);
  const diffDays = Math.round((now-then)/86400000);
  if (diffDays <= 0) return "Today";
  if (diffDays === 1) return "1 Day Ago";
  if (diffDays < 30)  return `${diffDays} Days Ago`;
  const months = Math.floor(diffDays/30);
  if (months < 12) return months===1 ? "1 Month Ago" : `${months} Months Ago`;
  const years = Math.floor(diffDays/365);
  return years===1 ? "1 Year Ago" : `${years} Years Ago`;
};


// Shared 2-line Date+Time cell — date on line 1, time centered below on
// line 2, JetBrains Mono throughout. Used in every module's Date column
// for a single consistent look across the whole app.
export const DateTimeCell = ({date, createdAt}) => {
  if(!date) return <span style={{fontFamily:"'Inter',system-ui,sans-serif"}}>—</span>;
  const base = createdAt || date;
  const dt = new Date(base);
  const dateStr = `${pad(dt.getDate())} ${MONTHS[dt.getMonth()]} ${dt.getFullYear()}`;
  let timeStr = null;
  if(createdAt){
    let h = dt.getHours(); const m = pad(dt.getMinutes());
    const ampm = h>=12?"PM":"AM"; h = h%12; if(h===0)h=12;
    timeStr = `${h}:${m} ${ampm}`;
  }
  return (
    <div style={{textAlign:"center",fontFamily:"'Inter',system-ui,sans-serif",lineHeight:1.35}}>
      <div style={{fontSize:13,color:"var(--as-text-2)",whiteSpace:"nowrap"}}>{dateStr}</div>
      {timeStr && <div style={{fontSize:12,color:"var(--as-text-3)",whiteSpace:"nowrap"}}>{timeStr}</div>}
    </div>
  );
};


// Return rows: with a deduction the note shows ONLY the deduction; otherwise the usual "Return Amt | Net".
export function retNoteFields(r, gross, net){
  const ded = Math.round(((r.totalDisc!==undefined?r.totalDisc:(gross-net))||0)*100)/100;
  const auto = ded>0 ? [`Return Deduction ${soaMoney(ded)}`] : [`Return Amt: ${fmtAmt(gross)}`, `Net: ${fmtAmt(net)}`];
  return {note:auto.join(" | "), noteAuto:auto, noteFree:""};
}

// ── SOA NOTE PARTS ────────────────────────────────────────────
// An SOA row note = AUTO text made by the module (always shown on the first row, bold) + the user's FREE text below it.
const curTxt = () => (DB.getObj("company").currency ?? "Rs.");

export const soaMoney = n => `${curTxt()}${fmtAmt(n)}`;

export function soaNoteSplit(raw){
  raw = String(raw||"");
  if(!raw) return {auto:[],free:""};
  const m = raw.match(/^((?:Send to|Received from) (?:Supplier|Customer) \([^)]*\))(?: \| ([\s\S]*))?$/);
  if(m) return {auto:[m[1]], free:m[2]||""};
  if(/^Via /.test(raw)&&raw.indexOf(" | ")===-1) return {auto:[raw],free:""};
  return {auto:[],free:raw};
}

export const soaNoteJoin = (auto,free) => [...auto,free].filter(Boolean).join(" | ");

const soaNoteOf = e => (e&&e.noteAuto!==undefined) ? {auto:e.noteAuto, free:e.noteFree||""} : soaNoteSplit(e&&e.note);


// ── SOA NOTE FORMATTER ────────────────────────────────────────
// Auto-generated notes look like: "Send to Supplier (Name) | actual comment"
// Prefix (before " | ") must fit fully on line 1, regardless of length.
// Remaining comment wraps onto lines 2-3 at 50 chars/line.
// Free-text-only notes (no " | ") start wrapping from line 1, 3 lines max (50 chars/line, 150 total).
export function formatSoaNote(entry) {
  const {auto,free} = (entry && typeof entry==="object") ? soaNoteOf(entry) : soaNoteSplit(entry);
  const autoStr = auto.join(" | ");
  if(!autoStr && !free) return "—";
  // 60 characters per line; auto text always on the first row(s) in bold, free text below. Max 4 lines with auto text, 3 without.
  const aLines = autoStr ? wrapText(autoStr,[60,60]) : [];
  const fLines = free ? wrapText(free, Array(Math.max(1,(autoStr?4:3)-aLines.length)).fill(60)) : [];
  return (
    <>
      {aLines.length>0 && <div style={{fontWeight:600,color:"var(--as-text)"}}>{aLines.join("\n")}</div>}
      {fLines.length>0 && <div>{fLines.join("\n")}</div>}
    </>
  );
}

export function wrapText(str, lineLens) {
  const maxLines = lineLens.length;
  const lines = [];
  let remaining = String(str||"").trim();
  let li = 0;
  while (remaining.length > 0 && li < maxLines) {
    const limit = lineLens[li] ?? lineLens[lineLens.length-1];
    if (remaining.length <= limit) {
      lines.push(remaining);
      remaining = "";
      break;
    }
    // Prefer breaking at the last space within the limit; if there is none
    // (e.g. one long unbroken string with no spaces), hard-break at the
    // exact character limit so it can never overflow.
    let breakAt = remaining.lastIndexOf(" ", limit);
    if (breakAt <= 0) breakAt = limit;
    lines.push(remaining.slice(0, breakAt).trim());
    remaining = remaining.slice(breakAt).trim();
    li++;
  }
  if (remaining.length > 0 && lines.length > 0) {
    // Still more text left after the last allowed line — mark as truncated
    const lastLimit = lineLens[lines.length-1] ?? lineLens[lineLens.length-1];
    let last = lines[lines.length-1];
    if (last.length + 1 > lastLimit) last = last.slice(0, Math.max(0,lastLimit-1));
    lines[lines.length-1] = last + "…";
  }
  return lines;
  return lines;
}

// A party saved as "Both" (customer + supplier) gets a golden shining star after its name
// everywhere party names are shown in dropdowns / lists. Display-only — the saved name,
// bills and prints are never touched.
export const partyLabel = p => `${p?.name ?? ""}${p?.profileType==="both" ? " ⭐" : ""}`;

export const PName = ({p}) => (
  <>{p?.name}{p?.profileType==="both" && (
    <span className="both-star" title="Both — Customer and Supplier" aria-label="Both party">⭐</span>
  )}</>
);

export const AMT_MAX = 999999999999.99;
   // largest amount any field accepts (12 digits + 2 decimals)
export const fmtAmt  = n => {
  const v = Math.abs(n||0);
  if(v>=1e13) return v.toExponential(2).replace("e+"," e+");   // absurd results (e.g. qty x rate overflow) stay short so the layout never stretches
  const isWhole = Math.round(v*100)%100===0;
  return v.toLocaleString("en-PK",{minimumFractionDigits:isWhole?0:2,maximumFractionDigits:2});
};

// Rounds a raw numeric value (e.g. a weighted-average cost with many decimal
// places, like 45.7859949) to 2 decimal places for pre-filling an editable
// price input — the person can still type a more precise value manually.
export const round2 = n => Math.round((parseFloat(n)||0)*100)/100;


// The clock ticks every second. It lives in its own small component so only these few characters redraw each second —
// before, the whole active page (Dashboard, Reports, Financial, Inventory...) was rebuilt and recalculated every second.
export function LiveClock(){
  const now = useNow();
  return <>{`${DAYS[now.getDay()]}, ${now.getDate()} ${MONTHS[now.getMonth()]} ${now.getFullYear()}  ·  ${pad(now.getHours()%12||12)}:${pad(now.getMinutes())}:${pad(now.getSeconds())} ${now.getHours()>=12?"PM":"AM"}`}</>;
}

const useNow = () => {
  const [t,setT] = useState(new Date());
  useEffect(()=>{ const id=setInterval(()=>setT(new Date()),1000); return ()=>clearInterval(id); },[]);
  return t;
};

export const useOutside = (ref,cb) => {
  useEffect(()=>{
    const h=e=>{ if(ref.current&&!ref.current.contains(e.target)) cb(); };
    document.addEventListener("mousedown",h);
    return ()=>document.removeEventListener("mousedown",h);
  },[ref,cb]);
};
