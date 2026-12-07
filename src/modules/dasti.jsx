// AryanaSoft: module "dasti" (auto-split from the original single file; code unchanged)

import { useEffect, useRef, useState } from "react";
import { qtyNum } from "./bill-common.jsx";
import { PayWarnBox, cancelDayMsg, payBlockMsg } from "./customer-payment.jsx";
import { normPartyName } from "./customers.jsx";
import { daCsv } from "./daily-activities.jsx";
import { DashKpi, dashKpiGrid, rangeFromFor } from "./dashboard.jsx";
import { cashbookEntry, genId, todayS } from "./dates-entries.jsx";
import { DB, byStamp, dastiCancelCore } from "./db.jsx";
import { CancelEntryModal } from "./expenses.jsx";
import { fmtAmt, fmtDate, fmtDateTime } from "./format-utils.jsx";
import { FIFO_CONFLICTS, fifoConflictMsg, fifoPlan, fifoState, recomputeItemCost, stockMovement } from "./inventory-core.jsx";
import { nextSort, sortRows } from "./inventory-ui.jsx";
import { C } from "./layout.jsx";
import { buildReportHTML, openPrintWindow } from "./print.jsx";
import { DateChips, RowActionsMenu, useBackState } from "./shell-widgets.jsx";
import { playConfirmSound } from "./sounds-discounts.jsx";
import { Msg, useMsg } from "./toast.jsx";
import { AmountInWords, Btn, Empty, Modal, PrintBtn, TD, TR, Tbl } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// DASTI MODULE
// ══════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════
// DASTI MODULE — informal give / receive of cash or stock, tracked per party
// Records live in `dasti` (kept in the same shape the costing engine, Financial and EOD already read).
// Extra collections: `dasti_parties`, `cancelled_dasti`. Each record also keeps `returns:[…]` and `partyId`.
// ══════════════════════════════════════════════════════════════
export const DASTI_OPT_DEFAULTS={kpi:true,funds:"warn",dup:"warn",overdue:true,csv:true,printList:true,cancel:true};

const dastiOpts=()=>({...DASTI_OPT_DEFAULTS,...(DB.getObj("company").dastiOpts||{})});

const DASTI_OVERDUE_DAYS=30;

const dastiRemaining=d=>d.kind==="cash"?Math.max(0,(d.amount||0)-(d.returned||0)):Math.max(0,(d.qty||0)-(d.returned||0));

const dastiTypeLabel=d=>`${d.direction==="out"?"We Gave":"We Received"} ${d.kind==="cash"?"Cash":"Stock"}`;

const dastiMoney=(cur,v,neg)=>`${neg?"-":""}${cur} ${fmtAmt(v)}`;

const dastiIsOverdue=d=>{
  if(d.status==="closed"||d.cancelled) return false;
  const t=new Date(d.createdAt||d.date).getTime(); return (Date.now()-t)/86400000>=DASTI_OVERDUE_DAYS;
};

function nextDastiNo(){
  let mx=0; [...(DB.get("dasti")||[]),...(DB.get("cancelled_dasti")||[])].forEach(r=>{ const m=String(r.refNo||"").match(/(\d+)\s*$/); if(m) mx=Math.max(mx,parseInt(m[1],10)); });
  return "DST-"+String(mx+1).padStart(4,"0");
}

// A party is found by name (spaces and case ignored); a new name is added to the Dasti Parties list
function dastiFindOrAddParty(name){
  const nm=String(name||"").trim().replace(/\s+/g," "); if(!nm) return null;
  const list=DB.get("dasti_parties")||[];
  const f=list.find(p=>normPartyName(p.name)===normPartyName(nm)); if(f) return f;
  const p={id:genId(),name:nm,phone:"",createdAt:new Date().toISOString()};
  DB.set("dasti_parties",[...list,p]); return p;
}

// Old records without a partyId get one (runs once when the module opens)
function dastiBackfillParties(){
  const all=DB.get("dasti")||[]; if(!all.some(d=>!d.partyId&&d.party)) return;
  all.forEach(d=>{ if(!d.partyId&&d.party){ const p=dastiFindOrAddParty(d.party); if(p) d.partyId=p.id; } });
  DB.set("dasti",all);
}

const cashInHandNow=()=>(DB.get("cashbook")||[]).reduce((s,e)=>s+(e.type==="in"?e.amount:-e.amount),0);

function dastiCheck({kind,direction,partyName,amt,qty,itemId,po}){
  const out={funds:"",dup:""}; if(!po) return out;
  if(kind==="cash"&&direction==="out"&&amt>0){ const c=cashInHandNow(); if(amt>c) out.funds=`Cash given ${fmtAmt(amt)} is more than the cash in hand (${fmtAmt(Math.max(c,0))}).`; }
  const nm=normPartyName(partyName);
  if(nm&&(kind==="cash"?amt>0:itemId&&qty>0)){
    const t=todayS();
    if((DB.get("dasti")||[]).some(d=>d.date===t&&d.kind===kind&&d.direction===direction&&normPartyName(d.party)===nm&&(kind==="cash"?d.amount===amt:(d.itemId===itemId&&d.qty===qty))))
      out.dup="The same Dasti for this party was already saved today.";
  }
  return out;
}

