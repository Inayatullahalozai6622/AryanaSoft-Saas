// AryanaSoft: module "financial-reports" (auto-split from the original single file; code unchanged)

import { ChequesModule } from "./server-payment.jsx";
import { Component, useState } from "react";
import { ShiftsModule, StaffModule } from "./app-shell.jsx";
import { AreaListModule } from "./area.jsx";
import { AssetsModule } from "./assets.jsx";
import { BanksModule } from "./banks.jsx";
import { r2 } from "./bill-common.jsx";
import { CashbookModule } from "./cashbook.jsx";
import { CustomerPaymentModule } from "./customer-payment.jsx";
import { BillsRecordModule, CustomerSOA, SOA_CARD, SoaInvoicePrintIcon, SoaStamp } from "./customer-soa.jsx";
import { CustomersModule } from "./customers.jsx";
import { AuditLogModule, DailyActivitiesModule, HealthCheckModule, daCsv } from "./daily-activities.jsx";
import { CustomerDashboard, DashCard, DashGuard, DashKpi, DashLine, DashToggle, SupplierDashboard, _pct, dashKpiGrid, daysBetween, navPreset, presetTab } from "./dashboard.jsx";
import { DastiModule } from "./dasti.jsx";
import { isoToLocalDate, todayS } from "./dates-entries.jsx";
import { DB } from "./db.jsx";
import { CustomerDebitCreditModule } from "./debit-credit-lists.jsx";
import { ExpensesModule } from "./expenses.jsx";
import { DateTimeCell, fmtAmt, fmtDate, fmtDateTime } from "./format-utils.jsx";
import { fifoCostMaps, fifoItemWorth, fifoNum, fifoState, stockAdjustments } from "./inventory-core.jsx";
import { InventoryModule } from "./inventory-ui.jsx";
import { InvestmentModule, OtherModule, WithdrawalModule } from "./investment-withdrawal.jsx";
import { C } from "./layout.jsx";
import { calcCustomerDisplayBalance, calcSupplierDisplayBalance } from "./ledger.jsx";
import { costHidden } from "./permissions.jsx";
import { buildReportHTML, openPrintWindow } from "./print.jsx";
import { ProfitLossModule } from "./profit-loss.jsx";
import { PurchaseBillModule, PurchaseOrderModule } from "./purchase-bill.jsx";
import { PurchaseBillRecord } from "./purchase-bill-record.jsx";
import { PurchaseReturnModule } from "./purchase-return.jsx";
import { QuotationModule } from "./quotation.jsx";
import { NewBillModule } from "./sale-bill.jsx";
import { SaleReturnModule } from "./sale-return.jsx";
import { SettingsModule, SysInfoModule } from "./settings.jsx";
import { ModernDashboard, useBackState } from "./shell-widgets.jsx";
import { SupplierPaymentModule } from "./supplier-payment.jsx";
import { SupplierSOA } from "./supplier-soa.jsx";
import { SuppliersModule } from "./suppliers.jsx";
import { Modal, PrintBtn } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// FINANCIAL MODULE — Balance Sheet Snapshot
// ══════════════════════════════════════════════════════════════
function FinancialModule() {
  const cur = DB.getObj("company").currency ?? "Rs.";
  const [asOnDate, setAsOnDate] = useState(todayS());
  const [applied,  setApplied]  = useState(todayS());

  function calcSnapshot(asOn) {
    const inRange = d => !asOn || d <= asOn;

    // ── 1. Cash & Bank ────────────────────────────────────────
    const cashbook = DB.get("cashbook")||[];
    const cashBal = cashbook
      .filter(e=>inRange(e.date))
      .reduce((s,e)=>s+(e.type==="in"?e.amount:-e.amount),0);

    const banks = DB.get("banks")||[];
    const bankDetails = banks.map(b=>{
      const txs = (DB.get("bank_transactions")||[]).filter(t=>inRange(t.date)&&t.bankId===b.id);
      const bal = (b.openingBalance||0) + txs.reduce((s,t)=>s+(t.type==="in"?t.amount:-t.amount),0);
      return {...b, calculatedBal: bal};
    });
    const totalBankBal = bankDetails.reduce((s,b)=>s+b.calculatedBal,0);
    const totalLiquid = cashBal + totalBankBal;

    // ── 2. Receivables ────────────────────────────────────────
    // Inactive parties still owe / are owed: their balances stay in the books (deactivating must never change Financial).
    const customers = (DB.get("customers")||[]);
    const suppliers = (DB.get("suppliers")||[]);

    // Customer receivable = positive SOA balance (they owe us)
    const custReceivable = customers.reduce((s,c)=>{
      const b = calcCustomerDisplayBalance(c.id, asOn); return s + (b>0?b:0);
    },0);
    // Customer payable = negative SOA balance (we owe them)
    const custPayable = customers.reduce((s,c)=>{
      const b = calcCustomerDisplayBalance(c.id, asOn); return s + (b<0?Math.abs(b):0);
    },0);

    // A "Both"-linked party's full net position is already captured above via its
    // Customer record (calcCustomerDisplayBalance nets in the linked Supplier side).
    // Only PURE suppliers (no linkedCustomerId) are counted here — otherwise a Both
    // party's balance gets counted twice (once via each of its two linked records).
    const pureSuppliers = suppliers.filter(sup=>!sup.linkedCustomerId);

    // Supplier payable = positive SUP balance (we owe them)
    const supPayable = pureSuppliers.reduce((s,sup)=>{
      const b = calcSupplierDisplayBalance(sup.id, asOn); return s + (b>0?b:0);
    },0);
    // Supplier receivable = negative SUP balance (they owe us)
    const supReceivable = pureSuppliers.reduce((s,sup)=>{
      const b = calcSupplierDisplayBalance(sup.id, asOn); return s + (b<0?Math.abs(b):0);
    },0);

    // Dasti receivables/payables — cash-kind valued at their recorded amount;
    // stock-kind (previously completely excluded here, even though giving away
    // stock DOES reduce Inventory Value above — a silent Assets leak with nothing
    // to balance it) now valued at the item's cost price for the outstanding qty,
    // so the value leaving Inventory is matched by an equal Receivable appearing here.
    const dastiAll = (DB.get("dasti")||[]).filter(d=>d.status!=="closed"&&inRange(d.date));
    const dastiInv = DB.get("inventory")||[];
    const dastiValue = (d) => {
      if(d.kind==="cash") return Math.max(0,(d.amount||0)-(d.returned||0));
      const item = dastiInv.find(i=>i.id===d.itemId);
      const outstandingQty = Math.max(0,(d.qty||0)-(d.returned||0));
      const unit = d.direction==='out' ? (d.unitCost ?? item?.cp ?? item?.purchasePrice ?? 0) : (d.lotCost ?? item?.cp ?? item?.purchasePrice ?? 0);
      return outstandingQty * unit;
    };
    const dastiReceivable = dastiAll.filter(d=>d.direction==="out").reduce((s,d)=>s+dastiValue(d),0);
    const dastiPayable    = dastiAll.filter(d=>d.direction==="in" ).reduce((s,d)=>s+dastiValue(d),0);

    const totalReceivable = custReceivable + supReceivable + dastiReceivable;
    const totalPayable    = custPayable    + supPayable    + dastiPayable;

    // ── 3. Inventory Value (at cost price) ───────────────────
    // Inactive items stay in: "its history and stock value stay in the reports" (Item delete dialog). A past date uses the stock as it stood on that date.
    const inventory = (DB.get("inventory")||[]);
    const pastDate  = !!asOn && asOn < todayS();
    const histState = pastDate ? inventory.map(i=>fifoState(i.id, asOn)) : null;
    const inventoryValue = pastDate ? histState.reduce((s,st)=>s+(st.value||0),0)    : inventory.reduce((s,i)=>s+fifoItemWorth(i),0);
    const damagedValue   = pastDate ? histState.reduce((s,st)=>s+(st.dmgValue||0),0) : inventory.reduce((s,i)=>s+fifoNum(i.dmgValue),0);   // damaged stock still held, at lot cost

    // ── 4. Active Assets ─────────────────────────────────────
    // An asset counts as "active as on date" if it hasn't been created after the snapshot date,
    // AND (it's still active today OR it was sold strictly after the snapshot date)
    const activeAssets = (DB.get("assets")||[]).filter(a=>
      inRange(a.date) && (a.status!=="sold" || (a.saleOut?.date && a.saleOut.date > asOn))
    );
    const assetsValue = activeAssets.reduce((s,a)=>s+(a.amount||0),0);

    // ── 5. Owner's Equity ─────────────────────────────────────
    const investments  = (DB.get("investments") ||[]).filter(i=>inRange(i.date)).reduce((s,i)=>s+(i.amount||0),0);
    const withdrawals  = (DB.get("withdrawals") ||[]).filter(w=>inRange(w.date)).reduce((s,w)=>s+(w.amount||0),0);

    // Cumulative Net Profit (from P&L logic)
    const saleBills = (DB.get("bills")||[]).filter(b=>b.type==="sale"&&inRange(b.date));
    const grossRevenue = saleBills.reduce((s,b)=>s+(b.netTotal||0),0);
    const salesReturnAmt = (DB.get("sale_returns")||[]).filter(r=>inRange(r.date)).reduce((s,r)=>s+(r.netRefundable||0),0);
    const netRevenue = grossRevenue - salesReturnAmt;
    let cogs = 0;
    // Same cost source as the Profit & Loss module (the real lots / average each sale and return used), so both always show the same profit.
    const fcm = fifoCostMaps();
    saleBills.forEach(b=>(b.items||[]).forEach(it=>{
      const k=`${b.id}|${it.itemId}`;
      const cp = it.cp ?? (inventory.find(i=>i.id===it.itemId)?.cp||0);
      cogs += (fcm.line[k]!==undefined) ? fcm.line[k] : cp*(it.qty||0);
    }));
    // Reduce COGS for sale returns too — the returned goods' cost must come back out,
    // same as the P&L module already does. Missing this was the exact cause of
    // Net Worth vs Owner's Equity mismatches whenever a sale return existed.
    (DB.get("sale_returns")||[]).filter(r=>inRange(r.date)).forEach(r=>{
      (r.items||[]).forEach(it=>{
        const k=`${r.id}|${it.itemId}`;
        if(fcm.ret[k]!==undefined){ cogs -= fcm.ret[k]; return; }
        const bill = saleBills.find(b=>b.id===r.billId);
        const bItem = bill?.items?.find(i=>i.itemId===it.itemId);
        const cp = bItem?.cp ?? (inventory.find(i=>i.id===it.itemId)?.cp||0);
        cogs -= cp * (it.returnQty||0);
      });
    });
    cogs = Math.max(0, cogs);
    const totalExpenses = (DB.get("expenses")||[]).filter(e=>inRange(e.date)).reduce((s,e)=>s+(e.amount||0),0)
      + (DB.get("discounts")||[]).filter(e=>inRange(e.date)).reduce((s,e)=>s+(e.amount||0),0); // discounts live in their own ledger now
    // Purchase return refunds are excluded — returning unsold purchased goods has zero
    // P&L impact (the original purchase was never counted as an expense here either,
    // only COGS on goods actually SOLD is), so this is a pure balance-sheet reversal.
    // Gain/loss on selling an asset is real profit/loss (same figure the P&L module uses); without it the Balance Sheet shows a variance after any asset sale
    const assetGainLoss = (DB.get("assets")||[]).filter(a=>a.saleOut&&inRange(a.saleOut.date)).reduce((s,a)=>s+(a.saleOut.gainLoss||0),0);
    const netProfit = netRevenue - Math.max(0,cogs) - totalExpenses + stockAdjustments(inRange).net + assetGainLoss; // audit loss/gain at cost + asset sale gain/loss

    // Opening stock is capital the owner brought in as goods (Inventory Dr / Opening Stock Capital Cr).
    // It is NOT profit, so it stays out of netProfit; it only balances the Inventory asset.
    const openingStockCapital = inventory.filter(i=>inRange(isoToLocalDate(i.createdAt)||"1970-01-01")).reduce((s,i)=>s+(fifoNum(i.openingStock)*fifoNum(i.openingCost)),0);
    // Opening bank balance is capital too (Bank Dr / Opening Capital Cr) — without it Financial shows a variance equal to the opening amount.
    const openingBankCapital = (DB.get("bank_transactions")||[]).filter(t=>t.ref==="opening"&&inRange(t.date)).reduce((s,t)=>s+(t.type==="in"?t.amount:-t.amount),0);
    // Party opening balances are capital too (Receivable Dr / Opening Capital Cr; Payable Cr / Opening Capital Dr).
    // Counted per RECORD (customer + supplier), exactly like the receivable/payable above, so a Both party created with an
    // opening balance (one record holds it, the linked one is 0) never leaves a variance. Date rule = the SOA opening row.
    const openOf=p=>{ const d=isoToLocalDate(p.createdAt)||todayS(); return (!asOn||d<=asOn)?(Number(p.openingBalance)||0):0; };
    const openingPartyCapital = customers.reduce((s,c)=>s+openOf(c),0) - suppliers.reduce((s,p)=>s+openOf(p),0);
    const ownerEquity = investments - withdrawals + netProfit + openingStockCapital + openingBankCapital + openingPartyCapital;

    // ── 6. Totals ─────────────────────────────────────────────
    const totalAssets = totalLiquid + totalReceivable + inventoryValue + damagedValue + assetsValue;
    const totalLiabilities = totalPayable;
    const netWorth = totalAssets - totalLiabilities;

    return {
      cashBal, bankDetails, totalBankBal, totalLiquid,
      custReceivable, supReceivable, dastiReceivable, totalReceivable,
      custPayable,    supPayable,    dastiPayable,    totalPayable,
      inventoryValue, damagedValue, activeAssets:activeAssets.length, activeAssetsList:activeAssets, assetsValue,
      totalAssets, totalLiabilities, netWorth,
      investments, withdrawals, netProfit, ownerEquity, openingStockCapital, openingBankCapital, openingPartyCapital,
      customers, suppliers,
    };
  }

  const snap = calcSnapshot(applied);

  // ── UI helpers ────────────────────────────────────────────
  const blue = "#4338CA";
  const Card = ({label,value,color,sub}) => (
    <div style={{background:"#fff",border:`1px solid #C7D2FE`,borderRadius:12,padding:"14px 18px",
      boxShadow:"0 1px 4px rgba(29,78,216,0.07)"}}>
      <div style={{fontSize:12.5,fontWeight:600,color:"var(--as-text-2)",textTransform:"uppercase",letterSpacing:.6,marginBottom:6}}>{label}</div>
      <div style={{fontSize:19,fontWeight:700,color:color||blue}}>
        {typeof value==="number"?`${value<0?"-":""}${cur} ${fmtAmt(Math.abs(value))}`:value}
      </div>
      {sub&&<div style={{fontSize:12.5,color:"var(--as-text-3)",marginTop:3}}>{sub}</div>}
    </div>
  );

  const SectionBox = ({title,accent,children}) => (
    <div style={{background:"#fff",border:`1px solid #E2E8F0`,borderRadius:8,overflow:"hidden",
      boxShadow:"0 1px 3px rgba(0,0,0,0.06)"}}>
      <div style={{padding:"12px 16px",background:`linear-gradient(90deg, ${accent}, ${accent}CC)`,textAlign:"center"}}>
        <span style={{fontSize:14,fontWeight:700,color:"#fff",letterSpacing:1}}>{title}</span>
      </div>
      <div>{children}</div>
    </div>
  );

  const SubHeader = ({title}) => (
    <div style={{padding:"10px 16px 4px",fontSize:12.5,fontWeight:700,color:"var(--as-text-3)",
      textTransform:"uppercase",letterSpacing:.6}}>{title}</div>
  );

  const TotalBox = ({label,value,color}) => (
    <div style={{margin:"14px 16px 16px",padding:"12px 16px",borderRadius:8,
      background:"#EFF6FF",border:`1px solid ${color||blue}55`,
      display:"flex",justifyContent:"space-between",alignItems:"center"}}>
      <span style={{fontSize:13,fontWeight:700,color:"var(--as-text)",letterSpacing:.3}}>{label}</span>
      <span style={{fontSize:16,fontWeight:700,color:color||blue,fontFamily:"'Inter',system-ui,sans-serif"}}>
        {cur} {fmtAmt(Math.abs(value))}
      </span>
    </div>
  );

  const Line = ({label,value,color,bold,indent,divider}) => (
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",
      padding:bold?"10px 16px":"9px 16px",paddingLeft:indent?32:16,
      background:bold?"#F8FAFC":"#fff",
      borderTop:bold?"1.5px solid #E2E8F0":"1px solid #F1F5F9"}}>
      <span style={{fontSize:13,color:bold?"#1e293b":"#475569",fontWeight:bold?700:400}}>{label}</span>
      <span style={{fontSize:bold?14.5:14,fontWeight:bold?700:500,color:color||"#1e293b",
        fontFamily:"'Inter',system-ui,sans-serif"}}>
        {typeof value==="number"?`${value<0?"-":""}${cur} ${fmtAmt(Math.abs(value))}`:value}
      </span>
    </div>
  );

  const fld=(x={})=>({height:32,border:"1px solid #C7D2FE",borderRadius:6,
    padding:"0 10px",fontSize:13,color:"var(--as-text)",background:"#fff",...x});

  return(
    <div className="mod">

      {/* Header */}
      <div style={{marginBottom:16}}>
        <div style={{fontSize:16.5,fontWeight:700,color:"var(--as-text)",marginBottom:2}}>Financial Statement</div>
        <div style={{fontSize:13,color:"var(--as-text-2)"}}>Balance Sheet Snapshot — As on Date</div>
      </div>

      {/* As on Date filter */}
      <div style={{display:"flex",gap:10,alignItems:"flex-end",marginBottom:20,
        background:"#EEF2FF",border:"1px solid #C7D2FE",borderRadius:8,padding:"12px 16px"}}>
        <div>
          <div style={{fontSize:12.5,color:"#4338CA",fontWeight:600,marginBottom:4,textTransform:"uppercase",letterSpacing:.4}}>As on Date</div>
          <input type="date" value={asOnDate} onChange={e=>setAsOnDate(e.target.value)} style={fld({width:200})}/>
        </div>
        <button onClick={()=>setApplied(asOnDate)}
          style={{height:32,padding:"0 20px",background:blue,color:"#fff",
            border:"none",borderRadius:6,fontSize:13,fontWeight:700,cursor:"pointer"}}>
          Apply
        </button>
        <button onClick={()=>{setAsOnDate(todayS());setApplied(todayS());}}
          style={{height:32,padding:"0 14px",background:"#fff",color:"#4338CA",
            border:"1px solid #C7D2FE",borderRadius:6,fontSize:13,fontWeight:600,cursor:"pointer"}}>
          Today
        </button>
        <div style={{marginLeft:"auto",fontSize:13,color:"var(--as-text-2)",fontStyle:"italic"}}>
          Snapshot as of: <strong style={{color:"#4338CA"}}>{fmtDate(applied||todayS())}</strong>
        </div>
      </div>

      {/* KPI Cards */}
      <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:12,marginBottom:20}}>
        <Card label="Liquid Funds" value={snap.totalLiquid} color={blue}
          sub={`Cash + ${snap.bankDetails.length} Bank(s)`}/>
        <Card label="Total Receivables" value={snap.totalReceivable} color="#059669"
          sub="Customer + Supplier + Dasti"/>
        <Card label="Total Payables" value={snap.totalPayable} color="#dc2626"
          sub="Customer + Supplier + Dasti"/>
        <Card label="Net Worth" value={snap.netWorth}
          color={snap.netWorth>=0?blue:"#dc2626"}
          sub={snap.netWorth>=0?"Healthy Position":"Liabilities Exceed Assets"}/>
      </div>

      {/* ═══════════ ASSETS PANEL ═══════════ */}
      <div style={{marginBottom:18}}>
        <SectionBox title="ASSETS" accent={blue}>
          <SubHeader title="Current Assets"/>
          <Line label="Cash in Hand" value={snap.cashBal}/>
          <Line label="Bank Balance" value={snap.totalBankBal}/>
          <Line label="Accounts Receivable" value={snap.totalReceivable}/>
          <Line label="Inventory Stock (at Cost Price)" value={snap.inventoryValue}/>
          {snap.damagedValue>0&&<Line label="Damaged Stock (at Cost Price)" value={snap.damagedValue}/>}
          <Line label="Total Current Assets"
            value={snap.cashBal+snap.totalBankBal+snap.totalReceivable+snap.inventoryValue+snap.damagedValue}
            bold/>

          <SubHeader title="Fixed / Non-Current Assets"/>
          {snap.activeAssetsList.length===0
            ? <Line label="Business Assets & Equipment" value={0}/>
            : snap.activeAssetsList.map(a=>(
                <Line key={a.id} label={a.title||"Asset"} value={a.amount||0} indent/>
              ))}
          <Line label="Total Fixed Assets" value={snap.assetsValue} bold/>

          <TotalBox label="TOTAL ASSETS" value={snap.totalAssets} color={blue}/>
        </SectionBox>
      </div>

      {/* ═══════════ LIABILITIES PANEL ═══════════ */}
      <div style={{marginBottom:18}}>
        <SectionBox title="LIABILITIES" accent={blue}>
          <SubHeader title="Current Liabilities"/>
          <Line label="Accounts Payable" value={snap.totalPayable}/>
          <Line label="Total Current Liabilities" value={snap.totalPayable} bold/>

          <TotalBox label="TOTAL LIABILITIES" value={snap.totalLiabilities} color={blue}/>
        </SectionBox>
      </div>

      {/* ═══════════ OWNER'S EQUITY PANEL ═══════════ */}
      {/* Investments/Withdrawals aren't shown as separate lines here — they're
          already reflected inside Cash/Bank above, so listing them again here
          would visually look like double-counting. The underlying ownerEquity
          figure (used below and in the balance check) is untouched — it still
          nets investments/withdrawals internally exactly as before. */}
      <div style={{marginBottom:18}}>
        <SectionBox title="OWNER'S EQUITY" accent={blue}>
          {snap.openingStockCapital>0 && <Line label="Opening Stock Capital" value={snap.openingStockCapital}/>}
          {snap.openingBankCapital!==0 && <Line label="Opening Bank Capital" value={snap.openingBankCapital}/>}
          {snap.openingPartyCapital!==0 && <Line label="Opening Party Balances" value={snap.openingPartyCapital}/>}
          <Line label="Cumulative Net Profit / Loss" value={snap.netProfit}
            color={snap.netProfit>=0?"#059669":"#dc2626"}/>

          <TotalBox label="TOTAL OWNER'S EQUITY" value={snap.ownerEquity}
            color={snap.ownerEquity>=0?blue:"#dc2626"}/>
        </SectionBox>
      </div>

      {/* ═══════════ ACCOUNTING BALANCE EQUATION (footer) ═══════════ */}
      <div style={{background:"#0F172A",borderRadius:8,padding:"16px 20px",
        display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:8}}>
        <div>
          <div style={{fontSize:12,fontWeight:600,color:"var(--as-text-3)",textTransform:"uppercase",letterSpacing:.8,marginBottom:3}}>
            Accounting Balance Equation
          </div>
          <div style={{fontSize:14,fontWeight:700,color:"#fff"}}>Total Liabilities + Owner's Equity</div>
        </div>
        <div style={{textAlign:"right"}}>
          <div style={{fontSize:18,fontWeight:700,color:"#34d399",fontFamily:"'Inter',system-ui,sans-serif"}}>
            {cur} {fmtAmt(snap.totalLiabilities+snap.ownerEquity)}
          </div>
          <div style={{fontSize:12.5,fontWeight:600,marginTop:3,
            color:r2(snap.totalAssets-(snap.totalLiabilities+snap.ownerEquity))===0?"#34d399":"#fbbf24"}}>
            {r2(snap.totalAssets-(snap.totalLiabilities+snap.ownerEquity))===0
              ? "Balanced — matches Total Assets"
              : `Variance / Difference: ${cur} ${fmtAmt(Math.abs(snap.totalAssets-(snap.totalLiabilities+snap.ownerEquity)))}`}
          </div>
        </div>
      </div>
    </div>
  );
}


