// AryanaSoft: module "bill-common" (auto-split from the original single file; code unchanged)

import { cancelPurchase, usePurchaseVersion } from "../lib/purchaseApi.ts";
import { cancelSale, useSaleVersion } from "../lib/saleApi.ts";
import { afterSave } from "../lib/sync.ts";
import { useSaving } from "./save-gate.jsx";
import { Printer } from "lucide-react";
import { useState } from "react";
import { cancelDayMsg } from "./customer-payment.jsx";
import { soaDateAllowed } from "./dates-entries.jsx";
import { DB, byStamp, cancelBillCore } from "./db.jsx";
import { fmtAmt } from "./format-utils.jsx";
import { FIFO_CONFLICTS, costLockMsg, fifoConflictMsg, fifoEnsureAllocations, fifoLotUsage, recomputeItemCost } from "./inventory-core.jsx";
import { C } from "./layout.jsx";
import { billOpts, heldBillRemove, heldBillsList } from "./print-options.jsx";
import { playConfirmSound } from "./sounds-discounts.jsx";
import { Btn, Modal } from "./ui-kit.jsx";

// ── CANCEL BILL + EDIT HISTORY ──
// A cancelled bill is moved out of "bills" into "cancelled_bills" (with its reason), and everything it touched is reversed
// (stock, cash, bank). Because it leaves "bills", SOA, P&L, Financial and Reports automatically stop counting it.
export function cancelBillCore0(billId,reason){
  const rs=String(reason||"").trim();
  if(rs.length<3) return "Please write the reason for cancelling this bill.";
  const all=DB.get("bills")||[]; const bill=all.find(b=>b.id===billId);
  if(!bill) return "Bill not found.";
  if(bill.serverSale||bill.serverPurchase) return "This bill can only be cancelled from the Bills Record.";
  { const dm=cancelDayMsg(bill.date); if(dm) return dm; }
  const isSale=bill.type==="sale";
  const lm=costLockMsg(bill.date); if(lm) return lm;
  if((DB.get(isSale?"sale_returns":"purchase_returns")||[]).some(r=>r.billId===bill.id)) return "This bill has a return against it, so it cannot be cancelled.";
  const ids=[...new Set((bill.items||[]).map(i=>i.itemId))];
  if(!isSale){
    ids.forEach(id=>fifoEnsureAllocations(id));
    for(const it of (bill.items||[])){
      const used=fifoLotUsage(it.itemId,"P|"+bill.id);
      if(used>1e-9) return `"${it.name}" — ${used} pcs from this purchase are already sold or returned, so this bill cannot be cancelled.`;
    }
  }
  const keys=["bills","stock_movements","cashbook","bank_transactions","banks","inventory","cancelled_bills","quotations"];
  const snap=Object.fromEntries(keys.map(k=>[k,JSON.stringify(DB.get(k)||[])]));
  try{
    const refs=isSale?[`sale-${bill.id}`,`edit-${bill.id}`,`ret-${bill.id}`,`ret-edit-${bill.id}`]:[`purchase-${bill.id}`,`edit-${bill.id}`];
    DB.set("stock_movements",(DB.get("stock_movements")||[]).filter(m=>m.sourceId!==bill.id));
    DB.set("cashbook",(DB.get("cashbook")||[]).filter(e=>!refs.includes(e.ref)));
    const tx=DB.get("bank_transactions")||[];
    const banks=DB.get("banks")||[];
    tx.filter(e=>refs.includes(e.ref)).forEach(e=>{ const bi=banks.findIndex(b=>b.id===e.bankId); if(bi!==-1) banks[bi].balance=(banks[bi].balance||0)+(e.type==="in"?-e.amount:e.amount); });
    DB.set("bank_transactions",tx.filter(e=>!refs.includes(e.ref)));
    DB.set("banks",banks);
    DB.set("bills",all.filter(b=>b.id!==bill.id));
    DB.set("cancelled_bills",[...(DB.get("cancelled_bills")||[]),{...bill,cancelled:true,cancelReason:rs,cancelledAt:new Date().toISOString(),cancelledBy:byStamp()}]);
    if(isSale){   // a quotation that was converted into this bill becomes open again, so it can be converted again
      const qs=DB.get("quotations")||[]; const qi=qs.findIndex(q=>q.convertedBillId===bill.id);
      if(qi!==-1){ qs[qi].status="open"; delete qs[qi].convertedBillId; DB.set("quotations",qs); }
    }
    ids.forEach(id=>recomputeItemCost(id));
    { const cm=fifoConflictMsg(ids);
      if(cm){ keys.forEach(k=>DB.set(k,JSON.parse(snap[k]))); ids.forEach(id=>{ delete FIFO_CONFLICTS[id]; recomputeItemCost(id); }); return "This bill cannot be cancelled. "+cm; } }
    return "";
  }catch(e){
    console.error("[cancelBillCore]",e);
    keys.forEach(k=>DB.set(k,JSON.parse(snap[k])));
    return "The bill could not be cancelled, nothing was changed.";
  }
}

