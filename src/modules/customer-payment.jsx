// AryanaSoft: module "customer-payment" (auto-split from the original single file; code unchanged)

import { Printer } from "lucide-react";
import { afterSave } from "../lib/sync.ts"; import { useSaving } from "./save-gate.jsx";
import { useEffect, useRef, useState } from "react";
import { r2 } from "./bill-common.jsx";
import { SOA_CARD } from "./customer-soa.jsx";
import { daCsv } from "./daily-activities.jsx";
import { DashGuard, DashKpi, dashKpiGrid, navPreset, rangeFromFor, setNavPreset } from "./dashboard.jsx";
import { SoaDate, bankEntry, cashbookEntry, genId, soaDateAllowed, soaDateErr, soaLogAdd, soaWarnPay, todayS } from "./dates-entries.jsx";
import { ByCells, ByLine, CancelTag, ColsMenu, DB, WasAmt, byHeads, byStamp, cancelPaymentCore, dbTxn, hidePos, modeOf, useColSet } from "./db.jsx";
import { DateTimeCell, PName, fmtAmt, fmtDate, fmtDateTime, timeAgo, wrapText } from "./format-utils.jsx";
import { nextSort, sortRows } from "./inventory-ui.jsx";
import { C } from "./layout.jsx";
import { calcCustomerDisplayBalance } from "./ledger.jsx";
import { yearLockMsg } from "./locks.jsx";
import { buildReportHTML, openPrintWindow, printCompanyHeader, printFooterBlock, printPartyLedger, printTitleBar, rpEsc } from "./print.jsx";
import { DateChips, ErrBox, RowActionsMenu, useBackState } from "./shell-widgets.jsx";
import { discountEntrySync, playConfirmSound } from "./sounds-discounts.jsx";
import { Msg, useMsg } from "./toast.jsx";
import { AmountInWords, Btn, Empty, Modal, PrintBtn, TD, TR, Tbl } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// CUSTOMER PAYMENT MODULE
// ══════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════
// PAYMENTS (Customer + Supplier): options, warnings, cancel, receipt, history
// ═══════════════════════════════════════════════════════════════
export const PAY_OPT_DEFAULTS={overpay:"warn",funds:"warn",dup:"warn",quick:true,ref:true,kpi:true,csv:true,printList:true,cancel:true,sameDay:true,recBal:true,printDefault:"none"};

export const payOpts=()=>({...PAY_OPT_DEFAULTS,...(DB.getObj("company").payOpts||{})});

// Cancel / Reverse is allowed only on the day the entry was made (Settings > Payment Options, applies to every module)
export const cancelDayMsg=date=>{
  { const ym=yearLockMsg(date); if(ym) return ym; }
  if(!payOpts().sameDay) return "";
  return (date && date!==todayS()) ? `This entry is dated ${fmtDate(date)}. Cancel / Reverse is allowed only on the same day. Please create a return or a correcting entry instead.` : "";
};

const payKey=kind=>kind==="customer"?"customer_payments":"supplier_payments";

// Next number = highest existing number + 1 (cancelled numbers are never reused)
export function nextPayNo(kind){
  const pre=kind==="customer"?"PAY-":"SPY-";
  const all=[...(DB.get(payKey(kind))||[]),...(DB.get("cancelled_payments")||[]).filter(p=>(p.kind||"customer")===kind)];
  let mx=0; all.forEach(p=>{ const r=String(p.refNo||""); if(!r.startsWith(pre)) return; const m=/(\d+)$/.exec(r); if(m) mx=Math.max(mx,parseInt(m[1],10)); });
  return pre+String(mx+1).padStart(4,"0");
}

// Warnings for the entry being typed. out = receivable-positive for customers, payable-positive for suppliers.
export function payCheck(o){
  const {kind,mode,method,bankId,amt,ded,out,custOut,partyId,po}=o;
  const cur=DB.getObj("company").currency ?? "Rs."; const f=v=>`${cur} ${fmtAmt(v)}`;
  const r={over:"",funds:"",dup:""};
  if(!(amt>0)) return r;
  if(po.overpay!=="off"){
    if(kind==="customer"){
      if(mode==="receive"){ const a=out-amt-ded; if(a<-0.004) r.over=`This is ${f(-a)} more than the customer owes. The extra will stay as an advance (we will owe the customer).`; }
      else if(out<-0.004){ const a=out+amt; if(a>0.004) r.over=`This is ${f(a)} more than we owe the customer. The customer will owe us this extra.`; }
    } else {
      if(mode==="send"){ const a=out-amt-ded; if(a<-0.004) r.over=`This is ${f(-a)} more than we owe the supplier. The extra will stay as an advance (the supplier will owe us).`; }
      else if(out<-0.004){ const a=out+amt; if(a>0.004) r.over=`This is ${f(a)} more than the supplier owes us. We will owe the supplier this extra.`; }
      if(!r.over && method==="customer" && custOut!==undefined){
        if(mode==="send"){ const ca=custOut-amt; if(ca<-0.004) r.over=`The customer balance would go ${f(-ca)} beyond zero (advance).`; }
        else if(custOut<-0.004){ const ca=custOut+amt; if(ca>0.004) r.over=`The customer balance would go ${f(ca)} beyond zero.`; }
      }
    }
  }
  if(po.funds!=="off" && mode==="send"){
    if(method==="cash"){
      const cb=(DB.get("cashbook")||[]).reduce((s,e)=>s+(e.type==="in"?e.amount:-e.amount),0);
      if(cb<amt-0.004) r.funds=`Cash in hand is ${f(cb)}, which is less than this payment.`;
    } else if(method==="bank" && bankId){
      const b=(DB.get("banks")||[]).find(x=>x.id===bankId);
      if(b && (b.balance||0)<amt-0.004) r.funds=`${b.name} balance is ${f(b.balance||0)}, which is less than this payment.`;
    }
  }
  if(po.dup!=="off" && partyId){
    const t=todayS();
    const hit=(DB.get(payKey(kind))||[]).find(p=>(kind==="customer"?p.customerId:p.supplierId)===partyId && !p.viaSupplier && p.date===t && p.mode===mode && Math.abs((p.grossAmount??p.amount)-amt)<0.005);
    if(hit) r.dup=`A payment of ${f(amt)} for this party was already saved today (${hit.refNo}).`;
  }
  return r;
}

export const payBlockMsg=(c,po)=>(po.overpay==="block"&&c.over)?c.over:(po.funds==="block"&&c.funds)?c.funds:(po.dup==="block"&&c.dup)?c.dup:"";

export function PayWarnBox({c,po}){
  const items=[["over","overpay",c.over],["funds","funds",c.funds],["dup","dup",c.dup]].filter(([,k,m])=>m&&po[k]!=="off");
  if(!items.length) return null;
  return (
    <div style={{gridColumn:"1 / -1",display:"flex",flexDirection:"column",gap:6}}>
      {items.map(([id,k,m])=>{ const blk=po[k]==="block"; return (
        <div key={id} data-pt={"warn-"+id} style={{padding:"8px 12px",borderRadius:6,fontSize:13,lineHeight:1.45,
          background:blk?"#fef2f2":"#fffbeb",border:`1px solid ${blk?"#fecaca":"#fde68a"}`,color:blk?"#B91C1C":"#92400E"}}>
          <b>{blk?"Blocked: ":"Warning: "}</b>{m}
        </div>); })}
    </div>);
}

