// AryanaSoft: module "customers" (auto-split from the original single file; code unchanged)

import { useMemo, useRef, useState } from "react";
import { WaIcon } from "./auth-screens.jsx";
import { SOA_CARD } from "./customer-soa.jsx";
import { daCsv } from "./daily-activities.jsx";
import { DashGuard, DashKpi, dashKpiGrid, daysBetween, overdueParties, setNavPreset } from "./dashboard.jsx";
import { genId, todayS } from "./dates-entries.jsx";
import { DB } from "./db.jsx";
import { savePartner, setPartnerStatus, deletePartner, partyNet, netToSides } from "../lib/partnerApi.ts";
import { PName, fmtAmt, fmtDate } from "./format-utils.jsx";
import { PagerBar, nextSort, sortRows, usePaging } from "./inventory-ui.jsx";
import { C, QuickIcon } from "./layout.jsx";
import { calcCustomerDisplayBalance, calcSupplierDisplayBalance } from "./ledger.jsx";
import { buildReportHTML, openPrintWindow } from "./print.jsx";
import { billOpts, waLink } from "./print-options.jsx";
import { ErrBox, RowActionsMenu, useBackState } from "./shell-widgets.jsx";
import { playConfirmSound } from "./sounds-discounts.jsx";
import { SupplierFormModal } from "./suppliers.jsx";
import { Btn, Empty, Modal, PrintBtn, Tbl } from "./ui-kit.jsx";

// ── EXPORT HELPERS — usage reference ──────────────────────────
// Purchase Bill module calls:
//   purchaseBillStockIn(itemId, qty, billId, billNo, date)
// Sale Bill module calls:
//   saleBillStockOut(itemId, qty, billId, billNo, date)
// Dasti/Return modules call:
//   stockMovement({ itemId, type:"in"/"out", qty, source:"dasti"/"return", sourceNo, note, date })

// ══════════════════════════════════════════════════════════════
// CUSTOMERS MODULE
// ══════════════════════════════════════════════════════════════
// How many records belong to a party. A party with ANY history must never be hard-deleted (its balance would vanish
// from the Financial module); it is deactivated instead. Only a party with no history at all can be deleted.
// Party names are compared with ALL spaces removed and case ignored, so "Ali Khan", "ali  khan" and "AliKhan" are one name.
export const normPartyName = n => String(n||"").toLowerCase().replace(/[\s\u00A0]+/g,"");

export function partyHistory(id){
  const party = (DB.get("customers")||[]).find(c=>c.id===id) || (DB.get("suppliers")||[]).find(sp=>sp.id===id);
  const ids = new Set([id, party?.linkedCustomerId, party?.linkedSupplierId].filter(Boolean));
  let n = 0;
  ["bills","customer_payments","supplier_payments","sale_returns","purchase_returns","dasti","quotations"].forEach(k=>{
    n += (DB.get(k)||[]).filter(r=>ids.has(r.customerId)||ids.has(r.supplierId)).length;
  });
  n += (DB.get("soa_notes")||[]).filter(r=>ids.has(r.partyId)).length;
  const linkedOpen = [...ids].some(x=>{ const p=(DB.get("customers")||[]).find(c=>c.id===x)||(DB.get("suppliers")||[]).find(c=>c.id===x); return p && (p.openingBalance||0)!==0; });
  return {count:n, hasOpening:linkedOpen, any: n>0 || linkedOpen};
}

// One delete popup for both profile lists: delete when there is no history, otherwise deactivate.
function PartyDeleteModal({id,kind,cur,onClose,onDone}){
  const coll = kind==="customer"?"customers":"suppliers";
  const party = (DB.get(coll)||[]).find(p=>p.id===id);
  if(!party) return null;
  const h = partyHistory(id);
  const bal = kind==="customer" ? calcCustomerDisplayBalance(id) : calcSupplierDisplayBalance(id);
  const inactive = party.status==="inactive";
  const label = kind==="customer"?"Customer":"Supplier";
  // A party is ONE record (customer, supplier or both): the server decides (a party with transactions or an opening balance can only be deactivated)
  const [busy,setBusy]=useState(false); const [msg,setMsg]=useState("");
  const doDelete = async ()=>{ if(busy) return; setBusy(true); setMsg(""); const r=await deletePartner(id); setBusy(false); if(!r.ok){ setMsg(r.error); return; } onDone(); };
  const doDeactivate = async ()=>{ if(busy) return; setBusy(true); setMsg(""); const r=await setPartnerStatus(id,"inactive"); setBusy(false); if(!r.ok){ setMsg(r.error); return; } onDone(); };
  return (
    <Modal title={h.any?`Deactivate ${label}`:`Delete ${label}`} onClose={onClose} width={400}>
      <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:14,lineHeight:1.7}}>
        {!h.any && <>This profile has no transactions, so it can be deleted permanently.</>}
        {h.any && <>
          <strong>{party.name}</strong> has {h.count>0?`${h.count} transaction${h.count===1?"":"s"}`:"an opening balance"}, so the profile cannot be deleted. Deleting it would remove its balance from your Financial reports.
          {inactive
            ? <div style={{marginTop:8}}>This profile is already <strong>inactive</strong>: it is hidden from lists and dropdowns while its history and balance stay in the books.</div>
            : <div style={{marginTop:8}}>You can <strong>deactivate</strong> it instead: it disappears from lists and dropdowns, while its history, statement and balance stay in the books.</div>}
          {Math.abs(bal)>0.0001 && <div style={{marginTop:8,color:C.amber[600]}}>Balance {cur} {fmtAmt(bal)} still remains and will still be counted in Financial reports.</div>}
        </>}
      </div>
      {msg && <div style={{color:"#dc2626",fontSize:12.5,marginBottom:10}}>{msg}</div>}
      <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}>
        <Btn onClick={onClose} variant="ghost">{h.any&&inactive?"Close":"Cancel"}</Btn>
        {!h.any && <Btn variant="danger" onClick={doDelete}>{busy?"Saving...":"Delete"}</Btn>}
        {h.any && !inactive && <Btn variant="primary" onClick={doDeactivate}>{busy?"Saving...":"Deactivate"}</Btn>}
      </div>
    </Modal>
  );
}