// Plain-English list of what an edit changed (kept on the bill as editLog)
function billDiffLines(a,b,cur){
  const L=[]; const m=v=>`${cur} ${fmtAmt(v||0)}`;
  const pa=a.type==="sale"?a.customerName:a.supplierName, pb=b.type==="sale"?b.customerName:b.supplierName;
  if((pa||"")!==(pb||"")) L.push(`${a.type==="sale"?"Customer":"Supplier"}: ${pa||"—"} → ${pb||"—"}`);
  const ia=a.items||[], ib=b.items||[];
  ib.forEach(n=>{ const o=ia.find(x=>x.itemId===n.itemId&&!!x.dmg===!!n.dmg);
    if(!o){ L.push(`Item added: ${n.name} (qty ${n.qty}, rate ${fmtAmt(n.rate)})`); return; }
    if((o.qty||0)!==(n.qty||0)) L.push(`${n.name}: qty ${o.qty} → ${n.qty}`);
    if(Math.abs((o.rate||0)-(n.rate||0))>0.0001) L.push(`${n.name}: rate ${fmtAmt(o.rate)} → ${fmtAmt(n.rate)}`);
    if((o.disc||0)!==(n.disc||0)) L.push(`${n.name}: discount ${o.disc||0}% → ${n.disc||0}%`); });
  ia.forEach(o=>{ if(!ib.some(n=>n.itemId===o.itemId&&!!n.dmg===!!o.dmg)) L.push(`Item removed: ${o.name}`); });
  if(Math.abs((a.discAmt||0)-(b.discAmt||0))>0.005) L.push(`Discount: ${m(a.discAmt)} → ${m(b.discAmt)}`);
  if(Math.abs((a.extraCharges||0)-(b.extraCharges||0))>0.005) L.push(`Extra charges: ${m(a.extraCharges)} → ${m(b.extraCharges)}`);
  if(Math.abs((a.netTotal||0)-(b.netTotal||0))>0.005) L.push(`Net total: ${m(a.netTotal)} → ${m(b.netTotal)}`);
  if(Math.abs((a.netPaid||0)-(b.netPaid||0))>0.005) L.push(`Paid: ${m(a.netPaid)} → ${m(b.netPaid)}`);
  if((a.supplierInvoiceNo||"")!==(b.supplierInvoiceNo||"")) L.push(`Supplier invoice no.: ${a.supplierInvoiceNo||"—"} → ${b.supplierInvoiceNo||"—"}`);
  if((a.soaDate||"")!==(b.soaDate||"")) L.push(`SOA date: ${a.soaDate||a.date||"—"} → ${b.soaDate||b.date||"—"}`);
  if((a.comments||"")!==(b.comments||"")) L.push("Comments changed");
  return L;
}

export function withEditLog(old,nu,cur){
  const lines=billDiffLines(old,nu,cur);
  const by=byStamp();
  return {...nu,editedBy:by,editedAt:nu.updatedAt||new Date().toISOString(),editLog:[...(old.editLog||[]),{at:new Date().toISOString(),by,lines:lines.length?lines:["Saved without changes"]}]};
}