// Print choice next to Submit: tick A4 or 80mm to print when the payment is saved; tick again to switch off
export function PayPrintRow({value,onChange,extra}){
  const rb=(v,l)=>(
    <label style={{display:"inline-flex",alignItems:"center",gap:5,cursor:"pointer",fontSize:13,color:"var(--as-text-2)"}}>
      <input type="radio" data-pt={"print-"+v} checked={value===v} readOnly onClick={()=>onChange(value===v?"none":v)}
        style={{width:14,height:14,cursor:"pointer",accentColor:"#1769e0",margin:0}}/>{l}
    </label>);
  return (
    <div style={{display:"flex",alignItems:"center",gap:14,marginTop:14}}>
      <span style={{display:"inline-flex",alignItems:"center",gap:6,fontSize:13,fontWeight:600,color:"var(--as-text-2)"}}>
        <Printer size={15} strokeWidth={1.8} color={C.slate[500]}/>Print on submit</span>
      {rb("a4","A4")}{rb("80","80mm")}
      {extra&&soaDateAllowed()&&<><span aria-hidden="true" style={{color:C.slate[300],fontSize:16,lineHeight:1,margin:"0 2px"}}>|</span>{extra}</>}
    </div>);
}

// Money back to the way it was: cash/bank entries removed, bank balance corrected, discount entry removed, record moved to cancelled_payments
export function cancelPaymentCore0(kind,payId,reason){
  const rs=String(reason||"").trim();
  if(rs.length<3) return "Please write the reason for cancelling this payment.";
  const key=payKey(kind);
  const all=DB.get(key)||[]; const pay=all.find(p=>p.id===payId);
  if(!pay) return "Payment not found.";
  if(pay.viaSupplier) return "This entry was made from a Supplier Payment. Cancel it from the Supplier Payment history.";
  const dm=cancelDayMsg(pay.date); if(dm) return dm;
  const keys=["customer_payments","supplier_payments","cashbook","bank_transactions","banks","discounts","cancelled_payments"];
  const snap=Object.fromEntries(keys.map(k=>[k,JSON.stringify(DB.get(k)||[])]));
  try{
    const refs=[pay.id,pay.cashRef,`edit-pay-${pay.id}`,`edit-supay-${pay.id}`].filter(Boolean);
    DB.set("cashbook",(DB.get("cashbook")||[]).filter(e=>!refs.includes(e.ref)));
    const tx=DB.get("bank_transactions")||[]; const banks=DB.get("banks")||[];
    tx.filter(e=>refs.includes(e.ref)).forEach(e=>{ const bi=banks.findIndex(b=>b.id===e.bankId); if(bi!==-1) banks[bi].balance=(banks[bi].balance||0)+(e.type==="in"?-e.amount:e.amount); });
    DB.set("bank_transactions",tx.filter(e=>!refs.includes(e.ref)));
    DB.set("banks",banks);
    discountEntrySync({sourceType:kind==="customer"?"cust_payment_discount":"sup_payment_discount",sourceId:pay.id,amount:0});
    let linked=[];
    if(kind==="supplier"){
      const cp=DB.get("customer_payments")||[];
      linked=cp.filter(p=>p.supplierPayId===pay.id);
      if(linked.length) DB.set("customer_payments",cp.filter(p=>p.supplierPayId!==pay.id));
    }
    DB.set(key,(DB.get(key)||[]).filter(p=>p.id!==pay.id));
    DB.set("cancelled_payments",[...(DB.get("cancelled_payments")||[]),{...pay,kind,linked,cancelled:true,cancelReason:rs,cancelledAt:new Date().toISOString(),cancelledBy:byStamp()}]);
    return "";
  }catch(e){
    console.error("[cancelPaymentCore]",e);
    keys.forEach(k=>DB.set(k,JSON.parse(snap[k])));
    return "The payment could not be cancelled, nothing was changed.";
  }
}

function CancelPaymentModal({pay,kind,cur,onClose,onDone}){
  const [reason,setReason]=useState(""); const [err,setErr]=useState(""); const saving=useSaving();
  const go=()=>{ if(saving) return; const e=cancelPaymentCore(kind,pay.id,reason); if(e){ setErr(e); return; } afterSave(()=>{ playConfirmSound(); onDone(); }); };
  return (
    <Modal title={`Cancel Payment ${pay.refNo||""}`} onClose={onClose} width={500}>
      <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:10,lineHeight:1.5}}>
        This will reverse the payment of <b>{cur} {fmtAmt(pay.amount)}</b>: its cash or bank entry is removed and the {kind==="customer"?"customer":"supplier"} balance is corrected.
        The payment stays in the history as <b>Cancelled</b> with your reason. This cannot be undone.
      </div>
      <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Reason for cancelling (required)</div>
      <textarea data-pt="cancel-reason" value={reason} onChange={e=>{setReason(e.target.value);setErr("");}} rows={3} placeholder="e.g. Wrong party, wrong amount"
        style={{width:"100%",border:`1px solid ${err?C.red[500]:C.slate[200]}`,borderRadius:6,padding:8,fontSize:13,fontFamily:"inherit",resize:"vertical"}}/>
      {err&&<div data-pt="cancel-err" style={{fontSize:13,color:C.red[600],marginTop:6}}>{err}</div>}
      <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:12}}>
        <Btn variant="ghost" onClick={onClose}>Keep Payment</Btn>
        <Btn variant="danger" onClick={go}><span data-pt="cancel-go">{saving?"Saving...":"Cancel Payment"}</span></Btn>
      </div>
    </Modal>);
}

// Receipt (A4 or 80mm). Previous / New Balance come from the party's live statement.
export function buildPaymentReceiptHTML(p,kind,size){
  const cur=DB.getObj("company").currency ?? "Rs.";
  const isC=kind==="customer"; const isIn=p.mode==="receive";
  const name=isC?p.customerName:p.supplierName; const partyId=isC?p.customerId:p.supplierId;
  const party=(DB.get(isC?"customers":"suppliers")||[]).find(x=>x.id===partyId)||{};
  const fmtSigned=v=>v<0?`-${cur} ${fmtAmt(Math.abs(v))}`:`${cur} ${fmtAmt(v)}`;
  const led=partyId?printPartyLedger(isC?"sale":"purchase",partyId):[];
  const mine=e=>e.sourceId===p.id; const fi=led.findIndex(mine);
  let prev=0,thisBal=0;
  if(fi!==-1){ prev=fi>0?led[fi-1].runBal:0; thisBal=led.filter(mine).reduce((t,e)=>t+(e.debit-e.credit),0); }
  const total=prev+thisBal;
  const methodLbl=p.method==="bank"?(p.bankName||"Bank"):p.method==="customer"?`${p.mode==="receive"?"Paid to Customer":"Paid from Customer"}${p.customerName?` (${p.customerName})`:""}`:"Cash";
  const showBal=payOpts().recBal;
  return `
    ${printCompanyHeader(false)}
    ${printTitleBar(isIn?"Payment Receipt":"Payment Voucher")}
    <div class="p-2col">
      <div>
        <div class="p-detail-hd">${isC?"Customer":"Supplier"} Details</div>
        <div class="p-detail-name">Name: ${rpEsc(name||"")}</div>
        ${party.phone?`<div class="p-detail-line">Cell No: ${rpEsc(party.phone)}</div>`:""}
        ${party.address?`<div class="p-detail-line">Address: ${rpEsc(party.address)}</div>`:""}
      </div>
      <div style="width:230px">
        <div class="p-meta-row"><span>${isIn?"Receipt":"Voucher"} No.</span><b>${rpEsc(p.refNo||"")}</b></div>
        <div class="p-meta-row"><span>Date.</span><b>${fmtDateTime(p.date,p.createdAt)}</b></div>
        <div class="p-meta-row"><span>Method</span><b>${rpEsc(methodLbl)}</b></div>
        ${p.chequeNo?`<div class="p-meta-row"><span>Bank Ref No.</span><b>${rpEsc(p.chequeNo)}</b></div>`:""}
      </div>
    </div>
    <div class="p-2col" style="align-items:flex-start">
      <div style="flex:1">
        ${p.note?`<div class="p-note-hd">Comments / Note:</div><div class="p-note-body">${rpEsc(p.note)}</div>`:""}
      </div>
      <div class="p-box" style="min-width:${size==="80"?"auto":"260px"}">
        <div class="p-box-row"><span>${isIn?"Amount Received":"Amount Paid"}:</span><span>${cur} ${fmtAmt(p.amount||0)}</span></div>
        ${(p.deduction||0)>0?`<div class="p-box-row"><span>${isC?"Discount Allowed":"Discount Received"}:</span><span>${cur} ${fmtAmt(p.deduction)}</span></div>`:""}
        ${showBal?`<div class="p-box-row"><span>Previous Balance:</span><span>${fmtSigned(prev)}</span></div>
        <div class="p-box-row tot"><span>New Balance:</span><span>${fmtSigned(total)}</span></div>`:""}
      </div>
    </div>
    ${printFooterBlock("bill")}
  `;
}

