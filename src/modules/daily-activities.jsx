// AryanaSoft: module "daily-activities" (auto-split from the original single file; code unchanged)

import { ChevronDown } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { r2 } from "./bill-common.jsx";
import { PanelKpiStrip, SOA_CARD, SoaStamp } from "./customer-soa.jsx";
import { rangeFromFor } from "./dashboard.jsx";
import { isoToLocalDate, todayS } from "./dates-entries.jsx";
import { ByLine, CancelTag, DB, WasAmt, storageUsage } from "./db.jsx";
import { expCancelKey } from "./expenses.jsx";
import { rpCompact, rpNice } from "./financial-reports.jsx";
import { DateTimeCell, fmtAmt, fmtDate, fmtDateTime } from "./format-utils.jsx";
import { fifoState, stockAdjustments } from "./inventory-core.jsx";
import { C } from "./layout.jsx";
import { calcCustomerDisplayBalance, calcSupplierDisplayBalance } from "./ledger.jsx";
import { buildReportHTML, openPrintWindow } from "./print.jsx";
import { retCancelKey } from "./sale-return.jsx";
import { DateChips, useBackState } from "./shell-widgets.jsx";
import { Empty, Modal, PrintBtn, TD, TR, Tbl } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// DAILY ACTIVITIES MODULE
// ══════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════
// Daily Activities (Day Book): every entry of the day, cash and bank apart, credit bills included. Display only.
// ══════════════════════════════════════════════════════════════
export const DA_OPT_DEFAULTS={amount:true,bankCols:true,cancelled:true,bankRows:true,audit:true,chips:true,search:true,summary:true,csv:true,print:true};

const dayOpts=()=>({...DA_OPT_DEFAULTS,...(DB.getObj("company").dayOpts||{}),amount:true,bankCols:true});

const DA_CATS=[["all","All"],["sales","Sales"],["purchases","Purchases"],["returns","Returns"],["payments","Payments"],["expenses","Expenses"],["other","Other"]];

