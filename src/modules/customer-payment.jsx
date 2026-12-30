// AryanaSoft: module "customer-payment" (auto-split from the original single file; code unchanged)

import { ServerCancelPayment, ServerPaymentForm } from "./server-payment.jsx";
import { showNotice } from "./settings.jsx";
import { Printer } from "lucide-react";
import { afterSave } from "../lib/sync.ts"; import { useSaving } from "./save-gate.jsx";
import { useEffect, useRef, useState } from "react";
import { r2 } from "./bill-common.jsx";
import { SOA_CARD } from "./customer-soa.jsx";
import { daCsv } from "./daily-activities.jsx";
import { DashGuard, DashKpi, dashKpiGrid, navPreset, presetTab, rangeFromFor, setNavPreset } from "./dashboard.jsx";
import { SoaDate, bankEntry, cashbookEntry, genId, soaDateAllowed, soaDateErr, soaLogAdd, soaWarnPay, todayS } from "./dates-entries.jsx";
import { ByCells, ByLine, CancelTag, ColsMenu, DB, WasAmt, byHeads, byStamp, cancelPaymentCore, dbTxn, hidePos, modeOf, useColSet } from "./db.jsx";
import { DateTimeCell, PName, fmtAmt, fmtDate, fmtDateTime, timeAgo, wrapText } from "./format-utils.jsx";
import { nextSort, sortRows } from "./inventory-ui.jsx";
import { C } from "./layout.jsx";
import { calcCustomerDisplayBalance } from "./ledger.jsx";
import { methodLockMsg } from "./locks.jsx";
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
  { const ym=methodLockMsg(date); if(ym) return ym; }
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

const payMethodLabel=(p,isC)=>p.method==="cheque"?"Cheque":p.method==="split"?"Cash + Bank / Cheque":p.method==="bank"?(p.bankName||"Bank"):p.method==="customer"?(p.mode==="receive"?"Paid to Customer":"Paid from Customer"):(p.mode==="receive"?"Cash In":"Cash Out");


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
      {cancelFor&&cancelFor.serverPayment&&!cancelFor.viaSupplier&&<ServerCancelPayment pay={cancelFor} cur={cur} onClose={()=>setCancelFor(null)} onDone={()=>{ setCancelFor(null); setTick(t=>t+1); }}/>}
      {cancelFor&&!(cancelFor.serverPayment&&!cancelFor.viaSupplier)&&<CancelPaymentModal pay={cancelFor} kind={kind} cur={cur} onClose={()=>setCancelFor(null)} onDone={()=>{ setCancelFor(null); setTick(t=>t+1); }}/>}
      {viewP&&<PayViewModal p={viewP} kind={kind} cur={cur} onClose={()=>setViewP(null)}/>}
    </div>);
}


export function CustomerPaymentModule() { return <PaymentModule kind="customer"/>; }

// New / Edit go to the server (server-payment.jsx); the history below shows old and new entries
export function PaymentModule({ kind }) {
  const cur = DB.getObj("company").currency ?? "Rs.";
  const [view,setView] = useBackState(()=>presetTab("new"));
  const [editPay,setEditPay] = useState(null);
  const tab = v => ({ padding:"8px 14px", background:"none", border:"none", cursor:"pointer", fontSize:13, fontWeight:600,
    color: view===v ? C.indigo[600] : "var(--as-text-2)", borderBottom: view===v ? `2px solid ${C.indigo[600]}` : "2px solid transparent" });
  if(editPay) return <div className="mod"><ServerPaymentForm kind={kind} edit={editPay} onDone={()=>setEditPay(null)}/></div>;
  return (
    <div className="mod">
      <div style={{display:"flex",gap:4,borderBottom:`1px solid ${C.slate[200]}`}}>
        <button style={tab("new")} onClick={()=>setView("new")}>New Transaction</button>
        <button style={tab("history")} onClick={()=>setView("history")}>Transaction History</button>
      </div>
      {view==="new" && <ServerPaymentForm kind={kind}/>}
      {view==="history" && <PayHistoryPanel kind={kind} cur={cur} accent={C.indigo[600]}
        onEdit={p=>{ if(p.viaSupplier){ showNotice("This entry was made from a Supplier Payment. Edit it there."); return; }
          if(!p.serverPayment){ showNotice("This is an old entry. It can only be cancelled."); return; } setEditPay(p); }}/>}
    </div>);
}