// ══════════════════════════════════════════════════════════════
// REPORTS MODULE (Global) — read-only reports built from existing bills / returns.
// Nothing here writes to DB or touches any balance / costing logic.
// ══════════════════════════════════════════════════════════════
const RP_MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

export const rpAddDays = (s,n)=>{ const d=new Date(s+"T00:00:00Z"); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); };

const rpShortcuts = ()=>{
  const t=todayS(), y=t.slice(0,4), m=t.slice(0,7);
  const pm=new Date(m+"-01T00:00:00Z"); pm.setUTCMonth(pm.getUTCMonth()-1);
  return [
    ["Today",t,t],
    ["Yesterday",rpAddDays(t,-1),rpAddDays(t,-1)],
    ["Last 7 Days",rpAddDays(t,-6),t],
    ["This Month",m+"-01",t],
    ["Last Month",pm.toISOString().slice(0,7)+"-01",rpAddDays(m+"-01",-1)],
    ["This Year",y+"-01-01",t],
    ["All Time","",""],
  ];
};

export const rpCompact = v=>{
  const a=Math.abs(v);
  if(a>=1e9) return +(v/1e9).toFixed(1)+"B";
  if(a>=1e6) return +(v/1e6).toFixed(1)+"M";
  if(a>=1e3) return +(v/1e3).toFixed(1)+"K";
  return +v.toFixed(2)+"";
};