export function buildDayRows(o){
  const rows=[]; const banks=DB.get("banks")||[];
  const bn=id=>banks.find(b=>b.id===id)?.name||"";
  const num=v=>Number(v)||0;
  const push=r=>rows.push({amount:0,cashIn:0,cashOut:0,bankIn:0,bankOut:0,bank:"",note:"",...r});
  const billMoney=b=>{ const bank=num(b.bankAmt); const cash=(b.cashAmt!==undefined&&b.cashAmt!==null)?num(b.cashAmt):Math.max(0,r2(num(b.netPaid)-bank)); return {cash,bank}; };
  const billBank=b=>(Array.isArray(b.bankSplits)&&b.bankSplits.length?[...new Set(b.bankSplits.map(x=>bn(x.bankId)).filter(Boolean))].join(", "):bn(b.bankId));
  const payBank=p=>(p.bankId||p.method==="bank")?(p.bankName||bn(p.bankId)||"Bank"):"";
  const mv=(isIn,amt,bankName)=>{ const b=!!bankName; return isIn?{cashIn:b?0:amt,bankIn:b?amt:0}:{cashOut:b?0:amt,bankOut:b?amt:0}; };
  // bills
  (DB.get("bills")||[]).forEach(b=>{
    const sale=b.type==="sale"; const {cash,bank}=billMoney(b);
    push({by:b,date:b.date,createdAt:b.createdAt,cat:sale?"sales":"purchases",title:`${sale?"Sale":"Purchase"} Bill #${b.no}`,
      account:(sale?b.customerName:b.supplierName)||"—",amount:num(b.netTotal),bank:billBank(b),note:b.comments||b.note||"",
      ...(sale?{cashIn:cash,bankIn:bank}:{cashOut:cash,bankOut:bank}),
      ...(sale?{debit:num(b.netTotal),credit:r2(cash+bank)}:{credit:num(b.netTotal),debit:r2(cash+bank)}),sourceType:sale?"sale_bill":"purchase_bill",sourceId:b.id});
  });
  // cancelled entries: one row each, 0 in / 0 out, the old amount only as "was X" (never counted)
  (DB.get("cancelled_bills")||[]).forEach(b=>{
    const sale=b.type==="sale";
    push({by:b,date:b.date,createdAt:b.createdAt,cat:sale?"sales":"purchases",title:`${sale?"Sale":"Purchase"} Bill #${b.no}`,
      account:(sale?b.customerName:b.supplierName)||"—",amount:0,was:num(b.netTotal),bank:billBank(b),cancelled:true,
      note:`Cancelled. Reason: ${b.cancelReason||"—"}`});
  });
  (DB.get("cancelled_payments")||[]).forEach(p=>{ const isC=(p.kind||"customer")==="customer";
    push({by:p,date:p.date,createdAt:p.createdAt,cat:"payments",title:`${isC?"Customer":"Supplier"} Payment #${p.refNo}`,account:(isC?p.customerName:p.supplierName)||"—",
      amount:0,was:num(p.amount),bank:payBank(p),cancelled:true,note:`Cancelled. Reason: ${p.cancelReason||"—"}`}); });
  [["sale","Sale Return","customerName"],["purchase","Purchase Return","supplierName"]].forEach(([k,t,f])=>(DB.get(retCancelKey(k))||[]).forEach(r=>
    push({by:r,date:r.date,createdAt:r.createdAt,cat:"returns",title:`${t} #${r.refNo}`,account:r[f]||"—",amount:0,
      was:num(r.netRefundable)||num(r.cashRefund)+num(r.bankRefund),cancelled:true,note:`Cancelled. Reason: ${r.cancelReason||"—"}`})));
  (DB.get(expCancelKey("expense"))||[]).forEach(e=>push({by:e,date:e.date,createdAt:e.createdAt,cat:"expenses",title:"Expense",account:e.title||"—",
    amount:0,was:num(e.amount),bank:payBank(e),cancelled:true,note:`Cancelled. Reason: ${e.cancelReason||"—"}`}));
  (DB.get("cancelled_dasti")||[]).filter(d=>d.kind==="cash").forEach(d=>push({by:d,date:d.date,createdAt:d.createdAt,cat:"other",title:`Dasti #${d.refNo}`,
    account:d.party||"—",amount:0,was:num(d.amount),cancelled:true,note:`Cancelled. Reason: ${d.cancelReason||"—"}`}));
  // returns
  (DB.get("sale_returns")||[]).forEach(r=>{
    push({by:r,date:r.date,createdAt:r.createdAt,cat:"returns",title:`Sale Return #${r.refNo}`,account:r.customerName||"—",
      amount:num(r.netRefundable)||num(r.cashRefund)+num(r.bankRefund),cashOut:num(r.cashRefund),bankOut:num(r.bankRefund),bank:num(r.bankRefund)>0?bn(r.bankId):"",
      credit:num(r.netRefundable)||num(r.cashRefund)+num(r.bankRefund),debit:num(r.cashRefund)+num(r.bankRefund),
      note:r.reason||"",sourceType:"sale_return",sourceId:r.id});
  });
  (DB.get("purchase_returns")||[]).forEach(r=>{
    push({by:r,date:r.date,createdAt:r.createdAt,cat:"returns",title:`Purchase Return #${r.refNo}`,account:r.supplierName||"—",
      amount:num(r.netRefundable)||num(r.cashRefund)+num(r.bankRefund),cashIn:num(r.cashRefund),bankIn:num(r.bankRefund),bank:num(r.bankRefund)>0?bn(r.bankId):"",
      debit:num(r.netRefundable)||num(r.cashRefund)+num(r.bankRefund),credit:num(r.cashRefund)+num(r.bankRefund),
      note:r.reason||"",sourceType:"purchase_return",sourceId:r.id});
  });
  // payments
  (DB.get("customer_payments")||[]).forEach(p=>{
    const isReceive=p.mode==="receive"; const bk=payBank(p);
    const title=p.viaSupplier?(isReceive?"Received payment via customer / to supplier":"Send payment via supplier / to customer"):`Customer Payment #${p.refNo}`;
    push({by:p,date:p.date,createdAt:p.createdAt,cat:"payments",title,account:p.customerName||"—",amount:num(p.amount),bank:bk,note:p.note||"",...mv(isReceive,num(p.amount),bk)});
  });
  (DB.get("supplier_payments")||[]).forEach(p=>{
    const isSend=p.mode==="send"; const bk=payBank(p);
    const title=p.method==="customer"?(isSend?"Send payment via customer / to supplier":"Received payment via supplier / to customer"):`Supplier Payment #${p.refNo}`;
    push({by:p,date:p.date,createdAt:p.createdAt,cat:"payments",title,account:p.supplierName||"—",amount:num(p.amount),bank:bk,note:p.note||"",...mv(!isSend,num(p.amount),bk)});
  });
  // dasti (cash only), assets, expenses, investments, withdrawals
  (DB.get("dasti")||[]).filter(d=>d.kind==="cash").forEach(d=>{
    push({by:d,date:d.date,createdAt:d.createdAt,cat:"other",title:`Dasti #${d.refNo}`,account:d.party||"—",amount:num(d.amount),note:d.note||"",...mv(d.direction==="in",num(d.amount),"")});
  });
  (DB.get("assets")||[]).forEach(a=>{
    const bk=payBank(a);
    push({date:a.date,createdAt:a.createdAt,cat:"other",title:"Asset",account:a.title||"—",amount:num(a.amount),bank:bk,note:a.note||"",...mv(false,num(a.amount),bk)});
    if(a.saleOut){ const sb=payBank(a.saleOut);
      push({date:a.saleOut.date,createdAt:a.saleOut.createdAt,cat:"other",title:"Asset Sale Out",account:a.title||"—",amount:num(a.saleOut.price),bank:sb,...mv(true,num(a.saleOut.price),sb)}); }
  });
  (DB.get("expenses")||[]).filter(e=>e.method!=="noncash").forEach(e=>{
    const bk=payBank(e);
    push({by:e,date:e.date,createdAt:e.createdAt,cat:"expenses",title:"Expense",account:e.title||"—",amount:num(e.amount),bank:bk,note:e.note||"",...mv(false,num(e.amount),bk)});
  });
  (DB.get("investments")||[]).forEach(x=>{
    const bk=payBank(x);
    push({date:x.date,createdAt:x.createdAt,cat:"other",title:`Investment: ${x.title}`,account:x.title||"—",amount:num(x.amount),bank:bk,note:x.note||"",...mv(true,num(x.amount),bk)});
  });
  (DB.get("withdrawals")||[]).forEach(x=>{
    const bk=payBank(x);
    push({date:x.date,createdAt:x.createdAt,cat:"other",title:`Withdrawal: ${x.title}`,account:x.title||"—",amount:num(x.amount),bank:bk,note:x.note||"",...mv(false,num(x.amount),bk)});
  });
  // bank deposits / withdrawals / transfers / reversals (one row per reference)
  if(o.bankRows&&o.bankCols){
    const RE=/^(Cash Deposit|Cash Withdrawal|Bank Transfer|Reversal)/; const g={};
    (DB.get("bank_transactions")||[]).filter(t=>RE.test(t.transaction||"")).forEach(t=>{ (g[t.ref||t.id]||(g[t.ref||t.id]={bank:[],cash:[]})).bank.push(t); });
    (DB.get("cashbook")||[]).filter(t=>RE.test(t.transaction||"")).forEach(t=>{ (g[t.ref||t.id]||(g[t.ref||t.id]={bank:[],cash:[]})).cash.push(t); });
    Object.values(g).forEach(x=>{
      const first=x.bank[0]||x.cash[0]; if(!first) return;
      const sum=(a,ty)=>a.filter(t=>t.type===ty).reduce((t,e)=>t+num(e.amount),0);
      const bi=sum(x.bank,"in"),bo=sum(x.bank,"out"),ci=sum(x.cash,"in"),co=sum(x.cash,"out");
      push({date:first.date,createdAt:first.createdAt,cat:"other",title:first.transaction==="Reversal"?`Reversal: ${(first.detail||"").replace(/^Reversal of /,"")}`:first.transaction,
        account:[...new Set(x.bank.map(t=>bn(t.bankId)).filter(Boolean))].join(" / ")||"—",amount:Math.max(bi,bo,ci,co),
        cashIn:ci,cashOut:co,bankIn:bi,bankOut:bo,bank:"",note:first.note||first.detail||""});
    });
  }
  // stock audit adjustments (value only, no cash)
  if(o.audit){ try{ stockAdjustments(()=>true).recs.forEach(a=>push({date:a.date,createdAt:a.createdAt,cat:"other",
      title:`Stock Audit ${a.type==="in"?"Gain":"Loss"}: ${a.item}`,account:a.item,amount:num(a.value),mode:"Stock",debit:a.type==="in"?0:num(a.value),credit:a.type==="in"?num(a.value):0,note:[a.reason,a.note].filter(Boolean).join(". ")})); }catch(e){} }
  rows.forEach(r=>{ const c=(r.cashIn||0)+(r.cashOut||0)>0, b=(r.bankIn||0)+(r.bankOut||0)>0;
    if(r.debit===undefined) r.debit=r2((r.cashOut||0)+(r.bankOut||0)); if(r.credit===undefined) r.credit=r2((r.cashIn||0)+(r.bankIn||0));
    if(r.cancelled){ r.debit=0; r.credit=0; }
    const bill=(r.cat==="sales"||r.cat==="purchases")&&r.amount>0&&!r.cancelled; const paid=r.sourceType==="sale_bill"?r.credit:r.sourceType==="purchase_bill"?r.debit:0;
    const parts=[c?"Cash":"",b?"Bank":"",bill&&r2(r.amount-paid)>0.004?"Credit":""].filter(Boolean);
    r.method=r.mode||(parts.length?parts.join(" + "):"—"); });
  if(!o.bankCols) rows.forEach(r=>{ r.cashIn+=r.bankIn; r.cashOut+=r.bankOut; r.bankIn=0; r.bankOut=0; });
  return rows.sort((a,b)=>(b.createdAt||b.date||"").localeCompare(a.createdAt||a.date||""));
}

export function daCsv(name,header,lines){
  const esc=v=>`"${String(v??"").replace(/"/g,'""')}"`;
  const blob=new Blob(["﻿"+[header,...lines].map(l=>l.map(esc).join(",")).join("\r\n")],{type:"text/csv;charset=utf-8"});
  const url=URL.createObjectURL(blob); const a=document.createElement("a"); a.href=url; a.download=name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(url),1500);
}


