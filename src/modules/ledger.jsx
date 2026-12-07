// AryanaSoft: module "ledger" (auto-split from the original single file; code unchanged)

import { isoToLocalDate, todayS } from "./dates-entries.jsx";
import { DB } from "./db.jsx";
import { fmtAmt, retNoteFields, soaMoney, soaNoteJoin, soaNoteSplit } from "./format-utils.jsx";

// ── SOA BALANCE — Single Source of Truth ─────────────────────
// Always use this instead of customer.balance
// Returns closing balance from all SOA transactions
// ── SHARED SOA LEDGER BUILDERS — used by CustomerSOA, SupplierSOA, and the
// cross-linked "Both" combined-view (each entry tagged with ledgerSide so a
// combined display can tell customer-side rows from supplier-side rows) ──
export function buildCustomerLedger(custId) {
  const cur = DB.getObj("company").currency ?? "Rs.";
  const entries = [];
  const cust = DB.get("customers").find(c => c.id === custId);
  if (!cust) return [];

  // 1. Opening Balance
  if (cust.openingBalance && cust.openingBalance !== 0) {
    entries.push({
      id:         "open-" + custId,
      date:       isoToLocalDate(cust.createdAt) || todayS(),
      type:       "Opening Balance",
      ref:        "OPEN",
      note:       "Opening Balance",
      debit:      cust.openingBalance > 0 ? cust.openingBalance : 0,
      credit:     cust.openingBalance < 0 ? Math.abs(cust.openingBalance) : 0,
      sourceType: "opening",
      sourceId:   null,
    });
  }

  // 2. Sale Bills — bill amount = debit, payment = credit
  const bills = DB.get("bills").filter(b => b.type === "sale" && b.customerId === custId);
  bills.forEach(b => {
    // Bill entry — customer owes us (debit)
    entries.push({
      id:         "bill-" + b.id,
      date: b.soaDate||b.date, liveDate: b.date,
      createdAt:  b.createdAt || b.date,
      type:       "Sale Bill",
      ref:        b.no,
      note:       b.comments||"",
      debit:      b.netTotal || 0,
      credit:     0,
      sourceType: "sale",
      sourceId:   b.id,
    });

    // Payment with this bill — credit
    const paid = b.netPaid || 0;
    if (paid > 0) {
      let payType = "Cash Receipt";
      let payNote = b.comments || "";
      if (b.splitEnabled) {
        payType = "Split Payment";
        payNote = payNote || `Cash: ${cur}${fmtAmt(b.cashAmt||0)} + Bank: ${cur}${fmtAmt(b.bankAmt||0)}`;
      } else if ((b.bankAmt||0) > 0) {
        payType = "Bank Receipt";
        payNote = payNote || `Bank payment`;
      }

      // If returnCash is checked → credit only netTotal (not overpaid amount)
      // The extra was returned as cash — does not affect ledger balance
      const effectiveCredit = (b.returnCash && paid > (b.netTotal||0))
        ? (b.netTotal || 0)
        : paid;

      entries.push({
        id:         "pay-" + b.id,
        date: b.soaDate||b.date, liveDate: b.date,
        createdAt:  b.createdAt || b.date,
        type:       payType,
        ref:        b.no,
        note:       payNote,
        debit:      0,
        credit:     effectiveCredit,
        sourceType: "payment",
        sourceId:   b.id,
      });

      // If overpaid + returnCash → show cash return row (informational, zero balance effect)
      if (b.returnCash && paid > (b.netTotal||0)) {
        const change = paid - (b.netTotal||0);
        entries.push({
          id:         "ret-cash-" + b.id,
          date: b.soaDate||b.date, liveDate: b.date,
          createdAt:  b.createdAt || b.date,
          type:       "Cash Return",
          ref:        b.no,
          note:       `Change returned to customer — ${b.comments||""}`.trim(),
          debit:      0,
          credit:     0, // zero effect — already handled above
          sourceType: "cash_return",
          sourceId:   b.id,
          returnAmt:  change, // for display only
        });
      }
    }
  });

  // 3. Future modules — already wired up
  const returns = DB.get("sale_returns") || [];
  returns.filter(r => r.customerId === custId).forEach(r => {
    const grossReturn   = r.subTotal      || 0; // items qty × rate (no discount)
    const netRefundable = r.netRefundable || 0; // after discount
    const cashBank      = (r.cashRefund||0) + (r.bankRefund||0);

    entries.push({
      id:         "ret-" + r.id,
      date: r.soaDate||r.date, liveDate: r.date,
      type:       "Sale Return",
      ref:        r.refNo || "RET",
      // Note: "Return Amt: 1000 | Net: 900"
      ...retNoteFields(r, grossReturn, netRefundable),
      // Credit = full net refundable (customer's right — reduces what they owe us)
      credit:     netRefundable,
      // Debit = cash/bank we physically paid back (goes out of our pocket)
      debit:      cashBank,
      sourceType: "return",
      sourceId:   r.id,
      createdAt:  r.createdAt || r.date,
    });
  });

  const custPayments = DB.get("customer_payments") || [];
  custPayments.filter(p => p.customerId === custId).forEach(p => {
    const isReceive = p.mode === "receive";
    // Receive payment → credit (customer balance decreases — they paid us)
    // Send payment    → debit  (customer balance increases — we gave them money)
    // Also: deduction = our discount → extra credit to customer
    const totalCredit = isReceive ? (p.amount||0) + (p.deduction||0) : 0;
    const totalDebit  = isReceive ? 0 : (p.amount||0);
    entries.push({
      id:   "cpay-"+p.id,
      date: p.soaDate||p.date, liveDate: p.date,
      createdAt: p.createdAt||p.date,
      type: p.viaSupplier
        ? (isReceive ? "Received Payment" : "Send Payment")
        : isReceive
          ? (p.method==="bank"?"Bank Receipt":"Cash Receipt")
          : (p.method==="bank"?"Bank Transfer Out":"Cash Sent"),
      ref:  p.refNo||"RCP",
      ...(()=>{
        // p.note may hold "Send to Supplier (Name) | comment" — the prefix is auto text, the rest is the user's free text
        const sp = soaNoteSplit(p.note); const auto=[...sp.auto];
        if (isReceive && p.deduction > 0 && !p.viaSupplier) auto.push(`Paid ${soaMoney(p.amount||0)}`, `Discount Allowed ${soaMoney(p.deduction)}`);
        return {note:soaNoteJoin(auto,sp.free), noteAuto:auto, noteFree:sp.free};
      })(),
      debit:  totalDebit,
      credit: totalCredit,
      sourceType:"cust_payment",
      sourceId:p.id,
    });
  });

  const dasti = DB.get("dasti") || [];
  dasti.filter(d => d.customerId === custId).forEach(d => {
    entries.push({
      id:"das-"+d.id, date:d.date, createdAt:d.createdAt||d.date, type:"Dasti",
      ref:d.refNo||"DAS", note:d.note||"",
      debit:  d.type==="debit"  ? d.amount : 0,
      credit: d.type==="credit" ? d.amount : 0,
      sourceType:"dasti", sourceId:d.id,
    });
  });

  // Standalone notes (added manually via "Add Note") — zero debit/credit, purely informational
  const soaNotes = DB.get("soa_notes") || [];
  soaNotes.filter(n => n.partyType==="customer" && n.partyId===custId).forEach(n => {
    entries.push({
      id:"note-"+n.id, date:n.date, createdAt:n.createdAt||n.date, type:"Note",
      ref:"NOTE", note:n.note||"",
      debit:0, credit:0,
      sourceType:"note", sourceId:n.id,
    });
  });

  // Sort by date ASC then createdAt ASC — newest at bottom like passbook
  entries.sort((a,b) => {
    const d = a.date.localeCompare(b.date);
    if (d !== 0) return d;
    return (a.createdAt||"").localeCompare(b.createdAt||"");
  });

  // Running balance
  let run = 0;
  return entries.map(e => {
    run += (e.debit - e.credit);
    return { ...e, runBal: run, ledgerSide: "customer" };
  });
}