// Save a new Dasti (cash or stock). Returns an error text, or "" when saved.
function dastiAddCore({direction,kind,partyName,amount,itemId,qty,note}){
  const pn=String(partyName||"").trim().replace(/\s+/g," "); if(!pn) return "Enter the party name.";
  const today=todayS(), id=genId(), refNo=nextDastiNo(), ref=`dasti-${id}`, nowIso=new Date().toISOString();
  if(kind==="cash"){
    const amt=parseFloat(amount)||0; if(amt<=0) return "Enter a valid amount.";
    const party=dastiFindOrAddParty(pn);
    const all=DB.get("dasti")||[];
    all.push({id,refNo,kind:"cash",direction,party:party.name,partyId:party.id,amount:amt,note:String(note||"").trim(),returned:0,returns:[],status:"open",date:today,createdAt:nowIso});
    DB.set("dasti",all);
    cashbookEntry({type:direction==="out"?"out":"in",amount:amt,ref,date:today,transaction:direction==="out"?"Dasti Given (Cash)":"Dasti Received (Cash)",detail:party.name,note:String(note||"").trim()});
    return "";
  }
  const q=qtyNum(qty);
  if(!itemId) return "Please select an item.";
  if(q<=0) return "Quantity must be greater than 0.";
  const item=(DB.get("inventory")||[]).find(i=>i.id===itemId&&i.status!=="inactive");
  if(!item) return "Item not found.";
  if(direction==="out"&&q>(item.stock||0)) return `Only ${item.stock||0} in stock.`;
  let lotExtra={};
  if(direction==="out"){
    const p=fifoPlan({itemId,qty:q,cutoff:nowIso,oldAlloc:[]});
    if(!p.ok) return `Only ${p.available} available in stock lots.`;
    lotExtra={lots:p.lots,unitCost:p.cost};
  } else lotExtra={lotCost:item.cp||item.purchasePrice||0};
  const party=dastiFindOrAddParty(pn);
  const all=DB.get("dasti")||[];
  all.push({id,refNo,kind:"stock",direction,party:party.name,partyId:party.id,itemId,itemName:item.name||"",qty:q,returned:0,returns:[],status:"open",note:String(note||"").trim(),date:today,createdAt:nowIso,...lotExtra});
  DB.set("dasti",all);
  stockMovement({itemId,type:direction==="out"?"out":"in",qty:q,source:"dasti",sourceId:id,sourceNo:refNo,note:`Dasti ${direction==="out"?"Given":"Received"} #${refNo} — ${party.name}`,date:today});
  recomputeItemCost(itemId);
  return "";
}

// Take a return against an open Dasti. Returns error text or "".
function dastiReturnCore(id,{amount,qty,note}){
  const all=DB.get("dasti")||[]; const i=all.findIndex(x=>x.id===id); if(i===-1) return "Dasti entry not found.";
  const d=all[i]; const rem=dastiRemaining(d); const today=todayS(); const retId=genId(); const nowIso=new Date().toISOString();
  const keep=["dasti","cashbook","stock_movements","inventory"]; const snap=Object.fromEntries(keep.map(k=>[k,JSON.stringify(DB.get(k)||[])]));
  try{
    let n;
    if(d.kind==="cash"){
      n=parseFloat(amount)||0;
      if(n<=0) return "Enter a valid amount."; if(n>rem+1e-9) return `Max return: ${fmtAmt(rem)}`;
      cashbookEntry({type:d.direction==="out"?"in":"out",amount:n,ref:`dasti-return-${retId}`,date:today,transaction:d.direction==="out"?"Dasti Return Received":"Dasti Return Given",detail:d.party,note:`Return for #${d.refNo}`});
    } else {
      n=qtyNum(qty);
      if(n<=0) return "Enter the return quantity."; if(n>rem) return `Max return: ${rem}`;
      if(d.direction==="in"){ const L=fifoState(d.itemId).byId["D|"+d.id]; if(L&&n>L.remaining+1e-9) return `Only ${L.remaining} of this received stock is still on hand (the rest was already sold).`; }
      stockMovement({itemId:d.itemId,type:d.direction==="out"?"in":"out",qty:n,source:"dasti_return",sourceId:d.id,sourceNo:d.refNo,note:`Dasti Return #${d.refNo} — ${d.party}`,date:today,extra:{retId}});
    }
    const list=DB.get("dasti")||[]; const k=list.findIndex(x=>x.id===id);
    list[k].returned=(list[k].returned||0)+n;
    list[k].returns=[...(list[k].returns||[]),{id:retId,date:today,createdAt:nowIso,amount:d.kind==="cash"?n:0,qty:d.kind==="stock"?n:0,note:String(note||"").trim()}];
    const tot=d.kind==="cash"?list[k].amount:list[k].qty;
    list[k].status=list[k].returned>=tot?"closed":"open";
    DB.set("dasti",list);
    if(d.kind==="stock"){ recomputeItemCost(d.itemId); const cm=fifoConflictMsg([d.itemId]);
      if(cm){ keep.forEach(k=>DB.set(k,JSON.parse(snap[k]))); delete FIFO_CONFLICTS[d.itemId]; recomputeItemCost(d.itemId); return "This return cannot be saved. "+cm; } }
    return "";
  }catch(e){ console.error("[dastiReturnCore]",e); keep.forEach(k=>DB.set(k,JSON.parse(snap[k]))); return "The return could not be saved, nothing was changed."; }
}

// Cancel a whole Dasti (same day, reason, only when nothing was returned yet)
export function dastiCancelCore0(id,reason){
  const rs=String(reason||"").trim(); if(rs.length<3) return "Please write the reason for cancelling.";
  const d=(DB.get("dasti")||[]).find(x=>x.id===id); if(!d) return "Dasti entry not found.";
  const dm=cancelDayMsg(d.date); if(dm) return dm;
  if((d.returned||0)>0) return "This Dasti already has returns. Cancel its returns first.";
  if(d.kind==="stock"&&d.direction==="in"){ const L=fifoState(d.itemId).byId["D|"+d.id]; if(L&&(L.remaining||0)+1e-9<d.qty) return "Cannot cancel: part of this received stock was already sold."; }
  const keep=["dasti","cancelled_dasti","cashbook","stock_movements","inventory"]; const snap=Object.fromEntries(keep.map(k=>[k,JSON.stringify(DB.get(k)||[])]));
  try{
    if(d.kind==="cash") DB.set("cashbook",(DB.get("cashbook")||[]).filter(e=>e.ref!==`dasti-${d.id}`));
    else{
      const moves=(DB.get("stock_movements")||[]).filter(m=>m.source==="dasti"&&m.sourceId===d.id);
      DB.set("stock_movements",(DB.get("stock_movements")||[]).filter(m=>!(m.source==="dasti"&&m.sourceId===d.id)));
      const inv=DB.get("inventory")||[]; const ii=inv.findIndex(x=>x.id===d.itemId);
      if(ii!==-1){ moves.forEach(m=>{ inv[ii].stock=(inv[ii].stock||0)+(m.type==="out"?m.qty:-m.qty); }); DB.set("inventory",inv); }
    }
    DB.set("dasti",(DB.get("dasti")||[]).filter(x=>x.id!==d.id));
    DB.set("cancelled_dasti",[...(DB.get("cancelled_dasti")||[]),{...d,cancelled:true,cancelReason:rs,cancelledAt:new Date().toISOString(),cancelledBy:byStamp()}]);
    if(d.kind==="stock"){ recomputeItemCost(d.itemId); const cm=fifoConflictMsg([d.itemId]);
      if(cm){ keep.forEach(k=>DB.set(k,JSON.parse(snap[k]))); delete FIFO_CONFLICTS[d.itemId]; recomputeItemCost(d.itemId); return "This Dasti cannot be cancelled. "+cm; } }
    return "";
  }catch(e){ console.error("[dastiCancelCore]",e); keep.forEach(k=>DB.set(k,JSON.parse(snap[k]))); return "Could not cancel, nothing was changed."; }
}