// ── Audit Log (Owner only): who created / edited / cancelled which entry ──
function auditEvents(){
  const ev=[]; const L=(k)=>DB.get(k)||[];
  const bill=b=>({mod:b.type==="sale"?"Sale Bill":"Purchase Bill",ref:"#"+b.no,party:(b.type==="sale"?b.customerName:b.supplierName)||"",amt:b.netTotal});
  // A supplier payment made "via customer" carries BOTH names; decide the kind first so the supplier row shows the supplier.
  const isSupPay=p=>p.kind==="supplier"||(!!p.supplierId&&(!p.customerId||p.method==="customer"||!!p.viaCustomer))||(!p.customerId&&!!p.supplierName);
  const pay=p=>({mod:(isSupPay(p)?"Supplier":"Customer")+" Payment",ref:p.refNo||"",party:(isSupPay(p)?(p.supplierName||p.customerName):(p.customerName||p.supplierName))||"",amt:p.amount});
  const ret=(t)=>r=>({mod:t,ref:r.refNo||"",party:r.customerName||r.supplierName||"",amt:r.netRefundable||r.cashRefund||0});
  const exp=t=>e=>({mod:t,ref:"",party:e.title||"",amt:e.amount});
  const defs=[["bills",bill],["cancelled_bills",bill],["customer_payments",p=>({...pay(p),mod:"Customer Payment"})],["supplier_payments",p=>({...pay(p),mod:"Supplier Payment"})],["cancelled_payments",pay],
    ["sale_returns",ret("Sale Return")],["purchase_returns",ret("Purchase Return")],[retCancelKey("sale"),ret("Sale Return")],[retCancelKey("purchase"),ret("Purchase Return")],
    ["expenses",exp("Expense")],[expCancelKey("expense"),exp("Expense")],["assets",exp("Asset")],["investments",exp("Investment")],["withdrawals",exp("Withdrawal")],
    ["dasti",d=>({mod:"Dasti",ref:d.refNo||"",party:d.party||"",amt:d.amount})],["cancelled_dasti",d=>({mod:"Dasti",ref:d.refNo||"",party:d.party||"",amt:d.amount})]];
  const seen=new Set();
  defs.forEach(([k,f])=>L(k).forEach(r=>{ if(!r) return; const m=f(r); const base={...m,key:k+":"+r.id};
    if(r.createdAt&&!seen.has("c"+r.id)){ seen.add("c"+r.id); ev.push({...base,at:r.createdAt,user:(r.createdBy&&r.createdBy.name)||"",action:"Created",detail:r.soaDate?`SOA date ${r.soaDate}`:""}); }
    (r.editLog||[]).forEach((e,i)=>ev.push({...base,key:base.key+":e"+i,at:e.at,user:(e.by&&e.by.name)||(r.editedBy&&r.editedBy.name)||"",action:"Edited",
      detail:(e.lines||Object.entries(e.changes||{}).map(([f,v])=>`${f}: ${v[0]} → ${v[1]}`)).join("; ")}));
    if(!(r.editLog&&r.editLog.length)&&r.editedBy&&r.editedAt) ev.push({...base,key:base.key+":e",at:r.editedAt,user:r.editedBy.name||"",action:"Edited",detail:""});
    if(r.cancelledAt) ev.push({...base,key:base.key+":x",at:r.cancelledAt,user:(r.cancelledBy&&r.cancelledBy.name)||"",action:"Cancelled",detail:r.cancelReason||""}); }));
  return ev.filter(e=>e.at).sort((a,b)=>String(b.at).localeCompare(String(a.at)));
}

// ══════════════════════════════════════════════════════════════
// HEALTH CHECK (v121) — the software checks its own books. Owner only. Read-only: it never changes data.
// ══════════════════════════════════════════════════════════════
function healthCheck(){
  const out=[]; const L=k=>DB.get(k)||[];
  const add=(id,title,items,hint)=>out.push({id,title,items,ok:items.length===0,hint:hint||""});
  const fin=v=>typeof v==="number"&&isFinite(v);
  const dupOf=(rows,keyFn,labelFn)=>{ const seen={}, bad=[]; rows.forEach(r=>{ const k=keyFn(r); if(!k) return; (seen[k]=seen[k]||[]).push(r); });
    Object.keys(seen).forEach(k=>{ if(seen[k].length>1) bad.push(labelFn(k,seen[k])); }); return bad; };
  // 1. Duplicate numbers
  { const bills=[...L("bills"),...L("cancelled_bills")];
    add("dupBill","Bill numbers are unique",dupOf(bills,b=>b.no?b.type+"|"+b.no:"",(k,r)=>`${r[0].no} used ${r.length} times`),"Two bills share one number. Open Bills Record and check the later one."); }
  { const rows=[]; [["customer","customer_payments"],["supplier","supplier_payments"]].forEach(([k,key])=>{ L(key).forEach(p=>rows.push(p)); }); L("cancelled_payments").forEach(p=>rows.push(p));
    add("dupPay","Payment numbers are unique",dupOf(rows,p=>p.refNo?String(p.refNo):"",(k,r)=>`${k} used ${r.length} times`),"Two payments share one reference number."); }
  { const rows=[...L("sale_returns"),...L("cancelled_sale_returns"),...L("purchase_returns"),...L("cancelled_purchase_returns")];
    add("dupRet","Return numbers are unique",dupOf(rows,r=>r.refNo?String(r.refNo):"",(k,r)=>`${k} used ${r.length} times`),"Two returns share one reference number."); }
  { const live=new Set(L("bills").map(b=>b.id)); const bad=L("cancelled_bills").filter(b=>live.has(b.id)).map(b=>`${b.no} is both live and cancelled`);
    add("liveCancel","No bill is both live and cancelled",bad); }
  // 2. Links that point to nothing
  { const inv=new Set(L("inventory").map(i=>i.id)), cu=new Set(L("customers").map(c=>c.id)), su=new Set(L("suppliers").map(s=>s.id)), bad=[];
    L("bills").forEach(b=>{ (b.items||[]).forEach(it=>{ if(it.itemId&&!inv.has(it.itemId)) bad.push(`${b.no}: item "${it.name||it.itemId}" no longer exists`); });
      if(b.type==="sale"&&b.customerId&&b.customerId!=="walk-in"&&!cu.has(b.customerId)) bad.push(`${b.no}: customer is missing`);
      if(b.type==="purchase"&&b.supplierId&&b.supplierId!=="walk-in"&&!su.has(b.supplierId)) bad.push(`${b.no}: supplier is missing`); });
    add("orphans","Every bill points to an existing item and party",bad,"A record refers to something that was deleted."); }
  { const bk=new Set(L("banks").map(b=>b.id)); const bad=L("bank_transactions").filter(t=>t.bankId&&!bk.has(t.bankId)).map(t=>`Bank entry ${t.ref||t.id} belongs to a missing bank`);
    add("bankOrphan","Every bank entry belongs to an existing bank",bad); }
  { const ids=new Set(L("bills").map(b=>b.id)), cn=new Set(L("cancelled_bills").map(b=>b.id)), bad=[];
    L("cashbook").forEach(e=>{ const m=/^(sale|purchase)-(?!return-)(.+)$/.exec(String(e.ref||"")); if(m&&!ids.has(m[2])&&!cn.has(m[2])) bad.push(`Cashbook entry ${e.ref} has no bill`); });
    add("cashOrphan","Every bill cash entry has its bill",bad,"Cash was recorded for a bill that is gone."); }
  // 3. Numbers must be real numbers
  { const bad=[]; L("bills").forEach(b=>{ ["netTotal","netPaid"].forEach(f=>{ if(b[f]!==undefined&&!fin(b[f])) bad.push(`${b.no}: ${f} is not a number`); }); if(fin(b.netTotal)&&b.netTotal<0) bad.push(`${b.no}: negative total`); });
    L("cashbook").forEach(e=>{ if(!fin(e.amount)||e.amount<0) bad.push(`Cashbook ${e.ref||e.id}: bad amount`); });
    L("bank_transactions").forEach(e=>{ if(!fin(e.amount)||e.amount<0) bad.push(`Bank ${e.ref||e.id}: bad amount`); });
    add("numbers","All amounts are valid numbers",bad); }
  // 4. Bank balance = opening + all bank entries
  { const tx=L("bank_transactions"), bad=[];
    L("banks").forEach(b=>{ const calc=(b.openingBalance||0)+tx.filter(t=>t.bankId===b.id).reduce((s,t)=>s+(t.type==="in"?t.amount:-t.amount),0);
      if(b.balance!==undefined&&Math.abs((b.balance||0)-calc)>0.005) bad.push(`${b.name}: saved ${fmtAmt(b.balance||0)} but entries add up to ${fmtAmt(calc)}`); });
    add("bankBal","Bank balances match their entries",bad,"The saved bank balance and the list of bank entries disagree."); }
  // 5. Stock = what the lots say, never below zero, FIFO has no open problems
  { const bad=[], neg=[], iss=[];
    L("inventory").forEach(i=>{ let st; try{ st=fifoState(i.id); }catch(e){ bad.push(`${i.name}: stock could not be calculated`); return; }
      if(Math.abs((i.stock||0)-st.stock)>1e-6) bad.push(`${i.name}: saved stock ${i.stock||0} but lots say ${st.stock}`);
      if(st.stock<-1e-6) neg.push(`${i.name}: stock is below zero (${st.stock})`);
      (st.lots||[]).forEach(l=>{ if(l.remaining<-1e-6) neg.push(`${i.name}: lot ${l.srcNo||l.id} is below zero`); });
      (Array.isArray(st.unallocated)?st.unallocated:[]).forEach(u=>iss.push(`${i.name}: ${u.no||"a sale"} sold ${u.qty} but stock did not cover it`));
      (st.issues||[]).forEach(x=>iss.push(`${i.name}: ${typeof x==="string"?x:(x.msg||x.message||"stock problem")}`)); });
    add("stockMatch","Item stock matches its stock lots",bad,"Open the item ledger of that item.");
    add("stockNeg","No item or lot is below zero",neg);
    add("stockIssues","Stock costing has no open problems",iss);
    const sl=[]; L("bills").forEach(bl=>{ if(bl.type!=="sale") return; (bl.items||[]).forEach(it=>{ if(!it.lots||!it.lots.length) return;
      const got=it.lots.reduce((t,x)=>t+(Number(x.qty)||0),0); if(Math.abs(got-(Number(it.qty)||0))>1e-6) sl.push(`${bl.no}: ${it.name||"item"} sold ${it.qty} but stock lots cover ${got}`); }); });
    add("saleLots","Every sold quantity is covered by stock lots",sl,"The bill quantity and the stock taken for it differ."); }
  // 6. Parties
  { const bad=[]; L("customers").forEach(c=>{ if(!fin(calcCustomerDisplayBalance(c.id))) bad.push(`Customer ${c.name}: balance is not a number`); });
    L("suppliers").forEach(s=>{ if(!fin(calcSupplierDisplayBalance(s.id))) bad.push(`Supplier ${s.name}: balance is not a number`); });
    add("partyBal","Every customer and supplier balance can be calculated",bad); }
  // 7. Browser storage space
  { const u=storageUsage(); add("storage",`Storage space is available (${u.pct}% used)`,u.pct>=80?[`Storage is ${u.pct}% full — download a backup now`]:[],"The browser keeps about 5 MB. Take a backup before it fills up."); }
  const bad=out.filter(c=>!c.ok);
  return {at:new Date().toISOString(),checks:out,total:out.length,bad:bad.length,ok:bad.length===0};
}

