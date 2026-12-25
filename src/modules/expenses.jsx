import { afterSave } from "../lib/sync.ts"; import { useSaving } from "./save-gate.jsx";
// AryanaSoft: module "expenses" (auto-split from the original single file; code unchanged)

import { useEffect, useRef, useState } from "react";
import { PayWarnBox, cancelDayMsg, payBlockMsg } from "./customer-payment.jsx";
import { SOA_CARD } from "./customer-soa.jsx";
import { daCsv } from "./daily-activities.jsx";
import { DashCard, DashGuard, DashHBars, DashKpi, dashKpiGrid, presetTab, rangeFromFor } from "./dashboard.jsx";
import { bankEntry, cashbookEntry, genId, todayS } from "./dates-entries.jsx";
import { ByCells, ByColsBtn, ColsMenu, DB, byHeads, byStamp, cancelExpenseCore, dbTxn, hidePos, reverseCashBankByRefs, useByCols, useColSet } from "./db.jsx";
import { DateTimeCell, fmtAmt, fmtDateTime, wrapText } from "./format-utils.jsx";
import { nextSort, sortRows } from "./inventory-ui.jsx";
import { C } from "./layout.jsx";
import { CUR_ID, actionLevel } from "./permissions.jsx";
import { buildReportHTML, openPrintWindow } from "./print.jsx";
import { DateChips, RowActionsMenu, useBackState } from "./shell-widgets.jsx";
import { playConfirmSound } from "./sounds-discounts.jsx";
import { Msg, useMsg } from "./toast.jsx";
import { AmountInWords, Btn, Empty, Modal, PrintBtn, TD, TR, Tbl } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// EXPENSES MODULE
// ══════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════
// EXPENSES + ASSETS: options, numbering, warnings, cancel, list panel
// ═══════════════════════════════════════════════════════════════
export const EXP_OPT_DEFAULTS={vendor:true,ref:true,funds:"warn",dup:"warn",quick:true,kpi:true,chart:true,csv:true,printList:true,cancel:true};

export const expOpts=()=>({...EXP_OPT_DEFAULTS,...(DB.getObj("company").expOpts||{})});

const expKey=k=>k==="expense"?"expenses":"assets";

export const expCancelKey=k=>k==="expense"?"cancelled_expenses":"cancelled_assets";

export function nextExpNo(kind){
  const pre=kind==="expense"?"EXP-":"AST-";
  let mx=0;
  [...(DB.get(expKey(kind))||[]),...(DB.get(expCancelKey(kind))||[])].forEach(r=>{
    const s=String(r.no||""); if(!s.startsWith(pre)) return; const m=/(\d+)$/.exec(s); if(m) mx=Math.max(mx,parseInt(m[1],10));
  });
  return pre+String(mx+1).padStart(4,"0");
}

// Warnings for a NEW entry (not shown while editing)
export function expCheck(o){
  const {kind,method,bankId,amt,title,vendor,po,editId}=o;
  const cur=DB.getObj("company").currency ?? "Rs."; const f=v=>`${cur} ${fmtAmt(v)}`;
  const r={over:"",funds:"",dup:""};
  if(!(amt>0)||editId) return r;
  if(po.funds!=="off"){
    if(method==="cash"){
      const cb=(DB.get("cashbook")||[]).reduce((s,e)=>s+(e.type==="in"?e.amount:-e.amount),0);
      if(cb<amt-0.004) r.funds=`Cash in hand is ${f(cb)}, which is less than this amount.`;
    } else if(method==="bank" && bankId){
      const b=(DB.get("banks")||[]).find(x=>x.id===bankId);
      if(b && (b.balance||0)<amt-0.004) r.funds=`${b.name} balance is ${f(b.balance||0)}, which is less than this amount.`;
    }
  }
  if(po.dup!=="off" && title){
    const t=todayS();
    const hit=(DB.get(expKey(kind))||[]).find(x=>x.date===t && x.title===title && Math.abs((x.amount||0)-amt)<0.005 && String(x.vendor||"")===String(vendor||"").trim());
    if(hit) r.dup=`The same ${kind} (${title}, ${f(amt)}) was already saved today${hit.no?` (${hit.no})`:""}.`;
  }
  return r;
}

// Edit log: list of changed fields, kept on the record
export function expLogAdd(old,neu){
  const ch={};
  ["title","note","method","amount","vendor","refText"].forEach(k=>{ const a=old[k]??"", b=neu[k]??""; if(String(a)!==String(b)) ch[k]=[a,b]; });
  return Object.keys(ch).length?[...(old.editLog||[]),{at:new Date().toISOString(),changes:ch}]:(old.editLog||[]);
}

export function reverseCashBankByRefs0(refs){
  DB.set("cashbook",(DB.get("cashbook")||[]).filter(e=>!refs.includes(e.ref)));
  const tx=DB.get("bank_transactions")||[]; const banks=DB.get("banks")||[];
  tx.filter(e=>refs.includes(e.ref)).forEach(e=>{
    const bi=banks.findIndex(b=>b.id===e.bankId);
    if(bi!==-1) banks[bi].balance=(banks[bi].balance||0)+(e.type==="in"?-e.amount:e.amount);
  });
  DB.set("bank_transactions",tx.filter(e=>!refs.includes(e.ref)));
  DB.set("banks",banks);
}

// Cancel an expense or an asset: reverses cash/bank, keeps the record as Cancelled with a reason. Same day only.
export function cancelExpenseCore0(kind,id,reason){
  const rs=String(reason||"").trim();
  if(rs.length<3) return "Please write the reason for cancelling this entry.";
  const key=expKey(kind); const rec=(DB.get(key)||[]).find(x=>x.id===id);
  if(!rec) return "Entry not found.";
  if(rec.staffRef) return "This entry belongs to Staff (salary or advance). Cancel it from the Staff page.";
  if(rec.sourceType) return "This entry was created automatically and cannot be cancelled here.";
  if(kind==="asset" && rec.status==="sold") return "This asset is sold. Cancel the sale first.";
  const dm=cancelDayMsg(rec.date); if(dm) return dm;
  const keys=[key,expCancelKey(kind),"cashbook","bank_transactions","banks"];
  const snap=Object.fromEntries(keys.map(k=>[k,JSON.stringify(DB.get(k)||[])]));
  try{
    reverseCashBankByRefs([`${kind==="expense"?"expense":"asset"}-${id}`]);
    DB.set(key,(DB.get(key)||[]).filter(x=>x.id!==id));
    DB.set(expCancelKey(kind),[...(DB.get(expCancelKey(kind))||[]),{...rec,cancelled:true,cancelReason:rs,cancelledAt:new Date().toISOString(),cancelledBy:byStamp()}]);
    return "";
  }catch(e){
    console.error("[cancelExpenseCore]",e);
    keys.forEach(k=>DB.set(k,JSON.parse(snap[k])));
    return "The entry could not be cancelled, nothing was changed.";
  }
}

