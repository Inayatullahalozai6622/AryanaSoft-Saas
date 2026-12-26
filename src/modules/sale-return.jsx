// AryanaSoft: module "sale-return" (auto-split from the original single file; code unchanged)

import { cancelPurchaseReturn, cancelSaleReturn, createSaleReturn, paidLines, returnAmount, updateSaleReturn, useReturnVersion } from "../lib/returnApi.ts";
import { afterSave } from "../lib/sync.ts"; import { useSaving } from "./save-gate.jsx";
import { RotateCcw, SquarePen } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { qtyNum, r2 } from "./bill-common.jsx";
import { cancelDayMsg } from "./customer-payment.jsx";
import { daCsv } from "./daily-activities.jsx";
import { DashKpi, dashKpiGrid, monthStartS, presetTab, rangeFromFor } from "./dashboard.jsx";
import { SoaDate, genId, soaDateAllowed, soaDateErr, soaLogAdd, todayS } from "./dates-entries.jsx";
import { ByCells, ColsMenu, DB, byHeads, byStamp, cancelReturnCore, dbTxn, hidePos, modeOf, useColSet } from "./db.jsx";
import { CancelEntryModal } from "./expenses.jsx";
import { DateTimeCell, fmtAmt, fmtDate, fmtDateTime } from "./format-utils.jsx";
import { FIFO_CONFLICTS, RETURN_REASONS, costLockMsg, costTxBegin, costTxEnd, fifoConflictMsg, recomputeItemCost, stockMovement } from "./inventory-core.jsx";
import { nextSort, sortRows } from "./inventory-ui.jsx";
import { C } from "./layout.jsx";
import { calcCustomerDisplayBalance } from "./ledger.jsx";
import { buildReportHTML, dropIdx, hiddenIdx, openPrintWindow, printReturn } from "./print.jsx";
import { showNotice } from "./settings.jsx";
import { DateChips, RowActionsMenu, useBackState } from "./shell-widgets.jsx";
import { playConfirmSound } from "./sounds-discounts.jsx";
import { Msg, useMsg } from "./toast.jsx";
import { Btn, Empty, Modal, PrintBtn, TD, TR, Tbl } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// SALE RETURN MODULE
// ══════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════
// SALE + PURCHASE RETURN: options, numbering, cancel, search panel, history panel
// ═══════════════════════════════════════════════════════════════
export const RET_OPT_DEFAULTS={recent:true,kpi:true,funds:"warn",csv:true,printList:true,cancel:true,printA4:false};

export const retOpts=()=>({...RET_OPT_DEFAULTS,...(DB.getObj("company").retOpts||{})});

const retKey=k=>k==="sale"?"sale_returns":"purchase_returns";

export const retCancelKey=k=>k==="sale"?"cancelled_sale_returns":"cancelled_purchase_returns";

// Highest number + 1 over saved AND cancelled returns (a cancelled number is never reused); old SR-/PR- numbers count too
export function nextRetNo(kind){
  const pre=kind==="sale"?"SRT-":"PRT-"; let mx=0;
  [...(DB.get(retKey(kind))||[]),...(DB.get(retCancelKey(kind))||[])].forEach(r=>{
    const m=String(r.refNo||"").match(/(\d+)\s*$/); if(m) mx=Math.max(mx,parseInt(m[1],10)); });
  return pre+String(mx+1).padStart(4,"0");
}

// Sale Return pays money out: warn / block when the cash or bank balance cannot cover the refund
function retFundsCheck({cash,bank,bankId,po}){
  if(!po||po.funds==="off") return "";
  const cb=(DB.get("cashbook")||[]).reduce((s,e)=>s+(e.type==="in"?e.amount:-e.amount),0);
  if(cash>0 && cash>cb) return `Cash refund ${fmtAmt(cash)} is more than the cash in hand (${fmtAmt(Math.max(cb,0))}).`;
  if(bank>0 && bankId){
    const b=(DB.get("banks")||[]).find(x=>x.id===bankId);
    const bb=(b?.openingBalance||0)+(DB.get("bank_transactions")||[]).filter(t=>t.bankId===bankId).reduce((s,t)=>s+(t.type==="in"?t.amount:-t.amount),0);
    if(bank>bb) return `Bank refund ${fmtAmt(bank)} is more than the balance of ${b?.name||"the bank"} (${fmtAmt(Math.max(bb,0))}).`;
  }
  return "";
}

// Cancel a return: same day only, reason required. Undoes stock, cash/bank and discount entries and keeps the record as Cancelled.
export function cancelReturnCore0(kind,id,reason){
  const rs=String(reason||"").trim();
  if(rs.length<3) return "Please write the reason for cancelling this return.";
  const key=retKey(kind); const r=(DB.get(key)||[]).find(x=>x.id===id);
  if(!r) return "Return not found.";
  if(r.serverReturn) return "This return can only be cancelled from the Return History.";
  const dm=cancelDayMsg(r.date); if(dm) return dm;
  const isS=kind==="sale";
  const moves=(DB.get("stock_movements")||[]).filter(m=>m.sourceId===r.id && m.type===(isS?"in":"out"));
  if(isS){
    const inv=DB.get("inventory")||[]; const need={};
    moves.forEach(m=>{ need[m.itemId]=(need[m.itemId]||0)+m.qty; });
    for(const [iid,q] of Object.entries(need)){ const it=inv.find(x=>x.id===iid); if(it&&(it.stock||0)-q<0) return `Cannot cancel: ${it.name} from this return was already sold again.`; }
  }
  const keys=[key,retCancelKey(kind),"stock_movements","inventory","cashbook","bank_transactions","banks","discounts"];
  const snap=Object.fromEntries(keys.map(k=>[k,JSON.stringify(DB.get(k)||[])]));
  try{
    const allM=DB.get("stock_movements")||[];
    DB.set("stock_movements",allM.filter(m=>m.sourceId!==r.id));
    const invNow=DB.get("inventory")||[];
    moves.forEach(m=>{ const i=invNow.findIndex(x=>x.id===m.itemId); if(i!==-1) invNow[i].stock=(invNow[i].stock||0)+(isS?-m.qty:m.qty); });
    DB.set("inventory",invNow);
    const ref=`${isS?"sale":"purchase"}-return-${r.id}`;
    DB.set("cashbook",(DB.get("cashbook")||[]).filter(e=>e.ref!==ref));
    DB.set("bank_transactions",(DB.get("bank_transactions")||[]).filter(e=>e.ref!==ref));
    if(!isS && (r.bankRefund||0)>0 && r.bankId){
      const banksDB=DB.get("banks")||[]; const i=banksDB.findIndex(b=>b.id===r.bankId);
      if(i!==-1){ banksDB[i].balance=(banksDB[i].balance||0)-r.bankRefund; DB.set("banks",banksDB); }
    }
    if(!isS) DB.set("discounts",(DB.get("discounts")||[]).filter(e=>!(e.sourceType==="pur_return_discount"&&e.sourceId===r.id)));
    DB.set(key,(DB.get(key)||[]).filter(x=>x.id!==r.id));
    DB.set(retCancelKey(kind),[...(DB.get(retCancelKey(kind))||[]),{...r,cancelled:true,cancelReason:rs,cancelledAt:new Date().toISOString(),cancelledBy:byStamp()}]);
    const rids=[...new Set((r.items||[]).map(it=>it.itemId))]; rids.forEach(iid=>recomputeItemCost(iid));
    { const cm=fifoConflictMsg(rids);
      if(cm){ keys.forEach(k=>DB.set(k,JSON.parse(snap[k]))); rids.forEach(id=>{ delete FIFO_CONFLICTS[id]; recomputeItemCost(id); }); return "This return cannot be cancelled. "+cm; } }
    return "";
  }catch(e){
    console.error("[cancelReturnCore]",e);
    keys.forEach(k=>DB.set(k,JSON.parse(snap[k])));
    return "The return could not be cancelled, nothing was changed.";
  }
}