export function HealthCheckModule(){
  const [res,setRes]=useState(()=>healthCheck());
  const [open,setOpen]=useState({});
  const run=()=>{ setRes(healthCheck()); };
  const card={background:"#fff",border:"1px solid var(--as-border)",borderRadius:10,padding:"12px 14px",marginBottom:8};
  return (
    <div data-pt="health-check" style={{padding:"0 0 24px",maxWidth:860}}>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,flexWrap:"wrap",marginBottom:4}}>
        <div style={{fontSize:22,fontWeight:700,color:"var(--as-text)"}}>Health Check</div>
        <button type="button" data-pt="hc-run" onClick={run} style={{height:34,padding:"0 16px",borderRadius:8,border:"none",background:"#1769e0",color:"#fff",fontSize:13,fontWeight:600,cursor:"pointer"}}>Run check again</button>
      </div>
      <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:12}}>The software checks its own books: numbers, links, stock, banks and storage. It only reads your data and never changes it. Only the Owner can see this page.</div>
      <div data-pt="hc-summary" data-ok={res.ok?"1":"0"} style={{...card,display:"flex",alignItems:"center",gap:12,borderColor:res.ok?"#86EFAC":"#FCA5A5",background:res.ok?"#F0FDF4":"#FEF2F2"}}>
        <span style={{fontSize:26}}>{res.ok?"✓":"!"}</span>
        <div><div style={{fontSize:16,fontWeight:700,color:res.ok?"#15803d":"#B91C1C"}}>{res.ok?"All OK — no problem found":`${res.bad} of ${res.total} checks need attention`}</div>
          <div style={{fontSize:12.5,color:"var(--as-text-3)"}}>Checked {new Date(res.at).toLocaleString()}</div></div>
      </div>
      {res.checks.map(c=>(
        <div key={c.id} data-pt={"hc-"+c.id} data-ok={c.ok?"1":"0"} style={card}>
          <div style={{display:"flex",alignItems:"center",gap:10,cursor:c.ok?"default":"pointer"}} onClick={()=>{ if(!c.ok) setOpen(o=>({...o,[c.id]:!o[c.id]})); }}>
            <span style={{width:22,height:22,borderRadius:11,display:"flex",alignItems:"center",justifyContent:"center",fontSize:13,fontWeight:700,color:"#fff",background:c.ok?"#16A34A":"#DC2626",flexShrink:0}}>{c.ok?"✓":"!"}</span>
            <span style={{flex:1,fontSize:14,fontWeight:600,color:"var(--as-text)"}}>{c.title}</span>
            {!c.ok&&<span style={{fontSize:12.5,color:"#B91C1C",fontWeight:600}}>{c.items.length} found {open[c.id]?"▲":"▼"}</span>}
          </div>
          {!c.ok&&open[c.id]&&(
            <div style={{marginTop:8,paddingTop:8,borderTop:"1px solid var(--as-border)"}}>
              {c.hint&&<div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:6}}>{c.hint}</div>}
              {c.items.slice(0,50).map((x,i)=><div key={i} style={{fontSize:13,color:"var(--as-text)",padding:"2px 0"}}>• {x}</div>)}
              {c.items.length>50&&<div style={{fontSize:12.5,color:"var(--as-text-3)"}}>…and {c.items.length-50} more</div>}
            </div>)}
        </div>))}
    </div>
  );
}


