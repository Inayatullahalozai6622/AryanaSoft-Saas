// AryanaSoft: module "purchase-bill-record" (auto-split from the original single file; code unchanged)

import { updatePurchase, usePurchaseVersion } from "../lib/purchaseApi.ts";
import { money, useSaleTax } from "../lib/saleApi.ts";
import { updatePrices } from "../lib/productApi.ts";
import { afterSave } from "../lib/sync.ts";
import { useSaving } from "./save-gate.jsx";
import { useMemo, useRef, useState } from "react";
import { CancelBillModal, PayFields, cleanSplits, normInvNo, qtyNum, r2, splitCheck, splitsFromBill, splitsTotal, withEditLog } from "./bill-common.jsx";
import { cancelDayMsg } from "./customer-payment.jsx";
import { BillDetailPage } from "./customer-soa.jsx";
import { SoaDate, genId, soaDateAllowed, soaDateErr, todayS } from "./dates-entries.jsx";
import { ByCells, ByLine, CancelTag, ColsMenu, DB, WasAmt, dbTxn, modeOf, pickCols, useColSet } from "./db.jsx";
import { AMT_MAX, DateTimeCell, PName, fmtAmt, fmtDateTime, partyLabel, round2 } from "./format-utils.jsx";
import { costLockMsg, costTxBegin, costTxEnd, fifoEnsureAllocations, fifoLotUsage, lastPurchaseRate, recomputeItemCost, stockMovement } from "./inventory-core.jsx";
import { PagerBar, logPriceChange, nextSort, sortRows, usePaging } from "./inventory-ui.jsx";
import { C } from "./layout.jsx";
import { methodLockMsg } from "./locks.jsx";
import { staffAllowInvFields } from "./permissions.jsx";
import { buildBillReceiptHTML, buildReportHTML, hiddenIdx, openPrintWindow } from "./print.jsx";
import { billOpts } from "./print-options.jsx";
import { SaleMgGroup, useSaleMargin } from "./purchase-bill.jsx";
import { showNotice } from "./settings.jsx";
import { PremKpi, RowActionsMenu, useBackState } from "./shell-widgets.jsx";
import { playConfirmSound, syncPurchaseBillDiscount } from "./sounds-discounts.jsx";
import { Msg, useMsg } from "./toast.jsx";
import { Btn, Empty, PrintBtn, SortHeadRow, useFitZoom } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// PURCHASE BILL RECORD
// ══════════════════════════════════════════════════════════════
export function PurchaseBillRecord({ navigate }) {
  const cur = DB.getObj("company").currency ?? "Rs.";
  const [fromDate,    setFromDate]    = useState(todayS());
  const PUR_OPT=[["paid","Paid"],["rem","Balance Due"],["status","Status"],["entry","Entry By"],["edit","Last Edit"]];
  const cs=useColSet("pur_rec",["paid","rem","status","entry","edit"],["paid","rem","status"]); const fitRef=useFitZoom();
  const byOn=modeOf(cs);
  const [toDate,      setToDate]      = useState(todayS());
  const [search,      setSearch]      = useState("");
  const [supFilter,   setSupFilter]   = useBackState("all");
  const [statusFilter,setStatusFilter]= useBackState("all");
  const [overlayId,   setOverlayId]   = useState(null);
  const [viewBill,    setViewBill]    = useBackState(null);
  const [editBill,    setEditBill]    = useState(null);
  const loadPur=()=>[...(DB.get("bills")||[]),...(DB.get("cancelled_bills")||[])].filter(b=>b.type==="purchase");
  const [bills,       setBills]       = useState(loadPur);
  const [cancelBill,  setCancelBill]  = useState(null);
  const [sortBy,setSortBy]=useState(null), [sortDir,setSortDir]=useState("asc");
  const onSort=k=>{ const n=nextSort(sortBy,sortDir,k); setSortBy(n.by); setSortDir(n.dir); };

  const reload    = ()=>setBills(loadPur());
  const suppliers = DB.get("suppliers")||[];

  const billStatus = b => {
    if(b.cancelled) return "cancelled";
    const rem = b.remaining||(b.netTotal-b.netPaid);
    if(rem<=0) return "paid";
    if(rem<b.netTotal) return "partial";
    return "unpaid";
  };

  const statusBadge = status => {
    const map={
      paid:     {bg:"#f0fdf4",color:C.green[600],  label:"Paid ✓"},
      partial:  {bg:"#fffbeb",color:C.amber[600],  label:"Partial"},
      unpaid:   {bg:"#fef2f2",color:C.red[600],    label:"Unpaid"},
      cancelled:{bg:C.slate[100],color:"var(--as-text-2)",label:"Cancelled"},
    };
    const s=map[status]||map.unpaid;
    return <span style={{background:s.bg,color:s.color,borderRadius:4,
      padding:"2px 8px",fontSize:12.5,fontWeight:600}}>{s.label}</span>;
  };

  // Return lock check — once a bill has any linked Purchase Return, editing is permanently blocked
  const hasReturn = b => (DB.get("purchase_returns")||[]).some(r=>r.billId===b.id);
  const isLocked  = b => b.cancelled || hasReturn(b);

  // Hooks (sorting/paging) must run before the full-page early returns below
  const filteredBase = bills.filter(b=>{
    const matchDate   =(!fromDate||b.date>=fromDate)&&(!toDate||b.date<=toDate);
    const matchSearch =!search||
      String(b.no).toLowerCase().includes(search.toLowerCase())||
      String(b.supplierInvoiceNo||"").toLowerCase().includes(search.toLowerCase())||
      b.supplierName?.toLowerCase().includes(search.toLowerCase());
    const matchSup    =supFilter==="all"||b.supplierId===supFilter;
    const matchStatus =statusFilter==="all"||billStatus(b)===statusFilter;
    return matchDate&&matchSearch&&matchSup&&matchStatus;
  }).sort((a,b)=>b.date.localeCompare(a.date) || (b.createdAt||"").localeCompare(a.createdAt||"") || b.no-a.no);
  const filtered = sortRows(filteredBase, sortBy, sortDir, (b,k)=>{
    switch(k){
      case "no": return b.no;
      case "date": return String(b.date||"")+String(b.createdAt||"");
      case "party": return b.supplierName||"";
      case "amount": return b.netTotal||0;
      case "paid": return b.netPaid||0;
      case "rem": return Math.max(0,b.remaining||((b.netTotal||0)-(b.netPaid||0)));
      case "status": return billStatus(b);
      default: return "";
    }
  });
  const pg = usePaging(filtered.length, [fromDate,toDate,search,supFilter,statusFilter,sortBy,sortDir].join("|"));
  const pageRows = filtered.slice(pg.from, pg.to);

  // Full-page swap — Edit opens the same kind of full page as the record list
  if (editBill) return (
    <PurchaseBillEditModal bill={editBill} cur={cur}
      onClose={()=>setEditBill(null)}
      onSaved={()=>{reload();setEditBill(null);}}/>
  );

  if (viewBill) return (
    <BillDetailPage bill={viewBill} cur={cur} type="purchase" onBack={()=>setViewBill(null)}/>
  );


  const totalBills       = filtered.filter(b=>!b.cancelled).length;
  const totalAmount      = filtered.filter(b=>!b.cancelled).reduce((s,b)=>s+(b.netTotal||0),0);
  const totalPaid        = filtered.filter(b=>!b.cancelled).reduce((s,b)=>s+(b.netPaid||0),0);
  const totalOutstanding = filtered.filter(b=>!b.cancelled).reduce((s,b)=>{
    const rem=b.remaining||(b.netTotal-b.netPaid);
    return s+(rem>0?rem:0);
  },0);

  // Print the whole (filtered) Purchase Bill Record list
  const handlePrintReport = () => {
    const stLabel = {paid:"Paid",partial:"Partial",unpaid:"Unpaid",cancelled:"Cancelled"};
    const rows = filtered.map(b=>{
      const n   = (b.items||[]).length;
      const rem = b.remaining||(b.netTotal-b.netPaid);
      return [
        b.no,
        fmtDateTime(b.date,b.createdAt),
        b.supplierName||"—",
        `${n} item${n!==1?"s":""}: ${(b.items||[]).slice(0,2).map(i=>i.name).join(", ")}${n>2?"…":""}`,
        `${cur} ${fmtAmt(b.netTotal||0)}`,
        `${cur} ${fmtAmt(b.netPaid||0)}`,
        rem>0 ? `${cur} ${fmtAmt(rem)}` : "—",
        stLabel[billStatus(b)]||"",
      ];
    });
    const subLines = [];
    if (supFilter!=="all")    subLines.push(`Supplier: ${(suppliers.find(s=>s.id===supFilter)||{}).name||"—"}`);
    if (statusFilter!=="all") subLines.push(`Status: ${stLabel[statusFilter]||statusFilter}`);
    if (search)               subLines.push(`Search: "${search}"`);
    openPrintWindow(buildReportHTML({
      title:"Purchase Bills Record",
      subLines,
      fromDate:fromDate, toDate:toDate, hide:hiddenIdx(cs,{paid:[5],rem:[6],status:[7]}),
      columns:[{label:"Bill No"},{label:"Date & Time"},{label:"Supplier"},{label:"Items"},
               {label:"Amount",align:"right"},{label:"Paid",align:"right"},{label:"Balance Due",align:"right"},
               {label:"Status"}],
      rows,
      totalRow:[{t:`Total (${totalBills} bills)`,b:true,span:4,al:"right"},
        {t:`${cur} ${fmtAmt(totalAmount)}`,b:true},{t:`${cur} ${fmtAmt(totalPaid)}`,b:true},
        {t:`${cur} ${fmtAmt(totalOutstanding)}`,b:true},""],
    }), "a4");
  };

  return(
    <div className="mod">
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:14}}>
        <div>
          <div style={{fontSize:14,fontWeight:600,color:"var(--as-text)"}}>Purchase Bill Record</div>
          <div style={{fontSize:13,color:"var(--as-text-3)",marginTop:1}}>Purchase Ledger</div>
        </div>
        <Btn onClick={()=>navigate("sup_bill")}>+ New Purchase</Btn>
      </div>

      <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:10,marginBottom:16}}>
        <PremKpi label="Total Bills"    value={totalBills}/>
        <PremKpi label="Total Amount"   value={`${cur} ${fmtAmt(totalAmount)}`}/>
        <PremKpi label="Total Paid"     value={`${cur} ${fmtAmt(totalPaid)}`}        valueColor="#00A09D"/>
        <PremKpi label="Balance Due"    value={`${cur} ${fmtAmt(totalOutstanding)}`} valueColor="#E05252"/>
      </div>

      <div style={{display:"flex",gap:8,marginBottom:14,alignItems:"flex-end",
        background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,
        padding:"10px 14px",flexWrap:"wrap"}}>
        <div style={{flex:1,minWidth:110}}>
          <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>From</div>
          <input value={fromDate} onChange={e=>setFromDate(e.target.value)} type="date"
            style={{width:"100%",height:30,border:`1px solid ${C.slate[200]}`,
              borderRadius:6,padding:"0 8px",fontSize:13,color:"var(--as-text)"}}/>
        </div>
        <div style={{flex:1,minWidth:110}}>
          <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>To</div>
          <input value={toDate} onChange={e=>setToDate(e.target.value)} type="date"
            style={{width:"100%",height:30,border:`1px solid ${C.slate[200]}`,
              borderRadius:6,padding:"0 8px",fontSize:13,color:"var(--as-text)"}}/>
        </div>
        <div style={{flex:2,minWidth:140}}>
          <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Search</div>
          <input value={search} onChange={e=>setSearch(e.target.value)}
            placeholder="Bill no, invoice no, supplier…"
            style={{width:"100%",height:30,border:`1px solid ${C.slate[200]}`,
              borderRadius:6,padding:"0 8px",fontSize:13,color:"var(--as-text)"}}/>
        </div>
        <div style={{flex:1,minWidth:130}}>
          <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Supplier</div>
          <select value={supFilter} onChange={e=>setSupFilter(e.target.value)}
            style={{width:"100%",height:30,border:`1px solid ${C.slate[200]}`,
              borderRadius:6,padding:"0 7px",fontSize:13,color:"var(--as-text)"}}>
            <option value="all">All Suppliers</option>
            {suppliers.map(s=><option key={s.id} value={s.id}>{partyLabel(s)}</option>)}
          </select>
        </div>
        <div style={{flex:1,minWidth:100}}>
          <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Status</div>
          <select value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}
            style={{width:"100%",height:30,border:`1px solid ${C.slate[200]}`,
              borderRadius:6,padding:"0 7px",fontSize:13,color:"var(--as-text)"}}>
            <option value="all">All</option>
            <option value="paid">Paid</option>
            <option value="partial">Partial</option>
            <option value="unpaid">Unpaid</option>
          </select>
        </div>
        <Btn onClick={()=>{const t=todayS();setFromDate(t);setToDate(t);}} variant="ghost" size="sm">Today</Btn>
        <Btn onClick={()=>{setFromDate("");setToDate("");setSearch("");setSupFilter("all");setStatusFilter("all");}}
          variant="ghost" size="sm">Show All</Btn>
        <ColsMenu cs={cs} all={PUR_OPT}/>
        <PrintBtn onClick={handlePrintReport}/>
      </div>

      <div style={{fontSize:13,color:"var(--as-text-3)",marginBottom:10}}>{filtered.length} bills</div>

      {filtered.length===0
        ?<Empty icon="🛒" msg="No purchase bills found."/>
        :<div ref={fitRef} style={{border:`1px solid ${C.slate[200]}`,borderRadius:8,overflowX:"auto",overflowY:"hidden",
            boxShadow:"0 1px 2px rgba(0,0,0,0.04)"}}>
          <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
            <thead>
              <SortHeadRow {...pickCols([["Bill No","no"],["Date","date"],["Supplier","party"],["Amount","amount",null,1],["Paid","paid","paid",1],["Balance Due","rem","rem",1],["Status","status","status"],["Entry By",null,"entry"],["Last Edit",null,"edit"],["",null]],cs)}
                sort={{by:sortBy,dir:sortDir,onSort}}/>
            </thead>
            <tbody>
              {pageRows.map((b,ix)=>{
                const i = pg.from+ix;
                const st     = billStatus(b);
                const locked = isLocked(b);
                const rem    = b.cancelled?0:(b.remaining||(b.netTotal-b.netPaid));
                const rowBg  = b.cancelled ? C.slate[50] : (i%2===0?"#fff":"#F9FAFB");
                return(
                  <tr key={b.id}
                    style={{borderBottom:`1px solid ${C.slate[50]}`,
                      background:rowBg,
                      opacity:b.cancelled?0.65:1,position:"relative"}}
                    onMouseEnter={e=>e.currentTarget.style.background=b.cancelled?C.slate[50]:"#f0fdfa"}
                    onMouseLeave={e=>e.currentTarget.style.background=rowBg}>

                    <td style={{padding:"7px 10px",fontWeight:600,color:"#0f766e",whiteSpace:"nowrap"}}>{b.no}{b.cancelled&&<div><CancelTag/></div>}<ByLine rec={b} cols/></td>
                    <td style={{padding:"7px 10px",color:"var(--as-text-2)",fontSize:13}}>{<DateTimeCell date={b.date} createdAt={b.createdAt}/>}</td>
                    <td style={{padding:"7px 10px",fontWeight:500,color:"var(--as-text)",
                      maxWidth:130,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                      {b.supplierName||"—"}
                    </td>
                    
                    <td style={{padding:"7px 10px",textAlign:"right",fontWeight:600,
                      fontVariantNumeric:"tabular-nums",color:"var(--as-text)"}}>
                      {b.cancelled?<><div>{cur} 0</div><WasAmt cur={cur} amount={b.netTotal||0}/></>:<>{cur} {fmtAmt(b.netTotal||0)}</>}
                    </td>
                    {cs.has("paid")&&(<td style={{padding:"7px 10px",textAlign:"right",
                      fontVariantNumeric:"tabular-nums",color:C.green[600],fontWeight:500}}>
                      {b.cancelled?`${cur} 0`:<>{cur} {fmtAmt(b.netPaid||0)}</>}
                    </td>)}
                    {cs.has("rem")&&(<td style={{padding:"7px 10px",textAlign:"right",
                      fontVariantNumeric:"tabular-nums",
                      color:rem>0?C.red[600]:C.slate[300],fontWeight:rem>0?600:400}}>
                      {rem>0?`${cur} ${fmtAmt(rem)}`:"—"}
                      {rem>0&&b.dueDate&&<div style={{fontSize:11.5,fontWeight:600,color:b.dueDate<todayS()?C.red[600]:C.slate[400]}}>Due {b.dueDate}{b.dueDate<todayS()?" · overdue":""}</div>}
                    </td>)}
                    {cs.has("status")&&(<td style={{padding:"7px 10px"}}>{statusBadge(st)}</td>)}
                    {byOn&&<ByCells by={byOn} rec={b}/>}

                    <td style={{padding:"5px 8px",textAlign:"right"}}>
                      <RowActionsMenu entryDate={b.date} actions={[
                        {label:"View", onClick:()=>setViewBill(b), bg:C.indigo[50], color:C.indigo[600], guard:false},
                        {label:hasReturn(b)?"Edit 🔒 Return":((locked||costLockMsg(b.date))?"Edit 🔒":"Edit"),
                          onClick:()=>{ if(locked) return; const m=costLockMsg(b.date); if(m) showNotice(m); else setEditBill(b); },
                          bg:(locked||costLockMsg(b.date))?C.slate[100]:C.amber[50], color:(locked||costLockMsg(b.date))?C.slate[400]:C.amber[600],
                          guard:!(locked||costLockMsg(b.date))},
                        {label:"Print", onClick:()=>openPrintWindow(buildBillReceiptHTML(b,"purchase"), b.printOpt||"a4"),
                          bg:C.slate[100], color:"var(--as-text-2)", guard:false},
                        ...((locked||cancelDayMsg(b.date))?[]:[{label:"Cancel Bill", onClick:()=>{ const m=costLockMsg(b.date); if(m) showNotice(m); else setCancelBill(b); }, bg:"#fef2f2", color:C.red[600], guard:true}]),
                      ]}/>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      }
      <PagerBar p={pg}/>
      {cancelBill&&<CancelBillModal bill={cancelBill} cur={cur} onClose={()=>setCancelBill(null)} onDone={()=>{ setCancelBill(null); reload(); }}/>}

      {/* View Modal */}
      {/* view replaced by full-page BillDetailPage — see early-return above */}

    </div>
  );
}


// ── Purchase Bill Edit Modal ──────────────────────────────────
function PurchaseBillEditModal({ bill, cur, onClose, onSaved }) {
  const saving=useSaving();
  const [dupAckKey,setDupAckKey]=useState("");
  const allItems = (DB.get("inventory")||[]).filter(i=>i.status!=="inactive");
  const allSups  = (DB.get("suppliers")||[]).filter(s=>s.status!=="inactive" && s.profileType!=="customer");
  const allBanks = DB.get("banks")||[];

  const [cart, setCart] = useState(()=>(bill.items||[]).map(it=>({
    rowId:  genId(),
    itemId: it.itemId,
    name:   it.name,
    qty:    it.qty||0,
    pp:     it.cp||it.rate||0,
    rp:     it.rp||0,
    amount: it.amount||(it.qty*(it.cp||it.rate||0)),
    expiry: it.expiry||"",
    isNew:  false,
  })));

  // Units already taken out of this purchase's stock lot (sold, returned, moved to damaged…) — the quantity cannot go below this
  const usedMap = useMemo(()=>{
    const m={};
    (bill.items||[]).forEach(it=>{ fifoEnsureAllocations(it.itemId); m[it.itemId]=fifoLotUsage(it.itemId,"P|"+bill.id); });
    return m;
  },[]);
  const [supSearch,    setSupSearch]    = useState(bill.supplierName||"");
  const [supInvNo,     setSupInvNo]     = useState(bill.supplierInvoiceNo||"");
  const opts = billOpts();
  const [selSup,       setSelSup]       = useState(allSups.find(s=>s.id===bill.supplierId)||null);
  const [supDropOpen,  setSupDropOpen]  = useState(false);
  const [bankSplits,   setBankSplits]   = useState(()=>splitsFromBill(bill));
  const [discType,     setDiscType]     = useState(bill.discType||"pct");
  const [discVal,      setDiscVal]      = useState(String(bill.discVal||0));
  const [cashAmt,      setCashAmt]      = useState(String(bill.cashAmt||0));
  const [comments,     setComments]     = useState(bill.comments||"");
  const [soaDate,      setSoaDate]      = useState(bill.soaDate||"");
  const [itemSearch,   setItemSearch]   = useState("");
  const [itemDrop,     setItemDrop]     = useState(false);
  const [selItem,      setSelItem]      = useState(null);
  const [errMsg,setErrMsg,errTick]=useMsg();
  const ppRef  = useRef("0");
  const rpRef  = useRef("0");
  const qtyRef = useRef("");
  const sm = useSaleMargin(ppRef,rpRef);

  const subTotal = cart.reduce((s,r)=>s+(parseFloat(r.pp)||0)*(qtyNum(r.qty)),0);
  const dv       = parseFloat(discVal)||0;
  const discAmt  = Math.max(0,Math.min(subTotal,discType==="pct"?subTotal*dv/100:dv));
  const srv      = !!bill.serverPurchase;
  const [extra,setExtra]   = useState(String((bill.freight ?? bill.extraCharges) || ""));
  const [freightBank,setFreightBank] = useState(bill.freightBankId||"");
  const [reason,setReason] = useState("");
  const sending   = useRef(false);
  const openVersion = usePurchaseVersion(bill);
  const billTax   = useSaleTax(srv?DB.getObj("company"):null, DB.get("inventory"), srv?bill:null);
  const extraAmt  = Math.max(0,money(Number(extra)||0));
  const taxNow    = billTax(cart.map(r=>({itemId:r.itemId,qty:qtyNum(r.qty),rate:parseFloat(r.pp)||0})), discAmt);
  const netTotal  = srv ? money(Math.max(0,money(subTotal)-money(discAmt))+taxNow.added) : Math.max(0,subTotal-discAmt);
  const cash     = parseFloat(cashAmt)||0;
  const bank     = splitsTotal(bankSplits);
  const netPaid  = r2(cash+bank);
  const splitEnabled = cash>0&&bank>0;
  const selBankId = bankSplits.find(r=>r.bankId)?.bankId||"";
  const remaining= netTotal-netPaid;

  const filtItems=itemSearch.trim()==="" ? [] : (allItems||[]).filter(i=>
    i.name?.toLowerCase().includes(itemSearch.toLowerCase()));

  const pickItem=i=>{
    setSelItem(i); setItemSearch(i.name); setItemDrop(false);
    ppRef.current=String(round2(lastPurchaseRate(i.id,selSup?.id,bill.id)||i.cp||0));
    rpRef.current=String(round2(i.rate||i.salePrice||0));
    sm.load();
  };

  const addToCart=()=>{
    if(!selItem){setErrMsg("Please select an item.");return;}
    const qty=qtyNum(qtyRef.current);
    const pp =parseFloat(ppRef.current)||0;
    const rp =parseFloat(rpRef.current)||0;
    if(!(qty>0)){setErrMsg("Quantity must be greater than 0.");return;}
    // Same item already in cart (pre-filled from the original bill, or added earlier
    // in this edit session) — merge qty into that row instead of a duplicate row,
    // same as the New Purchase Bill module does.
    const existing=cart.findIndex(r=>r.itemId===selItem.id);
    if(existing!==-1){
      setCart(p=>{
        const u=[...p];
        const row=u[existing];
        const nq=row.qty+qty;
        u[existing]={...row,qty:nq,amount:nq*row.pp};
        return u;
      });
    }else{
      setCart(p=>[...p,{rowId:genId(),itemId:selItem.id,name:selItem.name,
        qty,pp,rp,amount:qty*pp,isNew:false}]);
    }
    setSelItem(null);setItemSearch("");setItemDrop(false);
    ppRef.current="0";rpRef.current="0";qtyRef.current=""; sm.reset();
    setErrMsg("");
  };

  const updateRow=(rowId,field,val)=>{
    setCart(p=>p.map(r=>r.rowId!==rowId?r:{...r,[field]:val}));
  };

  const filteredSups = supSearch ? allSups.filter(s=>
    s.name?.toLowerCase().includes(supSearch.toLowerCase())||
    s.phone?.includes(supSearch)) : [];
  const pickSup = s=>{
    setSelSup(s); setSupSearch(s.name); setSupDropOpen(false);
  };
  const handleSupInput = val=>{
    setSupSearch(val); setSupDropOpen(true); setSelSup(null);
  };

  // all-or-nothing: every cashbook / bank / stock / bill change of this edit is saved together or rolled back together
  // a bill made on the server is changed by the server only
  const serverSave = async()=>{
    if(sending.current) return;
    if(cart.length===0){setErrMsg("Add at least one item.");return;}
    if(!selSup){setErrMsg("Please select a supplier from the list.");return;}
    {const se=splitCheck(bankSplits,netTotal); if(se){setErrMsg(se);return;}}
    if(reason.trim().length<3){setErrMsg("Write the reason for this change.");return;}
    if(!openVersion){setErrMsg("The server has not answered yet. Please try again.");return;}
    sending.current=true;
    const r=await updatePurchase(bill.id,openVersion,reason.trim(),{
      supplierId:selSup.id, date:bill.date, phone:bill.phone||"", address:bill.address||"",
      items:cart.map(x=>{
        const rp=parseFloat(x.rp)||0, was=(bill.items||[]).find(i=>i.itemId===x.itemId);
        // a sale price is sent only when it was changed here, so a newer price is not overwritten
        return {itemId:x.itemId, qty:qtyNum(x.qty), rate:parseFloat(x.pp)||0, ...(rp>0&&rp!==(was?.rp||0)?{salePrice:rp}:{}), ...(x.expiry?{expiry:x.expiry}:{})};
      }),
      discType, discVal:Number(discVal)||0, extra:extraAmt, ...(extraAmt>0&&freightBank?{freightBankId:freightBank}:{}), cash:money(cash), banks:cleanSplits(bankSplits).map(x=>({bankId:x.bankId,amount:money(x.amount)})),
      comments, printSize:bill.printOpt||"", supplierInvoiceNo:supInvNo.trim(),
      ...((soaDateAllowed()?soaDate:bill.soaDate)?{soaDate:soaDateAllowed()?soaDate:bill.soaDate}:{}),
      ...(bill.dueDate?{dueDate:bill.dueDate}:{}), ...(bill.poId?{poId:bill.poId,poNo:bill.poNo}:{})});
    sending.current=false;
    if(!r.ok){ setErrMsg(r.error); return; }
    playConfirmSound(); onSaved();
  };
  const save = ()=>{ if(srv){ serverSave(); return; } try{ dbTxn(()=>saveRaw()); }catch(err){ setErrMsg("Could not save — nothing was changed. "+(err&&err.message||err)); } };
  const saveRaw = ()=>{
    { const ym=methodLockMsg(bill.date); if(ym){ setErrMsg(ym); return; } }
    const __tx=costTxBegin();
    if(cart.length===0){setErrMsg("Add at least one item.");return;}
    if(!isFinite(netTotal)||netTotal>AMT_MAX){setErrMsg("Bill total is too large. The maximum is "+fmtAmt(AMT_MAX)+".");return;}
    {const se=splitCheck(bankSplits,netTotal); if(se){setErrMsg(se);return;}}
    if(!selSup){setErrMsg("Please select a supplier from the list.");return;}
    { const zq=cart.find(r=>!(qtyNum(r.qty)>0)); if(zq){setErrMsg(`"${zq.name}" has an invalid quantity. Please enter a quantity above zero.`);return;}
      const zp=cart.find(r=>!(parseFloat(r.pp)>=1)); if(zp){setErrMsg(`"${zp.name}" has an invalid Purchase Price. Please enter a price of at least 1.`);return;} }
    if(opts.supInvoice && supInvNo.trim() && (opts.dupInvoice==="block"||opts.dupInvoice==="warn")){
      const d=(DB.get("bills")||[]).find(b=>b.id!==bill.id&&b.type==="purchase"&&!b.cancelled&&b.supplierId===selSup.id&&normInvNo(b.supplierInvoiceNo)===normInvNo(supInvNo));
      if(d && opts.dupInvoice==="block"){ setErrMsg(`Supplier invoice "${supInvNo.trim()}" is already recorded for ${selSup.name} (Bill #${d.no}). A duplicate is not allowed.`); return; }
      if(d && opts.dupInvoice==="warn" && dupAckKey!==selSup.id+"|"+normInvNo(supInvNo)){
        setDupAckKey(selSup.id+"|"+normInvNo(supInvNo));
        setErrMsg(`Supplier invoice "${supInvNo.trim()}" is already recorded for ${selSup.name} (Bill #${d.no}). Press UPDATE again to save it anyway.`); return; }
    }
    { const miss=cart.find(r=>!r.expiry&&allItems.find(x=>x.id===r.itemId)?.trackExpiry); if(miss){setErrMsg(`Enter the expiry date for "${miss.name}".`);return;} }

    const allBillsDB=DB.get("bills")||[];
    const idx=allBillsDB.findIndex(b=>b.id===bill.id);
    if(idx===-1){setErrMsg("Bill not found.");return;}
    { const lm=costLockMsg(bill.date); if(lm){ setErrMsg(lm); return; } }

    // FIFO lots: this bill's lot cannot go below what has already been sold / returned from it.
    const oldItemIds=(allBillsDB[idx].items||[]).map(i=>i.itemId);
    oldItemIds.forEach(id=>fifoEnsureAllocations(id));
    for(const old of (allBillsDB[idx].items||[])){
      const used=fifoLotUsage(old.itemId,"P|"+bill.id);
      const row=cart.find(r=>r.itemId===old.itemId);
      const newQty=row?(qtyNum(row.qty)):0;
      if(newQty<used-1e-9){
        setErrMsg(row
          ? `"${old.name}" quantity cannot be less than ${used} — ${used} pcs from this purchase are already sold or returned.`
          : `"${old.name}" cannot be removed — ${used} pcs from this purchase are already sold or returned.`);
        return;
      }
    }

    { const se=soaDateErr(soaDate,"purchase",selSup?.id||bill.supplierId,bill.date); if(se){setErrMsg(se);return;} }
    const today=todayS();
    const ref=`edit-${bill.id}`;
    const origDate = bill.date || today; // preserve the bill's original date — editing must not shift it
    const origCreatedAt = bill.createdAt || new Date().toISOString(); // preserve original time too
    const newSupName = selSup?.name || supSearch.trim() || bill.supplierName;

    // Stock: remove this bill's old movement records, add fresh ones reflecting
    // the edited qty (kept for the Item Ledger's audit trail) — the actual stock
    // NUMBER and cost basis are both fully re-derived by recomputeItemCost() after
    // the bill is saved below, so no careful undo/reapply math is needed here.
    const allMoves=DB.get("stock_movements")||[];
    DB.set("stock_movements",allMoves.filter(m=>m.sourceId!==bill.id));

    // Sale Price from the edited cart: the server updates it (and the price history) once the edit is accepted — cost basis is handled by recomputeItemCost() below
    const priceUpdates=cart.filter(r=>r.itemId&&parseFloat(r.rp)>0).map(r=>({id:r.itemId,salePrice:parseFloat(r.rp)}));

    cart.forEach(r=>{
      stockMovement({itemId:r.itemId,type:"in",qty:qtyNum(r.qty),
        source:"purchase",sourceId:bill.id,sourceNo:bill.no,
        note:`Purchase Edit #${bill.no} — ${newSupName}`,date:origDate,createdAt:origCreatedAt});
    });

    // Cashbook: replace
    const allCash=DB.get("cashbook")||[];
    const cashKept=allCash.filter(e=>
      e.ref!==`purchase-${bill.id}`&&e.ref!==ref);
    if(cash>0){
      cashKept.push({id:genId(),type:"out",amount:cash,ref,date:origDate,
        transaction:"Payment to Supplier",
        detail:`${newSupName} — #${bill.no}${bank>0?" (Cash)":""}`,
        note:comments,createdAt:origCreatedAt});
    }
    DB.set("cashbook",cashKept);

    // Bank: replace + balance update
    const allBankTx=DB.get("bank_transactions")||[];
    const oldBankE=allBankTx.filter(e=>e.ref===`purchase-${bill.id}`||e.ref===ref);
    const bankKept=allBankTx.filter(e=>e.ref!==`purchase-${bill.id}`&&e.ref!==ref);
    const allBanksDB=DB.get("banks")||[];
    oldBankE.forEach(e=>{
      const bi=allBanksDB.findIndex(b=>b.id===e.bankId);
      if(bi!==-1) allBanksDB[bi].balance=(allBanksDB[bi].balance||0)+(e.type==="out"?e.amount:-e.amount);
    });
    cleanSplits(bankSplits).forEach(r=>{
      bankKept.push({id:genId(),bankId:r.bankId,type:"out",amount:r.amount,ref,date:origDate,
        transaction:"Payment to Supplier",
        detail:`${newSupName} — #${bill.no} (${(allBanks.find(b=>b.id===r.bankId)||{}).name||"Bank"})`,
        note:comments,createdAt:origCreatedAt});
      const bi=allBanksDB.findIndex(b=>b.id===r.bankId);
      if(bi!==-1) allBanksDB[bi].balance=(allBanksDB[bi].balance||0)-r.amount;
    });
    DB.set("bank_transactions",bankKept);
    DB.set("banks",allBanksDB);

    // Save updated bill
    allBillsDB[idx]={...allBillsDB[idx],
      supplierId:selSup?.id||bill.supplierId,
      supplierName:newSupName,
      ...(opts.supInvoice?{supplierInvoiceNo:supInvNo.trim()}:{}),
      items:cart.map(r=>({itemId:r.itemId,name:r.name,
        qty:qtyNum(r.qty),rate:parseFloat(r.pp)||0,
        cp:parseFloat(r.pp)||0,rp:parseFloat(r.rp)||0,
        amount:(qtyNum(r.qty))*(parseFloat(r.pp)||0),
        ...(r.expiry?{expiry:r.expiry}:{})})),
      subTotal,discType,discVal:dv,discAmt,netTotal,
      netPaid,splitEnabled,cashAmt:cash,bankAmt:bank,
      bankId:selBankId,bankSplits:cleanSplits(bankSplits),remaining,comments,
      soaDate:(soaDateAllowed()?soaDate:(bill.soaDate||""))||undefined,
      updatedAt:new Date().toISOString(),
    };
    allBillsDB[idx]=withEditLog(bill,allBillsDB[idx],cur);
    DB.set("bills",allBillsDB);
    syncPurchaseBillDiscount(allBillsDB[idx]); // keep the Discounts ledger entry in step with the edit
    // Recompute cost fresh from full history now that the edited bill is saved —
    // works correctly regardless of qty/price changes, or how many other bills
    // exist for this item.
    { const ids=[...new Set([...cart.map(r=>r.itemId),...oldItemIds])]; ids.forEach(id=>recomputeItemCost(id));
      const cm=costTxEnd(__tx,ids); if(cm){ setErrMsg(cm); return; } }
    afterSave(()=>{
      if(priceUpdates.length) updatePrices(priceUpdates,"Purchase Bill edit",bill.no).then(q=>{ if(!q.ok){ try{ window.dispatchEvent(new CustomEvent("as-notice",{detail:{title:"Item prices not updated",msg:q.error}})); }catch(e){ /* ignore */ } } });
      playConfirmSound(); onSaved();
    });
  };

  const inp=(x={})=>({height:28,border:`1px solid ${C.slate[200]}`,borderRadius:6,
    padding:"0 8px",fontSize:13,color:"var(--as-text)",background:"#fff",...x});
  const ro=(x={})=>({...inp(x),background:C.slate[50],color:"var(--as-text-2)"});

  const mP=opts.billLayout!=="classic";
  const pLeft=(<>
        {/* LEFT — Search Stock */}
        <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:12}}>
          <div style={{fontSize:13,fontWeight:700,color:"#0f766e",marginBottom:8,
            textTransform:"uppercase",letterSpacing:"0.5px"}}>Search Stock</div>
          <div style={{position:"relative",marginBottom:6}}>
            <input value={itemSearch}
              onChange={e=>{setItemSearch(e.target.value);setItemDrop(true);setSelItem(null);}}
              onBlur={()=>setItemDrop(false)}
              placeholder="Search item…" style={inp({width:"100%"})}/>
            {itemDrop&&filtItems.length>0&&(
              <div onMouseDown={e=>e.preventDefault()} style={{position:"absolute",top:32,left:0,right:0,background:"#fff",
                border:`1px solid ${C.slate[200]}`,borderRadius:6,zIndex:500,
                maxHeight:150,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,0.12)"}}>
                {filtItems.map(i=>(
                  <div key={i.id} onClick={()=>pickItem(i)}
                    style={{padding:"6px 10px",cursor:"pointer",fontSize:13,
                      borderBottom:`1px solid ${C.slate[50]}`}}
                    onMouseEnter={e=>e.currentTarget.style.background="#eef2ff"}
                    onMouseLeave={e=>e.currentTarget.style.background=""}>
                    <div style={{fontWeight:500}}>{i.name}</div>
                    <div style={{fontSize:12.5,color:"var(--as-text-3)"}}>Stock: {i.stock||0} · CP: {cur}{fmtAmt(i.cp||0)}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:6,marginBottom:6}}>
            <div><div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Category</div>
              <input readOnly value={selItem?.category||""} style={ro({width:"100%"})}/></div>
            <div><div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>In Stock</div>
              <input readOnly value={selItem?.stock??""} style={ro({width:"100%",textAlign:"right"})}/></div>
          </div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:5,marginBottom:6}}>
            <div>
              <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>P. Price</div>
              <input type="number" onChange={e=>sm.onPP(e.target.value)}
                defaultValue={ppRef.current} key={itemSearch+"pp"+(selItem?.id||"")} style={inp({width:"100%",textAlign:"right"})}/>
            </div>
            <div>
              <SaleMgGroup lbl={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}} sm={sm} kseed={itemSearch+"rp"+(selItem?.id||"")} base={inp({width:"100%",textAlign:"right"})}/>
            </div>
            <div>
              <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Qty</div>
              <input type="number" min={1} defaultValue={qtyRef.current} placeholder="0"
                key={itemSearch+"qty"}
                onChange={e=>qtyRef.current=e.target.value}
                style={inp({width:"100%",textAlign:"right"})}/>
            </div>
          </div>
          <button onClick={addToCart}
            style={{width:"100%",height:28,background:C.green[600],color:"#fff",
              border:"none",borderRadius:6,fontSize:13,fontWeight:700,cursor:"pointer"}}>
            🛒 ADD TO CART
          </button>
        </div>

</>);
  const pSup=(<>
          {/* Supplier */}
          <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:mP?"8px 12px":10,display:"grid",gridTemplateColumns:mP&&opts.supInvoice?"2fr 1.3fr":"1fr",gap:mP?10:0,alignItems:"start"}}>
           <div style={{position:"relative"}}>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Supplier</div>
            <input value={supSearch} onChange={e=>handleSupInput(e.target.value)}
              onBlur={()=>setSupDropOpen(false)}
              style={inp({width:"100%",color:selSup?C.slate[800]:C.red[600],fontWeight:selSup?400:600})}/>
            {supDropOpen&&filteredSups.length>0&&(
              <div onMouseDown={e=>e.preventDefault()} style={{position:"absolute",top:52,left:0,right:0,background:"#fff",
                border:`1px solid ${C.slate[200]}`,borderRadius:6,zIndex:500,
                maxHeight:160,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,0.12)"}}>
                {filteredSups.map(s=>(
                  <div key={s.id} onClick={()=>pickSup(s)}
                    style={{padding:"7px 10px",cursor:"pointer",fontSize:13,borderBottom:`1px solid ${C.slate[50]}`}}
                    onMouseEnter={e=>e.currentTarget.style.background=C.indigo[50]}
                    onMouseLeave={e=>e.currentTarget.style.background=""}>
                    <div style={{fontWeight:500,color:"var(--as-text)"}}><PName p={s}/></div>
                    <div style={{fontSize:12.5,color:"var(--as-text-3)"}}>{s.phone}</div>
                  </div>
                ))}
              </div>
            )}
            {!selSup&&<div style={{fontSize:12,color:C.red[600],marginTop:2}}>⚠ Select a supplier from the list</div>}
           </div>
            {opts.supInvoice&&(
              <div style={{marginTop:mP?0:8}}>
                <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Supplier Invoice No. (optional)</div>
                <input value={supInvNo} maxLength={40} onChange={e=>setSupInvNo(e.target.value)} placeholder="Optional"
                  style={inp({width:"100%"})}/>
              </div>)}
          </div>

</>);
  const pCart=(<>
          {/* Cart Table */}
          <div style={{border:`1px solid ${C.slate[200]}`,borderRadius:8,overflow:"hidden"}}>
            <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
              <thead>
                <tr style={{background:"#f0fdfa"}}>
                  {["#","Item","P.Price","Sale Price","Qty","Amount",""].map((h,i)=>(
                    <th key={i} style={{padding:"6px 10px",textAlign:i>1&&i<6?"right":"left",
                      fontWeight:600,color:"#0f766e",fontSize:12.5,
                      borderBottom:`1px solid #99f6e4`}}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {cart.length===0
                  ?<tr><td colSpan={7} style={{padding:"20px",textAlign:"center",
                    color:"var(--as-text-3)",fontSize:13}}>No items</td></tr>
                  :cart.map((r,i)=>(
                    <tr key={r.rowId} style={{borderBottom:`1px solid ${C.slate[50]}`}}>
                      <td style={{padding:"4px 10px",color:"var(--as-text-3)",fontSize:13}}>{i+1}</td>
                      <td style={{padding:"4px 10px",fontWeight:500,color:"var(--as-text)"}}>{r.name}
                        {(allItems.find(x=>x.id===r.itemId)?.trackExpiry||r.expiry)&&(
                          <div style={{display:"flex",alignItems:"center",gap:5,marginTop:2}}>
                            <span style={{fontSize:12,color:"var(--as-text-3)",fontWeight:400}}>Expiry</span>
                            <input type="date" value={r.expiry||""} onChange={e=>updateRow(r.rowId,"expiry",e.target.value)}
                              style={{height:22,border:`1px solid ${(!r.expiry&&allItems.find(x=>x.id===r.itemId)?.trackExpiry)?C.red[500]:C.indigo[200]}`,borderRadius:6,padding:"0 4px",fontSize:12.5}}/>
                          </div>)}
                      </td>
                      <td style={{padding:"3px 5px",textAlign:"right"}}>
                        <input type="number" value={r.pp}
                          onChange={e=>updateRow(r.rowId,"pp",e.target.value)}
                          style={{width:65,height:24,border:`1px solid ${C.indigo[200]}`,
                            borderRadius:6,padding:"0 4px",fontSize:13,textAlign:"right"}}/>
                      </td>
                      <td style={{padding:"3px 5px",textAlign:"right"}}>
                        <input type="number" value={r.rp}
                          onChange={e=>updateRow(r.rowId,"rp",e.target.value)}
                          style={{width:65,height:24,border:`1px solid ${C.indigo[200]}`,
                            borderRadius:6,padding:"0 4px",fontSize:13,textAlign:"right"}}/>
                      </td>
                      <td style={{padding:"3px 5px",textAlign:"right"}}>
                        <input type="number" min={Math.max(1,usedMap[r.itemId]||0)} value={r.qty}
                          onChange={e=>updateRow(r.rowId,"qty",e.target.value)}
                          onBlur={()=>{ const u=usedMap[r.itemId]||0; if((qtyNum(r.qty))<u){ updateRow(r.rowId,"qty",String(u)); setErrMsg(`"${r.name}" quantity cannot be less than ${u} — ${u} pcs from this purchase are already sold or returned.`); } }}
                          style={{width:50,height:24,border:`1px solid ${(qtyNum(r.qty))<(usedMap[r.itemId]||0)?C.red[500]:C.indigo[200]}`,
                            borderRadius:6,padding:"0 4px",fontSize:13,textAlign:"right"}}/>
                      </td>
                      <td style={{padding:"4px 10px",textAlign:"right",fontWeight:600,color:"var(--as-text)"}}>
                        {fmtAmt((parseFloat(r.pp)||0)*(qtyNum(r.qty)))}
                      </td>
                      <td style={{padding:"4px 6px"}}>
                        <button disabled={(usedMap[r.itemId]||0)>0}
                          onClick={()=>setCart(cart.filter(c=>c.rowId!==r.rowId))}
                          style={{width:20,height:20,borderRadius:4,border:"none",opacity:(usedMap[r.itemId]||0)>0?.35:1,
                            background:"#fef2f2",color:C.red[500],cursor:(usedMap[r.itemId]||0)>0?"not-allowed":"pointer",fontSize:13}}>✕</button>
                      </td>
                    </tr>
                  ))
                }
              </tbody>
            </table>

            {srv&&(
              <div style={{padding:"8px 10px",borderTop:`1px solid ${C.slate[100]}`}}>
                <input value={reason} onChange={e=>setReason(e.target.value)} placeholder="Reason for this change (required)"
                  style={{width:"100%",height:28,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 7px",fontSize:13}}/>
              </div>)}

            {/* Comments */}
            <div style={{padding:"8px 10px",borderTop:`1px solid ${C.slate[100]}`,background:C.slate[50]}}>
              <textarea value={comments} onChange={e=>setComments(e.target.value)}
                placeholder="Comments / notes…" rows={mP?1:2} maxLength={300}
                style={{width:"100%",border:`1px solid ${C.slate[200]}`,borderRadius:6,
                  padding:"5px 8px",fontSize:13,color:"var(--as-text)",resize:"none",
                  fontFamily:"'Inter',sans-serif"}}/>
            </div>
          </div>

</>);
  const pBtnClassic=(
            <button onClick={save}
              style={{width:"100%",height:36,borderRadius:6,border:"none",cursor:"pointer",
                background:"#0f766e",color:"#fff",fontSize:14,fontWeight:700,marginTop:10}}>
              {saving?"Saving...":"✓ UPDATE PURCHASE BILL"}
            </button>
);
  const pBtnModern=(
            <button onClick={save}
              style={{width:"100%",height:42,borderRadius:8,border:"none",cursor:"pointer",background:"linear-gradient(135deg,#0f766e,#14a89b)",color:"#fff",fontSize:14,fontWeight:700,letterSpacing:"0.5px",boxShadow:"0 6px 16px rgba(15,118,110,0.28)"}}>
              {saving?"Saving...":"✓ UPDATE PURCHASE BILL"}
            </button>
  );
  const pSum=(<>
          {/* Payment Summary */}
          <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,
            borderRadius:8,padding:mP?"8px 12px":"10px 14px"}}>
            <div style={{display:"grid",gridTemplateColumns:mP?"minmax(0,1fr)":"1fr 1fr 1fr",gap:mP?6:12}}>
              <div>
                <div style={{display:"flex",justifyContent:"space-between",marginBottom:5}}>
                  <span style={{fontSize:13,color:"var(--as-text-2)"}}>Sub Total:</span>
                  <span style={{fontSize:13,fontWeight:600}}>{cur} {fmtAmt(subTotal)}</span>
                </div>
                <div style={{display:"flex",alignItems:"center",gap:6,marginBottom:8}}>
                  <span style={{fontSize:13,color:"var(--as-text-2)"}}>Disc:</span>
                  <div style={{display:"flex",border:`1px solid ${C.slate[200]}`,borderRadius:6,overflow:"hidden"}}>
                    {[["pct","%"],["rs","Rs"]].map(([v,l])=>(
                      <button key={v} onClick={()=>setDiscType(v)}
                        style={{height:22,padding:"0 7px",border:"none",cursor:"pointer",
                          fontSize:12.5,fontWeight:600,
                          background:discType===v?"#0f766e":"#fff",
                          color:discType===v?"#fff":C.slate[500]}}>{l}</button>
                    ))}
                  </div>
                  <input value={discVal} type="number" min={0}
                    onChange={e=>setDiscVal(e.target.value)}
                    style={{width:50,height:24,border:`1px solid ${C.slate[200]}`,
                      borderRadius:6,padding:"0 5px",fontSize:13,textAlign:"right"}}/>
                </div>
                {srv&&(
                  <div style={{display:"flex",alignItems:"center",gap:6,marginBottom:8}}>
                    <span style={{fontSize:13,color:"var(--as-text-2)"}}>Transport (paid separately):</span>
                    <input value={extra} type="number" min={0} onChange={e=>setExtra(e.target.value)}
                      style={{width:70,height:24,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 5px",fontSize:13,textAlign:"right"}}/>
                    <select value={freightBank} onChange={e=>setFreightBank(e.target.value)}
                      style={{height:24,border:`1px solid ${C.slate[200]}`,borderRadius:6,fontSize:12,maxWidth:110}}>
                      <option value="">from Cash</option>
                      {(DB.get("banks")||[]).map(x=><option key={x.id} value={x.id}>from {x.name}</option>)}
                    </select>
                  </div>)}
                {srv&&taxNow.tax>0&&(
                  <div style={{display:"flex",justifyContent:"space-between",fontSize:13,color:"var(--as-text-2)",marginBottom:4}}>
                    <span>{taxNow.added>0?"Tax:":"Tax (in price):"}</span><span>{cur} {fmtAmt(taxNow.tax)}</span>
                  </div>)}
                <div style={{display:"flex",justifyContent:"space-between",
                  padding:"5px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                  <span style={{fontSize:14,fontWeight:700,color:"var(--as-text)"}}>Net Total:</span>
                  <span style={{fontSize:14,fontWeight:700,color:"#0f766e"}}>{cur} {fmtAmt(netTotal)}</span>
                </div>
              </div>
              <div>
                <PayFields cashAmt={cashAmt} setCashAmt={setCashAmt} onPaid={()=>setCashAmt(String(Math.max(0,r2(netTotal-bank))))} splits={bankSplits} setSplits={setBankSplits}
                  banks={allBanks} netTotal={netTotal} cur={cur} kind="out" h={mP?26:28}/>
              </div>
              <div>
                <div style={{marginBottom:8}}>
                  <div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>Net Paid</div>
                  <input readOnly value={fmtAmt(netPaid)}
                    style={{...inp(),width:"100%",textAlign:"right",
                      fontWeight:700,background:C.slate[50]}}/>
                </div>
                <div style={{display:"flex",justifyContent:"space-between",gap:8}}>
                  <span style={{fontSize:13,fontWeight:600,color:"var(--as-text-2)"}}>Balance Due:</span>
                  <span style={{fontSize:14,fontWeight:700,
                    color:remaining>0?C.red[600]:remaining<0?"#7c3aed":C.green[600]}}>
                    {remaining<0?`-${cur} ${fmtAmt(Math.abs(remaining))}`:`${cur} ${fmtAmt(Math.abs(remaining))}`}
                  </span>
                </div>
              </div>
            </div>
            {!mP&&pBtnClassic}
          </div>
</>);
  const pSearchM=(
    <div style={{background:"#fff",border:"1px solid var(--as-border)",borderRadius:12,padding:"8px 10px"}}>
      <div style={{display:"grid",gridTemplateColumns:"minmax(160px,3fr) 72px 96px 96px 76px auto",gap:8,alignItems:"end"}}>
        <div style={{position:"relative"}}><div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>Search item</div>
          <input value={itemSearch}
            onChange={e=>{setItemSearch(e.target.value);setItemDrop(true);setSelItem(null);}}
            onBlur={()=>setItemDrop(false)}
            placeholder="Search item…" style={inp({width:"100%"})}/>
          {itemDrop&&filtItems.length>0&&(
            <div onMouseDown={e=>e.preventDefault()} style={{position:"absolute",top:52,left:0,right:0,background:"#fff",
              border:`1px solid ${C.slate[200]}`,borderRadius:6,zIndex:500,
              maxHeight:170,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,0.12)"}}>
              {filtItems.map(i=>(
                <div key={i.id} onClick={()=>pickItem(i)}
                  style={{padding:"6px 10px",cursor:"pointer",fontSize:13,borderBottom:`1px solid ${C.slate[50]}`}}
                  onMouseEnter={e=>e.currentTarget.style.background="#eef2ff"}
                  onMouseLeave={e=>e.currentTarget.style.background=""}>
                  <div style={{fontWeight:500}}>{i.name}</div>
                  <div style={{fontSize:12.5,color:"var(--as-text-3)"}}>Stock: {i.stock||0} · CP: {cur}{fmtAmt(i.cp||0)}</div>
                </div>))}
            </div>)}
        </div>
        <div><div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>In Stock</div><input readOnly value={selItem?.stock??""} style={ro({width:"100%",textAlign:"right"})}/></div>
        <div><div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>P. Price</div><input type="number" onChange={e=>sm.onPP(e.target.value)} defaultValue={ppRef.current} key={itemSearch+"pp"+(selItem?.id||"")} style={inp({width:"100%",textAlign:"right"})}/></div>
        <div><SaleMgGroup lbl={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}} sm={sm} kseed={itemSearch+"rp"+(selItem?.id||"")} base={inp({width:"100%",textAlign:"right"})}/></div>
        <div><div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>Qty</div><input type="number" min={1} defaultValue={qtyRef.current} placeholder="0" key={itemSearch+"qty"} onChange={e=>qtyRef.current=e.target.value} style={inp({width:"100%",textAlign:"right"})}/></div>
        <button onClick={addToCart} style={{height:32,padding:"0 16px",background:"linear-gradient(135deg,#0f766e,#14a89b)",color:"#fff",border:"none",borderRadius:6,fontSize:13,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap"}}>ADD TO CART</button>
      </div>
    </div>
  );
  return(
    <div className="mod">
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:16}}>
        <button onClick={onClose} style={{height:32,padding:"0 12px",background:"#fff",
          border:`1px solid ${C.slate[200]}`,borderRadius:6,fontSize:13,fontWeight:600,
          color:"var(--as-text)",cursor:"pointer"}}>← Back</button>
        <div style={{fontSize:16.5,fontWeight:700,color:"var(--as-text)"}}>Edit Purchase Bill — {bill.no}</div>
        <SoaDate value={soaDate} onChange={setSoaDate} base={bill.date} style={{marginLeft:"auto"}}/>
      </div>

      <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>

      {mP?(
        <div style={{display:"flex",flexDirection:"column",gap:8,maxWidth:1500,margin:"0 auto"}}>
          {pSup}
          <div style={{display:"grid",gridTemplateColumns:"minmax(0,7fr) minmax(0,3fr)",gap:10,alignItems:"start"}}>
            <div style={{display:"flex",flexDirection:"column",gap:8,minWidth:0}}>
              {pSearchM}
              {pCart}
              {pBtnModern}
            </div>
            <div style={{position:"sticky",top:6}}>
              {pSum}
            </div>
          </div>
        </div>
      ):(
      <div style={{display:"grid",gridTemplateColumns:"200px 1fr",gap:12}}>
        {pLeft}
        <div style={{display:"flex",flexDirection:"column",gap:10}}>
          {pSup}
          {pCart}
          {pSum}
        </div>
      </div>
      )}
    </div>
  );
}
