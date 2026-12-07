// AryanaSoft: module "profit-loss" (auto-split from the original single file; code unchanged)

import { useMemo, useRef, useState } from "react";
import { BillQuickViewModal } from "./customer-soa.jsx";
import { PlChart, PlLine, plOpts } from "./daily-activities.jsx";
import { DashCard, DashHBars, DashKpi, _pct, dashKpiGrid } from "./dashboard.jsx";
import { todayS } from "./dates-entries.jsx";
import { DB } from "./db.jsx";
import { rpAddDays } from "./financial-reports.jsx";
import { DateTimeCell, fmtAmt, fmtDate } from "./format-utils.jsx";
import { fifoCostMaps, stockAdjustments } from "./inventory-core.jsx";
import { buildReportHTML, openPrintWindow } from "./print.jsx";
import { DateChips, useBackState } from "./shell-widgets.jsx";
import { discKind } from "./sounds-discounts.jsx";
import { Modal, PrintBtn } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// PROFIT & LOSS MODULE
// ══════════════════════════════════════════════════════════════
// P&L → click a discount row: list of the records behind it, each with a View button to its source document
function PlSourceView({rec, cur, onClose}){
  const st = rec.sourceType;
  if(st==="pur_bill_discount"){
    const b=(DB.get("bills")||[]).find(x=>x.id===rec.sourceId);
    if(b) return <BillQuickViewModal bill={b} cur={cur} onClose={onClose}/>;
  }
  let src=null, kv=[];
  if(st==="cust_payment_discount"||st==="sup_payment_discount"){
    const isC = st==="cust_payment_discount";
    src=(DB.get(isC?"customer_payments":"supplier_payments")||[]).find(x=>x.id===rec.sourceId);
    if(src) kv=[["Type",isC?"Customer Payment":"Supplier Payment"],["Date & Time",<DateTimeCell date={src.date} createdAt={src.createdAt}/>],
      ["Ref No.",src.refNo||"—"],["Party",src.customerName||src.supplierName||rec.party||"—"],
      ["Mode",src.mode||src.type||"—"],["Method",src.method||"—"],
      ["Amount",`${cur} ${fmtAmt(src.amount||0)}`],["Discount",`${cur} ${fmtAmt(Math.abs(rec.amount))}`],["Note",src.note||"—"]];
  } else if(st==="pur_return_discount"){
    src=(DB.get("purchase_returns")||[]).find(x=>x.id===rec.sourceId);
    if(src) kv=[["Type","Purchase Return"],["Date & Time",<DateTimeCell date={src.date} createdAt={src.createdAt}/>],
      ["Ref No.",src.refNo||"—"],["Bill",src.billNo?`#${src.billNo}`:"—"],["Party",src.supplierName||rec.party||"—"],
      ["Sub Total",`${cur} ${fmtAmt(src.subTotal||0)}`],["Discount",`${cur} ${fmtAmt(Math.abs(rec.amount))}`],
      ["Net Refundable",`${cur} ${fmtAmt(src.netRefundable||0)}`]];
  }
  return (
    <Modal title={`Source — ${rec.refNo||rec.title}`} onClose={onClose} width={460}>
      {!src ? <div style={{color:"var(--as-text-2)",fontSize:13,padding:"10px 0"}}>The source document no longer exists.</div> : (
        <div style={{display:"grid",gap:0}}>
          {kv.map(([k,v])=>(
            <div key={k} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,padding:"9px 2px",borderBottom:"1px solid #F3F4F6",fontSize:13}}>
              <span style={{color:"var(--as-text-2)"}}>{k}</span><span style={{color:"var(--as-text)",fontWeight:500,textAlign:"right"}}>{v}</span>
            </div>))}
        </div>)}
      <div style={{display:"flex",justifyContent:"flex-end",marginTop:14}}>
        <button onClick={onClose} style={{height:34,padding:"0 16px",border:"1px solid var(--as-border)",borderRadius:8,background:"#fff",cursor:"pointer",fontSize:13}}>Close</button>
      </div>
    </Modal>
  );
}

