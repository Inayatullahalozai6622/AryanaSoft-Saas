// AryanaSoft: module "supplier-payment" (auto-split from the original single file; code unchanged)

import { useEffect, useRef, useState } from "react";
import { r2 } from "./bill-common.jsx";
import { PayHistoryPanel, PayPrintRow, PayWarnBox, buildPaymentReceiptHTML, nextPayNo, payBankOf, payBlockMsg, payCheck, payOpts } from "./customer-payment.jsx";
import { navPreset, presetTab, setNavPreset } from "./dashboard.jsx";
import { SoaDate, bankEntry, cashbookEntry, genId, soaDateAllowed, soaDateErr, soaLogAdd, soaWarnPay, todayS } from "./dates-entries.jsx";
import { DB, dbTxn } from "./db.jsx";
import { afterSave } from "../lib/sync.ts"; import { useSaving } from "./save-gate.jsx";
import { PName, fmtAmt } from "./format-utils.jsx";
import { C } from "./layout.jsx";
import { calcCustomerDisplayBalance, calcSupplierDisplayBalance } from "./ledger.jsx";
import { openPrintWindow } from "./print.jsx";
import { useBackState } from "./shell-widgets.jsx";
import { discountEntrySync, playConfirmSound } from "./sounds-discounts.jsx";
import { Msg, useMsg } from "./toast.jsx";
import { AmountInWords } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// SUPPLIER PAYMENT MODULE
// ══════════════════════════════════════════════════════════════
export function SupplierPaymentModule({ navigate }) {
  const cur      = DB.getObj("company").currency ?? "Rs.";
  const allBanks = DB.get("banks")||[];

  const [view,        setView]        = useBackState(()=>presetTab("new"));
  const [supSearch,   setSupSearch]   = useState("");
  const [supDrop,     setSupDrop]     = useState(false);
  const [selSup,      setSelSup]      = useState(null);
  const [selSupId,    setSelSupId]    = useState("");
  const [payMode,     setPayMode]     = useState("send");
  const [payMethod,   setPayMethod]   = useState("cash");
  const [selBankId,   setSelBankId]   = useState("");
  const [selCustId,   setSelCustId]   = useState("");
  const [selCust,     setSelCust]     = useState(null);
  const [custSearch,  setCustSearch]  = useState("");
  const [custDrop,    setCustDrop]    = useState(false);
  const [amount,      setAmount]      = useState("");
  const [deduction,   setDeduction]   = useState("");
  const [note,        setNote]        = useState("");
  const [errMsg,setErrMsg,errTick]=useMsg();
  const po=payOpts();
  const [printSize,setPrintSize]=useState(po.printDefault||"none");
  const [chequeNo,setChequeNo]=useState("");
  const [soaDate,setSoaDate]=useState("");
  const busyRef=useRef(false); const pendingRef=useRef(false);
  const saving=useSaving();
  const [editPay, setEditPay] = useState(null);

  const amt = parseFloat(amount)||0;
  const ded = (payMethod==="customer" || payMode!=="send") ? 0 : (parseFloat(deduction)||0);   // a customer paying the supplier gets no deduction

  const allSups  = (DB.get("suppliers")||[]).filter(s=>s.status!=="inactive" && s.profileType!=="customer");
  const allCusts = (DB.get("customers")||[]).filter(c=>c.status!=="inactive" && c.profileType!=="supplier");

  const filtSups  = supSearch.trim()==="" ? [] : allSups.filter(s=>
    s.name?.toLowerCase().includes(supSearch.toLowerCase())||s.phone?.includes(supSearch));
  const filtCusts = custSearch.trim()==="" ? [] : allCusts.filter(c=>
    c.name?.toLowerCase().includes(custSearch.toLowerCase())||c.phone?.includes(custSearch));

  const curSupBal  = selSup  ? calcSupplierDisplayBalance(selSup.id)  : 0;
  const curCustBal = selCust ? calcCustomerDisplayBalance(selCust.id)    : 0;

  // KPI: shop balance + all banks balance
  const shopBal = (()=>{
    const cb=DB.get("cashbook")||[];
    return cb.reduce((s,e)=>s+(e.type==="in"?e.amount:-e.amount),0);
  })();
  const banksBal=(DB.get("banks")||[]).reduce((s,b)=>s+(b.balance||0),0);
  const chk=payCheck({kind:"supplier",mode:payMode,method:payMethod,bankId:selBankId,amt,ded,out:curSupBal,custOut:selCust?curCustBal:undefined,partyId:selSupId,po});
  const fullAmt=selSup?(payMode==="send"?Math.max(r2(curSupBal-ded),0):Math.max(r2(-curSupBal),0)):0;

  const pickSup = s=>{
    setSelSup(s); setSelSupId(s.id); setSupSearch(s.name); setSupDrop(false);
  };
  const pickCust = c=>{
    setSelCust(c); setSelCustId(c.id); setCustSearch(c.name); setCustDrop(false);
  };
  useEffect(()=>{                                 // opened from the Customer Payment shortcut with the linked party
    const id=navPreset()?.paySupId; if(!id) return;
    const sp=(DB.get("suppliers")||[]).find(x=>x.id===id); if(sp) pickSup(sp);
  },[]);

  // Method options
  const methodOptions = [
    ["cash", payMode==="send"?"Paid from Shop":"Paid to Shop"],
    ["bank", payMode==="send"?"Paid from Bank":"Paid to Bank"],
    ["customer", payMode==="send"?"Paid from Customer":"Paid to Customer"],
  ];

  const submitPayment=()=>{ if(saving) return; try{ dbTxn(()=>submitPaymentRaw()); }catch(e){ busyRef.current=false; pendingRef.current=false; setErrMsg("Could not save — nothing was changed. "+(e&&e.message||e)); } };
  const submitPaymentRaw = () => {
    if(!selSupId)              {setErrMsg("Please select a supplier."); return;}
    if(amt<=0)                 {setErrMsg("Enter a valid amount."); return;}
    if(payMethod==="bank"&&!selBankId) {setErrMsg("Please select a bank."); return;}
    if(payMethod==="customer"&&!selCustId) {setErrMsg("Please select a customer."); return;}
    { const bm=payBlockMsg(chk,po); if(bm){ setErrMsg(bm); return; } }
    if(busyRef.current) return;
    busyRef.current=true; setTimeout(()=>{ if(!pendingRef.current) busyRef.current=false; },700);

    { const se=soaDateErr(soaDate,"purchase",selSupId); if(se){ setErrMsg(se); return; } }
    const today = todayS();
    const refId = genId();
    const refNo = nextPayNo("supplier");
    const detail= `${selSup?.name} — #${refNo}`;

    const payRecord = {
      id:refId, refNo, cashRef:refId,
      supplierId:   selSupId,
      supplierName: selSup?.name||"",
      mode:    payMode,  // "send" | "receive"
      method:  payMethod, // "cash" | "bank" | "customer"
      bankId:  payMethod==="bank" ? selBankId : null,
      bankName:payMethod==="bank" ? (allBanks.find(b=>b.id===selBankId)?.name||"") : null,
      customerId:   payMethod==="customer" ? selCustId  : null,
      customerName: payMethod==="customer" ? selCust?.name : null,
      amount:      amt,
      grossAmount: amt,
      deduction:   ded,
      note:        payMethod==="customer"
                     ? `${payMode==="send"?"Paid from Customer":"Paid to Customer"} (${selCust?.name||""})${note.trim()?` | ${note.trim()}`:""}`
                     : note.trim(),
      ...(payMethod==="bank"&&po.ref&&chequeNo.trim()?{chequeNo:chequeNo.trim()}:{}),
      ...(soaDate&&soaDateAllowed()?{soaDate}:{}),
      date:        today,
      createdAt:   new Date().toISOString(),
    };

    const pays = DB.get("supplier_payments")||[];
    pays.push(payRecord); DB.set("supplier_payments", pays);

    // ── Cash/Bank impact ──
    if(payMethod==="cash"){
      cashbookEntry({
        type:   payMode==="send"?"out":"in",
        amount: amt, ref:refId, date:today,
        transaction: payMode==="send"?"Payment to Supplier":"Received from Supplier",
        detail, note:note.trim(),
      });
    } else if(payMethod==="bank"){
      bankEntry({
        bankId:selBankId,
        type:   payMode==="send"?"out":"in",
        amount: amt, ref:refId, date:today,
        transaction: payMode==="send"?"Payment to Supplier":"Received from Supplier",
        detail, note:note.trim(),
      });
    }
    // Deduction is a discount granted by the supplier — no cash movement. The SOA debit is amount + deduction
    // (note "Discount: N" is generated by the SOA) and the same amount is booked in the Discounts ledger
    // (P&L "Discount Received") so Financial stays balanced: payable falls by amount+deduction, cash only by amount.
    if(payMode==="send" && ded>0 && (payMethod==="cash"||payMethod==="bank")){
      discountEntrySync({sourceType:"sup_payment_discount", sourceId:refId, title:"Supplier Discount",
        amount:-ded, date:today, createdAt:new Date().toISOString(), refNo, party:selSup?.name||"Supplier", note:note.trim()});
    } else if(payMethod==="customer"){
      if(payMode==="send"){
        // Supplier paid via customer — customer's payment settles the supplier.
        // Customer SOA: Received Payment
        const custPayRecord={
          id:genId(), refNo,
          cashRef:refId,
          customerId:selCustId, customerName:selCust?.name||"",
          mode:"receive", method:"cash",
          bankId:null, bankName:null,
          amount:amt, grossAmount:amt, deduction:0,
          note:`Send to Supplier (${selSup?.name||""})${note.trim()?` | ${note.trim()}`:""}`,
          viaSupplier:true, supplierPayId:refId,
          ...(soaDate&&soaDateAllowed()?{soaDate}:{}),
          date:today, createdAt:new Date().toISOString(),
        };
        const cp=DB.get("customer_payments")||[];
        cp.push(custPayRecord); DB.set("customer_payments",cp);
      } else {
        // Supplier settles the customer on our behalf.
        // Customer SOA: Send Payment
        const custPayRecord={
          id:genId(), refNo,
          cashRef:refId,
          customerId:selCustId, customerName:selCust?.name||"",
          mode:"send", method:"cash",
          bankId:null, bankName:null,
          amount:amt, grossAmount:amt, deduction:0,
          note:`Received from Supplier (${selSup?.name||""})${note.trim()?` | ${note.trim()}`:""}`,
          viaSupplier:true, supplierPayId:refId,
          ...(soaDate&&soaDateAllowed()?{soaDate}:{}),
          date:today, createdAt:new Date().toISOString(),
        };
        const cp=DB.get("customer_payments")||[];
        cp.push(custPayRecord); DB.set("customer_payments",cp);
      }
    }

    // everything below happens only AFTER the server has confirmed the save
    pendingRef.current=true; busyRef.current=true; setTimeout(()=>{ pendingRef.current=false; busyRef.current=false; },30000);
    afterSave(()=>{
      pendingRef.current=false; busyRef.current=false;
      setSelSup(null); setSelSupId(""); setSupSearch("");
      setSelCust(null); setSelCustId(""); setCustSearch("");
      setAmount(""); setDeduction(""); setNote(""); setChequeNo(""); setSoaDate("");
      setPayMode("send"); setPayMethod("cash");
      setSelBankId("");
      playConfirmSound();
      setErrMsg("");
      if(printSize!=="none") openPrintWindow(buildPaymentReceiptHTML(payRecord,"supplier",printSize), printSize);
    });
  };

  const fld=(x={})=>({
    width:"100%", height:36,
    border:`1px solid ${C.slate[200]}`, borderRadius:6,
    padding:"0 10px", fontSize:13, color:"var(--as-text)", background:"#fff", ...x,
  });

  const tabSt=active=>({
    padding:"8px 20px", border:"none", cursor:"pointer",
    fontSize:14, fontWeight:600, borderRadius:"8px 8px 0 0",
    background:active?"linear-gradient(135deg,#0f766e,#0d9488)":"transparent",
    color:active?"#fff":C.slate[500],
    boxShadow:active?"0 0 15px rgba(15,118,110,0.4)":"none",
    transition:"all 0.2s",
  });

  // Full-page swap — Edit opens the same kind of full page as the record list
  if (editPay) return (
    <SupPayEditModal pay={editPay} cur={cur} allBanks={allBanks}
      onClose={()=>setEditPay(null)}
      onSaved={()=>setEditPay(null)}/>
  );

  return(
    <div className="mod">

      {/* Tabs */}
      <div style={{display:"flex",gap:4,marginBottom:0,borderBottom:`2px solid #99f6e4`}}>
        <button style={tabSt(view==="new")}     onClick={()=>setView("new")}>New Transaction</button>
        <button style={tabSt(view==="history")} onClick={()=>setView("history")}>Transaction History</button>
        <div style={{flex:1}}/>
        <button onClick={()=>{ setNavPreset(selSup?.linkedCustomerId?{payCustId:selSup.linkedCustomerId}:{}); navigate("cust_payment","customer"); }}
          style={{alignSelf:"center",height:28,padding:"0 12px",marginBottom:4,borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
            border:`1px solid ${C.slate[200]}`,background:"#fff",color:"var(--as-text-2)"}}>⇄ Customer Payment</button>
      </div>

      {/* ── NEW TRANSACTION ── */}
      {view==="new"&&(
        <div style={{marginTop:16}}>

          {/* Transaction Panel — horizontal */}
          <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,
            borderRadius:8,padding:"18px 20px",marginBottom:16}}>
            <div style={{fontSize:14,fontWeight:700,color:"var(--as-text)",marginBottom:16}}>
              Supplier Payment Entry
            </div>

            <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>

            <div style={{display:"grid",gridTemplateColumns:"repeat(3,1fr)",gap:14}}>

              {/* Supplier Search */}
              <div style={{position:"relative"}}>
                <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Supplier Name</div>
                <input value={supSearch}
                  onChange={e=>{setSupSearch(e.target.value);setSupDrop(true);
                    if(!e.target.value){setSelSup(null);setSelSupId("");}}}
                  onBlur={()=>setSupDrop(false)}
                  placeholder="Search supplier…" style={fld()}/>
                {supDrop&&filtSups.length>0&&(
                  <div onMouseDown={e=>e.preventDefault()} style={{position:"absolute",top:62,left:0,right:0,background:"#fff",
                    border:`1px solid ${C.slate[200]}`,borderRadius:6,zIndex:500,
                    maxHeight:180,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,0.12)"}}>
                    {filtSups.map(s=>(
                      <div key={s.id} onClick={()=>pickSup(s)}
                        style={{padding:"7px 12px",cursor:"pointer",fontSize:13,
                          borderBottom:`1px solid ${C.slate[50]}`}}
                        onMouseEnter={e=>e.currentTarget.style.background="#f0fdfa"}
                        onMouseLeave={e=>e.currentTarget.style.background=""}>
                        <div style={{fontWeight:500,color:"var(--as-text)"}}><PName p={s}/></div>
                        <div style={{fontSize:12.5,color:"var(--as-text-3)"}}>{s.phone}</div>
                      </div>
                    ))}
                  </div>
                )}
                {selSup&&(
                  <div style={{fontSize:12.5,marginTop:3,
                    color:curSupBal>0?C.red[600]:curSupBal<0?C.green[600]:C.slate[400]}}>
                    Balance: {cur} {fmtAmt(Math.abs(curSupBal))} {curSupBal>0?"Payable":curSupBal<0?"Receivable":"Settled"}
                  </div>
                )}
              </div>

              {/* Payment Mode */}
              <div>
                <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Payment Mode</div>
                <select value={payMode}
                  onChange={e=>{setPayMode(e.target.value);setPayMethod("cash");setDeduction("");}}
                  style={fld()}>
                  <option value="send">Send Payment</option>
                  <option value="receive">Receive Payment</option>
                </select>
              </div>

              {/* Payment Method */}
              <div>
                <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Payment Method</div>
                <select value={payMethod} onChange={e=>setPayMethod(e.target.value)} style={fld()}>
                  {methodOptions.map(([v,l])=><option key={v} value={v}>{l}</option>)}
                </select>
              </div>

              {/* Bank — conditional */}
              {payMethod==="bank"&&(
                <div>
                  <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Select Bank</div>
                  <select value={selBankId} onChange={e=>setSelBankId(e.target.value)}
                    style={fld({border:`1.5px solid ${selBankId?C.indigo[400]:C.red[300]}`})}>
                    <option value="">— Select Bank —</option>
                    {allBanks.filter(b=>b.status!=="inactive").map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </div>
              )}

              {payMethod==="bank"&&po.ref&&(
                <div>
                  <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Ref No. (optional)</div>
                  <input data-pt="chq" value={chequeNo} onChange={e=>setChequeNo(e.target.value)} maxLength={40} placeholder="Optional" style={fld()}/>
                </div>
              )}

              {/* Customer — conditional */}
              {payMethod==="customer"&&(
                <div style={{position:"relative"}}>
                  <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Select Customer</div>
                  <input value={custSearch}
                    onChange={e=>{setCustSearch(e.target.value);setCustDrop(true);
                      if(!e.target.value){setSelCust(null);setSelCustId("");}}}
                    onBlur={()=>setCustDrop(false)}
                    placeholder="Search customer…" style={fld()}/>
                  {custDrop&&filtCusts.length>0&&(
                    <div onMouseDown={e=>e.preventDefault()} style={{position:"absolute",top:62,left:0,right:0,background:"#fff",
                      border:`1px solid ${C.slate[200]}`,borderRadius:6,zIndex:500,
                      maxHeight:160,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,0.12)"}}>
                      {filtCusts.map(c=>(
                        <div key={c.id} onClick={()=>pickCust(c)}
                          style={{padding:"7px 12px",cursor:"pointer",fontSize:13,
                            borderBottom:`1px solid ${C.slate[50]}`}}
                          onMouseEnter={e=>e.currentTarget.style.background=C.indigo[50]}
                          onMouseLeave={e=>e.currentTarget.style.background=""}>
                          <div style={{fontWeight:500,color:"var(--as-text)"}}><PName p={c}/></div>
                          <div style={{fontSize:12.5,color:"var(--as-text-3)"}}>{c.phone}</div>
                        </div>
                      ))}
                    </div>
                  )}
                  {selCust&&(
                    <div style={{display:"flex",alignItems:"center",gap:8,marginTop:6,padding:"6px 10px",borderRadius:6,
                      background:curCustBal>0?"#F0FDF4":curCustBal<0?"#FEF2F2":C.slate[50],
                      border:`1px solid ${curCustBal>0?"#BBF7D0":curCustBal<0?"#FECACA":C.slate[200]}`}}>
                      <span style={{fontSize:13,color:"var(--as-text-2)"}}>Balance</span>
                      <span style={{fontSize:13,fontWeight:700,fontVariantNumeric:"tabular-nums",
                        color:curCustBal>0?C.green[600]:curCustBal<0?C.red[600]:C.slate[600]}}>
                        {curCustBal<0?"-":""}{cur} {fmtAmt(Math.abs(curCustBal))}
                      </span>
                      {curCustBal!==0 && (
                        <span style={{fontSize:12.5,fontWeight:600,color:curCustBal>0?C.green[600]:C.red[600]}}>
                          {curCustBal>0?"Receivable":"Payable"}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Amount */}
              <div>
                <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Enter Amount</div>
                <input value={amount} onChange={e=>setAmount(e.target.value)}
                  type="number" placeholder="0.00"
                  style={fld()}
                  onFocus={e=>{e.target.style.borderColor=C.indigo[500];e.target.style.boxShadow="0 0 0 3px rgba(99,102,241,0.12)";}}
                  onBlur={e=>{e.target.style.borderColor=C.slate[200];e.target.style.boxShadow="none";}}/>
                {po.quick && fullAmt>0 && (
                  <button type="button" data-pt="full" onClick={()=>setAmount(String(fullAmt))}
                    style={{marginTop:4,height:24,padding:"0 10px",borderRadius:6,cursor:"pointer",fontSize:12.5,fontWeight:600,border:`1px solid ${C.slate[200]}`,background:"#fff",color:"#0f766e"}}>
                    {payMode==="send"?"Full Payable":"Full Receivable"}: {cur} {fmtAmt(fullAmt)}
                  </button>)}
                <AmountInWords amount={amount} cur={cur}/>
              </div>

              {/* Deduction — only on send */}
              {payMode==="send"&&payMethod!=="customer"&&(
                <div data-pt="sup-ded">
                  <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Discount Received</div>
                  <input value={deduction} onChange={e=>setDeduction(e.target.value)}
                    type="number" placeholder="0.00" style={fld()}/>
                </div>
              )}

              <PayWarnBox c={chk} po={po}/>

              {/* Note */}
              <div style={{gridColumn:"1/-1"}}>
                <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Note</div>
                <textarea value={note} onChange={e=>setNote(e.target.value)}
                  placeholder="Enter payment notes…" rows={2} maxLength={300}
                  style={{width:"100%",border:`1px solid ${C.slate[200]}`,borderRadius:6,
                    padding:"8px 10px",fontSize:13,color:"var(--as-text)",resize:"none",
                    fontFamily:"'Inter',sans-serif"}}
                  onFocus={e=>e.target.style.borderColor=C.indigo[500]}
                  onBlur={e=>e.target.style.borderColor=C.slate[200]}/>
              </div>
            </div>

            <PayPrintRow value={printSize} onChange={setPrintSize} extra={<SoaDate value={soaDate} onChange={setSoaDate} warn={soaWarnPay("purchase",selSupId,soaDate)}/>}/>
            <button data-pt="submit" onClick={submitPayment} disabled={saving}
              style={{width:"100%",height:42,marginTop:16,
                background:"linear-gradient(135deg,#0f766e,#0d9488)",
                color:"#fff",border:"none",borderRadius:8,
                fontSize:14,fontWeight:700,cursor:"pointer",letterSpacing:"0.5px",
                boxShadow:"0 4px 12px rgba(15,118,110,0.3)"}}>
              {saving?"Saving...":"Submit Transaction"}
            </button>
          </div>

          {/* KPI Cards */}
          <div style={{display:"grid",
            gridTemplateColumns:(payMethod==="customer"&&selCust)?"1fr 1fr 1fr":"1fr 1fr",gap:12}}>
            <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"14px 18px"}}>
              <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-3)",textTransform:"uppercase",
                letterSpacing:.5,marginBottom:6}}>Shop Balance (Cash)</div>
              <div style={{fontSize:20,fontWeight:700,
                color:shopBal>=0?C.green[600]:C.red[600],fontVariantNumeric:"tabular-nums"}}>
                {shopBal<0?"-":""}{cur} {fmtAmt(Math.abs(shopBal))}
              </div>
            </div>
            <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"14px 18px"}}>
              <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-3)",textTransform:"uppercase",
                letterSpacing:.5,marginBottom:6}}>All Banks Balance</div>
              <div style={{fontSize:20,fontWeight:700,
                color:banksBal>=0?C.indigo[600]:C.red[600],fontVariantNumeric:"tabular-nums"}}>
                {banksBal<0?"-":""}{cur} {fmtAmt(Math.abs(banksBal))}
              </div>
            </div>
            {payMethod==="customer"&&selCust&&(
              <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"14px 18px"}}>
                <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-3)",textTransform:"uppercase",
                  letterSpacing:.5,marginBottom:6,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                  {selCust.name} Balance
                </div>
                <div style={{fontSize:20,fontWeight:700,
                  color:curCustBal>=0?C.green[600]:C.red[600],fontVariantNumeric:"tabular-nums"}}>
                  {curCustBal<0?"-":""}{cur} {fmtAmt(Math.abs(curCustBal))}
                </div>
                {curCustBal!==0 && (
                  <div style={{fontSize:13,fontWeight:600,marginTop:3,color:curCustBal>0?C.green[600]:C.red[600]}}>
                    {curCustBal>0?"Receivable":"Payable"}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── TRANSACTION HISTORY ── */}
      {view==="history"&&<PayHistoryPanel kind="supplier" cur={cur} accent="#0f766e" onEdit={setEditPay}/>}

      {supDrop&&<div style={{position:"fixed",inset:0,zIndex:400}} onClick={()=>setSupDrop(false)}/>}
      {custDrop&&<div style={{position:"fixed",inset:0,zIndex:400}} onClick={()=>setCustDrop(false)}/>}
    </div>
  );
}


