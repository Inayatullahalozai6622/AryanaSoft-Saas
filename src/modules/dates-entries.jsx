// AryanaSoft: module "dates-entries" (auto-split from the original single file; code unchanged)

import { DB, byStamp } from "./db.jsx";
import { DateTimeCell, fmtDate } from "./format-utils.jsx";
import { CUR_ID } from "./permissions.jsx";

// ── TRANSACTION HELPERS ───────────────────────────────────────
export const genId  = () => Date.now().toString(36) + Math.random().toString(36).slice(2,6);

// Dates are always the shop's LOCAL calendar day (not UTC) so entries made after midnight get the new day.
export const localDateS = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;

export const isoToLocalDate = v => { if(!v) return ""; const t=String(v); if(t.length<=10) return t; const d=new Date(t); return isNaN(d.getTime())?t.slice(0,10):localDateS(d); };

export const todayS = () => localDateS(new Date());

// ── Statement (SOA) date: touches ONLY the party's account statement; every other module stays on the live date ──
function soaDateOn(){ return (DB.getObj("company")||{}).soaOn===true; }
   // Settings > Payments: Statement (SOA) date picker, Off by default
export function soaDateAllowed(){ return soaDateOn() && (!CUR_ID || !!((DB.getObj("company")||{}).staffOpts||{}).empSoaDate); }

export function soaDateErr(sd,kind,partyId,entryDate){
  if(!sd) return "";
  if(!/^\d{4}-\d{2}-\d{2}$/.test(sd)) return "Choose a valid statement date.";
  if(sd>todayS()) return "Statement date cannot be in the future.";
  if(entryDate&&sd>entryDate) return `Statement date cannot be later than the entry date (${entryDate}).`;
  const p=(DB.get(kind==="sale"?"customers":"suppliers")||[]).find(x=>x.id===partyId);
  const op=p&&p.createdAt?isoToLocalDate(p.createdAt):"";
  if(op&&sd<op) return `Statement date cannot be before the party was created (${op}).`;
  return "";
}

export function soaLogAdd(old,nu){ const a=old.soaDate||"", b=nu.soaDate||""; if(a===b) return old.editLog||[];
  return [...(old.editLog||[]),{at:new Date().toISOString(),by:byStamp(),lines:[`SOA date: ${a||old.date||"—"} → ${b||old.date||"—"}`]}]; }

// a payment dated before the party's first bill is allowed, only flagged
export function soaWarnPay(kind,partyId,sd){
  if(!sd||!partyId) return "";
  const f=(DB.get("bills")||[]).filter(b=>b.type===(kind==="sale"?"sale":"purchase")&&!b.cancelled&&(kind==="sale"?b.customerId:b.supplierId)===partyId).map(b=>b.soaDate||b.date).sort()[0];
  return f&&sd<f?"before first bill":"";
}

// SOA row date: a back-dated row shows its statement date, with a small screen-only "entered" note holding the live date
export function SoaDateCell({e}){
  if(e.liveDate&&e.liveDate!==e.date) return (
    <div style={{lineHeight:1.4}}>
      <div style={{fontFamily:"'JetBrains Mono',monospace",fontSize:13}}>{fmtDate(e.date)}</div>
      <div data-soa-entered="1" className="no-print" style={{fontSize:10.5,color:"#B45309",marginTop:1}}>entered {fmtDate(e.liveDate)}</div>
    </div>);
  return <DateTimeCell date={e.date} createdAt={e.createdAt}/>;
}

export function SoaDate({value,onChange,base,style,light,warn,stacked}){
  if(!soaDateAllowed()) return null;
  const t=todayS(), b=base||t, v=value||b, set=!!value&&value!==b;
  if(stacked) return (
    <div data-soa-date="1" title="Statement date — only this party's account statement uses it. Stock, cashbook and reports stay on the live date.">
      <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Statement Date (SOA){set&&<span style={{marginLeft:6,fontSize:11,color:"#B45309",background:"#FEF3C7",borderRadius:4,padding:"0 5px"}}>{warn||"changed"}</span>}</div>
      <div style={{display:"flex",gap:6}}>
        <input data-soa-input="1" type="date" value={v} max={b<t?b:t} onChange={e=>onChange(e.target.value&&e.target.value!==b?e.target.value:"")}
          style={{flex:1,height:stacked===true?36:stacked,border:`1px solid ${set?"#B45309":"var(--as-border)"}`,borderRadius:6,padding:"0 10px",fontSize:13,color:"var(--as-text)",background:"#fff",minWidth:0}}/>
        {set&&<button type="button" data-soa-reset="1" title="Back to the live date" onClick={()=>onChange("")}
          style={{height:stacked===true?36:stacked,width:34,border:"1px solid var(--as-border)",borderRadius:6,background:"#fff",cursor:"pointer",color:"var(--as-text-2)"}}>×</button>}
      </div>
    </div>);
  return (
    <label data-soa-date="1" title="Statement date — only this party's account statement uses it. Stock, cashbook and reports stay on the live date."
      style={{display:"inline-flex",alignItems:"center",gap:4,fontSize:12,fontWeight:600,color:light?"#fff":"var(--as-text-2)",whiteSpace:"nowrap",...style}}>
      <span>SOA</span>
      <input data-soa-input="1" type="date" value={v} max={b<t?b:t} onChange={e=>onChange(e.target.value&&e.target.value!==b?e.target.value:"")}
        style={{height:26,border:`1px solid ${set?"#B45309":"var(--as-border)"}`,borderRadius:6,padding:"0 4px",fontSize:12.5,color:"var(--as-text)",background:"#fff",width:128}}/>
      {set&&<button type="button" data-soa-reset="1" title="Back to the live date" onClick={()=>onChange("")}
        style={{height:22,width:22,border:"1px solid var(--as-border)",borderRadius:6,background:"#fff",fontSize:12,cursor:"pointer",lineHeight:1,color:"var(--as-text-2)"}}>×</button>}
      {set&&warn&&<span style={{fontSize:11,color:"#B45309",background:"#FEF3C7",borderRadius:4,padding:"0 5px"}}>{warn}</span>}
    </label>
  );
}


export function cashbookEntry({ type, amount, note, ref, date, transaction, detail }) {
  const list = DB.get("cashbook");
  list.push({
    id: genId(),
    type,
    amount: Number(amount),
    transaction: transaction || (type === "in" ? "Cash In" : "Cash Out"),
    detail: detail || "",
    note: note || "",
    ref: ref || "",
    date: date || todayS(),
    createdAt: new Date().toISOString(),
    createdBy: byStamp()
  });
  DB.set("cashbook", list);
}


export function bankEntry({ bankId, type, amount, note, ref, date, transaction, detail }) {
  // Add transaction to bank_transactions
  const list = DB.get("bank_transactions");
  list.push({
    id: genId(),
    bankId,
    type,
    amount: Number(amount),
    transaction: transaction || (type === "in" ? "Bank In" : "Bank Out"),
    detail: detail || "",
    note: note || "",
    ref: ref || "",
    date: date || todayS(),
    createdAt: new Date().toISOString(),
    createdBy: byStamp()
  });
  DB.set("bank_transactions", list);
  // Update bank balance
  const banks = DB.get("banks");
  const idx = banks.findIndex(b => b.id === bankId);
  if (idx !== -1) {
    banks[idx].balance = (banks[idx].balance || 0) + (type === "in" ? Number(amount) : -Number(amount));
    DB.set("banks", banks);
  }
}
