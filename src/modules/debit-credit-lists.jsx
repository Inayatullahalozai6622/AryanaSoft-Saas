// AryanaSoft: module "debit-credit-lists" (auto-split from the original single file; code unchanged)

import { useEffect, useState } from "react";
import { daCsv } from "./daily-activities.jsx";
import { DashKpi, dashKpiGrid, navPreset } from "./dashboard.jsx";
import { DB } from "./db.jsx";
import { PName, fmtAmt } from "./format-utils.jsx";
import { nextSort, sortRows } from "./inventory-ui.jsx";
import { C } from "./layout.jsx";
import { calcCustomerDisplayBalance, calcSupplierDisplayBalance } from "./ledger.jsx";
import { buildReportHTML, openPrintWindow } from "./print.jsx";
import { useBackState } from "./shell-widgets.jsx";
import { Empty, PrintBtn, TD, TR, Tbl } from "./ui-kit.jsx";

// ── Purchase Return History ────────────────────────────────────

// ══════════════════════════════════════════════════════════════
// SUPPLIER DEBIT / CREDIT LIST
// ══════════════════════════════════════════════════════════════
// ── Shared Debit / Credit list (Customer console and Supplier console) ──
// Debit = they owe us (shown plain). Credit = we owe them (shown with a leading minus).
function DebitCreditPanel({kind,tab,setTab,who,setWho,debit,credit,navigate,cur}){
  const [search,setSearch]=useState("");
  const [sortBy,setSortBy]=useState("amt"); const [sortDir,setSortDir]=useState("desc");
  const isD=tab==="debit"; const noun=kind==="supplier"?"suppliers":"parties";
  const money=(v,cr)=>`${cr?"-":""}${cur} ${fmtAmt(v)}`;
  const totD=debit.reduce((s,x)=>s+x.abs,0), totC=credit.reduce((s,x)=>s+x.abs,0), net=totD-totC;
  const list=isD?debit:credit;
  const q=search.trim().toLowerCase();
  const filtered=sortRows(list.filter(c=>!q||String(c.name||"").toLowerCase().includes(q)||String(c.phone||"").includes(search.trim())),
    sortBy,sortDir,(r,k)=>k==="name"?r.name:k==="type"?r.typeLabel:k==="phone"?r.phone:r.abs);
  const total=filtered.reduce((s,x)=>s+x.abs,0);
  const onSort=k=>{ const n=nextSort(sortBy,sortDir,k); setSortBy(n.by); setSortDir(n.dir); };
  const showType=kind==="customer";
  const heads=["#","Name",...(showType?["Type"]:[]),"Mobile","Balance"];
  const keys=[null,"name",...(showType?["type"]:[]),"phone","amt"];
  const rr=heads.length-1;
  const csv=()=>daCsv(`${isD?"debit":"credit"}-list.csv`,["#",...heads.slice(1)],
    filtered.map((c,i)=>[i+1,c.name,...(showType?[c.typeLabel]:[]),c.phone||"",`${isD?"":"-"}${c.abs}`]));
  const print=()=>openPrintWindow(buildReportHTML({
    title:isD?(kind==="supplier"?"Supplier Debit List (Receivable)":"Debit List (Parties Who Owe Us)"):(kind==="supplier"?"Supplier Credit List (Payable)":"Credit List (Parties We Owe)"),
    subLines:[...(who&&who!=="all"?[`Parties: ${who==="customer"?"Customers":"Suppliers"}`]:[]),...(q?[`Search: "${search}"`]:[])],
    asOn:true,
    columns:[{label:"#"},{label:"Name"},...(showType?[{label:"Type"}]:[]),{label:"Mobile"},{label:"Balance",align:"right"}],
    rows:filtered.map((c,i)=>[i+1,c.name,...(showType?[c.typeLabel]:[]),c.phone||"—",money(c.abs,!isD)]),
    totalRow:[{t:`Total ${isD?"Debit":"Credit"} (${filtered.length} ${noun})`,b:true,span:heads.length-1,al:"right"},{t:money(total,!isD),b:true}],
  }),"a4");
  const tabSt=a=>({padding:"8px 22px",border:"none",cursor:"pointer",fontSize:14,fontWeight:600,borderRadius:"8px 8px 0 0",
    background:a?(isD?"#2563eb":"#dc2626"):"transparent",color:a?"#fff":C.slate[500],transition:"all 0.2s"});
  return (
    <div className="mod" data-pt="dc-panel">
      <div data-pt="dc-kpis" style={{...dashKpiGrid,gridTemplateColumns:"repeat(3,minmax(0,1fr))",marginBottom:14}}>
        <DashKpi label={`Total Debit (${debit.length})`} value={money(totD,false)} sub="They owe us" valueColor="#2563eb" onClick={()=>setTab("debit")}/>
        <DashKpi label={`Total Credit (${credit.length})`} value={money(totC,true)} sub="We owe them" valueColor="#dc2626" onClick={()=>setTab("credit")}/>
        <DashKpi label="Net Position" value={`${net<0?"-":""}${cur} ${fmtAmt(Math.abs(net))}`} sub={net<0?"We owe more than we are owed":"We are owed more than we owe"} valueColor={net<0?"#dc2626":"#111827"}/>
      </div>
      <div style={{display:"flex",gap:4,borderBottom:`2px solid ${C.slate[200]}`,marginBottom:14}}>
        <button data-pt="dc-tab-debit" style={tabSt(isD)} onClick={()=>setTab("debit")}>Debit List <span style={{opacity:.8,fontSize:13}}>({debit.length})</span></button>
        <button data-pt="dc-tab-credit" style={tabSt(!isD)} onClick={()=>setTab("credit")}>Credit List <span style={{opacity:.8,fontSize:13}}>({credit.length})</span></button>
      </div>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,flexWrap:"wrap",marginBottom:12}}>
        <div>
          <div style={{fontSize:14,fontWeight:600,color:"var(--as-text)"}}>{isD?(kind==="supplier"?"Suppliers Who Owe Us (Receivable)":"Parties Who Owe Us (Debit)"):(kind==="supplier"?"Suppliers We Owe (Payable)":"Parties We Owe (Credit)")}</div>
          <div data-pt="dc-count" style={{fontSize:13,color:"var(--as-text-3)",marginTop:1}}>{filtered.length} {noun}</div>
        </div>
        <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap",justifyContent:"flex-end"}}>
          {setWho&&<div style={{display:"flex",gap:6}}>
            {[["all","All"],["customer","Customers"],["supplier","Suppliers"]].map(([k,l])=>(
              <button key={k} data-pt={`dc-who-${k}`} onClick={()=>setWho(k)} style={{height:30,padding:"0 14px",borderRadius:999,cursor:"pointer",fontSize:13,fontWeight:600,
                border:`1px solid ${who===k?"#2563EB":C.slate[200]}`,background:who===k?"#2563EB":"#fff",color:who===k?"#fff":C.slate[600]}}>{l}</button>))}
          </div>}
          <input data-pt="dc-search" value={search} onChange={e=>setSearch(e.target.value)} placeholder={kind==="supplier"?"Search supplier…":"Search customer or supplier…"}
            style={{height:32,width:220,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:13,color:"var(--as-text)",background:"#fff"}}/>
          <button data-pt="dc-csv" type="button" onClick={csv} style={{height:32,padding:"0 12px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,border:`1px solid ${C.slate[200]}`,background:"#fff",color:"var(--as-text-2)"}}>CSV</button>
          <PrintBtn onClick={print}/>
        </div>
      </div>
      {filtered.length===0
        ? <Empty icon="▤" msg={`No ${isD?"debit":"credit"} ${noun} found.`}/>
        : <Tbl headers={heads} colRight={[rr]} sort={{keys,by:sortBy,dir:sortDir,onSort}}>
            {filtered.map((c,i)=>(
              <TR key={c.key}>
                <TD muted>{i+1}</TD>
                <TD bold><span onClick={c.open} style={{color:C.indigo[600],cursor:"pointer",textDecoration:"underline",textDecorationStyle:"dotted",textUnderlineOffset:3}}><PName p={c.p}/></span></TD>
                {showType&&<TD><span style={{fontSize:12,fontWeight:600,padding:"2px 7px",borderRadius:4,
                  background:c.typeLabel==="Both"?"#fef3c7":c.typeLabel==="Supplier"?"#f0fdf4":C.indigo[50],
                  color:c.typeLabel==="Both"?"#b45309":c.typeLabel==="Supplier"?C.green[600]:C.indigo[600]}}>{c.typeLabel}</span></TD>}
                <TD>{c.phone||"—"}</TD>
                <TD right bold color={isD?"#2563eb":"#dc2626"}>{money(c.abs,!isD)}</TD>
              </TR>))}
            <tr style={{background:isD?"#eff6ff":"#fef2f2",borderTop:`2px solid ${isD?"#bfdbfe":"#fecaca"}`}}>
              <td colSpan={heads.length-1} style={{padding:"10px 12px",fontSize:13,fontWeight:700,color:"var(--as-text)"}}>Total {isD?"Debit":"Credit"}</td>
              <td data-pt="dc-total" style={{padding:"10px 12px",textAlign:"right",fontSize:14,fontWeight:700,color:isD?"#2563eb":"#dc2626"}}>{money(total,!isD)}</td>
            </tr>
          </Tbl>}
    </div>
  );
}