export function buildSupplierLedger(supId) {
  const cur = DB.getObj("company").currency ?? "Rs.";
  const entries = [];
  const sup = (DB.get("suppliers")||[]).find(s => s.id === supId);
  if (!sup) return [];

  // Debit  = value WE give to the supplier (payments we send them)
  // Credit = value WE receive from the supplier (goods on a purchase bill, refunds, money they send us)

  // 1. Opening Balance
  if (sup.openingBalance && sup.openingBalance !== 0) {
    entries.push({
      id: "open-"+supId, date: isoToLocalDate(sup.createdAt)||todayS(),
      type:"Opening Balance", ref:"OPEN", note:"Opening Balance",
      // positive openingBalance = we owe them (pre-existing value received) = credit
      credit: sup.openingBalance > 0 ? sup.openingBalance : 0,
      debit:  sup.openingBalance < 0 ? Math.abs(sup.openingBalance) : 0,
      sourceType:"opening", sourceId:null,
      createdAt: sup.createdAt||todayS(),
    });
  }

  // 2. Purchase Bills
  const bills = (DB.get("bills")||[]).filter(b => b.type==="purchase" && b.supplierId===supId);
  bills.forEach(b => {
    // Bill = goods received from supplier (credit)
    entries.push({
      id:"pbill-"+b.id, date: b.soaDate||b.date, liveDate: b.date,
      type:"Purchase Bill", ref:b.no,
      note: b.comments||"",
      credit: b.netTotal||0,
      debit:  0,
      sourceType:"purchase", sourceId:b.id,
      createdAt: b.createdAt||b.date,
    });
    // Payment on bill = we paid them (debit)
    if ((b.netPaid||0) > 0) {
      let payType = "Cash Payment";
      let payNote = b.comments||"";
      if (b.splitEnabled) {
        payType = "Split Payment";
        payNote = payNote || `Cash: ${cur}${fmtAmt(b.cashAmt||0)} + Bank: ${cur}${fmtAmt(b.bankAmt||0)}`;
      } else if ((b.bankAmt||0) > 0) {
        payType = "Bank Payment";
        payNote = payNote || "Bank payment";
      }
      entries.push({
        id:"ppay-"+b.id, date: b.soaDate||b.date, liveDate: b.date,
        type:payType, ref:b.no, note:payNote,
        credit: 0,
        debit:  b.netPaid||0,
        sourceType:"pur_payment", sourceId:b.id,
        createdAt: b.createdAt||b.date,
      });
    }
  });

  // 3. Purchase Returns
  const returns = (DB.get("purchase_returns")||[]).filter(r => r.supplierId===supId);
  returns.forEach(r => {
    const grossReturn   = r.subTotal     ||0;
    const netRefundable = r.netRefundable||0;
    const cashBank      = (r.cashRefund||0)+(r.bankRefund||0);
    entries.push({
      id:"pret-"+r.id, date: r.soaDate||r.date, liveDate: r.date,
      type:"Purchase Return", ref:r.refNo||"PRET",
      ...retNoteFields(r, grossReturn, netRefundable),
      // Debit = reduces what we owe supplier (we're giving goods back)
      debit:  netRefundable,
      // Credit = cash/bank supplier paid back to us
      credit: cashBank,
      sourceType:"pur_return", sourceId:r.id,
      createdAt: r.createdAt||r.date,
    });
  });

  // 4. Supplier Payments (standalone)
  const supPayments = (DB.get("supplier_payments")||[]).filter(p => p.supplierId===supId);
  supPayments.forEach(p => {
    const isSend = p.mode==="send";
    const isViaCustomer = p.method==="customer";
    // Send (we pay them) = debit · Received (money comes to us) = credit
    // Send = cash paid + any discount the supplier allowed (same as a customer receipt: amount + deduction)
    const totalDebit  = isSend ? (p.grossAmount||p.amount||0) + (p.deduction||0) : 0;
    const totalCredit = isSend ? 0 : (p.amount||0);
    entries.push({
      id:"spay-"+p.id, date: p.soaDate||p.date, liveDate: p.date,
      type: isSend ? "Send Payment" : "Received Payment",
      ref:  p.refNo||"SPY",
      ...(()=>{
        const auto=[]; let free="";
        if(isViaCustomer){
          if(isSend)  auto.push(`Received from Customer (${p.customerName||""})`);
          else        auto.push(`Send to Customer (${p.customerName||""})`);
        }
        if(p.note){
          const sepIdx = p.note.indexOf(" | ");
          free = sepIdx!==-1 ? p.note.slice(sepIdx+3) : (p.note.startsWith("Via")?"":p.note);
        }
        if(isSend && p.deduction>0) auto.push(`Paid ${soaMoney(p.amount||0)}`, `Discount Received ${soaMoney(p.deduction)}`);
        return {note:soaNoteJoin(auto,free), noteAuto:auto, noteFree:free};
      })(),
      debit:  totalDebit,
      credit: totalCredit,
      sourceType:"sup_payment", sourceId:p.id,
      createdAt: p.createdAt||p.date,
    });
  });

  // Standalone notes (added manually via "Add Note") — zero debit/credit, purely informational
  const soaNotes = DB.get("soa_notes") || [];
  soaNotes.filter(n => n.partyType==="supplier" && n.partyId===supId).forEach(n => {
    entries.push({
      id:"note-"+n.id, date:n.date, createdAt:n.createdAt||n.date, type:"Note",
      ref:"NOTE", note:n.note||"",
      debit:0, credit:0,
      sourceType:"note", sourceId:n.id,
    });
  });

  // Sort by date ASC then createdAt ASC
  entries.sort((a,b)=>{
    const d=a.date.localeCompare(b.date);
    if(d!==0) return d;
    return (a.createdAt||"").localeCompare(b.createdAt||"");
  });

  // Running balance — positive = they owe us (we've paid more than we've received)
  let run=0;
  return entries.map(e=>{
    run += (e.debit - e.credit);
    return {...e, runBal:run, ledgerSide:"supplier"};
  });
}