function StockAdjModal({adj, cur, from, to, onClose}){
  const sorted=[...adj.recs].sort((a,b)=>String(b.createdAt||b.date).localeCompare(String(a.createdAt||a.date)));
  const impact=r=>r.type==="in"?r.value:-r.value;       // + gain, − loss
  const fv=v=>`${v<0?"-":""}${cur} ${fmtAmt(Math.abs(v))}`;
  const col=v=>v>0?"#16A34A":v<0?"#DC2626":"#6B7280";
  const print=()=>openPrintWindow(buildReportHTML({title:"Stock Adjustment (Audit)", fromDate:from, toDate:to,
    columns:[{label:"Date"},{label:"Item"},{label:"Reason"},{label:"Qty",align:"right"},{label:"Amount (at cost)",align:"right"}],
    rows:sorted.map(r=>[{t:fmtDate(r.date)},{t:r.item},{t:r.reason||"—"},{t:(r.type==="in"?"+":"-")+r.qty,al:"right"},{t:fv(impact(r)),al:"right"}]),
    totalRow:[{t:"Total",b:true},{t:""},{t:""},{t:""},{t:fv(adj.net),al:"right",b:true}]}),"a4");
  const th={textAlign:"left",fontSize:12,fontWeight:600,color:"var(--as-text-2)",padding:"8px 10px",borderBottom:"1px solid var(--as-border)",whiteSpace:"nowrap"};
  const td={padding:"9px 10px",fontSize:13,borderBottom:"1px solid #F3F4F6",color:"var(--as-text)"};
  return (
    <Modal title="Stock Adjustment (Audit)" onClose={onClose} width={720}>
      <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:10}}>
        Stock removed is a loss and stock added is a gain, both valued at cost price. Loss {cur} {fmtAmt(adj.loss)} · Gain {cur} {fmtAmt(adj.gain)}
      </div>
      <div style={{overflowX:"auto",maxHeight:"58vh",overflowY:"auto"}}>
        <table style={{width:"100%",borderCollapse:"collapse"}}>
          <thead><tr><th style={th}>Date & Time</th><th style={th}>Item</th><th style={th}>Reason</th>
            <th style={{...th,textAlign:"right"}}>Qty</th><th style={{...th,textAlign:"right"}}>Amount</th></tr></thead>
          <tbody>
            {sorted.map(r=>(
              <tr key={r.id}>
                <td style={td}><DateTimeCell date={r.date} createdAt={r.createdAt}/></td>
                <td style={td}>{r.item}</td>
                <td style={td}>{r.reason||"—"}{r.note?<div style={{fontSize:12,color:"var(--as-text-3)"}}>{r.note}</div>:null}</td>
                <td style={{...td,textAlign:"right",fontFamily:"'Inter',system-ui,sans-serif",color:col(impact(r))}}>{r.type==="in"?"+":"-"}{r.qty}</td>
                <td style={{...td,textAlign:"right",fontFamily:"'Inter',system-ui,sans-serif",color:col(impact(r))}}>{fv(impact(r))}</td>
              </tr>))}
            <tr>
              <td style={{...td,fontWeight:700,background:"#F9FAFB"}} colSpan={4}>Total · {sorted.length} {sorted.length===1?"record":"records"}</td>
              <td style={{...td,textAlign:"right",fontWeight:700,background:"#F9FAFB",fontFamily:"'Inter',system-ui,sans-serif",color:col(adj.net)}}>{fv(adj.net)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:14}}>
        <PrintBtn onClick={print}/>
        <button onClick={onClose} style={{height:34,padding:"0 16px",border:"1px solid var(--as-border)",borderRadius:8,background:"#fff",cursor:"pointer",fontSize:13}}>Close</button>
      </div>
    </Modal>
  );
}