// Popup asking for the reason before a bill is cancelled
export function CancelBillModal({bill,cur,onClose,onDone}){
  const saving=useSaving();
  const [reason,setReason]=useState(""); const [err,setErr]=useState("");
  const isSale=bill.type==="sale";
  const saleV=useSaleVersion(bill), purV=usePurchaseVersion(bill);
  const version=bill.serverPurchase?purV:saleV;
  const go=async()=>{
    if(bill.serverSale||bill.serverPurchase){
      if(!version){ setErr("The server has not answered yet. Please try again."); return; }
      const r=await (bill.serverPurchase?cancelPurchase:cancelSale)(bill.id,version,reason);
      if(!r.ok){ setErr(r.error); return; }
      playConfirmSound(); onDone(); return;
    }
    const e=cancelBillCore(bill.id,reason); if(e){ setErr(e); return; } afterSave(()=>{ playConfirmSound(); onDone(); }); };
  return (
    <Modal title={`Cancel ${isSale?"Sale":"Purchase"} Bill ${bill.no}`} onClose={onClose} width={500}>
      <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:10,lineHeight:1.5}}>
        This will reverse the bill completely: stock goes back, its cash and bank entries are removed and the {isSale?"customer":"supplier"} balance is corrected.
        The bill stays in the Bills Record with status <b>Cancelled</b> and your reason. This cannot be undone.
      </div>
      <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Reason for cancelling (required)</div>
      <textarea value={reason} onChange={e=>{setReason(e.target.value);setErr("");}} rows={3} placeholder="e.g. Wrong customer, duplicate bill"
        style={{width:"100%",border:`1px solid ${err?C.red[500]:C.slate[200]}`,borderRadius:6,padding:8,fontSize:13,fontFamily:"inherit",resize:"vertical"}}/>
      {err&&<div style={{fontSize:13,color:C.red[600],marginTop:6}}>{err}</div>}
      <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:12}}>
        <Btn variant="ghost" onClick={onClose}>Keep Bill</Btn>
        <Btn variant="danger" onClick={go}>{saving?"Saving...":"Cancel Bill"}</Btn>
      </div>
    </Modal>
  );
}

// Shown on the bill detail page: cancel reason and edit history
export function BillAuditBlock({bill}){
  const log=bill.editLog||[];
  if(!bill.cancelled && log.length===0) return null;
  return (
    <div style={{marginTop:16}}>
      {bill.cancelled&&(
        <div style={{background:"#fef2f2",border:"1px solid #fecaca",borderRadius:8,padding:"10px 14px",marginBottom:10,fontSize:13,color:C.red[700]}}>
          <b>Cancelled</b> on {new Date(bill.cancelledAt).toLocaleString()} — Reason: {bill.cancelReason}
        </div>)}
      {log.length>0&&(
        <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"10px 14px"}}>
          <div style={{fontSize:12.5,fontWeight:700,color:"var(--as-text-2)",textTransform:"uppercase",letterSpacing:.5,marginBottom:6}}>Edit History</div>
          {[...log].reverse().map((e,i)=>(
            <div key={i} style={{padding:"6px 0",borderTop:i?`1px solid ${C.slate[100]}`:"none"}}>
              <div style={{fontSize:12.5,color:"var(--as-text-3)"}}>{new Date(e.at).toLocaleString()}{e.by&&e.by.name?` · ${e.by.name}`:""}</div>
              {e.lines.map((l,j)=><div key={j} style={{fontSize:13,color:"var(--as-text)"}}>• {l}</div>)}
            </div>))}
        </div>)}
    </div>
  );
}

// ── SPLIT PAYMENT: cash + one or more banks (shared by Sale Bill, Purchase Bill and both Edit forms) ──
// A bill keeps bankSplits:[{bankId,amount}] ; bankAmt is the total of all banks and bankId the first bank (older screens read those two).
export const r2=n=>Math.round((Number(n)||0)*100)/100;

// Quantity parser: accepts decimals (2.5 kg, 0.5 kg), never negative, rounded to 3 decimals so stock maths stays clean
export const qtyNum=v=>{ const n=parseFloat(v); return Number.isFinite(n)&&n>0?Math.round(n*1000)/1000:0; };

