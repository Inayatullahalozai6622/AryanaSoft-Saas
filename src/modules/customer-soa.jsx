// AryanaSoft: module "customer-soa" (auto-split from the original single file; code unchanged)

import { money, updateSale, useSaleTax, useSaleVersion } from "../lib/saleApi.ts";
import { afterSave } from "../lib/sync.ts";
import { useSaving } from "./save-gate.jsx";
import { RotateCcw, SquarePen } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BillAuditBlock, CancelBillModal, PayFields, amtNum, cleanSplits, r2, splitCheck, splitsFromBill, splitsTotal, withEditLog } from "./bill-common.jsx";
import { AddNoteModal } from "./calculator.jsx";
import { cancelDayMsg } from "./customer-payment.jsx";
import { setNavPreset } from "./dashboard.jsx";
import { SoaDate, SoaDateCell, genId, isoToLocalDate, localDateS, soaDateAllowed, soaDateErr, todayS } from "./dates-entries.jsx";
import { ByCells, ByLine, CancelTag, ColsMenu, DB, WasAmt, dbTxn, modeOf, pickCols, useColSet } from "./db.jsx";
import { rpAddDays } from "./financial-reports.jsx";
import { AMT_MAX, DateTimeCell, PName, fmtAmt, fmtDate, fmtDateTime, formatSoaNote, partyLabel, round2 } from "./format-utils.jsx";
import { costLockMsg, costTxBegin, costTxEnd, fifoAvailable, fifoEnsureAllocations, fifoPlan, recomputeItemCost, saleBillStockOut } from "./inventory-core.jsx";
import { PagerBar, nextSort, sortRows, usePaging } from "./inventory-ui.jsx";
import { C } from "./layout.jsx";
import { buildCustomerLedger, buildSupplierLedger, calcCustomerDisplayBalance, calcSOABalance, calcSupSOABalance } from "./ledger.jsx";
import { methodLockMsg } from "./locks.jsx";
import { costHidden } from "./permissions.jsx";
import { buildBillReceiptHTML, buildReportHTML, buildSOAReceiptHTML, hiddenIdx, openPrintWindow, printReturn, rpMoney } from "./print.jsx";
import { billOpts, waLink } from "./print-options.jsx";
import { relativeTime } from "./sale-bill.jsx";
import { showNotice } from "./settings.jsx";
import { KpiOverlay, KpiVal, PremKpi, RowActionsMenu, kpiHoldStyle, kpiShortOn, kpiShortText, useBackState, useKpiHold } from "./shell-widgets.jsx";
import { playConfirmSound } from "./sounds-discounts.jsx";
import { Msg, useMsg } from "./toast.jsx";
import { Btn, Empty, Modal, PrintBtn, PrintGlyph, SortHeadRow, TD, TR, Tbl, useFitZoom } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// CUSTOMER SOA MODULE — Statement of Account (Ledger)
// Single source of truth — all balances calculated from here
// ══════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════
// SOA upgrade helpers (display-only: never change balances, never write ledger data)
// ══════════════════════════════════════════════════════════════
export const SOA_OPT_DEFAULTS={opening:true,merge:true,stamp:true,verify:true,chips:true,creditBar:true,payBtn:true,waRemind:true,noteEdit:true,csv:true,sticky:true};

export const soaOpts=()=>({...SOA_OPT_DEFAULTS,...(DB.getObj("company").soaOpts||{})});

export const soaTypeOf=e=>["sale","purchase"].includes(e.sourceType)?"invoice"
  :["payment","pur_payment","cust_payment","sup_payment","cash_return"].includes(e.sourceType)?"payment"
  :["return","pur_return"].includes(e.sourceType)?"return":e.sourceType==="note"?"note":"other";

// Display-only merge: a bill row and the payment made inside that same bill become one row.
export function soaMergeRows(list){
  const pays=new Map(), bills=new Set();
  list.forEach(e=>{ if(e.sourceType==="payment"||e.sourceType==="pur_payment") pays.set(e.sourceId,e); if(e.sourceType==="sale"||e.sourceType==="purchase") bills.add(e.sourceId); });
  const out=[];
  list.forEach(e=>{
    if((e.sourceType==="payment"||e.sourceType==="pur_payment")&&bills.has(e.sourceId)) return;
    if((e.sourceType==="sale"||e.sourceType==="purchase")&&pays.has(e.sourceId)){ const p=pays.get(e.sourceId); // sale bill = Debit, its payment = Credit; purchase bill = Credit, its payment = Debit — the merged row keeps BOTH sides
      out.push(e.sourceType==="purchase"?{...e,debit:p.debit,runBal:p.runBal,paidWithBill:p.type}:{...e,credit:p.credit,runBal:p.runBal,paidWithBill:p.type}); return; }
    out.push(e);
  });
  return out;
}

export const soaSearchMatch=(e,q)=>{
  if(!q) return true; const t=q.toLowerCase().trim(); const n=t.replace(/[, ]/g,"");
  return !!(e.ref?.toLowerCase().includes(t)||e.note?.toLowerCase().includes(t)||e.type?.toLowerCase().includes(t)
    ||(n&&/^[0-9.]+$/.test(n)&&(String(e.debit||"").includes(n)||String(e.credit||"").includes(n))));
};

function soaDownloadCSV(kind,party,rows,fromDate,toDate){
  const esc=v=>`"${String(v??"").replace(/"/g,'""')}"`;
  const lines=[["Date","Type","Ref No.","Note","Debit","Credit","Balance","Position"].map(esc).join(",")];
  rows.forEach(e=>lines.push([e.date,e.type,e.ref&&e.ref!=="OPEN"?e.ref:"",e.note||"",e.debit||"",e.credit||"",Math.abs(e.runBal||0),(e.runBal||0)>0?"REC":(e.runBal||0)<0?"PAY":""].map(esc).join(",")));
  const blob=new Blob(["﻿"+lines.join("\r\n")],{type:"text/csv;charset=utf-8"});
  const url=URL.createObjectURL(blob); const a=document.createElement("a");
  a.href=url; a.download=`soa_${kind}_${String(party?.name||"party").replace(/\W+/g,"_")}_${fromDate||"all"}_${toDate||"time"}.csv`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(url),1500);
}


export const SOA_CARD={background:"#fff",border:`1px solid ${'#E5E7EB'}`,borderRadius:8,padding:"10px 14px",marginBottom:10};

export const SoaStickyCss=()=><style>{`.soa-sticky thead th{position:sticky;top:0;z-index:2;background:#F8FAFC}`}</style>;

export function SoaStamp({e,o}){
  if(!o.stamp||(e.sourceType!=="sale"&&e.sourceType!=="purchase")) return null;
  const b=(DB.get("bills")||[]).find(x=>x.id===e.sourceId); if(!b) return null;
  const net=Number(b.netTotal)||0, paid=Math.min(Number(b.netPaid)||0,net);
  const st=net>0&&paid>=net-0.004?"PAID":paid>0.004?"PARTIAL":"UNPAID";
  const col=st==="PAID"?"#15803D":st==="PARTIAL"?"#B45309":"#B91C1C";
  const bg=st==="PAID"?"#DCFCE7":st==="PARTIAL"?"#FEF3C7":"#FEE2E2";
  return <span data-soa="stamp" data-status={st} title={`Status when the bill was saved: ${st.toLowerCase()}`}
    style={{display:"inline-flex",alignItems:"center",height:20,padding:"0 7px",borderRadius:4,fontSize:11,fontWeight:800,letterSpacing:.6,
      color:col,background:bg,border:`1px solid ${col}55`}}>{st}</span>;
}



function KpiStripCell({k,i}){
  const st=kpiShortOn()?kpiShortText(k.value):null; const hold=useKpiHold(!!st);
  return (
    <div ref={hold.ref} {...hold.bind} style={{padding:"0 16px",borderLeft:i?`1px solid ${C.slate[200]}`:"none",minWidth:0,...(st?kpiHoldStyle:null)}}>
      <div style={{fontSize:12.5,color:"var(--as-text-2)"}}>{k.label}</div>
      <KpiVal text={st??k.value} max={20} style={{fontWeight:700,color:k.color||C.slate[800],fontVariantNumeric:"tabular-nums",lineHeight:1.25}}/>
      {k.extra}
      {hold.held&&st?<KpiOverlay anchor={hold.ref} label={k.label} full={k.value} color={k.color}/>:null}
    </div>);
}

export function PanelKpiStrip({kpis,plain}){
  return (
    <div data-soa="kpis" style={{display:"grid",gridTemplateColumns:`repeat(${kpis.length},minmax(0,1fr))`,marginTop:10,padding:"10px 0",background:"#F3F4F6",borderRadius:8}}>
      {kpis.map((k,i)=>plain?(
        <div key={k.label} style={{padding:"0 16px",borderLeft:i?`1px solid ${C.slate[200]}`:"none",minWidth:0}}>
          <div style={{fontSize:12.5,color:"var(--as-text-2)"}}>{k.label}</div>
          <div style={{fontSize:20,fontWeight:700,color:k.color||C.slate[800],fontVariantNumeric:"tabular-nums",lineHeight:1.25}}>{k.value}</div>
          {k.extra}
        </div>):<KpiStripCell key={k.label} k={k} i={i}/>)}
    </div>);
}

function SoaCreditBar({party,cur,o}){
  const limit=Number(party.creditLimit)||0;
  if(!o.creditBar||limit<=0) return null;
  const owed=Math.max(0,r2(calcCustomerDisplayBalance(party.id)));   // net of what we owe the same person as a supplier
  const pct=Math.min(100,Math.round((owed/limit)*100));
  const col=owed>=limit?"#DC2626":owed>=limit*0.7?"#CA8A04":"#16A34A";
  return (
    <div data-soa="credit-bar" style={{marginTop:2}}>
      <div style={{height:4,width:"100%",maxWidth:220,borderRadius:2,background:C.slate[100],overflow:"hidden"}}><div style={{width:pct+"%",height:"100%",background:col}}/></div>
      <div style={{fontSize:11.5,color:col,fontWeight:600}}>{pct}% of {cur} {fmtAmt(limit)} limit</div>
    </div>);
}