export function calcSOABalance(custId, asOn) {
  if (!custId) return 0;
  const cust = DB.get("customers").find(c => c.id === custId);
  if (!cust) return 0;

  const inRange = d => !asOn || d <= asOn; // asOn omitted = no date filter (current behavior)

  let bal = 0;

  // Opening balance
  if (cust.openingBalance) {
    bal += cust.openingBalance; // positive = they owe us, negative = we owe them
  }

  // All sale bills — each bill adds debit (they owe us)
  const bills = DB.get("bills").filter(b => b.type === "sale" && b.customerId === custId && inRange(b.soaDate||b.date));
  bills.forEach(b => {
    bal += (b.netTotal || 0);         // debit — bill amount
    bal -= (b.netPaid  || 0);         // credit — amount paid
    if (b.returnCash && b.netPaid > b.netTotal) {
      bal += (b.netPaid - b.netTotal); // reverse the overpayment (cash returned)
    }
  });

  // Future: sale returns, customer payments, dasti
  const returns = DB.get("sale_returns") || [];
  returns.filter(r => r.customerId === custId && inRange(r.soaDate||r.date)).forEach(r => {
    // netRefundable = full credit to customer (items total after discount)
    // cash/bank refund already left our books — so only soaAdjust reduces SOA
    bal -= (r.soaAdjust || 0);
  });

  const custPayments = DB.get("customer_payments") || [];
  custPayments.filter(p => p.customerId === custId && inRange(p.soaDate||p.date)).forEach(p => {
    if (p.mode === "receive") {
      bal -= (p.amount||0) + (p.deduction||0); // payment received + discount → balance down
    } else {
      bal += (p.amount||0); // we sent money to customer → balance up
    }
  });

  const dasti = DB.get("dasti") || [];
  dasti.filter(d => d.customerId === custId && inRange(d.soaDate||d.date)).forEach(d => {
    if (d.type === "debit")  bal += (d.amount||0);
    if (d.type === "credit") bal -= (d.amount||0);
  });

  return bal;
}