// ══════════════════════════════════════════════════════════════
// CUSTOMERS / SUPPLIERS LIST (one shared page). Display only: edit, delete and balance rules are unchanged.
// ══════════════════════════════════════════════════════════════
export const PARTY_OPT_DEFAULTS={chips:true,usage:true,overdue:true,last:true,quick:true,overview:true,csv:true,print:true,extra:true};

export const partyOpts=()=>({...PARTY_OPT_DEFAULTS,...(DB.getObj("company").partyOpts||{})});

// Latest bill / payment / return date of every party (id -> {k,date})
function partyLastMap(isCust){
  const m={}; const bump=(id,d,c)=>{ if(!id||!d) return; const k=String(c||d); if(!m[id]||k>m[id].k) m[id]={k,date:d}; };
  (DB.get("bills")||[]).forEach(b=>bump(isCust?b.customerId:b.supplierId,b.date,b.createdAt));
  (DB.get(isCust?"customer_payments":"supplier_payments")||[]).forEach(x=>bump(isCust?x.customerId:x.supplierId,x.date,x.createdAt));
  (DB.get(isCust?"sale_returns":"purchase_returns")||[]).forEach(x=>bump(isCust?x.customerId:x.supplierId,x.date,x.createdAt));
  return m;
}

const partyAgo=d=>{ const n=daysBetween(d,todayS()); return n<=0?"Today":n===1?"Yesterday":`${n} days ago`; };

const partyWaText=(p,cur,owed)=>{ const shop=DB.getObj("company").name||"our shop";
  return `Hello ${p.name},\nThis is a payment reminder from ${shop}.\nYour outstanding balance is ${cur} ${fmtAmt(owed)}.\nKindly arrange the payment. Thank you.`; };


function PartyOverviewModal({kind,party,owed,cur,odDays,onClose,go}){
  const isCust=kind==="customer";
  const pid=party.id;
  const bills=(DB.get("bills")||[]).filter(b=>(isCust?b.customerId:b.supplierId)===pid);
  const pays=(DB.get(isCust?"customer_payments":"supplier_payments")||[]).filter(x=>(isCust?x.customerId:x.supplierId)===pid);
  const rets=(DB.get(isCust?"sale_returns":"purchase_returns")||[]).filter(x=>(isCust?x.customerId:x.supplierId)===pid);
  const gross=bills.reduce((t,b)=>t+(b.netTotal||0),0);
  const retTot=rets.reduce((t,r)=>t+(r.netRefundable||0),0);
  const total=gross-retTot;   // net of returns
  const lastBill=[...bills].sort((a,b)=>String(b.createdAt||b.date).localeCompare(String(a.createdAt||a.date)))[0];
  const lastPay=[...pays].sort((a,b)=>String(b.createdAt||b.date).localeCompare(String(a.createdAt||a.date)))[0];
  const limit=isCust?(Number(party.creditLimit)||0):0;
  const pct=limit>0?Math.round(Math.max(0,owed)/limit*100):0;
  const recent=[
    ...bills.map(b=>({d:b.date,c:b.createdAt,t:`${isCust?"Sale":"Purchase"} Bill ${b.no}`,v:b.netTotal||0})),
    ...pays.map(x=>({d:x.date,c:x.createdAt,t:`Payment ${x.refNo||""}`,v:Number(x.amount)||0})),
    ...rets.map(x=>({d:x.date,c:x.createdAt,t:`${isCust?"Sale":"Purchase"} Return ${x.refNo||""}`,v:x.netRefundable||0})),
  ].sort((a,b)=>String(b.c||b.d).localeCompare(String(a.c||a.d))).slice(0,5);
  const row=(k,v,col)=>(<div key={k} style={{display:"flex",gap:8,fontSize:13}}><span style={{width:112,flexShrink:0,color:"var(--as-text-3)"}}>{k}</span><span style={{fontWeight:500,color:col||C.slate[700],minWidth:0,wordBreak:"break-word"}}>{v}</span></div>);
  const lab=owed>0.004?(isCust?"Receivable":"We receive"):owed<-0.004?(isCust?"Payable":"We pay"):"Settled";
  const box={background:C.slate[50],borderRadius:8,padding:"10px 12px"};
  const bsty={height:30,padding:"0 12px",border:`1px solid ${C.slate[200]}`,borderRadius:6,background:"#fff",color:"var(--as-text)",fontSize:13,fontWeight:600,cursor:"pointer"};
  return (
    <Modal title={party.name} onClose={onClose} width={640}>
      <div data-pt="overview">
        <div style={{display:"grid",gridTemplateColumns:"repeat(3,minmax(0,1fr))",gap:8,marginBottom:12}}>
          <div style={box}><div style={{fontSize:12.5,color:"var(--as-text-2)"}}>Balance</div>
            <div style={{fontSize:18,fontWeight:700,color:owed>0.004?C.green[600]:owed<-0.004?C.red[600]:C.slate[700]}}>{cur} {fmtAmt(Math.abs(owed))}</div>
            <div style={{fontSize:12,color:"var(--as-text-3)"}}>{lab}</div></div>
          <div style={box}><div style={{fontSize:12.5,color:"var(--as-text-2)"}}>{isCust?"Net Sale":"Net Purchase"}</div>
            <div style={{fontSize:18,fontWeight:700,color:"var(--as-text)"}}>{cur} {fmtAmt(total)}</div>
            <div style={{fontSize:12,color:"var(--as-text-3)"}}>{bills.length} bill{bills.length===1?"":"s"}{retTot>0?` · gross ${fmtAmt(gross)} · returns ${fmtAmt(retTot)}`:(bills.length?` · avg ${fmtAmt(total/bills.length)}`:"")}</div></div>
          <div style={box}><div style={{fontSize:12.5,color:"var(--as-text-2)"}}>{limit>0?"Credit Limit":"Last Payment"}</div>
            <div style={{fontSize:18,fontWeight:700,color:"var(--as-text)"}}>{limit>0?`${cur} ${fmtAmt(limit)}`:(lastPay?`${cur} ${fmtAmt(lastPay.amount)}`:"—")}</div>
            <div style={{fontSize:12,color:pct>=100?C.red[600]:C.slate[400]}}>{limit>0?`${pct}% used`:(lastPay?fmtDate(lastPay.date):"No payment yet")}</div></div>
        </div>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"6px 18px",marginBottom:12}}>
          {row("Phone",party.phone||"—")}{row("WhatsApp",party.whatsapp||party.phone||"—")}
          {row("Area",party.area||"—")}{row("Email",party.email||"—")}
          {row("Address",party.address||"—")}{row("Status",party.status==="inactive"?"Inactive":"Active")}
          {row("Last bill",lastBill?`${fmtDate(lastBill.date)} (${partyAgo(lastBill.date)})`:"—")}{row("Last payment",lastPay?`${fmtDate(lastPay.date)} (${partyAgo(lastPay.date)})`:"—")}
          {party.notes?row("Notes",party.notes):null}
        </div>
        <div style={{fontSize:13,fontWeight:700,color:"var(--as-text-2)",marginBottom:4}}>Recent entries</div>
        <div style={{border:`1px solid ${C.slate[200]}`,borderRadius:8,overflow:"hidden",marginBottom:12}}>
          {recent.length===0&&<div style={{padding:"12px",fontSize:13,color:"var(--as-text-3)",textAlign:"center"}}>No entries yet</div>}
          {recent.map((r,i)=>(
            <div key={i} style={{display:"flex",justifyContent:"space-between",gap:10,padding:"7px 12px",fontSize:13,borderTop:i?`1px solid ${C.slate[100]}`:"none"}}>
              <span style={{color:"var(--as-text)"}}>{r.t}<span style={{color:"var(--as-text-3)",marginLeft:8,fontSize:12.5}}>{fmtDate(r.d)}</span></span>
              <span style={{fontWeight:600,color:"var(--as-text)"}}>{cur} {fmtAmt(r.v)}</span>
            </div>))}
        </div>
        <div style={{display:"flex",gap:6,flexWrap:"wrap",justifyContent:"flex-end"}}>
          <button type="button" style={bsty} onClick={()=>go.soa(party)}>Open Statement</button>
          {party.status!=="inactive"&&<button type="button" style={bsty} onClick={()=>go.pay(party)}>{isCust?"Receive Payment":"Make Payment"}</button>}
          {party.status!=="inactive"&&<button type="button" style={{...bsty,background:"#1769e0",borderColor:"#1769e0",color:"#fff"}} onClick={()=>go.bill(party)}>{isCust?"New Bill":"New Purchase"}</button>}
        </div>
      </div>
    </Modal>
  );
}