export function AuditLogModule(){
  const cur=(DB.getObj("company")||{}).currency||"Rs.";
  const all=useMemo(()=>auditEvents(),[]);
  const [act,setAct]=useState("all"), [usr,setUsr]=useState("all"), [mod,setMod]=useState("all"), [q,setQ]=useState(""), [from,setFrom]=useState(""), [to,setTo]=useState(""), [lim,setLim]=useState(200);
  const users=[...new Set(all.map(e=>e.user||"—"))], mods=[...new Set(all.map(e=>e.mod))];
  const rows=all.filter(e=>(act==="all"||e.action===act)&&(usr==="all"||(e.user||"—")===usr)&&(mod==="all"||e.mod===mod)
    &&(!from||isoToLocalDate(e.at)>=from)&&(!to||isoToLocalDate(e.at)<=to)
    &&(!q||`${e.ref} ${e.party} ${e.detail} ${e.user} ${e.mod}`.toLowerCase().includes(q.toLowerCase())));
  const colr={Created:"#15803d",Edited:"#B45309",Cancelled:"#B91C1C"};
  const chip=(on,color)=>({height:30,padding:"0 12px",borderRadius:15,cursor:"pointer",fontSize:13,fontWeight:600,whiteSpace:"nowrap",border:`1px solid ${on?color:"#E5E7EB"}`,background:on?color:"#fff",color:on?"#fff":"#4B5563"});
  const fld={height:32,border:"1px solid var(--as-border)",borderRadius:6,padding:"0 8px",fontSize:13,background:"#fff",color:"var(--as-text)"};
  return (
    <div data-pt="audit-log" style={{padding:"0 0 24px"}}>
      <div style={{fontSize:22,fontWeight:700,color:"var(--as-text)",marginBottom:4}}>Audit Log</div>
      <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:12}}>Who created, edited or cancelled each entry, and when. Only the Owner can see this page.</div>
      <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center",marginBottom:12}}>
        {["all","Created","Edited","Cancelled"].map(a=><button key={a} type="button" data-pt={"al-act-"+a} onClick={()=>setAct(a)} style={chip(act===a,a==="all"?"#1769e0":colr[a])}>{a==="all"?"All":a}</button>)}
        <select data-pt="al-user" value={usr} onChange={e=>setUsr(e.target.value)} style={fld}><option value="all">All users</option>{users.map(u=><option key={u} value={u}>{u}</option>)}</select>
        <select data-pt="al-mod" value={mod} onChange={e=>setMod(e.target.value)} style={fld}><option value="all">All modules</option>{mods.map(u=><option key={u} value={u}>{u}</option>)}</select>
        <input type="date" data-pt="al-from" value={from} onChange={e=>setFrom(e.target.value)} style={fld} title="From"/>
        <input type="date" data-pt="al-to" value={to} onChange={e=>setTo(e.target.value)} style={fld} title="To"/>
        <input data-pt="al-q" value={q} onChange={e=>setQ(e.target.value)} placeholder="Search ref, party, details…" style={{...fld,width:220}}/>
        <span style={{fontSize:13,color:"var(--as-text-3)"}}>{rows.length} entries</span>
      </div>
      {rows.length===0?<Empty icon="▤" msg="No activity found."/>:(
        <table style={{width:"100%",borderCollapse:"collapse",background:"#fff",border:"1px solid var(--as-border)",borderRadius:8}}>
          <thead><tr style={{background:"var(--as-subtle)",textAlign:"left"}}>{["Date","User","Action","Module","Ref No.","Party","Details","Amount"].map(h=><th key={h} style={{padding:"8px 10px",fontSize:12.5,fontWeight:700,color:"var(--as-text-2)",textAlign:h==="Amount"?"right":h==="Date"?"center":"left"}}>{h}</th>)}</tr></thead>
          <tbody>{rows.slice(0,lim).map(e=>(
            <tr key={e.key} data-pt="al-row" style={{borderTop:"1px solid var(--as-divider)"}}>
              <td style={{padding:"7px 10px",fontSize:13,textAlign:"center",lineHeight:1.5}}><DateTimeCell date={e.at} createdAt={e.at}/></td>
              <td style={{padding:"7px 10px",fontSize:13,fontWeight:600}}>{e.user||"—"}</td>
              <td style={{padding:"7px 10px",fontSize:13,fontWeight:700,color:colr[e.action]}}>{e.action}</td>
              <td style={{padding:"7px 10px",fontSize:13}}>{e.mod}</td>
              <td style={{padding:"7px 10px",fontSize:13}}>{e.ref||"—"}</td>
              <td style={{padding:"7px 10px",fontSize:13}}>{e.party||"—"}</td>
              <td style={{padding:"7px 10px",fontSize:13,color:"var(--as-text-2)",maxWidth:360}}>{e.detail||"—"}</td>
              <td style={{padding:"7px 10px",fontSize:13,textAlign:"right"}}>{e.amt?`${cur} ${fmtAmt(e.amt)}`:"—"}</td>
            </tr>))}</tbody>
        </table>)}
      {rows.length>lim&&<div style={{textAlign:"center",marginTop:10}}><button type="button" data-pt="al-more" onClick={()=>setLim(l=>l+200)} style={{...fld,cursor:"pointer",padding:"0 16px"}}>Show more</button></div>}
    </div>
  );
}