// Undo an asset's Sale Out (same day only): the asset becomes Active again, the sale money entry is removed
function cancelAssetSaleCore(id,reason){
  const rs=String(reason||"").trim();
  if(rs.length<3) return "Please write the reason for cancelling this sale.";
  const all=DB.get("assets")||[]; const idx=all.findIndex(a=>a.id===id);
  if(idx===-1) return "Asset not found.";
  const a=all[idx]; if(a.status!=="sold"||!a.saleOut) return "This asset is not sold.";
  const dm=cancelDayMsg(a.saleOut.date); if(dm) return dm;
  const keys=["assets","cashbook","bank_transactions","banks"];
  const snap=Object.fromEntries(keys.map(k=>[k,JSON.stringify(DB.get(k)||[])]));
  try{
    reverseCashBankByRefs([`asset-saleout-${id}`]);
    const so=a.saleOut; const na={...a,status:"active",saleLog:[...(a.saleLog||[]),{...so,cancelReason:rs,cancelledAt:new Date().toISOString(),cancelledBy:byStamp()}]}; delete na.saleOut;
    all[idx]=na; DB.set("assets",all);
    return "";
  }catch(e){
    console.error("[cancelAssetSaleCore]",e);
    keys.forEach(k=>DB.set(k,JSON.parse(snap[k])));
    return "The sale could not be cancelled, nothing was changed.";
  }
}

export function CancelEntryModal({title,desc,confirmLabel,onClose,onSubmit,onDone}){
  const [reason,setReason]=useState(""); const [err,setErr]=useState("");
  const saving=useSaving();
  const busy=useRef(false);
  const go=async()=>{ if(busy.current) return; busy.current=true;
    try{ const e=await onSubmit(reason); if(e){ setErr(e); return; } afterSave(()=>{ playConfirmSound(); onDone(); }); }
    finally{ busy.current=false; } };
  return (
    <Modal title={title} onClose={onClose} width={500}>
      <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:10,lineHeight:1.5}}>{desc}</div>
      <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Reason (required)</div>
      <textarea data-pt="cancel-reason" value={reason} onChange={e=>{setReason(e.target.value);setErr("");}} rows={3} placeholder="e.g. Wrong category, wrong amount"
        style={{width:"100%",border:`1px solid ${err?C.red[500]:C.slate[200]}`,borderRadius:6,padding:8,fontSize:13,fontFamily:"inherit",resize:"vertical"}}/>
      {err&&<div data-pt="cancel-err" style={{fontSize:13,color:C.red[600],marginTop:6}}>{err}</div>}
      <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:12}}>
        <Btn variant="ghost" onClick={onClose}>Keep Entry</Btn>
        <Btn variant="danger" onClick={go}><span data-pt="cancel-go">{saving?"Saving...":confirmLabel}</span></Btn>
      </div>
    </Modal>);
}

function ExpViewModal({kind,rec,cur,onClose}){
  const isE=kind==="expense";
  const fl={title:"Category",note:"Note",method:"Method",amount:"Amount",vendor:isE?"Paid To":"Purchased From",refText:"Ref No."};
  const rows=[["No",rec.no||"—"],["Date",fmtDateTime(rec.date,rec.createdAt)],["Category",rec.title],[isE?"Paid To":"Purchased From",rec.vendor||"—"],["Ref No.",rec.refText||"—"],
    ["Method",rec.method==="bank"?(rec.bankName||"Bank"):"Cash"],["Note",rec.note||"—"],[isE?"Amount":"Purchase Value",`${cur} ${fmtAmt(rec.amount)}`],
    ...(rec.saleOut?[["Sold For",`${cur} ${fmtAmt(rec.saleOut.price)}`],["Gain / Loss",`${rec.saleOut.gainLoss<0?"-":"+"} ${cur} ${fmtAmt(Math.abs(rec.saleOut.gainLoss))}`],["Buyer",rec.saleOut.buyer||"—"],["Sold On",fmtDateTime(rec.saleOut.date,rec.saleOut.createdAt)]]:[]),
    ...(rec._c?[["Status","Cancelled"],["Reason",rec.cancelReason||"—"]]:[])];
  const log=rec.editLog||[];
  return (
    <Modal title={isE?"Expense Details":"Asset Details"} onClose={onClose} width={500}>
      <div data-pt="exp-view">
        {rows.map(([k,v])=>(
          <div key={k} style={{display:"flex",justifyContent:"space-between",gap:12,padding:"7px 0",borderBottom:`1px solid ${C.slate[100]}`}}>
            <span style={{fontSize:13,color:"var(--as-text-2)"}}>{k}</span>
            <span style={{fontSize:13,fontWeight:600,color:"var(--as-text)",textAlign:"right",wordBreak:"break-word"}}>{v}</span>
          </div>))}
        {log.length>0&&(
          <div data-pt="exp-log" style={{marginTop:12}}>
            <div style={{fontSize:13,fontWeight:700,color:"var(--as-text-2)",marginBottom:6}}>Edit History</div>
            {log.map((l,i)=>(
              <div key={i} style={{fontSize:13,color:"var(--as-text-2)",padding:"5px 0",borderBottom:`1px solid ${C.slate[100]}`}}>
                <span style={{color:"var(--as-text-3)"}}>{fmtDateTime((l.at||"").slice(0,10),l.at)}</span>
                {Object.entries(l.changes||{}).map(([k,[a,b]])=>(<div key={k}>{fl[k]||k}: <s>{String(a||"—")}</s> → <b>{String(b||"—")}</b></div>))}
              </div>))}
          </div>)}
      </div>
    </Modal>);
}