// ── Supplier Payment Edit Modal ───────────────────────────────
function SupPayEditModal({pay, cur, allBanks, onClose, onSaved}){
  const allSups  = (DB.get("suppliers")||[]).filter(s=>s.profileType!=="customer");
  const [supSearch, setSupSearch] = useState(pay.supplierName||"");
  const [selSup,    setSelSup]    = useState(allSups.find(s=>s.id===pay.supplierId)||null);
  const [supDropOpen,setSupDropOpen] = useState(false);
  const [payMode,   setPayMode]   = useState(pay.mode||"send");
  const isViaCustomer = pay.method==="customer"; // cross-linked — method locked to protect the link
  const [payMethod, setPayMethod] = useState(pay.method||"cash");
  const amtRef   = useRef(String(pay.grossAmount||pay.amount||""));
  const dedRef   = useRef(String(pay.deduction||""));
  const noteRef  = useRef(pay.note||"");
  const [selBankId, setSelBankId] = useState(()=>payBankOf(pay,"edit-supay-"));
  const [chequeNo, setChequeNo] = useState(pay.chequeNo||"");
  const po=payOpts();
  const [soaDate, setSoaDate] = useState(pay.soaDate||"");
  const [errMsg,setErrMsg,errTick]=useMsg();
  const showDed = payMode==="send" && !isViaCustomer;   // same rule as the new-payment form

  const editMethodOptions = payMode === "receive"
    ? [["cash","Paid to Shop"],["bank","Paid to Bank"]]
    : [["cash","Paid from Shop"],["bank","Paid from Bank"]];

  const filteredSups = supSearch ? allSups.filter(s=>
    s.name?.toLowerCase().includes(supSearch.toLowerCase())||
    s.phone?.includes(supSearch)) : [];
  const pickSup = s=>{ setSelSup(s); setSupSearch(s.name); setSupDropOpen(false); };
  const handleSupInput = val=>{ setSupSearch(val); setSupDropOpen(true); setSelSup(null); };

  // all-or-nothing: every cashbook / bank / stock / bill change of this edit is saved together or rolled back together
  const saving=useSaving();
  const save = ()=>{ if(saving) return; try{ dbTxn(()=>saveRaw()); }catch(err){ setErrMsg("Could not save — nothing was changed. "+(err&&err.message||err)); } };
  const saveRaw = ()=>{
    if(!selSup){setErrMsg("Please select a supplier from the list.");return;}
    const amt = parseFloat(amtRef.current)||0;
    const ded = showDed ? (parseFloat(dedRef.current)||0) : 0;
    if(amt<=0){setErrMsg("Enter valid amount.");return;}
    if(payMethod==="bank"&&!selBankId){setErrMsg("Please select a bank.");return;}

    { const se=soaDateErr(soaDate,"purchase",selSup.id,pay.date); if(se){setErrMsg(se);return;} }
    const today=todayS();
    const origDate = pay.date || today; // preserve the payment's original date — editing must not shift it
    const origCreatedAt = pay.createdAt || new Date().toISOString(); // preserve original time too
    const editRef=`edit-supay-${pay.id}`;
    const origRef=pay.cashRef||pay.id;
    const txLabel=payMode==="send"?"Payment to Supplier":"Received from Supplier";
    const detail=`${selSup.name} — #${pay.refNo||pay.id}`;

    // Cashbook replace
    const allC=DB.get("cashbook")||[];
    const keptC=allC.filter(e=>e.ref!==editRef&&e.ref!==origRef);
    if(payMethod==="cash"){
      keptC.push({id:genId(),type:payMode==="send"?"out":"in",
        amount:amt,ref:editRef,date:origDate,transaction:txLabel,
        detail,note:noteRef.current,createdAt:origCreatedAt});
    }
    DB.set("cashbook",keptC);

    // Bank replace + balance update
    const allB=DB.get("bank_transactions")||[];
    const oldB=allB.filter(e=>e.ref===editRef||e.ref===origRef);
    const keptB=allB.filter(e=>e.ref!==editRef&&e.ref!==origRef);
    const banksDB=DB.get("banks")||[];
    oldB.forEach(e=>{
      const i=banksDB.findIndex(b=>b.id===e.bankId);
      if(i!==-1) banksDB[i].balance=(banksDB[i].balance||0)+(e.type==="out"?e.amount:-e.amount);
    });
    if(payMethod==="bank"&&selBankId){
      keptB.push({id:genId(),bankId:selBankId,type:payMode==="send"?"out":"in",
        amount:amt,ref:editRef,date:origDate,transaction:txLabel,
        detail,note:noteRef.current,createdAt:origCreatedAt});
      const i=banksDB.findIndex(b=>b.id===selBankId);
      if(i!==-1) banksDB[i].balance=(banksDB[i].balance||0)+(payMode==="send"?-amt:amt);
    }
    DB.set("bank_transactions",keptB);
    DB.set("banks",banksDB);

    // Update supplier_payments record
    const pays=DB.get("supplier_payments")||[];
    const idx=pays.findIndex(p=>p.id===pay.id);
    if(idx!==-1){
      pays[idx]={...pays[idx],
        supplierId:selSup.id, supplierName:selSup.name,
        mode:payMode, method:payMethod,
        amount:amt,grossAmount:amt,deduction:ded,
        bankId:payMethod==="bank"?selBankId:null,note:noteRef.current,
        bankName:payMethod==="bank"?((banksDB.find(b=>b.id===selBankId)||{}).name||""):null,
        chequeNo:(payMethod==="bank"&&po.ref&&chequeNo.trim())?chequeNo.trim():undefined,
        ...(()=>{ const nv=soaDateAllowed()?soaDate:(pay.soaDate||""); return {soaDate:nv||undefined,editLog:soaLogAdd(pays[idx],{soaDate:nv})}; })(),
        updatedAt:new Date().toISOString()};
      DB.set("supplier_payments",pays);
    }

    // Keep the linked "Supplier Discount" entry (Discounts ledger, not Expenses) in step with the edit
    discountEntrySync({sourceType:"sup_payment_discount", sourceId:pay.id, title:"Supplier Discount",
      amount:(payMode==="send" && (payMethod==="cash"||payMethod==="bank") ? -ded : 0), date:origDate, createdAt:origCreatedAt,
      refNo:pay.refNo||"", party:selSup.name, note:noteRef.current.trim()});

    // If this was a "via customer" payment, update the linked customer_payments record too
    if(isViaCustomer){
      const cps=DB.get("customer_payments")||[];
      const cIdx=cps.findIndex(c=>c.supplierPayId===pay.id||c.cashRef===origRef);
      if(cIdx!==-1){
        const isSend=payMode==="send";
        // Same mapping used when this link was first created:
        //   Supplier "send"    → Customer payment mode "receive" (we received from customer to pay supplier)
        //   Supplier "receive" → Customer payment mode "send"    (supplier paid customer on our behalf)
        const prefix = isSend
          ? `Send to Supplier (${selSup.name||""})`
          : `Received from Supplier (${selSup.name||""})`;
        cps[cIdx]={...cps[cIdx],
          mode: isSend ? "receive" : "send",
          amount:amt, grossAmount:amt,
          note: (()=>{ const own=noteRef.current.replace(/^\s*(Paid from Customer|Paid to Customer)( \([^)]*\))?\s*(\|\s*)?/,"").trim();   // drop the supplier-side prefix so the customer note is not prefixed twice
                  return own ? `${prefix} | ${own}` : prefix; })(),
          soaDate:(soaDateAllowed()?soaDate:(pay.soaDate||""))||undefined,
          updatedAt:new Date().toISOString()};
        DB.set("customer_payments",cps);
      }
    }
    afterSave(()=>{ playConfirmSound(); onSaved(); });
  };

  const fld=(x={})=>({width:"100%",height:34,border:`1px solid ${C.slate[200]}`,
    borderRadius:6,padding:"0 10px",fontSize:13,color:"var(--as-text)",background:"#fff",...x});

  return(
    <div className="mod">
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:16}}>
        <button onClick={onClose} style={{height:32,padding:"0 12px",background:"#fff",
          border:`1px solid ${C.slate[200]}`,borderRadius:6,fontSize:13,fontWeight:600,
          color:"var(--as-text)",cursor:"pointer"}}>← Back</button>
        <div style={{fontSize:16.5,fontWeight:700,color:"var(--as-text)"}}>Edit Supplier Payment — {pay.refNo}</div>
      </div>

      <div style={{maxWidth:480,background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:18}}>
        <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>

        <div style={{marginBottom:12,position:"relative"}}>
          <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Supplier Name</div>
          <input value={supSearch} onChange={e=>handleSupInput(e.target.value)}
            style={fld({color:selSup?C.slate[800]:C.red[600],fontWeight:selSup?400:600})}/>
          {supDropOpen&&filteredSups.length>0&&(
            <div style={{position:"absolute",top:56,left:0,right:0,background:"#fff",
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

        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12,marginBottom:12}}>
          <div>
            <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Payment Mode</div>
            <select value={payMode} onChange={e=>setPayMode(e.target.value)} style={fld()}>
              <option value="send">Send</option>
              <option value="receive">Receive</option>
            </select>
          </div>
          <div>
            <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Payment Method</div>
            {isViaCustomer ? (
              <div style={{...fld(),display:"flex",alignItems:"center",color:"var(--as-text-2)",background:C.slate[50]}}>
                {payMode==="send"?"Paid from Customer":"Paid to Customer"} 🔒
              </div>
            ) : (
              <select value={payMethod} onChange={e=>setPayMethod(e.target.value)} style={fld()}>
                {editMethodOptions.map(([v,l])=><option key={v} value={v}>{l}</option>)}
              </select>
            )}
          </div>
          <SoaDate stacked value={soaDate} onChange={setSoaDate} base={pay.date} warn={soaWarnPay("purchase",selSup&&selSup.id,soaDate)}/>
        </div>

        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12,marginBottom:12}}>
          <div>
            <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Enter Amount</div>
            <input type="number" defaultValue={amtRef.current}
              onChange={e=>amtRef.current=e.target.value} style={fld()}/>
          </div>
          {showDed&&<div data-pt="edit-ded">
            <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Discount Received</div>
            <input type="number" defaultValue={dedRef.current}
              onChange={e=>dedRef.current=e.target.value} style={fld()}/>
          </div>}
        </div>
        {payMethod==="bank"&&!isViaCustomer&&(
          <div style={{display:"grid",gridTemplateColumns:po.ref?"1fr 1fr":"1fr",gap:12,marginBottom:12}}>
            <div>
              <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Bank</div>
              <select data-pt="edit-bank" value={selBankId} onChange={e=>setSelBankId(e.target.value)} style={fld()}>
                <option value="">— Select Bank —</option>
                {allBanks.filter(b=>b.status!=="inactive").map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
            {po.ref&&<div>
              <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Ref No.</div>
              <input data-pt="edit-chq" value={chequeNo} onChange={e=>setChequeNo(e.target.value)} maxLength={40} placeholder="Optional" style={fld()}/>
            </div>}
          </div>
        )}
        <div style={{marginBottom:16}}>
          <div style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>Note</div>
          <input defaultValue={noteRef.current}
            onChange={e=>noteRef.current=e.target.value} style={fld()}/>
        </div>
        <button onClick={save}
          style={{width:"100%",height:38,borderRadius:6,border:"none",cursor:"pointer",
            background:"#1769e0",color:"#fff",fontSize:14,fontWeight:700}}>
          {saving?"Saving...":"✓ Update Payment"}
        </button>
      </div>
    </div>
  );
}