export function DailyActivitiesModule() {
  const cur = DB.getObj("company").currency ?? "Rs.";
  const o = dayOpts();
  const [fromDate, setFromDate] = useState(()=>rangeFromFor("daily"));
  const [toDate,   setToDate]   = useState(todayS());
  const [cat, setCat] = useState("all");
  const [q, setQ] = useState("");
  const [viewBill, setViewBill] = useBackState(null);
  const [viewSaleReturn, setViewSaleReturn] = useBackState(null);
  const [viewPurReturn,  setViewPurReturn]  = useBackState(null);
  const [viewRec, setViewRec] = useState(null);

  const handleTitleClick = (r) => {
    if(r.sourceType==="sale_bill"||r.sourceType==="purchase_bill"){
      const b = (DB.get("bills")||[]).find(x=>x.id===r.sourceId);
      if(b) setViewBill(b);
    } else if(r.sourceType==="sale_return"){
      const ret = (DB.get("sale_returns")||[]).find(x=>x.id===r.sourceId);
      if(ret) setViewSaleReturn(ret);
    } else if(r.sourceType==="purchase_return"){
      const ret = (DB.get("purchase_returns")||[]).find(x=>x.id===r.sourceId);
      if(ret) setViewPurReturn(ret);
    } else setViewRec(r);
  };

  const all = buildDayRows(o);
  const inRange = all.filter(r=>(!fromDate||r.date>=fromDate)&&(!toDate||r.date<=toDate));
  const needle=q.trim().toLowerCase(); const nn=needle.replace(/[, ]/g,"");
  const filtered = inRange.filter(r=>(!o.chips||cat==="all"||r.cat===cat)
    &&(!o.search||!needle||`${r.title} ${r.account} ${r.note} ${r.bank}`.toLowerCase().includes(needle)
       ||(nn&&/^[0-9.]+$/.test(nn)&&[r.amount,r.debit,r.credit].some(v=>v>0&&String(v).includes(nn)))));
  const sum=k=>filtered.reduce((t,r)=>t+r[k],0);
  const totDebit=sum("debit"), totCredit=sum("credit");
  const money=v=>`${cur} ${fmtAmt(v)}`;
  const kpis=[{label:"Total Debit",value:money(totDebit),color:"#E05252"},{label:"Total Credit",value:money(totCredit),color:"#00A09D"},
    {label:"Transactions",value:filtered.filter(r=>!r.cancelled).length}];
  const isClickable=r=>!!r.sourceType||true;
  const fld=(x={})=>({height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 8px",fontSize:13,color:"var(--as-text)",background:"#fff",...x});
  const chip=on=>({height:28,padding:"0 12px",borderRadius:14,cursor:"pointer",fontSize:13,fontWeight:600,
    border:`1px solid ${on?"#1769e0":C.slate[200]}`,background:on?"#1769e0":"#fff",color:on?"#fff":C.slate[600]});
  const bsty={height:30,padding:"0 12px",border:`1px solid ${C.slate[200]}`,borderRadius:6,background:"#fff",color:"var(--as-text)",fontSize:13,fontWeight:600,cursor:"pointer"};
  const cols=["#","Date & Time","Title","Account","Mode","Debit","Credit"];
  const colRight=[5,6];
  const cell=v=>v>0?money(v):"—";
  const doCsv=()=>daCsv(`daily_activities_${fromDate||"all"}_${toDate||"time"}.csv`,
    ["Date","Title","Account","Mode","Debit","Credit","Bank","Note"],
    filtered.map(r=>[r.date,r.title,r.account,r.method||"",r.debit||"",r.credit||"",r.bank,r.note]));
  const doPrint=()=>openPrintWindow(buildReportHTML({
    title:"Daily Activities", fromDate, toDate,
    columns:cols.map((c,i)=>({label:c,align:i>=5?"right":undefined})),
    rows:filtered.map((r,i)=>[i+1,fmtDateTime(r.date,r.createdAt),r.title+(r.cancelled?" (cancelled)":""),r.account,r.method||"—",r.cancelled?`0 (was ${money(r.was||0)})`:cell(r.debit),r.cancelled?"—":cell(r.credit)]),
    totalRow:["","",{t:"Total",b:true},"","",{t:money(totDebit),b:true},{t:money(totCredit),b:true}],
  }),"a4");
  const gsum=(c,k)=>filtered.filter(r=>r.cat===c&&!r.cancelled).reduce((t,r)=>t+r[k],0);
  const gcnt=c=>filtered.filter(r=>r.cat===c&&!r.cancelled).length;
  const summary=[["Sales","sales"],["Purchases","purchases"],["Returns","returns"],["Payments","payments"],["Expenses","expenses"]];

  return(
    <div className="mod">
      <div style={SOA_CARD}>
        <div style={{display:"flex",alignItems:"flex-start",justifyContent:"space-between",gap:12,flexWrap:"wrap"}}>
          <div>
            <div style={{fontSize:16.5,fontWeight:700,color:"var(--as-text)"}}>Daily Activities</div>
            <div style={{fontSize:13,color:"var(--as-text-3)",marginTop:2}}>Every entry from all modules as Debit (what leaves you) and Credit (what you receive)</div>
          </div>
          <div style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}}>
            {o.search&&<input data-da="search" value={q} onChange={e=>setQ(e.target.value)} placeholder="Search title, account, amount…" style={fld({width:240})}/>}
            {o.csv&&<button type="button" data-da="csv" onClick={doCsv} style={bsty}>CSV</button>}
            {o.print&&<PrintBtn onClick={doPrint}/>}
          </div>
        </div>
        <PanelKpiStrip kpis={kpis}/>
        <div style={{display:"flex",gap:8,alignItems:"flex-end",flexWrap:"wrap",marginTop:10,paddingTop:10,borderTop:`1px solid ${C.slate[100]}`}}>
          <div><div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>From</div><input type="date" value={fromDate} onChange={e=>setFromDate(e.target.value)} style={fld({width:140})}/></div>
          <div><div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>To</div><input type="date" value={toDate} onChange={e=>setToDate(e.target.value)} style={fld({width:140})}/></div>
          <DateChips from={fromDate} to={toDate} color={C.indigo[600]} onPick={(f,t)=>{setFromDate(f);setToDate(t);}}/>
          {o.chips&&(
            <div style={{display:"flex",gap:5,alignItems:"center",flexWrap:"wrap",marginLeft:"auto",paddingBottom:1}}>
              {DA_CATS.map(([k,l])=><button key={k} type="button" data-da={"cat-"+k} onClick={()=>setCat(k)} style={chip(cat===k)}>{l}</button>)}
            </div>)}
        </div>
      </div>

      {filtered.length===0
        ? <Empty icon="📅" msg="No activities found for this period."/>
        : <Tbl headers={cols} colRight={colRight}>
              {filtered.map((r,i)=>(
                <tr key={i} data-da="row" style={{borderBottom:`1px solid ${C.slate[50]}`,background:i%2===0?"#fff":"#F9FAFB",opacity:r.cancelled?0.7:1}}
                  onMouseEnter={ev=>ev.currentTarget.style.background="#eef2ff"}
                  onMouseLeave={ev=>ev.currentTarget.style.background=i%2===0?"#fff":"#F9FAFB"}>
                  <td style={{padding:"10px 12px",color:"var(--as-text-3)",fontSize:13,fontFamily:"'Inter',system-ui,sans-serif"}}>{i+1}</td>
                  <td style={{padding:"10px 12px",color:"var(--as-text-2)",fontFamily:"'Inter',system-ui,sans-serif",whiteSpace:"nowrap"}}>
                    <DateTimeCell date={r.date} createdAt={r.createdAt}/>
                  </td>
                  <td style={{padding:"10px 12px"}}>
                    <div style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
                      <span style={{fontWeight:600,color:C.indigo[600],cursor:"pointer",textDecoration:"underline",textDecorationStyle:"dotted",textUnderlineOffset:3}}
                        onClick={()=>handleTitleClick(r)}>{r.title}</span>
                      {r.cancelled&&<span data-da="stamp"><CancelTag/></span>}
                      {o.amount&&<SoaStamp e={{sourceType:r.sourceType==="sale_bill"?"sale":r.sourceType==="purchase_bill"?"purchase":"",sourceId:r.sourceId}} o={{stamp:true}}/>}
                    </div>
                    {r.bank&&<div style={{fontSize:12,color:"var(--as-text-3)"}}>Bank: {r.bank}</div>}
                    <ByLine rec={r.by}/>
                  </td>
                  <td style={{padding:"10px 12px",color:"var(--as-text-2)"}}>{r.account}</td>
                  <td data-da="method" style={{padding:"10px 12px",color:"var(--as-text-2)",whiteSpace:"nowrap"}}>{r.method||"—"}</td>
                  {[["debit",C.red[600]],["credit",C.green[600]]].map(([k,col])=>(
                    <td key={k} data-da={"c-"+k} style={{padding:"10px 12px",textAlign:"right",fontWeight:700,fontFamily:"'Inter',system-ui,sans-serif",color:r[k]>0?col:C.slate[300]}}>
                      {r.cancelled&&k==="debit"?<><div>{money(0)}</div><WasAmt cur={cur} amount={r.was||0}/></>:cell(r[k])}</td>))}
                </tr>
              ))}
              <tr style={{background:C.indigo[50],borderTop:`2px solid ${C.indigo[100]}`}}>
                <td colSpan={5} style={{padding:"10px 12px",fontSize:13,fontWeight:700,color:"var(--as-text)"}}>Total</td>
                {[[totDebit,C.red[600]],[totCredit,C.green[600]]].map(([v,col],i)=>(
                  <td key={i} style={{padding:"10px 12px",textAlign:"right",fontSize:14,fontWeight:700,fontFamily:"'Inter',system-ui,sans-serif",color:col}}>{money(v)}</td>))}
              </tr>
          </Tbl>
      }

      {o.summary&&filtered.length>0&&(
        <div data-da="summary" style={{display:"grid",gridTemplateColumns:"repeat(5,minmax(0,1fr))",gap:8,marginTop:12}}>
          {summary.map(([l,c])=>(
            <div key={c} style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"8px 12px"}}>
              <div style={{fontSize:12.5,color:"var(--as-text-2)",fontWeight:600}}>{l}</div>
              <div style={{fontSize:14,fontWeight:700,color:"var(--as-text)",fontVariantNumeric:"tabular-nums"}}>{gcnt(c)} · {money(gsum(c,"amount"))}</div>
            </div>))}
        </div>)}

      {viewRec&&(
        <Modal title={viewRec.title} onClose={()=>setViewRec(null)} width={460}>
          <div data-da="detail" style={{display:"flex",flexDirection:"column",gap:7,fontSize:13}}>
            {[["Date",fmtDateTime(viewRec.date,viewRec.createdAt)],["Account",viewRec.account],
                            ...(viewRec.debit>0?[["Debit",money(viewRec.debit)]]:[]),...(viewRec.credit>0?[["Credit",money(viewRec.credit)]]:[]),
              ...(viewRec.bank?[["Bank",viewRec.bank]]:[]),...(viewRec.note?[["Note",viewRec.note]]:[]),
            ].map(([k,v])=>(
              <div key={k} style={{display:"flex",gap:10}}><span style={{width:90,color:"var(--as-text-3)",flexShrink:0}}>{k}:</span><span style={{fontWeight:500,color:"var(--as-text)"}}>{v}</span></div>))}
          </div>
        </Modal>)}

      {/* Sale Bill / Purchase Bill view modal */}
      {viewBill&&(
        <Modal title={`${viewBill.type==="sale"?"Sale":"Purchase"} Bill — ${viewBill.no}`}
          onClose={()=>setViewBill(null)} width={640}>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8,marginBottom:14,
            background:C.slate[50],borderRadius:8,padding:"10px 14px"}}>
            {[["Bill No",viewBill.no],["Date",fmtDateTime(viewBill.date,viewBill.createdAt)],
              [viewBill.type==="sale"?"Customer":"Supplier", viewBill.type==="sale"?viewBill.customerName:viewBill.supplierName],
              ["Phone",viewBill.phone||"—"],
              ["Net Total",`${cur} ${fmtAmt(viewBill.netTotal||0)}`],
              ["Paid",`${cur} ${fmtAmt(viewBill.netPaid||0)}`],
            ].map(([k,v])=>(
              <div key={k} style={{display:"flex",gap:6}}>
                <span style={{fontSize:13,color:"var(--as-text-3)",width:80,flexShrink:0}}>{k}:</span>
                <span style={{fontSize:13,fontWeight:500,color:"var(--as-text)"}}>{v}</span>
              </div>
            ))}
          </div>
          <Tbl headers={["Item","Qty","Rate","Amount"]} colRight={[1,2,3]}>
            {viewBill.items?.map((it,i)=>(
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
              {[["Sub Total",viewBill.subTotal||0],["Discount",viewBill.discAmt||0],
                ["Net Total",viewBill.netTotal||0],["Paid",viewBill.netPaid||0],
                ...(viewBill.remaining>0?[["Balance Due",viewBill.remaining]]:[]),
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
      )}

      {/* Sale Return view modal */}
      {viewSaleReturn&&(
        <Modal title={`Sale Return — ${viewSaleReturn.refNo}`} onClose={()=>setViewSaleReturn(null)} width={580}>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8,marginBottom:14}}>
            {[["Return Ref",viewSaleReturn.refNo],["Invoice",`#${viewSaleReturn.billNo}`],
              ["Customer",viewSaleReturn.customerName],["Date",fmtDateTime(viewSaleReturn.date,viewSaleReturn.createdAt)],
            ].map(([l,v])=>(
              <div key={l} style={{background:C.slate[50],borderRadius:6,padding:"8px 12px"}}>
                <div style={{fontSize:12,color:"var(--as-text-3)",marginBottom:2}}>{l}</div>
                <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{v}</div>
              </div>
            ))}
          </div>
          <Tbl headers={["Item","Rate","Return Qty","Return Price"]} colRight={[1,2,3]}>
            {(viewSaleReturn.items||[]).map((it,i)=>(
              <TR key={i}>
                <TD>{it.name}</TD>
                <TD right>{cur} {fmtAmt(it.rate)}</TD>
                <TD right>{it.returnQty}</TD>
                <TD right bold>{cur} {fmtAmt(it.returnPrice)}</TD>
              </TR>
            ))}
          </Tbl>
          <div style={{marginTop:10,display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:8}}>
            {[["Cash Refund",viewSaleReturn.cashRefund||0,C.green[600]],
              ["Bank Refund",viewSaleReturn.bankRefund||0,C.blue[600]],
              ["SOA Adjusted",viewSaleReturn.soaAdjust||0,C.indigo[600]]].map(([l,v,col])=>(
              <div key={l} style={{background:"#fff",border:`1px solid ${C.slate[200]}`,
                borderRadius:6,padding:"8px 12px",textAlign:"center"}}>
                <div style={{fontSize:12,color:"var(--as-text-3)",marginBottom:3}}>{l}</div>
                <div style={{fontSize:14,fontWeight:700,color:col}}>{cur} {fmtAmt(v)}</div>
              </div>
            ))}
          </div>
        </Modal>
      )}

      {/* Purchase Return view modal */}
      {viewPurReturn&&(
        <Modal title={`Purchase Return — ${viewPurReturn.refNo}`} onClose={()=>setViewPurReturn(null)} width={580}>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8,marginBottom:14}}>
            {[["Return Ref",viewPurReturn.refNo],["Bill No",`#${viewPurReturn.billNo}`],
              ["Supplier",viewPurReturn.supplierName],["Date",fmtDateTime(viewPurReturn.date,viewPurReturn.createdAt)],
            ].map(([l,v])=>(
              <div key={l} style={{background:C.slate[50],borderRadius:6,padding:"8px 12px"}}>
                <div style={{fontSize:12,color:"var(--as-text-3)",marginBottom:2}}>{l}</div>
                <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{v}</div>
              </div>
            ))}
          </div>
          <Tbl headers={["Item","Rate","Return Qty","Return Price"]} colRight={[1,2,3]}>
            {(viewPurReturn.items||[]).map((it,i)=>(
              <TR key={i}>
                <TD>{it.name}</TD>
                <TD right>{cur} {fmtAmt(it.rate)}</TD>
                <TD right>{it.returnQty}</TD>
                <TD right bold>{cur} {fmtAmt(it.returnPrice)}</TD>
              </TR>
            ))}
          </Tbl>
          <div style={{marginTop:10,display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:8}}>
            {[["Cash Received",viewPurReturn.cashRefund||0,C.green[600]],
              ["Bank Received",viewPurReturn.bankRefund||0,C.blue[600]],
              ["SOA Adjusted",viewPurReturn.soaAdjust||0,C.indigo[600]]].map(([l,v,col])=>(
              <div key={l} style={{background:"#fff",border:`1px solid ${C.slate[200]}`,
                borderRadius:6,padding:"8px 12px",textAlign:"center"}}>
                <div style={{fontSize:12,color:"var(--as-text-3)",marginBottom:3}}>{l}</div>
                <div style={{fontSize:14,fontWeight:700,color:col}}>{cur} {fmtAmt(v)}</div>
              </div>
            ))}
          </div>
        </Modal>
      )}
    </div>
  );
}