// One list screen for Expenses and for Assets (Assets History)
export function ExpAssetPanel({kind,cur,accent,onEdit,onSaleOut}){
  const isE=kind==="expense"; const po=expOpts();
  const eaCs=useColSet("expasset2_"+kind,["no","vendor","ref"],["no","vendor","ref"]);
  const EA_COLS=isE?[["no","No"],["vendor","Paid To"],["ref","Ref No."]]:[["no","No"],["vendor","Purchased From"]];
  const cats=DB.get(isE?"expense_categories":"asset_categories")||[];
  const [hFrom,setHFrom]=useState(()=>rangeFromFor("month")); const [hTo,setHTo]=useState(todayS());
  const [q,setQ]=useState(""); const [cat,setCat]=useState("all"); const [meth,setMeth]=useState("all"); const [stat,setStat]=useState("all");
  const [showCanc,setShowCanc]=useState(false); const [showChart,setShowChart]=useState(true);
  const [sortBy,setSortBy]=useState(null); const [sortDir,setSortDir]=useState("asc");
  const [cancelFor,setCancelFor]=useState(null); const [cancelSale,setCancelSale]=useState(null); const [viewR,setViewR]=useState(null); const [,setTick]=useState(0);
  const needle=q.trim().toLowerCase();
  const ok=r=>(!hFrom||r.date>=hFrom)&&(!hTo||r.date<=hTo)&&(cat==="all"||r.title===cat)&&(meth==="all"||r.method===meth)
    &&(isE||stat==="all"||(stat==="sold"?r.status==="sold":r.status!=="sold"))
    &&(!needle||[r.title,r.note,r.vendor,r.refText,r.no].some(v=>String(v||"").toLowerCase().includes(needle)));
  const live=(DB.get(expKey(kind))||[]).filter(ok);
  const canc=(po.cancel&&showCanc)?(DB.get(expCancelKey(kind))||[]).filter(ok).map(r=>({...r,_c:true})):[];
  const total=live.filter(r=>isE||r.status!=="sold").reduce((s,r)=>s+(r.amount||0),0);
  const cashT=live.filter(r=>r.method!=="bank").reduce((s,r)=>s+(r.amount||0),0);
  const bankT=live.filter(r=>r.method==="bank").reduce((s,r)=>s+(r.amount||0),0);
  const byCat={}; live.forEach(r=>{ byCat[r.title]=(byCat[r.title]||0)+(r.amount||0); });
  const catRows=Object.entries(byCat).map(([label,value])=>({label,value,onClick:()=>setCat(label)})).sort((a,b)=>b.value-a.value).slice(0,8);
  const sold=isE?[]:(DB.get(expKey(kind))||[]).filter(r=>r.status==="sold"&&r.saleOut&&(!hFrom||r.saleOut.date>=hFrom)&&(!hTo||r.saleOut.date<=hTo)&&(cat==="all"||r.title===cat));   // an asset sale counts on the day it was SOLD, not the day it was bought
  const soldT=sold.reduce((s,r)=>s+(r.saleOut.price||0),0); const gl=sold.reduce((s,r)=>s+(r.saleOut.gainLoss||0),0);
  const sv=(r,k)=>k==="date"?r.date+(r.createdAt||""):k==="no"?(r.no||""):k==="title"?r.title.toLowerCase():k==="vendor"?(r.vendor||"").toLowerCase():k==="note"?(r.note||""):k==="method"?(r.method==="bank"?(r.bankName||"Bank"):"Cash"):k==="ref"?(r.refText||""):k==="status"?(r.status||""):k==="amount"?(r.amount||0):k==="sale"?(r.saleOut?r.saleOut.gainLoss:-1e15):"";
  const rows=sortRows([...live,...canc],sortBy,sortDir,sv).slice();
  if(!sortBy) rows.sort((a,b)=>(b.date+(b.createdAt||"")).localeCompare(a.date+(a.createdAt||"")));
  const onSort=k=>{ const n=nextSort(sortBy,sortDir,k); setSortBy(n.by); setSortDir(n.dir); };
  const mlabel=r=>r.method==="bank"?(r.bankName||"Bank"):"Cash";
  const fmtS=v=>`${v<0?"-":"+"} ${cur} ${fmtAmt(Math.abs(v))}`;
  const doCsv=()=>daCsv(`${isE?"expenses":"assets"}.csv`,
    isE?["Date","Time","No","Category","Paid To","Note","Method","Ref No.","Amount","Status"]:["Date","Time","No","Category","Purchased From","Note","Method","Ref No.","Purchase Value","Status","Sold For","Gain / Loss"],
    rows.map(r=>isE?[r.date,(r.createdAt||"").slice(11,16),r.no||"",r.title,r.vendor||"",r.note||"",mlabel(r),r.refText||"",r.amount||0,r._c?`Cancelled: ${r.cancelReason||""}`:"Active"]
      :[r.date,(r.createdAt||"").slice(11,16),r.no||"",r.title,r.vendor||"",r.note||"",mlabel(r),r.refText||"",r.amount||0,r._c?`Cancelled: ${r.cancelReason||""}`:(r.status==="sold"?"Sold":"Active"),r.saleOut?r.saleOut.price:"",r.saleOut?r.saleOut.gainLoss:""]));
  const doPrint=()=>openPrintWindow(buildReportHTML({
    title:isE?"Expenses List":"Assets History", subLines:cat!=="all"?[`Category: ${cat}`]:[], fromDate:hFrom, toDate:hTo,
    columns:[{label:"#"},{label:"Date & Time"},{label:"No"},{label:"Title"},{label:isE?"Paid To":"Purchased From"},{label:"Method"},...(isE?[]:[{label:"Status"}]),{label:"Amount",align:"right"}],
    rows:rows.filter(r=>!r._c).map((r,i)=>[String(i+1),fmtDateTime(r.date,r.createdAt),r.no||"—",r.title,r.vendor||"—",mlabel(r),...(isE?[]:[r.status==="sold"?"Sold":"Active"]),`${cur} ${fmtAmt(r.amount)}`]),
    totalRow:[{t:isE?"Total":"Total Active",b:true,span:isE?6:7,al:"right"},{t:`${cur} ${fmtAmt(total)}`,b:true}],
  }),"a4");
  const bsty={height:30,padding:"0 12px",border:`1px solid ${C.slate[200]}`,borderRadius:6,background:"#fff",color:"var(--as-text)",fontSize:13,fontWeight:600,cursor:"pointer"};
  const chip=(on,color)=>({height:30,padding:"0 12px",borderRadius:15,cursor:"pointer",fontSize:13,fontWeight:600,whiteSpace:"nowrap",border:`1px solid ${on?color:"#E5E7EB"}`,background:on?color:"#fff",color:on?"#fff":"#4B5563"});
  const inp={height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 8px",fontSize:13,color:"var(--as-text)"};
  const GREEN="#16A34A", RED="#DC2626";
  const headers=isE?["Date","No","Category","Paid To","Note","Method","Ref No.","Amount","Actions"]:["Date","No","Category","Purchased From","Note","Method","Status","Amount","Sold For / Gain-Loss","Actions"];
  const keys=isE?["date","no","title","vendor","note","method","ref","amount",null]:["date","no","title","vendor","note","method","status","amount","sale",null];
  const dim=r=>r._c?{opacity:.55,textDecoration:"line-through"}:{};
  return (
    <div>
      {po.kpi&&(
        <DashGuard name={isE?"Expense figures":"Asset figures"}>
          <div data-pt="kpis" style={dashKpiGrid}>
            {isE?(<>
              <DashKpi dk="e-total" label="Total Expenses" value={`- ${cur} ${fmtAmt(total)}`} valueColor={total>0?RED:"#111827"} sub={`${live.length===1?"1 entry":live.length+" entries"}`}/>
              <DashKpi dk="e-cash" label="Paid in Cash" value={`${cur} ${fmtAmt(cashT)}`} sub="Cash expenses"/>
              <DashKpi dk="e-bank" label="Paid by Bank" value={`${cur} ${fmtAmt(bankT)}`} sub="Bank expenses"/>
              <DashKpi dk="e-top" label="Top Category" value={catRows[0]?catRows[0].label:"—"} sub={catRows[0]?`${cur} ${fmtAmt(catRows[0].value)}`:"No data"}/>
              <DashKpi dk="e-cnt" label="Entries" value={String(live.length)} sub={canc.length?`${canc.length} cancelled shown`:"In this period"}/>
            </>):(<>
              <DashKpi dk="a-active" label="Active Assets Value" value={`${cur} ${fmtAmt(total)}`} sub={`${live.filter(r=>r.status!=="sold").length} active`}/>
              <DashKpi dk="a-sold" label="Sold" value={`${cur} ${fmtAmt(soldT)}`} sub={`${sold.length} sold`}/>
              <DashKpi dk="a-gl" label="Gain / Loss on Sale" value={`${gl<0?"-":gl>0?"+":""} ${cur} ${fmtAmt(Math.abs(gl))}`.trim()} valueColor={gl<-0.004?RED:gl>0.004?GREEN:"#111827"} sub={gl<-0.004?"Loss":gl>0.004?"Gain":"Even"}/>
              <DashKpi dk="a-cnt" label="Assets" value={String(live.length)} sub={canc.length?`${canc.length} cancelled shown`:"In this period"}/>
            </>)}
          </div>
        </DashGuard>)}
      <div style={{...SOA_CARD,marginTop:12}}>
        <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,flexWrap:"wrap"}}>
          <div>
            <div style={{fontSize:16.5,fontWeight:700,color:"var(--as-text)"}}>{isE?"Expenses List":"Assets History"}</div>
            <div data-pt="count" style={{fontSize:13,color:"var(--as-text-3)",marginTop:1}}>{rows.length} entr{rows.length===1?"y":"ies"}</div>
          </div>
          <div style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}}>
            <input data-pt="search" value={q} onChange={e=>setQ(e.target.value)} placeholder="Category, name, note, ref…" style={{...inp,width:220}}/>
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
          <select data-pt="cat" value={cat} onChange={e=>setCat(e.target.value)} style={inp}>
            <option value="all">All categories</option>{cats.map(c=><option key={c.id} value={c.title}>{c.title}</option>)}
          </select>
          {[["all","All methods"],["cash","Cash"],["bank","Bank"]].map(([v,l])=>(<button key={v} type="button" data-pt={"meth-"+v} onClick={()=>setMeth(v)} style={chip(meth===v,accent)}>{l}</button>))}
          {!isE&&[["all","All"],["active","Active"],["sold","Sold"]].map(([v,l])=>(<button key={v} type="button" data-pt={"stat-"+v} onClick={()=>setStat(v)} style={chip(stat===v,"#6B7280")}>{l}</button>))}
          {po.cancel&&<button type="button" data-pt="show-cancelled" onClick={()=>setShowCanc(!showCanc)} style={chip(showCanc,"#6B7280")}>Show cancelled</button>}
          {po.chart&&<button type="button" data-pt="chart-toggle" onClick={()=>setShowChart(!showChart)} style={chip(showChart,"#6B7280")}>By Category</button>}
          <ColsMenu cs={eaCs} all={EA_COLS}/>
        </div>
      </div>
      {po.chart&&showChart&&(
        <div data-pt="chart" style={{marginTop:10}}>
          <DashGuard name="Category chart">
            <DashCard title={isE?"Expenses by Category":"Assets by Category"} sub="Click a bar to filter" auto>
              <DashHBars rows={catRows} cur={cur} color={accent} empty="No entries in this period"/>
            </DashCard>
          </DashGuard>
        </div>)}
      <div style={{marginTop:10}}>
        {rows.length===0?<Empty icon="🧾" msg={isE?"No expenses found for this filter.":"No assets found for this filter."}/>:(
          <Tbl headers={headers} colRight={isE?[7]:[7,8]} hide={hidePos(eaCs,isE?{no:2,vendor:4,ref:7}:{no:2,vendor:4})} sort={{keys,by:sortBy,dir:sortDir,onSort}}>
            {rows.map(r=>{
              const acts=[];
              if(!r._c){
                if(isE){ acts.push({label:"Edit",onClick:()=>onEdit(r),bg:C.indigo[50],color:C.indigo[600]}); }
                else if(r.status!=="sold"){ acts.push({label:"Edit",onClick:()=>onEdit(r),bg:C.indigo[50],color:C.indigo[600]},{label:"Sale Out",onClick:()=>onSaleOut(r),bg:"#fffbeb",color:"#b45309"}); }
                if(po.cancel){
                  if(!isE&&r.status==="sold"){ if(!cancelDayMsg(r.saleOut?.date)) acts.push({label:"Cancel Sale",onClick:()=>setCancelSale(r),bg:"#fffbeb",color:"#b45309"}); }
                  else if(!cancelDayMsg(r.date)&&!r.sourceType) acts.push({label:"Cancel",onClick:()=>setCancelFor(r),bg:"#fef2f2",color:C.red[600]});
                }
              }
              return (
              <TR key={(r._c?"c":"r")+r.id}>
                <TD muted><span style={dim(r)}><DateTimeCell date={r.date} createdAt={r.createdAt}/></span></TD>
                <TD><button type="button" data-pt="ref" onClick={()=>setViewR(r)} title="Open details"
                  style={{...dim(r),background:"none",border:"none",padding:0,cursor:"pointer",color:accent,fontWeight:600,fontSize:13,fontFamily:"inherit"}}>{r.no||"Open"}</button></TD>
                <TD bold><span style={dim(r)}>{r.title}</span>{r._c&&<span style={{marginLeft:6,fontSize:11.5,fontWeight:700,color:"var(--as-text-2)"}}>CANCELLED</span>}</TD>
                <TD><span style={{...dim(r),fontSize:13,color:"var(--as-text-2)"}}>{r.vendor||"—"}</span></TD>
                <TD><div style={{...dim(r),fontSize:13,color:"var(--as-text-2)",whiteSpace:"pre-wrap",lineHeight:1.45,maxWidth:260}}>
                  {r._c?`Cancelled: ${r.cancelReason||""}`:(r.note?wrapText(r.note,[40,40,40]).join("\n"):"—")}</div></TD>
                <TD><span style={{...dim(r),fontSize:13,color:"var(--as-text-2)"}}>{mlabel(r)}</span></TD>
                {isE
                  ?<TD><span style={{...dim(r),fontSize:13,color:"var(--as-text-2)"}}>{r.refText||"—"}</span></TD>
                  :<TD>{r.status==="sold"
                    ?<span style={{background:"#f0fdf4",color:C.green[600],borderRadius:4,padding:"2px 8px",fontSize:12.5,fontWeight:600}}>Sold</span>
                    :<span style={{background:"#fffbeb",color:"#b45309",borderRadius:4,padding:"2px 8px",fontSize:12.5,fontWeight:600}}>Active</span>}</TD>}
                <TD right bold color={isE?C.red[600]:"#b45309"}><span data-pt="amt" style={dim(r)}>{isE?`- ${cur} ${fmtAmt(r.amount)}`:`${cur} ${fmtAmt(r.amount)}`}</span></TD>
                {!isE&&<TD right>{r.saleOut
                  ?<div style={dim(r)}><div style={{fontSize:13,color:"var(--as-text-2)"}}>{cur} {fmtAmt(r.saleOut.price)}</div>
                    <div data-pt="gl" style={{fontSize:13,fontWeight:700,color:r.saleOut.gainLoss<0?RED:GREEN}}>{fmtS(r.saleOut.gainLoss)}</div></div>
                  :<span style={{color:C.slate[300]}}>—</span>}</TD>}
                <TD>{acts.length>0&&<RowActionsMenu entryDate={r.date} actions={acts}/>}</TD>
              </TR>);})}
          </Tbl>)}
      </div>
      {cancelFor&&<CancelEntryModal title={`Cancel ${isE?"Expense":"Asset"} ${cancelFor.no||""}`} confirmLabel={isE?"Cancel Expense":"Cancel Asset"}
        desc={<>This reverses the {cancelFor.method==="bank"?"bank":"cash"} entry of <b>{cur} {fmtAmt(cancelFor.amount)}</b>. The entry stays in the list as <b>Cancelled</b> with your reason. This cannot be undone.</>}
        onClose={()=>setCancelFor(null)} onSubmit={rs=>cancelExpenseCore(kind,cancelFor.id,rs)} onDone={()=>{setCancelFor(null);setTick(t=>t+1);}}/>}
      {cancelSale&&<CancelEntryModal title={`Cancel Sale of ${cancelSale.title}`} confirmLabel="Cancel Sale"
        desc={<>The sale money entry of <b>{cur} {fmtAmt(cancelSale.saleOut?.price)}</b> is reversed and the asset becomes <b>Active</b> again.</>}
        onClose={()=>setCancelSale(null)} onSubmit={rs=>cancelAssetSaleCore(cancelSale.id,rs)} onDone={()=>{setCancelSale(null);setTick(t=>t+1);}}/>}
      {viewR&&<ExpViewModal kind={kind} rec={viewR} cur={cur} onClose={()=>setViewR(null)}/>}
    </div>);
}