// Cancel one return of a Dasti (same day, reason)
function dastiCancelReturnCore(id,retId,reason){
  const rs=String(reason||"").trim(); if(rs.length<3) return "Please write the reason for cancelling.";
  const d=(DB.get("dasti")||[]).find(x=>x.id===id); if(!d) return "Dasti entry not found.";
  const r=(d.returns||[]).find(x=>x.id===retId); if(!r) return "Return not found.";
  const dm=cancelDayMsg(r.date); if(dm) return dm;
  const n=d.kind==="cash"?r.amount:r.qty;
  if(d.kind==="stock"&&d.direction==="out"){ const it=(DB.get("inventory")||[]).find(x=>x.id===d.itemId); if(it&&(it.stock||0)-n<0) return "Cannot cancel: the returned items were already sold again."; }
  const keep=["dasti","cashbook","stock_movements","inventory"]; const snap=Object.fromEntries(keep.map(k=>[k,JSON.stringify(DB.get(k)||[])]));
  try{
    if(d.kind==="cash") DB.set("cashbook",(DB.get("cashbook")||[]).filter(e=>e.ref!==`dasti-return-${retId}`));
    else{
      const mv=DB.get("stock_movements")||[]; const m=mv.find(x=>x.retId===retId);
      if(m){ DB.set("stock_movements",mv.filter(x=>x!==m)); const inv=DB.get("inventory")||[]; const ii=inv.findIndex(x=>x.id===d.itemId); if(ii!==-1){ inv[ii].stock=(inv[ii].stock||0)+(m.type==="out"?m.qty:-m.qty); DB.set("inventory",inv); } }
    }
    const list=DB.get("dasti")||[]; const k=list.findIndex(x=>x.id===id);
    list[k].returned=Math.max(0,(list[k].returned||0)-n);
    list[k].returns=(list[k].returns||[]).map(x=>x.id===retId?{...x,cancelled:true,cancelReason:rs}:x);
    list[k].status="open"; DB.set("dasti",list);
    if(d.kind==="stock"){ recomputeItemCost(d.itemId); const cm=fifoConflictMsg([d.itemId]);
      if(cm){ keep.forEach(k=>DB.set(k,JSON.parse(snap[k]))); delete FIFO_CONFLICTS[d.itemId]; recomputeItemCost(d.itemId); return "This return cannot be cancelled. "+cm; } }
    return "";
  }catch(e){ console.error("[dastiCancelReturnCore]",e); keep.forEach(k=>DB.set(k,JSON.parse(snap[k]))); return "Could not cancel, nothing was changed."; }
}

// returns shown/used everywhere ignore cancelled ones
const dastiLiveReturns=d=>(d.returns||[]).filter(r=>!r.cancelled);

// Cash and stock position of one party from the open entries
function dastiPartyPos(partyId){
  const all=(DB.get("dasti")||[]).filter(d=>d.partyId===partyId&&d.status!=="closed");
  let cashRecv=0,cashPay=0; const stock={};
  all.forEach(d=>{ const r=dastiRemaining(d);
    if(d.kind==="cash"){ if(d.direction==="out") cashRecv+=r; else cashPay+=r; }
    else { const k=d.itemName||d.itemId; stock[k]=(stock[k]||0)+(d.direction==="out"?r:-r); } });
  return {net:cashRecv-cashPay,stock,open:all.length};
}


export function DastiModule() {
  const [tab, setTab] = useBackState("new"); // "new" | "history" | "parties"
  useEffect(()=>{ try{ dastiBackfillParties(); }catch(e){ console.error(e); } },[]);
  const tabSt = active => ({
    padding:"8px 20px", border:"none", cursor:"pointer",
    fontSize:14, fontWeight:600, borderRadius:"8px 8px 0 0",
    background: active ? "#7c3aed" : "transparent",
    color: active ? "#fff" : C.slate[500],
    transition:"all 0.2s",
  });
  return(
    <div className="mod">
      <div style={{display:"flex",gap:4,borderBottom:`2px solid ${C.slate[200]}`,marginBottom:16}}>
        <button style={tabSt(tab==="new")}     onClick={()=>setTab("new")}>Dasti</button>
        <button style={tabSt(tab==="history")} onClick={()=>setTab("history")}>Dasti History</button>
        <button style={tabSt(tab==="parties")} onClick={()=>setTab("parties")}>Dasti Parties</button>
      </div>
      {tab==="new"     && <NewDastiTab/>}
      {tab==="history" && <DastiHistoryTab/>}
      {tab==="parties" && <DastiPartiesTab/>}
    </div>
  );
}


