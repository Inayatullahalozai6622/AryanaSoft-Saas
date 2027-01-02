// AryanaSoft: module "profit-loss" (auto-split from the original single file; code unchanged)

import { DB } from "./db.jsx";
import { fifoCostMaps, stockAdjustments } from "./inventory-core.jsx";
import { discKind } from "./sounds-discounts.jsx";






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