export function SoaPanelBody({kind,party,cur,f,o,rows,entries,navigate}){
  const [vr,setVr]=useState(null);
  const [info,setInfo]=useState("");
  useEffect(()=>{ setVr(null); setInfo(""); },[party.id]);
  const isC=kind==="customer";
  // Reminder amount = what the person really owes after netting any supplier balance we owe them ("Both" parties); never remind someone we owe money to
  const owed=isC?Math.max(0,r2(calcCustomerDisplayBalance(party.id))):0;
  const doVerify=()=>{
    const last=entries.length?entries[entries.length-1].runBal:0;
    const calc=isC?calcSOABalance(party.id):-calcSupSOABalance(party.id);
    const diff=r2(last-calc);
    setVr({ok:Math.abs(diff)<0.01,diff,last,calc});
  };
  const doWa=()=>{
    if(!(party.whatsapp||party.phone)){ setInfo("No phone number saved for this customer."); return; }
    if(!(owed>0)){ setInfo("Nothing is due from this customer, so no payment reminder was prepared."); return; }
    const shop=DB.getObj("company").name||"our shop";
    const txt=`Hello ${party.name},\nThis is a payment reminder from ${shop}.\nYour outstanding balance is ${cur} ${fmtAmt(owed)}.\nKindly arrange the payment. Thank you.`;
    window.open(waLink(party.whatsapp||party.phone,txt,billOpts().waCountry),"_blank");
  };
  const doPay=()=>{
    if(isC){ setNavPreset({payCustId:party.id}); navigate&&navigate("cust_payment"); }
    else { setNavPreset({paySupId:party.id}); navigate&&navigate("sup_payment"); }
  };
  const bsty={height:30,padding:"0 12px",border:`1px solid ${C.slate[200]}`,borderRadius:6,background:"#fff",color:"var(--as-text)",fontSize:13,fontWeight:600,cursor:"pointer"};
  const inp={height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 8px",fontSize:13,color:"var(--as-text)",background:"#fff"};
  const lbl={fontSize:12,color:"var(--as-text-2)",marginBottom:2};
  const chip=on=>({height:28,padding:"0 12px",borderRadius:14,cursor:"pointer",fontSize:13,fontWeight:600,
    border:`1px solid ${on?"#1769e0":C.slate[200]}`,background:on?"#1769e0":"#fff",color:on?"#fff":C.slate[600]});
  const anyBtn=o.verify||o.payBtn||(o.waRemind&&isC)||o.csv;
  return (
    <div data-soa="panel" style={{marginTop:10,paddingTop:10,borderTop:`1px solid ${C.slate[100]}`}}>
      <div style={{display:"flex",gap:8,alignItems:"flex-end",flexWrap:"wrap"}}>
        <div style={{display:"flex",gap:5,alignItems:"center",flexWrap:"wrap",paddingBottom:1}} data-soa="date-chips">
          {(()=>{ const t=todayS(), y=rpAddDays(t,-1), m=t.slice(0,7)+"-01"; const pm=new Date(t.slice(0,4),Number(t.slice(5,7))-2,1); const pms=localDateS(pm), pme=rpAddDays(m,-1);
            return [["Today",t,t],["Yesterday",y,y],["This Month",m,t],["Last Month",pms,pme]].map(([l,a,b])=>(
              <button key={l} type="button" data-soa={"chip-"+l} onClick={()=>{f.setFromDate(a);f.setToDate(b);}} style={chip(f.fromDate===a&&f.toDate===b)}>{l}</button>)); })()}
        </div>
        <div><div style={lbl}>From Date</div><input value={f.fromDate} onChange={e=>f.setFromDate(e.target.value)} type="date" style={{...inp,width:140}}/></div>
        <div><div style={lbl}>To Date</div><input value={f.toDate} onChange={e=>f.setToDate(e.target.value)} type="date" style={{...inp,width:140}}/></div>
        <div style={{flex:"1 1 180px",minWidth:150}}><div style={lbl}>Search (Ref / Note / Amount)</div>
          <input value={f.txSearch} onChange={e=>f.setTxSearch(e.target.value)} placeholder="Invoice no, remarks…" style={{...inp,width:"100%",boxSizing:"border-box"}}/></div>
        {o.chips&&(
          <div style={{display:"flex",gap:5,alignItems:"center",flexWrap:"wrap",paddingBottom:1}}>
            {[["all","All"],["invoice","Invoices"],["payment","Payments"],["return","Returns"],["note","Notes"]].map(([k,l])=>(
              <button key={k} type="button" onClick={()=>f.setTypeChip(k)} style={chip(f.typeChip===k)}>{l}</button>))}
          </div>)}
        <Btn onClick={f.onClear} variant="ghost" size="sm">Clear</Btn>
      </div>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap",marginTop:8}}>
        <div style={{minWidth:0}}>
          {vr&&(
            <div data-soa="verify-result" style={{fontSize:13,fontWeight:600,color:vr.ok?"#15803D":"#B91C1C"}}>
              {vr.ok?"Balanced: the statement total matches the account balance.":`Difference of ${cur} ${fmtAmt(Math.abs(vr.diff))}: statement ${cur} ${fmtAmt(Math.abs(vr.last))} vs account balance ${cur} ${fmtAmt(Math.abs(vr.calc))}.`}
            </div>)}
          {info&&<div style={{fontSize:13,color:"#B91C1C",fontWeight:600}}>{info}</div>}
        </div>
        <div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center",marginLeft:"auto"}}>
          {o.verify&&<button type="button" data-soa="verify" onClick={doVerify} style={bsty}>Verify Balance</button>}
          {o.payBtn&&<button type="button" data-soa="pay" onClick={doPay} style={{...bsty,background:"#1769e0",borderColor:"#1769e0",color:"#fff"}}>{isC?"Receive Payment":"Make Payment"}</button>}
          {o.waRemind&&isC&&<button type="button" data-soa="wa" onClick={doWa} style={bsty}>WhatsApp Reminder</button>}
          {o.csv&&<button type="button" data-soa="csv" onClick={()=>soaDownloadCSV(kind,party,rows,f.fromDate,f.toDate)} style={bsty}>CSV</button>}
          <PrintBtn onClick={f.onPrint}/>
        </div>
      </div>
    </div>);
}


function SoaNoteActions({entry,onChanged}){
  const [edit,setEdit]=useState(false);
  const [del,setDel]=useState(false);
  const [txt,setTxt]=useState("");
  const [err,setErr]=useState("");
  const rec=(DB.get("soa_notes")||[]).find(n=>n.id===entry.sourceId);
  if(!rec) return null;
  // A note can be edited or deleted only on the day it was written.
  if((isoToLocalDate(rec.createdAt)||rec.date)!==todayS()) return null;
  const lk={border:"none",background:"transparent",padding:0,cursor:"pointer",fontSize:12.5,fontWeight:600};
  const save=()=>{
    if(!txt.trim()){ setErr("Please write a note."); return; }
    const all=DB.get("soa_notes")||[];
    const i=all.findIndex(n=>n.id===rec.id); if(i<0) return;
    all[i]={...all[i],note:txt.trim()}; DB.set("soa_notes",all);
    setEdit(false); onChanged&&onChanged();
  };
  const remove=()=>{
    DB.set("soa_notes",(DB.get("soa_notes")||[]).filter(n=>n.id!==rec.id));
    const log=DB.get("soa_notes_log")||[]; log.push({...rec,deletedAt:new Date().toISOString()}); DB.set("soa_notes_log",log);
    setDel(false); onChanged&&onChanged();
  };
  return (
    <div style={{display:"flex",gap:10,alignItems:"center"}}>
      {!del&&<button type="button" data-soa="note-edit" style={{...lk,color:C.indigo[600]}} onClick={()=>{setTxt(rec.note||"");setErr("");setEdit(true);}}>Edit</button>}
      {!del&&<button type="button" data-soa="note-del" style={{...lk,color:C.red[600]}} onClick={()=>setDel(true)}>Delete</button>}
      {del&&<span style={{fontSize:12.5,color:"var(--as-text-2)"}}>Delete this note?</span>}
      {del&&<button type="button" data-soa="note-del-yes" style={{...lk,color:C.red[600]}} onClick={remove}>Yes, delete</button>}
      {del&&<button type="button" style={{...lk,color:"var(--as-text-2)"}} onClick={()=>setDel(false)}>Cancel</button>}
      {edit&&(
        <Modal title="Edit Note" onClose={()=>setEdit(false)} width={460}>
          <div style={{display:"flex",flexDirection:"column",gap:12}}>
            <textarea data-soa="note-text" value={txt} onChange={e=>setTxt(e.target.value)} rows={3}
              style={{width:"100%",border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"6px 8px",fontSize:13,resize:"vertical",boxSizing:"border-box"}}/>
            {err&&<div style={{fontSize:13,color:C.red[600]}}>{err}</div>}
            <div style={{display:"flex",justifyContent:"flex-end",gap:8}}>
              <Btn variant="ghost" onClick={()=>setEdit(false)}>Cancel</Btn>
              <Btn onClick={save}>Save Note</Btn>
            </div>
          </div>
        </Modal>)}
    </div>);
}


export function SoaRowExtras({e,o,onChanged}){
  if(e.sourceType==="note"&&o.noteEdit) return <div style={{marginTop:2}}><SoaNoteActions entry={e} onChanged={onChanged}/></div>;
  return null;
}


export function SoaBfRow({runBal,fromDate,cur}){
  const td={padding:"7px 12px",fontFamily:"'Inter',system-ui,sans-serif",fontSize:13};
  return (
    <tr data-soa="bf-row" style={{background:C.slate[50],borderBottom:`1px solid ${C.slate[100]}`}}>
      <td style={{...td,color:"var(--as-text-2)",whiteSpace:"nowrap"}}>{fmtDate(fromDate)}</td>
      <td style={{...td,fontFamily:"inherit",fontWeight:700,color:"var(--as-text)",fontSize:14}}>Balance b/f</td>
      <td style={{...td,color:"var(--as-text-2)"}}>Balance brought forward from before this period</td>
      <td style={{...td,textAlign:"right",color:C.slate[300]}}>—</td>
      <td style={{...td,textAlign:"right",color:C.slate[300]}}>—</td>
      <td style={{...td,textAlign:"right",fontWeight:700,color:C.green[600]}}>
        {runBal===0?`${cur} 0.00`:(
          <span style={{display:"inline-flex",alignItems:"center",gap:5}}>{runBal<0?"-":""}{cur} {fmtAmt(Math.abs(runBal))}
            <span style={{fontSize:12,fontWeight:700,color:runBal<0?"#E05252":"#00A09D",background:runBal<0?"#FFF0F0":"#E6F6F6",borderRadius:3,padding:"1px 5px"}}>{runBal<0?"PAY":"REC"}</span></span>)}
      </td>
    </tr>);
}


export function CustomerSOA({ navigate }) {
  const cur      = DB.getObj("company").currency ?? "Rs.";
  const customers= DB.get("customers").filter(c => c.status !== "inactive" && c.profileType!=="supplier");

  const [selCustId, setSelCustId] = useState(()=>{
    const presetId = DB.get("soa_open_customer");
    if(typeof presetId==="string" && presetId){
      DB.set("soa_open_customer","");
      return presetId;
    }
    return "";
  });
  const [search,    setSearch]    = useState("");
  const [fromDate,  setFromDate]  = useState("");
  const [toDate,    setToDate]    = useState("");
  const [txSearch,  setTxSearch]  = useState("");
  const [viewBill,  setViewBill]  = useBackState(null);
  const [viewReturn,setViewReturn]= useBackState(null);
  const [addNoteOpen, setAddNoteOpen] = useState(false);
  const [typeChip, setTypeChip] = useState("all");
  const [tick, setTick] = useState(0);

  // Derive selCust from selCustId — single source of truth
  const selCust = customers.find(c => c.id === selCustId) || null;

  const allEntries = selCust ? buildCustomerLedger(selCust.id) : [];

  // "Both" (linked) party — pull in the linked Supplier's ledger too, so this SOA
  // screen shows everything (Sale Bill/Payment + Purchase Bill/Payment) in one place.
  // Balances/summary below still come from allEntries only (native customer side) —
  // the two ledgers are shown together for visibility, never merged into one number.
  const linkedSup = selCust?.linkedSupplierId
    ? (DB.get("suppliers")||[]).find(s=>s.id===selCust.linkedSupplierId) : null;
  const linkedEntries = linkedSup ? buildSupplierLedger(linkedSup.id) : [];
  const combinedEntries = linkedSup
    ? (() => {
        const merged = [...allEntries, ...linkedEntries].sort((a,b)=>{
          const d=a.date.localeCompare(b.date);
          if(d!==0) return d;
          return (a.createdAt||"").localeCompare(b.createdAt||"");
        });
        // Recompute a single unified running balance across the merged timeline —
        // each side's own runBal (from buildCustomerLedger/buildSupplierLedger) was
        // computed independently before merging, so it does NOT reflect a true
        // combined running total. Both ledgers' (debit−credit) point the same
        // direction (receivable-positive) so a plain running sum here is correct.
        let run = 0;
        return merged.map(e => { run += (e.debit - e.credit); return {...e, runBal: run}; });
      })()
    : allEntries;

  // Filters
  const soaO = soaOpts();
  const filtered = combinedEntries.filter(e => {
    const matchDate = (!fromDate || e.date >= fromDate) && (!toDate || e.date <= toDate);
    const matchSearch = soaSearchMatch(e, txSearch);
    const matchType = !soaO.chips || typeChip==="all" || soaTypeOf(e)===typeChip;
    return matchDate && matchSearch && matchType;
  });

  // Newest transactions first for display — running balances above were
  // computed oldest→newest (required for correctness), we only reverse
  // the order they're rendered in.
  const shownAsc = soaO.merge ? soaMergeRows(filtered) : filtered;
  const displayRows = [...shownAsc].reverse();
  const bfRow = (soaO.opening && fromDate && typeChip==="all" && !txSearch)
    ? (()=>{ const prev=combinedEntries.filter(e=>e.date<fromDate); return prev.length?{runBal:prev[prev.length-1].runBal}:null; })() : null;


  // Summary calculations — computed from combinedEntries so a "Both"-linked party
  // shows the EXACT same Opening/Debit/Credit totals whether viewed from Customer SOA
  // or Supplier SOA (both build the same merged entry set — see combinedEntries above).
  // Closing Balance for a linked party = calcSOABalance − calcSupSOABalance (net,
  // "customer owes us" positive convention) — the identical formula is used on the
  // Supplier SOA side too, so the figure matches exactly on both screens.
  // (debit−credit) now points the same direction on both ledgers — Supplier's debit/credit
  // recording was flipped so no sign correction is needed when combining the two anymore.
  const openingBal  = combinedEntries.filter(e=>e.type==="Opening Balance")
    .reduce((s,e)=>s+(e.debit-e.credit),0);
  const totalDebit  = combinedEntries.reduce((s,e) => s + (e.type !== "Opening Balance" ? e.debit  : 0), 0);
  const totalCredit = combinedEntries.reduce((s,e) => s + (e.type !== "Opening Balance" ? e.credit : 0), 0);
  const closingBal  = selCust
    ? calcCustomerDisplayBalance(selCust.id)
    : 0;

  // Customer search filter
  const custFiltered = customers.filter(c =>
    c.name?.toLowerCase().includes(search.toLowerCase()) ||
    c.phone?.includes(search)
  );

  // Print
  const handlePrint = () => {
    openPrintWindow(
      buildSOAReceiptHTML("customer", selCust, shownAsc, closingBal, cur, fromDate, toDate),
      "a4"
    );
  };

  return (
    <div className="mod num-font">

      {/* Header + search */}
      <div style={SOA_CARD}>
      <div style={{display:"flex",alignItems:"flex-start",justifyContent:"space-between",gap:12}}>
        <div>
          <div style={{fontSize:16.5,fontWeight:700,color:"var(--as-text)"}}>Statement of Account</div>
          {selCust && (
            <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:3}}>
              <span style={{fontWeight:600,color:"var(--as-text)"}}>{selCust.name}</span>
              {selCust.phone && ` · ${selCust.phone}`}
              {selCust.area && ` · ${selCust.area}`}
              {selCust.address && ` · ${selCust.address}`}
            </div>
          )}
        </div>
        <div style={{display:"flex",gap:8,alignItems:"flex-start"}}>
          <button onClick={()=>setAddNoteOpen(true)}
            style={{height:34,padding:"0 14px",border:"1px solid var(--as-border)",borderRadius:6,
              background:"#fff",color:"var(--as-text)",fontSize:13,fontWeight:600,cursor:"pointer",
              display:"flex",alignItems:"center",gap:6}}>
            <SquarePen size={13}/> Add Note
          </button>
          <div style={{position:"relative"}}>
          <input value={search} onChange={e=>setSearch(e.target.value)}
            placeholder="Search customer…"
            style={{height:34,border:"1px solid var(--as-border)",borderRadius:6,
              padding:"0 9px",fontSize:13,color:"var(--as-text)",background:"#fff",width:220}}
            onFocus={e=>{e.target.style.borderColor="#1769e0";}}
            onBlur={e=>{e.target.style.borderColor="#E5E7EB";}}/>
          {search && custFiltered.length > 0 && (
            <div style={{position:"absolute",top:38,right:0,width:240,background:"#fff",
              border:"1px solid var(--as-border)",borderRadius:8,zIndex:500,
              maxHeight:200,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,0.12)"}}>
              {custFiltered.map(c=>(
                <div key={c.id} onClick={()=>{setSelCustId(c.id);setSearch("");}}
                  style={{padding:"8px 12px",cursor:"pointer",fontSize:13,
                    borderBottom:`1px solid ${C.slate[50]}`}}
                  onMouseEnter={e=>e.currentTarget.style.background="#F8FAFC"}
                  onMouseLeave={e=>e.currentTarget.style.background=""}>
                  <div style={{fontWeight:500,color:"var(--as-text)"}}><PName p={c}/></div>
                  <div style={{fontSize:12.5,color:"var(--as-text-3)"}}>{c.phone}</div>
                </div>
              ))}
            </div>
          )}
          </div>
        </div>
      </div>
      {selCust&&<PanelKpiStrip plain kpis={[{label:"Total Debit",value:`${cur} ${fmtAmt(totalDebit)}`,color:"#00A09D"},
          {label:"Total Credit",value:`${cur} ${fmtAmt(totalCredit)}`,color:"#E05252"},
          {label:"Closing Balance",value:`${closingBal<0?"-":""}${cur} ${fmtAmt(Math.abs(closingBal))}`,color:closingBal<0?"#E05252":closingBal===0?"#00A09D":"#1F2937",extra:<SoaCreditBar party={selCust} cur={cur} o={soaO}/>}]}/>}
      {selCust&&<SoaPanelBody kind="customer" party={selCust} cur={cur} o={soaO} rows={shownAsc} entries={allEntries} navigate={navigate}
        f={{fromDate,setFromDate,toDate,setToDate,txSearch,setTxSearch,typeChip,setTypeChip,
            onClear:()=>{setFromDate("");setToDate("");setTxSearch("");setTypeChip("all");}, onPrint:handlePrint}}/>}
      </div>

      {!selCust ? (
        <Empty msg="Select a customer to view their statement."/>
      ) : (
        <>
          {soaO.sticky&&<SoaStickyCss/>}
          <div style={{fontSize:13,color:"var(--as-text-3)",marginBottom:10}}>
            {filtered.length} transactions
            {(fromDate||toDate)&&` · ${fmtDate(fromDate||"—")} — ${fmtDate(toDate||"—")}`}
          </div>

          {/* Ledger Table */}
          {filtered.length === 0 ? (
            <Empty msg="No transactions found for this period."/>
          ) : (
            <div style={{border:`1px solid ${C.slate[200]}`,borderRadius:8,overflow:soaO.sticky?"clip":"hidden",
              boxShadow:"0 1px 2px rgba(0,0,0,0.04)"}}>
              <table className={soaO.sticky?"soa-sticky":undefined} style={{width:"100%",borderCollapse:"collapse",fontSize:14}}>
                <thead>
                  <tr style={{background:C.slate[50]}}>
                    {["Date","Type / Ref","Note","Debit (+)","Credit (-)","Balance"].map((h,i)=>(
                      <th key={i} style={{padding:"10px 12px",textAlign:i>=3?"right":"left",
                        fontWeight:600,color:"var(--as-text-2)",fontSize:13,
                        borderBottom:`1px solid ${C.slate[200]}`,
                        whiteSpace:"nowrap"}}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {displayRows.map((e,i)=>{
                    const rowBg = e.type==="Opening Balance"
                      ? C.slate[50]
                      : (i%2===0 ? "#fff" : "#F9FAFB");
                    return (
                    <tr key={e.id}
                      style={{
                        borderBottom:`1px solid ${C.slate[50]}`,
                        background: rowBg,
                      }}
                      onMouseEnter={ev=>ev.currentTarget.style.background=C.indigo[50]}
                      onMouseLeave={ev=>ev.currentTarget.style.background=rowBg}>

                      <td style={{padding:"10px 12px",fontSize:13,color:"var(--as-text-2)",fontFamily:"'Inter',system-ui,sans-serif",
                        whiteSpace:"nowrap"}}>{<SoaDateCell e={e}/>}</td>

                      {/* Type / Ref — clickable if has a bill/return, from either side (Both-linked) */}
                      <td style={{padding:"10px 12px"}}>
                        <div style={{display:"flex",flexDirection:"column",gap:2}}>
                          <span style={{fontSize:14,fontWeight:600,color:"var(--as-text)"}}>
                            {e.type}
                          </span>
                          {e.ref && e.ref !== "OPEN" && (
                            <div style={{display:"flex",alignItems:"center",gap:8}}>
                            <span
                              onClick={()=>{
                                if(e.sourceType==="sale"||e.sourceType==="payment"){
                                  const bill=DB.get("bills").find(b=>b.id===e.sourceId);
                                  if(bill)setViewBill(bill);
                                }
                                if(e.sourceType==="purchase"||e.sourceType==="pur_payment"){
                                  const bill=DB.get("bills").find(b=>b.id===e.sourceId);
                                  if(bill)setViewBill(bill);
                                }
                                if(e.sourceType==="return"){
                                  const ret=(DB.get("sale_returns")||[]).find(r=>r.id===e.sourceId);
                                  if(ret)setViewReturn(ret);
                                }
                                if(e.sourceType==="pur_return"){
                                  const ret=(DB.get("purchase_returns")||[]).find(r=>r.id===e.sourceId);
                                  if(ret)setViewReturn(ret);
                                }
                              }}
                              style={{
                                fontSize:13,
                                fontFamily:"'Inter',system-ui,sans-serif",
                                color: ["sale","payment","return","purchase","pur_payment","pur_return"].includes(e.sourceType)
                                  ? C.indigo[600] : C.slate[400],
                                cursor: ["sale","payment","return","purchase","pur_payment","pur_return"].includes(e.sourceType)
                                  ? "pointer" : "default",
                                textDecoration: ["sale","payment","return","purchase","pur_payment","pur_return"].includes(e.sourceType)
                                  ? "underline" : "none",
                                textDecorationStyle:"dotted",
                                textUnderlineOffset:3,
                              }}>
                              #{e.ref}
                            </span>
                            <SoaInvoicePrintIcon entry={e}/>
                            <SoaStamp e={e} o={soaO}/>
                            </div>
                          )}
                          <SoaRowExtras e={e} o={soaO} onChanged={()=>setTick(t=>t+1)}/>
                        </div>
                      </td>

                      {/* Note */}
                      <td style={{padding:"10px 12px",fontSize:13,color:"var(--as-text-2)",fontFamily:"'Inter',system-ui,sans-serif",
                        maxWidth:"62ch",whiteSpace:"pre",lineHeight:1.45}}>
                        {formatSoaNote(e)}
                      </td>

                      {/* Debit + */}
                      <td style={{padding:"10px 12px",textAlign:"right",fontVariantNumeric:"tabular-nums",fontFamily:"'Inter',system-ui,sans-serif",
                        fontWeight:600,color:e.debit>0?C.green[600]:C.slate[300]}}>
                        {e.debit>0 ? `${cur} ${fmtAmt(e.debit)}` : "—"}
                      </td>

                      {/* Credit - */}
                      <td style={{padding:"10px 12px",textAlign:"right",fontVariantNumeric:"tabular-nums",fontFamily:"'Inter',system-ui,sans-serif",
                        fontWeight:600,color:e.credit>0?C.red[600]:e.sourceType==="cash_return"?C.amber[600]:C.slate[300]}}>
                        {e.credit>0
                          ? `${cur} ${fmtAmt(e.credit)}`
                          : e.sourceType==="cash_return"
                          ? <span style={{fontSize:13,color:C.amber[600]}}>Returned: {cur} {fmtAmt(e.returnAmt||0)}</span>
                          : "—"}
                      </td>

                      {/* Running Balance */}
                      <td style={{padding:"10px 12px",textAlign:"right",fontVariantNumeric:"tabular-nums",fontFamily:"'Inter',system-ui,sans-serif",
                        fontWeight:700,
                        color:e.runBal<0?C.red[600]:e.runBal===0?C.green[600]:C.green[600]}}>
                        {e.sourceType==="cash_return"
                          ? <span style={{fontSize:13,color:"var(--as-text-3)",fontWeight:400}}>← no change</span>
                          : e.runBal<0
                          ? <span style={{display:"inline-flex",alignItems:"center",gap:5}}>
                              -{cur} {fmtAmt(Math.abs(e.runBal))}
                              <span style={{fontSize:12,fontWeight:700,color:"#E05252",background:"#FFF0F0",
                                borderRadius:3,padding:"1px 5px"}}>PAY</span>
                            </span>
                          : e.runBal>0
                          ? <span style={{display:"inline-flex",alignItems:"center",gap:5}}>
                              {cur} {fmtAmt(e.runBal)}
                              <span style={{fontSize:12,fontWeight:700,color:"#00A09D",background:"#E6F6F6",
                                borderRadius:3,padding:"1px 5px"}}>REC</span>
                            </span>
                          : <span>{cur} 0.00</span>
                        }
                      </td>
                    </tr>
                    );
                  })}

                  {bfRow&&<SoaBfRow runBal={bfRow.runBal} fromDate={fromDate} cur={cur}/>}
                  {/* Closing row */}
                  <tr className="soa-close" style={{background:C.indigo[50],borderTop:`2px solid ${C.indigo[100]}`}}>
                    <td colSpan={3} style={{padding:"10px 12px",fontSize:14,fontWeight:700,color:"var(--as-text)"}}>
                      Closing Balance
                    </td>
                    <td style={{padding:"10px 12px",textAlign:"right",fontSize:14,fontWeight:700,color:C.green[600],fontVariantNumeric:"tabular-nums",fontFamily:"'Inter',system-ui,sans-serif"}}>
                      {cur} {fmtAmt(filtered.reduce((s,e)=>s+e.debit,0))}
                    </td>
                    <td style={{padding:"10px 12px",textAlign:"right",fontSize:14,fontWeight:700,color:C.red[600],fontVariantNumeric:"tabular-nums",fontFamily:"'Inter',system-ui,sans-serif"}}>
                      {cur} {fmtAmt(filtered.reduce((s,e)=>s+e.credit,0))}
                    </td>
                    <td style={{padding:"10px 12px",textAlign:"right",fontSize:16,fontWeight:700,fontVariantNumeric:"tabular-nums",fontFamily:"'Inter',system-ui,sans-serif",
                      color:closingBal<0?C.red[600]:closingBal>0?C.green[600]:C.green[600]}}>
                      {closingBal<0?`-${cur} ${fmtAmt(Math.abs(closingBal))} Payable`
                        :closingBal>0?`${cur} ${fmtAmt(closingBal)} Receivable`
                        :`${cur} 0.00 Settled`}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {/* Invoice opens as a popup (same as Daily Activities), not a full page */}
      {viewBill && <BillQuickViewModal bill={viewBill} cur={cur} onClose={()=>setViewBill(null)}/>}

      {/* Return Detail Modal — handles a Sale Return OR a Purchase Return (a "Both"-linked
          party's combined SOA can surface either type here), detected by which party-name
          field the return record actually has. */}
      {viewReturn && (
        <Modal title={`${viewReturn.supplierName?"Purchase":"Sale"} Return — ${viewReturn.refNo}`} onClose={()=>setViewReturn(null)} width={580}>
          <div style={{display:"flex",flexDirection:"column",gap:14}}>
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
              {[
                ["Return Ref",  viewReturn.refNo],
                ["Invoice No",  `#${String(viewReturn.billNo||"").padStart(4,"0")}`],
                [viewReturn.supplierName?"Supplier":"Customer", viewReturn.supplierName||viewReturn.customerName],
                ["Date",        fmtDate(viewReturn.date)],
              ].map(([l,v])=>(
                <div key={l} style={{background:C.slate[50],borderRadius:6,padding:"8px 12px"}}>
                  <div style={{fontSize:12,color:"var(--as-text-3)",marginBottom:2}}>{l}</div>
                  <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{v}</div>
                </div>
              ))}
            </div>
            <div>
              <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-3)",textTransform:"uppercase",
                letterSpacing:.5,marginBottom:6}}>Items Returned</div>
              <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
                <thead>
                  <tr style={{background:C.slate[50]}}>
                    {["Item","Rate","Return Qty","Return Price"].map(h=>(
                      <th key={h} style={{padding:"6px 10px",textAlign:h==="Item"?"left":"right",
                        fontWeight:500,color:"var(--as-text-2)",fontSize:12.5,
                        borderBottom:`1px solid ${C.slate[200]}`}}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(viewReturn.items||[]).map((it,i)=>(
                    <tr key={i} style={{borderBottom:`1px solid ${C.slate[100]}`}}>
                      <td style={{padding:"6px 10px",color:"var(--as-text)",fontWeight:500}}>{it.name}</td>
                      <td style={{padding:"6px 10px",textAlign:"right",color:"var(--as-text-2)"}}>{cur} {fmtAmt(it.rate)}</td>
                      <td style={{padding:"6px 10px",textAlign:"right",color:"var(--as-text)",fontWeight:600}}>{it.returnQty}</td>
                      <td style={{padding:"6px 10px",textAlign:"right",color:C.indigo[600],fontWeight:600}}>{cur} {fmtAmt(it.returnPrice)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{background:C.slate[50],borderRadius:8,padding:"12px 14px",display:"flex",flexDirection:"column",gap:6}}>
              {[
                ["Sub Total Return", viewReturn.subTotal||0, C.slate[700]],
                ["Discount (Rs)",    viewReturn.discRs||0,   C.red[600]],
                ["Discount (%)",     viewReturn.discPct||0,  C.red[600], true],
                ["Net Refundable",   viewReturn.netRefundable||0, C.indigo[600], false, true],
              ].map(([l,v,col,isPct,bold])=>(
                <div key={l} style={{display:"flex",justifyContent:"space-between"}}>
                  <span style={{fontSize:13,color:"var(--as-text-2)"}}>{l}</span>
                  <span style={{fontSize:13,fontWeight:bold?700:500,color:col}}>
                    {isPct?`${v}%`:`${cur} ${fmtAmt(v)}`}
                  </span>
                </div>
              ))}
            </div>
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:8}}>
              {[
                ["Cash Refund",  viewReturn.cashRefund||0,  C.green[600]],
                ["Bank Refund",  viewReturn.bankRefund||0,  C.blue[600]],
                ["SOA Adjusted", viewReturn.soaAdjust||0,   C.indigo[600]],
              ].map(([l,v,col])=>(
                <div key={l} style={{background:"#fff",border:`1px solid ${C.slate[200]}`,
                  borderRadius:6,padding:"8px 12px",textAlign:"center"}}>
                  <div style={{fontSize:12,color:"var(--as-text-3)",marginBottom:3}}>{l}</div>
                  <div style={{fontSize:14,fontWeight:700,color:col}}>{cur} {fmtAmt(v)}</div>
                </div>
              ))}
            </div>
          </div>
        </Modal>
      )}

      {addNoteOpen && (
        <AddNoteModal partyType="customer" parties={customers}
          onClose={()=>setAddNoteOpen(false)}
          onSaved={(partyId)=>setSelCustId(partyId)}/>
      )}
    </div>
  );
}

// ══════════════════════════════════════════════════════════════
// ── SOA helpers: print icon next to a Sale/Purchase invoice number + popup invoice view ──
// Shown only for Sale / Purchase invoice entries. Clicking prints that exact invoice
// (same template & paper size as the Bills Record "Print" action).
export const SoaInvoicePrintIcon = ({entry}) => {
  const isRet = entry.sourceType==="return" || entry.sourceType==="pur_return";
  if (!isRet && entry.sourceType!=="sale" && entry.sourceType!=="purchase") return null;
  const doPrint = ev => {
    ev.stopPropagation();
    if (isRet) {
      const saleRet = entry.sourceType==="return";
      const ret = (DB.get(saleRet?"sale_returns":"purchase_returns")||[]).find(x=>x.id===entry.sourceId);
      if (ret) printReturn(ret, saleRet?"sale":"purchase");
      return;
    }
    const bill = (DB.get("bills")||[]).find(b=>b.id===entry.sourceId);
    if (!bill) return;
    const kind = bill.type==="purchase" ? "purchase" : "sale";
    openPrintWindow(buildBillReceiptHTML(bill, kind), (kind==="purchase" ? bill.printOpt : bill.printSize) || "a4");
  };
  // Blue = invoice, Orange = return (so a return is recognisable at a glance)
  const k = isRet ? {fill:"#ea580c",bg:"#fff7ed",bd:"#fed7aa",hov:"#ffedd5"} : {fill:"#2563eb",bg:"#eff6ff",bd:"#dbeafe",hov:"#dbeafe"};
  return (
    <span role="button" title={isRet?"Print this return":"Print this invoice"} onClick={doPrint}
      style={{display:"inline-flex",alignItems:"center",justifyContent:"center",cursor:"pointer",
        padding:"3px 5px",borderRadius:6,background:k.bg,border:`1px solid ${k.bd}`}}
      onMouseEnter={e=>e.currentTarget.style.background=k.hov}
      onMouseLeave={e=>e.currentTarget.style.background=k.bg}>
      <PrintGlyph size={14} fill={k.fill} cut={k.bg}/>
    </span>
  );
};


// Popup (not full page) view of a Sale/Purchase bill — same content as the Daily Activities popup.
export function BillQuickViewModal({ bill, cur, onClose }) {
  const isSale = bill.type==="sale";
  return (
    <Modal title={`${isSale?"Sale":"Purchase"} Bill — ${bill.no}`} onClose={onClose} width={640}>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8,marginBottom:14,
        background:C.slate[50],borderRadius:8,padding:"10px 14px"}}>
        {[["Bill No",bill.no],["Date",fmtDateTime(bill.date,bill.createdAt)],
          [isSale?"Customer":"Supplier", isSale?bill.customerName:bill.supplierName],
          ["Phone",bill.phone||"—"],
          ["Net Total",`${cur} ${fmtAmt(bill.netTotal||0)}`],
          ["Paid",`${cur} ${fmtAmt(bill.netPaid||0)}`],
        ].map(([k,v])=>(
          <div key={k} style={{display:"flex",gap:6}}>
            <span style={{fontSize:13,color:"var(--as-text-3)",width:80,flexShrink:0}}>{k}:</span>
            <span style={{fontSize:13,fontWeight:500,color:"var(--as-text)"}}>{v}</span>
          </div>
        ))}
      </div>
      <Tbl headers={["Item","Qty","Rate","Amount"]} colRight={[1,2,3]}>
        {bill.items?.map((it,i)=>(
          <TR key={i}>
            <TD>{it.name}</TD>
            <TD right>{it.qty}</TD>
            <TD right>{cur} {fmtAmt(it.rate)}</TD>
            <TD right bold>{cur} {fmtAmt(it.amount)}</TD>
          </TR>
        ))}
      </Tbl>
      <div style={{marginTop:10,padding:"10px 14px",background:C.slate[50],
        borderRadius:8,display:"flex",justifyContent:"flex-end"}}>
        <div style={{fontSize:13,display:"flex",flexDirection:"column",gap:4,alignItems:"flex-end"}}>
          {[["Sub Total",bill.subTotal||0],["Discount",bill.discAmt||0],
            ["Net Total",bill.netTotal||0],["Paid",bill.netPaid||0],
            ...(bill.remaining>0?[["Balance Due",bill.remaining]]:[]),
          ].map(([k,v])=>(
            <div key={k} style={{display:"flex",gap:20}}>
              <span style={{color:"var(--as-text-2)"}}>{k}:</span>
              <span style={{fontWeight:k==="Net Total"?700:500,
                color:k==="Net Total"?C.indigo[600]:k==="Balance Due"?C.red[600]:C.slate[700]}}>{cur} {fmtAmt(v)}</span>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
}


// ── Bill Detail — Full Page (Bill + aggregated Returns) ────────
// type: "sale" | "purchase"
export function BillDetailPage({ bill, cur, type, onBack }) {
  const isSale = type === "sale";
  const partyName = isSale ? bill.customerName : bill.supplierName;
  const returns = (DB.get(isSale ? "sale_returns" : "purchase_returns") || [])
    .filter(r => r.billId === bill.id);

  const billProfit = () => {
    if (!isSale) return null;
    // Profit after every discount: what the customer really paid (net total) minus the cost of what was sold
    return (bill.netTotal||0) - (bill.items||[]).reduce((s,it)=>s+((it.cp||0)*(it.qty||0)),0);
  };

  // Aggregate ALL returns for this bill into ONE combined view — not one panel per return
  const returnedByItem = {}; // itemId -> {name, rate, qty, netAmount}
  let totalSubTotal = 0, totalDiscount = 0, totalReturnValue = 0, returnCount = 0;
  returns.forEach(r => {
    returnCount++;
    totalSubTotal    += r.subTotal || 0;
    totalDiscount    += r.totalDisc || 0;
    totalReturnValue += r.netRefundable || 0;
    (r.items||[]).forEach(it => {
      if (!returnedByItem[it.itemId]) {
        returnedByItem[it.itemId] = { name: it.name, rate: it.rate||0, qty: 0, netAmount: 0 };
      }
      returnedByItem[it.itemId].qty       += it.returnQty || 0;
      returnedByItem[it.itemId].netAmount += it.returnPrice || 0;
    });
  });
  const returnedItemsList = Object.values(returnedByItem);
  const hasItemDisc = (bill.items||[]).some(it=>(it.disc||0)>0);   // item-wise discount % (sale invoice)

  return (
    <div className="mod">
      <div style={{display:"flex",alignItems:"center",gap:12,marginBottom:16}}>
        <button onClick={onBack}
          style={{display:"flex",alignItems:"center",gap:6,height:34,padding:"0 13px",
            borderRadius:8,border:`1px solid ${C.slate[200]}`,background:"#fff",
            color:"var(--as-text)",fontSize:13,fontWeight:600,cursor:"pointer"}}>
          ← Back
        </button>
        <span style={{fontSize:19,fontWeight:700,color:"var(--as-text)"}}>
          {isSale?"Sale":"Purchase"} Bill — #{String(bill.no).padStart(4,"0")}
        </span>
      </div>

      {/* Bill info bar */}
      <div style={{background:C.slate[50],border:`1px solid ${C.slate[150]||C.slate[200]}`,
        borderRadius:8,padding:"14px 18px",marginBottom:0}}>
        <div style={{display:"grid",gridTemplateColumns:"repeat(5,1fr)",gap:12}}>
          {[
            [isSale?"Customer":"Supplier",partyName||"—"],
            ["Phone",bill.phone||"—"],
            isSale?["Area",bill.area||"—"]:["Supplier Inv. No.",bill.supplierInvoiceNo||"—"],
            ["Bill Date",fmtDate(bill.date)],
            ["Status",bill.cancelled?"Cancelled":(bill.remaining>0?(bill.remaining<bill.netTotal?"Partial":"Unpaid"):"Paid")],
          ].map(([l,v])=>(
            <div key={l}>
              <div style={{fontSize:12,fontWeight:600,color:"var(--as-text-3)",textTransform:"uppercase",
                letterSpacing:.5,marginBottom:4}}>{l}</div>
              <div style={{fontSize:14,fontWeight:600,color:"var(--as-text)",
                overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{v}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Items table */}
      <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderTop:"none",overflow:"hidden",marginBottom:24}}>
        <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
          <thead>
            <tr>
              {["Item Name","Rate",...(hasItemDisc?["Disc"]:[]),"Qty",...(returnCount>0?["Returned"]:[]),"Amount"].map((h,i)=>(
                <th key={h} style={{padding:"10px 12px",textAlign:i===0?"left":"right",
                  fontWeight:600,fontSize:12.5,color:"var(--as-text-3)",
                  textTransform:"uppercase",letterSpacing:.5,borderBottom:`1px solid ${C.slate[200]}`}}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(bill.items||[]).map((it,i)=>(
              <tr key={i} style={{borderBottom:`1px solid ${C.slate[100]}`}}>
                <td style={{padding:"12px",fontWeight:600,color:"var(--as-text)"}}>{it.name}{it.dmg&&<span style={{marginLeft:8,fontSize:11.5,fontWeight:700,color:C.red[600],background:"#fef2f2",borderRadius:4,padding:"1px 6px"}}>Damaged</span>}</td>
                <td style={{padding:"12px",textAlign:"right",color:"var(--as-text-2)"}}>{cur} {fmtAmt(it.rate)}</td>
                {hasItemDisc && <td style={{padding:"12px",textAlign:"right",color:(it.disc||0)>0?C.red[600]:C.slate[300]}}>
                  {(it.disc||0)>0?`${it.disc}%`:"—"}</td>}
                <td style={{padding:"12px",textAlign:"right",color:"var(--as-text-2)"}}>{it.qty}</td>
                {returnCount>0 && (
                  <td style={{padding:"12px",textAlign:"right",
                    color:returnedByItem[it.itemId]?.qty?C.amber[600]:C.slate[300],
                    fontWeight:returnedByItem[it.itemId]?.qty?600:400}}>
                    {returnedByItem[it.itemId]?.qty||"—"}
                  </td>
                )}
                <td style={{padding:"12px",textAlign:"right",fontWeight:600,color:"var(--as-text)"}}>{cur} {fmtAmt(it.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div style={{display:"flex",justifyContent:"flex-end",padding:"14px 18px",
          borderTop:`1px solid ${C.slate[100]}`,gap:22,fontSize:13}}>
          <span style={{color:"var(--as-text-2)"}}>Sub Total: <strong style={{color:"var(--as-text)"}}>{cur} {fmtAmt(bill.subTotal||0)}</strong></span>
          {(bill.discAmt||0)>0 && <span style={{color:"var(--as-text-2)"}}>Discount{bill.discType==="pct"&&bill.discVal?` (${bill.discVal}%)`:""}: <strong style={{color:C.red[600]}}>{cur} {fmtAmt(bill.discAmt)}</strong></span>}
          {(bill.extraCharges||0)>0 && <span style={{color:"var(--as-text-2)"}}>Delivery / Extra: <strong style={{color:"var(--as-text)"}}>{cur} {fmtAmt(bill.extraCharges)}</strong></span>}
          <span style={{color:"var(--as-text-2)"}}>Net Total: <strong style={{color:C.indigo[600]}}>{cur} {fmtAmt(bill.netTotal||0)}</strong></span>
          <span style={{color:"var(--as-text-2)"}}>Paid: <strong style={{color:C.green[600]}}>{cur} {fmtAmt(bill.netPaid||0)}</strong></span>
          {bill.remaining>0 && <span style={{color:"var(--as-text-2)"}}>Balance Due: <strong style={{color:C.red[600]}}>{cur} {fmtAmt(bill.remaining)}</strong></span>}
          {isSale && !costHidden() && <span style={{color:"var(--as-text-2)"}}>Profit: <strong style={{color:billProfit()>=0?C.teal[600]:C.red[600]}}>{billProfit()<0?"-":""}{cur} {fmtAmt(billProfit())}</strong></span>}
        </div>
      </div>

      <BillAuditBlock bill={bill}/>

      {/* Aggregated Returns panel — one combined panel, grows as more returns happen */}
      {returnCount>0 && (
        <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,overflow:"hidden"}}>
          <div style={{padding:"12px 20px",background:"#F59E0B",
            display:"flex",alignItems:"center",gap:8}}>
            <RotateCcw size={15} style={{color:"#fff"}}/>
            <span style={{fontSize:14,fontWeight:700,color:"#fff"}}>
              {isSale?"Sale Return":"Purchase Return"} — Items Detail
            </span>
            {returnCount>1 && <span style={{fontSize:12.5,fontWeight:600,color:"#fff",
              background:"rgba(255,255,255,0.25)",padding:"2px 9px",borderRadius:8,marginLeft:"auto"}}>
              {returnCount} returns
            </span>}
          </div>

          <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
            <thead>
              <tr>
                {["Item Name","Price","Qty","Net Amount"].map((h,i)=>(
                  <th key={h} style={{padding:"10px 20px",textAlign:i===0?"left":"right",
                    fontWeight:600,fontSize:12.5,color:"var(--as-text-3)",
                    textTransform:"uppercase",letterSpacing:.5,borderBottom:`1px solid ${C.slate[200]}`}}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {returnedItemsList.map((it,i)=>(
                <tr key={i} style={{borderBottom:`1px solid ${C.slate[100]}`}}>
                  <td style={{padding:"11px 20px",fontWeight:600,color:"var(--as-text)"}}>{it.name}</td>
                  <td style={{padding:"11px 20px",textAlign:"right",color:"var(--as-text-2)"}}>{cur} {fmtAmt(it.rate)}</td>
                  <td style={{padding:"11px 20px",textAlign:"right",color:"var(--as-text-2)"}}>{it.qty}</td>
                  <td style={{padding:"11px 20px",textAlign:"right",fontWeight:600,color:"var(--as-text)"}}>{cur} {fmtAmt(it.netAmount)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div style={{display:"flex",justifyContent:"flex-end",padding:"14px 20px",
            borderTop:`1px solid ${C.slate[100]}`,gap:24,fontSize:13}}>
            <span style={{color:"var(--as-text-2)"}}>Sub Total: <strong style={{color:"var(--as-text)"}}>{cur} {fmtAmt(totalSubTotal)}</strong></span>
            {totalDiscount>0 && <span style={{color:"var(--as-text-2)"}}>Discount: <strong style={{color:C.red[600]}}>-{cur} {fmtAmt(totalDiscount)}</strong></span>}
            <span style={{color:"var(--as-text-2)"}}>Net Total Amount: <strong style={{color:C.amber[600]}}>{cur} {fmtAmt(totalReturnValue)}</strong></span>
          </div>
        </div>
      )}
    </div>
  );
}


export function BillsRecordModule({ navigate }) {
  const cur       = DB.getObj("company").currency ?? "Rs.";
  const [fromDate,  setFromDate]  = useState(todayS());
  const SALE_OPT=[["paid","Paid"],["rem","Balance Due"],["profit","Profit"],["status","Status"],["entry","Entry By"],["edit","Last Edit"]];
  const cs=useColSet("sale_rec",["paid","rem","profit","status","entry","edit"],["paid","rem","status"]); const fitRef=useFitZoom();
  const byOn=modeOf(cs);
  const [toDate,    setToDate]    = useState(todayS());
  const [search,    setSearch]    = useState("");
  const [custFilter,setCustFilter]= useBackState("all");
  const [statusFilter,setStatusFilter] = useBackState("all");
  const [overlayId, setOverlayId] = useState(null);
  const [viewBill,  setViewBill]  = useBackState(null);
  const [editBill,  setEditBill]  = useState(null);
  const loadSale=()=>[...DB.get("bills"),...(DB.get("cancelled_bills")||[])].filter(b=>b.type==="sale");
  const [bills,     setBills]     = useState(loadSale);
  const [cancelBill,setCancelBill]= useState(null);
  const [sortBy,setSortBy]=useState(null), [sortDir,setSortDir]=useState("asc");
  const onSort=k=>{ const n=nextSort(sortBy,sortDir,k); setSortBy(n.by); setSortDir(n.dir); };

  const reload = ()=>setBills(loadSale());

  const customers = DB.get("customers");
  const custMap   = Object.fromEntries(customers.map(c=>[c.id,c.name]));

  // Bill status logic
  const billStatus = b => {
    if (b.cancelled) return "cancelled";
    const rem = b.remaining || (b.netTotal - b.netPaid);
    if (rem <= 0) return "paid";
    if (rem < b.netTotal) return "partial";
    return "unpaid";
  };

  const statusBadge = status => {
    const map = {
      paid:      {bg:"#f0fdf4",color:C.green[600],  label:"Paid ✓"},
      partial:   {bg:"#fffbeb",color:C.amber[600],  label:"Partial"},
      unpaid:    {bg:"#fef2f2",color:C.red[600],    label:"Unpaid"},
      cancelled: {bg:C.slate[100],color:"var(--as-text-2)",label:"Cancelled"},
    };
    const s = map[status]||map.unpaid;
    return <span style={{background:s.bg,color:s.color,borderRadius:4,
      padding:"2px 8px",fontSize:12.5,fontWeight:600}}>{s.label}</span>;
  };

  // Return lock check — once a bill has any linked Sale Return, editing is permanently blocked
  const hasReturn = b => (DB.get("sale_returns")||[]).some(r=>r.billId===b.id);
  const isLocked  = b => b.cancelled || hasReturn(b);

  // Profit per bill = sum of (rate - cp) * qty
  const billProfit = b => {
    // Same basis as the bill detail page and the P&L: what the customer really paid (net total, delivery / extra charges included) minus the cost of what was sold
    const cost = (b.items||[]).reduce((s,it)=>s+(it.cp||0)*(it.qty||0),0);
    const net  = b.netTotal!=null ? b.netTotal
      : (b.items||[]).reduce((s,it)=>s+(it.amount || (it.rate*it.qty*(1-(it.disc||0)/100))),0) - (b.discAmt||0) + (b.extraCharges||0);
    return net - cost;
  };

  // Filters (default order: newest first; header click sorts ALL matching bills, not just the visible page)
  const filteredBase = bills.filter(b=>{
    const matchDate   = (!fromDate||b.date>=fromDate)&&(!toDate||b.date<=toDate);
    const matchSearch = !search||
      b.no?.toLowerCase().includes(search.toLowerCase())||
      b.customerName?.toLowerCase().includes(search.toLowerCase());
    const matchCust   = custFilter==="all"||b.customerId===custFilter;
    const matchStatus = statusFilter==="all"||billStatus(b)===statusFilter;
    return matchDate&&matchSearch&&matchCust&&matchStatus;
  }).sort((a,b)=>b.date.localeCompare(a.date) || (b.createdAt||"").localeCompare(a.createdAt||"") || b.no-a.no);
  const filtered = sortRows(filteredBase, sortBy, sortDir, (b,k)=>{
    switch(k){
      case "no": return b.no;
      case "date": return String(b.date||"")+String(b.createdAt||"");
      case "party": return b.customerName||"";
      case "amount": return b.netTotal||0;
      case "paid": return b.netPaid||0;
      case "rem": return Math.max(0,b.remaining||((b.netTotal||0)-(b.netPaid||0)));
      case "profit": return billProfit(b);
      case "status": return billStatus(b);
      default: return "";
    }
  });
  const pg = usePaging(filtered.length, [fromDate,toDate,search,custFilter,statusFilter,sortBy,sortDir].join("|"));
  const pageRows = filtered.slice(pg.from, pg.to);

  // KPIs
  const totalBills   = filtered.filter(b=>!b.cancelled).length;
  const totalAmount  = filtered.filter(b=>!b.cancelled).reduce((s,b)=>s+(b.netTotal||0),0);
  const totalPaid    = filtered.filter(b=>!b.cancelled).reduce((s,b)=>s+(b.netPaid||0),0);
  const totalOutstanding = filtered.filter(b=>!b.cancelled).reduce((s,b)=>{
    const rem=b.remaining||(b.netTotal-b.netPaid);
    return s+(rem>0?rem:0);
  },0);
  const totalProfit  = filtered.filter(b=>!b.cancelled).reduce((s,b)=>s+billProfit(b),0);

  // Cancel bill
  // Print single bill
  const printBill = b => {
    openPrintWindow(buildBillReceiptHTML(b,"sale"), b.printSize||"a4");
  };

  // Print the whole (filtered) Bills Record list
  const handlePrintReport = () => {
    const stLabel = {paid:"Paid",partial:"Partial",unpaid:"Unpaid",cancelled:"Cancelled"};
    const rows = filtered.map(b=>{
      const n   = (b.items||[]).length;
      const rem = b.remaining||(b.netTotal-b.netPaid);
      const pr  = billProfit(b);
      return [
        b.no,
        fmtDateTime(b.date,b.createdAt),
        b.customerName||"—",
        `${n} item${n!==1?"s":""}: ${(b.items||[]).slice(0,2).map(i=>i.name).join(", ")}${n>2?"…":""}`,
        `${cur} ${fmtAmt(b.netTotal||0)}`,
        `${cur} ${fmtAmt(b.netPaid||0)}`,
        rem>0 ? `${cur} ${fmtAmt(rem)}` : "—",
        costHidden()?"—":rpMoney(pr,cur),
        stLabel[billStatus(b)]||"",
      ];
    });
    const subLines = [];
    if (custFilter!=="all")   subLines.push(`Customer: ${custMap[custFilter]||"—"}`);
    if (statusFilter!=="all") subLines.push(`Status: ${stLabel[statusFilter]||statusFilter}`);
    if (search)               subLines.push(`Search: "${search}"`);
    openPrintWindow(buildReportHTML({
      title:"Sale Bills Record",
      subLines,
      fromDate:fromDate, toDate:toDate, hide:hiddenIdx(cs,{paid:[5],rem:[6],profit:[7],status:[8]}),
      columns:[{label:"Bill No"},{label:"Date & Time"},{label:"Customer"},{label:"Items"},
               {label:"Amount",align:"right"},{label:"Paid",align:"right"},{label:"Balance Due",align:"right"},
               {label:"Profit",align:"right"},{label:"Status"}],
      rows,
      totalRow:[{t:`Total (${totalBills} bills)`,b:true,span:4,al:"right"},
        {t:`${cur} ${fmtAmt(totalAmount)}`,b:true},{t:`${cur} ${fmtAmt(totalPaid)}`,b:true},
        {t:`${cur} ${fmtAmt(totalOutstanding)}`,b:true},{t:costHidden()?"—":rpMoney(totalProfit,cur),b:true},""],
    }), "a4");
  };

  // Full-page swap — Edit opens the same kind of full page as the record list
  if (editBill) return (
    <BillEditModal bill={editBill} cur={cur}
      onClose={()=>setEditBill(null)}
      onSaved={()=>{reload();setEditBill(null);}}/>
  );

  if (viewBill) return (
    <BillDetailPage bill={viewBill} cur={cur} type="sale" onBack={()=>setViewBill(null)}/>
  );

  return (
    <div className="mod">
      {/* Header */}
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:14}}>
        <div>
          <div style={{fontSize:14,fontWeight:600,color:"var(--as-text)"}}>Bills Record</div>
          <div style={{fontSize:13,color:"var(--as-text-3)",marginTop:1}}>Sales Ledger</div>
        </div>
        <Btn onClick={()=>navigate("cust_bill")}>+ New Bill</Btn>
      </div>

      {/* KPI Cards */}
      <div style={{display:"grid",gridTemplateColumns:"repeat(5,1fr)",gap:10,marginBottom:16}}>
        <PremKpi label="Total Bills"    value={totalBills}/>
        <PremKpi label="Total Amount"   value={`${cur} ${fmtAmt(totalAmount)}`}/>
        <PremKpi label="Total Paid"     value={`${cur} ${fmtAmt(totalPaid)}`}     valueColor="#00A09D"/>
        <PremKpi label="Balance Due"    value={`${cur} ${fmtAmt(totalOutstanding)}`} valueColor="#E05252"/>
        {!costHidden()&&<PremKpi label="Total Profit"   value={`${cur} ${fmtAmt(totalProfit)}`}   valueColor={totalProfit>=0?"#00A09D":"#E05252"}/>}
      </div>

      {/* Filters */}
      <div style={{display:"flex",gap:8,marginBottom:14,alignItems:"flex-end",
        background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"10px 14px",flexWrap:"wrap"}}>
        <div style={{flex:1,minWidth:120}}>
          <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>From</div>
          <input value={fromDate} onChange={e=>setFromDate(e.target.value)} type="date"
            style={{width:"100%",height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,
              padding:"0 8px",fontSize:13,color:"var(--as-text)"}}/>
        </div>
        <div style={{flex:1,minWidth:120}}>
          <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>To</div>
          <input value={toDate} onChange={e=>setToDate(e.target.value)} type="date"
            style={{width:"100%",height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,
              padding:"0 8px",fontSize:13,color:"var(--as-text)"}}/>
        </div>
        <div style={{flex:2,minWidth:150}}>
          <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Search</div>
          <input value={search} onChange={e=>setSearch(e.target.value)}
            placeholder="Bill no, customer…"
            style={{width:"100%",height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,
              padding:"0 8px",fontSize:13,color:"var(--as-text)"}}/>
        </div>
        <div style={{flex:1,minWidth:130}}>
          <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Customer</div>
          <select value={custFilter} onChange={e=>setCustFilter(e.target.value)}
            style={{width:"100%",height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,
              padding:"0 7px",fontSize:13,color:"var(--as-text)"}}>
            <option value="all">All Customers</option>
            {customers.map(c=><option key={c.id} value={c.id}>{partyLabel(c)}</option>)}
          </select>
        </div>
        <div style={{flex:1,minWidth:110}}>
          <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Status</div>
          <select value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}
            style={{width:"100%",height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,
              padding:"0 7px",fontSize:13,color:"var(--as-text)"}}>
            <option value="all">All</option>
            <option value="paid">Paid</option>
            <option value="partial">Partial</option>
            <option value="unpaid">Unpaid</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </div>
        <Btn onClick={()=>{const t=todayS();setFromDate(t);setToDate(t);}} variant="ghost" size="sm">Today</Btn>
        <Btn onClick={()=>{setFromDate("");setToDate("");setSearch("");setCustFilter("all");setStatusFilter("all");}} variant="ghost" size="sm">Show All</Btn>
        <ColsMenu cs={cs} all={SALE_OPT}/>
        <PrintBtn onClick={handlePrintReport}/>
      </div>

      <div style={{fontSize:13,color:"var(--as-text-3)",marginBottom:10}}>
        {filtered.length} bills
      </div>

      {/* Bills Table */}
      {filtered.length===0 ? (
        <Empty icon="📋" msg="No bills found. Create your first sale bill."/>
      ) : (
        <div ref={fitRef} style={{border:`1px solid ${C.slate[200]}`,borderRadius:8,overflowX:"auto",overflowY:"hidden",
          boxShadow:"0 1px 2px rgba(0,0,0,0.04)"}}>
          <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
            <thead>
              <SortHeadRow {...pickCols([["Bill No","no"],["Date","date"],["Customer","party"],["Amount","amount",null,1],["Paid","paid","paid",1],["Balance Due","rem","rem",1],["Profit","profit","profit",1],["Status","status","status"],["Entry By",null,"entry"],["Last Edit",null,"edit"],["",null]],cs)}
                sort={{by:sortBy,dir:sortDir,onSort}}/>
            </thead>
            <tbody>
              {pageRows.map((b,ix)=>{
                const i = pg.from+ix;
                const st     = billStatus(b);
                const profit = billProfit(b);
                const locked = isLocked(b);
                const rem    = b.cancelled?0:(b.remaining||(b.netTotal-b.netPaid));
                const rowBg  = b.cancelled ? C.slate[50] : (i%2===0?"#fff":"#F9FAFB");

                return (
                  <tr key={b.id}
                    style={{
                      borderBottom:`1px solid ${C.slate[50]}`,
                      background:rowBg,
                      opacity:b.cancelled?0.65:1,
                      position:"relative",
                    }}
                    onMouseEnter={e=>e.currentTarget.style.background=b.cancelled?C.slate[50]:"#eef2ff"}
                    onMouseLeave={e=>e.currentTarget.style.background=rowBg}>

                    {/* Bill No */}
                    <td style={{padding:"7px 10px",fontWeight:600,color:C.indigo[600],whiteSpace:"nowrap"}}>
                      {b.no}{b.cancelled&&<div><CancelTag/></div>}<ByLine rec={b} cols/>
                    </td>
                    {/* Date */}
                    <td style={{padding:"7px 10px",color:"var(--as-text-2)",fontSize:13}}>
                      <DateTimeCell date={b.date} createdAt={b.createdAt}/>
                    </td>
                    {/* Customer */}
                    <td style={{padding:"7px 10px",fontWeight:500,color:"var(--as-text)",
                      maxWidth:120,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                      {b.customerName}
                    </td>
                    
                    {/* Amount */}
                    <td style={{padding:"7px 10px",textAlign:"right",fontWeight:600,
                      fontVariantNumeric:"tabular-nums",color:"var(--as-text)"}}>
                      {b.cancelled?<><div>{cur} 0</div><WasAmt cur={cur} amount={b.netTotal||0}/></>:<>{cur} {fmtAmt(b.netTotal||0)}</>}
                    </td>
                    {/* Paid */}
                    {cs.has("paid")&&(<td style={{padding:"7px 10px",textAlign:"right",
                      fontVariantNumeric:"tabular-nums",color:C.green[600],fontWeight:500}}>
                      {b.cancelled?`${cur} 0`:<>{cur} {fmtAmt(b.netPaid||0)}</>}
                    </td>)}
                    {/* Remaining */}
                    {cs.has("rem")&&(<td style={{padding:"7px 10px",textAlign:"right",
                      fontVariantNumeric:"tabular-nums",
                      color:rem>0?C.red[600]:C.slate[300],fontWeight:rem>0?600:400}}>
                      {rem>0?`${cur} ${fmtAmt(rem)}`:"—"}
                      {rem>0&&b.dueDate&&<div style={{fontSize:11.5,fontWeight:600,color:b.dueDate<todayS()?C.red[600]:C.slate[400]}}>Due {b.dueDate}{b.dueDate<todayS()?" · overdue":""}</div>}
                    </td>)}
                    {/* Profit */}
                    {cs.has("profit")&&(<td style={{padding:"7px 10px",textAlign:"right",
                      fontVariantNumeric:"tabular-nums",
                      color:profit>=0?C.teal[600]:C.red[600],fontWeight:500}}>
                      {(costHidden()||b.cancelled)?"—":<>{profit<0?"-":""}{cur} {fmtAmt(Math.abs(profit))}</>}
                    </td>)}
                    {/* Status */}
                    {cs.has("status")&&(<td style={{padding:"7px 10px"}}>
                      {statusBadge(st)}
                    </td>)}
                    {byOn&&<ByCells by={byOn} rec={b}/>}

                    {/* Action */}
                    <td style={{padding:"5px 8px",textAlign:"right"}}>
                      <RowActionsMenu entryDate={b.date} actions={[
                        {label:"View", onClick:()=>setViewBill(b), bg:C.indigo[50], color:C.indigo[600], guard:false},
                        {label:hasReturn(b)?"Edit 🔒 Return":((locked||costLockMsg(b.date))?"Edit 🔒":"Edit"),
                          onClick:()=>{ if(locked) return; const m=costLockMsg(b.date); if(m) showNotice(m); else setEditBill(b); },
                          bg:(locked||costLockMsg(b.date))?C.slate[100]:C.amber[50], color:(locked||costLockMsg(b.date))?C.slate[400]:C.amber[600],
                          guard:!(locked||costLockMsg(b.date))},
                        {label:"Print", onClick:()=>printBill(b), bg:C.slate[100], color:"var(--as-text-2)", guard:false},
                        ...((locked||cancelDayMsg(b.date))?[]:[{label:"Cancel Bill", onClick:()=>{ const m=costLockMsg(b.date); if(m) showNotice(m); else setCancelBill(b); }, bg:"#fef2f2", color:C.red[600], guard:true}]),
                      ]}/>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <PagerBar p={pg}/>
      {cancelBill&&<CancelBillModal bill={cancelBill} cur={cur} onClose={()=>setCancelBill(null)} onDone={()=>{ setCancelBill(null); reload(); }}/>}

      {/* View Modal */}
    </div>
  );
}


// Overlay button style
const overlayBtn = {
  height:28, padding:"0 8px", borderRadius:6,
  border:`1px solid ${C.slate[100]}`,
  background:"#fff", fontSize:13,
  fontWeight:500, cursor:"pointer",
  display:"flex", alignItems:"center", gap:4,
};


// ── Bill Edit Modal — Full Form ───────────────────────────────
function BillEditModal({ bill, cur, onClose, onSaved }) {
  const saving=useSaving();
  const opts = billOpts();
  const allItems    = DB.get("inventory").filter(i=>i.status!=="inactive");
  const allCusts    = DB.get("customers").filter(c=>c.status!=="inactive" && c.profileType!=="supplier");
  const allBanks    = DB.get("banks");
  const saleTax     = useSaleTax(bill.serverSale?DB.getObj("company"):null, DB.get("inventory"), bill.serverSale?bill:null);
  const openVersion = useSaleVersion(bill);
  const [reason,setReason] = useState("");
  const sending     = useRef(false);
  const areas       = DB.get("areas");

  // Pre-fill from existing bill
  const [cart,     setCart]      = useState(()=>(bill.items||[]).map(it=>({
    rowId:   genId(),
    itemId:  it.itemId,
    name:    it.name,
    // Available ceiling for editing = current live stock + what THIS bill already has
    // reserved for this item (that qty is "returned to the pool" while editing).
    dmg:     !!it.dmg,
    stock:   (it.qty||0) + fifoAvailable(it.itemId, bill.createdAt, undefined, !!it.dmg),   // this bill's own qty + live stock of the lots that existed when it was created
    cp:      it.cp||0,
    disc:    it.disc||0,
    rate:    it.rate||0,
    qty:     it.qty||0,
    amount:  it.amount||0,
  })));
  const [custSearch,  setCustSearch]   = useState(bill.customerName||"");
  const [selCust,     setSelCust]      = useState(allCusts.find(c=>c.id===bill.customerId)||null);
  const [custDropOpen,setCustDropOpen] = useState(false);
  const custPhoneRef  = useRef(bill.phone||"");
  const custAddressRef= useRef(bill.address||"");
  const [custArea,    setCustArea]     = useState(bill.area||"");
  const [discType,    setDiscType]     = useState(bill.discType||"pct");
  const [discVal,     setDiscVal]      = useState(String(bill.discVal||0));
  const [cashAmt,     setCashAmt]      = useState(String(bill.cashAmt||0));
  const [bankSplits,  setBankSplits]   = useState(()=>splitsFromBill(bill));
  const [extraAmt,    setExtraAmt]     = useState(bill.extraCharges?String(bill.extraCharges):"");
  const [returnCash,  setReturnCash]   = useState(bill.returnCash||false);
  const [comments,    setComments]     = useState(bill.comments||"");
  const [soaDate,     setSoaDate]      = useState(bill.soaDate||"");
  const [itemSearch,  setItemSearch]   = useState("");
  const [itemDropOpen,setItemDropOpen] = useState(false);
  const [selItem,     setSelItem]      = useState(null);
  const [cpVisible,   setCpVisible]    = useState({});
  const [errMsg,setErrMsg,errTick]=useMsg();
  const qtyInputRef  = useRef(null);
  const rateInputRef = useRef(null);

  const numOnly = e=>{
    if(["Backspace","Delete","Tab","ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key))return;
    if(!/[0-9.]/.test(e.key))e.preventDefault();
  };

  const subTotal = cart.reduce((s,r)=>s+r.amount,0);
  const dv       = parseFloat(discVal)||0;
  const discAmt  = Math.max(0,Math.min(subTotal,discType==="pct"?subTotal*dv/100:dv));
  const extra    = (opts.extraCharges||(bill.extraCharges||0)>0)?amtNum(extraAmt):0;
  const taxNow   = saleTax(cart,discAmt);
  const netTotal = bill.serverSale ? money(Math.max(0,money(subTotal)-money(discAmt))+extra+taxNow.added) : Math.max(0,subTotal-discAmt)+extra;
  const cash     = parseFloat(cashAmt)||0;
  const bank     = splitsTotal(bankSplits);
  const netPaid  = r2(cash+bank);
  const splitEnabled = cash>0&&bank>0;
  const selBankId = bankSplits.find(r=>r.bankId)?.bankId||"";
  const remaining= netTotal-netPaid;

  const filteredItems = itemSearch.trim()==="" ? [] : allItems.filter(i=>
    i.name?.toLowerCase().includes(itemSearch.toLowerCase())||
    i.code?.toLowerCase().includes(itemSearch.toLowerCase()));

  const pickItem = item=>{
    setSelItem(item);setItemSearch(item.name);setItemDropOpen(false);
    if(rateInputRef.current)rateInputRef.current.value=round2(item.salePrice||0);
    if(qtyInputRef.current) qtyInputRef.current.value="";
  };
  const calcAmt = r=>Math.max(0,r.rate*r.qty*(1-(r.disc||0)/100));

  const addToCart = ()=>{
    if(!selItem){setErrMsg("Please select an item.");return;}
    const q=parseFloat(qtyInputRef.current?.value)||0;
    const r=parseFloat(rateInputRef.current?.value)||selItem.salePrice||0;
    if(q<=0){setErrMsg("Quantity must be greater than 0.");return;}
    // Same item already in cart (either pre-filled from the original bill, or added
    // earlier in this edit session) — merge into that row instead of creating a
    // duplicate, exactly like the New Bill module does.
    const existing=cart.findIndex(c=>c.itemId===selItem.id&&!c.dmg);
    if(existing!==-1){
      const row=cart[existing];
      const nq=row.qty+q;
      if(nq>row.stock){
        setErrMsg(`"${row.name}" total quantity (${nq}) exceeds available stock (${row.stock}).`);
        return;
      }
      setCart(prev=>{
        const u=[...prev];
        u[existing]={...u[existing],qty:nq};
        u[existing].amount=calcAmt(u[existing]);
        return u;
      });
    }else{
      const poolStock=fifoAvailable(selItem.id, bill.createdAt);
      if(q>poolStock){
        setErrMsg(`Only ${poolStock} available from the stock lots that existed when this bill was created.`);
        return;
      }
      const row={rowId:genId(),itemId:selItem.id,name:selItem.name,
        stock:poolStock,cp:selItem.purchasePrice||0,disc:0,rate:r,qty:q,amount:0};
      row.amount=calcAmt(row);
      setCart(prev=>[...prev,row]);
    }
    setErrMsg("");
    setSelItem(null);setItemSearch("");
    if(qtyInputRef.current)qtyInputRef.current.value="";
    if(rateInputRef.current)rateInputRef.current.value=0;
  };

  const updateRow=(rowId,field,val)=>{
    setCart(prev=>prev.map(r=>{
      if(r.rowId!==rowId)return r;
      let u={...r,[field]: val===""?"":(parseFloat(val)||0)};
      u.amount=calcAmt(u);
      return u;
    }));
  };

  const filteredCusts = custSearch ? allCusts.filter(c=>
    c.name?.toLowerCase().includes(custSearch.toLowerCase())||
    c.phone?.includes(custSearch)) : [];

  const pickCust = c=>{
    setSelCust(c); setCustSearch(c.name);
    custPhoneRef.current = c.phone||"";
    custAddressRef.current = c.address||"";
    setCustArea(c.area||"");
    setCustDropOpen(false);
  };
  const handleCustInput = val=>{
    setCustSearch(val); setCustDropOpen(true);
    setSelCust(null); // force explicit re-pick from the list — no silent mismatch
  };

  const handlePaid=()=>setCashAmt(String(Math.max(0,r2(netTotal-bank))));

  // all-or-nothing: every cashbook / bank / stock / bill change of this edit is saved together or rolled back together
  // a bill made on the server is changed by the server only
  const serverSave = async()=>{
    if(sending.current) return;
    if(cart.length===0){setErrMsg("Add at least one item.");return;}
    if(!selCust && bill.customerId!=="walk-in"){setErrMsg("Please select a customer from the list.");return;}
    {const se=splitCheck(bankSplits,netTotal); if(se){setErrMsg(se);return;}}
    if(reason.trim().length<3){setErrMsg("Write the reason for this change.");return;}
    if(!openVersion){setErrMsg("The server has not answered yet. Please try again.");return;}
    sending.current=true;
    const r=await updateSale(bill.id,openVersion,reason.trim(),{
      customerId:selCust?.id||"walk-in",customerName:selCust?.name||bill.customerName,phone:custPhoneRef.current,address:custAddressRef.current,area:custArea,
      items:cart.map(x=>({itemId:x.itemId,qty:x.qty,rate:x.rate,disc:x.disc||0,...(x.dmg?{dmg:true}:{})})),
      discType,discVal:dv,extra,cash:money(cash),banks:cleanSplits(bankSplits).map(x=>({bankId:x.bankId,amount:money(x.amount)})),
      returnCash,comments,printSize:bill.printSize||"",date:bill.date,
      ...((soaDateAllowed()?soaDate:bill.soaDate)?{soaDate:soaDateAllowed()?soaDate:bill.soaDate}:{}),
      ...(bill.dueDate?{dueDate:bill.dueDate}:{})});
    sending.current=false;
    if(!r.ok){ setErrMsg(r.error); return; }
    if(r.data.warning) showNotice(r.data.warning);
    playConfirmSound(); onSaved();
  };
  const save = ()=>{ if(bill.serverSale){ serverSave(); return; } try{ dbTxn(()=>saveRaw()); }catch(err){ setErrMsg("Could not save — nothing was changed. "+(err&&err.message||err)); } };
  const saveRaw = ()=>{
    { const ym=methodLockMsg(bill.date); if(ym){ setErrMsg(ym); return; } }
    const __tx=costTxBegin();
    if(cart.length===0){setErrMsg("Add at least one item.");return;}
    if(!isFinite(netTotal)||netTotal>AMT_MAX){setErrMsg("Bill total is too large. The maximum is "+fmtAmt(AMT_MAX)+".");return;}
    {const se=splitCheck(bankSplits,netTotal); if(se){setErrMsg(se);return;}}
    if(!selCust){setErrMsg("Please select a customer from the list.");return;}
    if(opts.creditLimitMode==="block"){   // same rule as a new bill: an edit may not push the customer further over his credit limit
      const rec=(DB.get("customers")||[]).find(c=>c.id===selCust.id); const lim=Number(rec&&rec.creditLimit)||0;
      if(rec && lim>0){
        const before=calcCustomerDisplayBalance(rec.id); const same=rec.id===bill.customerId;
        const after=same?before-(bill.remaining||0)+(remaining||0):before+(remaining||0);
        if(after>lim && after>before+0.005){ setErrMsg(`Credit limit exceeded. Limit ${cur} ${fmtAmt(lim)}, balance after this change ${cur} ${fmtAmt(after)}. Receive more payment or reduce the credit.`); return; }
      }
    }
    { const zq=cart.find(r=>!(r.qty>0)); if(zq){setErrMsg(`"${zq.name}" has an invalid quantity. Please enter a quantity above zero.`);return;}
      const zr=cart.find(r=>!r.rate||r.rate<1); if(zr){setErrMsg(`"${zr.name}" has an invalid Sale Price. Please enter a price of at least 1.`);return;} }

    const overStock = cart.find(r=>r.qty>r.stock);
    if(overStock){
      setErrMsg(`"${overStock.name}" quantity (${overStock.qty}) exceeds available stock (${overStock.stock}). Please correct the quantity before updating.`);
      return;
    }

    [...new Set([...cart.map(r=>r.itemId),...(bill.items||[]).map(i=>i.itemId)])].forEach(id=>fifoEnsureAllocations(id));
    const allBillsDB = DB.get("bills");
    const idx = allBillsDB.findIndex(b=>b.id===bill.id);
    if(idx===-1){setErrMsg("Bill not found.");return;}

    // FIFO lots: keep the lots this bill already holds; extra qty only from lots that existed when the
    // bill was created (and still have live stock); removed qty goes back to the lot it came from.
    const liveBill = allBillsDB[idx];
    { // stock/cost of a closed period cannot change; payments, customer, rate and comments still can
      const sig=l=>(l||[]).map(x=>`${x.itemId}|${!!x.dmg}|${parseFloat(x.qty)||0}`).sort().join(";");
      const lm=costLockMsg(liveBill.date);
      if(lm && sig(liveBill.items)!==sig(cart)){ setErrMsg(lm); return; }
    }
    const retQtyOf = itemId => (DB.get("sale_returns")||[]).filter(x=>x.billId===bill.id)
      .reduce((s,x)=>s+((x.items||[]).filter(i=>i.itemId===itemId).reduce((t,i)=>t+(parseFloat(i.returnQty)||0),0)),0);
    for(const old of (liveBill.items||[])){
      if(!cart.some(r=>r.itemId===old.itemId&&!!r.dmg===!!old.dmg) && retQtyOf(old.itemId)>0){
        setErrMsg(`"${old.name}" cannot be removed — ${retQtyOf(old.itemId)} already returned against this bill.`);return;
      }
    }
    const editPlans={};
    for(const r of cart){
      const oldLine=(liveBill.items||[]).find(i=>i.itemId===r.itemId&&!!i.dmg===!!r.dmg);
      const ret=retQtyOf(r.itemId);
      if(r.qty<ret){ setErrMsg(`"${r.name}" quantity cannot be less than the ${ret} already returned against this bill.`);return; }
      const p=fifoPlan({itemId:r.itemId,qty:r.qty,cutoff:liveBill.createdAt||"",oldAlloc:oldLine?.lots||[],dmg:!!r.dmg});
      if(!p.ok){
        setErrMsg(`"${r.name}" — only ${p.available} available from the stock lots that existed when this bill was created.`);return;
      }
      editPlans[r.rowId]=p;
    }

    { const se=soaDateErr(soaDate,"sale",selCust?.id||bill.customerId,bill.date); if(se){setErrMsg(se);return;} }
    const today = todayS();
    const ref   = `edit-${bill.id}`;
    const origDate = bill.date || today; // preserve the bill's original date — editing must not shift it
    const origCreatedAt = bill.createdAt || new Date().toISOString(); // preserve original time too
    const newCustName = selCust?.name || custSearch.trim() || bill.customerName;

    // ── DIRECT REPLACE: Update stock movements in-place ──
    const allMoves = DB.get("stock_movements") || [];
    const oldMoves = allMoves.filter(m => m.sourceId === bill.id);
    DB.set("stock_movements", allMoves.filter(m => m.sourceId !== bill.id));
    // Undo old stock OUT (add back to inventory)
    const invDB = DB.get("inventory") || [];
    oldMoves.filter(m=>m.type==="out").forEach(m => {
      const i = invDB.findIndex(x => x.id === m.itemId);
      if (i !== -1) invDB[i].stock = (invDB[i].stock||0) + m.qty;
    });
    DB.set("inventory", invDB);
    // Apply new stock OUT
    cart.forEach(r => { if(!r.dmg) saleBillStockOut(r.itemId, r.qty, bill.id, bill.no, origDate, origCreatedAt); });

    // ── DIRECT REPLACE: Update cashbook in-place ─────────
    // Remove old cashbook entries for this bill ref, add new
    const allCash = DB.get("cashbook") || [];
    const cashKept = allCash.filter(e =>
      e.ref !== `sale-${bill.id}` &&   // original new-bill ref
      e.ref !== `edit-${bill.id}` &&   // previous edit ref
      e.ref !== `ret-${bill.id}` &&    // change-return ref
      e.ref !== `ret-edit-${bill.id}`  // edit change-return ref
    );
    // Build new cashbook entry
    const newCashEntries = [];
    if (cash > 0) {
      newCashEntries.push({ id:genId(), type:"in", amount:cash, ref, date:origDate,
        transaction:"Received from Customer",
        detail:`${newCustName} — #${bill.no}${bank>0?" (Cash)":""}`, note:comments, createdAt:origCreatedAt });
    }
    // Change given back to the customer on an overpaid bill: the old entry is removed above, so it must be written again here
    if (returnCash && netPaid > netTotal) {
      newCashEntries.push({ id:genId(), type:"out", amount:r2(netPaid-netTotal), ref:`ret-edit-${bill.id}`, date:origDate,
        transaction:"Cash Return to Customer", detail:`${newCustName} — #${bill.no}`, note:"Change returned", createdAt:origCreatedAt });
    }
    DB.set("cashbook", [...cashKept, ...newCashEntries]);

    // ── DIRECT REPLACE: Update bank entries + balance ────
    const allBankTx = DB.get("bank_transactions") || [];
    // Find old bank entries to reverse their balance impact
    const oldBankEntries = allBankTx.filter(e =>
      e.ref === `sale-${bill.id}` ||
      e.ref === `edit-${bill.id}` ||
      e.ref === `ret-${bill.id}`
    );
    const bankKept = allBankTx.filter(e =>
      e.ref !== `sale-${bill.id}` &&
      e.ref !== `edit-${bill.id}` &&
      e.ref !== `ret-${bill.id}`
    );
    // Reverse old bank balance impacts
    const allBanksDB = DB.get("banks") || [];
    oldBankEntries.forEach(e => {
      const bi = allBanksDB.findIndex(b => b.id === e.bankId);
      if (bi !== -1) allBanksDB[bi].balance = (allBanksDB[bi].balance||0) + (e.type==="in" ? -e.amount : e.amount);
    });
    // Add new bank entry and update balance
    cleanSplits(bankSplits).forEach(r => {
      bankKept.push({ id:genId(), bankId:r.bankId, type:"in", amount:r.amount, ref, date:origDate,
        transaction:"Received from Customer",
        detail:`${newCustName} — #${bill.no} (${(allBanks.find(b=>b.id===r.bankId)||{}).name||"Bank"})`, note:comments, createdAt:origCreatedAt });
      const bi = allBanksDB.findIndex(b => b.id === r.bankId);
      if (bi !== -1) allBanksDB[bi].balance = (allBanksDB[bi].balance||0) + r.amount;
    });
    DB.set("bank_transactions", bankKept);
    DB.set("banks", allBanksDB);

    // ── Save updated bill ────────────────────────────────
    allBillsDB[idx]={
      ...allBillsDB[idx],
      customerId: selCust?.id || bill.customerId,
      customerName: selCust?.name || custSearch.trim() || bill.customerName,
      phone: custPhoneRef.current,
      address: custAddressRef.current,
      area: custArea,
      items: cart.map(r=>({itemId:r.itemId,name:r.name,qty:r.qty,
        rate:r.rate,disc:r.disc,cp:editPlans[r.rowId].cost,lots:editPlans[r.rowId].lots,amount:r.amount,...(r.dmg?{dmg:true}:{})})),
      subTotal,discType,discVal:dv,discAmt,extraCharges:extra,netTotal,
      netPaid,splitEnabled,cashAmt:cash,bankAmt:bank,
      bankId:selBankId,bankSplits:cleanSplits(bankSplits),returnCash,remaining,comments,
      soaDate:(soaDateAllowed()?soaDate:(bill.soaDate||""))||undefined,
      updatedAt:new Date().toISOString(),
    };
    allBillsDB[idx]=withEditLog(bill,allBillsDB[idx],cur);
    DB.set("bills",allBillsDB);
    // Recompute stock fresh from full history now that the edited bill is saved
    // (a sale never changes the item's cost basis, but this keeps stock itself
    // consistent with the same canonical replay used everywhere else).
    { const ids=[...new Set([...cart.map(r=>r.itemId),...(liveBill.items||[]).map(i=>i.itemId)])]; ids.forEach(id=>recomputeItemCost(id));
      const cm=costTxEnd(__tx,ids); if(cm){ setErrMsg(cm); return; } }
    afterSave(()=>{ playConfirmSound(); onSaved(); });
  };

  const inp=(x={})=>({height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,
    padding:"0 8px",fontSize:13,color:"var(--as-text)",background:"#fff",...x});
  const ro=(x={})=>({...inp(x),background:C.slate[50],color:"var(--as-text-2)"});

  const mE=opts.billLayout!=="classic";
  const eCustRec=(DB.get("customers")||[]).find(c=>c.id===(selCust?.id||bill.customerId));   // follows the customer currently picked in this edit, not the one the bill started with
  const eStats=eCustRec?(()=>{
    const bs=(DB.get("bills")||[]).filter(b=>b.type==="sale"&&!b.cancelled&&b.customerId===eCustRec.id).sort((a,b)=>String(a.date).localeCompare(String(b.date)));
    return {first:bs[0]?.date?relativeTime(bs[0].date):"—",last:bs.length&&bs[bs.length-1].date?relativeTime(bs[bs.length-1].date):"—",
      n:bs.length,total:bs.reduce((x,b)=>x+(b.netTotal||0),0),limit:eCustRec.creditLimit||0,bal:calcCustomerDisplayBalance(eCustRec.id)};
  })():null;
  const eInfo=(
    <div style={{background:"#fff",border:"1px solid var(--as-border)",borderRadius:12,padding:"8px 10px",boxShadow:"0 1px 2px rgba(16,24,40,.05)",flex:1}}>
      <div style={{fontSize:12.5,fontWeight:700,color:"#1769e0",marginBottom:2,textTransform:"uppercase",letterSpacing:"0.6px"}}>Customer Info</div>
      <div style={{fontSize:11.5}}>
        {[["First Visit",eStats?eStats.first:"—"],["Last Visit",eStats?eStats.last:"—"],["Total Invoices",eStats?eStats.n:"—"],
          ["Total Sales",eStats?`${cur} ${fmtAmt(eStats.total)}`:"—"],["Credit Limit",eStats&&eStats.limit>0?`${cur} ${fmtAmt(eStats.limit)}`:"—"]].map(([k,v])=>(
          <div key={k} style={{display:"flex",justifyContent:"space-between",padding:"1px 0",borderBottom:`1px solid ${C.slate[50]}`}}>
            <span style={{color:"var(--as-text-2)"}}>{k}</span>
            <span style={{fontWeight:500,color:"var(--as-text)",fontVariantNumeric:"tabular-nums"}}>{v}</span>
          </div>))}
        <div style={{display:"flex",justifyContent:"space-between",padding:"2px 0 0",marginTop:1}}>
          <span style={{fontWeight:600,color:"var(--as-text)"}}>Current Balance</span>
          <span style={{fontWeight:700,fontVariantNumeric:"tabular-nums",color:!eStats?C.slate[400]:eStats.bal<0?C.red[600]:eStats.bal===0?C.green[600]:C.slate[800]}}>
            {!eStats?"—":eStats.bal<0?`-${cur} ${fmtAmt(Math.abs(eStats.bal))}`:`${cur} ${fmtAmt(eStats.bal)}`}
          </span>
        </div>
      </div>
    </div>
  );
  const eLeft=(<>
        {/* LEFT — Search Stock */}
        <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:12}}>
          <div style={{fontSize:13,fontWeight:700,color:C.indigo[600],marginBottom:8,
            textTransform:"uppercase",letterSpacing:"0.5px"}}>Search Stock</div>
          <div style={{position:"relative",marginBottom:8}}>
            <input value={itemSearch}
              onChange={e=>{setItemSearch(e.target.value);setItemDropOpen(true);setSelItem(null);}}
              onBlur={()=>setItemDropOpen(false)}
              placeholder="Search item…" style={inp({width:"100%"})}/>
            {itemDropOpen&&filteredItems.length>0&&(
              <div onMouseDown={e=>e.preventDefault()} style={{position:"absolute",top:34,left:0,right:0,background:"#fff",
                border:`1px solid ${C.slate[200]}`,borderRadius:6,zIndex:500,
                maxHeight:160,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,0.12)"}}>
                {filteredItems.map(i=>(
                  <div key={i.id} onClick={()=>pickItem(i)}
                    style={{padding:"7px 10px",cursor:"pointer",fontSize:13,
                      borderBottom:`1px solid ${C.slate[50]}`}}
                    onMouseEnter={e=>e.currentTarget.style.background=C.indigo[50]}
                    onMouseLeave={e=>e.currentTarget.style.background=""}>
                    <div style={{fontWeight:500}}>{i.name}</div>
                    <div style={{fontSize:12.5,color:"var(--as-text-3)"}}>
                      Stock: {i.stock||0} {i.unit||""} · {cur}{fmtAmt(i.salePrice||0)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:5,marginBottom:5}}>
            <div><div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>Category</div>
              <input readOnly value={selItem?.category||""} style={ro({width:"100%"})}/></div>
            <div><div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>In Stock</div>
              <input readOnly value={selItem?.stock??""} style={ro({width:"100%",textAlign:"right"})}/></div>
          </div>
          <div style={{marginBottom:5}}>
            <div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>Retail Price</div>
            <input readOnly value={selItem?fmtAmt(selItem.salePrice||0):""}
              style={ro({width:"100%",textAlign:"right"})}/>
          </div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:5,marginBottom:8}}>
            <div><div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>Qty</div>
              <input ref={qtyInputRef} defaultValue="" placeholder="0" type="number" min={1} onKeyDown={numOnly}
                style={inp({width:"100%",textAlign:"right",border:`1px solid ${C.indigo[300]}`})}/></div>
            <div><div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>Rate</div>
              <input ref={rateInputRef} defaultValue={0} type="number" onKeyDown={numOnly}
                style={inp({width:"100%",textAlign:"right",border:`1px solid ${C.indigo[300]}`})}/></div>
          </div>
          <button onClick={addToCart}
            style={{width:"100%",height:30,background:C.green[600],color:"#fff",
              border:"none",borderRadius:6,fontSize:13,fontWeight:700,cursor:"pointer"}}>
            🛒 ADD TO CART
          </button>
        </div>

</>);
  const eCust=(<>
          {/* Customer */}
          <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:mE?"8px 12px":10}}>
            <div style={{fontSize:13,fontWeight:700,color:C.indigo[600],marginBottom:8,
              textTransform:"uppercase",letterSpacing:"0.5px"}}>Customer</div>
            <div style={{display:"grid",gridTemplateColumns:"2fr 1fr 2fr 1fr",gap:8}}>
              <div style={{position:"relative"}}>
                <div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>Name</div>
                <input value={custSearch} onChange={e=>handleCustInput(e.target.value)}
                  onBlur={()=>setCustDropOpen(false)}
                  style={inp({width:"100%",color:selCust?C.slate[800]:C.red[600],fontWeight:selCust?400:600})}/>
                {custDropOpen&&filteredCusts.length>0&&(
                  <div onMouseDown={e=>e.preventDefault()} style={{position:"absolute",top:52,left:0,right:0,background:"#fff",
                    border:`1px solid ${C.slate[200]}`,borderRadius:6,zIndex:500,
                    maxHeight:160,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,0.12)"}}>
                    {filteredCusts.map(c=>(
                      <div key={c.id} onClick={()=>pickCust(c)}
                        style={{padding:"7px 10px",cursor:"pointer",fontSize:13,borderBottom:`1px solid ${C.slate[50]}`}}
                        onMouseEnter={e=>e.currentTarget.style.background=C.indigo[50]}
                        onMouseLeave={e=>e.currentTarget.style.background=""}>
                        <div style={{fontWeight:500,color:"var(--as-text)"}}><PName p={c}/></div>
                        <div style={{fontSize:12.5,color:"var(--as-text-3)"}}>{c.phone}</div>
                      </div>
                    ))}
                  </div>
                )}
                {!selCust&&<div style={{fontSize:12,color:C.red[600],marginTop:2}}>⚠ Select a customer from the list</div>}
              </div>
              <div>
                <div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>Phone</div>
                <input defaultValue={custPhoneRef.current}
                  onChange={e=>custPhoneRef.current=e.target.value}
                  onKeyDown={numOnly} style={inp({width:"100%"})}/>
              </div>
              <div>
                <div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>Address</div>
                <input defaultValue={custAddressRef.current}
                  onChange={e=>custAddressRef.current=e.target.value}
                  style={inp({width:"100%"})}/>
              </div>
              <div>
                <div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>Area</div>
                <select value={custArea} onChange={e=>setCustArea(e.target.value)}
                  style={inp({width:"100%"})}>
                  <option value="">—</option>
                  {areas.map(a=><option key={a.id} value={a.area}>{a.area}</option>)}
                </select>
              </div>
            </div>
          </div>

</>);
  const eItem=(<>
          {/* Item Table */}
          <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,overflow:"hidden"}}>
            <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
              <thead>
                <tr style={{background:C.indigo[50]}}>
                  {[["#",false],["Item",false],["CP",true],["Disc%",true],["Rate",true],["Qty",true],["Amount",true],["",false]].map(([h,r],i)=>(
                    <th key={i} style={{padding:"6px 8px",textAlign:r?"right":"left",
                      fontWeight:600,color:C.indigo[700],fontSize:12,
                      borderBottom:`1px solid ${C.indigo[100]}`,
                      textTransform:"uppercase",letterSpacing:"0.3px"}}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {cart.length===0?(
                  <tr><td colSpan={8} style={{padding:"16px",textAlign:"center",color:"var(--as-text-3)",fontSize:13}}>
                    Cart is empty
                  </td></tr>
                ):cart.map((r,i)=>(
                  <tr key={r.rowId} style={{borderBottom:`1px solid ${C.slate[50]}`}}>
                    <td style={{padding:"5px 8px",color:"var(--as-text-3)",fontSize:13}}>{i+1}</td>
                    <td style={{padding:"5px 8px",fontWeight:500,color:"var(--as-text)",
                      maxWidth:100,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                      {r.name}{r.dmg&&<span style={{marginLeft:6,fontSize:11.5,fontWeight:700,color:C.red[600]}}>DMG</span>}
                    </td>
                    <td style={{padding:"5px 8px",textAlign:"right",cursor:"pointer",userSelect:"none"}}
                      onMouseDown={()=>setCpVisible(p=>({...p,[r.rowId]:true}))}
                      onMouseUp={()=>setCpVisible(p=>({...p,[r.rowId]:false}))}
                      onMouseLeave={()=>setCpVisible(p=>({...p,[r.rowId]:false}))}>
                      {cpVisible[r.rowId]
                        ?<span style={{color:C.red[600],fontSize:13}}>{fmtAmt(r.cp)}</span>
                        :<span style={{color:"var(--as-text-3)",letterSpacing:"2px",fontSize:12}}>•••</span>}
                    </td>
                    <td style={{padding:"3px 4px",textAlign:"right"}}>
                      <input value={r.disc} type="number" min={0} max={100} onKeyDown={numOnly}
                        onChange={e=>updateRow(r.rowId,"disc",e.target.value)}
                        style={{width:40,height:22,border:`1px solid ${C.slate[200]}`,
                          borderRadius:4,padding:"0 3px",fontSize:13,textAlign:"right"}}/>
                    </td>
                    <td style={{padding:"3px 4px",textAlign:"right"}}>
                      <input value={r.rate} type="number" min={0} onKeyDown={numOnly}
                        onChange={e=>updateRow(r.rowId,"rate",e.target.value)}
                        style={{width:60,height:22,border:`1px solid ${C.indigo[200]}`,
                          borderRadius:4,padding:"0 3px",fontSize:13,textAlign:"right"}}/>
                    </td>
                    <td style={{padding:"3px 4px",textAlign:"right"}}>
                      <input value={r.qty} type="number" min={1} onKeyDown={numOnly}
                        onChange={e=>updateRow(r.rowId,"qty",e.target.value)}
                        style={{width:45,height:22,border:`1px solid ${C.indigo[200]}`,
                          borderRadius:4,padding:"0 3px",fontSize:13,textAlign:"right"}}/>
                    </td>
                    <td style={{padding:"5px 8px",textAlign:"right",fontWeight:600,
                      color:"var(--as-text)",fontVariantNumeric:"tabular-nums"}}>
                      {fmtAmt(r.amount)}
                    </td>
                    <td style={{padding:"5px 6px"}}>
                      <button onClick={()=>setCart(cart.filter(c=>c.rowId!==r.rowId))}
                        style={{width:18,height:18,borderRadius:4,border:"none",
                          background:"#fef2f2",color:C.red[500],cursor:"pointer",fontSize:12}}>✕</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {bill.serverSale&&(
              <div style={{padding:"8px 10px",borderTop:`1px solid ${C.slate[100]}`}}>
                <input value={reason} onChange={e=>setReason(e.target.value)} placeholder="Reason for this change (required)"
                  style={{width:"100%",height:28,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 7px",fontSize:13}}/>
              </div>)}

            {/* Comments */}
            <div style={{padding:"8px 10px",borderTop:`1px solid ${C.slate[100]}`,background:C.slate[50]}}>
              <textarea value={comments} onChange={e=>setComments(e.target.value)}
                placeholder="Comments / notes…" rows={mE?1:2} maxLength={300}
                style={{width:"100%",border:`1px solid ${C.slate[200]}`,borderRadius:6,
                  padding:"5px 8px",fontSize:13,color:"var(--as-text)",resize:"none",
                  fontFamily:"'Inter',sans-serif"}}/>
            </div>
          </div>

</>);
  const eSum=(<>
          {/* Payment Summary */}
          <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:mE?"8px 12px":"10px 12px"}}>
            <div style={{display:"grid",gridTemplateColumns:mE?"minmax(0,1fr)":"1fr 1fr 1fr",gap:mE?6:12}}>
              {/* Totals */}
              <div>
                <div style={{display:"flex",justifyContent:"space-between",marginBottom:5}}>
                  <span style={{fontSize:13,color:"var(--as-text-2)"}}>Sub Total:</span>
                  <span style={{fontSize:13,fontWeight:600}}>{cur} {fmtAmt(subTotal)}</span>
                </div>
                <div style={{display:"flex",alignItems:"center",gap:6,marginBottom:6}}>
                  <span style={{fontSize:13,color:"var(--as-text-2)"}}>Disc:</span>
                  <div style={{display:"flex",border:`1px solid ${C.slate[200]}`,borderRadius:6,overflow:"hidden"}}>
                    {[["pct","%"],["rs","Rs"]].map(([v,l])=>(
                      <button key={v} onClick={()=>setDiscType(v)}
                        style={{height:20,padding:"0 6px",border:"none",cursor:"pointer",
                          fontSize:12,fontWeight:600,
                          background:discType===v?C.indigo[600]:"#fff",
                          color:discType===v?"#fff":C.slate[500]}}>{l}</button>
                    ))}
                  </div>
                  <input value={discVal} type="number" min={0} onKeyDown={numOnly}
                    onChange={e=>setDiscVal(e.target.value)}
                    style={{width:46,height:22,border:`1px solid ${C.slate[200]}`,
                      borderRadius:6,padding:"0 4px",fontSize:13,textAlign:"right"}}/>
                </div>
                {(opts.extraCharges||(bill.extraCharges||0)>0)&&(
                  <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:6,marginBottom:8}}>
                    <span style={{fontSize:13,color:"var(--as-text-2)"}}>Delivery / Extra:</span>
                    <input value={extraAmt} type="number" min={0} placeholder="0" onKeyDown={numOnly} onChange={e=>setExtraAmt(e.target.value)}
                      style={{width:90,height:22,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 5px",fontSize:13,textAlign:"right"}}/>
                  </div>)}
                {bill.serverSale&&taxNow.tax>0&&(
                  <div style={{display:"flex",justifyContent:"space-between",fontSize:13,color:"var(--as-text-2)",marginBottom:4}}>
                    <span>{taxNow.added>0?"Tax:":"Tax (in price):"}</span><span>{cur} {fmtAmt(taxNow.tax)}</span>
                  </div>)}
                <div style={{display:"flex",justifyContent:"space-between",
                  padding:"5px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                  <span style={{fontSize:13,fontWeight:700,color:"var(--as-text)"}}>Net Total:</span>
                  <span style={{fontSize:13,fontWeight:700,color:C.indigo[600]}}>{cur} {fmtAmt(netTotal)}</span>
                </div>
              </div>

              {/* Payment */}
              <PayFields cashAmt={cashAmt} setCashAmt={setCashAmt} onPaid={handlePaid} splits={bankSplits} setSplits={setBankSplits}
                banks={allBanks} netTotal={netTotal} cur={cur} kind="in" h={mE?26:28}/>

              {/* Net Paid + Remaining */}
              <div>
                <div style={{marginBottom:7}}>
                  <div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>Net Paid Amount</div>
                  <input readOnly value={fmtAmt(netPaid)}
                    style={{width:"100%",height:28,border:`1px solid ${C.slate[200]}`,
                      borderRadius:6,padding:"0 7px",fontSize:13,textAlign:"right",
                      fontWeight:700,background:C.slate[50],color:"var(--as-text)"}}/>
                </div>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8}}>
                  <span style={{fontSize:13,fontWeight:600,color:"var(--as-text-2)"}}>Balance Due:</span>
                  <span style={{fontSize:13,fontWeight:700,fontVariantNumeric:"tabular-nums",
                    color:remaining>0?C.red[600]:remaining<0?"#7c3aed":C.green[600]}}>
                    {remaining<0?`-${cur} ${fmtAmt(Math.abs(remaining))}`:`${cur} ${fmtAmt(Math.abs(remaining))}`}
                  </span>
                </div>
                {remaining<0&&(
                  <label style={{display:"flex",alignItems:"center",gap:4,fontSize:12.5,
                    cursor:"pointer",color:"var(--as-text-2)",marginTop:4}}>
                    <input type="checkbox" checked={returnCash}
                      onChange={e=>setReturnCash(e.target.checked)} style={{width:11,height:11}}/>
                    Return Cash
                  </label>
                )}
              </div>
            </div>
          </div>

</>);
  const eBtn=(<>
          {/* Update Button */}
          <button onClick={save}
            style={{width:"100%",height:40,
              background:"linear-gradient(135deg,#2563eb,#4f46e5)",
              color:"#fff",border:"none",borderRadius:8,fontSize:14,fontWeight:700,
              cursor:"pointer",letterSpacing:"0.5px",
              boxShadow:"0 4px 12px rgba(79,70,229,0.35)"}}>
            {saving?"Saving...":"✓ UPDATE BILL"}
          </button>
</>);
  const eSearchM=(
    <div style={{background:"#fff",border:"1px solid var(--as-border)",borderRadius:12,padding:"8px 10px"}}>
      <div style={{display:"grid",gridTemplateColumns:"minmax(160px,3fr) 76px 100px 80px 100px auto",gap:8,alignItems:"end"}}>
        <div style={{position:"relative"}}><div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>Search item</div>
          <input value={itemSearch}
            onChange={e=>{setItemSearch(e.target.value);setItemDropOpen(true);setSelItem(null);}}
            onBlur={()=>setItemDropOpen(false)}
            placeholder="Search item…" style={inp({width:"100%"})}/>
          {itemDropOpen&&filteredItems.length>0&&(
            <div onMouseDown={e=>e.preventDefault()} style={{position:"absolute",top:52,left:0,right:0,background:"#fff",
              border:`1px solid ${C.slate[200]}`,borderRadius:6,zIndex:500,
              maxHeight:180,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,0.12)"}}>
              {filteredItems.map(i=>(
                <div key={i.id} onClick={()=>pickItem(i)}
                  style={{padding:"7px 10px",cursor:"pointer",fontSize:13,borderBottom:`1px solid ${C.slate[50]}`}}
                  onMouseEnter={e=>e.currentTarget.style.background=C.indigo[50]}
                  onMouseLeave={e=>e.currentTarget.style.background=""}>
                  <div style={{fontWeight:500}}>{i.name}</div>
                  <div style={{fontSize:12.5,color:"var(--as-text-3)"}}>Stock: {i.stock||0} {i.unit||""} · {cur}{fmtAmt(i.salePrice||0)}</div>
                </div>))}
            </div>)}
        </div>
        <div><div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>In Stock</div><input readOnly value={selItem?.stock??""} style={ro({width:"100%",textAlign:"right"})}/></div>
        <div><div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>Retail Price</div><input readOnly value={selItem?fmtAmt(selItem.salePrice||0):""} style={ro({width:"100%",textAlign:"right"})}/></div>
        <div><div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>Qty</div><input ref={qtyInputRef} defaultValue="" placeholder="0" type="number" min={1} onKeyDown={numOnly}
          style={inp({width:"100%",textAlign:"right",border:`1px solid ${C.indigo[300]}`})}/></div>
        <div><div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>Rate</div><input ref={rateInputRef} defaultValue={0} type="number" onKeyDown={numOnly}
          style={inp({width:"100%",textAlign:"right",border:`1px solid ${C.indigo[300]}`})}/></div>
        <button onClick={addToCart} style={{height:32,padding:"0 16px",background:"#1769e0",color:"#fff",border:"none",borderRadius:6,fontSize:13,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap"}}>ADD TO CART</button>
      </div>
    </div>
  );
  return (
    <div className="mod">
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:16}}>
        <button onClick={onClose} style={{height:32,padding:"0 12px",background:"#fff",
          border:`1px solid ${C.slate[200]}`,borderRadius:6,fontSize:13,fontWeight:600,
          color:"var(--as-text)",cursor:"pointer"}}>← Back</button>
        <div style={{fontSize:16.5,fontWeight:700,color:"var(--as-text)"}}>Edit Bill — {bill.no}</div>
        <SoaDate value={soaDate} onChange={setSoaDate} base={bill.date} style={{marginLeft:"auto"}}/>
      </div>

      <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>

      {mE?(
        <div style={{display:"grid",gridTemplateColumns:"minmax(0,7fr) minmax(0,3fr)",gap:"8px 10px",alignItems:"start",maxWidth:1500,margin:"0 auto"}}>
          <div style={{gridColumn:1,gridRow:1,minWidth:0}}>{eCust}</div>
          <div style={{gridColumn:1,gridRow:2,minWidth:0}}>{eSearchM}</div>
          <div style={{gridColumn:2,gridRow:"1 / span 2",display:"flex",alignSelf:"stretch",minWidth:0}}>{eInfo}</div>
          <div style={{gridColumn:1,gridRow:3,display:"flex",flexDirection:"column",gap:8,minWidth:0}}>
            {eItem}
            {eBtn}
          </div>
          <div style={{gridColumn:2,gridRow:3,position:"sticky",top:6,minWidth:0}}>{eSum}</div>
        </div>
      ):(
      <div style={{display:"grid",gridTemplateColumns:"200px 1fr",gap:12}}>
        {eLeft}
        <div style={{display:"flex",flexDirection:"column",gap:10}}>
          {eCust}
          {eItem}
          {eSum}
          {eBtn}
        </div>
      </div>
      )}
    </div>
  );
}