// ── Table used by the main page (open entries) and by History (all entries) ──
function DastiTable({rows,cur,onReturn,onView,onCancel}){
  const po=dastiOpts();
  const [sortBy,setSortBy]=useState("date"); const [sortDir,setSortDir]=useState("desc");
  const sorted=sortRows(rows,sortBy,sortDir,(d,k)=>k==="ref"?d.refNo:k==="date"?`${d.date}${d.createdAt||""}`:k==="party"?d.party:k==="type"?dastiTypeLabel(d):k==="detail"?(d.kind==="cash"?d.amount:d.qty):k==="rem"?dastiRemaining(d):k==="status"?(d.cancelled?"Cancelled":d.status):"");
  const onSort=k=>{ const n=nextSort(sortBy,sortDir,k); setSortBy(n.by); setSortDir(n.dir); };
  const heads=["Ref No.","Party","Type","Given / Received","Returned","Remaining","Status",""];
  const keys=["ref","party","type","detail","rem",null,"status",null];
  return (
    <Tbl headers={heads} colRight={[3,4,5]} sort={{keys,by:sortBy,dir:sortDir,onSort}}>
      {sorted.map(d=>{
        const neg=d.direction==="in"; const col=neg?C.red[600]:C.green[600];
        const fmt=v=>d.kind==="cash"?dastiMoney(cur,v,neg&&v>0):`${v} ${d.itemName||""}`;
        const total=d.kind==="cash"?d.amount:d.qty; const rem=dastiRemaining(d);
        const acts=[
          {label:"View",onClick:()=>onView(d),bg:C.slate[100],color:"var(--as-text-2)",guard:false},
          ...((!d.cancelled&&po.cancel&&!(d.returned>0)&&!cancelDayMsg(d.date))?[{label:"Cancel",onClick:()=>onCancel(d),bg:"#fef2f2",color:C.red[600]}]:[]),
        ];
        const stTxt=d.cancelled?"Cancelled":d.status==="closed"?"Closed":(d.returned>0?"Partly Returned":"Open");
        return (
          <TR key={d.id} style={d.cancelled?{opacity:.55}:undefined}>
            <TD><div data-pt="dasti-ref" onClick={()=>onView(d)} style={{fontWeight:700,color:C.indigo[600],cursor:"pointer"}}>{d.refNo}</div><div style={{fontSize:12,color:"var(--as-text-3)"}}>{fmtDate(d.date)}</div></TD>
            <TD bold>{d.party}{po.overdue&&dastiIsOverdue(d)&&<span data-pt="dasti-overdue" style={{marginLeft:6,fontSize:11,fontWeight:700,padding:"1px 6px",borderRadius:4,background:"#fef2f2",color:C.red[600]}}>OVERDUE</span>}
              {d.note&&<div title={d.note} style={{fontSize:12,fontWeight:400,color:"var(--as-text-3)",maxWidth:220,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{d.note}</div>}</TD>
            <TD><span style={{fontSize:12.5,fontWeight:600,padding:"2px 8px",borderRadius:4,background:neg?"#fef2f2":"#f0fdf4",color:col}}>{dastiTypeLabel(d)}</span></TD>
            <TD right color={col}>{fmt(total)}</TD>
            <TD right color={C.slate[500]}>{(d.returned||0)>0?fmt(d.returned):"—"}</TD>
            <TD right bold color={col}>{fmt(rem)}</TD>
            <TD><span style={{fontSize:12.5,fontWeight:700,color:d.cancelled?C.red[600]:d.status==="closed"?C.slate[500]:C.amber[600]}}>{stTxt}</span></TD>
            <td style={{padding:"5px 10px",textAlign:"right",whiteSpace:"nowrap"}}>
              {!d.cancelled&&d.status!=="closed"&&<button data-pt="dasti-return" type="button" onClick={()=>onReturn(d)}
                style={{height:28,padding:"0 12px",marginRight:6,borderRadius:6,border:`1px solid ${col}`,background:"#fff",color:col,fontSize:13,fontWeight:700,cursor:"pointer"}}>Return</button>}
              <RowActionsMenu entryDate={d.date} actions={acts}/>
            </td>
          </TR>);
      })}
    </Tbl>);
}


function DastiReturnModal({d,cur,onClose,onDone}){
  const rem=dastiRemaining(d); const [val,setVal]=useState(""); const [note,setNote]=useState(""); const [err,setErr]=useState(""); const busy=useRef(false);
  const go=()=>{
    if(busy.current) return; busy.current=true; setTimeout(()=>{busy.current=false;},700);
    const e=dastiReturnCore(d.id,d.kind==="cash"?{amount:val,note}:{qty:val,note});
    if(e){ busy.current=false; setErr(e); return; } playConfirmSound(); onDone();
  };
  return (
    <Modal title={`Return — ${d.party}`} onClose={onClose} width={440}>
      <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:10,lineHeight:1.5}}>
        {d.direction==="out"?"Party gives back":"We give back"} <b>{d.kind==="cash"?"cash":d.itemName}</b> for #{d.refNo}. Remaining: <b>{d.kind==="cash"?dastiMoney(cur,rem,d.direction==="in"):`${rem} ${d.itemName}`}</b>
      </div>
      <div style={{display:"flex",gap:8,alignItems:"center",marginBottom:8}}>
        <input data-pt="ret-val" type="number" min={0} max={rem} value={val} onChange={e=>{setVal(e.target.value);setErr("");}} placeholder={d.kind==="cash"?"Amount":"Quantity"} autoFocus
          style={{flex:1,height:36,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:14}}/>
        <button data-pt="ret-full" type="button" onClick={()=>{setVal(String(rem));setErr("");}} style={{height:36,padding:"0 14px",borderRadius:6,border:`1px solid ${C.slate[200]}`,background:"#fff",fontWeight:600,cursor:"pointer"}}>Full</button>
      </div>
      {d.kind==="cash"&&<AmountInWords amount={val} cur={cur}/>}
      <input value={note} onChange={e=>setNote(e.target.value)} placeholder="Note (optional)" style={{width:"100%",height:34,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:13,marginTop:8}}/>
      {err&&<div data-pt="ret-err" style={{fontSize:13,color:C.red[600],marginTop:8}}>{err}</div>}
      <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:14}}>
        <Btn variant="ghost" onClick={onClose}>Close</Btn>
        <Btn onClick={go}><span data-pt="ret-go">Confirm Return</span></Btn>
      </div>
    </Modal>);
}