const retMethodText=r=>[(r.cashRefund||0)>0&&"Cash",(r.bankRefund||0)>0&&"Bank",(r.soaAdjust||0)>0&&"Balance"].filter(Boolean).join(" + ")||"—";


// Full-width search bar + recent bills / matching bills. Click a bill to start its return.
export function ReturnSearchPanel({kind,cur,query,setQuery,onSearch,onPick,errMsg,errTick,setErrMsg}){
  const isS=kind==="sale"; const po=retOpts();
  const [from,setFrom]=useState(()=>monthStartS()); const [to,setTo]=useState(todayS());
  const rets=DB.get(retKey(kind))||[];
  const retQty={}; rets.forEach(r=>(r.items||[]).forEach(it=>{ retQty[r.billId]=(retQty[r.billId]||0)+(it.returnQty||0); }));
  const q=query.trim().toLowerCase();
  let list=(DB.get("bills")||[]).filter(b=>b.type===(isS?"sale":"purchase")&&(!from||b.date>=from)&&(!to||b.date<=to));
  if(q) list=list.filter(b=>String(b.no||"").toLowerCase().includes(q)||String(isS?b.customerName:b.supplierName||"").toLowerCase().includes(q)
      ||(b.items||[]).some(it=>String(it.name||"").toLowerCase().includes(q)));
  list=[...list].sort((a,b)=>String(b.createdAt||b.date).localeCompare(String(a.createdAt||a.date))).slice(0,q?30:10);
  const showList=q||po.recent;
  return (
    <div className="mod" data-pt="ret-search">
      <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"14px 16px",marginBottom:12}}>
        <div style={{display:"flex",gap:10,alignItems:"center",flexWrap:"wrap"}}>
          <input data-pt="ret-q" value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>e.key==="Enter"&&onSearch()} autoFocus
            placeholder={isS?"Search invoice no, customer or item…":"Search bill no, supplier or item…"}
            style={{flex:"1 1 320px",height:42,border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"0 14px",fontSize:14,color:"var(--as-text)",background:"#fff"}}/>
          <Btn onClick={()=>onSearch()} style={{background:"#1769e0",height:42,padding:"0 22px"}}>Search</Btn>
          <DateChips from={from} to={to} color={C.indigo[600]} onPick={(f,t)=>{setFrom(f);setTo(t);}}/>
        </div>
        <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>
      </div>
      {showList&&(
        <div>
          <div style={{fontSize:13,fontWeight:600,color:"var(--as-text-2)",marginBottom:8}}>{q?`${list.length} matching ${list.length===1?"bill":"bills"}`:"Recent bills"}</div>
          {list.length===0
            ? <Empty icon="▤" msg="No bills found for this search and period."/>
            : <Tbl headers={[isS?"Invoice":"Bill No",isS?"Customer":"Supplier","Date","Total","Returned"]} colRight={[3,4]}>
                {list.map(b=>{
                  const tq=(b.items||[]).reduce((s,it)=>s+(it.qty||0),0), rq=retQty[b.id]||0, full=tq>0&&rq>=tq;
                  return (
                    <TR key={b.id} onClick={full?undefined:()=>onPick(b)} style={{cursor:full?"default":"pointer",opacity:full?.55:1}}>
                      <TD bold color={C.indigo[600]}><span data-pt="ret-pick">{b.no}</span></TD>
                      <TD>{(isS?b.customerName:b.supplierName)||"—"}</TD>
                      <TD>{fmtDate(b.date)}</TD>
                      <TD right>{cur} {fmtAmt(b.netTotal||0)}</TD>
                      <TD right color={full?C.red[500]:rq>0?C.amber[600]:C.slate[400]}>{full?"Fully returned":rq>0?`${rq} of ${tq} qty`:"—"}</TD>
                    </TR>);
                })}
              </Tbl>}
        </div>)}
    </div>);
}


function ReturnViewModal({kind,r,cur,onClose}){
  const isS=kind==="sale";
  return (
    <Modal title={`Return — ${r.refNo}`} onClose={onClose} width={560}>
      <div data-pt="ret-view" style={{display:"flex",flexDirection:"column",gap:12}}>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
          {[["Ref No.",r.refNo],[isS?"Invoice":"Bill",`#${String(r.billNo||"").padStart(4,"0")}`],
            [isS?"Customer":"Supplier",(isS?r.customerName:r.supplierName)||"—"],["Date",fmtDateTime(r.date,r.createdAt)],
            ...(r.reason?[["Reason",r.reason]]:[]),...(r.note?[["Comment",r.note]]:[]),
            ...(r.cancelled?[["Status","Cancelled"],["Cancel Reason",r.cancelReason||"—"]]:[])
          ].map(([l,v])=>(
            <div key={l} style={{background:C.slate[50],borderRadius:6,padding:"8px 12px"}}>
              <div style={{fontSize:12,color:"var(--as-text-3)",marginBottom:2}}>{l}</div>
              <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{v}</div>
            </div>))}
        </div>
        <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
          <thead><tr style={{background:C.slate[50]}}>
            {["Item","Rate","Qty","Damaged","Return Price"].map(h=>(<th key={h} style={{padding:"6px 10px",textAlign:h==="Item"?"left":"right",fontWeight:500,color:"var(--as-text-2)",fontSize:12.5,borderBottom:`1px solid ${C.slate[200]}`}}>{h}</th>))}
          </tr></thead>
          <tbody>
            {(r.items||[]).map((it,i)=>(
              <tr key={i} style={{borderBottom:`1px solid ${C.slate[100]}`}}>
                <td style={{padding:"6px 10px",color:"var(--as-text)",fontWeight:500}}>{it.name}</td>
                <td style={{padding:"6px 10px",textAlign:"right",color:"var(--as-text-2)"}}>{cur} {fmtAmt(it.rate)}</td>
                <td style={{padding:"6px 10px",textAlign:"right",fontWeight:600}}>{it.returnQty}</td>
                <td style={{padding:"6px 10px",textAlign:"right",color:"var(--as-text-2)"}}>{(it.dmgLine?it.returnQty:it.dmgQty)||"—"}</td>
                <td style={{padding:"6px 10px",textAlign:"right",color:C.indigo[600],fontWeight:600}}>{cur} {fmtAmt(it.returnPrice)}</td>
              </tr>))}
          </tbody>
        </table>
        <div style={{background:C.slate[50],borderRadius:8,padding:"10px 12px",display:"flex",flexDirection:"column",gap:5}}>
          {[["Sub Total",r.subTotal||0],["Discount",r.totalDisc||0],["Net Refundable",r.netRefundable||0]].map(([l,v])=>(
            <div key={l} style={{display:"flex",justifyContent:"space-between"}}>
              <span style={{fontSize:13,color:"var(--as-text-2)"}}>{l}</span>
              <span style={{fontSize:13,fontWeight:l==="Net Refundable"?700:500,color:l==="Net Refundable"?C.indigo[600]:C.slate[700]}}>{cur} {fmtAmt(v)}</span>
            </div>))}
        </div>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:8}}>
          {[[isS?"Cash Refund":"Cash Received",r.cashRefund||0,C.green[600]],[isS?"Bank Refund":"Bank Received",r.bankRefund||0,C.blue[600]],["Adjusted in Balance",r.soaAdjust||0,C.indigo[600]]].map(([l,v,col])=>(
            <div key={l} style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"8px 12px",textAlign:"center"}}>
              <div style={{fontSize:12,color:"var(--as-text-3)",marginBottom:3}}>{l}</div>
              <div style={{fontSize:14,fontWeight:700,color:col}}>{cur} {fmtAmt(v)}</div>
            </div>))}
        </div>
      </div>
    </Modal>);
}