const payMethodLabel=(p,isC)=>p.method==="bank"?(p.bankName||"Bank"):p.method==="customer"?(p.mode==="receive"?"Paid to Customer":"Paid from Customer"):(p.mode==="receive"?"Cash In":"Cash Out");


function PayViewModal({p,kind,cur,onClose}){
  const isC=kind==="customer";
  const rows=[["Ref No.",p.refNo||"—"],["Date",fmtDateTime(p.date,p.createdAt)],[isC?"Customer":"Supplier",(isC?p.customerName:p.supplierName)||"—"],
    ["Mode",p.mode==="receive"?"Receive (money in)":"Send (money out)"],["Method",payMethodLabel(p,isC)],["Bank Ref No.",p.chequeNo||"—"],
    ["Amount",p._c?`${cur} 0 (was ${cur} ${fmtAmt(p.amount)})`:`${cur} ${fmtAmt(p.amount)}`],["Entry by",(p.createdBy&&p.createdBy.name)||"—"],...(p.editedBy&&p.editedBy.name?[["Edited by",p.editedBy.name]]:[]),["Deduction",(p.deduction||0)>0?`${cur} ${fmtAmt(p.deduction)}`:"—"],["Note",p.note||"—"],
    ...(p._c?[["Status","Cancelled"],["Cancelled by",(p.cancelledBy&&p.cancelledBy.name)||"—"],["Reason",p.cancelReason||"—"],["Cancelled on",fmtDateTime((p.cancelledAt||"").slice(0,10),p.cancelledAt)]]:[])];
  return (
    <Modal title="Payment Details" onClose={onClose} width={460}>
      <div data-pt="pay-view">
        {rows.map(([k,v])=>(
          <div key={k} style={{display:"flex",justifyContent:"space-between",gap:12,padding:"7px 0",borderBottom:`1px solid ${C.slate[100]}`}}>
            <span style={{fontSize:13,color:"var(--as-text-2)"}}>{k}</span>
            <span style={{fontSize:13,fontWeight:600,color:"var(--as-text)",textAlign:"right",wordBreak:"break-word"}}>{v}</span>
          </div>))}
      </div>
    </Modal>);
}


// One history screen for both Customer and Supplier payments
const PAY_COLS=[["method","Method"],["chq","Bank Ref No."],["note","Note"],["ded","Discount"],["entry","Entry By"],["edit","Last Edit"]];