function DastiViewModal({d,cur,onClose,onChanged}){
  const po=dastiOpts(); const [cancelRet,setCancelRet]=useState(null);
  const fmt=v=>d.kind==="cash"?dastiMoney(cur,v,d.direction==="in"&&v>0):`${v} ${d.itemName||""}`;
  const total=d.kind==="cash"?d.amount:d.qty;
  return (
    <Modal title={`Dasti ${d.refNo}`} onClose={onClose} width={540}>
      <div data-pt="dasti-view" style={{display:"flex",flexDirection:"column",gap:12}}>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
          {[["Party",d.party],["Type",dastiTypeLabel(d)],["Date",fmtDateTime(d.date,d.createdAt)],["Given / Received",fmt(total)],["Returned",fmt(d.returned||0)],["Remaining",fmt(dastiRemaining(d))],
            ...(d.note?[["Note",d.note]]:[]),...(d.cancelled?[["Status","Cancelled"],["Cancel Reason",d.cancelReason||"—"]]:[])].map(([l,v])=>(
            <div key={l} style={{background:C.slate[50],borderRadius:6,padding:"8px 12px"}}>
              <div style={{fontSize:12,color:"var(--as-text-3)",marginBottom:2}}>{l}</div><div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{v}</div></div>))}
        </div>
        <div>
          <div style={{fontSize:13,fontWeight:700,color:"var(--as-text-2)",marginBottom:6}}>Returns</div>
          {(d.returns||[]).length===0?<div style={{fontSize:13,color:"var(--as-text-3)"}}>No returns yet.</div>:
            <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}><tbody>
              {(d.returns||[]).map(r=>(
                <tr key={r.id} style={{borderBottom:`1px solid ${C.slate[100]}`,opacity:r.cancelled?.5:1}}>
                  <td style={{padding:"6px 8px"}}>{fmtDateTime(r.date,r.createdAt)}</td>
                  <td style={{padding:"6px 8px",textAlign:"right",fontWeight:600}}>{fmt(d.kind==="cash"?r.amount:r.qty)}</td>
                  <td style={{padding:"6px 8px",textAlign:"right"}}>
                    {r.cancelled?<span style={{color:C.red[600],fontWeight:700,fontSize:12.5}} title={r.cancelReason}>Cancelled</span>
                      :(!d.cancelled&&po.cancel&&!cancelDayMsg(r.date))?<button data-pt="dasti-cancel-return" type="button" onClick={()=>setCancelRet(r)} style={{height:26,padding:"0 10px",borderRadius:6,border:`1px solid ${C.red[600]}`,background:"#fff",color:C.red[600],fontSize:12.5,fontWeight:600,cursor:"pointer"}}>Cancel</button>:null}
                  </td>
                </tr>))}
            </tbody></table>}
        </div>
      </div>
      {cancelRet&&<CancelEntryModal title="Cancel Return" confirmLabel="Cancel Return"
        desc={<>This takes back the return of <b>{fmt(d.kind==="cash"?cancelRet.amount:cancelRet.qty)}</b>. The entry becomes open again.</>}
        onClose={()=>setCancelRet(null)} onSubmit={rs=>dastiCancelReturnCore(d.id,cancelRet.id,rs)} onDone={()=>{setCancelRet(null);onChanged();onClose();}}/>}
    </Modal>);
}