// ── P&L statement building blocks (top-level so the expand/collapse animation keeps its element) ──
// One line of the statement. With children it becomes an expandable group (click the label).
export function PlLine({label,value,color,strong,big,hint,indent,top,onClick,open,children}){
  return (
    <div>
      <div onClick={onClick} role={onClick?"button":undefined} aria-expanded={onClick?!!open:undefined}
        style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,
          padding: big?"16px 20px":strong?"13px 20px":"11px 20px", paddingLeft: indent?40:20,
          borderTop: top?"1px solid var(--as-border)":"1px solid #F3F4F6",
          background: (strong||big)?"#F9FAFB":"transparent",
          cursor: onClick?"pointer":"default", userSelect:"none"}}>
        <span style={{display:"flex",alignItems:"center",gap:8,minWidth:0,
          fontSize: big?16:indent?13.5:14.5, fontWeight:(strong||big)?700:500, color: indent?"#6B7280":"#111827"}}>
          {onClick && <ChevronDown size={16} color="#9CA3AF"
            style={{transition:"transform .2s",transform:open?"rotate(0deg)":"rotate(-90deg)",flexShrink:0}}/>}
          <span style={{overflow:"hidden",textOverflow:"ellipsis"}}>{label}</span>
          {hint && <span style={{fontSize:12.5,fontWeight:500,color:"var(--as-text-3)",whiteSpace:"nowrap"}}>{hint}</span>}
        </span>
        <span style={{fontFamily:"'Inter',system-ui,sans-serif",fontSize: big?17:strong?15:14,
          fontWeight:(strong||big)?700:500, color:color||"#111827", whiteSpace:"nowrap"}}>{value}</span>
      </div>
      {children && (
        <div style={{display:"grid",gridTemplateRows:open?"1fr":"0fr",transition:"grid-template-rows .25s ease"}}>
          <div style={{overflow:"hidden",minHeight:0,background:"#FAFAFA"}}>{children}</div>
        </div>
      )}
    </div>
  );
}