// History: cards, filters, 8 columns, sort, CSV, print list, cancel
const RET_COLS=[["reason","Reason"],["amt","Refund"],["method","Method"],["status","Status"],["entry","Entry By"],["edit","Last Edit"]];

export function ReturnHistoryPanel({kind,cur,onNew,onEdit}){
  const isS=kind==="sale"; const po=retOpts(); const party=isS?"Customer":"Supplier";
  const retCs=useColSet("ret_hist2_"+kind,["reason","amt","method","status","entry","edit"],["reason","amt","method","status"]); const byOn=modeOf(retCs);
  const [search,setSearch]=useState("");
  const [from,setFrom]=useState(()=>rangeFromFor("daily")); const [to,setTo]=useState(todayS());
  const [showCan,setShowCan]=useState(false);
  const [sortBy,setSortBy]=useState("date"); const [sortDir,setSortDir]=useState("desc");
  const [view,setView]=useBackState(null);
  const [cancelFor,setCancelFor]=useState(null);
  const cancelVersion=useReturnVersion(cancelFor);
  const [,setTick]=useState(0);
  const inRange=r=>(!from||r.date>=from)&&(!to||r.date<=to);
  const q=search.trim().toLowerCase();
  const match=r=>!q||String(r.refNo||"").toLowerCase().includes(q)||String((isS?r.customerName:r.supplierName)||"").toLowerCase().includes(q)||String(r.billNo||"").toLowerCase().includes(q);
  const active=(DB.get(retKey(kind))||[]).filter(r=>inRange(r)&&match(r));
  const canc=showCan?(DB.get(retCancelKey(kind))||[]).filter(r=>inRange(r)&&match(r)).map(r=>({...r,cancelled:true})):[];
  const rows=sortRows([...active,...canc],sortBy,sortDir,(r,k)=>k==="ref"?r.refNo:k==="date"?`${r.date}${r.createdAt||""}`:k==="party"?(isS?r.customerName:r.supplierName):k==="reason"?r.reason:k==="amt"?(r.netRefundable||0):k==="method"?retMethodText(r):k==="status"?(r.cancelled?"Cancelled":"Active"):"");
  const sum=f=>active.reduce((s,r)=>s+(f(r)||0),0);
  const onSort=k=>{ const n=nextSort(sortBy,sortDir,k); setSortBy(n.by); setSortDir(n.dir); };
  const money=v=>`${cur} ${fmtAmt(v)}`;
  const rzC=hiddenIdx(retCs,{reason:[4,5],amt:[6],method:[7],status:[8]});
  const csv=()=>daCsv(`${kind}-returns.csv`,dropIdx(["Ref No.","Date",party,"Invoice","Reason","Comment","Refund","Method","Status"],rzC),
    rows.map(r=>dropIdx([r.refNo,r.date,isS?r.customerName:r.supplierName,r.billNo,r.reason||"",r.note||"",r.netRefundable||0,retMethodText(r),r.cancelled?"Cancelled":"Active"],rzC)));
  const printList=()=>openPrintWindow(buildReportHTML({
    title:isS?"Sale Return History":"Purchase Return History",fromDate:from,toDate:to,hide:hiddenIdx(retCs,{reason:[3],amt:[4],method:[5]}),
    columns:[{label:"Ref No."},{label:"Date"},{label:party},{label:"Reason"},{label:"Refund",align:"right"},{label:"Method"}],
    rows:active.sort((a,b)=>String(a.date).localeCompare(String(b.date))).map(r=>[r.refNo,fmtDate(r.date),(isS?r.customerName:r.supplierName)||"",r.reason||"—",money(r.netRefundable||0),retMethodText(r)]),
    totalRow:[{t:`Total (${active.length} returns)`,b:true,span:4,al:"right"},{t:money(sum(r=>r.netRefundable)),b:true,al:"right"},{t:"",b:true}],
  }),"a4");
  const chip=(on)=>({height:30,padding:"0 12px",borderRadius:999,cursor:"pointer",fontSize:13,fontWeight:600,border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[600]});
  const heads=["Ref No.","Date",party,"Reason","Refund","Method","Status",...byHeads(byOn),""];
  const keys=["ref","date","party","reason","amt","method","status",...byHeads(byOn).map(()=>null),null];
  return (
    <div className="mod" data-pt="ret-history">
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap",marginBottom:10}}>
        <span style={{fontSize:16.5,fontWeight:700,color:"var(--as-text)"}}>{isS?"Sale Return History":"Purchase Return History"}</span>
        <Btn onClick={onNew} variant="primary" size="sm">+ New Return</Btn>
      </div>
      {po.kpi&&(
        <div data-pt="ret-kpis" style={{...dashKpiGrid,marginBottom:12}}>
          <DashKpi label="Returns" value={String(active.length)} sub="In this period"/>
          <DashKpi label="Net Refund" value={money(sum(r=>r.netRefundable))}/>
          <DashKpi label={isS?"Cash Refunded":"Cash Received"} value={money(sum(r=>r.cashRefund))}/>
          <DashKpi label={isS?"Bank Refunded":"Bank Received"} value={money(sum(r=>r.bankRefund))}/>
          <DashKpi label="Adjusted in Balance" value={money(sum(r=>r.soaAdjust))}/>
        </div>)}
      <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"10px 14px",marginBottom:12,display:"flex",gap:10,flexWrap:"wrap",alignItems:"center"}}>
        <input data-pt="ret-hsearch" value={search} onChange={e=>setSearch(e.target.value)} placeholder={`Search ref, ${party.toLowerCase()} or ${isS?"invoice":"bill"}…`}
          style={{height:32,width:240,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:13,color:"var(--as-text)",background:"#fff"}}/>
        <input type="date" value={from} onChange={e=>setFrom(e.target.value)} style={{height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 8px",fontSize:13,color:"var(--as-text)"}} aria-label="From date"/>
        <span style={{color:"var(--as-text-3)",fontSize:13}}>to</span>
        <input type="date" value={to} onChange={e=>setTo(e.target.value)} style={{height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 8px",fontSize:13,color:"var(--as-text)"}} aria-label="To date"/>
        <DateChips from={from} to={to} color={C.indigo[600]} onPick={(f,t)=>{setFrom(f);setTo(t);}}/>
        <button data-pt="ret-show-cancelled" type="button" onClick={()=>setShowCan(v=>!v)} style={chip(showCan)}>Show cancelled</button>
        <div style={{marginLeft:"auto",display:"flex",gap:8,alignItems:"center"}}>
          <span data-pt="ret-count" style={{fontSize:13,color:"var(--as-text-3)"}}>{rows.length} return{rows.length!==1?"s":""}</span>
          {po.csv&&<button data-pt="ret-csv" type="button" onClick={csv} style={{...chip(false),borderRadius:6}}>CSV</button>}
          <ColsMenu cs={retCs} all={RET_COLS}/>
          {po.printList&&<PrintBtn onClick={printList}/>}
        </div>
      </div>
      {rows.length===0
        ? <Empty icon="▤" msg={`No ${isS?"sale":"purchase"} returns found.`}/>
        : <Tbl headers={heads} colRight={[4]} hide={hidePos(retCs,{reason:4,amt:5,method:6,status:7})} sort={{keys,by:sortBy,dir:sortDir,onSort}}>
            {rows.map(r=>{
              const nm=(isS?r.customerName:r.supplierName)||"—";
              const acts=[
                {label:"View",onClick:()=>setView(r),bg:C.slate[100],color:"var(--as-text-2)",guard:false},
                ...(!r.cancelled?[{label:"Edit",onClick:()=>{ const m=costLockMsg(r.date); if(m) showNotice(m); else onEdit(r); },bg:C.indigo[50],color:C.indigo[600]}]:[]),
                {label:"Print",onClick:()=>printReturn(r,kind),bg:"#fff7ed",color:"#ea580c",guard:false},
                ...((!r.cancelled&&po.cancel&&!cancelDayMsg(r.date))?[{label:"Cancel",onClick:()=>setCancelFor(r),bg:"#fef2f2",color:C.red[600]}]:[]),
              ];
              return (
                <TR key={r.id} style={r.cancelled?{opacity:.55}:undefined}>
                  <TD bold color={C.indigo[600]}><span data-pt="ret-ref" onClick={()=>setView(r)} style={{cursor:"pointer"}}>{r.refNo}</span></TD>
                  <TD><DateTimeCell date={r.date} createdAt={r.createdAt}/></TD>
                  <TD><div style={{fontWeight:600,color:"var(--as-text)"}}>{nm}</div><div style={{fontSize:12,color:"var(--as-text-3)"}}>{isS?"Invoice":"Bill"} #{String(r.billNo||"").padStart(4,"0")}</div></TD>
                  <TD><div>{r.reason||"—"}</div>{r.note&&<div title={r.note} style={{fontSize:12,color:"var(--as-text-3)",maxWidth:200,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{r.note}</div>}</TD>
                  <TD right bold color={C.indigo[600]}>{money(r.netRefundable||0)}</TD>
                  <TD><span style={{fontSize:12.5,fontWeight:600,padding:"2px 8px",borderRadius:4,background:C.slate[100],color:"var(--as-text-2)"}}>{retMethodText(r)}</span></TD>
                  <TD>{r.cancelled?<span style={{fontSize:12.5,fontWeight:700,color:C.red[600]}}>Cancelled</span>:<span style={{fontSize:12.5,fontWeight:600,color:C.green[600]}}>Active</span>}</TD>
                  {byOn&&<ByCells by={byOn} rec={r}/>}
                  <td style={{padding:"5px 10px",textAlign:"right"}}><RowActionsMenu entryDate={r.date} actions={acts}/></td>
                </TR>);
            })}
          </Tbl>}
      {view&&<ReturnViewModal kind={kind} r={view} cur={cur} onClose={()=>setView(null)}/>}
      {cancelFor&&<CancelEntryModal title={`Cancel Return ${cancelFor.refNo}`} confirmLabel="Cancel Return"
        desc={<>This undoes the stock and the {isS?"refund":"money received"} of <b>{money(cancelFor.netRefundable||0)}</b>. The return stays in the history as <b>Cancelled</b> with your reason.</>}
        onClose={()=>setCancelFor(null)} onSubmit={async rs=>{
          if(!cancelFor.serverReturn) return cancelReturnCore(kind,cancelFor.id,rs);
          if(!cancelVersion) return "The server has not answered yet. Please try again.";
          const r=await (kind==="purchase"?cancelPurchaseReturn:cancelSaleReturn)(cancelFor.id,cancelVersion,rs); return r.ok?"":r.error;
        }} onDone={()=>{setCancelFor(null);setTick(n=>n+1);}}/>}
    </div>);
}


export function SaleReturnModule() {
  const cur      = DB.getObj("company").currency ?? "Rs.";
  const allBanks = DB.get("banks")||[];
  const [tab, setTab] = useBackState(()=>presetTab("new")); // "new" | "history"
  const [editRet, setEditRet] = useState(null);

  const tabSt = active => ({
    padding:"8px 20px", border:"none", cursor:"pointer",
    fontSize:14, fontWeight:600, borderRadius:"8px 8px 0 0",
    background: active ? "#1769e0" : "transparent",
    color: active ? "#fff" : C.slate[500],
    transition:"all 0.2s",
  });

  return (
    <div className="mod">
      <div style={{display:"flex",gap:4,borderBottom:`2px solid ${C.slate[200]}`,marginBottom:16}}>
        <button style={tabSt(tab==="new")}     onClick={()=>{setTab("new");setEditRet(null);}}>Sale Return</button>
        <button style={tabSt(tab==="history")} onClick={()=>setTab("history")}>Sale Return History</button>
      </div>

      {tab==="history"
        ? (editRet
            ? <SaleReturnForm cur={cur} allBanks={allBanks} prefillRet={editRet}
                onSaved={()=>setEditRet(null)} onHistory={()=>setEditRet(null)}/>
            : <ReturnHistoryPanel kind="sale" cur={cur} onNew={()=>setTab("new")} onEdit={setEditRet}/>)
        : <SaleReturnForm cur={cur} allBanks={allBanks}
            onHistory={()=>setTab("history")}/>
      }
    </div>
  );
}


// ── Sale Return Form (new entry) ──────────────────────────────
function SaleReturnForm({cur, allBanks, onHistory, prefillRet, onSaved}) {
  const [invoiceSearch, setInvoiceSearch] = useState(prefillRet?String(prefillRet.billNo||""):"");
  const [soaDate, setSoaDate] = useState(prefillRet?.soaDate||"");
  const [bill, setBill]     = useState(null);
  const [errMsg,setErrMsg,errTick]=useMsg();
  const busyRef=useRef(false);
  const reqRef=useRef(null);
  const [editReason,setEditReason]=useState("");
  const openVersion=useReturnVersion(prefillRet);
  const saving=useSaving();
  const retPo=retOpts();
  const [printA4,setPrintA4]=useState(()=>retPo.printA4);

  const [returnQtys, setReturnQtys] = useState({});
  const [dmgQtys,  setDmgQtys]  = useState({});
  const [reason,   setReason]   = useState("");
  const [note,     setNote]     = useState("");
  const [discRs,  setDiscRs]  = useState("");
  const [discPct, setDiscPct] = useState("");
  const [cashRefund,  setCashRefund]  = useState("");
  const [bankRefund,  setBankRefund]  = useState("");
  const [selBankId,   setSelBankId]   = useState(allBanks[0]?.id||"");

  // One bill can hold the same item twice (a normal line and a damaged line), so every row is keyed by item + damaged flag
  const lineKey = it => it.itemId+(it.dmg?"~d":"");
  const [rawQ, setRawQ] = useState({});      // what the user is typing right now (so "0." and "0.5" can be typed)
  const discTouched = useRef(false);          // once the user types a deduction by hand, it is never overwritten automatically
  const getAlreadyReturned = (billId, itemId, dmgLine) => {
    const rets = DB.get("sale_returns")||[];
    // exclude current return being edited
    return rets
      .filter(r => r.billId===billId && r.id!==(prefillRet?.id))
      .reduce((s,r)=>{
        const it=(r.items||[]).find(i=>i.itemId===itemId && !!i.dmgLine===!!dmgLine);
        return s+(it?it.returnQty:0);
      },0);
  };

  const extractNum = s => {
    const m = String(s).match(/(\d+)\s*$/);
    return m ? parseInt(m[1],10) : NaN;
  };

  const handleSearch = (override) => {
    setErrMsg(""); setBill(null); setReturnQtys({}); setDmgQtys({}); setRawQ({}); discTouched.current=false; setDiscRs(""); setDiscPct("");
    const q = String(typeof override==="string"?override:invoiceSearch).trim().toUpperCase();
    if(!q){setErrMsg("Enter the invoice number.");return;}
    const bills = DB.get("bills")||[];
    const qNum = extractNum(q);
    const found = bills.find(b=>
      b.type==="sale"&&(
        String(b.no).toUpperCase()===q||
        (!isNaN(qNum) && extractNum(b.no)===qNum)
      )
    );
    if(!found){setErrMsg("Invoice not found.");return;}
    const init={};
    (found.items||[]).forEach(it=>{
      init[lineKey(it)] = prefillRet
        ? ((prefillRet.items||[]).find(i=>i.itemId===it.itemId && !!i.dmgLine===!!it.dmg)?.returnQty||0)
        : 0;
    });
    setReturnQtys(init);
    const initD={};
    (found.items||[]).forEach(it=>{ initD[lineKey(it)]=prefillRet?((prefillRet.items||[]).find(i=>i.itemId===it.itemId && !!i.dmgLine===!!it.dmg)?.dmgQty||0):0; });
    setDmgQtys(initD);
    setBill(found);
    if(prefillRet){
      setReason(prefillRet.reason||""); setNote(prefillRet.note||"");
      setDiscRs(String(prefillRet.discRs||""));
      setDiscPct(String(prefillRet.discPct||""));
      setCashRefund(String(prefillRet.cashRefund||""));
      setBankRefund(String(prefillRet.bankRefund||""));
      setSelBankId(prefillRet.bankId||allBanks[0]?.id||"");
    }
  };

  // Auto-load bill when editing
  useEffect(()=>{
    if(prefillRet && invoiceSearch) handleSearch();
  },[]);

  // 12A: what the customer really paid per unit = line amount after its own discount, then after this bill's overall discount.
  // The refund starts at that figure (as a deduction filled in automatically) instead of the full undiscounted rate.
  const calcAutoDisc = (bl, rqs) => {
    const kf = (bl.subTotal||0)>0 ? Math.max(0,((bl.subTotal||0)-(bl.discAmt||0))/(bl.subTotal||0)) : 1;
    return r2((bl.items||[]).reduce((s,it)=>{
      const q=rqs[lineKey(it)]||0; if(!(q>0)||!(it.qty>0)) return s;
      const paidUnit=((it.amount!=null?it.amount:(it.qty*(it.rate||0)))/it.qty)*kf;
      return s+q*Math.max(0,(it.rate||0)-paidUnit);
    },0));
  };
  useEffect(()=>{
    if(!bill||bill.serverSale||prefillRet||discTouched.current) return;
    const a=calcAutoDisc(bill,returnQtys); setDiscPct(""); setDiscRs(a>0?String(a):"");
  },[bill,returnQtys]);

  if(!bill){
    return <ReturnSearchPanel kind="sale" cur={cur} query={invoiceSearch} setQuery={setInvoiceSearch}
      onSearch={handleSearch} onPick={b=>{setInvoiceSearch(String(b.no));handleSearch(String(b.no));}}
      errMsg={errMsg} errTick={errTick} setErrMsg={setErrMsg}/>;
  }

  const srv        = !!bill.serverSale;
  const billItems  = srv ? paidLines(bill) : (bill.items||[]);
  const customer   = (DB.get("customers")||[]).find(c=>c.id===bill.customerId);
  const soaBal     = calcCustomerDisplayBalance(bill.customerId);
  const alreadyMap = {};
  billItems.forEach(it=>{ alreadyMap[lineKey(it)]=getAlreadyReturned(bill.id,it.itemId,it.dmg); });

  // what returning q of this row is worth (server sales: exactly what the server will refund)
  const lineValue = (it,q)=>{
    if(!srv) return q*(it.rate||0);
    const doneAmount=(DB.get("sale_returns")||[]).filter(x=>x.billId===bill.id && x.id!==prefillRet?.id)
      .reduce((a,x)=>a+(x.items||[]).filter(i=>i.itemId===it.itemId && !!i.dmgLine===!!it.dmg).reduce((b,i)=>b+(i.returnPrice||0),0),0);
    return returnAmount(it,q,alreadyMap[lineKey(it)]||0,doneAmount);
  };
  const subTotal    = r2(billItems.reduce((s,it)=>s+lineValue(it,returnQtys[lineKey(it)]||0),0));

  const discRsNum   = Math.max(0,Number(discRs)||0);
  const discPctNum  = Math.min(100,Math.max(0,Number(discPct)||0));
  const totalDisc   = Math.min(subTotal, discRsNum + subTotal*discPctNum/100);   // a deduction can never exceed the goods returned
  const netRef      = r2(Math.max(0,subTotal-r2(totalDisc)));
  const cashNum     = Number(cashRefund)||0;
  const bankNum     = Number(bankRefund)||0;
  const soaAdj      = netRef-cashNum-bankNum;
  const remBal      = soaBal-soaAdj;
  const fundsMsg    = (!prefillRet && retPo.funds!=="off") ? retFundsCheck({cash:cashNum,bank:bankNum,bankId:selBankId,po:retPo}) : "";

  const setQty=(itemId,val,max)=>{
    let n=qtyNum(val);
    if(n<0)n=0; if(n>max)n=max;
    setReturnQtys(p=>({...p,[itemId]:n}));
    setDmgQtys(p=>({...p,[itemId]:Math.min(p[itemId]||0,n)}));
  };
  const setDmg=(itemId,val,max)=>{
    let n=qtyNum(val);
    if(n<0)n=0; if(n>max)n=max;
    setDmgQtys(p=>({...p,[itemId]:n}));
  };

  // a return of a server sale is saved by the server only
  const serverSave=async()=>{
    if(busyRef.current) return;
    setErrMsg("");
    if(!Object.values(returnQtys).some(q=>q>0)){setErrMsg("Enter the return quantity for at least one item.");return;}
    if(bankNum>0&&!selBankId){setErrMsg("Please select a bank.");return;}
    if(r2(cashNum+bankNum)>netRef){setErrMsg("Cash + Bank cannot exceed the Net Refundable amount.");return;}
    if(bill.customerId==="walk-in" && r2(cashNum+bankNum)<netRef){ if(!bankNum) setCashRefund(String(netRef)); setErrMsg("This was a walk-in sale (no customer account), so the full refund is paid out now. Check the amount and save again."); return; }
    if(!prefillRet && retPo.funds==="block" && fundsMsg){setErrMsg(fundsMsg);return;}
    { const se=soaDateErr(soaDate,"sale",bill.customerId,prefillRet?.date); if(se){setErrMsg(se);return;} }
    if(prefillRet){
      if(editReason.trim().length<3){setErrMsg("Write the reason for this change.");return;}
      if(!openVersion){setErrMsg("The server has not answered yet. Please try again.");return;}
    }
    const soa=soaDateAllowed()?soaDate:(prefillRet?.soaDate||"");
    const data={billId:bill.id,
      items:billItems.filter(it=>(returnQtys[lineKey(it)]||0)>0).map(it=>({itemId:it.itemId,qty:returnQtys[lineKey(it)],
        dmgQty:it.dmg?0:Math.min(returnQtys[lineKey(it)],dmgQtys[lineKey(it)]||0),...(it.dmg?{dmgLine:true}:{})})),
      discRs:r2(discRsNum),discPct:discPctNum,cashRefund:r2(cashNum),bankRefund:r2(bankNum),bankId:bankNum>0?selBankId:null,
      reason,note:note.trim(),...(soa?{soaDate:soa}:{})};
    busyRef.current=true;
    try{
      const key=JSON.stringify(data);
      if(!reqRef.current||reqRef.current.key!==key) reqRef.current={key,id:crypto.randomUUID()};
      const res=prefillRet ? await updateSaleReturn(prefillRet.id,openVersion,editReason.trim(),data)
                           : await createSaleReturn({...data,requestId:reqRef.current.id});
      if(!res.ok){ setErrMsg(res.error); return; }
      reqRef.current=null;
      playConfirmSound();
      if(printA4&&res.data.return) printReturn(res.data.return,"sale");
      setInvoiceSearch(""); setBill(null); setReturnQtys({}); setDmgQtys({}); setRawQ({}); discTouched.current=false; setReason(""); setNote("");
      setDiscRs("");setDiscPct("");setCashRefund("");setBankRefund("");
      if(prefillRet&&onSaved) onSaved();
    }
    catch(e){ setErrMsg("Could not save — nothing was changed. "+(e&&e.message||e)); }
    finally{ busyRef.current=false; }
  };
  const handleFinalize=()=>{ if(bill.serverSale){ serverSave(); return; } try{ dbTxn(()=>handleFinalizeRaw()); }catch(e){ setErrMsg("Could not save — nothing was changed. "+(e&&e.message||e)); } };
  const handleFinalizeRaw=()=>{
    setErrMsg("");
    if(!Object.values(returnQtys).some(q=>q>0)){setErrMsg("Enter the return quantity for at least one item.");return;}
    if(bankNum>0&&!selBankId){setErrMsg("Please select a bank.");return;}
    if(cashNum+bankNum>netRef){setErrMsg("Cash + Bank cannot exceed the Net Refundable amount.");return;}
    // A walk-in sale has no customer account, so there is nowhere to keep a credit — the whole refund must be paid out now
    if(bill.customerId==="walk-in" && r2(cashNum+bankNum)<r2(netRef)){ if(!bankNum) setCashRefund(String(r2(netRef))); setErrMsg("This was a walk-in sale (no customer account), so the full refund is paid out now. The full amount is filled in — press Finalize again, or choose Bank."); return; }
    if(!prefillRet && retPo.funds==="block" && fundsMsg){setErrMsg(fundsMsg);return;}
    if(busyRef.current) return;
    busyRef.current=true; setTimeout(()=>{ busyRef.current=false; },700);

    { const se=soaDateErr(soaDate,"sale",bill.customerId,prefillRet?.date); if(se){setErrMsg(se);return;} }
    const today=todayS();
    const __tx=costTxBegin();
    const retId  = prefillRet?prefillRet.id:genId();
    const refNo  = prefillRet?prefillRet.refNo:nextRetNo("sale");
    const ref    = `sale-return-${retId}`;
    const origDate = prefillRet?.date || today; // preserve the return's original date — editing must not shift it
    const origCreatedAt = prefillRet?.createdAt || new Date().toISOString(); // preserve original time too

    const retItems=billItems.filter(it=>(returnQtys[lineKey(it)]||0)>0).map(it=>({
      itemId:it.itemId, name:it.name, rate:it.rate,
      returnQty:returnQtys[lineKey(it)]||0,
      dmgQty:it.dmg?0:Math.min(returnQtys[lineKey(it)]||0,dmgQtys[lineKey(it)]||0),
      dmgLine:!!it.dmg,
      returnPrice:(returnQtys[lineKey(it)]||0)*(it.rate||0),
    }));

    const retRecord={
      id:retId, refNo, billId:bill.id, billNo:bill.no,
      customerId:bill.customerId, customerName:bill.customerName,
      items:retItems, subTotal, discRs:discRsNum, discPct:discPctNum,
      totalDisc, netRefundable:netRef,
      cashRefund:cashNum, bankRefund:bankNum,
      bankId:bankNum>0?selBankId:null,
      soaAdjust:soaAdj,
      reason:reason, note:note.trim(),
      date:origDate, createdAt:origCreatedAt,
      ...(soaDateAllowed()?(soaDate?{soaDate}:{}):(prefillRet?.soaDate?{soaDate:prefillRet.soaDate}:{})),
      ...(prefillRet&&prefillRet.createdBy?{createdBy:prefillRet.createdBy}:{}),
      ...(prefillRet?{editLog:soaLogAdd(prefillRet,{soaDate:soaDateAllowed()?soaDate:(prefillRet.soaDate||"")})}:{}),
      updatedAt:prefillRet?new Date().toISOString():undefined,
    };

    const rets=DB.get("sale_returns")||[];
    if(prefillRet){
      const idx=rets.findIndex(r=>r.id===prefillRet.id);
      if(idx!==-1) rets[idx]=retRecord; else rets.push(retRecord);
    } else {
      rets.push(retRecord);
    }
    DB.set("sale_returns",rets);

    // Stock: undo old if editing, then re-add fresh — cost basis is fully
    // re-derived by recomputeItemCost() below, so no manual blend/reverse math
    // is needed here anymore (this used to be the trickiest part of the whole
    // costing system — a returned unit needs to go back in at the cost it left
    // at, not today's average — recomputeItemCost() now handles that correctly
    // by reading each sale return's original bill.items[].cp directly).
    if(prefillRet){
      const allM=DB.get("stock_movements")||[];
      const oldRetMoves=allM.filter(m=>m.sourceId===retId&&m.type==="in");
      DB.set("stock_movements",allM.filter(m=>m.sourceId!==retId));
      const invNow=DB.get("inventory")||[];
      oldRetMoves.forEach(m=>{
        const i=invNow.findIndex(x=>x.id===m.itemId);
        if(i!==-1) invNow[i].stock=(invNow[i].stock||0)-m.qty;
      });
      DB.set("inventory",invNow);
    }
    retItems.forEach(it=>{
      const goodQty = it.dmgLine ? 0 : it.returnQty-it.dmgQty;    // damaged units go to the damaged bucket, not to sellable stock
      if(goodQty>0) stockMovement({itemId:it.itemId,type:"in",qty:goodQty,
        source:"sale_return",sourceId:retId,sourceNo:refNo,
        note:`Sale Return #${refNo} — ${bill.customerName}`,date:origDate,createdAt:origCreatedAt});
    });
    // Recompute cost fresh from full history — correct regardless of how many
    // times this return has been edited, or what else has happened to the item.
    { const ids=[...new Set(retItems.map(it=>it.itemId))]; ids.forEach(id=>recomputeItemCost(id));
      const cm=costTxEnd(__tx,ids); if(cm){ busyRef.current=false; setErrMsg(cm); return; } }

    // Cash/Bank direct replace
    const detail=`${bill.customerName} — Return #${refNo} (Inv #${bill.no})`;
    const allC=DB.get("cashbook")||[];
    const allB=DB.get("bank_transactions")||[];
    const keptC=allC.filter(e=>e.ref!==ref);
    const keptB=allB.filter(e=>e.ref!==ref);
    // Bank balance must move together with the bank ledger: first undo what the old saved entries did (edit), then apply the new refund
    const banksNow=DB.get("banks")||[];
    allB.filter(e=>e.ref===ref).forEach(e=>{ const bi=banksNow.findIndex(b=>b.id===e.bankId); if(bi!==-1) banksNow[bi].balance=r2((banksNow[bi].balance||0)+(e.type==="out"?(e.amount||0):-(e.amount||0))); });
    if(cashNum>0) keptC.push({id:genId(),type:"out",amount:cashNum,ref,date:origDate,
      transaction:"Sale Return — Cash Refund",detail,note:`Return #${refNo}`,createdAt:origCreatedAt});
    if(bankNum>0&&selBankId){
      keptB.push({id:genId(),bankId:selBankId,type:"out",amount:bankNum,ref,date:origDate,
        transaction:"Sale Return — Bank Refund",detail,note:`Return #${refNo}`,createdAt:origCreatedAt});
      const bi=banksNow.findIndex(b=>b.id===selBankId); if(bi!==-1) banksNow[bi].balance=r2((banksNow[bi].balance||0)-bankNum);
    }
    DB.set("cashbook",keptC);
    DB.set("bank_transactions",keptB);
    DB.set("banks",banksNow);

    busyRef.current=true; setTimeout(()=>{ busyRef.current=false; },30000);
    afterSave(()=>{
      busyRef.current=false;
      playConfirmSound();
      if(printA4) printReturn(retRecord,"sale");
      setInvoiceSearch("");
      setBill(null);
      setReturnQtys({}); setDmgQtys({}); setRawQ({}); discTouched.current=false; setReason(""); setNote("");
      setDiscRs("");setDiscPct("");setCashRefund("");setBankRefund("");
      if(prefillRet&&onSaved) onSaved();
    });
  };

  const ro =(x={})=>({height:32,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 9px",
    fontSize:13,color:"var(--as-text-2)",background:C.slate[50],width:"100%",...x});
  // Return Qty + Deduction fields — amber highlight (these directly change the refund math)
  const ed =(x={})=>({height:36,border:`1.5px solid ${C.amber[400]||"#fbbf24"}`,borderRadius:6,padding:"0 10px",
    fontSize:14,color:"var(--as-text)",background:"#fff",width:"100%",...x});
  // Standard fields (Cash / Bank amount etc.) — normal app input style, no amber
  const std=(x={})=>({height:36,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",
    fontSize:14,color:"var(--as-text)",background:"#fff",width:"100%",...x});
  const lbl=(x={})=>({fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4,...x});
  const sectionLbl=(label)=>(
    <div style={{fontSize:12.5,fontWeight:600,color:"var(--as-text-3)",textTransform:"uppercase",
      letterSpacing:.6,marginBottom:12}}>{label}</div>
  );

  return(
    <div className="mod" style={{padding:"14px 20px 40px"}}>

      {/* Header */}
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:16}}>
        <span style={{fontSize:22,fontWeight:700,color:"var(--as-text)"}}>Sale Return</span>
        <div style={{display:"flex",gap:8}}>
          <button onClick={()=>{setBill(null);setInvoiceSearch("");setErrMsg("");}}
            style={{display:"flex",alignItems:"center",gap:6,height:36,padding:"0 14px",
              borderRadius:8,border:`1px solid ${C.slate[200]}`,background:"#fff",
              color:"var(--as-text)",fontSize:13,fontWeight:600,cursor:"pointer"}}>
            <RotateCcw size={13}/> New Search
          </button>
          <button onClick={onHistory}
            style={{display:"flex",alignItems:"center",gap:6,height:36,padding:"0 14px",
              borderRadius:8,border:`1px solid ${C.slate[200]}`,background:"#fff",
              color:"var(--as-text)",fontSize:13,fontWeight:600,cursor:"pointer"}}>
            <RotateCcw size={13} style={{transform:"scaleX(-1)"}}/> History
          </button>
        </div>
      </div>

      {/* Search bar */}
      <div style={{display:"flex",gap:10,marginBottom:16}}>
        <input value={invoiceSearch} onChange={e=>setInvoiceSearch(e.target.value)}
          onKeyDown={e=>e.key==="Enter"&&handleSearch()}
          placeholder="Search by invoice number…"
          style={{flex:1,height:44,border:`1px solid ${C.slate[200]}`,borderRadius:8,
            padding:"0 14px",fontSize:14,color:"var(--as-text)",background:"#fff"}}/>
        <button onClick={handleSearch}
          style={{display:"flex",alignItems:"center",gap:7,height:44,padding:"0 22px",
            borderRadius:8,border:"none",background:"#1769e0",color:"#fff",
            fontSize:14,fontWeight:700,cursor:"pointer"}}>
          <SquarePen size={14}/> Search
        </button>
      </div>
      <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>

      {/* Bill info bar */}
      <div style={{background:C.slate[50],border:`1px solid ${C.slate[150]||C.slate[200]}`,
        borderRadius:8,padding:"14px 18px",marginBottom:0}}>
        <div style={{display:"grid",gridTemplateColumns:"repeat(5,1fr)",gap:12}}>
          {[
            ["Invoice No",`#${String(bill.no)}`],
            ["Customer",bill.customerName||"—"],
            ["Phone",customer?.phone||"—"],
            ["Address",customer?.address||"—"],
            ["Bill Date",fmtDate(bill.date)],
          ].map(([l,v])=>(
            <div key={l}>
              <div style={{fontSize:12,fontWeight:600,color:"var(--as-text-3)",textTransform:"uppercase",
                letterSpacing:.5,marginBottom:4}}>{l}</div>
              <div style={{fontSize:14,fontWeight:l==="Invoice No"?700:600,color:"var(--as-text)",
                overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{v}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Items Table */}
      <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderTop:"none",overflow:"hidden",marginBottom:24}}>
        <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
          <thead>
            <tr style={{background:"#fff"}}>
              {["Item Name","Rate","Qty Sent","Amount","Already Returned","Return Qty","Damaged","Return Price"].map((h,i)=>(
                <th key={h} style={{padding:"10px 12px",textAlign:i===0?"left":"right",
                  fontWeight:600,fontSize:12.5,color:"var(--as-text-3)",
                  textTransform:"uppercase",letterSpacing:.5,borderBottom:`1px solid ${C.slate[200]}`}}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {billItems.map((it,idx)=>{
              const lk=lineKey(it);
              const alrRet=alreadyMap[lk]||0;
              const maxQty=Math.max(0,it.qty-alrRet);
              const rq=returnQtys[lk]||0;
              return(
                <tr key={lk} style={{borderBottom:`1px solid ${C.slate[100]}`}}>
                  <td style={{padding:"12px",fontWeight:600,color:"var(--as-text)"}}>{it.name}</td>
                  <td style={{padding:"12px",textAlign:"right",color:"var(--as-text-2)"}}>{cur} {fmtAmt(it.rate)}</td>
                  <td style={{padding:"12px",textAlign:"right",color:"var(--as-text-2)"}}>{it.qty}</td>
                  <td style={{padding:"12px",textAlign:"right",color:"var(--as-text-2)"}}>{cur} {fmtAmt(it.qty*it.rate)}</td>
                  <td style={{padding:"12px",textAlign:"right",color:alrRet>0?C.amber[600]:C.slate[300],fontWeight:alrRet>0?600:400}}>{alrRet>0?alrRet:"—"}</td>
                  <td style={{padding:"10px 12px",textAlign:"right"}}>
                    {maxQty===0
                      ?<span style={{fontSize:13,color:C.red[400],fontWeight:500}}>Fully Returned</span>
                      :<div style={{display:"flex",flexDirection:"column",alignItems:"flex-end",gap:2}}>
                        <input type="number" min={0} max={maxQty}
                          value={rawQ["q"+lk]!==undefined?rawQ["q"+lk]:(rq||"")} onChange={e=>{ const v=e.target.value; setRawQ(p=>({...p,["q"+lk]:v})); setQty(lk,v,maxQty); }}
                          onBlur={()=>setRawQ(p=>{ const n={...p}; delete n["q"+lk]; return n; })}
                          style={{...ed(),width:88,textAlign:"right"}}/>
                        <span style={{fontSize:12,color:"var(--as-text-3)"}}>/ {it.qty}</span>
                      </div>
                    }
                  </td>
                  <td style={{padding:"10px 12px",textAlign:"right"}}>
                    {(maxQty===0||it.dmg)
                      ?<span style={{color:C.slate[300]}}>—</span>
                      :<input type="number" min={0} max={rq} disabled={rq===0}
                          value={rawQ["d"+lk]!==undefined?rawQ["d"+lk]:((dmgQtys[lk]||0)||"")} onChange={e=>{ const v=e.target.value; setRawQ(p=>({...p,["d"+lk]:v})); setDmg(lk,v,rq); }}
                          onBlur={()=>setRawQ(p=>{ const n={...p}; delete n["d"+lk]; return n; })}
                          style={{...ed(),width:72,textAlign:"right",...(rq===0?{opacity:.45}:{})}}/>}
                  </td>
                  <td style={{padding:"12px",textAlign:"right",
                    color:rq>0?C.indigo[600]:C.slate[300],fontWeight:rq>0?700:400}}>
                    {rq>0?`${cur} ${fmtAmt(lineValue(it,rq))}`:`${cur} 0`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {/* Original Bill Summary */}
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",
          padding:"11px 16px",borderTop:`1px solid ${C.slate[100]}`,background:"#fff"}}>
          <span style={{fontSize:13,fontWeight:600,color:"var(--as-text-2)"}}>Original Bill Summary</span>
          <div style={{display:"flex",gap:22,fontSize:13,color:"var(--as-text-2)"}}>
            <span>Discount: <strong style={{color:"var(--as-text)"}}>{cur} {fmtAmt(bill.discAmt||0)}</strong></span>
            <span>Paid: <strong style={{color:"var(--as-text)"}}>{cur} {fmtAmt(bill.netPaid||0)}</strong></span>
            <span>Total Bill: <strong style={{color:"var(--as-text)"}}>{cur} {fmtAmt(bill.netTotal||0)}</strong></span>
          </div>
        </div>
      </div>

      {/* Bottom section — full-width white card; form content right-aligned at 50% */}
      <div style={{width:"100%",background:"#fff",border:`1px solid ${C.slate[200]}`,
        borderRadius:8,padding:"24px 28px"}}>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:28}}>
          <div>
            <div style={lbl()}>Reason</div>
            <select value={reason} onChange={e=>setReason(e.target.value)}
              style={{width:"100%",height:36,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:14,color:"var(--as-text)",background:"#fff",marginBottom:14}}>
              <option value="">—</option>
              {RETURN_REASONS.map(r=><option key={r} value={r}>{r}</option>)}
            </select>
            {prefillRet&&bill.serverSale&&(<>
              <div style={lbl()}>Reason for this change (required)</div>
              <input value={editReason} onChange={e=>setEditReason(e.target.value)} maxLength={120}
                style={{width:"100%",height:32,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:13,marginBottom:10,color:"var(--as-text)"}}/>
            </>)}
            <div style={lbl()}>Comments</div>
            <textarea value={note} onChange={e=>setNote(e.target.value)} rows={3} maxLength={300}
              style={{width:"100%",border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"8px 10px",fontSize:13,
                color:"var(--as-text)",resize:"none",fontFamily:"'Inter',sans-serif"}}
              onFocus={e=>e.target.style.borderColor=C.indigo[500]}
              onBlur={e=>e.target.style.borderColor=C.slate[200]}/>
          </div>
          <div style={{width:"100%"}}>
          {sectionLbl("Deductions")}
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:14,marginBottom:14}}>
            <div>
              <div style={lbl()}>Deduct (Rs.)</div>
              <input type="number" min={0} value={discRs}
                onChange={e=>{discTouched.current=true;setDiscRs(e.target.value);setDiscPct("");}}
                placeholder="0" style={ed()}/>
            </div>
            <div>
              <div style={lbl()}>Deduct (%)</div>
              <input type="number" min={0} max={100} value={discPct}
                onChange={e=>{discTouched.current=true;setDiscPct(e.target.value);setDiscRs("");}}
                placeholder="0" style={ed()}/>
            </div>
          </div>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
            <span style={{fontSize:13,color:"var(--as-text-2)"}}>Sub Total:</span>
            <span style={{fontSize:14,fontWeight:600,color:"var(--as-text)"}}>{cur} {fmtAmt(subTotal)}</span>
          </div>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",
            paddingBottom:20,borderBottom:`1px solid ${C.slate[100]}`,marginBottom:20}}>
            <span style={{fontSize:14,fontWeight:700,color:"var(--as-text)"}}>Net Refundable:</span>
            <span style={{fontSize:19,fontWeight:800,color:C.indigo[600]}}>{cur} {fmtAmt(netRef)}</span>
          </div>

          {sectionLbl("Return Amount")}
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:14,marginBottom:8}}>
            <div>
              <div style={lbl()}>Paid from Cash</div>
              <input type="number" min={0} value={cashRefund}
                onChange={e=>setCashRefund(e.target.value)}
                placeholder="0.00" style={std()}/>
            </div>
            <div>
              <div style={lbl()}>Paid from Bank</div>
              <input type="number" min={0} value={bankRefund}
                onChange={e=>setBankRefund(e.target.value)}
                placeholder="0.00" style={std()}/>
            </div>
          </div>
          {bankNum>0&&(
            <div style={{marginBottom:20}}>
              <div style={lbl({color:C.indigo[600]})}>Select Bank</div>
              <select value={selBankId} onChange={e=>setSelBankId(e.target.value)}
                style={{width:"100%",height:34,border:`1px solid ${C.indigo[300]}`,borderRadius:6,
                  padding:"0 10px",fontSize:13,color:"var(--as-text)",background:"#fff"}}>
                {allBanks.filter(b=>b.status!=="inactive").map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
          )}

          {sectionLbl("Ledger Impact")}
          <div style={{display:"flex",gap:0,marginBottom:20,border:`1px solid ${C.slate[150]||C.slate[200]}`,
            borderRadius:8,overflow:"hidden"}}>
            <div style={{flex:1,padding:"10px 14px",borderRight:`1px solid ${C.slate[150]||C.slate[200]}`}}>
              <div style={lbl()}>Current Balance</div>
              <div style={{fontSize:14,fontWeight:700,color:soaBal>=0?C.red[600]:C.green[600]}}>
                {soaBal>=0?"DR":"CR"} {cur} {fmtAmt(Math.abs(soaBal))}
              </div>
            </div>
            <div style={{flex:1,padding:"10px 14px"}}>
              <div style={lbl()}>New Balance</div>
              <div style={{fontSize:14,fontWeight:700,color:remBal>=0?C.red[600]:C.green[600]}}>
                {remBal>=0?"DR":"CR"} {cur} {fmtAmt(Math.abs(remBal))}
              </div>
            </div>
          </div>

          {fundsMsg&&(
            <div data-pt="ret-warn-funds" style={{marginBottom:10,padding:"8px 12px",borderRadius:6,fontSize:13,lineHeight:1.4,
              background:retPo.funds==="block"?"#fef2f2":"#fffbeb",border:`1px solid ${retPo.funds==="block"?"#fecaca":"#fde68a"}`,color:retPo.funds==="block"?"#b91c1c":"#92400e"}}>
              <b>{retPo.funds==="block"?"Not allowed":"Warning"}:</b> {fundsMsg}</div>)}
          <div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",marginBottom:10}}>
            <label style={{display:"flex",alignItems:"center",gap:8,fontSize:13,color:"var(--as-text)",cursor:"pointer",width:"fit-content"}}>
              <input data-pt="print-a4" type="radio" checked={printA4} onChange={()=>{}} onClick={()=>setPrintA4(v=>!v)}/> Print A4 on save
            </label>
            {soaDateAllowed()&&<><span aria-hidden="true" style={{color:C.slate[300],fontSize:16,lineHeight:1,margin:"0 2px"}}>|</span><SoaDate value={soaDate} onChange={setSoaDate} base={prefillRet?.date}/></>}
          </div>
          <button data-pt="submit" onClick={handleFinalize}
            style={{width:"100%",height:46,borderRadius:8,border:"none",cursor:"pointer",
              background:"#4F46E5",color:"#fff",fontSize:14,fontWeight:700}}>
            {saving?"Saving...":(prefillRet?"Update Return":"Finalize Return")}
          </button>
          <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>
          </div>
        </div>
      </div>
    </div>
  );
}