// ── Main page: summary cards, one-step entry form, open entries ──
function NewDastiTab() {
  const cur=DB.getObj("company").currency ?? "Rs."; const po=dastiOpts();
  const [direction,setDirection]=useState("out"); const [kind,setKind]=useState("cash");
  const [party,setParty]=useState(""); const [amount,setAmount]=useState(""); const [itemId,setItemId]=useState(""); const [qty,setQty]=useState("1"); const [note,setNote]=useState("");
  const [errMsg,setErrMsg,errTick]=useMsg(); const busyRef=useRef(false);
  const [,setTick]=useState(0); const bump=()=>setTick(n=>n+1);
  const [filter,setFilter]=useState("all"); const [search,setSearch]=useState("");
  const [retFor,setRetFor]=useState(null); const [viewFor,setViewFor]=useState(null); const [cancelFor,setCancelFor]=useState(null);
  const items=(DB.get("inventory")||[]).filter(i=>i.status!=="inactive");
  const parties=DB.get("dasti_parties")||[];
  const open=(DB.get("dasti")||[]).filter(d=>d.status!=="closed");
  const sumC=dir=>open.filter(d=>d.kind==="cash"&&d.direction===dir).reduce((s,d)=>s+dastiRemaining(d),0);
  const recv=sumC("out"), pay=sumC("in"), net=recv-pay;
  const stockOpen=open.filter(d=>d.kind==="stock").length;
  const chk=dastiCheck({kind,direction,partyName:party,amt:parseFloat(amount)||0,qty:qtyNum(qty),itemId,po});
  const submit=()=>{
    setErrMsg("");
    const bm=payBlockMsg({over:"",funds:chk.funds,dup:chk.dup},po); if(bm){ setErrMsg(bm); return; }
    if(busyRef.current) return; busyRef.current=true; setTimeout(()=>{busyRef.current=false;},700);
    const e=dastiAddCore({direction,kind,partyName:party,amount,itemId,qty,note});
    if(e){ busyRef.current=false; setErrMsg(e); return; }
    playConfirmSound(); setParty(""); setAmount(""); setItemId(""); setQty("1"); setNote(""); bump();
  };
  const fld=(x={})=>({height:36,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:13,color:"var(--as-text)",background:"#fff",width:"100%",...x});
  const lab={fontSize:12.5,color:"var(--as-text-2)",marginBottom:3};
  const seg=(on,col)=>({flex:1,height:38,border:`1.5px solid ${on?col:C.slate[200]}`,background:on?col:"#fff",color:on?"#fff":C.slate[600],fontSize:13,fontWeight:700,cursor:"pointer"});
  const q=search.trim().toLowerCase();
  const rows=open.filter(d=>(filter==="all"||(filter==="recv"?d.direction==="out":d.direction==="in"))&&(!q||String(d.party).toLowerCase().includes(q)||String(d.refNo).toLowerCase().includes(q)||String(d.itemName||"").toLowerCase().includes(q)));
  const chip=on=>({height:30,padding:"0 14px",borderRadius:999,cursor:"pointer",fontSize:13,fontWeight:600,border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[600]});
  const accent=direction==="out"?C.red[600]:C.green[600];
  return (
    <div data-pt="dasti-main">
      {po.kpi&&(
        <div data-pt="dasti-kpis" style={{...dashKpiGrid,marginBottom:14}}>
          <DashKpi label="Cash to Receive" value={dastiMoney(cur,recv)} sub="Given by us, not returned" valueColor={C.green[600]} onClick={()=>setFilter("recv")}/>
          <DashKpi label="Cash to Pay" value={dastiMoney(cur,pay,pay>0)} sub="Taken by us, not returned" valueColor={C.red[600]} onClick={()=>setFilter("pay")}/>
          <DashKpi label="Net Cash" value={dastiMoney(cur,Math.abs(net),net<0)} valueColor={net<0?C.red[600]:"#111827"} sub={net<0?"We owe more than we are owed":"We are owed more than we owe"}/>
          <DashKpi label="Open Entries" value={String(open.length)} sub={`${stockOpen} stock ${stockOpen===1?"entry":"entries"}`} onClick={()=>setFilter("all")}/>
        </div>)}
      <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"14px 16px",marginBottom:16}}>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12,maxWidth:560,marginBottom:12}}>
          <div style={{display:"flex",borderRadius:8,overflow:"hidden"}}>
            <button data-pt="dir-out" type="button" style={{...seg(direction==="out",C.red[600]),borderRadius:"8px 0 0 8px"}} onClick={()=>setDirection("out")}>We Give</button>
            <button data-pt="dir-in" type="button" style={{...seg(direction==="in",C.green[600]),borderRadius:"0 8px 8px 0"}} onClick={()=>setDirection("in")}>We Receive</button>
          </div>
          <div style={{display:"flex",borderRadius:8,overflow:"hidden"}}>
            <button data-pt="kind-cash" type="button" style={{...seg(kind==="cash",C.indigo[600]),borderRadius:"8px 0 0 8px"}} onClick={()=>setKind("cash")}>Cash</button>
            <button data-pt="kind-stock" type="button" style={{...seg(kind==="stock",C.indigo[600]),borderRadius:"0 8px 8px 0"}} onClick={()=>setKind("stock")}>Stock Item</button>
          </div>
        </div>
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(200px,1fr))",gap:12,alignItems:"end"}}>
          <div><div style={lab}>Party (type a name or pick from the list)</div>
            <input data-pt="dasti-party" list="dasti-party-list" value={party} onChange={e=>setParty(e.target.value)} maxLength={60} placeholder="Party name" style={fld()}/>
            <datalist id="dasti-party-list">{parties.map(p=><option key={p.id} value={p.name}/>)}</datalist></div>
          {kind==="cash"?(
            <div><div style={lab}>Amount</div><input data-pt="dasti-amount" type="number" min={0} value={amount} onChange={e=>setAmount(e.target.value)} placeholder="0.00" style={fld()}/></div>
          ):(<>
            <div><div style={lab}>Item</div>
              <select data-pt="dasti-item" value={itemId} onChange={e=>setItemId(e.target.value)} style={fld()}>
                <option value="">— Select Item —</option>{items.map(i=><option key={i.id} value={i.id}>{i.name} (Stock: {i.stock||0})</option>)}</select></div>
            <div><div style={lab}>Quantity</div><input data-pt="dasti-qty" type="number" min={1} value={qty} onChange={e=>setQty(e.target.value)} style={fld()}/></div>
          </>)}
          <div><div style={lab}>Note (optional)</div><input value={note} onChange={e=>setNote(e.target.value)} maxLength={120} placeholder="Optional note" style={fld()}/></div>
          <button data-pt="dasti-submit" type="button" onClick={submit} style={{height:38,borderRadius:6,border:"none",cursor:"pointer",background:accent,color:"#fff",fontSize:14,fontWeight:700}}>
            {direction==="out"?"Save — We Give":"Save — We Receive"}</button>
        </div>
        {kind==="cash"&&<AmountInWords amount={amount} cur={cur}/>}
        <div style={{marginTop:(chk.funds||chk.dup)?10:0}}><PayWarnBox c={{over:"",funds:chk.funds,dup:chk.dup}} po={po}/></div>
        <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>
      </div>
      <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap",marginBottom:10}}>
        <span style={{fontSize:14,fontWeight:700,color:"var(--as-text)",marginRight:6}}>Open Dasti</span>
        {[["all","All"],["recv","To Receive"],["pay","To Pay"]].map(([k,l])=>(<button key={k} data-pt={`dasti-f-${k}`} type="button" onClick={()=>setFilter(k)} style={chip(filter===k)}>{l}</button>))}
        <input data-pt="dasti-search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search party, ref or item…" style={{marginLeft:"auto",height:32,width:240,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:13}}/>
      </div>
      {rows.length===0?<Empty icon="▤" msg="No open Dasti entries."/>:<DastiTable rows={rows} cur={cur} onReturn={setRetFor} onView={setViewFor} onCancel={setCancelFor}/>}
      {retFor&&<DastiReturnModal d={retFor} cur={cur} onClose={()=>setRetFor(null)} onDone={()=>{setRetFor(null);bump();}}/>}
      {viewFor&&<DastiViewModal d={(DB.get("dasti")||[]).find(x=>x.id===viewFor.id)||viewFor} cur={cur} onClose={()=>setViewFor(null)} onChanged={bump}/>}
      {cancelFor&&<CancelEntryModal title={`Cancel ${cancelFor.refNo}`} confirmLabel="Cancel Dasti"
        desc={<>This undoes the {cancelFor.kind==="cash"?"cash":"stock"} entry. It stays in the Dasti History as <b>Cancelled</b> with your reason.</>}
        onClose={()=>setCancelFor(null)} onSubmit={rs=>dastiCancelCore(cancelFor.id,rs)} onDone={()=>{setCancelFor(null);bump();}}/>}
    </div>);
}