function PlDiscModal({label, records, cur, from, to, onClose}){
  const [view,setView]=useBackState(null);
  const sorted=[...records].sort((a,b)=>String(b.createdAt||b.date).localeCompare(String(a.createdAt||a.date)));
  const impact=r=>-(r.amount||0);                     // + helps profit, − reduces it
  const total=sorted.reduce((t,r)=>t+impact(r),0);
  const fv=(v)=>`${v<0?"-":""}${cur} ${fmtAmt(Math.abs(v))}`;
  const col=v=>v>0?"#16A34A":v<0?"#DC2626":"#6B7280";
  const print=()=>openPrintWindow(buildReportHTML({title:label, fromDate:from, toDate:to,
    columns:[{label:"Date"},{label:"Ref No."},{label:"Party"},{label:"Amount",align:"right"}],
    rows:sorted.map(r=>[{t:fmtDate(r.date)},{t:r.refNo||"—"},{t:r.party||"—"},{t:fv(impact(r)),al:"right"}]),
    totalRow:[{t:"Total",b:true},{t:""},{t:""},{t:fv(total),al:"right",b:true}]}),"a4");
  const th={textAlign:"left",fontSize:12,fontWeight:600,color:"var(--as-text-2)",padding:"8px 10px",borderBottom:"1px solid var(--as-border)",whiteSpace:"nowrap"};
  const td={padding:"9px 10px",fontSize:13,borderBottom:"1px solid #F3F4F6",color:"var(--as-text)"};
  return (<>
    <Modal title={label} onClose={onClose} width={680}>
      <div style={{overflowX:"auto",maxHeight:"60vh",overflowY:"auto"}}>
        <table style={{width:"100%",borderCollapse:"collapse"}}>
          <thead><tr><th style={th}>Date & Time</th><th style={th}>Reference</th><th style={th}>Party</th>
            <th style={{...th,textAlign:"right"}}>Amount</th><th style={th}></th></tr></thead>
          <tbody>
            {sorted.map(r=>(
              <tr key={r.id}>
                <td style={td}><DateTimeCell date={r.date} createdAt={r.createdAt}/></td>
                <td style={{...td,fontFamily:"'Inter',system-ui,sans-serif"}}>{r.refNo||"—"}</td>
                <td style={td}>{r.party||"—"}</td>
                <td style={{...td,textAlign:"right",fontFamily:"'Inter',system-ui,sans-serif",color:col(impact(r))}}>{fv(impact(r))}</td>
                <td style={td}><button onClick={()=>setView(r)} style={{height:28,padding:"0 12px",border:"1px solid var(--as-border)",borderRadius:6,background:"#fff",cursor:"pointer",fontSize:12.5}}>View</button></td>
              </tr>))}
            <tr>
              <td style={{...td,fontWeight:700,background:"#F9FAFB"}} colSpan={3}>Total · {sorted.length} {sorted.length===1?"record":"records"}</td>
              <td style={{...td,textAlign:"right",fontWeight:700,background:"#F9FAFB",fontFamily:"'Inter',system-ui,sans-serif",color:col(total)}}>{fv(total)}</td>
              <td style={{...td,background:"#F9FAFB"}}></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:14}}>
        <PrintBtn onClick={print}/>
        <button onClick={onClose} style={{height:34,padding:"0 16px",border:"1px solid var(--as-border)",borderRadius:8,background:"#fff",cursor:"pointer",fontSize:13}}>Close</button>
      </div>
    </Modal>
    {view && <PlSourceView rec={view} cur={cur} onClose={()=>setView(null)}/>}
  </>);
}