function topCatTitles(kind,categories){
  const cnt={}; (DB.get(expKey(kind))||[]).forEach(e=>{ cnt[e.title]=(cnt[e.title]||0)+1; });
  return categories.map(c=>c.title).sort((a,b)=>(cnt[b]||0)-(cnt[a]||0)).slice(0,5);
}

export const expExtraRow=(o)=>{ // helper used by both entry forms: second row (vendor + reference), warnings and quick categories
  const {po,kind,vendor,setVendor,refText,setRefText,chk,editId,categories,setTitle,fld}=o;
  const isE=kind==="expense";
  const lab={fontSize:12.5,color:"var(--as-text-2)",marginBottom:3};
  const quick=(po.quick&&!editId&&categories.length>1)?topCatTitles(kind,categories):[];
  return (
    <div>
      {(po.vendor||po.ref)&&(
        <div style={{display:"grid",gridTemplateColumns:"1.5fr 1.5fr",gap:8,marginTop:10}}>
          {po.vendor&&(<div><div style={lab}>{isE?"Paid To (optional)":"Purchased From (optional)"}</div>
            <input data-pt="vendor" value={vendor} onChange={e=>setVendor(e.target.value)} maxLength={60} placeholder={isE?"Person or shop paid":"Seller or shop"} style={fld({width:"100%"})}/></div>)}
          {po.ref&&(<div><div style={lab}>Reference / Bill No (optional)</div>
            <input data-pt="refno" value={refText} onChange={e=>setRefText(e.target.value)} maxLength={40} placeholder="Bill, cheque or transaction no." style={fld({width:"100%"})}/></div>)}
        </div>)}
      <div style={{marginTop:(chk.funds||chk.dup)?10:0}}><PayWarnBox c={{over:"",funds:chk.funds,dup:chk.dup}} po={po}/></div>
      {quick.length>0&&(
        <div data-pt="quick-cats" style={{display:"flex",gap:6,flexWrap:"wrap",marginTop:10,alignItems:"center"}}>
          <span style={{fontSize:12.5,color:"var(--as-text-2)"}}>Quick:</span>
          {quick.map(c=>(<button key={c} type="button" data-pt="qc" onClick={()=>setTitle(c)}
            style={{height:26,padding:"0 10px",borderRadius:13,cursor:"pointer",fontSize:13,fontWeight:600,border:`1px solid ${C.slate[200]}`,background:"#fff",color:"var(--as-text-2)"}}>{c}</button>))}
        </div>)}
    </div>);
};


