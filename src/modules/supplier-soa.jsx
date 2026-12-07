// AryanaSoft: module "supplier-soa" (auto-split from the original single file; code unchanged)

import { SquarePen } from "lucide-react";
import { useState } from "react";
import { AddNoteModal } from "./calculator.jsx";
import { BillQuickViewModal, PanelKpiStrip, SOA_CARD, SoaBfRow, SoaInvoicePrintIcon, SoaPanelBody, SoaRowExtras, SoaStamp, SoaStickyCss, soaMergeRows, soaOpts, soaSearchMatch, soaTypeOf } from "./customer-soa.jsx";
import { SoaDateCell } from "./dates-entries.jsx";
import { DB } from "./db.jsx";
import { PName, fmtAmt, fmtDate, formatSoaNote } from "./format-utils.jsx";
import { C } from "./layout.jsx";
import { buildCustomerLedger, buildSupplierLedger, calcSOABalance, calcSupSOABalance } from "./ledger.jsx";
import { buildSOAReceiptHTML, openPrintWindow } from "./print.jsx";
import { useBackState } from "./shell-widgets.jsx";
import { Empty, Modal } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// SUPPLIER SOA MODULE
// ══════════════════════════════════════════════════════════════
export function SupplierSOA({ navigate }) {
  const cur       = DB.getObj("company").currency ?? "Rs.";
  const suppliers = (DB.get("suppliers")||[]).filter(s => s.status !== "inactive" && s.profileType!=="customer");

  const [selSupId,  setSelSupId]  = useState(()=>{
    const presetId = DB.get("soa_open_supplier");
    if(typeof presetId==="string" && presetId){
      DB.set("soa_open_supplier","");
      return presetId;
    }
    return "";
  });
  const [search,    setSearch]    = useState("");
  const [fromDate,  setFromDate]  = useState("");
  const [toDate,    setToDate]    = useState("");
  const [txSearch,  setTxSearch]  = useState("");
  const [viewBill,  setViewBill]  = useBackState(null);
  const [viewReturn,setViewReturn]= useBackState(null);
  const [addNoteOpen, setAddNoteOpen] = useState(false);
  const [typeChip, setTypeChip] = useState("all");
  const [tick, setTick] = useState(0);

  const selSup = suppliers.find(s => s.id === selSupId) || null;


  const allEntries = selSup ? buildSupplierLedger(selSup.id) : [];

  // "Both" (linked) party — pull in the linked Customer's ledger too, so this SOA
  // screen shows everything (Purchase Bill/Payment + Sale Bill/Payment) in one place.
  // Balances/summary below still come from allEntries only (native supplier side) —
  // the two ledgers are shown together for visibility, never merged into one number.
  const linkedCust = selSup?.linkedCustomerId
    ? (DB.get("customers")||[]).find(c=>c.id===selSup.linkedCustomerId) : null;
  const linkedEntries = linkedCust ? buildCustomerLedger(linkedCust.id) : [];
  const combinedEntries = linkedCust
    ? (() => {
        const merged = [...allEntries, ...linkedEntries].sort((a,b)=>{
          const d=a.date.localeCompare(b.date);
          if(d!==0) return d;
          return (a.createdAt||"").localeCompare(b.createdAt||"");
        });
        // Recompute a single unified running balance across the merged timeline —
        // each side's own runBal (from buildCustomerLedger/buildSupplierLedger) was
        // computed independently before merging, so it does NOT reflect a true
        // combined running total. Both ledgers' (debit−credit) point the same
        // direction (receivable-positive) so a plain running sum here is correct.
        let run = 0;
        return merged.map(e => { run += (e.debit - e.credit); return {...e, runBal: run}; });
      })()
    : allEntries;

  const soaO = soaOpts();
  const filtered   = combinedEntries.filter(e=>{
    const matchDate  =(!fromDate||e.date>=fromDate)&&(!toDate||e.date<=toDate);
    const matchSearch=soaSearchMatch(e, txSearch);
    const matchType = !soaO.chips || typeChip==="all" || soaTypeOf(e)===typeChip;
    return matchDate&&matchSearch&&matchType;
  });

  // Newest transactions first for display — running balances above were
  // computed oldest→newest (required for correctness), we only reverse
  // the order they're rendered in.
  const shownAsc = soaO.merge ? soaMergeRows(filtered) : filtered;
  const displayRows = [...shownAsc].reverse();
  const bfRow = (soaO.opening && fromDate && typeChip==="all" && !txSearch)
    ? (()=>{ const prev=combinedEntries.filter(e=>e.date<fromDate); return prev.length?{runBal:prev[prev.length-1].runBal}:null; })() : null;

  // Summary calculations — computed from combinedEntries so a "Both"-linked party shows
  // the EXACT same Opening/Debit/Credit totals whether viewed from Supplier SOA or
  // Customer SOA (both build the same merged entry set — see combinedEntries above).
  // Closing Balance for a linked party uses the SAME formula as Customer SOA's combined
  // view (calcSOABalance − calcSupSOABalance, "customer owes us" positive convention) —
  // so the figure matches exactly on both screens, not just the transaction list.
  // (debit−credit) now points the same direction on both ledgers — Supplier's debit/credit
  // recording was flipped so no sign correction is needed when combining the two anymore.
  const openingBal  = combinedEntries.filter(e=>e.type==="Opening Balance")
    .reduce((s,e)=>s+(e.debit-e.credit),0);
  const totalDebit  = combinedEntries.reduce((s,e)=>s+(e.type!=="Opening Balance"?e.debit :0),0);
  const totalCredit = combinedEntries.reduce((s,e)=>s+(e.type!=="Opening Balance"?e.credit:0),0);
  const closingBal  = selSup
    ? (linkedCust ? calcSOABalance(linkedCust.id) - calcSupSOABalance(selSup.id) : calcSupSOABalance(selSup.id))
    : 0;


  const supFiltered = suppliers.filter(s=>
    s.name?.toLowerCase().includes(search.toLowerCase())||s.phone?.includes(search)
  );

  const handlePrint=()=>{
    // buildSOAReceiptHTML flips a supplier closing balance ONCE (it expects the pure-supplier
    // "we owe them = positive" value). A linked / Both party's closingBal is already in the
    // "customer owes us = positive" convention (same as the on-screen KPI), so pre-flip it
    // here — otherwise the printed Closing Balance came out with the opposite sign.
    openPrintWindow(
      buildSOAReceiptHTML("supplier", selSup, shownAsc, linkedCust ? -closingBal : closingBal, cur, fromDate, toDate),
      "a4"
    );
  };

  return(
    <div className="mod num-font">
      {/* Header + search */}
      <div style={SOA_CARD}>
      <div style={{display:"flex",alignItems:"flex-start",justifyContent:"space-between",gap:12}}>
        <div>
          <div style={{fontSize:16.5,fontWeight:700,color:"var(--as-text)"}}>Statement of Account</div>
          {selSup && (
            <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:3}}>
              <span style={{fontWeight:600,color:"var(--as-text)"}}>{selSup.name}</span>
              {selSup.phone && ` · ${selSup.phone}`}
              {selSup.area && ` · ${selSup.area}`}
              {selSup.address && ` · ${selSup.address}`}
            </div>
          )}
        </div>
        <div style={{display:"flex",gap:8,alignItems:"flex-start"}}>
          <button onClick={()=>setAddNoteOpen(true)}
            style={{height:34,padding:"0 14px",border:"1px solid var(--as-border)",borderRadius:6,
              background:"#fff",color:"var(--as-text)",fontSize:13,fontWeight:600,cursor:"pointer",
              display:"flex",alignItems:"center",gap:6}}>
            <SquarePen size={13}/> Add Note
          </button>
        <div style={{position:"relative"}}>
          <input value={search} onChange={e=>setSearch(e.target.value)}
            placeholder="Search supplier…"
            style={{height:34,border:"1px solid var(--as-border)",borderRadius:6,
              padding:"0 9px",fontSize:13,color:"var(--as-text)",background:"#fff",width:220}}
            onFocus={e=>e.target.style.borderColor="#1769e0"}
            onBlur={e=>e.target.style.borderColor="#E5E7EB"}/>
          {search&&supFiltered.length>0&&(
            <div style={{position:"absolute",top:38,right:0,width:240,background:"#fff",
              border:"1px solid var(--as-border)",borderRadius:8,zIndex:500,
              maxHeight:200,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,0.12)"}}>
              {supFiltered.map(s=>(
                <div key={s.id} onClick={()=>{setSelSupId(s.id);setSearch("");}}
                  style={{padding:"8px 12px",cursor:"pointer",fontSize:13,borderBottom:`1px solid ${C.slate[50]}`}}
                  onMouseEnter={e=>e.currentTarget.style.background="#F8FAFC"}
                  onMouseLeave={e=>e.currentTarget.style.background=""}>
                  <div style={{fontWeight:500,color:"var(--as-text)"}}><PName p={s}/></div>
                  <div style={{fontSize:12.5,color:"var(--as-text-3)"}}>{s.phone}</div>
                </div>
              ))}
            </div>
          )}
        </div>
        </div>
      </div>
      {selSup&&<PanelKpiStrip plain kpis={[{label:"Total Debit",value:`${cur} ${fmtAmt(totalDebit)}`,color:"#00A09D"},
          {label:"Total Credit",value:`${cur} ${fmtAmt(totalCredit)}`,color:"#E05252"},
          {label:"Closing Balance",value:`${(linkedCust ? closingBal<0 : closingBal>0) ? "-" : ""}${cur} ${fmtAmt(Math.abs(closingBal))}`,color:linkedCust?(closingBal<0?"#E05252":closingBal===0?"#00A09D":"#1F2937"):(closingBal>0?"#E05252":"#00A09D")}]}/>}
      {selSup&&<SoaPanelBody kind="supplier" party={selSup} cur={cur} o={soaO} rows={shownAsc} entries={allEntries} navigate={navigate}
        f={{fromDate,setFromDate,toDate,setToDate,txSearch,setTxSearch,typeChip,setTypeChip,
            onClear:()=>{setFromDate("");setToDate("");setTxSearch("");setTypeChip("all");}, onPrint:handlePrint}}/>}
      </div>

      {!selSup ? (
        <Empty msg="Select a supplier to view their statement."/>
      ):(
        <>
          {soaO.sticky&&<SoaStickyCss/>}
          <div style={{fontSize:13,color:"var(--as-text-3)",marginBottom:10}}>
            {filtered.length} transactions
            {(fromDate||toDate)&&` · ${fmtDate(fromDate||"—")} — ${fmtDate(toDate||"—")}`}
          </div>

          {/* Ledger Table */}
          {filtered.length===0
            ?<Empty msg="No transactions found for this period."/>
            :<div style={{border:`1px solid ${C.slate[200]}`,borderRadius:8,overflow:soaO.sticky?"clip":"hidden",
              boxShadow:"0 1px 2px rgba(0,0,0,0.04)"}}>
              <table className={soaO.sticky?"soa-sticky":undefined} style={{width:"100%",borderCollapse:"collapse",fontSize:14}}>
                <thead>
                  <tr style={{background:C.slate[50]}}>
                    {["Date","Type / Ref","Note","Debit (+)","Credit (-)","Balance"].map((h,i)=>(
                      <th key={i} style={{padding:"10px 12px",textAlign:i>=3?"right":"left",
                        fontWeight:600,color:"var(--as-text-2)",fontSize:13,
                        borderBottom:`1px solid ${C.slate[200]}`,
                        whiteSpace:"nowrap"}}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {displayRows.map((e,i)=>{
                    const rowBg = e.type==="Opening Balance"?C.slate[50]:(i%2===0?"#fff":"#F9FAFB");
                    return (
                    <tr key={e.id}
                      style={{borderBottom:`1px solid ${C.slate[50]}`,
                        background:rowBg}}
                      onMouseEnter={ev=>ev.currentTarget.style.background="#eef2ff"}
                      onMouseLeave={ev=>ev.currentTarget.style.background=rowBg}>

                      <td style={{padding:"10px 12px",fontSize:13,color:"var(--as-text-2)",whiteSpace:"nowrap",fontFamily:"'Inter',system-ui,sans-serif"}}>{<SoaDateCell e={e}/>}</td>

                      {/* Type / Ref — clickable if has a bill/return, from either side (Both-linked) */}
                      <td style={{padding:"10px 12px"}}>
                        <div style={{display:"flex",flexDirection:"column",gap:2}}>
                          <span style={{fontSize:14,fontWeight:600,color:"var(--as-text)"}}>{e.type}</span>
                          {e.ref&&e.ref!=="OPEN"&&(
                            <div style={{display:"flex",alignItems:"center",gap:8}}>
                            <span
                              onClick={()=>{
                                if(e.sourceType==="purchase"||e.sourceType==="pur_payment"){
                                  const bill=(DB.get("bills")||[]).find(b=>b.id===e.sourceId);
                                  if(bill) setViewBill(bill);
                                }
                                if(e.sourceType==="sale"||e.sourceType==="payment"){
                                  const bill=(DB.get("bills")||[]).find(b=>b.id===e.sourceId);
                                  if(bill) setViewBill(bill);
                                }
                                if(e.sourceType==="pur_return"){
                                  const ret=(DB.get("purchase_returns")||[]).find(r=>r.id===e.sourceId);
                                  if(ret) setViewReturn(ret);
                                }
                                if(e.sourceType==="return"){
                                  const ret=(DB.get("sale_returns")||[]).find(r=>r.id===e.sourceId);
                                  if(ret) setViewReturn(ret);
                                }
                              }}
                              style={{
                                fontSize:13,
                                fontFamily:"'Inter',system-ui,sans-serif",
                                color:["purchase","pur_payment","pur_return","sale","payment","return"].includes(e.sourceType)
                                  ?C.indigo[600]:C.slate[400],
                                cursor:["purchase","pur_payment","pur_return","sale","payment","return"].includes(e.sourceType)
                                  ?"pointer":"default",
                                textDecoration:["purchase","pur_payment","pur_return","sale","payment","return"].includes(e.sourceType)
                                  ?"underline":"none",
                                textDecorationStyle:"dotted",textUnderlineOffset:3,
                              }}>#{e.ref}</span>
                            <SoaInvoicePrintIcon entry={e}/>
                            <SoaStamp e={e} o={soaO}/>
                            </div>
                          )}
                          <SoaRowExtras e={e} o={soaO} onChanged={()=>setTick(t=>t+1)}/>
                        </div>
                      </td>

                      <td style={{padding:"10px 12px",fontSize:13,color:"var(--as-text-2)",fontFamily:"'Inter',system-ui,sans-serif",
                        maxWidth:"62ch",whiteSpace:"pre",lineHeight:1.45}}>
                        {formatSoaNote(e)}
                      </td>

                      <td style={{padding:"10px 12px",textAlign:"right",fontVariantNumeric:"tabular-nums",fontFamily:"'Inter',system-ui,sans-serif",
                        fontWeight:600,color:e.debit>0?C.green[600]:C.slate[300]}}>
                        {e.debit>0?`${cur} ${fmtAmt(e.debit)}`:"—"}
                      </td>

                      <td style={{padding:"10px 12px",textAlign:"right",fontVariantNumeric:"tabular-nums",fontFamily:"'Inter',system-ui,sans-serif",
                        fontWeight:600,color:e.credit>0?C.red[600]:C.slate[300]}}>
                        {e.credit>0?`${cur} ${fmtAmt(e.credit)}`:"—"}
                      </td>

                      <td style={{padding:"10px 12px",textAlign:"right",fontVariantNumeric:"tabular-nums",fontFamily:"'Inter',system-ui,sans-serif",
                        fontWeight:700,
                        color:e.runBal<0?C.red[600]:e.runBal>0?C.green[600]:C.green[600]}}>
                        {e.runBal<0
                          ?<span style={{display:"inline-flex",alignItems:"center",gap:5}}>
                              -{cur} {fmtAmt(Math.abs(e.runBal))}
                              <span style={{fontSize:12,fontWeight:700,color:"#E05252",background:"#FFF0F0",
                                borderRadius:3,padding:"1px 5px"}}>PAY</span>
                            </span>
                          :e.runBal>0
                          ?<span style={{display:"inline-flex",alignItems:"center",gap:5}}>
                              {cur} {fmtAmt(e.runBal)}
                              <span style={{fontSize:12,fontWeight:700,color:"#00A09D",background:"#E6F6F6",
                                borderRadius:3,padding:"1px 5px"}}>REC</span>
                            </span>
                          :<span style={{color:C.green[600]}}>{cur} 0.00</span>}
                      </td>
                    </tr>
                    );
                  })}

                  {bfRow&&<SoaBfRow runBal={bfRow.runBal} fromDate={fromDate} cur={cur}/>}
                  {/* Closing Row */}
                  <tr className="soa-close" style={{background:"#f0fdfa",borderTop:`2px solid #99f6e4`}}>
                    <td colSpan={3} style={{padding:"10px 12px",fontSize:14,fontWeight:700,color:"var(--as-text)"}}>
                      Closing Balance
                    </td>
                    <td style={{padding:"10px 12px",textAlign:"right",fontSize:14,fontWeight:700,color:C.green[600],fontFamily:"'Inter',system-ui,sans-serif"}}>
                      {cur} {fmtAmt(filtered.reduce((s,e)=>s+e.debit,0))}
                    </td>
                    <td style={{padding:"10px 12px",textAlign:"right",fontSize:14,fontWeight:700,color:C.red[600],fontFamily:"'Inter',system-ui,sans-serif"}}>
                      {cur} {fmtAmt(filtered.reduce((s,e)=>s+e.credit,0))}
                    </td>
                    <td style={{padding:"10px 12px",textAlign:"right",fontSize:16,fontWeight:700,fontFamily:"'Inter',system-ui,sans-serif",
                      color: linkedCust
                        ? (closingBal<0?C.red[600]:closingBal>0?C.green[600]:C.green[600])
                        : (closingBal>0?C.red[600]:closingBal<0?C.green[600]:C.green[600])}}>
                      {linkedCust
                        ? (closingBal<0?`-${cur} ${fmtAmt(Math.abs(closingBal))} Payable`
                            :closingBal>0?`${cur} ${fmtAmt(closingBal)} Receivable`
                            :`${cur} 0.00 Settled`)
                        : (closingBal>0?`-${cur} ${fmtAmt(closingBal)} Payable`
                            :closingBal<0?`${cur} ${fmtAmt(Math.abs(closingBal))} Receivable`
                            :`${cur} 0.00 Settled`)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          }
        </>
      )}

      {/* Purchase Bill View Modal */}
      {/* Invoice opens as a popup (same as Daily Activities), not a full page */}
      {viewBill && <BillQuickViewModal bill={viewBill} cur={cur} onClose={()=>setViewBill(null)}/>}

      {/* Return View Modal — handles a Purchase Return OR a Sale Return (a "Both"-linked
          party's combined SOA can surface either type here), detected by which party-name
          field the return record actually has. */}
      {viewReturn&&(
        <Modal title={`${viewReturn.customerName?"Sale":"Purchase"} Return — ${viewReturn.refNo}`} onClose={()=>setViewReturn(null)} width={540}>
          <div style={{display:"flex",flexDirection:"column",gap:12}}>
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
              {[["Return Ref",viewReturn.refNo],
                ["Bill No",`#${String(viewReturn.billNo||"").padStart(4,"0")}`],
                [viewReturn.customerName?"Customer":"Supplier", viewReturn.customerName||viewReturn.supplierName||"—"],
                ["Date",fmtDate(viewReturn.date)]].map(([l,v])=>(
                <div key={l} style={{background:C.slate[50],borderRadius:6,padding:"8px 12px"}}>
                  <div style={{fontSize:12,color:"var(--as-text-3)",marginBottom:2}}>{l}</div>
                  <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{v}</div>
                </div>
              ))}
            </div>
            <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
              <thead><tr style={{background:C.slate[50]}}>
                {["Item","Rate","Return Qty","Return Price"].map(h=>(
                  <th key={h} style={{padding:"6px 10px",textAlign:h==="Item"?"left":"right",
                    fontWeight:500,color:"var(--as-text-2)",fontSize:12.5,
                    borderBottom:`1px solid ${C.slate[200]}`}}>{h}</th>
                ))}
              </tr></thead>
              <tbody>
                {(viewReturn.items||[]).map((it,i)=>(
                  <tr key={i} style={{borderBottom:`1px solid ${C.slate[100]}`}}>
                    <td style={{padding:"6px 10px",color:"var(--as-text)",fontWeight:500}}>{it.name}</td>
                    <td style={{padding:"6px 10px",textAlign:"right",color:"var(--as-text-2)"}}>{cur} {fmtAmt(it.rate)}</td>
                    <td style={{padding:"6px 10px",textAlign:"right",fontWeight:600}}>{it.returnQty}</td>
                    <td style={{padding:"6px 10px",textAlign:"right",color:C.indigo[600],fontWeight:600}}>{cur} {fmtAmt(it.returnPrice)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div style={{background:C.slate[50],borderRadius:8,padding:"10px 12px",display:"flex",flexDirection:"column",gap:5}}>
              {[["Sub Total",viewReturn.subTotal||0],["Discount",viewReturn.totalDisc||0],
                ["Net Refundable",viewReturn.netRefundable||0]].map(([l,v])=>(
                <div key={l} style={{display:"flex",justifyContent:"space-between"}}>
                  <span style={{fontSize:13,color:"var(--as-text-2)"}}>{l}</span>
                  <span style={{fontSize:13,fontWeight:l==="Net Refundable"?700:500,
                    color:l==="Net Refundable"?C.indigo[600]:C.slate[700]}}>{cur} {fmtAmt(v)}</span>
                </div>
              ))}
            </div>
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:8}}>
              {[["Cash Refund",viewReturn.cashRefund||0,C.green[600]],
                ["Bank Refund",viewReturn.bankRefund||0,C.blue[600]],
                ["SOA Adjusted",viewReturn.soaAdjust||0,C.indigo[600]]].map(([l,v,col])=>(
                <div key={l} style={{background:"#fff",border:`1px solid ${C.slate[200]}`,
                  borderRadius:6,padding:"8px 12px",textAlign:"center"}}>
                  <div style={{fontSize:12,color:"var(--as-text-3)",marginBottom:3}}>{l}</div>
                  <div style={{fontSize:14,fontWeight:700,color:col}}>{cur} {fmtAmt(v)}</div>
                </div>
              ))}
            </div>
          </div>
        </Modal>
      )}

      {addNoteOpen && (
        <AddNoteModal partyType="supplier" parties={suppliers}
          onClose={()=>setAddNoteOpen(false)}
          onSaved={(partyId)=>setSelSupId(partyId)}/>
      )}
    </div>
  );
}