export const rpNice = (max,money)=>{
  // axis max = 4 equal steps, each step a "round" number (1/2/5 × 10^n), so tick labels stay clean
  if(!(max>0)) return 4;
  const raw=max/4, p=Math.pow(10,Math.floor(Math.log10(raw))), n=raw/p;
  const step=(n<=1?1:n<=2?2:n<=5?5:10)*p;
  return Math.max(step*4, money?0:4);
};


// Time like the SOA shows it, and the shared Date+Time cell (date on line 1, time centred below).
// A cell is either a plain string or {t:"print text", al:"align", node:<screen element>}.
const rpTime = c=>{
  if(!c) return "";
  const dt=new Date(c); if(isNaN(dt.getTime())) return "";
  let h=dt.getHours(); const m=String(dt.getMinutes()).padStart(2,"0");
  const ap=h>=12?"PM":"AM"; h=h%12||12;
  return `${h}:${m} ${ap}`;
};

const rpDT = (date,createdAt)=>({
  t:fmtDate(date)+(createdAt&&rpTime(createdAt)?"\n"+rpTime(createdAt):""),
  al:"center", sv:String(createdAt||date||""),
  node:<DateTimeCell date={date} createdAt={createdAt}/>,
});

const RP_LINK={fontWeight:600,color:"#4F46E5",cursor:"pointer",textDecoration:"underline",textDecorationStyle:"dotted",textUnderlineOffset:3};