export function ExpensesModule() {
  const [tab, setTab] = useBackState(()=>presetTab("daily")); // "daily" | "list" | "categories"
  const [editReq,setEditReq]=useState(null);

  const tabSt = active => ({
    padding:"8px 20px", border:"none", cursor:"pointer",
    fontSize:14, fontWeight:600, borderRadius:"8px 8px 0 0",
    background: active ? "#0d9488" : "transparent",
    color: active ? "#fff" : C.slate[500],
    transition:"all 0.2s",
  });

  return(
    <div className="mod">
      <div style={{display:"flex",gap:4,borderBottom:`2px solid ${C.slate[200]}`,marginBottom:16}}>
        <button style={tabSt(tab==="daily")}      onClick={()=>setTab("daily")}>Daily Expenses</button>
        <button style={tabSt(tab==="list")}       onClick={()=>setTab("list")}>Expenses List</button>
        <button style={tabSt(tab==="categories")} onClick={()=>setTab("categories")}>Expenses Categories</button>
      </div>

      {tab==="daily"      && <DailyExpensesTab editReq={editReq} onEditDone={()=>setEditReq(null)}/>}
      {tab==="list"       && <ExpAssetPanel kind="expense" cur={DB.getObj("company").currency ?? "Rs."} accent="#0d9488" onEdit={r=>{setEditReq(r);setTab("daily");}}/>}
      {tab==="categories" && <ExpensesCategoriesTab/>}
    </div>
  );
}