export function PayHistoryPanel({kind,cur,accent,onEdit}){
  const isC=kind==="customer"; const po=payOpts();
  const [hFrom,setHFrom]=useState(()=>rangeFromFor("daily")); const [hTo,setHTo]=useState(todayS());
  const [q,setQ]=useState(""); const [mode,setMode]=useState("all"); const [meth,setMeth]=useState("all"); const [showCanc,setShowCanc]=useState(true); const payCs=useColSet("pay_hist2_"+kind,["method","chq","note","ded","entry","edit"],["method","chq","note","ded"]); const byOn=modeOf(payCs);
  const [sortBy,setSortBy]=useState(null); const [sortDir,setSortDir]=useState("asc");
  const [cancelFor,setCancelFor]=useState(null); const [viewP,setViewP]=useState(null); const [,setTick]=useState(0);
  const nm=p=>(isC?p.customerName:p.supplierName)||"";
  const needle=q.trim().toLowerCase();
  const ok=p=>(!hFrom||p.date>=hFrom)&&(!hTo||p.date<=hTo)&&(mode==="all"||p.mode===mode)&&(meth==="all"||p.method===meth)
    &&(!needle||[nm(p),p.refNo,p.note,p.chequeNo,p.bankName].some(v=>String(v||"").toLowerCase().includes(needle)));
  const live=(DB.get(payKey(kind))||[]).filter(p=>(isC?!p.viaSupplier:true)&&ok(p));
  const canc=showCanc?(DB.get("cancelled_payments")||[]).filter(p=>(p.kind||"customer")===kind&&ok(p)).map(p=>({...p,_c:true})):[];
  const inn=live.filter(p=>p.mode==="receive").reduce((s,p)=>s+(p.amount||0),0);
  const out=live.filter(p=>p.mode==="send").reduce((s,p)=>s+(p.amount||0),0);
  const net=inn-out; const ded=live.reduce((s,p)=>s+(p.deduction||0),0);
  const sv=(p,k)=>k==="date"?p.date+(p.createdAt||""):k==="ref"?p.refNo:k==="party"?nm(p).toLowerCase():k==="mode"?p.mode:k==="method"?payMethodLabel(p,isC):k==="chq"?(p.chequeNo||""):k==="note"?(p.note||""):k==="amount"?(p.mode==="receive"?1:-1)*(p.amount||0):k==="ded"?(p.deduction||0):"";
  const rows=sortRows([...live,...canc],sortBy,sortDir,sv).slice();
  if(!sortBy) rows.sort((a,b)=>(b.date+(b.createdAt||"")).localeCompare(a.date+(a.createdAt||"")));
  const onSort=k=>{ const n=nextSort(sortBy,sortDir,k); setSortBy(n.by); setSortDir(n.dir); };
  const signed=p=>(p.mode==="receive"?1:-1)*(p.amount||0);
  const fmtS=v=>`${cur} ${fmtAmt(Math.abs(v))}`;
  const doCsv=()=>daCsv(`${isC?"customer":"supplier"}-payments.csv`,
    ["Date","Time","Ref No.","Party","Mode","Method","Bank Ref No.","Note","Amount",isC?"Discount Allowed":"Discount Received","Status"],
    rows.map(p=>[p.date,(p.createdAt||"").slice(11,16),p.refNo||"",nm(p),p.mode==="receive"?"Receive":"Send",payMethodLabel(p,isC),p.chequeNo||"",p.note||"",p._c?0:(p.amount||0),p.deduction||0,p._c?`Cancelled: ${p.cancelReason||""}`:"Active"]));
  const doPrint=()=>openPrintWindow(buildReportHTML({
    title:isC?"Customer Payments":"Supplier Payments", fromDate:hFrom, toDate:hTo,
    columns:[{label:"#"},{label:"Date & Time"},{label:"Ref No."},{label:isC?"Customer":"Supplier"},{label:"Mode"},{label:"Method"},{label:"Amount",align:"right"},{label:isC?"Discount Allowed":"Discount Received",align:"right"}],
    rows:rows.map((p,i)=>[String(i+1),fmtDateTime(p.date,p.createdAt),p.refNo||"",nm(p),p.mode==="receive"?"Receive":"Send",payMethodLabel(p,isC)+(p._c?" (Cancelled)":""),(p._c?`${cur} 0`:`${cur} ${fmtAmt(p.amount||0)}`),(p.deduction||0)>0?`${cur} ${fmtAmt(p.deduction)}`:"—"]),
    totalRow:["","",{t:"Total",b:true},"","","",{t:`${net<0?"-":""}${cur} ${fmtAmt(Math.abs(net))}`,b:true},{t:`${cur} ${fmtAmt(ded)}`,b:true}],
  }),"a4");
  const bsty={height:30,padding:"0 12px",border:`1px solid ${C.slate[200]}`,borderRadius:6,background:"#fff",color:"var(--as-text)",fontSize:13,fontWeight:600,cursor:"pointer"};
  const chip=(on,color)=>({height:30,padding:"0 12px",borderRadius:15,cursor:"pointer",fontSize:13,fontWeight:600,whiteSpace:"nowrap",border:`1px solid ${on?color:"#E5E7EB"}`,background:on?color:"#fff",color:on?"#fff":"#4B5563"});
  const inp={height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 8px",fontSize:13,color:"var(--as-text)"};
  const GREEN="#16A34A", RED="#DC2626";
  const headers=["Date","Ref No.",isC?"Customer":"Supplier","Mode","Method","Bank Ref No.","Note","Amount",isC?"Discount Allowed":"Discount Received",...byHeads(byOn),"Actions"];
  const keys=["date","ref","party","mode","method","chq","note","amount","ded",...byHeads(byOn).map(()=>null),null];
  const dim=p=>p._c?{opacity:.6}:{};
  return (
    <div style={{marginTop:16}}>
      {po.kpi&&(
        <DashGuard name="Payment figures">
          <div data-pt="kpis" style={dashKpiGrid}>
            <DashKpi dk="pay-in" label="Received" value={`${cur} ${fmtAmt(inn)}`} valueColor={inn>0?GREEN:"#111827"} sub={`${live.filter(p=>p.mode==="receive").length===1?"1 entry":live.filter(p=>p.mode==="receive").length+" entries"}`}/>
            <DashKpi dk="pay-out" label="Sent" value={`${cur} ${fmtAmt(out)}`} valueColor={out>0?RED:"#111827"} sub={`${live.filter(p=>p.mode==="send").length===1?"1 entry":live.filter(p=>p.mode==="send").length+" entries"}`}/>
            <DashKpi dk="pay-net" label="Net (Received less Sent)" value={`${cur} ${fmtAmt(Math.abs(net))}`} valueColor={net<-0.004?RED:net>0.004?GREEN:"#111827"} sub={net<-0.004?"More sent than received":net>0.004?"More received than sent":"Even"}/>
            <DashKpi dk="pay-ded" label={isC?"Discount Allowed":"Discount Received"} value={`${cur} ${fmtAmt(ded)}`} sub="Discounts"/>
            <DashKpi dk="pay-cnt" label="Transactions" value={String(live.length)} sub={canc.length?`${canc.length} cancelled shown`:"In this period"}/>
          </div>
        </DashGuard>)}
      <div style={{...SOA_CARD,marginTop:12}}>
        <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,flexWrap:"wrap"}}>
          <div>
            <div style={{fontSize:16.5,fontWeight:700,color:"var(--as-text)"}}>{isC?"Customer":"Supplier"} Payment History</div>
            <div data-pt="count" style={{fontSize:13,color:"var(--as-text-3)",marginTop:1}}>{rows.length} transaction{rows.length===1?"":"s"}</div>
          </div>
          <div style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}}>
            <input data-pt="search" value={q} onChange={e=>setQ(e.target.value)} placeholder={`${isC?"Customer":"Supplier"}, ref, note…`} style={{...inp,width:210}}/>
            {po.csv&&<button type="button" data-pt="csv" onClick={doCsv} style={bsty}>CSV</button>}
            {po.printList&&<PrintBtn onClick={doPrint}/>}
          </div>
        </div>
        <div style={{display:"flex",gap:8,marginTop:10,flexWrap:"wrap",alignItems:"center"}}>
          <input type="date" value={hFrom} onChange={e=>setHFrom(e.target.value)} style={inp}/>
          <input type="date" value={hTo} onChange={e=>setHTo(e.target.value)} style={inp}/>
          <DateChips from={hFrom} to={hTo} color={accent} onPick={(f,t)=>{setHFrom(f);setHTo(t);}}/>
        </div>
        <div style={{display:"flex",gap:6,marginTop:10,flexWrap:"wrap",alignItems:"center"}}>
          {[["all","All"],["receive","Received"],["send","Sent"]].map(([v,l])=>(
            <button key={v} type="button" data-pt={"mode-"+v} onClick={()=>setMode(v)} style={chip(mode===v,accent)}>{l}</button>))}
          <select data-pt="method" value={meth} onChange={e=>setMeth(e.target.value)} style={{...inp,height:30}}>
            <option value="all">All methods</option><option value="cash">Cash</option><option value="bank">Bank</option>{!isC&&<option value="customer">Via Customer (paid from / to)</option>}
          </select>
          <button type="button" data-pt="show-cancelled" onClick={()=>setShowCanc(!showCanc)} style={chip(showCanc,"#6B7280")}>Show cancelled</button>
          <ColsMenu cs={payCs} all={PAY_COLS.map(c=>c[0]==="ded"?["ded",isC?"Discount Allowed":"Discount Received"]:c)}/>
        </div>
      </div>
      <div style={{marginTop:10}}>
        {rows.length===0?<Empty icon="💳" msg="No payment transactions found."/>:(
          <Tbl headers={headers} colRight={[7,8]} hide={hidePos(payCs,{method:5,chq:6,note:7,ded:9})} sort={{keys,by:sortBy,dir:sortDir,onSort}}>
            {rows.map(p=>(
              <TR key={(p._c?"c":"p")+p.id}>
                <TD muted><span style={dim(p)}><DateTimeCell date={p.date} createdAt={p.createdAt}/></span></TD>
                <TD><button type="button" data-pt="ref" onClick={()=>setViewP(p)} title="Open details"
                  style={{...dim(p),background:"none",border:"none",padding:0,cursor:"pointer",color:accent,fontWeight:600,fontSize:13,fontFamily:"inherit"}}>{p.refNo||"—"}</button></TD>
                <TD bold><span style={dim(p)}>{nm(p)}</span><ByLine rec={p} cols/></TD>
                <TD><span style={{...dim(p),background:p.mode==="receive"?"#f0fdf4":"#fef2f2",color:p.mode==="receive"?C.green[600]:C.red[600],borderRadius:4,padding:"2px 7px",fontSize:12.5,fontWeight:600}}>
                  {p.mode==="receive"?"Receive":"Send"}</span>{p._c&&<span style={{marginLeft:6}}><CancelTag/></span>}</TD>
                <TD><span style={{...dim(p),fontSize:13,color:"var(--as-text-2)"}}>{payMethodLabel(p,isC)}</span></TD>
                <TD><span style={{...dim(p),fontSize:13,color:"var(--as-text-2)"}}>{p.chequeNo||"—"}</span></TD>
                <TD><div style={{...dim(p),fontSize:13,color:"var(--as-text-2)",whiteSpace:"pre-wrap",lineHeight:1.45,maxWidth:280}}>
                  {p._c?`Cancelled: ${p.cancelReason||""}`:(p.note?wrapText(p.note,[40,40,40]).join("\n"):"—")}</div></TD>
                <TD right bold color={p.mode==="receive"?C.green[600]:C.red[600]}>{p._c?<><span data-pt="amt">{cur} 0</span><WasAmt cur={cur} amount={p.amount}/></>:<span data-pt="amt">{fmtS(signed(p))}</span>}</TD>
                <TD right muted><span style={dim(p)}>{(p.deduction||0)>0?`${cur} ${fmtAmt(p.deduction)}`:"—"}</span></TD>
                {byOn&&<ByCells by={byOn} rec={p}/>}
                <TD>{!p._c&&(
                  <RowActionsMenu entryDate={p.date} actions={[
                    {label:"Print A4",onClick:()=>openPrintWindow(buildPaymentReceiptHTML(p,kind,"a4"),"a4"),bg:C.slate[100],color:"var(--as-text-2)",guard:false},
                    {label:"Print 80mm",onClick:()=>openPrintWindow(buildPaymentReceiptHTML(p,kind,"80"),"80"),bg:C.slate[100],color:"var(--as-text-2)",guard:false},
                    {label:"Edit",onClick:()=>onEdit(p),bg:C.indigo[50],color:C.indigo[600]},
                    ...((po.cancel&&!cancelDayMsg(p.date))?[{label:"Cancel",onClick:()=>setCancelFor(p),bg:"#fef2f2",color:C.red[600]}]:[]),
                  ]}/>)}</TD>
              </TR>))}
          </Tbl>)}
      </div>
      {cancelFor&&<CancelPaymentModal pay={cancelFor} kind={kind} cur={cur} onClose={()=>setCancelFor(null)} onDone={()=>{ setCancelFor(null); setTick(t=>t+1); }}/>}
      {viewP&&<PayViewModal p={viewP} kind={kind} cur={cur} onClose={()=>setViewP(null)}/>}
    </div>);
}