export function PartyListPage({kind,navigate}){
  const isCust=kind==="customer";
  const o=partyOpts();
  const company=DB.getObj("company");
  const cur=company.currency ?? "Rs.";
  const key=isCust?"customers":"suppliers";
  const [raw,setRaw]=useState(()=>DB.get(key)||[]);
  const [search,setSearch]=useState("");
  const [areaFilter,setAreaFilter]=useBackState("all");
  const [statusFilter,setStatusFilter]=useBackState("all");
  const [balFilter,setBalFilter]=useBackState("all");
  const [showForm,setShowForm]=useBackState(false);
  const [editItem,setEditItem]=useState(null);
  const [deleteId,setDeleteId]=useState(null);
  const [view,setView]=useState(null);
  const [note,setNote]=useState("");
  const [sortBy,setSortBy]=useState(null);
  const [sortDir,setSortDir]=useState("asc");
  const onSort=k=>{ const n=nextSort(sortBy,sortDir,k); setSortBy(n.by); setSortDir(n.dir); };
  const areas=DB.get("areas")||[];
  const areaOptions=[...new Set(areas.map(a=>a.area).filter(Boolean))];
  const reload=()=>setRaw([...(DB.get(key)||[])]);
  const list=raw.filter(p=>isCust?p.profileType!=="supplier":p.profileType!=="customer");
  // owed > 0 means this party owes us (receivable); owed < 0 means we owe the party (payable). Linked-party aware.
  const owedMap=useMemo(()=>{ const m={}; raw.filter(p=>isCust?p.profileType!=="supplier":p.profileType!=="customer").forEach(p=>{
    m[p.id]=isCust?calcCustomerDisplayBalance(p.id):-calcSupplierDisplayBalance(p.id); }); return m; },[raw]);
  const lastMap=useMemo(()=>o.last?partyLastMap(isCust):{},[raw]);
  const odDays=company.overdueDays ?? 30;
  const odMap=useMemo(()=>{ if(!o.overdue) return {}; const m={}; try{ overdueParties(isCust,odDays).forEach(r=>{ m[r.id]=r.days; }); }catch(e){} return m; },[raw]);
  const owedOf=p=>owedMap[p.id]||0;
  const isOver=p=>isCust&&(Number(p.creditLimit)||0)>0&&owedOf(p)>(Number(p.creditLimit)||0)+0.004;

  const bf=o.chips?balFilter:"all";
  const filtered=useMemo(()=>{
    const q=search.trim().toLowerCase();
    const l=list.filter(p=>{
      const ms=!q||[p.name,p.phone,p.whatsapp,p.id,p.area].some(x=>String(x??"").toLowerCase().includes(q));
      const ma=areaFilter==="all"||p.area===areaFilter;
      const mt=statusFilter==="all"||(p.status||"active")===statusFilter;
      const ow=owedMap[p.id]||0;
      const mb=bf==="all"||(bf==="recv"&&ow>0.004)||(bf==="pay"&&ow<-0.004)||(bf==="settled"&&Math.abs(ow)<=0.004)||(bf==="over"&&isOver(p))||(bf==="overdue"&&odMap[p.id]!==undefined);
      return ms&&ma&&mt&&mb;
    });
    return sortRows(l,sortBy,sortDir,(p,k)=>{
      switch(k){ case "name": return p.name; case "area": return p.area; case "last": return lastMap[p.id]?lastMap[p.id].k:"";
        case "credit": return Number(p.creditLimit)||0; case "balance": return isCust?(owedMap[p.id]||0):-(owedMap[p.id]||0);
        case "type": return p.profileType==="both"?"Both":(isCust?"Customer":"Supplier"); case "status": return p.status||"active"; default: return null; }
    });
  },[raw,search,areaFilter,statusFilter,bf,sortBy,sortDir,owedMap,lastMap,odMap]);
  const pg=usePaging(filtered.length,`${search}|${areaFilter}|${statusFilter}|${bf}|${sortBy}|${sortDir}`);
  const pageRows=useMemo(()=>filtered.slice(pg.from,pg.to),[filtered,pg.from,pg.to]);

  const active=list.filter(p=>p.status!=="inactive");
  const recv=list.reduce((t,p)=>t+Math.max(0,owedOf(p)),0), pay=list.reduce((t,p)=>t+Math.max(0,-owedOf(p)),0);
  const nOver=list.filter(isOver).length, nOd=list.filter(p=>odMap[p.id]!==undefined).length;
  const noun=isCust?"Customer":"Supplier";
  const kpis=[
    <DashKpi key="t" dk="pt-total" label={`Total ${noun}s`} value={String(list.length)} sub={`${active.length} active`} onClick={()=>setBalFilter("all")}/>,
    ...(isCust?[
      <DashKpi key="r" dk="pt-recv" label="Receivable" value={`${cur} ${fmtAmt(recv)}`} valueColor="#00A09D" sub="Customers owe us" onClick={()=>setBalFilter("recv")}/>,
      <DashKpi key="p" dk="pt-pay" label="Payable" value={`${cur} ${fmtAmt(pay)}`} valueColor="#E05252" sub="We owe customers" onClick={()=>setBalFilter("pay")}/>,
    ]:[
      <DashKpi key="p" dk="pt-pay" label="Payable" value={`${cur} ${fmtAmt(pay)}`} valueColor="#E05252" sub="We owe suppliers" onClick={()=>setBalFilter("pay")}/>,
      <DashKpi key="r" dk="pt-recv" label="Receivable" value={`${cur} ${fmtAmt(recv)}`} valueColor="#00A09D" sub="Suppliers owe us" onClick={()=>setBalFilter("recv")}/>,
    ]),
    ...(isCust&&o.usage?[<DashKpi key="o" dk="pt-over" label="Over Credit Limit" value={String(nOver)} valueColor={nOver?"#E05252":undefined} sub="customers" onClick={()=>setBalFilter("over")}/>]:[]),
    ...(o.overdue&&odDays>0?[<DashKpi key="d" dk="pt-overdue" label="Overdue" value={String(nOd)} valueColor={nOd?"#E05252":undefined} sub={`${odDays}+ days unpaid`} onClick={()=>setBalFilter("overdue")}/>]:[]),
  ];

  const go={
    soa:p=>{ DB.set(isCust?"soa_open_customer":"soa_open_supplier",p.id); navigate(isCust?"cust_soa":"sup_soa"); },
    pay:p=>{ setNavPreset(isCust?{payCustId:p.id}:{paySupId:p.id}); navigate(isCust?"cust_payment":"sup_payment"); },
    bill:p=>{ setNavPreset(isCust?{billCustId:p.id}:{billSupId:p.id}); navigate(isCust?"cust_bill":"sup_bill"); },
    wa:p=>{ const ph=p.whatsapp||p.phone; if(!ph){ setNote("No phone number saved for this customer."); return; }
      window.open(waLink(ph,partyWaText(p,cur,owedOf(p)),billOpts().waCountry),"_blank"); },
  };
  const labelOf=p=>{ const v=owedOf(p); return v>0.004?"Receivable":v<-0.004?"Payable":"Settled"; };
  const fld=(x={})=>({height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 8px",fontSize:13,color:"var(--as-text)",background:"#fff",...x});
  const bsty={height:30,padding:"0 12px",border:`1px solid ${C.slate[200]}`,borderRadius:6,background:"#fff",color:"var(--as-text)",fontSize:13,fontWeight:600,cursor:"pointer"};
  const chip=on=>({height:28,padding:"0 12px",borderRadius:14,cursor:"pointer",fontSize:13,fontWeight:600,
    border:`1px solid ${on?"#1769e0":C.slate[200]}`,background:on?"#1769e0":"#fff",color:on?"#fff":C.slate[600]});
  const iconBtn={width:28,height:28,display:"inline-flex",alignItems:"center",justifyContent:"center",border:`1px solid ${C.slate[200]}`,borderRadius:6,background:"#fff",cursor:"pointer",padding:0};

  const cols=[["Name","name"],["Area","area"],...(o.last?[["Last Activity","last"]]:[]),...(isCust?[["Credit Limit","credit"]]:[]),["Balance","balance"],["Type","type"],["Status","status"],["",null]];
  const colRight=cols.map((c,i)=>(c[1]==="credit"||c[1]==="balance")?i:-1).filter(i=>i>=0);
  const lastTxt=p=>lastMap[p.id]?fmtDate(lastMap[p.id].date):"";
  const balTxt=p=>{ const v=owedOf(p); return v===0?"":`${cur} ${fmtAmt(Math.abs(v))} ${labelOf(p)}`; };
  const doCsv=()=>daCsv(`${key}_list.csv`,
    ["Name","Phone","WhatsApp","Area","Address",...(o.last?["Last Activity"]:[]),...(isCust?["Credit Limit"]:[]),"Balance","Balance Type","Type","Status"],
    filtered.map(p=>[p.name,p.phone||"",p.whatsapp||"",p.area||"",p.address||"",...(o.last?[lastTxt(p)]:[]),...(isCust?[p.creditLimit||""]:[]),
      Math.abs(owedOf(p))||"",Math.abs(owedOf(p))>0.004?labelOf(p):"",p.profileType==="both"?"Both":noun,p.status==="inactive"?"Inactive":"Active"]));
  const doPrint=()=>openPrintWindow(buildReportHTML({
    title:`${noun}s List`, asOn:true,
    subLines:[bf!=="all"?`Filter: ${{recv:"Receivable",pay:"Payable",settled:"Settled",over:"Over credit limit",overdue:"Overdue"}[bf]}`:"",areaFilter!=="all"?`Area: ${areaFilter}`:""].filter(Boolean),
    columns:[{label:"#",align:"right"},{label:"Name"},{label:"Phone"},{label:"Area"},...(o.last?[{label:"Last Activity"}]:[]),...(isCust?[{label:"Credit Limit",align:"right"}]:[]),{label:"Balance",align:"right"},{label:"Status"}],
    rows:filtered.map((p,i)=>[i+1,p.name,p.phone||"—",p.area||"—",...(o.last?[lastTxt(p)||"—"]:[]),...(isCust?[p.creditLimit?fmtAmt(p.creditLimit):"—"]:[]),balTxt(p)||"—",p.status==="inactive"?"Inactive":"Active"]),
    totalRow:["","Total ("+filtered.length+")","","",...(o.last?[""]:[]),...(isCust?[""]:[]),
      `${cur} ${fmtAmt(filtered.reduce((t,p)=>t+Math.max(0,owedOf(p)),0))} Receivable / ${cur} ${fmtAmt(filtered.reduce((t,p)=>t+Math.max(0,-owedOf(p)),0))} Payable`,""],
  }),"a4");

  return (
    <div className="mod">
      <DashGuard name="Key figures"><div data-pt="kpis" style={dashKpiGrid}>{kpis}</div></DashGuard>

      <div style={{...SOA_CARD,marginTop:12}}>
        <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,flexWrap:"wrap"}}>
          <div>
            <div style={{fontSize:16.5,fontWeight:700,color:"var(--as-text)"}}>{noun}s</div>
            <div style={{fontSize:13,color:"var(--as-text-3)",marginTop:1}}>{list.length} total · {active.length} active · showing {filtered.length}</div>
          </div>
          <div style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}}>
            <input data-pt="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search name, phone, area…" style={fld({width:230})}/>
            {o.csv&&<button type="button" data-pt="csv" onClick={doCsv} style={bsty}>CSV</button>}
            {o.print&&<PrintBtn onClick={doPrint}/>}
            <Btn onClick={()=>{setEditItem(null);setShowForm(true);}}>{`+ Add ${noun}`}</Btn>
          </div>
        </div>
        <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",marginTop:10,paddingTop:10,borderTop:`1px solid ${C.slate[100]}`}}>
          <select data-pt="area" value={areaFilter} onChange={e=>setAreaFilter(e.target.value)} style={fld({minWidth:140})}>
            <option value="all">All Areas</option>{areaOptions.map(a=><option key={a} value={a}>{a}</option>)}</select>
          {[["all","All"],["active","Active"],["inactive","Inactive"]].map(([k,l])=>(
            <button key={k} type="button" data-pt={"status-"+k} onClick={()=>setStatusFilter(k)} style={chip(statusFilter===k)}>{l}</button>))}
          {o.chips&&<span style={{width:1,height:20,background:C.slate[200],margin:"0 2px"}}/>}
          {o.chips&&[["all","Any balance"],["recv","Receivable"],["pay","Payable"],["settled","Settled"],
            ...(isCust&&o.usage?[["over","Over limit"]]:[]),...(o.overdue&&odDays>0?[["overdue","Overdue"]]:[])].map(([k,l])=>(
            <button key={k} type="button" data-pt={"bal-"+k} onClick={()=>setBalFilter(k)} style={chip(balFilter===k)}>{l}</button>))}
          {note&&<span style={{fontSize:13,color:"#B91C1C",fontWeight:600}}>{note}</span>}
        </div>
      </div>

      <DashGuard name="List">
      {filtered.length===0
        ?<Empty icon="◉" msg={list.length===0?`No ${noun.toLowerCase()}s yet. Add your first ${noun.toLowerCase()}.`:`No ${noun.toLowerCase()}s match your search.`}/>
        :<>
        <Tbl headers={cols.map(c=>c[0])} colRight={colRight} sort={{keys:cols.map(c=>c[1]),by:sortBy,dir:sortDir,onSort}}>
          {pageRows.map((p,ix)=>{
            const i=pg.from+ix; const ow=owedOf(p); const inactive=p.status==="inactive";
            const rowBg=inactive?"#fff8f0":(i%2===0?"#fff":"#F9FAFB"); const rowBorder=inactive?"#fed7aa":C.slate[100];
            const lim=Number(p.creditLimit)||0; const pct=lim>0?Math.min(100,Math.round(Math.max(0,ow)/lim*100)):0;
            const barCol=ow>lim&&lim>0?"#DC2626":pct>=70?"#CA8A04":"#16A34A";
            const canWa=isCust&&ow>0.004&&(p.whatsapp||p.phone);
            return (
              <tr key={p.id} data-pt="row" style={{background:rowBg,borderBottom:`1px solid ${rowBorder}`}}
                onMouseEnter={e=>e.currentTarget.style.background=inactive?"#fef0e0":"#eef2ff"}
                onMouseLeave={e=>e.currentTarget.style.background=rowBg}>
                <td style={{padding:"10px 12px"}}>
                  <div style={{display:"flex",alignItems:"center",gap:7,flexWrap:"wrap"}}>
                    <span onClick={()=>go.soa(p)} style={{color:C.indigo[600],fontWeight:600,cursor:"pointer",textDecoration:"underline",textDecorationStyle:"dotted",textUnderlineOffset:3,fontSize:13}}><PName p={p}/></span>
                    {odMap[p.id]!==undefined&&<span data-pt="overdue" style={{fontSize:11,fontWeight:800,letterSpacing:.4,color:"#B91C1C",background:"#FEE2E2",border:"1px solid #B91C1C55",borderRadius:4,padding:"0 6px",height:19,display:"inline-flex",alignItems:"center"}}>OVERDUE {odMap[p.id]}d</span>}
                  </div>
                  <div style={{fontSize:12.5,color:"var(--as-text-3)",marginTop:1}}>{p.phone||"No phone"}</div>
                </td>
                <td style={{padding:"10px 12px"}}>
                  <div style={{fontSize:13,color:"var(--as-text)"}}>{p.area||"—"}</div>
                  {p.address&&<div style={{fontSize:12.5,color:"var(--as-text-3)",marginTop:1}}>{p.address}</div>}
                </td>
                {o.last&&<td style={{padding:"10px 12px"}}>
                  {lastMap[p.id]?<><div style={{fontSize:13,color:"var(--as-text)"}}>{fmtDate(lastMap[p.id].date)}</div><div style={{fontSize:12.5,color:"var(--as-text-3)"}}>{partyAgo(lastMap[p.id].date)}</div></>:<span style={{fontSize:13,color:"var(--as-text-3)"}}>No activity</span>}
                </td>}
                {isCust&&<td style={{padding:"10px 12px",textAlign:"right",fontVariantNumeric:"tabular-nums"}}>
                  {lim>0?<>
                    <div style={{fontSize:13,color:"var(--as-text-2)"}}>{cur} {fmtAmt(lim)}</div>
                    {o.usage&&<div data-pt="usage" style={{display:"flex",alignItems:"center",justifyContent:"flex-end",gap:6,marginTop:3}}>
                      <div style={{width:70,height:4,borderRadius:2,background:C.slate[100],overflow:"hidden"}}><div style={{width:pct+"%",height:"100%",background:barCol}}/></div>
                      <span style={{fontSize:12,fontWeight:600,color:barCol}}>{pct}%</span></div>}
                  </>:<span style={{fontSize:13,color:"var(--as-text-3)"}}>—</span>}
                </td>}
                <td style={{padding:"10px 12px",textAlign:"right",fontVariantNumeric:"tabular-nums"}}>
                  {Math.abs(ow)<=0.004?<span style={{fontSize:13,color:"var(--as-text-3)"}}>—</span>
                    :<span style={{fontSize:13,fontWeight:600,color:ow>0?C.green[600]:C.red[600]}}>{cur} {fmtAmt(Math.abs(ow))} <span style={{fontSize:12,fontWeight:400}}>{labelOf(p)}</span></span>}
                </td>
                <td style={{padding:"10px 12px"}}>
                  <span style={{background:p.profileType==="both"?"#fef3c7":(isCust?C.indigo[50]:"#f0fdf4"),color:p.profileType==="both"?"#b45309":(isCust?C.indigo[600]:C.green[600]),borderRadius:4,padding:"2px 8px",fontSize:12.5,fontWeight:500}}>{p.profileType==="both"?"Both":noun}</span>
                </td>
                <td style={{padding:"10px 12px"}}>
                  {inactive?<span style={{background:"#fed7aa",color:"#c2410c",borderRadius:4,padding:"2px 8px",fontSize:12.5,fontWeight:600}}>Inactive</span>
                    :<span style={{background:"#f0fdf4",color:C.green[600],borderRadius:4,padding:"2px 8px",fontSize:12.5,fontWeight:500}}>Active</span>}
                </td>
                <td style={{padding:"5px 12px",textAlign:"right",whiteSpace:"nowrap"}}>
                  <span style={{display:"inline-flex",alignItems:"center",gap:5,verticalAlign:"middle"}}>
                    {o.quick&&!inactive&&<button type="button" data-pt="q-bill" title={isCust?"New Bill":"New Purchase Bill"} onClick={()=>go.bill(p)} style={iconBtn}><QuickIcon name="cart_plus" size={15} strokeWidth={2.1} color="#2563EB"/></button>}
                    {o.quick&&!inactive&&<button type="button" data-pt="q-pay" title={isCust?"Receive Payment":"Make Payment"} onClick={()=>go.pay(p)} style={iconBtn}><QuickIcon name="card" size={15} strokeWidth={2.1} color="#A855F7"/></button>}
                    {o.quick&&canWa&&<button type="button" data-pt="q-wa" title="WhatsApp Reminder" onClick={()=>go.wa(p)} style={iconBtn}><WaIcon size={15}/></button>}
                    <RowActionsMenu actions={[
                      ...(o.overview?[{label:"Overview", onClick:()=>setView(p), bg:C.slate[50], color:"var(--as-text)"}]:[]),
                      {label:"Edit", onClick:()=>{setEditItem(p);setShowForm(true);}, bg:C.indigo[50], color:C.indigo[600]},
                      {label:"Delete", onClick:()=>setDeleteId(p.id), bg:"#fef2f2", color:C.red[600]},
                    ]}/>
                  </span>
                </td>
              </tr>
            );
          })}
        </Tbl>
        <PagerBar p={pg}/>
        </>}
      </DashGuard>

      {showForm&&(isCust
        ?<CustomerFormModal editItem={editItem} cur={cur} onClose={()=>{setShowForm(false);setEditItem(null);}} onSaved={reload}/>
        :<SupplierFormModal editItem={editItem} cur={cur} onClose={()=>{setShowForm(false);setEditItem(null);}} onSaved={reload}/>)}
      {deleteId&&<PartyDeleteModal id={deleteId} kind={kind} cur={cur} onClose={()=>setDeleteId(null)} onDone={()=>{ reload(); setDeleteId(null); }}/>}
      {view&&<PartyOverviewModal kind={kind} party={view} owed={owedOf(view)} cur={cur} odDays={odDays} onClose={()=>setView(null)} go={{soa:p=>{setView(null);go.soa(p);},pay:p=>{setView(null);go.pay(p);},bill:p=>{setView(null);go.bill(p);}}}/>}
    </div>
  );
}