// ── History: everything (open, closed, cancelled) with date range ──
function DastiHistoryTab() {
  const cur=DB.getObj("company").currency ?? "Rs."; const po=dastiOpts();
  const [from,setFrom]=useState(()=>rangeFromFor("daily")); const [to,setTo]=useState(todayS());
  const [dir,setDir]=useState("all"); const [showCan,setShowCan]=useState(false); const [search,setSearch]=useState("");
  const [retFor,setRetFor]=useState(null); const [viewFor,setViewFor]=useState(null); const [cancelFor,setCancelFor]=useState(null); const [,setTick]=useState(0); const bump=()=>setTick(n=>n+1);
  const q=search.trim().toLowerCase();
  const ok=d=>(!from||d.date>=from)&&(!to||d.date<=to)&&(dir==="all"||(dir==="recv"?d.direction==="out":d.direction==="in"))&&(!q||String(d.party).toLowerCase().includes(q)||String(d.refNo).toLowerCase().includes(q)||String(d.itemName||"").toLowerCase().includes(q));
  const live=(DB.get("dasti")||[]).filter(ok);
  const rows=[...live,...(showCan?(DB.get("cancelled_dasti")||[]).filter(ok).map(d=>({...d,cancelled:true})):[])];
  const csv=()=>daCsv("dasti.csv",["Ref No.","Date","Party","Type","Item","Given / Received","Returned","Remaining","Status","Note"],
    rows.map(d=>[d.refNo,d.date,d.party,dastiTypeLabel(d),d.itemName||"",`${d.direction==="in"&&d.kind==="cash"?"-":""}${d.kind==="cash"?d.amount:d.qty}`,d.returned||0,dastiRemaining(d),d.cancelled?"Cancelled":d.status==="closed"?"Closed":"Open",d.note||""]));
  const printList=()=>openPrintWindow(buildReportHTML({title:"Dasti Report",fromDate:from,toDate:to,
    columns:[{label:"Ref No."},{label:"Date"},{label:"Party"},{label:"Type"},{label:"Given / Received",align:"right"},{label:"Remaining",align:"right"},{label:"Status"}],
    rows:live.map(d=>{ const neg=d.direction==="in"&&d.kind==="cash"; const f=v=>d.kind==="cash"?dastiMoney(cur,v,neg&&v>0):`${v} ${d.itemName||""}`;
      return [d.refNo,fmtDate(d.date),d.party,dastiTypeLabel(d),f(d.kind==="cash"?d.amount:d.qty),f(dastiRemaining(d)),d.status==="closed"?"Closed":"Open"]; })}),"a4");
  const chip=on=>({height:30,padding:"0 14px",borderRadius:999,cursor:"pointer",fontSize:13,fontWeight:600,border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[600]});
  return (
    <div data-pt="dasti-history">
      <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"10px 14px",marginBottom:12,display:"flex",gap:10,flexWrap:"wrap",alignItems:"center"}}>
        <input data-pt="dasti-hsearch" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search party, ref or item…" style={{height:32,width:230,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:13}}/>
        <input type="date" value={from} onChange={e=>setFrom(e.target.value)} style={{height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 8px",fontSize:13}} aria-label="From date"/>
        <span style={{color:"var(--as-text-3)",fontSize:13}}>to</span>
        <input type="date" value={to} onChange={e=>setTo(e.target.value)} style={{height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 8px",fontSize:13}} aria-label="To date"/>
        <DateChips from={from} to={to} color={C.indigo[600]} onPick={(f,t)=>{setFrom(f);setTo(t);}}/>
        {[["all","All"],["recv","We Gave"],["pay","We Received"]].map(([k,l])=>(<button key={k} type="button" onClick={()=>setDir(k)} style={chip(dir===k)}>{l}</button>))}
        <button data-pt="dasti-show-cancelled" type="button" onClick={()=>setShowCan(v=>!v)} style={chip(showCan)}>Show cancelled</button>
        <div style={{marginLeft:"auto",display:"flex",gap:8,alignItems:"center"}}>
          <span data-pt="dasti-count" style={{fontSize:13,color:"var(--as-text-3)"}}>{rows.length} entr{rows.length===1?"y":"ies"}</span>
          {po.csv&&<button data-pt="dasti-csv" type="button" onClick={csv} style={{...chip(false),borderRadius:6}}>CSV</button>}
          {po.printList&&<PrintBtn onClick={printList}/>}
        </div>
      </div>
      {rows.length===0?<Empty icon="▤" msg="No Dasti entries found."/>:<DastiTable rows={rows} cur={cur} onReturn={setRetFor} onView={setViewFor} onCancel={setCancelFor}/>}
      {retFor&&<DastiReturnModal d={retFor} cur={cur} onClose={()=>setRetFor(null)} onDone={()=>{setRetFor(null);bump();}}/>}
      {viewFor&&<DastiViewModal d={(DB.get("dasti")||[]).find(x=>x.id===viewFor.id)||viewFor} cur={cur} onClose={()=>setViewFor(null)} onChanged={bump}/>}
      {cancelFor&&<CancelEntryModal title={`Cancel ${cancelFor.refNo}`} confirmLabel="Cancel Dasti"
        desc={<>This undoes the {cancelFor.kind==="cash"?"cash":"stock"} entry. It stays in the history as <b>Cancelled</b> with your reason.</>}
        onClose={()=>setCancelFor(null)} onSubmit={rs=>dastiCancelCore(cancelFor.id,rs)} onDone={()=>{setCancelFor(null);bump();}}/>}
    </div>);
}


// ── Parties: list with balance, statement, add / edit / delete ──
function DastiStatementModal({p,cur,onClose}){
  const all=(DB.get("dasti")||[]).filter(d=>d.partyId===p.id);
  const lines=[];
  all.forEach(d=>{
    const cash=d.kind==="cash"; const sg=d.direction==="out"?1:-1;
    lines.push({at:d.createdAt||d.date,date:d.date,ref:d.refNo,text:`${dastiTypeLabel(d)}${cash?"":` — ${d.qty} ${d.itemName||""}`}`,cash,v:cash?sg*d.amount:0});
    (d.returns||[]).filter(r=>!r.cancelled).forEach(r=>lines.push({at:r.createdAt||r.date,date:r.date,ref:d.refNo,text:`Return${cash?"":` — ${r.qty} ${d.itemName||""}`}`,cash,v:cash?-sg*r.amount:0}));
  });
  lines.sort((a,b)=>String(a.at).localeCompare(String(b.at)));
  let run=0; lines.forEach(l=>{ run+=l.v; l.run=run; });
  const pos=dastiPartyPos(p.id); const sm=v=>dastiMoney(cur,Math.abs(v),v<0);
  const print=()=>openPrintWindow(buildReportHTML({title:`Dasti Statement — ${p.name}`,
    columns:[{label:"Date"},{label:"Ref No."},{label:"Detail"},{label:"Cash",align:"right"},{label:"Balance",align:"right"}],
    rows:lines.map(l=>[fmtDate(l.date),l.ref,l.text,l.cash?sm(l.v):"—",l.cash?sm(l.run):"—"]),
    totalRow:[{t:"Net cash (positive = party owes us)",b:true,span:4,al:"right"},{t:sm(pos.net),b:true,al:"right"}]}),"a4");
  return (
    <Modal title={`Statement — ${p.name}`} onClose={onClose} width={680}>
      <div data-pt="dasti-statement">
        <div style={{display:"flex",gap:10,flexWrap:"wrap",marginBottom:10,alignItems:"center"}}>
          <div style={{background:C.slate[50],borderRadius:8,padding:"8px 14px"}}><div style={{fontSize:12,color:"var(--as-text-3)"}}>Net cash</div><div style={{fontSize:16,fontWeight:700,color:pos.net<0?C.red[600]:C.slate[800]}}>{sm(pos.net)}</div></div>
          {Object.entries(pos.stock).filter(([,v])=>v!==0).map(([k,v])=>(<div key={k} style={{background:C.slate[50],borderRadius:8,padding:"8px 14px"}}><div style={{fontSize:12,color:"var(--as-text-3)"}}>{k}</div><div style={{fontSize:16,fontWeight:700,color:v<0?C.red[600]:C.slate[800]}}>{v<0?"-":""}{Math.abs(v)}</div></div>))}
          <div style={{marginLeft:"auto"}}><PrintBtn onClick={print}/></div>
        </div>
        {lines.length===0?<Empty icon="▤" msg="No Dasti entries for this party."/>:
          <Tbl headers={["Date","Ref No.","Detail","Cash","Balance"]} colRight={[3,4]}>
            {lines.map((l,i)=>(<TR key={i}><TD>{fmtDate(l.date)}</TD><TD muted>{l.ref}</TD><TD>{l.text}</TD><TD right color={l.v<0?C.red[600]:undefined}>{l.cash?sm(l.v):"—"}</TD><TD right bold color={l.run<0?C.red[600]:undefined}>{l.cash?sm(l.run):"—"}</TD></TR>))}
          </Tbl>}
        <div style={{fontSize:12.5,color:"var(--as-text-3)",marginTop:8}}>Positive balance = the party owes us. A minus sign means we owe the party.</div>
      </div>
    </Modal>);
}


function DastiPartiesTab(){
  const cur=DB.getObj("company").currency ?? "Rs.";
  const [,setTick]=useState(0); const bump=()=>setTick(n=>n+1);
  const [name,setName]=useState(""); const [phone,setPhone]=useState(""); const [editId,setEditId]=useState(null);
  const [err,setErr,errTick]=useMsg(); const [stmt,setStmt]=useState(null); const [search,setSearch]=useState("");
  const parties=DB.get("dasti_parties")||[]; const q=search.trim().toLowerCase();
  const rows=parties.filter(p=>!q||p.name.toLowerCase().includes(q)||String(p.phone||"").includes(q)).sort((a,b)=>a.name.localeCompare(b.name));
  const hasHistory=id=>[...(DB.get("dasti")||[]),...(DB.get("cancelled_dasti")||[])].some(d=>d.partyId===id);
  const save=()=>{
    const nm=name.trim().replace(/\s+/g," "); if(!nm){ setErr("Enter the party name."); return; }
    if(parties.some(p=>p.id!==editId&&normPartyName(p.name)===normPartyName(nm))){ setErr("This party already exists."); return; }
    if(editId){
      DB.set("dasti_parties",parties.map(p=>p.id===editId?{...p,name:nm,phone:phone.trim()}:p));
      const all=DB.get("dasti")||[]; all.forEach(d=>{ if(d.partyId===editId) d.party=nm; }); DB.set("dasti",all);
      const cn=DB.get("cancelled_dasti")||[]; cn.forEach(d=>{ if(d.partyId===editId) d.party=nm; }); DB.set("cancelled_dasti",cn);
    } else DB.set("dasti_parties",[...parties,{id:genId(),name:nm,phone:phone.trim(),createdAt:new Date().toISOString()}]);
    setName(""); setPhone(""); setEditId(null); setErr(""); bump();
  };
  const fld={height:34,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:13,color:"var(--as-text)",background:"#fff"};
  return (
    <div data-pt="dasti-parties">
      <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"12px 14px",marginBottom:12,display:"flex",gap:10,flexWrap:"wrap",alignItems:"center"}}>
        <input data-pt="dp-name" value={name} onChange={e=>setName(e.target.value)} placeholder="Party name" maxLength={60} style={{...fld,width:220}}/>
        <input data-pt="dp-phone" value={phone} onChange={e=>setPhone(e.target.value.replace(/[^0-9+]/g,""))} placeholder="Phone (optional)" style={{...fld,width:170}}/>
        <span data-pt="dp-save"><Btn onClick={save}>{editId?"Update Party":"+ Add Party"}</Btn></span>
        {editId&&<Btn variant="ghost" onClick={()=>{setEditId(null);setName("");setPhone("");setErr("");}}>Cancel</Btn>}
        <input data-pt="dp-search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search…" style={{...fld,width:180,marginLeft:"auto"}}/>
      </div>
      <Msg text={err} k={errTick} type="error" onClear={()=>setErr("")}/>
      {rows.length===0?<Empty icon="▤" msg="No Dasti parties yet. A party is added when you save a Dasti, or add one here."/>:
        <Tbl headers={["Party","Phone","Net Cash","Stock Open","Open Entries",""]} colRight={[2]}>
          {rows.map(p=>{ const pos=dastiPartyPos(p.id); const st=Object.entries(pos.stock).filter(([,v])=>v!==0);
            const acts=[{label:"Statement",onClick:()=>setStmt(p),bg:C.slate[100],color:"var(--as-text-2)",guard:false},
              {label:"Edit",onClick:()=>{setEditId(p.id);setName(p.name);setPhone(p.phone||"");},bg:C.indigo[50],color:C.indigo[600],guard:false},
              ...(!hasHistory(p.id)?[{label:"Delete",onClick:()=>{DB.set("dasti_parties",parties.filter(x=>x.id!==p.id));bump();},bg:"#fef2f2",color:C.red[600],guard:false}]:[])];
            return (<TR key={p.id}>
              <TD bold><span data-pt="dp-open" onClick={()=>setStmt(p)} style={{color:C.indigo[600],cursor:"pointer"}}>{p.name}</span></TD>
              <TD>{p.phone||"—"}</TD>
              <TD right bold color={pos.net<0?C.red[600]:undefined}>{dastiMoney(cur,Math.abs(pos.net),pos.net<0)}</TD>
              <TD>{st.length?st.map(([k,v])=>`${v<0?"-":""}${Math.abs(v)} ${k}`).join(", "):"—"}</TD>
              <TD>{pos.open}</TD>
              <td style={{padding:"5px 10px",textAlign:"right"}}><RowActionsMenu actions={acts}/></td></TR>); })}
        </Tbl>}
      {stmt&&<DastiStatementModal p={stmt} cur={cur} onClose={()=>setStmt(null)}/>}
    </div>);
}