// ── SUPPLIER SOA BALANCE ─────────────────────────────────────
export function calcSupSOABalance(supId, asOn) {
  if (!supId) return 0;
  const sup = (DB.get("suppliers")||[]).find(s => s.id === supId);
  if (!sup) return 0;

  const inRange = d => !asOn || d <= asOn; // asOn omitted = no date filter (current behavior)

  let bal = sup.openingBalance || 0;
  const bills = (DB.get("bills")||[]).filter(b => b.type==="purchase" && b.supplierId===supId && inRange(b.soaDate||b.date));
  bills.forEach(b => { bal += (b.netTotal||0); bal -= (b.netPaid||0); });
  const returns = (DB.get("purchase_returns")||[]).filter(r => r.supplierId===supId && inRange(r.soaDate||r.date));
  returns.forEach(r => { bal -= (r.soaAdjust||0); });
  const supPayments = (DB.get("supplier_payments")||[]).filter(p => p.supplierId===supId && inRange(p.soaDate||p.date));
  supPayments.forEach(p => {
    if(p.mode==="send") bal -= (p.grossAmount||p.amount||0) + (p.deduction||0);
    else bal += (p.amount||0);
  });
  return bal; // positive = we owe them (payable), negative = they owe us (receivable)
}


// ── "Both"-AWARE DISPLAY BALANCE HELPERS ──────────────────────────────────
// calcSOABalance()/calcSupSOABalance() above are the pure native-only source of
// truth and are NEVER modified. But a "Both"-linked or shifted party's real combined
// position also includes their counterpart record — every other place in the app that
// shows a party's balance (console KPI cards, list rows, payment-module outstanding
// widgets, Debit/Credit list modules) should use these instead of the raw functions,
// so a linked party's balance is never silently shown as incomplete/zero elsewhere.
// For a non-linked party these return the exact same value as the raw functions.
export function calcCustomerDisplayBalance(custId, asOn) {
  const base = calcSOABalance(custId, asOn);
  const cust = (DB.get("customers")||[]).find(c=>c.id===custId);
  if (cust?.linkedSupplierId) return base - calcSupSOABalance(cust.linkedSupplierId, asOn);
  return base; // positive = customer owes us (receivable)
}

export function calcSupplierDisplayBalance(supId, asOn) {
  const base = calcSupSOABalance(supId, asOn);
  const sup = (DB.get("suppliers")||[]).find(s=>s.id===supId);
  if (sup?.linkedCustomerId) return base - calcSOABalance(sup.linkedCustomerId, asOn);
  return base; // positive = we owe them (payable)
}