function SupplierDebitCreditModule({navigate}) {
  const cur = DB.getObj("company").currency ?? "Rs.";
  const [tab, setTab] = useBackState("debit"); // "debit" | "credit"
  const mapRow=s=>({key:s.id,p:s,name:s.name,phone:s.phone,typeLabel:"Supplier",abs:Math.abs(calcSupplierDisplayBalance(s.id)),open:()=>{DB.set("soa_open_supplier",s.id);navigate("sup_soa");}});
  const allSups = (DB.get("suppliers")||[]).filter(s=>s.status!=="inactive" && s.profileType!=="customer");
  const withBal = allSups.map(s=>({s,bal:calcSupplierDisplayBalance(s.id)}));
  // Debit = receivable (native payable-positive figure < 0), Credit = payable (> 0)
  const debit  = withBal.filter(x=>x.bal<0).map(x=>mapRow(x.s));
  const credit = withBal.filter(x=>x.bal>0).map(x=>mapRow(x.s));
  return <DebitCreditPanel kind="supplier" tab={tab} setTab={setTab} debit={debit} credit={credit} navigate={navigate} cur={cur}/>;
}


// ══════════════════════════════════════════════════════════════
// CUSTOMER DEBIT / CREDIT LIST
// ══════════════════════════════════════════════════════════════
export function CustomerDebitCreditModule({defaultTab, defaultWho, navigate}) {
  const cur = DB.getObj("company").currency ?? "Rs.";
  const [tab, setTab] = useBackState(defaultTab||"debit"); // "debit" | "credit"
  const [who, setWho] = useBackState(()=>navPreset()?.who||defaultWho||"all");   // "all" | "customer" | "supplier"

  // Reset to the link's intended tab / party filter whenever navigated freshly
  useEffect(()=>{ setTab(defaultTab||"debit"); setWho(navPreset()?.who||defaultWho||"all"); },[defaultTab,defaultWho]);

  // EVERY active Customer record is listed here regardless of its profileType. A party that
  // was shifted to "Supplier" (or saved as "Both") keeps its Customer record as the carrier of
  // the combined linked position (calcCustomerDisplayBalance nets in the linked Supplier side).
  // BUG FIX: this used to drop customers with profileType==="supplier" AND, below, drop their
  // linked Supplier record too (as "already counted via the customer") — so a customer shifted
  // to Supplier from the Customer console vanished from both Debit and Credit lists.
  const allCusts = (DB.get("customers")||[]).filter(c=>c.status!=="inactive");
  const countedCustIds = new Set(allCusts.map(c=>c.id));
  // Suppliers listed on their own: pure suppliers, plus any supplier whose linked Customer
  // record is NOT in the list above (inactive/missing) — so a linked party is counted exactly once.
  const pureSups = (DB.get("suppliers")||[]).filter(s=>s.status!=="inactive" && s.profileType!=="customer"
    && !(s.linkedCustomerId && countedCustIds.has(s.linkedCustomerId)));

  // Type label shown in the list — "Both" for a party saved as Both, otherwise Customer / Supplier
  const typeOf = (pt, fallback) => pt==="both" ? "Both" : (pt==="supplier" ? "Supplier" : (pt==="customer" ? "Customer" : fallback));
  const withBalCust = allCusts.map(c=>({...c, bal: calcCustomerDisplayBalance(c.id), kind:"customer",
    typeLabel: typeOf(c.profileType,"Customer")}));
  // Supplier's own convention is positive=we owe them (payable) — invert so it lines up
  // with the customer convention used here (positive=they owe us=debit) for one shared list.
  const withBalSup  = pureSups.map(s=>({...s, bal: -calcSupplierDisplayBalance(s.id), kind:"supplier",
    typeLabel: typeOf(s.profileType,"Supplier")}));
  // Party filter: a "Both" party appears under Customer and under Supplier
  const withBal = [...withBalCust, ...withBalSup].filter(c=>
    who==="all" || (who==="customer" ? c.typeLabel!=="Supplier" : c.typeLabel!=="Customer"));
  // Debit = they owe us (receivable) · Credit = we owe them (payable)
  const debitList  = withBal.filter(c=>c.bal>0);
  const creditList = withBal.filter(c=>c.bal<0);

  const openParty=c=>()=>{
    if(c.kind==="supplier"){ DB.set("soa_open_supplier",c.id); navigate("sup_soa"); }
    else if(c.profileType==="supplier" && c.linkedSupplierId){ DB.set("soa_open_supplier",c.linkedSupplierId); navigate("sup_soa"); }
    else { DB.set("soa_open_customer",c.id); navigate("cust_soa"); }
  };
  const mapRow=c=>({key:c.kind+"-"+c.id,p:c,name:c.name,phone:c.phone,typeLabel:c.typeLabel,abs:Math.abs(c.bal),open:openParty(c)});
  return <DebitCreditPanel kind="customer" tab={tab} setTab={setTab} who={who} setWho={setWho}
    debit={debitList.map(mapRow)} credit={creditList.map(mapRow)} navigate={navigate} cur={cur}/>;
}