export function CustomerPaymentModule({ navigate }) {
  const cur      = DB.getObj("company").currency ?? "Rs.";
  const allBanks = DB.get("banks");
  const areas    = DB.get("areas");

  const [view,        setView]        = useBackState("new");
  const [custSearch,  setCustSearch]  = useState("");
  const [custDropOpen,setCustDropOpen]= useState(false);
  const [selCustId,   setSelCustId]   = useState("");
  const [selCust,     setSelCust]     = useState(null);
  const [payMode,     setPayMode]     = useState("receive");
  const [payMethod,   setPayMethod]   = useState("cash");
  const [selBankId,   setSelBankId]   = useState("");
  const [amount,      setAmount]      = useState("");
  const [deduction,   setDeduction]   = useState("");
  const [note,        setNote]        = useState("");
  const [errMsg,setErrMsg,errTick]=useMsg();
  const po=payOpts();
  const [printSize,setPrintSize]=useState(po.printDefault||"none");
  const [chequeNo,setChequeNo]=useState("");
  const [soaDate,setSoaDate]=useState("");
  const busyRef=useRef(false); const pendingRef=useRef(false);
  const saving=useSaving();
  const [editPay, setEditPay] = useState(null);

  const numOnly = e => {
    if(["Backspace","Delete","Tab","ArrowLeft","ArrowRight"].includes(e.key)) return;
    if(!/[0-9.]/.test(e.key)) e.preventDefault();
  };

  // Live outstanding recalculates whenever amount or deduction changes.
  const amt = parseFloat(amount)    || 0;
  const ded = payMode === "receive" ? (parseFloat(deduction) || 0) : 0;   // a discount exists only on money RECEIVED

  // Current outstanding from SOA
  const currentOutstanding = selCust ? calcCustomerDisplayBalance(selCust.id) : 0;

  // Real-time projected outstanding after this transaction
  const projectedOutstanding = selCust ? (() => {
    if (amt <= 0) return currentOutstanding;
    if (payMode === "receive") {
      // Deduction is a discount granted to the customer — both the amount
      // received and the deduction reduce their outstanding balance.
      return currentOutstanding - amt - ded;
    } else {
      // Send: money paid out to the customer increases their outstanding balance.
      return currentOutstanding + amt;
    }
  })() : 0;

  const chk=payCheck({kind:"customer",mode:payMode,method:payMethod,bankId:selBankId,amt,ded,out:currentOutstanding,partyId:selCustId,po});
  const fullAmt=selCust?(payMode==="receive"?Math.max(r2(currentOutstanding-ded),0):Math.max(r2(-currentOutstanding),0)):0;

  // Last payment
  const allCustPays = DB.get("customer_payments") || [];
  const lastPay = allCustPays
    .filter(p => p.customerId === selCustId)
    .sort((a,b) => b.date.localeCompare(a.date))[0] || null;

  const methodOptions = payMode === "receive"
    ? [["cash","Paid to Shop"],["bank","Paid to Bank"]]
    : [["cash","Paid from Shop"],["bank","Paid from Bank"]];

  const showBank = payMethod === "bank";

  // Searchable customer lookup
  const allCusts = DB.get("customers").filter(c => c.status !== "inactive" && c.profileType!=="supplier");
  const filteredCusts = custSearch.trim()==="" ? [] : allCusts.filter(c =>
    c.name?.toLowerCase().includes(custSearch.toLowerCase()) ||
    c.phone?.includes(custSearch)
  );

  const pickCust = c => {
    setSelCust(c);
    setSelCustId(c.id);
    setCustSearch(c.name);
    setCustDropOpen(false);
  };
  useEffect(()=>{                                 // opened from the Supplier Payment shortcut with the linked party
    const id=navPreset()?.payCustId; if(!id) return;
    const c=(DB.get("customers")||[]).find(x=>x.id===id); if(c) pickCust(c);
  },[]);

  const submitPayment=()=>{ if(saving) return; try{ dbTxn(()=>submitPaymentRaw()); }catch(e){ busyRef.current=false; pendingRef.current=false; setErrMsg("Could not save — nothing was changed. "+(e&&e.message||e)); } };
  const submitPaymentRaw = () => {
    if (!selCustId)             { setErrMsg("Please select a customer.");                               return; }
    if (amt <= 0)               { setErrMsg("Enter a valid amount.");                            return; }
    if (showBank && !selBankId) { setErrMsg("Please select a bank account."); return; }
    { const bm=payBlockMsg(chk,po); if(bm){ setErrMsg(bm); return; } }
    { const se=soaDateErr(soaDate,"sale",selCustId); if(se){ setErrMsg(se); return; } }
    if(busyRef.current) return;
    busyRef.current=true; setTimeout(()=>{ if(!pendingRef.current) busyRef.current=false; },700);

    const today  = todayS();
    const refId  = genId();
    const refNo  = nextPayNo("customer");
    const bank   = allBanks.find(b => b.id === selBankId);

    // Receive: cash received = amt, deduction = discount granted (extra credit)
    //          net effect on SOA = -(amt + ded)
    // Send:    cash paid = amt, no deduction
    //          net effect on SOA = +amt

    const payRecord = {
      id: refId, refNo,
      cashRef: refId,          // store for edit lookup
      customerId:   selCustId,
      customerName: selCust?.name || "",
      mode:    payMode,
      method:  payMethod,
      bankId:  showBank ? selBankId : null,
      bankName:showBank ? bank?.name : null,
      amount:  amt,
      grossAmount: amt,
      deduction: ded,
      note:    note.trim(),
      ...(showBank&&po.ref&&chequeNo.trim()?{chequeNo:chequeNo.trim()}:{}),
      ...(soaDate&&soaDateAllowed()?{soaDate}:{}),
      date:    today,
      createdAt: new Date().toISOString(),
    };

    const pays = DB.get("customer_payments") || [];
    pays.push(payRecord);
    DB.set("customer_payments", pays);

    const txDetail = `${selCust?.name} — #${refNo}`;

    if (payMode === "receive") {
      // Cash/Bank entry for actual money received
      if (payMethod === "cash") {
        cashbookEntry({ type:"in", amount:amt, ref:refId, date:today,
          transaction:"Customer Payment", detail:txDetail, note:note.trim() });
      } else {
        bankEntry({ bankId:selBankId, type:"in", amount:amt, ref:refId, date:today,
          transaction:"Customer Payment", detail:txDetail, note:note.trim() });
      }
      // Deduction is a discount granted to the customer — no cash movement,
      // only an SOA credit (handled by calcSOABalance reading customer_payments
      // with deduction). Recorded as a "non-cash" expense so P&L/Financial
      // reports capture it.
      if (ded > 0) {
        discountEntrySync({sourceType:"cust_payment_discount", sourceId:refId, title:"Customer Discount",
          amount:ded, date:today, createdAt:new Date().toISOString(), refNo, party:selCust?.name||"Customer", note:note.trim()});
      }
    } else {
      // Send — payment out from our side.
      if (payMethod === "cash") {
        cashbookEntry({ type:"out", amount:amt, ref:refId, date:today,
          transaction:"Payment to Customer", detail:txDetail, note:note.trim() });
      } else {
        bankEntry({ bankId:selBankId, type:"out", amount:amt, ref:refId, date:today,
          transaction:"Payment to Customer", detail:txDetail, note:note.trim() });
      }
    }

    // everything below happens only AFTER the server has confirmed the save
    pendingRef.current=true; busyRef.current=true; setTimeout(()=>{ pendingRef.current=false; busyRef.current=false; },30000);
    afterSave(()=>{
      pendingRef.current=false; busyRef.current=false;
      // Full form reset for next entry
      setSelCust(null); setSelCustId(""); setCustSearch("");
      setAmount(""); setDeduction(""); setNote(""); setChequeNo(""); setSoaDate("");
      setPayMode("receive"); setPayMethod("cash");
      setSelBankId("");
      playConfirmSound();
      setErrMsg("");
      if(printSize!=="none") openPrintWindow(buildPaymentReceiptHTML(payRecord,"customer",printSize), printSize);
    });
  };

  const tabSt = active => ({
    padding:"8px 20px", border:"none", cursor:"pointer",
    fontSize:14, fontWeight:600, borderRadius:"8px 8px 0 0",
    background: active ? "linear-gradient(135deg,#2563eb,#4f46e5)" : "transparent",
    color: active ? "#fff" : C.slate[500],
    boxShadow: active ? "0 0 15px rgba(59,130,246,0.4)" : "none",
    transition: "all 0.2s",
  });

  // Input style helper
  const fld = (x={}) => ({
    width:"100%", height:36,
    border:`1px solid ${C.slate[200]}`, borderRadius:6,
    padding:"0 10px", fontSize:13, color:"var(--as-text)", background:"#fff", ...x
  });

  // Full-page swap — Edit opens the same kind of full page as the record list
  if (editPay) return (
    <PayEditModal pay={editPay} cur={cur} allBanks={allBanks}
      onClose={()=>setEditPay(null)}
      onSaved={()=>setEditPay(null)}/>
  );

  return (
    <div className="mod">

      {/* Tabs */}
      <div style={{display:"flex",gap:4,marginBottom:0,
        borderBottom:`2px solid ${C.indigo[100]}`}}>
        <button style={tabSt(view==="new")}     onClick={()=>setView("new")}>New Transaction</button>
        <button style={tabSt(view==="history")} onClick={()=>setView("history")}>Transaction History</button>
        <div style={{flex:1}}/>
        <button onClick={()=>{ setNavPreset(selCust?.linkedSupplierId?{paySupId:selCust.linkedSupplierId}:{}); navigate("sup_payment","supplier"); }}
          style={{alignSelf:"center",height:28,padding:"0 12px",marginBottom:4,borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
            border:`1px solid ${C.slate[200]}`,background:"#fff",color:"var(--as-text-2)"}}>⇄ Supplier Payment</button>
      </div>

      {/* ── NEW TRANSACTION ── */}
      {view === "new" && (
        <div style={{display:"grid",gridTemplateColumns:"3fr 2fr",gap:16,marginTop:16}}>

          {/* LEFT — Form */}
          <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,
            borderRadius:8,padding:"18px 20px"}}>
            <div style={{fontSize:14,fontWeight:700,color:"var(--as-text)",marginBottom:16}}>
              Transaction Entry
            </div>

            <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>

            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:14}}>

              {/* Bug 1 Fix — Searchable Customer */}
              <div style={{position:"relative"}}>
                <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Customer Name</div>
                <input
                  value={custSearch}
                  onChange={e=>{setCustSearch(e.target.value);setCustDropOpen(true);
                    if(!e.target.value){setSelCust(null);setSelCustId("");}}}
                  onBlur={()=>setCustDropOpen(false)}
                  placeholder="Search customer…"
                  style={fld({color:selCust?C.slate[800]:C.slate[400]})}/>
                {custDropOpen && filteredCusts.length>0 && (
                  <div onMouseDown={e=>e.preventDefault()} style={{position:"absolute",top:62,left:0,right:0,background:"#fff",
                    border:`1px solid ${C.slate[200]}`,borderRadius:6,zIndex:500,
                    maxHeight:180,overflowY:"auto",
                    boxShadow:"0 8px 24px rgba(0,0,0,0.12)"}}>
                    {filteredCusts.map(c=>(
                      <div key={c.id} onClick={()=>pickCust(c)}
                        style={{padding:"7px 12px",cursor:"pointer",fontSize:13,
                          borderBottom:`1px solid ${C.slate[50]}`}}
                        onMouseEnter={e=>e.currentTarget.style.background=C.indigo[50]}
                        onMouseLeave={e=>e.currentTarget.style.background=""}>
                        <div style={{fontWeight:500,color:"var(--as-text)"}}><PName p={c}/></div>
                        <div style={{fontSize:12.5,color:"var(--as-text-3)"}}>{c.phone}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Bug 2 Fix — Real-time Outstanding */}
              <div>
                <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Balance</div>
                <input readOnly
                  value={selCust
                    ? (currentOutstanding<0
                      ? `-${cur} ${fmtAmt(Math.abs(currentOutstanding))}`
                      : `${cur} ${fmtAmt(currentOutstanding)}`)
                    : "0.00"}
                  style={fld({
                    textAlign:"right", fontWeight:700,
                    background: currentOutstanding<0?"#fef2f2":currentOutstanding>0?"#f0fdf4":C.slate[50],
                    color: currentOutstanding<0?C.red[600]:currentOutstanding>0?C.green[600]:C.slate[500],
                  })}/>
                {/* Real-time projected after entry */}
                {selCust && amt>0 && (
                  <div style={{fontSize:12.5,marginTop:3,textAlign:"right",
                    color:projectedOutstanding<0?C.red[600]:C.green[600]}}>
                    After: {projectedOutstanding<0?"-":""}{cur} {fmtAmt(Math.abs(projectedOutstanding))}
                  </div>
                )}
              </div>

              {/* Payment Mode */}
              <div>
                <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Payment Mode</div>
                <select value={payMode} onChange={e=>{setPayMode(e.target.value);setPayMethod("cash");setDeduction("");}}
                  style={fld()}>
                  <option value="receive">Receive Payment</option>
                  <option value="send">Send Payment</option>
                </select>
              </div>

              {/* Payment Method */}
              <div>
                <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Payment Method</div>
                <select value={payMethod} onChange={e=>setPayMethod(e.target.value)} style={fld()}>
                  {methodOptions.map(([v,l])=><option key={v} value={v}>{l}</option>)}
                </select>
              </div>

              {/* Bank — conditional */}
              {showBank && (
                <div style={{gridColumn:po.ref?"auto":"1/-1"}}>
                  <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>
                    Select Bank Account
                  </div>
                  <select value={selBankId} onChange={e=>setSelBankId(e.target.value)}
                    style={fld({
                      border:`1.5px solid ${selBankId?C.indigo[400]:C.red[300]}`,
                    })}>
                    <option value="">— Select Bank —</option>
                    {allBanks.filter(b=>b.status!=="inactive").map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </div>
              )}

              {showBank && po.ref && (
                <div>
                  <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Ref No. (optional)</div>
                  <input data-pt="chq" value={chequeNo} onChange={e=>setChequeNo(e.target.value)} maxLength={40} placeholder="Optional" style={fld()}/>
                </div>
              )}

              {/* Amount */}
              <div>
                <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Enter Amount</div>
                <input value={amount} onChange={e=>setAmount(e.target.value)}
                  onKeyDown={numOnly} type="number" placeholder="0.00"
                  style={fld()}
                  onFocus={e=>{e.target.style.borderColor=C.indigo[500];e.target.style.boxShadow="0 0 0 3px rgba(99,102,241,0.12)";}}
                  onBlur={e=>{e.target.style.borderColor=C.slate[200];e.target.style.boxShadow="none";}}/>
                {po.quick && fullAmt>0 && (
                  <button type="button" data-pt="full" onClick={()=>setAmount(String(fullAmt))}
                    style={{marginTop:4,height:24,padding:"0 10px",borderRadius:6,cursor:"pointer",fontSize:12.5,fontWeight:600,border:`1px solid ${C.slate[200]}`,background:"#fff",color:C.indigo[600]}}>
                    {payMode==="receive"?"Full Balance":"Full Payable"}: {cur} {fmtAmt(fullAmt)}
                  </button>)}
                <AmountInWords amount={amount} cur={cur}/>
              </div>

              {/* Bug 3 Fix — Deduction = our discount, only on receive */}
              {payMode === "receive" && (
                <div>
                  <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>
                    Discount Allowed
                  </div>
                  <input value={deduction} onChange={e=>setDeduction(e.target.value)}
                    onKeyDown={numOnly} type="number" placeholder="0.00"
                    style={fld()}
                    onFocus={e=>{e.target.style.borderColor=C.indigo[500];e.target.style.boxShadow="0 0 0 3px rgba(99,102,241,0.12)";}}
                    onBlur={e=>{e.target.style.borderColor=C.slate[200];e.target.style.boxShadow="none";}}/>
                </div>
              )}

              <PayWarnBox c={chk} po={po}/>

              {/* Comments */}
              <div style={{gridColumn:"1/-1"}}>
                <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>
                  Comments / Note
                </div>
                <textarea value={note} onChange={e=>setNote(e.target.value)}
                  placeholder="Enter entry notes here…" rows={3} maxLength={300}
                  style={{width:"100%",border:`1px solid ${C.slate[200]}`,borderRadius:6,
                    padding:"8px 10px",fontSize:13,color:"var(--as-text)",resize:"none",
                    fontFamily:"'Inter',sans-serif"}}
                  onFocus={e=>e.target.style.borderColor=C.indigo[500]}
                  onBlur={e=>e.target.style.borderColor=C.slate[200]}/>
              </div>
            </div>

            <PayPrintRow value={printSize} onChange={setPrintSize} extra={<SoaDate value={soaDate} onChange={setSoaDate} warn={soaWarnPay("sale",selCustId,soaDate)}/>}/>
            <button data-pt="submit" onClick={submitPayment} disabled={saving}
              style={{width:"100%",height:42,marginTop:16,
                background:"linear-gradient(135deg,#16a34a,#15803d)",
                color:"#fff",border:"none",borderRadius:8,
                fontSize:14,fontWeight:700,cursor:"pointer",letterSpacing:"0.5px",
                boxShadow:"0 4px 12px rgba(22,163,74,0.3)"}}>
              {saving?"Saving...":"Submit Transaction"}
            </button>
          </div>

          {/* RIGHT — Customer Info */}
          <div style={{background:C.slate[50],border:`1px solid ${C.slate[200]}`,
            borderRadius:8,padding:"18px 20px",height:"fit-content"}}>
            <div style={{fontSize:13,fontWeight:700,color:"var(--as-text-2)",marginBottom:14,
              textTransform:"uppercase",letterSpacing:"0.5px"}}>Customer Information</div>

            {[
              ["Name",         selCust?.name     || "—"],
              ["Mobile #",     selCust?.phone    || "—"],
              ["Address",      selCust?.address  || "—"],
              ["Area",         selCust?.area     || "—"],
              ["Last Recovery",lastPay?.date ? timeAgo(lastPay.date) : "—"],
              ["Last Amount",  lastPay ? `${cur} ${fmtAmt(lastPay.amount)}` : "—"],
            ].map(([k,v])=>(
              <div key={k} style={{display:"flex",justifyContent:"space-between",
                padding:"7px 0",borderBottom:`1px solid ${C.slate[200]}`}}>
                <span style={{fontSize:13,color:"var(--as-text-2)"}}>{k}</span>
                <span style={{fontSize:13,fontWeight:500,color:"var(--as-text)",
                  maxWidth:160,textAlign:"right",overflow:"hidden",
                  textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{v}</span>
              </div>
            ))}

            {/* Outstanding — real-time */}
            <div style={{marginTop:12,background:C.indigo[50],
              border:`1px solid ${C.indigo[100]}`,borderRadius:8,padding:"10px 14px"}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                <span style={{fontSize:13,fontWeight:700,color:C.indigo[700]}}>Balance</span>
                <span style={{fontSize:14,fontWeight:800,fontVariantNumeric:"tabular-nums",
                  color:currentOutstanding<0?C.red[600]:currentOutstanding>0?C.slate[800]:C.green[600]}}>
                  {selCust
                    ? currentOutstanding<0
                      ? `-${cur} ${fmtAmt(Math.abs(currentOutstanding))}`
                      : `${cur} ${fmtAmt(currentOutstanding)}`
                    : "—"}
                </span>
              </div>
              {selCust && amt>0 && (
                <div style={{display:"flex",justifyContent:"space-between",
                  marginTop:6,paddingTop:6,borderTop:`1px solid ${C.indigo[200]}`}}>
                  <span style={{fontSize:13,color:"var(--as-text-2)"}}>After transaction:</span>
                  <span style={{fontSize:13,fontWeight:700,fontVariantNumeric:"tabular-nums",
                    color:projectedOutstanding<0?C.red[600]:projectedOutstanding===0?C.green[600]:C.slate[800]}}>
                    {projectedOutstanding<0?`-${cur} ${fmtAmt(Math.abs(projectedOutstanding))}`:`${cur} ${fmtAmt(projectedOutstanding)}`}
                  </span>
                </div>
              )}
              <div style={{fontSize:12.5,color:"var(--as-text-3)",marginTop:3}}>
                {selCust
                  ? currentOutstanding>0?"Customer owes us"
                  : currentOutstanding<0?"We owe customer":"Settled"
                  : "Select customer"}
              </div>
            </div>
          </div>
        </div>
      )}

      {view === "history" && <PayHistoryPanel kind="customer" cur={cur} accent={C.indigo[600]} onEdit={setEditPay}/>}

      {/* Close dropdown on outside click */}
      {custDropOpen && (
        <div style={{position:"fixed",inset:0,zIndex:400}}
          onClick={()=>setCustDropOpen(false)}/>
      )}
    </div>
  );
}


// Bank an existing payment was made through (stored bankId, else found from its bank-transaction line)
export function payBankOf(pay,editPrefix){
  if(pay.bankId) return pay.bankId;
  const refs=[pay.cashRef||pay.id,editPrefix+pay.id];
  const t=(DB.get("bank_transactions")||[]).find(e=>refs.includes(e.ref));
  return t?t.bankId:"";
}

// ── Payment Edit Modal ────────────────────────────────────────
function PayEditModal({ pay, cur, allBanks, onClose, onSaved }) {
  const allCusts = (DB.get("customers")||[]).filter(c=>c.profileType!=="supplier");
  const [custSearch, setCustSearch] = useState(pay.customerName||"");
  const [selCust,    setSelCust]    = useState(allCusts.find(c=>c.id===pay.customerId)||null);
  const [custDropOpen,setCustDropOpen] = useState(false);
  const [payMode,   setPayMode]   = useState(pay.mode||"receive");
  const [payMethod, setPayMethod] = useState(pay.method||"cash");
  const amtRef  = useRef(String(pay.grossAmount||pay.amount));
  const dedRef  = useRef(String(pay.deduction||0));
  const noteRef = useRef(pay.note||"");
  const [selBankId, setSelBankId] = useState(()=>payBankOf(pay,"edit-pay-"));
  const [chequeNo, setChequeNo] = useState(pay.chequeNo||"");
  const po=payOpts();
  const [soaDate, setSoaDate] = useState(pay.soaDate||"");
  const [err, setErr] = useState(""); const saving=useSaving();

  const editMethodOptions = payMode === "receive"
    ? [["cash","Paid to Shop"],["bank","Paid to Bank"]]
    : [["cash","Paid from Shop"],["bank","Paid from Bank"]];

  const filteredCusts = custSearch ? allCusts.filter(c=>
    c.name?.toLowerCase().includes(custSearch.toLowerCase())||
    c.phone?.includes(custSearch)) : [];
  const pickCust = c=>{ setSelCust(c); setCustSearch(c.name); setCustDropOpen(false); };
  const handleCustInput = val=>{ setCustSearch(val); setCustDropOpen(true); setSelCust(null); };

  const numOnly = e=>{
    if(["Backspace","Delete","Tab","ArrowLeft","ArrowRight"].includes(e.key))return;
    if(!/[0-9.]/.test(e.key))e.preventDefault();
  };

  // all-or-nothing: every cashbook / bank / stock / bill change of this edit is saved together or rolled back together
  const save = ()=>{ if(saving) return; try{ dbTxn(()=>saveRaw()); }catch(err){ setErr("Could not save — nothing was changed. "+(err&&err.message||err)); } };
  const saveRaw = ()=>{
    if(!selCust){setErr("Please select a customer from the list.");return;}
    const amt = parseFloat(amtRef.current)||0;
    const ded = payMode==="receive" ? (parseFloat(dedRef.current)||0) : 0;   // a discount only exists on money RECEIVED; never save one on a payment sent out
    if(amt<=0){setErr("Enter valid amount.");return;}
    if(payMethod==="bank"&&!selBankId){setErr("Please select a bank.");return;}

    const pays = DB.get("customer_payments")||[];
    const idx  = pays.findIndex(p=>p.id===pay.id);
    if(idx===-1){setErr("Not found.");return;}

    { const se=soaDateErr(soaDate,"sale",selCust.id,pay.date); if(se){setErr(se);return;} }
    const today=todayS();
    const origDate = pay.date || today; // preserve the payment's original date — editing must not shift it
    const origCreatedAt = pay.createdAt || new Date().toISOString(); // preserve original time too
    const editRef=`edit-pay-${pay.id}`;
    const origRef = pay.cashRef || pay.id;
    const payDetail = `${selCust.name} — #${pay.refNo||pay.id}`;
    const txLabel = payMode==="receive" ? "Customer Payment" : "Payment to Customer";

    const allCashE = DB.get("cashbook")||[];
    const cashReplaced = allCashE.filter(e=>e.ref!==editRef && e.ref!==origRef);
    if(payMethod!=="bank"){
      cashReplaced.push({id:genId(),type:payMode==="receive"?"in":"out",
        amount:amt,ref:editRef,date:origDate,transaction:txLabel,
        detail:payDetail,note:noteRef.current,createdAt:origCreatedAt});
    }
    DB.set("cashbook",cashReplaced);

    const allBankE = DB.get("bank_transactions")||[];
    const oldBankE = allBankE.filter(e=>e.ref===editRef||e.ref===origRef);
    const bankReplaced = allBankE.filter(e=>e.ref!==editRef&&e.ref!==origRef);
    const allBanksNow = DB.get("banks")||[];
    oldBankE.forEach(e=>{
      const bi=allBanksNow.findIndex(b=>b.id===e.bankId);
      if(bi!==-1) allBanksNow[bi].balance=(allBanksNow[bi].balance||0)+(e.type==="in"?-e.amount:e.amount);
    });
    if(payMethod==="bank"&&selBankId){
      bankReplaced.push({id:genId(),bankId:selBankId,type:payMode==="receive"?"in":"out",
        amount:amt,ref:editRef,date:origDate,transaction:txLabel,
        detail:payDetail,note:noteRef.current,createdAt:origCreatedAt});
      const bi=allBanksNow.findIndex(b=>b.id===selBankId);
      if(bi!==-1) allBanksNow[bi].balance=(allBanksNow[bi].balance||0)+(payMode==="receive"?amt:-amt);
    }
    DB.set("bank_transactions",bankReplaced);
    DB.set("banks",allBanksNow);

    pays[idx]={...pays[idx],
      customerId:selCust.id, customerName:selCust.name,
      mode:payMode, method:payMethod,
      amount:amt,grossAmount:amt,deduction:ded,
      note:noteRef.current,bankId:payMethod==="bank"?selBankId:null,
      bankName:payMethod==="bank"?((allBanksNow.find(b=>b.id===selBankId)||{}).name||""):null,
      chequeNo:(payMethod==="bank"&&po.ref&&chequeNo.trim())?chequeNo.trim():undefined,
      ...(()=>{ const nv=soaDateAllowed()?soaDate:(pay.soaDate||""); return {soaDate:nv||undefined,editLog:soaLogAdd(pays[idx],{soaDate:nv})}; })(),
      updatedAt:new Date().toISOString()};
    DB.set("customer_payments",pays);

    // Keep the linked "Customer Discount" entry (Discounts ledger, not Expenses) in step with the edit
    discountEntrySync({sourceType:"cust_payment_discount", sourceId:pay.id, title:"Customer Discount",
      amount:(payMode==="receive" ? ded : 0), date:origDate, createdAt:origCreatedAt,
      refNo:pay.refNo||"", party:selCust.name, note:noteRef.current.trim()});
    afterSave(()=>{ playConfirmSound(); onSaved(); });
  };

  const fld={width:"100%",height:34,border:`1px solid ${C.slate[200]}`,borderRadius:6,
    padding:"0 9px",fontSize:13,color:"var(--as-text)",background:"#fff"};

  return (
    <div className="mod">
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:16}}>
        <button onClick={onClose} style={{height:32,padding:"0 12px",background:"#fff",
          border:`1px solid ${C.slate[200]}`,borderRadius:6,fontSize:13,fontWeight:600,
          color:"var(--as-text)",cursor:"pointer"}}>← Back</button>
        <div style={{fontSize:16.5,fontWeight:700,color:"var(--as-text)"}}>Edit Payment — #{pay.refNo||pay.id}</div>
      </div>

      <div style={{maxWidth:480,background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:18}}>
        <div style={{marginBottom:14,position:"relative"}}>
          <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Customer Name</div>
          <input value={custSearch} onChange={e=>handleCustInput(e.target.value)}
            style={{...fld,color:selCust?C.slate[800]:C.red[600],fontWeight:selCust?400:600}}/>
          {custDropOpen&&filteredCusts.length>0&&(
            <div style={{position:"absolute",top:56,left:0,right:0,background:"#fff",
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

        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12,marginBottom:12}}>
          <div>
            <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Payment Mode</div>
            <select value={payMode} onChange={e=>setPayMode(e.target.value)} style={fld}>
              <option value="receive">Receive</option>
              <option value="send">Send</option>
            </select>
          </div>
          <div>
            <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Payment Method</div>
            <select value={payMethod} onChange={e=>setPayMethod(e.target.value)} style={fld}>
              {editMethodOptions.map(([v,l])=><option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          <SoaDate stacked value={soaDate} onChange={setSoaDate} base={pay.date} warn={soaWarnPay("sale",selCust&&selCust.id,soaDate)}/>
        </div>

        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12,marginBottom:12}}>
          <div>
            <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Enter Amount</div>
            <input defaultValue={amtRef.current} onChange={e=>amtRef.current=e.target.value}
              type="number" onKeyDown={numOnly} style={fld}/>
          </div>
          <div>
            <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Discount Allowed</div>
            <input defaultValue={dedRef.current} onChange={e=>dedRef.current=e.target.value} disabled={payMode!=="receive"} title={payMode!=="receive"?"A discount applies only when you receive money":undefined}
              type="number" onKeyDown={numOnly} style={payMode!=="receive"?{...fld,opacity:0.5,cursor:"not-allowed"}:fld}/>
          </div>
        </div>
        {payMethod==="bank" && (
          <div style={{display:"grid",gridTemplateColumns:po.ref?"1fr 1fr":"1fr",gap:12,marginBottom:12}}>
            <div>
              <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Bank</div>
              <select data-pt="edit-bank" value={selBankId} onChange={e=>setSelBankId(e.target.value)} style={fld}>
                <option value="">— Select Bank —</option>
                {allBanks.filter(b=>b.status!=="inactive").map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
            {po.ref&&<div>
              <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Ref No.</div>
              <input data-pt="edit-chq" value={chequeNo} onChange={e=>setChequeNo(e.target.value)} maxLength={40} placeholder="Optional" style={fld}/>
            </div>}
          </div>
        )}
        <div style={{marginBottom:16}}>
          <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Note</div>
          <input defaultValue={noteRef.current} onChange={e=>noteRef.current=e.target.value}
            placeholder="Note…" style={fld}/>
        </div>
        <ErrBox msg={err}/>
        <Btn onClick={save} style={{background:"#1769e0"}} size="md">{saving?"Saving...":"Update Transaction"}</Btn>
      </div>
    </div>
  );
}