// Profit & Loss figures for any date range. Shared by the P&L report and the dashboard so both always agree.
// sh = {fcm:null,cache:{}} lets a caller reuse the FIFO cost maps across many ranges.
export function plCalc(from, to, sh) {
    const inRange = d => (!from||d>=from) && (!to||d<=to);

    // ── Revenue ──────────────────────────────────────────────
    const saleBills = (DB.get("bills")||[]).filter(b=>b.type==="sale"&&inRange(b.date));
    const grossRevenue = saleBills.reduce((s,b)=>s+(b.netTotal||0),0);

    const saleReturns = (DB.get("sale_returns")||[]).filter(r=>inRange(r.date));
    const salesReturnAmt = saleReturns.reduce((s,r)=>s+(r.netRefundable||0),0);
    // Display split only (profit unchanged): a return deduction is income kept from the customer's refund.
    const saleReturnDeduction = Math.max(0,saleReturns.reduce((s,r)=>s+(((r.subTotal||0)-(r.netRefundable||0))||0),0));

    const netRevenue = grossRevenue - salesReturnAmt;

    // ── COGS ─────────────────────────────────────────────────
    // Sum cp × qty for each sold item (from sale bills)
    // FIFO: every sale line costs exactly the lots it took from; a sale return gives back the cost of
    // the units it returned to those lots (see fifoCostMaps). Falls back to the frozen line cp only if a line has no lots.
    const fcm = sh.fcm || (sh.fcm = fifoCostMaps());
    let cogs = 0;
    saleBills.forEach(b=>{
      (b.items||[]).forEach(it=>{
        const k=`${b.id}|${it.itemId}`;
        cogs += (fcm.line[k]!==undefined) ? fcm.line[k] : (it.cp||0) * (it.qty||0);
      });
    });
    // Reduce COGS for sale returns (return items had cost)
    saleReturns.forEach(r=>{
      (r.items||[]).forEach(it=>{
        const k=`${r.id}|${it.itemId}`;
        if(fcm.ret[k]!==undefined){ cogs -= fcm.ret[k]; return; }
        const bill = saleBills.find(b=>b.id===r.billId);
        const bItem = bill?.items?.find(i=>i.itemId===it.itemId);
        cogs -= (bItem?.cp||0) * (it.returnQty||0);
      });
    });
    cogs = Math.max(0, cogs);

    const grossProfit = netRevenue - cogs;
    const grossMargin = netRevenue > 0 ? (grossProfit/netRevenue*100) : 0;

    // ── Operating Expenses ────────────────────────────────────
    const expenses = (DB.get("expenses")||[]).filter(e=>inRange(e.date)&&e.method!=="noncash");
    const totalExpenses = expenses.reduce((s,e)=>s+(e.amount||0),0);

    // Customer discounts (non-cash, show separately)
    const discountExpenses = (DB.get("discounts")||[]).filter(e=>inRange(e.date));
    const totalDiscounts = discountExpenses.reduce((s,e)=>s+(e.amount||0),0);
    // Split of the non-cash group, so each kind gets its own P&L row. Supplier Discount is
    // NEGATIVE (a deduction: discounts received on supplier payments and on Purchase Bills).
    const discSum = fn => discountExpenses.filter(fn).reduce((s,e)=>s+(e.amount||0),0);
    const supplierDiscount  = discSum(e=>discKind(e)==="supplier");
    const purReturnDiscount = discSum(e=>discKind(e)==="purReturn");
    const customerDiscount  = totalDiscounts - supplierDiscount - purReturnDiscount;
    const discRecords = {
      supplier:  discountExpenses.filter(e=>discKind(e)==="supplier"),
      customer:  discountExpenses.filter(e=>discKind(e)==="customer"),
      purReturn: discountExpenses.filter(e=>discKind(e)==="purReturn"),
    };

    // ── Other Income ─────────────────────────────────────────
    // NOTE: Purchase returns are NOT counted as income here. Buying inventory never
    // reduces Net Profit in the first place (only COGS on goods actually SOLD does),
    // so refunding an unsold-goods return must not be added as profit either — it's a
    // pure balance-sheet reversal (inventory value + cash/payables), not a P&L event.
    const purReturns = (DB.get("purchase_returns")||[]).filter(r=>inRange(r.date));
    const purReturnIncome = purReturns.reduce((s,r)=>s+(r.netRefundable||0),0);

    // Asset sale gain/loss
    let assetGainLoss = 0;
    (DB.get("assets")||[]).filter(a=>a.saleOut&&inRange(a.saleOut.date)).forEach(a=>{
      assetGainLoss += (a.saleOut.gainLoss||0);
    });

    // ── Net Profit ───────────────────────────────────────────
    const operatingProfit = grossProfit - totalExpenses - totalDiscounts;
    const stockAdj = stockAdjustments(inRange, sh.cache);   // audit loss / gain at lot cost
    const netProfit = operatingProfit + assetGainLoss + stockAdj.net;
    const netMargin = netRevenue > 0 ? (netProfit/netRevenue*100) : 0;

    // ── Expense breakdown by category ────────────────────────
    const expByCategory = {};
    expenses.forEach(e=>{
      expByCategory[e.title] = (expByCategory[e.title]||0)+e.amount;
    });

    return {
      grossRevenue, salesReturnAmt, saleReturnDeduction, netRevenue,
      cogs, grossProfit, grossMargin,
      totalExpenses, totalDiscounts, expByCategory,
      supplierDiscount, purReturnDiscount, customerDiscount, discRecords,
      purReturnIncome, assetGainLoss, stockAdj,
      operatingProfit, netProfit, netMargin,
      saleBillsCount: saleBills.length,
      saleReturnsCount: saleReturns.length,
    };
  }