export const amtNum=v=>Math.max(0,parseFloat(v)||0);

export const splitsTotal=a=>r2((a||[]).reduce((t,r)=>t+amtNum(r.amount),0));

export const splitsFromBill=b=>Array.isArray(b&&b.bankSplits)?b.bankSplits.map(r=>({bankId:r.bankId,amount:String(r.amount)})):((b&&b.bankAmt>0&&b.bankId)?[{bankId:b.bankId,amount:String(b.bankAmt)}]:[]);

export const splitsFromSnap=sn=>Array.isArray(sn&&sn.bankSplits)?sn.bankSplits.map(r=>({bankId:r.bankId||"",amount:String(r.amount||"")})):((parseFloat(sn&&sn.bankAmt)>0&&sn.selBankId)?[{bankId:sn.selBankId,amount:String(sn.bankAmt)}]:[]);

export function cleanSplits(a){ const m=new Map(); (a||[]).forEach(r=>{ const v=amtNum(r.amount); if(!r.bankId||v<=0) return; m.set(r.bankId,r2((m.get(r.bankId)||0)+v)); }); return [...m].map(([bankId,amount])=>({bankId,amount})); }

export function splitCheck(a,netTotal){
  const rows=(a||[]).filter(r=>amtNum(r.amount)>0);
  if(rows.some(r=>!r.bankId)) return "Please select a bank for every bank amount.";
  if(splitsTotal(rows)>r2(netTotal)+0.001) return "Bank total cannot exceed the bill total.";
  return "";
}

const numKeyOnly=e=>{ if(["Backspace","Delete","Tab","ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Enter"].includes(e.key)||e.ctrlKey||e.metaKey) return; if(!/[0-9.]/.test(e.key)) e.preventDefault(); };