// Bill number with the little print icon, a click-to-open link and the Paid/Partial/Unpaid (or Cancelled) stamp.
const rpBillNo = (b,act,o={})=>({
  t:String(b.no??"")+(o.cancelled?" (Cancelled)":""),
  node:(
    <span style={{display:"inline-flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
      {act&&act.bill&&!o.cancelled?<span style={RP_LINK} onClick={()=>act.bill(b)}>{b.no}</span>:<span>{b.no}</span>}
      {!o.cancelled&&<SoaInvoicePrintIcon entry={{sourceType:b.type,sourceId:b.id}}/>}
      {o.cancelled
        ?<span style={{fontSize:11,fontWeight:800,letterSpacing:.6,color:"#B91C1C",background:"#FEE2E2",border:"1px solid #B91C1C55",borderRadius:4,padding:"0 6px",height:20,display:"inline-flex",alignItems:"center"}}>CANCELLED</span>
        :(o.stamp&&<SoaStamp e={{sourceType:b.type,sourceId:b.id}} o={{stamp:true}}/>)}
    </span>
  ),
});

// Return ref no with the (orange) print icon, like the SOA.
const rpRefNo = (r,isSale,act)=>({
  t:String(r.refNo??""),
  node:(
    <span style={{display:"inline-flex",alignItems:"center",gap:8}}>
      {act&&act.ret?<span style={RP_LINK} onClick={()=>act.ret(r,isSale)}>{r.refNo}</span>:<span>{r.refNo}</span>}
      <SoaInvoicePrintIcon entry={{sourceType:isSale?"return":"pur_return",sourceId:r.id}}/>
    </span>
  ),
});

// Number cell: a negative shows with a minus and in red (print too).
const rpNum = v=>({
  t:`${v<0?"-":""}${fmtAmt(v)}`,
  c:v<0?"#DC2626":undefined,
  node:v<0?<span style={{color:"#DC2626",fontWeight:600}}>-{fmtAmt(v)}</span>:undefined,
});

const rpNode = c=> (c && typeof c==="object") ? (c.node ?? c.t) : c;

// Value a cell sorts by: dates use their full timestamp, amounts their number, everything else its lower-case text.
const rpSortVal = c=>{
  const v=(c&&typeof c==="object")?(c.sv!==undefined?c.sv:c.t):c;
  const t=String(v??"").trim();
  if(/^-?[\d,]+(\.\d+)?$/.test(t)) return Number(t.replace(/,/g,""));
  return t.toLowerCase();
};


// Daily (days inside the chosen range, max 31 ending at "To"), Monthly (12 months of the "To" year),
// Yearly (5 years ending at the "To" year). agg: "sum" adds r.val, "unique" counts distinct r.key.
function rpBuckets(recs,{from,to,agg}){
  const end = to || todayS();
  const Y = parseInt(end.slice(0,4),10);
  let start = from || rpAddDays(end,-30);
  const floor = rpAddDays(end,-30);
  if(start<floor) start=floor;
  const days=[]; for(let d=start; d<=end; d=rpAddDays(d,1)) days.push(d);
  const months=RP_MON.map((_,i)=>`${Y}-${String(i+1).padStart(2,"0")}`);
  const years=[0,1,2,3,4].map(i=>String(Y-4+i));
  const mk=keys=>{ const m={}; keys.forEach(k=>{m[k]={sum:0,set:new Set()};}); return m; };
  const dM=mk(days), mM=mk(months), yM=mk(years);
  recs.forEach(r=>{
    const d=String(r.date||"").slice(0,10); if(!d) return;
    [[dM,d],[mM,d.slice(0,7)],[yM,d.slice(0,4)]].forEach(([m,k])=>{
      const c=m[k]; if(!c) return;
      c.sum+=r.val||0; if(agg==="unique") c.set.add(r.key);
    });
  });
  const out=(m,keys,lab)=>keys.map(k=>({key:k,label:lab(k),value:agg==="unique"?m[k].set.size:m[k].sum}));
  return {
    daily:  out(dM,days,k=>k.slice(8)),
    monthly:out(mM,months,k=>RP_MON[parseInt(k.slice(5),10)-1]),
    yearly: out(yM,years,k=>k),
    year:Y,
  };
}


const RP_TABS = [
  {k:"sale",    label:"Sale Report",            color:"#2563EB"},
  {k:"saleRet", label:"Sale Return Report",     color:"#DC2626"},
  {k:"pur",     label:"Purchase Report",        color:"#0D9488"},
  {k:"purRet",  label:"Purchase Return Report", color:"#D97706"},
  {k:"flow",    label:"Customer Flow Report",   color:"#4F46E5"},
  {k:"items",   label:"Items Sale Report",      color:"#16A34A"},
  {k:"exp",     label:"Expense Report",         color:"#E11D48"},
  {k:"pay",     label:"Payments Report",        color:"#7C3AED"},
];

export const REP_OPT_DEFAULTS={compare:true,charts:true,chartsOpen:true,profitCol:true,cancelled:true,stamp:true,csv:true,search:true,party:true,sort:true,click:true,extra:true};

const repOpts=()=>({...REP_OPT_DEFAULTS,...(DB.getObj("company").repOpts||{})});

// Names offered in the party / category drop-down of a report tab.
function rpParties(tab){
  const uniq=a=>[...new Set(a.filter(Boolean))].sort((x,y)=>x.localeCompare(y));
  const custs=(DB.get("customers")||[]).filter(c=>c.profileType!=="supplier").map(c=>c.name);
  const sups=(DB.get("suppliers")||[]).filter(c=>c.profileType!=="customer").map(c=>c.name);
  if(tab==="sale"||tab==="saleRet"||tab==="flow") return uniq([...custs,"Walk In Customer"]);
  if(tab==="pur"||tab==="purRet") return uniq(sups);
  if(tab==="exp") return uniq((DB.get("expenses")||[]).map(e=>e.title));
  if(tab==="pay") return uniq([...custs,...sups]);
  return [];
}


// Builds everything one tab needs (KPIs, table, chart records) from the current DB + filter.
function rpBuild(tab,from,to,search,cur,act,o,fx){
  const q=(search||"").trim().toLowerCase();
  const has=(...a)=>!q || a.some(x=>String(x??"").toLowerCase().includes(q));
  const inR=d=>!!d && (!from||d>=from) && (!to||d<=to);
  const byDate=(a,b)=>(b.date||"").localeCompare(a.date||"")||(b.createdAt||"").localeCompare(a.createdAt||"");
  const inv=DB.get("inventory")||[];
  const costOf=it=>(it.cp ?? inv.find(i=>i.id===it.itemId)?.cp ?? 0);
  const bills=DB.get("bills")||[];
  const sales=bills.filter(b=>b.type==="sale"), purs=bills.filter(b=>b.type==="purchase");
  const sRet=DB.get("sale_returns")||[], pRet=DB.get("purchase_returns")||[];
  const sum=(a,f)=>a.reduce((s,x)=>s+(f(x)||0),0);
  const money=v=>`${v<0?"-":""}${cur} ${fmtAmt(v)}`;
  const WALK="Walk In Customer";
  const R="right";
  const partyOk=n=>!fx.party||n===fx.party;
  // v130: ONE cost source for every report = the same FIFO/Average engine the Profit & Loss uses (frozen it.cp only as fallback)
  let _fcm=null; const fcmGet=()=>_fcm||(_fcm=fifoCostMaps());
  const lineCost=(b,it)=>{ const v=fcmGet().line[`${b.id}|${it.itemId}`]; return v!==undefined?v:costOf(it)*(it.qty||0); };
  const retCost=(r,it)=>{ const v=fcmGet().ret[`${r.id}|${it.itemId}`]; if(v!==undefined) return v;
    const bl=sales.find(b=>b.id===r.billId); const bi=bl&&(bl.items||[]).find(i=>i.itemId===it.itemId); return ((bi&&bi.cp)||inv.find(i=>i.id===it.itemId)?.cp||0)*(it.returnQty||0); };
  const billKf=b=>{ const sub=b.subTotal||0; return sub>0?Math.max(0,1-(b.discAmt||0)/sub):1; };
  const retKf=r=>{ const sub=r.subTotal||0; return sub>0&&r.netRefundable!==undefined?r.netRefundable/sub:1; };

  // ── Sale / Purchase (bill lists)
  if(tab==="sale"||tab==="pur"){
    const isSale=tab==="sale";
    const all=isSale?sales:purs;
    const nm=b=>isSale?(b.customerName||WALK):(b.supplierName||"—");
    const owe=b=>Math.max(0,(b.netTotal||0)-(b.netPaid||0));
    const okSt=b=>!fx.status||fx.status==="all"||(fx.status==="credit"?owe(b)>0.004:owe(b)<=0.004);
    const profitOf=b=>(b.netTotal||0)-sum(b.items||[],it=>lineCost(b,it));
    const list=all.filter(b=>inR(b.date)&&has(nm(b),b.no,b.netTotal)&&partyOk(nm(b))&&okSt(b)).sort(byDate);
    const canc=(o.cancelled&&fx.cancelled)?(DB.get("cancelled_bills")||[]).filter(b=>b.type===(isSale?"sale":"purchase")&&inR(b.date)&&has(nm(b),b.no)&&partyOk(nm(b))).sort(byDate):[];
    const gross=sum(list,b=>b.netTotal), disc=sum(list,b=>b.discAmt), paid=sum(list,b=>b.netPaid), credit=sum(list,owe);
    // Returns in the same range/party reduce the net figure (hidden while a bill-status filter is on: a return has no paid/credit status)
    const retList=(fx.status&&fx.status!=="all")?[]:(isSale?sRet:pRet).filter(r=>inR(r.date)&&partyOk(isSale?(r.customerName||WALK):(r.supplierName||"—"))&&has(isSale?(r.customerName||WALK):(r.supplierName||"—"),r.refNo,r.netRefundable));
    const retAmt=sum(retList,r=>r.netRefundable);
    const retCostSum=isSale?sum(retList,r=>sum(r.items||[],it=>retCost(r,it))):0;
    const net=gross-retAmt;
    const showProfit=isSale&&o.profitCol&&!costHidden();
    const kpis=[
      [isSale?"Gross Sale":"Gross Purchase",money(gross),gross,"neutral"],
      [isSale?"Sale Returns":"Purchase Returns",money(retAmt),retAmt,"bad"],
      [isSale?"Net Sale":"Net Purchase",money(net),net,isSale?"good":"neutral"],
      ["Bills",String(list.length),list.length,"neutral"],
      ["Total Discount",money(disc),disc,"neutral"],
      [isSale?"Received":"Paid",money(paid),paid,"neutral"],
      ["Credit (Unpaid)",money(credit),credit,"bad"],
    ];
    if(showProfit){ const gp=sum(list,profitOf)-(retAmt-retCostSum); kpis.push(["Gross Profit",money(gp),gp,"good"]); }
    if(!isSale){ const t={}; list.forEach(b=>{t[nm(b)]=(t[nm(b)]||0)+(b.netTotal||0);}); retList.forEach(r=>{ const k=r.supplierName||"—"; if(t[k]!==undefined) t[k]-=(r.netRefundable||0); });
      const top=Object.entries(t).sort((a,b)=>b[1]-a[1])[0]; kpis.push(["Top Supplier",top?top[0]:"—",null,"neutral"]); }
    const merged=[...list.map(b=>({b,c:false})),...canc.map(b=>({b,c:true}))].sort((x,y)=>byDate(x.b,y.b));
    const rows=merged.map(({b,c})=>{
      const r=[rpDT(b.date,b.createdAt),rpBillNo(b,act,{stamp:o.stamp,cancelled:c}),nm(b),String((b.items||[]).length),
        fmtAmt(b.subTotal),fmtAmt(b.discAmt),fmtAmt(b.netTotal),fmtAmt(b.netPaid),c?"—":fmtAmt(owe(b))];
      if(showProfit) r.push(c?"—":rpNum(profitOf(b)));
      r.cancelled=c; return r;
    });
    const tot=[`Total (${list.length})`,"","",String(sum(list,b=>(b.items||[]).length)),
      fmtAmt(sum(list,b=>b.subTotal)),fmtAmt(disc),fmtAmt(net),fmtAmt(paid),fmtAmt(credit)];
    if(showProfit) tot.push(rpNum(sum(list,profitOf)));
    return {
      kpis, color:isSale?"#2563EB":"#0D9488", agg:"sum", money:true,
      chartTitle:isSale?"Net Sale":"Net Purchase",
      chartRecs:[...all.map(b=>({date:b.date,val:b.netTotal||0})),...(isSale?sRet:pRet).map(r=>({date:r.date,val:-(r.netRefundable||0)}))],
      columns:[{label:"Date & Time",align:"center"},{label:"Bill No"},{label:isSale?"Customer":"Supplier"},{label:"Items",align:R},
        {label:"Sub Total",align:R},{label:"Discount",align:R},{label:"Net Amount",align:R},{label:isSale?"Received":"Paid",align:R},{label:"Balance",align:R},
        ...(showProfit?[{label:"Profit",align:R}]:[])],
      rows, totalRow:tot, printTitle:isSale?"Sale Report":"Purchase Report",
      note:(canc.length?"Cancelled bills are shown faded and are not counted in the totals. ":"")+`The table lists bills (gross); ${isSale?"sale":"purchase"} returns are deducted in the Net KPI${showProfit?" and in Gross Profit":""}.`,
    };
  }

  // ── Sale Return / Purchase Return (row by row, one row per returned item)
  // The return discount belongs to the whole return, so it is shared across its items in
  // proportion to each item's value; Amount = value after discount (adds up to the net refund).
  if(tab==="saleRet"||tab==="purRet"){
    const isSale=tab==="saleRet";
    const all=isSale?sRet:pRet;
    const nm=r=>isSale?(r.customerName||WALK):(r.supplierName||"—");
    const list=all.filter(r=>inR(r.date)&&has(nm(r),r.refNo,r.billNo,r.netRefundable,...(r.items||[]).map(i=>i.name))&&partyOk(nm(r))).sort(byDate);
    const rows=[]; let qty=0, gross=0, discT=0, net=0;
    list.forEach(r=>{
      const items=r.items||[];
      const itemVal=it=>it.returnPrice ?? ((it.returnQty||0)*(it.rate||0));
      const sub=r.subTotal || sum(items,itemVal);
      const disc=r.totalDisc || 0;
      items.forEach(it=>{
        const v=itemVal(it);
        const d=sub>0 ? disc*v/sub : 0;
        qty+=it.returnQty||0; gross+=v; discT+=d; net+=v-d;
        rows.push([rpDT(r.date,r.createdAt),rpRefNo(r,isSale,act),nm(r),String(r.billNo??""),String(it.name??""),
          String(it.returnQty||0),fmtAmt(it.rate),d>0?fmtAmt(d):"—",fmtAmt(v-d)]);
      });
    });
    const base=sum((isSale?sales:purs).filter(b=>inR(b.date)),b=>b.netTotal);
    const refund=sum(list,r=>r.netRefundable);
    const discKpi=sum(list,r=>r.totalDisc);
    return {
      kpis:[
        ["Net Refund (after discount)",money(refund),refund,isSale?"bad":"neutral"],
        ["Returns",String(list.length),list.length,"neutral"],
        ["Total Discount",money(discKpi),discKpi,"neutral"],
        ["Cash Refund",money(sum(list,r=>r.cashRefund)),sum(list,r=>r.cashRefund),"neutral"],
        ["Bank Refund",money(sum(list,r=>r.bankRefund)),sum(list,r=>r.bankRefund),"neutral"],
        [isSale?"Return % of Sale":"Return % of Purchase",(base>0?(refund/base*100).toFixed(1):"0.0")+"%",base>0?refund/base*100:0,isSale?"bad":"neutral"],
      ],
      color:isSale?"#DC2626":"#D97706", agg:"sum", money:true,
      chartTitle:isSale?"Sale Return":"Purchase Return",
      chartRecs:all.map(r=>({date:r.date,val:r.netRefundable||0})),
      columns:[{label:"Date & Time",align:"center"},{label:"Ref No."},{label:isSale?"Customer":"Supplier"},{label:"Bill No"},{label:"Item"},
        {label:"Qty",align:R},{label:"Rate",align:R},{label:"Discount",align:R},{label:"Amount",align:R}],
      rows, totalRow:[`Total (${list.length} returns)`,"","","","",String(qty),"",fmtAmt(discT),fmtAmt(net)],
      printTitle:isSale?"Sale Return Report":"Purchase Return Report",
      note:"Return discount is shared across the items of that return in proportion to their value. Amount = value after discount.",
    };
  }

  // ── Customer Flow
  if(tab==="flow"){
    const key=b=>b.customerId||("n:"+(b.customerName||WALK));
    const stamp=b=>(b.date||"")+(b.createdAt||"");
    const firstSeen={}, firstBill={};
    sales.forEach(b=>{ const k=key(b); if(!firstBill[k]||stamp(b)<stamp(firstBill[k])){ firstBill[k]=b; firstSeen[k]=b.date; } });
    const g={};
    sales.filter(b=>inR(b.date)).forEach(b=>{
      const k=key(b), name=b.customerName||WALK;
      if(!has(name)||!partyOk(name)) return;
      const c=g[k]||(g[k]={name,id:b.customerId,bills:0,total:0,paid:0,lastBill:null,first:firstSeen[k],firstBill:firstBill[k]});
      c.bills++; c.total+=b.netTotal||0; c.paid+=b.netPaid||0; if(!c.lastBill||stamp(b)>stamp(c.lastBill)) c.lastBill=b;
    });
    // returns in range reduce each customer's net (only customers who have bills in the range are listed)
    sRet.filter(r=>inR(r.date)).forEach(r=>{ const k=r.customerId||("n:"+(r.customerName||WALK)); if(g[k]) g[k].ret=(g[k].ret||0)+(r.netRefundable||0); });
    Object.values(g).forEach(c=>{ c.ret=c.ret||0; c.net=c.total-c.ret; });
    const list=Object.values(g).sort((a,b)=>b.net-a.net);
    const nNew=list.filter(c=>inR(c.first)).length;
    return {
      kpis:[
        ["Active Customers",String(list.length),list.length,"good"],
        ["New Customers",String(nNew),nNew,"good"],
        ["Top Customer",list[0]?list[0].name:"—",null,"neutral"],
        ["Gross Sale",money(sum(list,c=>c.total)),sum(list,c=>c.total),"neutral"],
        ["Returns",money(sum(list,c=>c.ret)),sum(list,c=>c.ret),"bad"],
        ["Net Sale",money(sum(list,c=>c.net)),sum(list,c=>c.net),"good"],
        ["Collected",money(sum(list,c=>c.paid)),sum(list,c=>c.paid),"neutral"],
        ["Credit Given",money(Math.max(0,sum(list,c=>c.net-c.paid))),Math.max(0,sum(list,c=>c.net-c.paid)),"bad"],
      ],
      color:"#4F46E5", agg:"unique", money:false, chartTitle:"Customers served",
      chartRecs:sales.map(b=>({date:b.date,key:key(b),val:0})),
      columns:[{label:"Customer"},{label:"Bills",align:R},{label:"Gross Sale",align:R},{label:"Returns",align:R},{label:"Net Sale",align:R},{label:"Collected",align:R},{label:"Credit",align:R},{label:"Average Bill",align:R},
        {label:"First Visit",align:"center"},{label:"Last Visit",align:"center"},{label:"Status"}],
      rows:list.map(c=>[{t:c.name,node:(act&&act.cust&&c.id)?<span style={RP_LINK} onClick={()=>act.cust(c.id)}>{c.name}</span>:c.name},String(c.bills),fmtAmt(c.total),c.ret>0?fmtAmt(c.ret):"—",fmtAmt(c.net),fmtAmt(c.paid),fmtAmt(Math.max(0,c.net-c.paid)),fmtAmt(c.bills?c.net/c.bills:0),
        rpDT(c.firstBill.date,c.firstBill.createdAt),rpDT(c.lastBill.date,c.lastBill.createdAt),inR(c.first)?"New":"Returning"]),
      totalRow:[`Total (${list.length} customers)`,String(sum(list,c=>c.bills)),fmtAmt(sum(list,c=>c.total)),fmtAmt(sum(list,c=>c.ret)),fmtAmt(sum(list,c=>c.net)),fmtAmt(sum(list,c=>c.paid)),fmtAmt(Math.max(0,sum(list,c=>c.net-c.paid))),"","","",""],
      printTitle:"Customer Flow Report",
      note:"Net Sale = gross bills minus sale returns in the same period (returns of customers with no bills in the period are not listed here; see the Sale Return report).",
    };
  }

  // ── Expense Report
  if(tab==="exp"){
    const all=DB.get("expenses")||[];
    const cat=e=>e.title||"—";
    const isBank=e=>e.method==="bank"||(!!e.bankId&&e.method!=="noncash");
    const how=e=>e.method==="noncash"?"Non-cash":isBank(e)?(e.bankName||"Bank"):"Cash";
    const list=all.filter(e=>inR(e.date)&&has(cat(e),e.note,e.bankName,e.amount)&&partyOk(cat(e))).sort(byDate);
    const tot=sum(list,e=>e.amount), bankT=sum(list.filter(isBank),e=>e.amount), nonT=sum(list.filter(e=>e.method==="noncash"),e=>e.amount);
    const cashT=tot-bankT-nonT;
    const t={}; list.forEach(e=>{t[cat(e)]=(t[cat(e)]||0)+(e.amount||0);});
    const top=Object.entries(t).sort((a,b)=>b[1]-a[1])[0];
    return {
      kpis:[["Total Expenses",money(tot),tot,"bad"],["Entries",String(list.length),list.length,"neutral"],["Top Category",top?top[0]:"—",null,"neutral"],
        ["Paid in Cash",money(cashT),cashT,"neutral"],["Paid from Bank",money(bankT),bankT,"neutral"],["Non-cash",money(nonT),nonT,"neutral"]],
      color:"#E11D48", agg:"sum", money:true, chartTitle:"Expenses",
      chartRecs:all.map(e=>({date:e.date,val:e.amount||0})),
      columns:[{label:"Date & Time",align:"center"},{label:"Ref No."},{label:"Category"},{label:"Paid By"},{label:"Note"},{label:"Amount",align:R}],
      rows:list.map(e=>[rpDT(e.date,e.createdAt),String(e.refNo??e.no??""),cat(e),how(e),String(e.note||""),fmtAmt(e.amount)]),
      totalRow:[`Total (${list.length})`,"","","","",fmtAmt(tot)],
      printTitle:"Expense Report",
    };
  }

  // ── Payments Report (customer + supplier payments, money in and out)
  if(tab==="pay"){
    const recs=[];
    const how=p=>p.method==="customer"?"Via customer":(p.bankId||p.method==="bank")?(p.bankName||"Bank"):"Cash";
    (DB.get("customer_payments")||[]).forEach(p=>{ const inn=p.mode==="receive";
      recs.push({date:p.date,createdAt:p.createdAt,ref:p.refNo,type:p.viaSupplier?(inn?"Customer Received (via supplier)":"Customer Sent (via supplier)"):(inn?"Customer Received":"Customer Sent"),
        party:p.customerName||"—",inn,amt:Number(p.amount)||0,how:p.viaSupplier?"Via supplier":how(p)}); });
    (DB.get("supplier_payments")||[]).forEach(p=>{ const out=p.mode==="send";
      recs.push({date:p.date,createdAt:p.createdAt,ref:p.refNo,type:out?"Supplier Paid":"Supplier Received",party:p.supplierName||"—",inn:!out,amt:Number(p.amount)||0,how:how(p)}); });
    const list=recs.filter(r=>inR(r.date)&&has(r.party,r.ref,r.type,r.amt)&&partyOk(r.party)).sort(byDate);
    const inT=sum(list.filter(r=>r.inn),r=>r.amt), outT=sum(list.filter(r=>!r.inn),r=>r.amt);
    const bankAmt=sum(list.filter(r=>r.how!=="Cash"&&r.how!=="Via customer"&&r.how!=="Via supplier"),r=>r.amt);
    return {
      kpis:[["Money In",money(inT),inT,"good"],["Money Out",money(outT),outT,"neutral"],["Net",money(inT-outT),inT-outT,"good"],
        ["Payments",String(list.length),list.length,"neutral"],["Through Bank",money(bankAmt),bankAmt,"neutral"]],
      color:"#7C3AED", agg:"sum", money:true, chartTitle:"Payments",
      chartRecs:recs.map(r=>({date:r.date,val:r.amt})),
      columns:[{label:"Date & Time",align:"center"},{label:"Ref No."},{label:"Type"},{label:"Party"},{label:"Method"},{label:"Money In",align:R},{label:"Money Out",align:R}],
      rows:list.map(r=>[rpDT(r.date,r.createdAt),String(r.ref??""),r.type,r.party,r.how,r.inn?fmtAmt(r.amt):"—",r.inn?"—":fmtAmt(r.amt)]),
      totalRow:[`Total (${list.length})`,"","","","",fmtAmt(inT),fmtAmt(outT)],
      printTitle:"Payments Report",
    };
  }

  // ── Items Sale (v130: net of returns, same cost engine as P&L, so profit matches the Sale report)
  const g={};
  const gi=(k,name)=>g[k]||(g[k]={key:k,name,sold:0,retQ:0,amt:0,cost:0,bills:new Set()});
  sales.filter(b=>inR(b.date)).forEach(b=>{ const kf=billKf(b); (b.items||[]).forEach(it=>{
    if(!has(it.name)) return;
    const c=gi(it.itemId||it.name,it.name);
    c.sold+=it.qty||0; c.amt+=(it.amount ?? ((it.qty||0)*(it.rate||0)))*kf; c.cost+=lineCost(b,it); c.bills.add(b.id);
  }); });
  sRet.filter(r=>inR(r.date)).forEach(r=>{ const kf=retKf(r); (r.items||[]).forEach(it=>{
    if(!has(it.name)) return;
    const k=it.itemId||it.name; if(!g[k]) return;   // only items that sold in the period
    const c=g[k]; c.retQ+=it.returnQty||0; c.amt-=(it.returnPrice ?? ((it.returnQty||0)*(it.rate||0)))*kf; c.cost-=retCost(r,it);
  }); });
  const list=Object.values(g).sort((a,b)=>b.amt-a.amt);
  const tSold=sum(list,c=>c.sold), tRet=sum(list,c=>c.retQ), tQty=tSold-tRet, tAmt=sum(list,c=>c.amt), tCost=sum(list,c=>c.cost);
  const itemRecs=[]; sales.forEach(b=>(b.items||[]).forEach(it=>itemRecs.push({date:b.date,val:it.qty||0}))); sRet.forEach(r=>(r.items||[]).forEach(it=>itemRecs.push({date:r.date,val:-(it.returnQty||0)})));
  const showP=o.profitCol&&!costHidden();
  const extraT=sum(sales.filter(b=>inR(b.date)),b=>b.extraCharges);
  return {
    kpis:[["Items Sold",String(list.length),list.length,"neutral"],["Net Qty",String(tQty),tQty,"neutral"],["Returned Qty",String(tRet),tRet,"bad"],["Net Sale Amount",money(tAmt),tAmt,"good"],
      ...(showP?[["Gross Profit",money(tAmt-tCost),tAmt-tCost,"good"],["Margin",(tAmt>0?((tAmt-tCost)/tAmt*100).toFixed(1):"0.0")+"%",tAmt>0?(tAmt-tCost)/tAmt*100:0,"good"]]:[])],
    color:"#16A34A", agg:"sum", money:false, chartTitle:"Net qty sold", chartRecs:itemRecs,
    columns:[{label:"#",align:R},{label:"Item"},{label:"Qty Sold",align:R},{label:"Returned",align:R},{label:"Net Qty",align:R},{label:"Avg Rate",align:R},
      {label:"Net Amount",align:R},...(showP?[{label:"Cost",align:R},{label:"Profit",align:R}]:[]),{label:"Bills",align:R}],
    rows:list.map((c,i)=>[String(i+1),c.name,String(c.sold),c.retQ>0?String(c.retQ):"—",String(c.sold-c.retQ),fmtAmt((c.sold-c.retQ)>0?c.amt/(c.sold-c.retQ):0),fmtAmt(c.amt),
      ...(showP?[fmtAmt(c.cost),rpNum(c.amt-c.cost)]:[]),{t:String(c.bills.size),node:(
      <span style={{display:"inline-flex",alignItems:"center",gap:8}}>
        <span>{c.bills.size}</span>
        <span role="button" onClick={()=>act&&act.item&&act.item(c.key,c.name)}
          style={{color:"#2563EB",fontWeight:600,cursor:"pointer",textDecoration:"underline",fontSize:13}}>View</span>
      </span>)}]),
    totalRow:["",`Total (${list.length} items)`,String(tSold),String(tRet),String(tQty),"",fmtAmt(tAmt),...(showP?[fmtAmt(tCost),rpNum(tAmt-tCost)]:[]),""],
    printTitle:"Items Sale Report",
    note:"Net Amount = item sales after the bill discount, minus returns. Cost uses the same FIFO / Average engine as Profit & Loss, so profit matches the Sale report."+(extraT>0?` Extra charges (${cur} ${fmtAmt(extraT)}) are not item sales and are excluded here.`:""),
  };
}


// Small detail popup for a bill or a return opened from a report row.
function RpDocModal({view,cur,onClose}){
  const d=view.doc;
  const isBill=view.kind==="bill";
  const sale=isBill?d.type==="sale":view.isSale;
  const party=sale?d.customerName:d.supplierName;
  const head=isBill?[["Bill No",d.no],["Date",fmtDateTime(d.date,d.createdAt)],[sale?"Customer":"Supplier",party||"—"],["Net Total",`${cur} ${fmtAmt(d.netTotal||0)}`],
      ["Paid",`${cur} ${fmtAmt(d.netPaid||0)}`],["Balance",`${cur} ${fmtAmt(Math.max(0,(d.netTotal||0)-(d.netPaid||0)))}`]]
    :[["Return Ref",d.refNo],["Invoice",d.billNo?`#${d.billNo}`:"—"],[sale?"Customer":"Supplier",party||"—"],["Date",fmtDateTime(d.date,d.createdAt)],
      ["Net Refund",`${cur} ${fmtAmt(d.netRefundable||0)}`],["Reason",d.reason||"—"]];
  const th={padding:"7px 10px",fontSize:12.5,fontWeight:700,color:"var(--as-text-2)",background:C.slate[50],textTransform:"uppercase",borderBottom:`1px solid ${C.slate[200]}`};
  const td={padding:"7px 10px",fontSize:13,color:"var(--as-text)",borderBottom:`1px solid ${C.slate[100]}`};
  return (
    <Modal title={isBill?`${sale?"Sale":"Purchase"} Bill - ${d.no}`:`${sale?"Sale":"Purchase"} Return - ${d.refNo}`} onClose={onClose} width={620}>
      <div data-rp="doc" style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8,marginBottom:12,background:C.slate[50],borderRadius:8,padding:"10px 14px"}}>
        {head.map(([k,v])=>(<div key={k} style={{display:"flex",gap:6}}><span style={{fontSize:13,color:"var(--as-text-3)",width:84,flexShrink:0}}>{k}:</span><span style={{fontSize:13,fontWeight:500,color:"var(--as-text)"}}>{v}</span></div>))}
      </div>
      <div style={{border:`1px solid ${C.slate[200]}`,borderRadius:8,overflow:"auto",maxHeight:"45vh"}}>
        <table style={{width:"100%",borderCollapse:"collapse"}}>
          <thead><tr><th style={{...th,textAlign:"left"}}>Item</th><th style={{...th,textAlign:"right"}}>Qty</th><th style={{...th,textAlign:"right"}}>Rate</th><th style={{...th,textAlign:"right"}}>Amount</th></tr></thead>
          <tbody>
            {(d.items||[]).map((it,i)=>(
              <tr key={i}><td style={td}>{it.name}</td><td style={{...td,textAlign:"right"}}>{isBill?it.qty:it.returnQty}</td>
                <td style={{...td,textAlign:"right"}}>{fmtAmt(it.rate)}</td>
                <td style={{...td,textAlign:"right",fontWeight:600}}>{fmtAmt(isBill?it.amount:(it.returnPrice??((it.returnQty||0)*(it.rate||0))))}</td></tr>))}
          </tbody>
        </table>
      </div>
      <div style={{marginTop:10,fontSize:13,display:"flex",flexDirection:"column",gap:4,alignItems:"flex-end"}}>
        {(isBill?[["Sub Total",d.subTotal||0],["Discount",d.discAmt||0],["Net Total",d.netTotal||0]]:[["Sub Total",d.subTotal||0],["Discount",d.totalDisc||0],["Net Refund",d.netRefundable||0]]).map(([k,v])=>(
          <div key={k} style={{display:"flex",gap:20}}><span style={{color:"var(--as-text-2)"}}>{k}:</span><span style={{fontWeight:k.startsWith("Net")?700:500}}>{cur} {fmtAmt(v)}</span></div>))}
      </div>
    </Modal>
  );
}