// ── Daily Expenses Tab ────────────────────────────────────────
function DailyExpensesTab({editReq,onEditDone}) {
  const [byOn,toggleBy]=useByCols("expenses");
  const cur      = DB.getObj("company").currency ?? "Rs.";
  const allBanks = DB.get("banks")||[];
  const categories = DB.get("expense_categories")||[];
  const [title,    setTitle]    = useState("");
  const [note,     setNote]     = useState("");
  const [method,   setMethod]   = useState("cash");
  const [bankId,   setBankId]   = useState(allBanks[0]?.id||"");
  const [amount,   setAmount]   = useState("");
  const [errMsg,setErrMsg,errTick]=useMsg();
  const [editId,   setEditId]   = useState(null);
  const [list,     setList]     = useState(()=>DB.get("expenses")||[]);
  const [vendor,setVendor]=useState("");
  const [refText,setRefText]=useState("");
  const busyRef=useRef(false);
  const po=expOpts();
  const chk=expCheck({kind:"expense",method,bankId,amt:parseFloat(amount)||0,title,vendor,po,editId});

  const reload = ()=>setList([...DB.get("expenses")||[]]);

  const resetForm = ()=>{
    setTitle(""); setNote(""); setMethod("cash"); setBankId(allBanks[0]?.id||"");
    setAmount(""); setErrMsg(""); setEditId(null); setVendor(""); setRefText("");
  };

  // all-or-nothing: if anything fails half-way, every change made by this save is rolled back
  const addExpense = ()=>{ try{ dbTxn(()=>addExpenseRaw()); }catch(err){ setErrMsg("Could not save — nothing was changed. "+(err&&err.message||err)); } };
  const addExpenseRaw = ()=>{
    const amt = parseFloat(amount)||0;
    if(!title.trim()){setErrMsg("Please select a category (add one from the Categories tab).");return;}
    if(amt<=0){setErrMsg("Enter a valid amount.");return;}
    if(method==="bank"&&!bankId){setErrMsg("Please select a bank.");return;}
    if(!editId){ const bm=payBlockMsg(chk,po); if(bm){setErrMsg(bm);return;} }
    if(busyRef.current) return;
    busyRef.current=true; setTimeout(()=>{ busyRef.current=false; },700);

    const today = todayS();
    const detail = title.trim();

    if(editId){
      // EDIT — direct replace, no reversal
      const all = DB.get("expenses")||[];
      const idx = all.findIndex(e=>e.id===editId);
      if(idx===-1){setErrMsg("Expense not found.");return;}
      const old = all[idx];
      if(old.staffRef){setErrMsg("This entry belongs to Staff (salary or advance) and cannot be edited here.");return;}

      const ref = `expense-${editId}`;
      const origDate = old.date || today; // preserve the expense's original date — editing must not shift it
      const origCreatedAt = old.createdAt || new Date().toISOString(); // preserve original time too
      // Reverse old cash/bank impact then re-apply with new values
      const allCash=DB.get("cashbook")||[];
      const cashKept=allCash.filter(e=>e.ref!==ref);
      const allBankTx=DB.get("bank_transactions")||[];
      const oldBankE=allBankTx.filter(e=>e.ref===ref);
      const bankKept=allBankTx.filter(e=>e.ref!==ref);
      const banksDB=DB.get("banks")||[];
      oldBankE.forEach(e=>{
        const bi=banksDB.findIndex(b=>b.id===e.bankId);
        if(bi!==-1) banksDB[bi].balance=(banksDB[bi].balance||0)+e.amount; // undo "out"
      });

      if(method==="cash"){
        cashKept.push({id:genId(),type:"out",amount:amt,ref,date:origDate,
          transaction:"Expense",detail,note,createdAt:origCreatedAt});
        DB.set("cashbook",cashKept);
        DB.set("bank_transactions",bankKept);
        DB.set("banks",banksDB);
      } else {
        bankKept.push({id:genId(),bankId,type:"out",amount:amt,ref,date:origDate,
          transaction:"Expense",detail,note,createdAt:origCreatedAt});
        const bi=banksDB.findIndex(b=>b.id===bankId);
        if(bi!==-1) banksDB[bi].balance=(banksDB[bi].balance||0)-amt;
        DB.set("cashbook",cashKept);
        DB.set("bank_transactions",bankKept);
        DB.set("banks",banksDB);
      }

      all[idx]={...old,title:title.trim(),note:note.trim(),method,
        bankId:method==="bank"?bankId:null,
        bankName:method==="bank"?(allBanks.find(b=>b.id===bankId)?.name||""):null,
        amount:amt,vendor:vendor.trim(),refText:refText.trim(),updatedAt:new Date().toISOString(),
        editLog:expLogAdd(old,{title:title.trim(),note:note.trim(),method,amount:amt,vendor:vendor.trim(),refText:refText.trim()})};
      DB.set("expenses",all);
    } else {
      // NEW
      const id = genId();
      const ref = `expense-${id}`;
      const record = {
        id, title:title.trim(), note:note.trim(), method,
        bankId: method==="bank"?bankId:null,
        bankName: method==="bank"?(allBanks.find(b=>b.id===bankId)?.name||""):null,
        amount:amt, date:today, createdAt:new Date().toISOString(),
        no:nextExpNo("expense"), vendor:vendor.trim(), refText:refText.trim(),
      };
      const all=DB.get("expenses")||[]; all.push(record); DB.set("expenses",all);

      if(method==="cash"){
        cashbookEntry({type:"out",amount:amt,ref,date:today,
          transaction:"Expense",detail,note});
      } else {
        bankEntry({bankId,type:"out",amount:amt,ref,date:today,
          transaction:"Expense",detail,note});
      }
    }

    resetForm();
    reload();
  };

  const startEdit = (e)=>{
    setEditId(e.id); setTitle(e.title); setNote(e.note||"");
    setMethod(e.method); setBankId(e.bankId||allBanks[0]?.id||"");
    setAmount(String(e.amount)); setErrMsg(""); setVendor(e.vendor||""); setRefText(e.refText||"");
  };
  useEffect(()=>{ if(editReq){ startEdit(editReq); onEditDone&&onEditDone(); } },[editReq]);

  const [cancelFor,setCancelFor]=useState(null);

  const today = todayS();
  const todaysList = list.filter(e=>e.date===today);
  const sorted = [...todaysList].sort((a,b)=>(b.createdAt||b.date).localeCompare(a.createdAt||a.date));
  const total = todaysList.reduce((s,e)=>s+(e.amount||0),0);

  const fld=(x={})=>({height:34,border:`1px solid ${C.slate[200]}`,borderRadius:6,
    padding:"0 10px",fontSize:13,color:"var(--as-text)",background:"#fff",...x});

  return(
    <div>
      {/* Add Form */}
      <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,
        padding:"14px 16px",marginBottom:16}}>
        <div style={{fontSize:14,fontWeight:700,color:"var(--as-text)",marginBottom:12}}>
          {editId?"Edit Expense":"Add Expense"}
        </div>
        <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>
        <div style={{display:"grid",gridTemplateColumns:method==="bank"?"1.5fr 1.5fr 1fr 1fr 1fr auto":"1.5fr 1.5fr 1fr 1fr auto",gap:8,alignItems:"end"}}>
          <div>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Title (Category)</div>
            {categories.length===0 ? (
              <div style={{...fld({width:"100%"}),display:"flex",alignItems:"center",color:C.amber[600],fontSize:13}}>
                No categories — add one first
              </div>
            ) : (
              <select value={title} onChange={e=>setTitle(e.target.value)} style={fld({width:"100%"})}>
                <option value="">— Select Category —</option>
                {categories.map(c=><option key={c.id} value={c.title}>{c.title}</option>)}
              </select>
            )}
          </div>
          <div>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Note</div>
            <input value={note} onChange={e=>setNote(e.target.value)}
              placeholder="Optional note" style={fld({width:"100%"})}/>
          </div>
          <div>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Payment Method</div>
            <select value={method} onChange={e=>setMethod(e.target.value)} style={fld({width:"100%"})}>
              <option value="cash">Cash</option>
              <option value="bank">Bank</option>
            </select>
          </div>
          {method==="bank"&&(
            <div>
              <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Select Bank</div>
              <select value={bankId} onChange={e=>setBankId(e.target.value)} style={fld({width:"100%"})}>
                <option value="">— Select —</option>
                {allBanks.filter(b=>b.status!=="inactive").map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
          )}
          <div>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Amount</div>
            <input type="number" min={0} value={amount} onChange={e=>setAmount(e.target.value)}
              placeholder="0.00" style={fld({width:"100%"})}/>
            <AmountInWords amount={amount} cur={cur}/>
          </div>
          <button onClick={addExpense}
            style={{height:34,padding:"0 18px",background:"#0d9488",color:"#fff",
              border:"none",borderRadius:6,fontSize:13,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap"}}>
            {editId?"Update":"+ Add"}
          </button>
        </div>
        {expExtraRow({po,kind:"expense",vendor,setVendor,refText,setRefText,chk,editId,categories,setTitle,fld})}
        {editId&&(
          <div style={{marginTop:8}}>
            <button onClick={resetForm}
              style={{fontSize:13,color:"var(--as-text-2)",background:"transparent",border:"none",
                cursor:"pointer",textDecoration:"underline"}}>Cancel Edit</button>
          </div>
        )}
      </div>

      {cancelFor&&<CancelEntryModal title={`Cancel Expense ${cancelFor.no||""}`} confirmLabel="Cancel Expense"
        desc={<>This reverses the {cancelFor.method==="bank"?"bank":"cash"} entry of <b>{cur} {fmtAmt(cancelFor.amount)}</b>. The expense stays in the Expenses List as <b>Cancelled</b> with your reason.</>}
        onClose={()=>setCancelFor(null)} onSubmit={rs=>cancelExpenseCore("expense",cancelFor.id,rs)} onDone={()=>{setCancelFor(null);reload();}}/>}

      {/* List */}
      <div style={{display:"flex",justifyContent:"flex-end",marginBottom:6}}><ByColsBtn onClick={toggleBy}/></div>
      {sorted.length===0
        ? <Empty msg="No expenses recorded today. Check Expenses List for full history."/>
        : <div style={{border:`1px solid ${C.slate[200]}`,borderRadius:8,overflow:"hidden",
            boxShadow:"0 1px 2px rgba(0,0,0,0.04)"}}>
          <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
            <thead>
              <tr style={{background:C.slate[50]}}>
                {["#","Date & Time","Title","Note","Payment Method","Amount",...byHeads(byOn),"Action"].map((h,i,arr)=>(
                  <th key={h} style={{padding:"10px 12px",textAlign:i===5||i===arr.length-1?"right":"left",
                    fontWeight:600,color:"var(--as-text-2)",fontSize:13,
                    borderBottom:`1px solid ${C.slate[200]}`}}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sorted.map((e,i)=>(
                <tr key={e.id} style={{borderBottom:`1px solid ${C.slate[50]}`,background:i%2===0?"#fff":"#F9FAFB"}}>
                  <td style={{padding:"10px 12px",color:"var(--as-text-3)",fontSize:13,fontFamily:"'Inter',system-ui,sans-serif"}}>{i+1}</td>
                  <td style={{padding:"10px 12px",color:"var(--as-text-2)",fontFamily:"'Inter',system-ui,sans-serif",whiteSpace:"nowrap"}}>
                    {<DateTimeCell date={e.date} createdAt={e.createdAt}/>}
                  </td>
                  <td style={{padding:"10px 12px",fontWeight:600,color:"var(--as-text)"}}>{e.title}</td>
                  <td style={{padding:"10px 12px",fontSize:13,color:"var(--as-text-2)",fontFamily:"'Inter',system-ui,sans-serif",
                    whiteSpace:"pre-wrap",lineHeight:1.45,maxWidth:300}}>
                    {e.note ? wrapText(e.note,[40,40,40]).join("\n") : "—"}
                  </td>
                  <td style={{padding:"10px 12px",color:"var(--as-text-2)"}}>
                    {e.method==="bank"?(e.bankName||"Bank"):e.method==="noncash"?"No Cash (Discount)":"Cash"}
                  </td>
                  <td style={{padding:"10px 12px",textAlign:"right",fontWeight:700,fontFamily:"'Inter',system-ui,sans-serif",color:C.red[600]}}>
                    {cur} {fmtAmt(e.amount)}
                  </td>
                  {byOn&&<ByCells by={byOn} rec={e}/>}
                  <td style={{padding:"5px 12px",textAlign:"right",position:"relative"}}>
                    {e.sourceType==="cust_payment_discount" ? (
                      <span style={{fontSize:12,color:"var(--as-text-3)",fontStyle:"italic"}}>Auto (locked)</span>
                    ) : (
                      <RowActionsMenu entryDate={e.date} actions={[
                        {label:"Edit", onClick:()=>startEdit(e), bg:C.indigo[50], color:C.indigo[600]},
                        ...((po.cancel&&!cancelDayMsg(e.date))?[{label:"Cancel", onClick:()=>setCancelFor(e), bg:"#fef2f2", color:C.red[600]}]:[]),
                      ]}/>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr style={{background:"#fef2f2",borderTop:`2px solid #fecaca`}}>
                <td colSpan={5} style={{padding:"10px 12px",fontSize:13,fontWeight:700,color:"var(--as-text)"}}>
                  Total Today's Expenses
                </td>
                <td style={{padding:"10px 12px",textAlign:"right",fontSize:14,fontWeight:700,
                  fontFamily:"'Inter',system-ui,sans-serif",color:C.red[600]}}>
                  {cur} {fmtAmt(total)}
                </td>
                {byHeads(byOn).map((h,i)=><td key={i}/>)}
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>
      }
    </div>
  );
}


// ── Expenses List Tab (date + category filter) ───────────────
// ── Expenses Categories Tab ───────────────────────────────────
function ExpensesCategoriesTab() {
  const [title, setTitle] = useState("");
  const [errMsg,setErrMsg,errTick]=useMsg();
  const [cats, setCats] = useState(()=>DB.get("expense_categories")||[]);
  const [confirmId, setConfirmId] = useState(null);

  const reload = ()=>setCats([...DB.get("expense_categories")||[]]);

  const addCategory = ()=>{
    if(!title.trim()){setErrMsg("Enter a category title.");return;}
    const all = DB.get("expense_categories")||[];
    if(all.some(c=>c.title.toLowerCase()===title.trim().toLowerCase())){
      setErrMsg("This category already exists.");return;
    }
    all.push({id:genId(), title:title.trim(), createdAt:new Date().toISOString()});
    DB.set("expense_categories",all);
    setTitle(""); setErrMsg(""); reload();
  };

  // Removes the category from the list only (dropdowns everywhere read this same
  // list fresh) — existing expense records that reference this category are never
  // touched, so past data/reports stay intact.
  const deleteCategory = (c)=>{
    DB.set("expense_categories",(DB.get("expense_categories")||[]).filter(x=>x.id!==c.id));
    setConfirmId(null);
    reload();
  };

  return(
    <div>
      <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,
        padding:"14px 16px",marginBottom:16}}>
        <div style={{fontSize:14,fontWeight:700,color:"var(--as-text)",marginBottom:12}}>Add Category</div>
        <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>
        <div style={{display:"flex",gap:8}}>
          <input value={title} onChange={e=>setTitle(e.target.value)}
            onKeyDown={e=>e.key==="Enter"&&addCategory()}
            placeholder="e.g. Rent, Utilities, Salaries"
            style={{flex:1,height:34,border:`1px solid ${C.slate[200]}`,borderRadius:6,
              padding:"0 10px",fontSize:13,color:"var(--as-text)",background:"#fff"}}/>
          <button onClick={addCategory}
            style={{height:34,padding:"0 18px",background:"#0d9488",color:"#fff",
              border:"none",borderRadius:6,fontSize:13,fontWeight:700,cursor:"pointer"}}>+ Add</button>
        </div>
      </div>

      {cats.length===0
        ? <Empty msg="No categories yet. Add your first category."/>
        : <div style={{border:`1px solid ${C.slate[200]}`,borderRadius:8,overflow:"hidden",
            boxShadow:"0 1px 2px rgba(0,0,0,0.04)"}}>
          <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
            <thead>
              <tr style={{background:C.slate[50]}}>
                {["#","Title","Action"].map((h,i)=>(
                  <th key={h} style={{padding:"10px 12px",textAlign:i===2?"center":"left",
                    fontWeight:600,color:"var(--as-text-2)",fontSize:12.5,
                    borderBottom:`1px solid ${C.slate[200]}`,
                    textTransform:"uppercase",letterSpacing:"0.4px"}}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {cats.map((c,i)=>(
                <tr key={c.id} style={{borderBottom:`1px solid ${C.slate[50]}`,background:i%2===0?"#fff":"#F9FAFB"}}>
                  <td style={{padding:"10px 12px",color:"var(--as-text-3)",fontSize:13,fontFamily:"'Inter',system-ui,sans-serif"}}>{i+1}</td>
                  <td style={{padding:"10px 12px",fontWeight:600,color:"var(--as-text)"}}>{c.title}</td>
                  <td style={{padding:"6px 12px",textAlign:"center"}}>
                    {confirmId===c.id ? (
                      <div style={{display:"flex",gap:6,justifyContent:"center"}}>
                        <button onClick={()=>deleteCategory(c)}
                          style={{padding:"3px 10px",fontSize:13,borderRadius:6,border:"none",
                            background:C.red[600],color:"#fff",cursor:"pointer",fontWeight:600}}>Confirm</button>
                        <button onClick={()=>setConfirmId(null)}
                          style={{padding:"3px 10px",fontSize:13,borderRadius:6,border:`1px solid ${C.slate[200]}`,
                            background:"#fff",color:"var(--as-text-2)",cursor:"pointer"}}>Cancel</button>
                      </div>
                    ) : (
                      (!CUR_ID||actionLevel("Delete")===true) && <button onClick={()=>setConfirmId(c.id)}
                        style={{padding:"3px 12px",fontSize:13,borderRadius:6,border:`1px solid #fecaca`,
                          background:"#fef2f2",color:C.red[600],cursor:"pointer"}}>Delete</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      }
    </div>
  );
}