// Grouped bar chart: Revenue / Expenses / Net Profit per day (≤31 days) or month. Hover or tap a group for exact values.
export const PL_OPT_DEFAULTS={chart:true,breakdown:true,compare:true};

export const plOpts=()=>({...PL_OPT_DEFAULTS,...(DB.getObj("company").plOpts||{})});

const PL_SERIES = [
  {k:"rev",    label:"Revenue",    color:"#3B82F6"},
  {k:"exp",    label:"Expenses",   color:"#F87171"},
  {k:"profit", label:"Net Profit", color:"#22C55E"},
];

export function PlChart({data,cur,sub,H:H0=250}){
  const [hi,setHi]=useState(-1);
  const boxRef=useRef(null); const [cw,setCw]=useState(0);
  useEffect(()=>{
    const el=boxRef.current; if(!el) return;
    const read=()=>{ const w=Math.round(el.clientWidth); if(w>120) setCw(prev=>prev===w?prev:w); };
    read();
    if(typeof ResizeObserver==="undefined") return;
    const ro=new ResizeObserver(read); ro.observe(el); return ()=>ro.disconnect();
  },[]);
  const W=cw||560,H=H0,L=48,R=10,T=12,B=28;
  const all=data.flatMap(d=>[d.rev,d.exp,d.profit]);
  const hiV=Math.max(0,...all), loV=Math.min(0,...all);
  // One round step sized for the biggest bar (up OR down), so a big loss with no revenue can never create millions of ticks
  const mag=Math.max(hiV,-loV), step=rpNice(mag,true)/4;
  const top=hiV>0 ? Math.ceil(hiV/step)*step : (mag===0 ? step*4 : step);
  const bot=loV<0 ? Math.ceil(-loV/step)*step : 0;
  const span=top+bot, ph=H-T-B;
  const y=v=>T+(top-v)/span*ph;
  const gw=(W-L-R)/Math.max(data.length,1);
  const bw=Math.min(gw*0.26,22);
  const every=data.length>16?2:1;
  const ticks=[]; for(let v=-bot; v<=top+1e-9 && ticks.length<40; v+=step) ticks.push(v);
  const has=all.some(v=>v!==0);
  const fm=v=>`${v<0?"-":""}${cur} ${fmtAmt(Math.abs(v))}`;
  const h=hi>=0?data[hi]:null;
  return (
    <div style={{background:"#fff",border:"1px solid var(--as-border)",borderRadius:8,padding:"14px 16px 10px"}}>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",flexWrap:"wrap",gap:8,marginBottom:6}}>
        <div style={{display:"flex",alignItems:"baseline",gap:8}}>
          <div style={{fontSize:13,fontWeight:700,color:"var(--as-text)"}}>Revenue, Expenses & Profit</div>
          <div style={{fontSize:12.5,color:"var(--as-text-2)"}}>{sub}</div>
        </div>
        <div style={{display:"flex",gap:14}}>
          {PL_SERIES.map(sr=>(
            <span key={sr.k} style={{display:"flex",alignItems:"center",gap:5,fontSize:12.5,color:"var(--as-text-2)"}}>
              <span style={{width:10,height:10,borderRadius:2,background:sr.color,display:"inline-block"}}/>{sr.label}
            </span>
          ))}
        </div>
      </div>
      <div ref={boxRef} style={{width:"100%"}}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={cw?H:undefined} style={{display:"block"}} role="img" aria-label="Revenue, Expenses and Net Profit chart">
        {ticks.map((v,i)=>(
          <g key={i}>
            <line x1={L} x2={W-R} y1={y(v)} y2={y(v)} stroke={v===0?"#9CA3AF":"#E5E7EB"} strokeWidth="1" strokeDasharray={v===0?"0":"3 3"}/>
            <text x={L-6} y={y(v)+4} textAnchor="end" fontSize="12" fill="#6B7280">{rpCompact(v)}</text>
          </g>
        ))}
        {data.map((d,i)=>{
          const x0=L+i*gw, gx=x0+(gw-bw*3-4)/2;
          return (
            <g key={d.key} onMouseEnter={()=>setHi(i)} onMouseLeave={()=>setHi(-1)} onClick={()=>setHi(hi===i?-1:i)} style={{cursor:"pointer"}}>
              <rect x={x0} y={T} width={gw} height={ph} fill={hi===i?"#F3F4F6":"transparent"}/>
              {PL_SERIES.map((sr,j)=>{
                const v=d[sr.k]; if(!v) return null;
                const y1=y(v), y0=y(0);
                return <rect key={sr.k} x={gx+j*(bw+2)} y={Math.min(y0,y1)} width={bw}
                  height={Math.max(Math.abs(y1-y0),1.5)} rx="2" fill={sr.color}/>;
              })}
              {i%every===0 && <text x={x0+gw/2} y={H-10} textAnchor="middle" fontSize="12" fill="#6B7280">{d.label}</text>}
            </g>
          );
        })}
        {!has && <text x={(L+W-R)/2} y={T+ph/2} textAnchor="middle" fontSize="13" fill="#9CA3AF">No data for this period</text>}
        {h && (()=>{
          const tw=200, th=80;
          const cx=L+hi*gw+gw/2;
          const tx=Math.min(Math.max(cx-tw/2,L),W-R-tw);
          const ty=T+2;
          return (
            <g pointerEvents="none">
              <rect x={tx} y={ty} width={tw} height={th} rx="6" fill="#111827" opacity=".94"/>
              <text x={tx+10} y={ty+16} fontSize="12.5" fontWeight="700" fill="#fff">{h.key.length===10?fmtDate(h.key):h.label}</text>
              {PL_SERIES.map((sr,j)=>(
                <g key={sr.k}>
                  <rect x={tx+10} y={ty+25+j*16} width="8" height="8" rx="2" fill={sr.color}/>
                  <text x={tx+24} y={ty+33+j*16} fontSize="12" fill="#E5E7EB">{sr.label}</text>
                  <text x={tx+tw-10} y={ty+33+j*16} fontSize="12" fill="#fff" textAnchor="end">{fm(h[sr.k])}</text>
                </g>
              ))}
            </g>
          );
        })()}
      </svg>
      </div>
    </div>
  );
}