export function CustomersModule({ navigate }) { return <PartyListPage kind="customer" navigate={navigate}/>; }


export function CustomerFormModal({ editItem, cur, onClose, onSaved }) {
  const isEdit = !!editItem;
  const areas  = DB.get("areas");

  // useRef — no re-render on keystroke → keyboard stays open
  const nameRef        = useRef(editItem?.name                     || "");
  const phoneRef       = useRef(editItem?.phone                    || "");
  const addressRef     = useRef(editItem?.address                  || "");
  const emailRef       = useRef(editItem?.email                    || "");
  const taxOn          = !!DB.getObj("company").taxEnabled;             // the tax boxes show only when the company has tax switched on
  const taxNoRef       = useRef(editItem?.taxNo                    || "");
  const [taxExempt,setTaxExempt] = useState(!!editItem?.taxExempt);
  const waRef          = useRef(editItem?.whatsapp                 || "");
  const notesRef       = useRef(editItem?.notes                    || "");
  const creditLimitRef = useRef(editItem?.creditLimit?.toString()  || "");
  // the opening balance can be set when the customer is added and changed only while the customer has no transactions (the server enforces it)
  const showOpening = !isEdit || partyHistory(editItem.id).count===0;
  const open0 = editItem ? partyNet(editItem.id) : 0;   // ONE net number for the party (a party that is both keeps it on one side only, so never read just this record)
  const debitRef       = useRef(netToSides(open0).debit ? String(netToSides(open0).debit) : "");
  const creditRef      = useRef(netToSides(open0).credit ? String(netToSides(open0).credit) : "");
  const [obHas,setObHas]  = useState({d:open0>0,c:open0<0}); // opening balance: only one side may be filled
  const [saving,setSaving] = useState(false);

  // useState only for UI-controlling values
  const [area,        setArea]        = useState(editItem?.area        || "");
  const [status,      setStatus]      = useState(editItem?.status      || "active");
  const [priceLevel,  setPriceLevel]  = useState(editItem?.priceLevel   || "retail");
  const [profileType, setProfileType] = useState(editItem?.profileType || "customer");
  const [err,         setErr]         = useState("");

  // Everything is checked and saved by the server (duplicates, opening balance rule, permissions). A party is ONE record, so a "Both" party has one name, one phone, one opening balance.
  const save = async () => {
    if (saving) return;
    const form = {
      ...(isEdit ? { id: editItem.id } : {}),
      type: profileType, name: nameRef.current.trim(), phone: phoneRef.current.trim(), address: addressRef.current.trim(), email: emailRef.current.trim(),
      area, creditLimit: parseFloat(creditLimitRef.current) || 0, status, priceLevel,
      ...(partyOpts().extra ? { whatsapp: waRef.current.trim(), notes: notesRef.current.trim() } : {}),
      ...(taxOn ? { taxNo: taxNoRef.current.trim(), taxExempt } : {}),
      showOpening, debit: parseFloat(debitRef.current) || 0, credit: parseFloat(creditRef.current) || 0,
    };
    setSaving(true); setErr("");
    const r = await savePartner(form);
    setSaving(false);
    if (!r.ok) { setErr(r.error); return; }
    playConfirmSound();
    onSaved(); onClose();
  };

  // Shared styles
  const fld = {
    width:"100%", height:36,
    border:`1px solid ${C.slate[200]}`, borderRadius:8,
    padding:"0 12px", fontSize:13,
    color:"var(--as-text)", background:"#F9FAFB",
    transition:"border-color 0.15s, box-shadow 0.15s, background 0.15s",
  };
  const onFoc = e=>{ e.target.style.borderColor=C.indigo[500]; e.target.style.boxShadow="0 0 0 3px rgba(99,102,241,0.12)"; e.target.style.background="#fff"; };
  const onBlr = e=>{ e.target.style.borderColor=C.slate[200];  e.target.style.boxShadow="none"; e.target.style.background="#F9FAFB"; };
  const lbl   = { fontSize:13, fontWeight:600, color:"var(--as-text)", marginBottom:6, display:"block" };
  const field = { marginBottom:16 };
  const sectionLbl = (label) => (
    <div style={{fontSize:13,fontWeight:700,color:C.indigo[600],
      textTransform:"uppercase",letterSpacing:"0.5px",
      paddingBottom:8,marginBottom:16,borderBottom:`1px solid ${C.slate[100]}`}}>
      {label}
    </div>
  );

  return (
    <Modal
      title={
        <span style={{display:"flex",alignItems:"center",gap:9}}>
          <span style={{width:8,height:8,borderRadius:"50%",background:C.indigo[600],flexShrink:0}}/>
          <span style={{fontSize:13,fontWeight:700,letterSpacing:"0.4px",textTransform:"uppercase",color:"var(--as-text)"}}>
            {isEdit?`Edit Customer`:"Add New Customer"}
          </span>
        </span>
      }
      onClose={onClose} width={920}>
      <div style={{display:"grid", gridTemplateColumns:"1fr 1fr", gap:"0 32px"}}>

        {/* ── LEFT COLUMN — Basic Details ── */}
        <div>
          {sectionLbl("Basic Details")}

          <div style={field}>
            <label style={lbl}>Customer Name <span style={{color:C.red[500]}}>*</span></label>
            <input defaultValue={nameRef.current} onChange={e=>nameRef.current=e.target.value}
              placeholder="e.g. John Doe / Shop Name" style={fld} onFocus={onFoc} onBlur={onBlr}/>
          </div>

          <div style={field}>
            <label style={lbl}>Phone Number</label>
            <input defaultValue={phoneRef.current} onChange={e=>phoneRef.current=e.target.value}
              placeholder="0300-1234567" style={fld} onFocus={onFoc} onBlur={onBlr}/>
          </div>

          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:14}}>
            <div style={field}>
              <label style={lbl}>Area / City</label>
              <select value={area} onChange={e=>setArea(e.target.value)} style={fld}>
                <option value="">Select Area</option>
                {areas.map(a=>(
                  <option key={a.id} value={a.area}>{a.region} — {a.area}</option>
                ))}
              </select>
            </div>
            <div style={field}>
              <label style={lbl}>Email <span style={{color:"var(--as-text-3)",fontWeight:400}}>(optional)</span></label>
              <input defaultValue={emailRef.current} onChange={e=>emailRef.current=e.target.value}
                placeholder="email@example.com" type="email" style={fld} onFocus={onFoc} onBlur={onBlr}/>
            </div>
          </div>

          <div style={field}>
            <label style={lbl}>Address</label>
            <input defaultValue={addressRef.current} onChange={e=>addressRef.current=e.target.value}
              placeholder="Street / Shop No." style={fld} onFocus={onFoc} onBlur={onBlr}/>
          </div>
          {taxOn&&(<div style={field}>
            <label style={lbl}>Tax registration no. <span style={{color:"var(--as-text-3)",fontWeight:400}}>(NTN / GST / VAT, optional)</span></label>
            <input defaultValue={taxNoRef.current} onChange={e=>taxNoRef.current=e.target.value}
              placeholder="e.g. 1234567-8" style={fld} onFocus={onFoc} onBlur={onBlr}/>
            <label style={{display:"flex",alignItems:"center",gap:8,marginTop:8,fontSize:13,cursor:"pointer"}}>
              <input type="checkbox" checked={taxExempt} onChange={e=>setTaxExempt(e.target.checked)}/> Tax exempt <span style={{color:"var(--as-text-3)"}}>(no tax is charged to this party)</span>
            </label>
          </div>)}
          {partyOpts().extra&&(<>
            <div style={field}>
              <label style={lbl}>WhatsApp Number <span style={{color:"var(--as-text-3)",fontWeight:400}}>(if different from phone)</span></label>
              <input defaultValue={waRef.current} onChange={e=>waRef.current=e.target.value}
                placeholder="03XX-XXXXXXX" style={fld} onFocus={onFoc} onBlur={onBlr}/>
            </div>
            <div style={field}>
              <label style={lbl}>Notes <span style={{color:"var(--as-text-3)",fontWeight:400}}>(optional)</span></label>
              <input defaultValue={notesRef.current} onChange={e=>notesRef.current=e.target.value}
                placeholder="Any remark about this party" style={fld} onFocus={onFoc} onBlur={onBlr}/>
            </div>
          </>)}
        </div>

        {/* ── RIGHT COLUMN — Account Settings ── */}
        <div>
          {sectionLbl("Account Settings")}

          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:14}}>
            <div style={field}>
              <label style={lbl}>Profile Type</label>
              <select value={profileType} onChange={e=>setProfileType(e.target.value)} style={fld}>
                <option value="customer">Customer</option>
                <option value="supplier">Supplier</option>
                <option value="both">Both</option>
              </select>
            </div>
            <div style={field}>
              <label style={lbl}>Status</label>
              <select value={status} onChange={e=>setStatus(e.target.value)}
                style={{...fld, color:status==="active"?C.green[600]:"#c2410c", fontWeight:600,
                  background:status==="active"?"#f0fdf4":"#fff7ed"}}>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </div>
            <div style={field}>
              <label style={lbl}>Credit Limit</label>
              <input defaultValue={creditLimitRef.current} onChange={e=>creditLimitRef.current=e.target.value}
                placeholder="0.00" type="number" style={fld} onFocus={onFoc} onBlur={onBlr}/>
            </div>
            {billOpts().priceLevels && (
              <div style={field}>
                <label style={lbl}>Price Level</label>
                <select value={priceLevel} onChange={e=>setPriceLevel(e.target.value)} style={fld}>
                  <option value="retail">Retail</option>
                  <option value="wholesale">Wholesale</option>
                  <option value="special">Special</option>
                </select>
              </div>)}
          </div>

          {/* Opening Balance — until the first transaction */}
          {showOpening && (
            <div style={{background:C.slate[50],border:`1px solid ${C.slate[150]||C.slate[200]}`,
              borderRadius:8,padding:16,marginTop:4}}>
              <div style={{fontSize:13,fontWeight:700,color:"var(--as-text-2)",
                textTransform:"uppercase",letterSpacing:"0.5px",marginBottom:14}}>
                Opening Balance
              </div>

              <div style={{marginBottom:12}}>
                <label style={{...lbl,color:C.green[700]}}>Debit Amount (They Owe Us)</label>
                <input defaultValue={debitRef.current} onChange={e=>{debitRef.current=e.target.value;setObHas(o=>({...o,d:parseFloat(e.target.value)>0}));}}
                  disabled={obHas.c}
                  placeholder="0.00" type="number"
                  style={{...fld,opacity:obHas.c?0.45:1,cursor:obHas.c?"not-allowed":"text",border:`1.5px solid ${C.green[300]||"#86efac"}`,background:"#fff"}}
                  onFocus={e=>{e.target.style.borderColor=C.green[500];e.target.style.boxShadow="0 0 0 3px rgba(34,197,94,0.12)";}}
                  onBlur={e=>{e.target.style.borderColor=C.green[300]||"#86efac";e.target.style.boxShadow="none";}}/>
              </div>

              <div style={{marginBottom:8}}>
                <label style={{...lbl,color:C.red[600]}}>Credit Amount (We Owe Them)</label>
                <input defaultValue={creditRef.current} onChange={e=>{creditRef.current=e.target.value;setObHas(o=>({...o,c:parseFloat(e.target.value)>0}));}}
                  disabled={obHas.d}
                  placeholder="0.00" type="number"
                  style={{...fld,opacity:obHas.d?0.45:1,cursor:obHas.d?"not-allowed":"text",border:`1.5px solid ${C.red[300]||"#fca5a5"}`,background:"#fff"}}
                  onFocus={e=>{e.target.style.borderColor=C.red[500];e.target.style.boxShadow="0 0 0 3px rgba(239,68,68,0.12)";}}
                  onBlur={e=>{e.target.style.borderColor=C.red[300]||"#fca5a5";e.target.style.boxShadow="none";}}/>
              </div>

              <div style={{fontSize:12.5,color:"var(--as-text-3)",lineHeight:1.6}}>
                Can be set when the account is created, and changed until its first transaction.
              </div>
            </div>
          )}
        </div>
      </div>

      <ErrBox msg={err}/>
      <div style={{display:"flex",gap:8,justifyContent:"flex-end",marginTop:20,
        paddingTop:16,borderTop:`1px solid ${C.slate[100]}`}}>
        <Btn onClick={onClose} variant="ghost">Cancel</Btn>
        <Btn onClick={save}>{saving?"Saving...":(isEdit?"Save Changes":"Save Customer")}</Btn>
      </div>
    </Modal>
  );
}