function SplitRows({splits,setSplits,banks,cash,netTotal}){
  const active=banks.filter(b=>b.status!=="inactive");
  const used=new Set(splits.map(r=>r.bankId).filter(Boolean));
  const setRow=(i,p)=>setSplits(splits.map((r,j)=>j===i?{...r,...p}:r));
  const others=i=>splitsTotal(splits.filter((_,j)=>j!==i));
  const canAdd=active.some(b=>!used.has(b.id));
  const addRow=()=>{ const nb=active.find(b=>!used.has(b.id)); if(nb) setSplits([...splits,{bankId:nb.id,amount:""}]); };
  const fld={height:32,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 8px",fontSize:13,background:"#fff",color:"var(--as-text)"};
  return (
    <div>
      {splits.map((r,i)=>(
        <div key={i} style={{display:"flex",gap:6,marginBottom:6,alignItems:"center"}}>
          <select value={r.bankId} onChange={e=>setRow(i,{bankId:e.target.value})} style={{...fld,flex:"1 1 0",minWidth:0}}>
            <option value="">— Select Bank —</option>
            {active.filter(b=>b.id===r.bankId||!used.has(b.id)).map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
            {r.bankId&&!active.some(b=>b.id===r.bankId)&&<option value={r.bankId}>{(banks.find(b=>b.id===r.bankId)||{}).name||"Bank"} (inactive)</option>}
          </select>
          <input value={r.amount} type="number" min={0} placeholder="0" onKeyDown={numKeyOnly} onChange={e=>setRow(i,{amount:e.target.value})}
            style={{...fld,width:110,textAlign:"right",border:`1px solid ${C.indigo[600]}`}}/>
          <button type="button" title="Fill the remaining amount" onClick={()=>setRow(i,{amount:String(Math.max(0,r2(netTotal-amtNum(cash)-others(i))))})}
            style={{...fld,padding:"0 8px",cursor:"pointer",fontWeight:600,fontSize:12.5,color:"var(--as-text-2)"}}>Rest</button>
          <button type="button" title="Remove" onClick={()=>setSplits(splits.filter((_,j)=>j!==i))}
            style={{...fld,padding:"0 9px",cursor:"pointer",color:C.red[600],fontWeight:700}}>✕</button>
        </div>))}
      <button type="button" disabled={!canAdd} onClick={addRow}
        style={{height:30,padding:"0 12px",borderRadius:6,border:`1px dashed ${canAdd?C.indigo[600]:C.slate[200]}`,background:"transparent",
          color:canAdd?C.indigo[600]:C.slate[400],cursor:canAdd?"pointer":"default",fontSize:13,fontWeight:600}}>+ Add bank</button>
      {active.length===0&&<div style={{fontSize:12.5,color:"var(--as-text-2)",marginTop:6}}>No active bank. Add a bank in Banking first.</div>}
    </div>
  );
}

// The payment box of a bill: editable Cash (+ Paid), a locked Bank Amount, and the Split Payment link / rows.
export function PayFields({cashAmt,setCashAmt,onPaid,splits,setSplits,banks,netTotal,cur,kind="in",h=30,cashLabel="Cash Payment",tight=false}){
  const classic=billOpts().splitStyle==="inline";
  const [open,setOpen]=useState(false);
  const active=banks.filter(b=>b.status!=="inactive");
  const bank=splitsTotal(splits); const cash=amtNum(cashAmt);
  const n=splits.filter(r=>amtNum(r.amount)>0).length;
  const left=r2(netTotal-cash-bank); const err=splitCheck(splits,netTotal);
  const openSplit=()=>{ if(!splits.length&&active.length) setSplits([{bankId:active[0].id,amount:""}]); setOpen(true); };
  const closeSplit=()=>{ setSplits(splits.filter(r=>amtNum(r.amount)>0)); setOpen(false); };
  const cashBox=(
    <div style={{display:"flex",gap:4}}>
      <input value={cashAmt} type="number" min={0} onKeyDown={numKeyOnly} onChange={e=>setCashAmt(e.target.value)}
        style={{flex:1,minWidth:0,height:h,border:`1px solid ${C.green[600]}`,borderRadius:6,padding:"0 7px",fontSize:13,textAlign:"right",background:"#f0fdf4",fontWeight:600,color:C.green[700]}}/>
      <button type="button" onClick={onPaid}
        style={{height:h,padding:"0 9px",background:C.green[600],color:"#fff",border:"none",borderRadius:6,fontSize:13,fontWeight:700,cursor:"pointer"}}>Paid</button>
    </div>);
  return (
    <div>
      <div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>{cashLabel}</div>
      {cashBox}
      <div style={{fontSize:12,color:"var(--as-text-2)",margin:tight?"4px 0 2px":"8px 0 2px"}}>Bank Amount</div>
      <input readOnly value={bank>0?fmtAmt(bank):""} placeholder="0" title="Use Split Payment to add banks"
        style={{width:"100%",height:h,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 8px",fontSize:13,textAlign:"right",background:C.slate[50],color:C.indigo[700],fontWeight:600}}/>
      {classic ? (
        <div style={{marginTop:6}}>
          <SplitRows splits={splits} setSplits={setSplits} banks={banks} cash={cash} netTotal={netTotal}/>
          {err&&<div style={{fontSize:12.5,color:C.red[600],marginTop:4}}>{err}</div>}
        </div>
      ) : (
        <button type="button" disabled={active.length===0} onClick={openSplit}
          style={{marginTop:tight?2:5,border:"none",background:"transparent",padding:0,cursor:active.length?"pointer":"default",fontSize:13,fontWeight:600,
            color:active.length?C.indigo[600]:C.slate[400],textDecoration:active.length?"underline":"none"}}>
          {active.length===0?"No active bank":n>0?`Split Payment (${n} bank${n>1?"s":""})`:"Split Payment"}
        </button>
      )}
      {open&&!classic&&(
        <Modal title="Split Payment" onClose={closeSplit} width={520}>
          <div style={{display:"flex",justifyContent:"space-between",marginBottom:10,fontSize:13}}>
            <span style={{color:"var(--as-text-2)"}}>Bill Total</span><b>{cur} {fmtAmt(netTotal)}</b>
          </div>
          <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Cash</div>
          <div style={{marginBottom:10}}>{cashBox}</div>
          <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Banks</div>
          <SplitRows splits={splits} setSplits={setSplits} banks={banks} cash={cash} netTotal={netTotal}/>
          <div style={{marginTop:12,paddingTop:10,borderTop:`1px solid ${C.slate[100]}`,fontSize:13}}>
            {[["Cash",cash],["Banks",bank],[kind==="in"?"Received":"Paid",r2(cash+bank)]].map(([l,v])=>(
              <div key={l} style={{display:"flex",justifyContent:"space-between",padding:"2px 0"}}><span style={{color:"var(--as-text-2)"}}>{l}</span><span style={{fontVariantNumeric:"tabular-nums"}}>{cur} {fmtAmt(v)}</span></div>))}
            <div style={{display:"flex",justifyContent:"space-between",padding:"4px 0",fontWeight:700,color:left>0?C.red[600]:left<0?"#7c3aed":C.green[600]}}>
              <span>{left<0?"Change":"Balance Due"}</span><span style={{fontVariantNumeric:"tabular-nums"}}>{cur} {fmtAmt(Math.abs(left))}</span>
            </div>
          </div>
          {err&&<div style={{fontSize:13,color:C.red[600],marginTop:6}}>{err}</div>}
          <div style={{display:"flex",justifyContent:"flex-end",marginTop:12}}>
            <Btn onClick={()=>{ if(err) return; closeSplit(); }}>Done</Btn>
          </div>
        </Modal>)}
    </div>
  );
}

export function PrintToggle({on,onToggle,accent="#1769e0",modern,extra}){
  return (
    <div style={{display:"flex",alignItems:"center",gap:8,marginTop:modern?4:10,paddingTop:modern?4:8,borderTop:`1px solid ${C.slate[100]}`}}>
      <label style={{display:"flex",alignItems:"center",gap:6,cursor:"pointer",fontSize:13,fontWeight:500,color:"var(--as-text-2)"}}>
        <Printer size={15} strokeWidth={1.8} color={C.slate[500]}/>
        <span>Print</span>
        <input type="radio" checked={!!on} readOnly onClick={onToggle} title="Print A4 when the bill is saved"
          style={{width:13,height:13,cursor:"pointer",accentColor:accent,margin:0}}/>
        <span style={{fontSize:12.5,color:"var(--as-text-2)"}}>A4</span>
      </label>
      {extra&&soaDateAllowed()&&<><span aria-hidden="true" style={{color:C.slate[300],fontSize:16,lineHeight:1,margin:"0 2px"}}>|</span>{extra}</>}
    </div>);
}

export const normInvNo=v=>String(v||"").toLowerCase().replace(/\s+/g,"");

// Popup list of parked bills (Sale or Purchase)
export function HeldBillsModal({kind,onResume,onClose,onChanged}){
  const [list,setList]=useState(()=>heldBillsList(kind));
  const [confirmId,setConfirmId]=useState(null);
  const del=id=>{ if(confirmId!==id){ setConfirmId(id); return; } heldBillRemove(id); setConfirmId(null); setList(heldBillsList(kind)); onChanged&&onChanged(); };
  return (
    <Modal title="Held Bills" onClose={onClose} width={560}>
      {list.length===0 ? <div style={{padding:"18px 0",textAlign:"center",color:"var(--as-text-3)",fontSize:13}}>No held bills.</div> : (
        <div style={{display:"grid",gap:8}}>
          {list.map(h=>(
            <div key={h.id} style={{display:"flex",alignItems:"center",gap:10,border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"8px 10px"}}>
              <div style={{flex:1,minWidth:0}}>
                <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{h.title}</div>
                <div style={{fontSize:12.5,color:"var(--as-text-3)"}}>{new Date(h.savedAt).toLocaleString()}</div>
              </div>
              <Btn size="xs" onClick={()=>onResume(h)}>Resume</Btn>
              <Btn size="xs" variant={confirmId===h.id?"danger":"ghost"} onClick={()=>del(h.id)}>{confirmId===h.id?"Confirm?":"Delete"}</Btn>
            </div>))}
        </div>)}
    </Modal>
  );
}