function ReportsModule({navigate}){
  const cur = DB.getObj("company").currency ?? "Rs.";
  const o = repOpts();
  const t0 = todayS();
  const [tab,setTab]       = useBackState(()=>presetTab("sale"));
  const [from,setFrom]     = useState(()=>navPreset()?.from||t0.slice(0,7)+"-01");
  const [to,setTo]         = useState(t0);
  const [search,setSearch] = useState("");
  const [party,setParty]   = useState("");
  const [status,setStatus] = useState("all");
  const [showCanc,setShowCanc] = useState(false);
  const [sort,setSort]     = useState({c:-1,d:1});
  const [chartOpen,setChartOpen] = useState(o.chartsOpen);
  const [chartMode,setChartMode] = useState("daily");
  const [itemView,setItemView] = useBackState(null);   // {key,name} → popup of every bill that sold this item
  const [viewDoc,setViewDoc]   = useState(null);

  const tabs = RP_TABS.filter(x=>o.extra||(x.k!=="exp"&&x.k!=="pay"));
  const T = tabs.find(x=>x.k===tab) || tabs[0];
  const tabK = T.k;
  const isBills = tabK==="sale"||tabK==="pur";
  const act = {
    item:(key,name)=>setItemView({key,name}),
    ...(o.click?{
      bill:b=>setViewDoc({kind:"bill",doc:b}),
      ret:(r,isSale)=>setViewDoc({kind:"ret",doc:r,isSale}),
      cust:id=>{ if(id&&navigate){ DB.set("soa_open_customer",id); navigate("cust_soa"); } },
    }:{}),
  };
  const fx = {party:o.party?party:"",status:isBills?status:"all",cancelled:isBills&&showCanc};
  const q = o.search?search:"";
  const cfg = rpBuild(tabK,from,to,q,cur,act,o,fx);
  const bk  = rpBuckets(cfg.chartRecs,{from,to,agg:cfg.agg});
  let prevK=null;
  if(o.compare&&from&&to){
    try{ const n=daysBetween(from,to)+1; prevK=rpBuild(tabK,rpAddDays(from,-n),rpAddDays(from,-1),q,cur,act,o,fx).kpis; }catch(e){ prevK=null; }
  }
  const shortcuts = rpShortcuts();
  const MAXROWS = 3000;
  let rows = cfg.rows;
  if(o.sort&&sort.c>=0&&sort.c<cfg.columns.length){
    rows=[...rows].sort((a,b)=>{ const x=rpSortVal(a[sort.c]), y=rpSortVal(b[sort.c]);
      const c=(typeof x==="number"&&typeof y==="number")?x-y:String(x).localeCompare(String(y)); return c*sort.d; });
  }
  const shown = rows.slice(0,MAXROWS);
  const parties = o.party?rpParties(tabK):[];
  const partyLabel = tabK==="exp"?"All categories":tabK==="pur"||tabK==="purRet"?"All suppliers":tabK==="pay"?"All parties":"All customers";
  const cellTxt = c=>String(((c&&typeof c==="object")?c.t:c)??"").replace(/\n/g," ");

  const doPrint = ()=>{
    const sub=[]; if(q.trim()) sub.push(`Search: "${q.trim()}"`); if(fx.party) sub.push(`${tabK==="exp"?"Category":"Party"}: ${fx.party}`);
    if(isBills&&status!=="all") sub.push(`Status: ${status==="credit"?"Credit":"Paid"}`);
    openPrintWindow(buildReportHTML({
      title:cfg.printTitle, subLines:sub, fromDate:from, toDate:to,
      columns:cfg.columns.map(c=>({label:c.label,align:c.align})),
      rows, totalRow:cfg.totalRow,
    }), cfg.columns.length>7?"a4l":"a4");
  };
  const doCsv = ()=>daCsv(`${cfg.printTitle.toLowerCase().replace(/ /g,"_")}_${from||"all"}_${to||"time"}.csv`,
    cfg.columns.map(c=>c.label), [...rows.map(r=>r.map(cellTxt)), cfg.totalRow.map(cellTxt)]);
  const changeTab = k=>{ setTab(k); setSearch(""); setParty(""); setStatus("all"); setShowCanc(false); setSort({c:-1,d:1}); };
  const onSort = i=>{ if(!o.sort) return; setSort(p=>p.c===i?(p.d===1?{c:i,d:-1}:{c:-1,d:1}):{c:i,d:1}); };

  const dateIn = {height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 8px",fontSize:13,color:"var(--as-text)",background:"#fff"};
  const btn = {height:30,padding:"0 12px",border:`1px solid ${C.slate[200]}`,borderRadius:6,background:"#fff",color:"var(--as-text)",fontSize:13,fontWeight:600,cursor:"pointer"};
  const chip = on=>({height:28,padding:"0 12px",borderRadius:14,cursor:"pointer",fontSize:13,fontWeight:600,
    border:`1px solid ${on?T.color:C.slate[200]}`,background:on?T.color:"#fff",color:on?"#fff":C.slate[600]});
  const chartData = (chartMode==="daily"?bk.daily:chartMode==="monthly"?bk.monthly:bk.yearly).map(d=>({key:d.key,label:d.label,a:d.value}));
  const chartSub = chartMode==="daily"?(bk.daily.length?`${fmtDate(bk.daily[0].key)} - ${fmtDate(bk.daily[bk.daily.length-1].key)}`:""):chartMode==="monthly"?String(bk.year):`${bk.yearly[0].key} - ${bk.yearly[bk.yearly.length-1].key}`;

  return (
    <div className="mod">
      <style>{`.rp-sticky thead th{position:sticky;top:0;z-index:2}`}</style>
      {/* Tabs */}
      <div style={{display:"flex",gap:2,borderBottom:"1px solid var(--as-border)",marginBottom:12,overflowX:"auto"}}>
        {tabs.map(x=>{
          const a=x.k===tabK;
          return (
            <button key={x.k} data-rp={"tab-"+x.k} onClick={()=>changeTab(x.k)}
              style={{padding:"10px 16px",border:"none",background:a?"#fff":"transparent",cursor:"pointer",whiteSpace:"nowrap",
                fontSize:13,fontWeight:a?700:500,color:a?x.color:"var(--as-text-2)",
                borderBottom:a?`3px solid ${x.color}`:"3px solid transparent",marginBottom:-1,borderRadius:"6px 6px 0 0"}}>
              {x.label}
            </button>
          );
        })}
      </div>

      {/* KPI cards */}
      <DashGuard name="Key figures">
        <div data-rp="kpis" style={dashKpiGrid}>
          {cfg.kpis.map((k,i)=>{
            const pk=prevK&&prevK[i]&&prevK[i][0]===k[0]?prevK[i]:null;
            const cmp=(o.compare&&pk&&k[2]!=null&&pk[2]!=null)?_pct(k[2],pk[2]):undefined;
            return <DashKpi key={k[0]} dk={"rp-kpi-"+i} label={k[0]} value={k[1]} cmp={cmp} kind={k[3]||"neutral"} vs="previous period"
              valueColor={String(k[1]).startsWith("-")?"#DC2626":"#111827"}/>;
          })}
        </div>
      </DashGuard>

      {/* Filters panel */}
      <div style={{...SOA_CARD,marginTop:12}}>
        <div style={{display:"flex",alignItems:"flex-end",flexWrap:"wrap",gap:10}}>
          <div style={{display:"flex",alignItems:"center",gap:6}}>
            <span style={{fontSize:13,fontWeight:600,color:"var(--as-text-2)"}}>From</span>
            <input type="date" value={from} max={to||undefined} onChange={e=>setFrom(e.target.value)} style={dateIn}/>
            <span style={{fontSize:13,fontWeight:600,color:"var(--as-text-2)"}}>To</span>
            <input type="date" value={to} min={from||undefined} onChange={e=>setTo(e.target.value)} style={dateIn}/>
          </div>
          <div style={{display:"flex",gap:5,flexWrap:"wrap"}}>
            {shortcuts.map(([label,f,t])=>{ const a=from===f&&to===t;
              return <button key={label} onClick={()=>{setFrom(f);setTo(t);}} style={chip(a)}>{label}</button>; })}
          </div>
          <div style={{marginLeft:"auto",display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
            {o.search&&<input data-rp="search" value={search} onChange={e=>setSearch(e.target.value)}
              placeholder={tabK==="items"?"Search item...":tabK==="flow"?"Search customer...":"Search name, no, amount..."} style={{...dateIn,width:210}}/>}
            {o.csv&&<button type="button" data-rp="csv" onClick={doCsv} style={btn}>CSV</button>}
            <PrintBtn onClick={doPrint}/>
          </div>
        </div>
        {(parties.length>0||isBills||o.charts)&&(
          <div style={{display:"flex",alignItems:"center",flexWrap:"wrap",gap:8,marginTop:8,paddingTop:8,borderTop:`1px solid ${C.slate[100]}`}}>
            {parties.length>0&&<select data-rp="party" value={party} onChange={e=>setParty(e.target.value)} style={{...dateIn,maxWidth:220}}>
              <option value="">{partyLabel}</option>{parties.map(n=><option key={n} value={n}>{n}</option>)}</select>}
            {isBills&&[["all","All"],["paid","Paid"],["credit","Credit"]].map(([k,l])=>(
              <button key={k} type="button" data-rp={"status-"+k} onClick={()=>setStatus(k)} style={chip(status===k)}>{l}</button>))}
            {isBills&&o.cancelled&&<button type="button" data-rp="cancelled" onClick={()=>setShowCanc(v=>!v)} style={chip(showCanc)}>{showCanc?"Hide cancelled":"Show cancelled"}</button>}
            <span style={{marginLeft:"auto",display:"flex",alignItems:"center",gap:10}}>
              <span style={{fontSize:13,color:"var(--as-text-2)"}}>{cfg.rows.length} row{cfg.rows.length===1?"":"s"}</span>
              {o.charts&&<button type="button" data-rp="chart-toggle" onClick={()=>setChartOpen(v=>!v)} style={{...btn,height:28}}>{chartOpen?"Hide charts":"Show charts"}</button>}
            </span>
          </div>)}
      </div>

      {/* Chart (one card, Daily / Monthly / Yearly) */}
      {o.charts&&chartOpen&&(
        <DashGuard name="Chart">
          <div data-rp="chart" style={{marginBottom:12}}>
            <DashCard auto title={`${cfg.chartTitle} Trend`} sub={chartSub}
              right={<DashToggle value={chartMode} onChange={setChartMode} options={[["daily","Daily"],["monthly","Monthly"],["yearly","Yearly"]]}/>}>
              <DashLine W={1180} H={190} data={chartData} cur={cur} money={cfg.money} series={[{k:"a",label:cfg.chartTitle,color:T.color}]}/>
            </DashCard>
          </div>
        </DashGuard>)}

      {/* Table */}
      <DashGuard name="Report table">
        <div style={{background:"#fff",border:"1px solid var(--as-border)",borderRadius:8,overflow:"hidden"}}>
          <div className="rp-sticky" data-rp="table" style={{overflow:"auto",maxHeight:"68vh"}}>
            <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
              <thead>
                <tr>
                  {cfg.columns.map((c,i)=>(
                    <th key={i} data-rp="th" onClick={()=>onSort(i)} style={{background:"#F3F4F6",color:"var(--as-text)",fontSize:13,fontWeight:700,padding:"10px 12px",
                      textAlign:c.align||"left",whiteSpace:"nowrap",borderBottom:"1px solid var(--as-border)",cursor:o.sort?"pointer":"default",userSelect:"none"}}>
                      {c.label}{o.sort&&sort.c===i&&<span style={{marginLeft:4,fontSize:11}}>{sort.d===1?"▲":"▼"}</span>}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.length===0 && (
                  <tr><td colSpan={cfg.columns.length} style={{padding:"28px 12px",textAlign:"center",color:"var(--as-text-3)"}}>
                    No records found for this selection.</td></tr>
                )}
                {shown.map((r,ri)=>(
                  <tr key={ri} data-rp="row" style={{background:ri%2?"#FAFAFB":"#fff",opacity:r.cancelled?0.55:1}}>
                    {r.map((cell,ci)=>(
                      <td key={ci} style={{padding:"10px 12px",textAlign:(cell&&cell.al)||cfg.columns[ci].align||"left",
                        whiteSpace:cfg.columns[ci].align==="right"?"nowrap":"normal",color:"var(--as-text)",
                        borderBottom:"1px solid #F1F5F9"}}>{rpNode(cell)}</td>
                    ))}
                  </tr>
                ))}
                {cfg.rows.length>0 && (
                  <tr data-rp="total">
                    {cfg.totalRow.map((cell,ci)=>(
                      <td key={ci} style={{padding:"10px 12px",textAlign:ci===0?"left":(cfg.columns[ci].align||"left"),fontWeight:700,
                        background:"#F1F5F9",whiteSpace:"nowrap",color:"var(--as-text)"}}>{rpNode(cell)}</td>
                    ))}
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </DashGuard>
      {rows.length>MAXROWS && (
        <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:8}}>
          Showing the first {MAXROWS} of {rows.length} rows. Print and CSV include all rows.
        </div>
      )}
      {cfg.note && <div style={{fontSize:12.5,color:"var(--as-text-3)",marginTop:8}}>{cfg.note}</div>}
      {itemView && <RpItemBillsModal itemKey={itemView.key} name={itemView.name} from={from} to={to} cur={cur}
        onClose={()=>setItemView(null)}/>}
      {viewDoc && <RpDocModal view={viewDoc} cur={cur} onClose={()=>setViewDoc(null)}/>}
    </div>
  );
}


// Popup for the Items Sale report: every sale bill (inside the chosen dates) that sold this item.
function RpItemBillsModal({itemKey,name,from,to,cur,onClose}){
  const inv=DB.get("inventory")||[];
  const rows=[];
  // Same basis as the Items Sale Report row this popup belongs to: bill-level discount applied, cost from the FIFO/Average engine, sale returns netted off
  const fcm=fifoCostMaps();
  const billKf=b=>{ const sub=b.subTotal||0; return sub>0?Math.max(0,1-(b.discAmt||0)/sub):1; };
  const retKf=r=>{ const sub=r.subTotal||0; return sub>0&&r.netRefundable!==undefined?r.netRefundable/sub:1; };
  const allBills=DB.get("bills")||[];
  allBills.filter(b=>b.type==="sale" && (!from||b.date>=from) && (!to||b.date<=to))
    .forEach(b=>(b.items||[]).forEach(it=>{
      if((it.itemId||it.name)!==itemKey) return;
      const qty=it.qty||0, rate=it.rate||0;
      const gross=qty*rate;
      const lineAmt=it.amount ?? gross*(1-(it.disc||0)/100);
      const amount=lineAmt*billKf(b);
      const v=fcm.line[`${b.id}|${it.itemId}`];
      const costTotal=v!==undefined?v:(it.cp ?? inv.find(i=>i.id===it.itemId)?.cp ?? 0)*qty;
      rows.push({b,qty,rate,disc:it.disc||0,discAmt:Math.max(0,gross-amount),amount,cost:qty>0?costTotal/qty:0,profit:amount-costTotal});
    }));
  (DB.get("sale_returns")||[]).filter(r=>(!from||r.date>=from) && (!to||r.date<=to))
    .forEach(r=>(r.items||[]).forEach(it=>{
      if((it.itemId||it.name)!==itemKey) return;
      const rq=it.returnQty||0; if(!(rq>0)) return;
      const amount=(it.returnPrice ?? (rq*(it.rate||0)))*retKf(r);
      const v=fcm.ret[`${r.id}|${it.itemId}`];
      const bl=allBills.find(b=>b.id===r.billId); const bi=bl&&(bl.items||[]).find(i=>i.itemId===it.itemId);
      const costTotal=v!==undefined?v:((bi&&bi.cp)||inv.find(i=>i.id===it.itemId)?.cp||0)*rq;
      rows.push({b:{id:r.id,no:`${r.refNo||"Return"} (Return of ${r.billNo||""})`,date:r.date,createdAt:r.createdAt,customerName:r.customerName},isRet:true,
        qty:-rq,rate:it.rate||0,disc:0,discAmt:0,amount:-amount,cost:rq>0?costTotal/rq:0,profit:-(amount-costTotal)});
    }));
  rows.sort((a,b)=>(b.b.date||"").localeCompare(a.b.date||"")||(b.b.createdAt||"").localeCompare(a.b.createdAt||""));
  const tQty=sum0(rows,"qty"), tAmt=sum0(rows,"amount"), tProfit=sum0(rows,"profit"), tDisc=sum0(rows,"discAmt");
  const th={padding:"8px 10px",fontSize:12.5,fontWeight:700,color:"var(--as-text-2)",background:C.slate[50],
    textTransform:"uppercase",letterSpacing:".4px",whiteSpace:"nowrap",borderBottom:`1px solid ${C.slate[200]}`};
  const td={padding:"8px 10px",fontSize:13,color:"var(--as-text)",borderBottom:`1px solid ${C.slate[100]}`,whiteSpace:"nowrap"};
  return (
    <Modal title={`${name} — Sale Bills`} onClose={onClose} width={900}>
      <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:10}}>
        {rows.length} bill line{rows.length===1?"":"s"} · Qty sold {tQty} · {from||to?`${from?fmtDate(from):"Beginning"} – ${to?fmtDate(to):fmtDate(todayS())}`:"All time"}
      </div>
      <div style={{border:`1px solid ${C.slate[200]}`,borderRadius:8,overflow:"auto",maxHeight:"60vh"}}>
        <table style={{width:"100%",borderCollapse:"collapse"}}>
          <thead><tr>
            <th style={{...th,textAlign:"center"}}>Date & Time</th><th style={{...th,textAlign:"left"}}>Bill No</th>
            <th style={{...th,textAlign:"left"}}>Customer</th><th style={{...th,textAlign:"right"}}>Qty</th>
            <th style={{...th,textAlign:"right"}}>Rate</th><th style={{...th,textAlign:"right"}}>Discount</th>
            <th style={{...th,textAlign:"right"}}>Amount</th><th style={{...th,textAlign:"right"}}>Cost Price</th>
            <th style={{...th,textAlign:"right"}}>Profit</th>
          </tr></thead>
          <tbody>
            {rows.length===0 && <tr><td colSpan={9} style={{...td,textAlign:"center",color:"var(--as-text-3)",padding:24}}>No bills found.</td></tr>}
            {rows.map((r,i)=>(
              <tr key={i} style={{background:i%2?"#FAFAFB":"#fff"}}>
                <td style={{...td,textAlign:"center"}}><DateTimeCell date={r.b.date} createdAt={r.b.createdAt}/></td>
                <td style={td}><span style={{display:"inline-flex",alignItems:"center",gap:8}}>{r.b.no}
                  {!r.isRet&&<SoaInvoicePrintIcon entry={{sourceType:"sale",sourceId:r.b.id}}/>}</span></td>
                <td style={td}>{r.b.customerName||"Walk In Customer"}</td>
                <td style={{...td,textAlign:"right"}}>{r.qty}</td>
                <td style={{...td,textAlign:"right"}}>{fmtAmt(r.rate)}</td>
                <td style={{...td,textAlign:"right"}}>{r.disc>0?`${r.disc}% (${fmtAmt(r.discAmt)})`:"—"}</td>
                <td style={{...td,textAlign:"right"}}>{fmtAmt(r.amount)}</td>
                <td style={{...td,textAlign:"right"}}>{fmtAmt(r.cost)}</td>
                <td style={{...td,textAlign:"right",fontWeight:600,color:r.profit<0?C.red[600]:C.green[600]}}>{r.profit<0?"-":""}{fmtAmt(r.profit)}</td>
              </tr>
            ))}
            {rows.length>0 && (
              <tr>
                <td style={{...td,fontWeight:700,background:"#F1F5F9"}} colSpan={3}>Total</td>
                <td style={{...td,textAlign:"right",fontWeight:700,background:"#F1F5F9"}}>{tQty}</td>
                <td style={{...td,background:"#F1F5F9"}}/>
                <td style={{...td,textAlign:"right",fontWeight:700,background:"#F1F5F9"}}>{fmtAmt(tDisc)}</td>
                <td style={{...td,textAlign:"right",fontWeight:700,background:"#F1F5F9"}}>{fmtAmt(tAmt)}</td>
                <td style={{...td,background:"#F1F5F9"}}/>
                <td style={{...td,textAlign:"right",fontWeight:700,background:"#F1F5F9",color:tProfit<0?C.red[600]:C.green[600]}}>{tProfit<0?"-":""}{fmtAmt(tProfit)}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div style={{fontSize:12.5,color:"var(--as-text-3)",marginTop:8}}>
        Discount is the item-wise discount from the sale invoice. Cost Price is the per-unit cost saved on that bill; Profit = Amount − (Cost × Qty).
      </div>
    </Modal>
  );
}

const sum0 = (a,k)=>a.reduce((s,x)=>s+(x[k]||0),0);


const Placeholder = ({title,icon,desc}) => (
  <div className="mod" style={{display:"flex",flexDirection:"column",
    alignItems:"center",justifyContent:"center",height:"60vh",gap:12}}>
    <div style={{fontSize:34}}>{icon}</div>
    <div style={{fontSize:14,fontWeight:600,color:"var(--as-text)"}}>{title}</div>
    <div style={{fontSize:13,color:"var(--as-text-3)",textAlign:"center",maxWidth:300,lineHeight:1.7}}>{desc}</div>
    <div style={{padding:"3px 12px",borderRadius:20,background:"#eef2ff",
      border:"1px solid #e0e7ff",fontSize:13,color:C.indigo[600],fontWeight:500}}>
      🔧 Coming in next phase
    </div>
  </div>
);


// ── MODULE ROUTER ─────────────────────────────────────────────
// ── HOTKEYS ─────────────────────────────────────────────────────────────────
// Single source of truth: the key handler in AppShell and the Hotkeys page both read this list.
// route = module key to open, or "action:<name>" for a built-in action. scope = which console it works in.
export const HOTKEY_DEFS = [
  {group:"Global",            scope:"all",      label:"Switch Console",      desc:"Switch between Customer Console and Supplier Console.", keys:["F11"], route:"action:switch"},
  {group:"Global",            scope:"all",      label:"New Entry",           desc:"Opens the main new-entry form of the current console (New Bill / Purchase Bill).", keys:["Alt+N","Insert"], route:"action:new"},
  {group:"Global",            scope:"all",      label:"Save / Submit",       desc:"Clicks the Save, Submit, Update or Finalize button of the open form or popup.", keys:["Ctrl+S","F10"], route:"action:save"},
  {group:"Global",            scope:"all",      label:"Print",               desc:"Clicks the Print button of the open page or popup.", keys:["Ctrl+P"], route:"action:print"},
  {group:"Global",            scope:"all",      label:"Cancel / Close",      desc:"Closes the open popup.", keys:["Esc"], route:"action:close"},
  {group:"Navigation",        scope:"all",      label:"Back",                desc:"Goes one step back: closes a popup, or undoes the last tab / filter / date change, or returns to the previous page.", keys:["Alt+Left"], route:"action:back"},
  {group:"Navigation",        scope:"all",      label:"Dashboard",           desc:"Goes to the dashboard of the current console.", keys:["Alt+0"], route:"action:dash"},
  {group:"Navigation",        scope:"all",      label:"Hotkeys",             desc:"Opens this Hotkeys page.", keys:["Ctrl+H"], route:"hotkeys"},
  {group:"Customer Console",  scope:"customer", label:"New Bill",            desc:"Create a new sale bill.", keys:["F2","Ctrl+B"], route:"cust_bill"},
  {group:"Customer Console",  scope:"customer", label:"Quotation",           desc:"Create a quotation.", keys:["Alt+Q"], route:"quotation"},
  {group:"Customer Console",  scope:"customer", label:"Sale Return",         desc:"Return items from a sale bill.", keys:["Alt+R"], route:"sale_return"},
  {group:"Customer Console",  scope:"customer", label:"Customer Payment",    desc:"Receive a payment from a customer.", keys:["F4","Alt+P"], route:"cust_payment"},
  {group:"Customer Console",  scope:"customer", label:"Inventory",           desc:"Open items, stock and item ledger.", keys:["F3","Alt+I"], route:"inventory"},
  {group:"Customer Console",  scope:"customer", label:"Bills Record",        desc:"Open the list of sale bills.", keys:["Ctrl+R"], route:"cust_records"},
  {group:"Customer Console",  scope:"customer", label:"Customer SOA",        desc:"Customer statement of account.", keys:["Alt+L"], route:"cust_soa"},
  {group:"Customer Console",  scope:"customer", label:"Expenses",            desc:"Record and view expenses.", keys:["Alt+E"], route:"expenses"},
  {group:"Supplier Console",  scope:"supplier", label:"Purchase Bill",       desc:"Create a new purchase bill.", keys:["F9"], route:"sup_bill"},
  {group:"Supplier Console",  scope:"supplier", label:"Purchase Return",     desc:"Return items to a supplier.", keys:["Alt+Shift+R"], route:"purchase_return"},
  {group:"Supplier Console",  scope:"supplier", label:"Supplier Payment",    desc:"Pay a supplier.", keys:["F5","Alt+S"], route:"sup_payment"},
  {group:"Supplier Console",  scope:"supplier", label:"Purchase Records",    desc:"Open the list of purchase bills.", keys:["Ctrl+R"], route:"sup_records"},
  {group:"Supplier Console",  scope:"supplier", label:"Supplier SOA",        desc:"Supplier statement of account.", keys:["Alt+Shift+L"], route:"sup_soa"},
  {group:"Modules (both consoles)", scope:"all", label:"Cashbook",           desc:"Open the cashbook.", keys:["F6","Alt+C"], route:"cashbook"},
  {group:"Modules (both consoles)", scope:"all", label:"Banks",              desc:"Open banks.", keys:["F7","Alt+B"], route:"banks"},
  {group:"Modules (both consoles)", scope:"all", label:"Investment",         desc:"Open investment.", keys:["Alt+V"], route:"investment"},
];

// "Ctrl+B" -> "Ctrl+KeyB", "Alt+Shift+R" -> "Alt+Shift+KeyR", "Alt+Left" -> "Alt+ArrowLeft"
const hotkeyId = k => {
  const p = k.split("+"); let last = p.pop();
  if(/^[A-Z]$/.test(last)) last = "Key"+last;
  else if(/^[0-9]$/.test(last)) last = "Digit"+last;
  else if(last==="Left") last = "ArrowLeft";
  else if(last==="Esc") last = "Escape";
  return [...p, last].join("+");
};

export const HOTKEY_LOOKUP = (()=>{ const m={}; HOTKEY_DEFS.forEach(d=>d.keys.forEach(k=>{ (m[hotkeyId(k)] = m[hotkeyId(k)]||[]).push(d); })); return m; })();


function HotkeysModule() {
  const groups = [];
  HOTKEY_DEFS.forEach(d=>{ let g = groups.find(x=>x.name===d.group); if(!g){ g={name:d.group,rows:[]}; groups.push(g); } g.rows.push(d); });
  const Kbd = ({k}) => (
    <kbd style={{display:"inline-block",minWidth:26,textAlign:"center",padding:"2px 8px",marginRight:6,
      border:"1px solid #CBD5E1",borderBottom:"2px solid #94A3B8",borderRadius:6,background:"#F8FAFC",
      fontSize:12.5,fontWeight:600,color:"var(--as-text)",fontFamily:"inherit"}}>{k}</kbd>
  );
  const th = {textAlign:"left",padding:"9px 14px",fontSize:12,fontWeight:600,color:"var(--as-text-2)",background:"#F8FAFC",borderBottom:"1px solid #E2E8F0"};
  const td = {padding:"10px 14px",fontSize:13,color:"var(--as-text)",borderBottom:"1px solid #F1F5F9",verticalAlign:"top"};
  return (
    <div style={{maxWidth:980}}>
      <div style={{fontSize:20,fontWeight:700,color:"#0F172A",marginBottom:4}}>Keyboard Shortcuts</div>
      <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:16}}>
        Console shortcuts work only inside their own console. Where a shortcut has two keys, either one works.
        Alt+Tab is controlled by the operating system, so use F11 to switch consoles.
      </div>
      {groups.map(g=>(
        <div key={g.name} style={{background:"#fff",border:"1px solid #E2E8F0",borderRadius:12,marginBottom:16,overflow:"hidden"}}>
          <div style={{padding:"11px 14px",fontSize:13,fontWeight:700,color:"#0F172A",borderBottom:"1px solid #E2E8F0"}}>{g.name}</div>
          <table style={{width:"100%",borderCollapse:"collapse"}}>
            <thead><tr><th style={{...th,width:"22%"}}>Action</th><th style={{...th,width:"30%"}}>Shortcut</th><th style={th}>Details</th></tr></thead>
            <tbody>
              {g.rows.map(d=>(
                <tr key={d.label+d.keys.join()}>
                  <td style={{...td,fontWeight:600,whiteSpace:"nowrap"}}>{d.label}</td>
                  <td style={td}>{d.keys.map((k,i)=>(<span key={k}>{i>0&&<span style={{color:"var(--as-text-3)",marginRight:6}}>or</span>}{k.split("+").map((x,j)=>(<span key={j}>{j>0&&<span style={{marginRight:6,color:"var(--as-text-3)"}}>+</span>}<Kbd k={x}/></span>))}</span>))}</td>
                  <td style={{...td,color:"var(--as-text-2)"}}>{d.desc}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}


// A page that fails to draw must never take the whole software down: the error is caught here, the sidebar and Back keep working,
// and the exact error text is shown so it can be reported. Data is never touched.
export class PageGuard extends Component {
  constructor(p){ super(p); this.state={err:null,at:p.resetKey}; }
  static getDerivedStateFromError(err){ return {err}; }
  static getDerivedStateFromProps(p,st){ return p.resetKey!==st.at ? {err:null,at:p.resetKey} : null; }
  componentDidCatch(err){ try{ console.error("[PageGuard]",err); }catch(e){ /* ignore */ } }
  render(){
    const {err}=this.state;
    if(!err) return this.props.children;
    const txt=String(err&&err.stack||err&&err.message||err).split("\n").slice(0,6).join("\n");
    return (
      <div style={{maxWidth:640,margin:"40px auto",background:"#fff",border:"1px solid #FECACA",borderRadius:8,padding:"22px 24px"}}>
        <div style={{fontSize:16,fontWeight:700,color:"#B91C1C",marginBottom:6}}>This page could not be opened</div>
        <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:14,lineHeight:1.5}}>Your data is safe and nothing was changed. You can go back or open another page. If this keeps happening, copy the details below and send them to the developer.</div>
        <pre style={{fontSize:12,background:"#F8FAFC",border:"1px solid #E2E8F0",borderRadius:6,padding:10,whiteSpace:"pre-wrap",wordBreak:"break-word",maxHeight:160,overflow:"auto",marginBottom:14}}>{txt}</pre>
        <div style={{display:"flex",gap:8}}>
          <button type="button" onClick={this.props.onBack} style={{height:34,padding:"0 16px",borderRadius:6,border:"1px solid #CBD5E1",background:"#fff",fontWeight:600,cursor:"pointer"}}>Go Back</button>
          <button type="button" onClick={this.props.onHome} style={{height:34,padding:"0 16px",borderRadius:6,border:"none",background:"#2563EB",color:"#fff",fontWeight:600,cursor:"pointer"}}>Open Dashboard</button>
        </div>
      </div>
    );
  }
}


export function renderModule(key, nav) {
  switch(key) {
    case "cust_dashboard": return DB.getObj("company").sidebarStyle==="modern" ? <ModernDashboard navigate={nav} initial="customer"/> : <CustomerDashboard navigate={nav}/>;
    case "sup_dashboard":  return DB.getObj("company").sidebarStyle==="modern" ? <ModernDashboard navigate={nav} initial="supplier"/> : <SupplierDashboard navigate={nav}/>;
    case "areas":          return <AreaListModule/>;
    case "reports":        return <ReportsModule navigate={nav}/>;
    case "banks":          return <BanksModule navigate={nav}/>;
    case "cashbook":       return <CashbookModule navigate={nav}/>;
    case "hotkeys":        return <HotkeysModule/>;
    case "settings":       return <SettingsModule navigate={nav}/>;
    case "sysinfo":        return <SysInfoModule/>;
    case "inventory":      return <InventoryModule navigate={nav}/>;
    case "customers":      return <CustomersModule navigate={nav}/>;
    case "suppliers":      return <SuppliersModule navigate={nav}/>;
    case "cust_bill":      return <NewBillModule navigate={nav}/>;
    case "cust_records":   return <BillsRecordModule navigate={nav}/>;
    case "cust_payment":   return <CustomerPaymentModule navigate={nav}/>;
    case "sale_return":    return <SaleReturnModule/>;
    case "dasti":          return <DastiModule/>;
    case "expenses":       return <ExpensesModule/>;
    case "assets":         return <AssetsModule/>;
    case "cust_soa":       return <CustomerSOA navigate={nav}/>;
    case "sup_bill":       return <PurchaseBillModule navigate={nav}/>;
    case "sup_po":         return <PurchaseOrderModule navigate={nav}/>;
    case "sup_records":    return <PurchaseBillRecord navigate={nav}/>;
    case "purchase_return": return <PurchaseReturnModule/>;
    case "sup_credit":     return <CustomerDebitCreditModule defaultTab="credit" defaultWho="supplier" navigate={nav}/>;
    case "sup_debit":      return <CustomerDebitCreditModule defaultTab="debit" defaultWho="supplier" navigate={nav}/>;
    case "total_suppliers": return <SuppliersModule navigate={nav}/>;
    case "debit_list":     return <CustomerDebitCreditModule defaultTab="debit" navigate={nav}/>;
    case "credit_list":    return <CustomerDebitCreditModule defaultTab="credit" navigate={nav}/>;
    case "sup_soa":        return <SupplierSOA navigate={nav}/>;
    case "sup_payment":    return <SupplierPaymentModule navigate={nav}/>;
    case "cheques":        return <ChequesModule/>;
    case "other":          return <OtherModule navigate={nav}/>;
    case "investment":     return <InvestmentModule navigate={nav}/>;
    case "withdrawal":     return <WithdrawalModule navigate={nav}/>;
    case "quotation":      return <QuotationModule navigate={nav}/>;
    case "daily_act":      return <DailyActivitiesModule/>;
    case "pl_report":      return <ProfitLossModule/>;
    case "financial":      return <FinancialModule/>;
    case "staff":          return <StaffModule/>;
    case "audit_log":      return <AuditLogModule/>;
    case "health":         return <HealthCheckModule/>;
    case "shifts":         return <ShiftsModule/>;
    default:               return <Placeholder title={key}             icon="🔧" desc="Module under construction."/>;
  }
}