export function ProfitLossModule() {
  const cur = DB.getObj("company").currency ?? "Rs.";
  const today = todayS();
  const firstDay = today.slice(0,7)+"-01";
  const [applied,  setApplied]  = useState({from:firstDay, to:today});
  const [open,     setOpen]     = useState({exp:false, disc:false}); // expandable statement rows
  const [stockPopup,setStockPopup] = useState(null);                 // stock audit list popup
  const [popup,    setPopup]    = useState(null);                    // discount records popup {label, records}

  const sh = useRef({fcm:null,cache:{}}).current;   // computed once per visit, shared by the statement and every chart bar
  function calcPL(from, to){ return plCalc(from, to, sh); }

  const po = plOpts();
  const pl = useMemo(()=>calcPL(applied.from, applied.to),[applied.from,applied.to]); // eslint-disable-line
  // Previous period of the same length (only when both dates are set) for the KPI compare line
  const prevPl = useMemo(()=>{
    if(!po.compare||!applied.from||!applied.to||applied.from>applied.to) return null;
    const len=Math.round((new Date(applied.to)-new Date(applied.from))/86400000)+1;
    const pTo=rpAddDays(applied.from,-1), pFrom=rpAddDays(pTo,-(len-1));
    return calcPL(pFrom,pTo);
  },[applied.from,applied.to,po.compare]);

  // Chart buckets: one per day (range ≤ 31 days) or one per month (last 12 months of the range).
  // Each bucket reuses calcPL, so every bar matches the statement exactly.
  const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  const chart = useMemo(()=>{
    const end = applied.to || today;
    let start = applied.from;
    if(!start){
      const ds=[...(DB.get("bills")||[]).map(b=>b.date),...(DB.get("expenses")||[]).map(e=>e.date)].filter(Boolean).sort();
      start = ds[0] || end;
    }
    if(start>end) return {rows:[],sub:""};
    const days = Math.round((new Date(end)-new Date(start))/86400000)+1;
    const bk=[];
    let sub="Daily";
    if(days<=31){
      for(let i=0;i<days;i++){ const d=rpAddDays(start,i); bk.push({key:d,label:d.slice(8),from:d,to:d}); }
    } else {
      sub="Monthly";
      let y=+end.slice(0,4), m=+end.slice(5,7);
      for(let k=0;k<12;k++){
        const ms=`${y}-${String(m).padStart(2,"0")}`;
        if(ms<start.slice(0,7)) break;
        const first=ms+"-01", last=new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);
        bk.unshift({key:ms,label:`${MON[m-1]} ${String(y).slice(2)}`,from:first<start?start:first,to:last>end?end:last});
        m--; if(m===0){m=12;y--;}
      }
    }
    return {sub, rows:bk.map(b=>{
      const r=calcPL(b.from,b.to);
      return {key:b.key,label:b.label,rev:r.netRevenue,exp:r.totalExpenses+r.totalDiscounts,profit:r.netProfit};
    })};
  },[applied.from,applied.to]); // eslint-disable-line

  const fmtV = (v) => {
    const sg = v < 0 ? "-" : "";
    return `${sg}${cur} ${fmtAmt(Math.abs(v))}`;
  };
  const inp=(x={})=>({height:30,border:"1px solid var(--as-border)",borderRadius:6,padding:"0 8px",fontSize:13,
    color:"var(--as-text)",background:"#fff",...x});
  const pick=(f,t)=>setApplied({from:f,to:t});
  const toggle=k=>setOpen(o=>({...o,[k]:!o[k]}));

  // Statement numbers (all derived from pl — nothing is recalculated here)
  const opProfit = pl.grossProfit - pl.totalExpenses;
  const discNet  = -pl.totalDiscounts + pl.assetGainLoss + pl.stockAdj.net;       // + helps profit, − reduces it
  const sgn = v => v>0 ? "#16A34A" : v<0 ? "#DC2626" : "#6B7280";
  const expRows  = Object.entries(pl.expByCategory).sort((a,b)=>b[1]-a[1]);
  const discRows = [
    pl.supplierDiscount!==0 && {l:"Discount Received (Suppliers)", v:-pl.supplierDiscount, recs:pl.discRecords.supplier},
    pl.customerDiscount!==0 && {l:"Discount Allowed (Customers)",  v:-pl.customerDiscount, recs:pl.discRecords.customer},
    pl.purReturnDiscount!==0 && {l:"Purchase Return Deduction",     v:-pl.purReturnDiscount, recs:pl.discRecords.purReturn},
    pl.assetGainLoss!==0    && {l:"Asset Sale Gain / Loss",         v:pl.assetGainLoss},
    pl.stockAdj.recs.length>0 && {l:"Stock Adjustment (Audit)",     v:pl.stockAdj.net, stock:pl.stockAdj, recs:pl.stockAdj.recs},
  ].filter(Boolean);
  const periodTxt = (applied.from||applied.to)
    ? `${applied.from?fmtDate(applied.from):"Beginning"} – ${applied.to?fmtDate(applied.to):"Today"}` : "All Time";

  const handlePrint = ()=>{
    const R=(label,val,o={})=>[{t:label,b:o.b},{t:val,al:"right",b:o.b,c:o.c}];
    const rows=[
      R("Gross Sales",fmtV(pl.grossRevenue)),
      R("(-) Sales Returns",fmtV(-(pl.salesReturnAmt+pl.saleReturnDeduction))),
      ...(pl.saleReturnDeduction>0?[R("(+) Sale Return Deduction",fmtV(pl.saleReturnDeduction))]:[]),
      R("Net Sales",fmtV(pl.netRevenue),{b:true}),
      R("Cost of Goods Sold",fmtV(-pl.cogs)),
      R("Gross Profit",fmtV(pl.grossProfit),{b:true}),
      R("Operating Expenses",fmtV(-pl.totalExpenses)),
      ...expRows.map(([c,a])=>R("      - "+c,fmtV(-a))),
      R("Operating Profit",fmtV(opProfit),{b:true}),
      ...(discRows.length?[R("Discounts & Other",fmtV(discNet))]:[]),
      ...discRows.map(d=>R("      - "+d.l,fmtV(d.v))),
    ];
    openPrintWindow(buildReportHTML({
      title:"Profit & Loss Statement",
      fromDate:applied.from, toDate:applied.to,
      columns:[{label:"Particulars"},{label:"Amount",align:"right"}],
      rows,
      totalRow:[{t:"Net Profit",b:true},{t:fmtV(pl.netProfit),al:"right",b:true}],
    }), "a4");
  };

  return(
    <div className="mod">
      <div style={{display:"flex",alignItems:"flex-start",justifyContent:"space-between",gap:10,flexWrap:"wrap",marginBottom:14}}>
        <div>
          <div style={{fontSize:16.5,fontWeight:700,color:"var(--as-text)"}}>Profit & Loss</div>
          <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:2}}>{periodTxt}</div>
        </div>
        <PrintBtn onClick={handlePrint}/>
      </div>

      {/* Period */}
      <div style={{display:"flex",gap:10,flexWrap:"wrap",alignItems:"center",marginBottom:14}}>
        <DateChips from={applied.from} to={applied.to} onPick={pick}/>
        <div style={{display:"flex",alignItems:"center",gap:6}}>
          <input type="date" value={applied.from} onChange={e=>pick(e.target.value,applied.to)} style={inp({width:140})} aria-label="From date"/>
          <span style={{color:"var(--as-text-3)",fontSize:13}}>to</span>
          <input type="date" value={applied.to} onChange={e=>pick(applied.from,e.target.value)} style={inp({width:140})} aria-label="To date"/>
        </div>
      </div>

      {/* KPIs */}
      {(()=>{
        const cmpTxt=(cur_,prev_)=>{
          if(!prevPl) return undefined;
          const c=_pct(cur_,prev_);
          if(c.isNew) return "Nothing in previous period";
          if(c.dir==="flat") return "Same as previous period";
          return `${c.overCap||c.v>100?"100%+":c.v+"%"} ${c.dir==="up"?"higher":"lower"} than previous period`;
        };
        return (
        <div data-pt="pl-kpis" style={{...dashKpiGrid,gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",marginBottom:14}}>
          <DashKpi label="Net Sales" value={fmtV(pl.netRevenue)} sub={cmpTxt(pl.netRevenue,prevPl?.netRevenue)}/>
          <DashKpi label="Gross Profit" value={fmtV(pl.grossProfit)} valueColor={sgn(pl.grossProfit)} sub={cmpTxt(pl.grossProfit,prevPl?.grossProfit)}/>
          <DashKpi label="Net Profit" value={fmtV(pl.netProfit)} valueColor={sgn(pl.netProfit)} sub={cmpTxt(pl.netProfit,prevPl?.netProfit)}/>
          <DashKpi label="Net Margin" value={`${pl.netMargin.toFixed(1)}%`} valueColor={sgn(pl.netMargin)} sub={`Gross margin ${pl.grossMargin.toFixed(1)}%`}/>
        </div>);
      })()}

      <div style={{display:"flex",gap:14,flexWrap:"wrap",alignItems:"flex-start"}}>
        {/* Statement */}
        <div data-pt="pl-statement" style={{flex:"1.5 1 460px",minWidth:0,background:"#fff",border:"1px solid var(--as-border)",borderRadius:8,overflow:"hidden"}}>
          <PlLine label="Gross Sales" hint={`${pl.saleBillsCount} ${pl.saleBillsCount===1?"bill":"bills"}`} value={fmtV(pl.grossRevenue)}/>
          <PlLine label="(−) Sales Returns" hint={`${pl.saleReturnsCount} ${pl.saleReturnsCount===1?"return":"returns"}`} value={fmtV(-(pl.salesReturnAmt+pl.saleReturnDeduction))}
            color={pl.salesReturnAmt>0?"#DC2626":"#6B7280"}/>
          {pl.saleReturnDeduction>0&&<PlLine label="(+) Sale Return Deduction" hint="kept from customer refunds" value={fmtV(pl.saleReturnDeduction)} color="#059669"/>}
          <PlLine strong label="Net Sales" value={fmtV(pl.netRevenue)}/>
          <PlLine label="Cost of Goods Sold" value={fmtV(-pl.cogs)} color="#374151"/>
          <PlLine strong label="Gross Profit" hint={`${pl.grossMargin.toFixed(1)}%`} value={fmtV(pl.grossProfit)} color={sgn(pl.grossProfit)}/>
          <PlLine label="Operating Expenses" value={fmtV(-pl.totalExpenses)} color="#374151"
            onClick={expRows.length?()=>toggle("exp"):undefined} open={open.exp}>
            {expRows.length>0 && expRows.map(([c,a])=>(
              <PlLine key={c} indent label={c} value={fmtV(-a)} color="#6B7280"/>
            ))}
          </PlLine>
          <PlLine strong label="Operating Profit" value={fmtV(opProfit)} color={sgn(opProfit)}/>
          <PlLine label="Discounts & Other" value={fmtV(discNet)} color={discRows.length?sgn(discNet):"#6B7280"}
            onClick={discRows.length?()=>toggle("disc"):undefined} open={open.disc}>
            {discRows.length>0 && discRows.map(d=>(
              <PlLine key={d.l} indent label={d.l} value={fmtV(d.v)} color={sgn(d.v)}
                hint={d.recs?`${d.recs.length} ${d.recs.length===1?"record":"records"}`:undefined}
                onClick={d.stock?()=>setStockPopup(d.stock):(d.recs&&d.recs.length?()=>setPopup({label:d.l,records:d.recs}):undefined)} open={false}/>
            ))}
          </PlLine>
          <PlLine big top label="Net Profit" hint={`${pl.netMargin.toFixed(1)}%`} value={fmtV(pl.netProfit)} color={sgn(pl.netProfit)}/>
        </div>

        {/* Right column: compact chart + expense breakdown */}
        {(po.chart||po.breakdown)&&(
          <div style={{flex:"1 1 340px",minWidth:0,display:"flex",flexDirection:"column",gap:14}}>
            {po.chart&&<div data-pt="pl-chart"><PlChart data={chart.rows} cur={cur} sub={chart.sub} H={170}/></div>}
            {po.breakdown&&(
              <div data-pt="pl-breakdown"><DashCard title="Top Expenses" sub={periodTxt} auto>
                <DashHBars rows={expRows.slice(0,5).map(([c,a])=>({label:c,value:a}))} cur={cur} color="#DC2626" empty="No expenses in this period"/>
              </DashCard></div>)}
          </div>)}
      </div>
      {stockPopup && <StockAdjModal adj={stockPopup} cur={cur} from={applied.from} to={applied.to} onClose={()=>setStockPopup(null)}/>}
      {popup && <PlDiscModal label={popup.label} records={popup.records} cur={cur} from={applied.from} to={applied.to} onClose={()=>setPopup(null)}/>}
    </div>
  );
}
