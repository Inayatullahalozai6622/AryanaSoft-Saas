// AryanaSoft: module "print-options" (auto-split from the original single file; code unchanged)

import { genId } from "./dates-entries.jsx";
import { DB } from "./db.jsx";
import { fmtAmt } from "./format-utils.jsx";
import { lastPurchaseRate } from "./inventory-core.jsx";
import { C } from "./layout.jsx";
import { calcCustomerDisplayBalance } from "./ledger.jsx";

// ══════════════════════════════════════════════════════════════
// UNIFIED PRINT ENGINE — one shared template system for the whole app
// Paper sizes: "58" (58mm thermal) · "80" (80mm thermal) · "a4" / anything else (A4)
// Every printable module (Sale Bill, Purchase Bill, Customer SOA,
// Supplier SOA, and future modules) should build its body HTML with
// the helpers below and hand it to openPrintWindow() — this keeps
// every printout on one consistent, professional, minimalist look.
// ══════════════════════════════════════════════════════════════
// Default choice of the "Print:" radio on the Sale / Purchase bill forms (Settings > Branding & Print)
// "5*code" / "5x code" -> {qty:5, term:"code"}; anything else -> {qty:1, term:text}
export function parseMulti(t){ const m=/^\s*(\d+(?:\.\d+)?)\s*[*xX]\s*(\S.*)$/.exec(String(t||"")); return m?{qty:parseFloat(m[1])||1,term:m[2]}:{qty:1,term:String(t||"")}; }

export const printDefaultSale = ()=>{ const o=billOpts(); return o.saleStyle==="pos"?(o.posPrint||"80"):defaultPrintOpt(); };

export const defaultPrintOpt = ()=>{ const v=DB.getObj("company").defaultPrintSize; return v==="a4"?"a4":"none"; };


// ── BILL OPTIONS (Settings > Display & Alerts > Bill Options). Every option can be switched OFF there. ──
export const BILL_OPT_DEFAULTS={holdDraft:true,autoRecover:true,keyboardFlow:true,creditLimitMode:"warn",lastSoldRate:true,waShare:true,afterSave:"screen",waCountry:"92",supInvoice:true,dupInvoice:"block",priceLevels:true,dueDate:true,recentRates:true,reorderToBill:true,splitStyle:"modal",extraCharges:true,costSuggest:true,billLayout:"modern",purchaseOrders:true,saleStyle:"standard",posPrint:"80",posTiles:true};

export const billOpts=()=>({...BILL_OPT_DEFAULTS,...(DB.getObj("company").billOpts||{})});

// Held bills (parked drafts) live in the DB (so they are in every backup). The auto-draft is a small separate key, rewritten while typing.
export function heldBillsList(kind){ return (DB.get("held_bills")||[]).filter(h=>h.kind===kind).sort((a,b)=>String(b.savedAt).localeCompare(String(a.savedAt))); }

export function heldBillSave(kind,title,state){ const all=DB.get("held_bills")||[]; const rec={id:genId(),kind,title,state,savedAt:new Date().toISOString()}; all.push(rec); DB.set("held_bills",all); return rec; }

export function heldBillRemove(id){ DB.set("held_bills",(DB.get("held_bills")||[]).filter(h=>h.id!==id)); }

const autoDraftKey=k=>"aryana_autodraft_"+k;

export function autoDraftSave(kind,state){ try{ localStorage.setItem(autoDraftKey(kind),JSON.stringify({savedAt:new Date().toISOString(),state})); }catch(e){} }

export function autoDraftLoad(kind){ try{ const v=localStorage.getItem(autoDraftKey(kind)); return v?JSON.parse(v):null; }catch(e){ return null; } }

export function autoDraftClear(kind){ try{ localStorage.removeItem(autoDraftKey(kind)); }catch(e){} }

// wa.me link: a leading 0 becomes the country code (Settings), so 0300… opens as +92300…
export function waLink(phone,text,cc){ let d=String(phone||"").replace(/[^0-9]/g,""); if(d.startsWith("00")) d=d.slice(2); else if(d.startsWith("0")) d=(cc||"92")+d.slice(1); return `https://wa.me/${d}?text=${encodeURIComponent(text)}`; }

export function billShareText(b,cur){
  const co=DB.getObj("company"); const L=[];
  L.push(`*${co.name||"Invoice"}*`); L.push(`Bill #${b.no} · ${b.date}`); L.push(`Customer: ${b.customerName||"—"}`); L.push("");
  (b.items||[]).forEach((it,i)=>L.push(`${i+1}. ${it.name} — ${it.qty} × ${fmtAmt(it.rate)}${it.disc?` (-${it.disc}%)`:""} = ${fmtAmt(it.amount)}`));
  L.push("");
  if((b.discAmt||0)>0) L.push(`Discount: ${cur} ${fmtAmt(b.discAmt)}`);
  if((b.extraCharges||0)>0) L.push(`Delivery / Extra: ${cur} ${fmtAmt(b.extraCharges)}`);
  L.push(`Total: ${cur} ${fmtAmt(b.netTotal||0)}`); L.push(`Paid: ${cur} ${fmtAmt(b.netPaid||0)}`);
  if(b.customerId && b.customerId!=="walk-in"){ const bal=calcCustomerDisplayBalance(b.customerId); L.push(`Total Balance: ${cur} ${fmtAmt(Math.abs(bal))}${bal<0?" (advance)":""}`); }
  L.push(""); L.push("Thank you for your business.");
  return L.join("\n");
}

// Due date helpers (local dates, same format as todayS())
const dueFromToday=n=>{ const d=new Date(); d.setDate(d.getDate()+n); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; };

export function DueDateBox({value,onChange}){
  const inpSt={height:28,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 6px",fontSize:13,color:"var(--as-text)",background:"#fff"};
  return (
    <div style={{marginTop:8}}>
      <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Due Date (optional)</div>
      <div style={{display:"flex",gap:5,flexWrap:"wrap",alignItems:"center"}}>
        {[7,15,30].map(n=>(
          <button key={n} type="button" onClick={()=>onChange(dueFromToday(n))}
            style={{height:26,padding:"0 8px",borderRadius:6,cursor:"pointer",fontSize:12.5,fontWeight:600,
              border:`1px solid ${value===dueFromToday(n)?C.indigo[600]:C.slate[200]}`,background:value===dueFromToday(n)?C.indigo[600]:"#fff",
              color:value===dueFromToday(n)?"#fff":C.slate[600]}}>{n}d</button>))}
        <input type="date" value={value||""} onChange={e=>onChange(e.target.value)} style={inpSt}/>
        {value && <button type="button" onClick={()=>onChange("")} style={{border:"none",background:"transparent",cursor:"pointer",color:"var(--as-text-3)",fontSize:14}}>✕</button>}
      </div>
    </div>
  );
}

// Purchase Bill hint: the rate changed but the sale price did not → the sale price that keeps the same markup
export function costSuggestion(r){
  const it=(DB.get("inventory")||[]).find(i=>i.id===r.itemId); if(!it) return null;
  const old=lastPurchaseRate(r.itemId)||it.cp||0, pp=parseFloat(r.pp)||0, sp=it.salePrice||0;
  if(old<=0||pp<=0||sp<=0) return null;
  if(Math.abs(pp-old)/old<0.005) return null;
  if(Math.abs((parseFloat(r.rp)||0)-sp)>0.005) return null;
  return {old,pp,sp,sug:Math.round(sp*pp/old),pct:(pp-old)/old*100};
}
