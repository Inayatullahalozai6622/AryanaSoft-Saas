// AryanaSoft: module "purchase-return" (auto-split from the original single file; code unchanged)

import { createPurchaseReturn, paidLines, returnAmount, updatePurchaseReturn, useReturnVersion } from "../lib/returnApi.ts";
import { afterSave } from "../lib/sync.ts"; import { useSaving } from "./save-gate.jsx";
import { RotateCcw, SquarePen } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { qtyNum, r2 } from "./bill-common.jsx";
import { navPreset, presetTab } from "./dashboard.jsx";
import { SoaDate, genId, soaDateAllowed, soaDateErr, soaLogAdd, todayS } from "./dates-entries.jsx";
import { DB, dbTxn } from "./db.jsx";
import { fmtAmt, fmtDate } from "./format-utils.jsx";
import { SUP_RETURN_REASONS, costTxBegin, costTxEnd, fifoNum, fifoState, recomputeItemCost, stockMovement } from "./inventory-core.jsx";
import { C } from "./layout.jsx";
import { calcSupplierDisplayBalance } from "./ledger.jsx";
import { printReturn } from "./print.jsx";
import { ReturnHistoryPanel, ReturnSearchPanel, nextRetNo, retOpts } from "./sale-return.jsx";
import { useBackState } from "./shell-widgets.jsx";
import { discountEntrySync, playConfirmSound } from "./sounds-discounts.jsx";
import { Msg, useMsg } from "./toast.jsx";

// ══════════════════════════════════════════════════════════════
// PURCHASE RETURN MODULE
// ══════════════════════════════════════════════════════════════
export function PurchaseReturnModule() {
  const cur      = DB.getObj("company").currency ?? "Rs.";
  const allBanks = DB.get("banks")||[];
  const [tab, setTab] = useBackState(()=>presetTab("new"));
  const [editRet, setEditRet] = useState(null);

  const tabSt = active => ({
    padding:"8px 20px", border:"none", cursor:"pointer",
    fontSize:14, fontWeight:600, borderRadius:"8px 8px 0 0",
    background: active ? "#1769e0" : "transparent",
    color: active ? "#fff" : C.slate[500],
    transition:"all 0.2s",
  });

  return (
    <div className="mod">
      <div style={{display:"flex",gap:4,borderBottom:`2px solid ${C.slate[200]}`,marginBottom:16}}>
        <button style={tabSt(tab==="new")}     onClick={()=>{setTab("new");setEditRet(null);}}>Purchase Return</button>
        <button style={tabSt(tab==="history")} onClick={()=>setTab("history")}>Purchase Return History</button>
      </div>

      {tab==="history"
        ? (editRet
            ? <PurchaseReturnForm cur={cur} allBanks={allBanks} prefillRet={editRet}
                onSaved={()=>setEditRet(null)} onHistory={()=>setEditRet(null)}/>
            : <ReturnHistoryPanel kind="purchase" cur={cur} onNew={()=>setTab("new")} onEdit={setEditRet}/>)
        : <PurchaseReturnForm cur={cur} allBanks={allBanks}
            onHistory={()=>setTab("history")}/>
      }
    </div>
  );
}


// ── Purchase Return Form (new entry) ──────────────────────────
function PurchaseReturnForm({cur, allBanks, onHistory, prefillRet, onSaved}) {
  const [invoiceSearch, setInvoiceSearch] = useState(prefillRet?String(prefillRet.billNo||""):"");
  const [soaDate, setSoaDate] = useState(prefillRet?.soaDate||"");
  const [bill, setBill]     = useState(null);
  const [errMsg,setErrMsg,errTick]=useMsg();
  const busyRef=useRef(false);
  const reqRef=useRef(null);
  const [editReason,setEditReason]=useState("");
  const openVersion=useReturnVersion(prefillRet);
  const saving=useSaving();
  const retPo=retOpts();
  const [printA4,setPrintA4]=useState(()=>retPo.printA4);

  const [returnQtys, setReturnQtys] = useState({});
  const [rawQ, setRawQ] = useState({});      // what the user is typing right now (so "0." and "0.5" can be typed)
  const [dmgQtys,  setDmgQtys]  = useState({});
  const [reason,   setReason]   = useState("");
  const [note,     setNote]     = useState("");
  const [discRs,  setDiscRs]  = useState("");
  const [discPct, setDiscPct] = useState("");
  const [cashRefund,  setCashRefund]  = useState("");
  const [bankRefund,  setBankRefund]  = useState("");
  const [selBankId,   setSelBankId]   = useState(allBanks[0]?.id||"");

  // Net rate = what this lot really cost (bill discount already spread in), so the refund matches the stock leaving
  const netRateOf = it => { if(bill?.serverPurchase) return it.rate||0; const l=fifoState(it.itemId).byId["P|"+(bill?.id)]; return (l?.origCost ?? l?.cost) ?? (it.rate||it.cp||0); };  // supplier refund = what the bill really cost, even after avg costing re-priced the lot

  const getAlreadyReturned = (billId, itemId) => {
    const rets = DB.get("purchase_returns")||[];
    return rets
      .filter(r => r.billId===billId && r.id!==(prefillRet?.id))
      .reduce((s,r)=>{
        const it=(r.items||[]).find(i=>i.itemId===itemId);
        return s+(it?it.returnQty:0);
      },0);
  };

  const extractNum = s => {
    const m = String(s).match(/(\d+)\s*$/);
    return m ? parseInt(m[1],10) : NaN;
  };

  const handleSearchRef = useRef(null);
  const handleSearch = (override) => {
    setErrMsg(""); setBill(null); setReturnQtys({}); setDmgQtys({});
    const q = String(typeof override==="string"?override:invoiceSearch).trim().toUpperCase();
    if(!q){setErrMsg("Enter the bill number.");return;}
    const bills = DB.get("bills")||[];
    const qNum = extractNum(q);
    const found = bills.find(b=>
      b.type==="purchase"&&(
        String(b.no).toUpperCase()===q||
        (!isNaN(qNum) && extractNum(b.no)===qNum)
      )
    );
    if(!found){setErrMsg("Purchase Bill not found.");return;}
    const init={};
    (found.items||[]).forEach(it=>{
      init[it.itemId] = prefillRet
        ? ((prefillRet.items||[]).find(i=>i.itemId===it.itemId)?.returnQty||0)
        : 0;
    });
    setReturnQtys(init);
    const initD={};
    (found.items||[]).forEach(it=>{ initD[it.itemId]=prefillRet?((prefillRet.items||[]).find(i=>i.itemId===it.itemId)?.dmgQty||0):0; });
    const pre=navPreset();                       // opened from the Damaged Stock screen: pre-fill the damaged quantity
    if(!prefillRet && pre?.prDmg && pre.prBill===found.no){ init[pre.prItem]=pre.prDmg; initD[pre.prItem]=pre.prDmg; }
    setReturnQtys(init); setDmgQtys(initD);
    setBill(found);
    if(prefillRet){
      setReason(prefillRet.reason||""); setNote(prefillRet.note||"");
      setDiscRs(String(prefillRet.discRs||""));
      setDiscPct(String(prefillRet.discPct||""));
      setCashRefund(String(prefillRet.cashRefund||""));
      setBankRefund(String(prefillRet.bankRefund||""));
      setSelBankId(prefillRet.bankId||allBanks[0]?.id||"");
    }
  };

  handleSearchRef.current = handleSearch;
  useEffect(()=>{
    const pre=navPreset();
    if(!prefillRet && pre?.prBill){ setInvoiceSearch(String(pre.prBill)); setReason("Damaged"); setTimeout(()=>handleSearchRef.current&&handleSearchRef.current(String(pre.prBill)),0); return; }
    if(prefillRet && invoiceSearch) handleSearch();
  },[]);

  if(!bill){
    return <ReturnSearchPanel kind="purchase" cur={cur} query={invoiceSearch} setQuery={setInvoiceSearch}
      onSearch={handleSearch} onPick={b=>{setInvoiceSearch(String(b.no));handleSearch(String(b.no));}}
      errMsg={errMsg} errTick={errTick} setErrMsg={setErrMsg}/>;
  }

  const srv        = !!bill.serverPurchase;
  const billItems  = srv ? paidLines(bill) : (bill.items||[]);
  const supplier    = (DB.get("suppliers")||[]).find(s=>s.id===bill.supplierId);
  const soaBal     = calcSupplierDisplayBalance(bill.supplierId);
  const alreadyMap = {};
  billItems.forEach(it=>{ alreadyMap[it.itemId]=getAlreadyReturned(bill.id,it.itemId); });

  // what returning q of this row is worth (server purchases: exactly what the server will ask from the supplier)
  const lineValue = (it,q)=>{
    if(!srv) return q*netRateOf(it);
    const doneAmount=(DB.get("purchase_returns")||[]).filter(x=>x.billId===bill.id && x.id!==prefillRet?.id)
      .reduce((a,x)=>a+(x.items||[]).filter(i=>i.itemId===it.itemId).reduce((b,i)=>b+(i.returnPrice||0),0),0);
    return returnAmount(it,q,alreadyMap[it.itemId]||0,doneAmount);
  };
  const subTotal    = r2(billItems.reduce((s,it)=>s+lineValue(it,returnQtys[it.itemId]||0),0));
  const discRsNum   = Math.max(0,Number(discRs)||0);
  const discPctNum  = Math.min(100,Math.max(0,Number(discPct)||0));
  const totalDisc   = Math.min(subTotal, discRsNum + subTotal*discPctNum/100);   // a deduction can never exceed the goods returned
  const netRef      = r2(Math.max(0,subTotal-r2(totalDisc)));
  const cashNum     = Number(cashRefund)||0;
  const bankNum     = Number(bankRefund)||0;
  const soaAdj      = netRef-cashNum-bankNum;
  const remBal      = soaBal-soaAdj;

  const setQty=(itemId,val,max)=>{
    let n=qtyNum(val);
    if(n<0)n=0; if(n>max)n=max;
    setReturnQtys(p=>({...p,[itemId]:n}));
    setDmgQtys(p=>({...p,[itemId]:Math.min(p[itemId]||0,n)}));
  };
  const setDmg=(itemId,val,max)=>{
    let n=qtyNum(val);
    if(n<0)n=0; if(n>max)n=max;
    setDmgQtys(p=>({...p,[itemId]:n}));
  };

  // a return of a server purchase is saved by the server only
  const serverSave=async()=>{
    if(busyRef.current) return;
    setErrMsg("");
    if(!Object.values(returnQtys).some(q=>q>0)){setErrMsg("Enter the return quantity for at least one item.");return;}
    if(bankNum>0&&!selBankId){setErrMsg("Please select a bank.");return;}
    if(r2(cashNum+bankNum)>netRef){setErrMsg("Cash + Bank cannot exceed the Net Refundable amount.");return;}
    { const se=soaDateErr(soaDate,"purchase",bill.supplierId,prefillRet?.date); if(se){setErrMsg(se);return;} }
    if(prefillRet){
      if(editReason.trim().length<3){setErrMsg("Write the reason for this change.");return;}
      if(!openVersion){setErrMsg("The server has not answered yet. Please try again.");return;}
    }
    const soa=soaDateAllowed()?soaDate:(prefillRet?.soaDate||"");
    const data={billId:bill.id,
      items:billItems.filter(it=>(returnQtys[it.itemId]||0)>0).map(it=>({itemId:it.itemId,qty:returnQtys[it.itemId],dmgQty:Math.min(returnQtys[it.itemId],dmgQtys[it.itemId]||0)})),
      discRs:r2(discRsNum),discPct:discPctNum,cashRefund:r2(cashNum),bankRefund:r2(bankNum),bankId:bankNum>0?selBankId:null,
      reason,note:note.trim(),...(soa?{soaDate:soa}:{})};
    busyRef.current=true;
    try{
      const key=JSON.stringify(data);
      if(!reqRef.current||reqRef.current.key!==key) reqRef.current={key,id:crypto.randomUUID()};
      const res=prefillRet ? await updatePurchaseReturn(prefillRet.id,openVersion,editReason.trim(),data)
                           : await createPurchaseReturn({...data,requestId:reqRef.current.id});
      if(!res.ok){ setErrMsg(res.error); return; }
      reqRef.current=null;
      playConfirmSound();
      if(printA4&&res.data.return) printReturn(res.data.return,"purchase");
      setInvoiceSearch(""); setBill(null); setReturnQtys({}); setDmgQtys({}); setRawQ({}); setReason(""); setNote("");
      setDiscRs("");setDiscPct("");setCashRefund("");setBankRefund("");
      if(prefillRet&&onSaved) onSaved();
    }
    catch(e){ setErrMsg("Could not save — nothing was changed. "+(e&&e.message||e)); }
    finally{ busyRef.current=false; }
  };
  const handleFinalize=()=>{ if(bill.serverPurchase){ serverSave(); return; } try{ dbTxn(()=>handleFinalizeRaw()); }catch(e){ setErrMsg("Could not save — nothing was changed. "+(e&&e.message||e)); } };
  const handleFinalizeRaw=()=>{
    setErrMsg("");
    if(!Object.values(returnQtys).some(q=>q>0)){setErrMsg("Enter the return quantity for at least one item.");return;}
    if(bankNum>0&&!selBankId){setErrMsg("Please select a bank.");return;}
    if(cashNum+bankNum>netRef){setErrMsg("Cash + Bank cannot exceed the Net Refundable amount.");return;}
    if(busyRef.current) return;
    busyRef.current=true; setTimeout(()=>{ busyRef.current=false; },700);
    for(const it of billItems){
      const q=returnQtys[it.itemId]||0; if(q<=0) continue;
      const lot=fifoState(it.itemId).byId["P|"+bill.id];
      const own=(prefillRet?.items||[]).find(x=>x.itemId===it.itemId);
      const ownB=fifoNum(own?.dmgQty)-fifoNum(own?.dmgDirect), ownG=fifoNum(own?.returnQty)-ownB;
      const dq=Math.min(q,dmgQtys[it.itemId]||0);
      const take=Math.min(dq,(lot?.dmgHeld ?? 0)+ownB);       // damaged qty beyond the bucket is returned straight from good stock
      const goodLeft=(lot?.remaining ?? 0)+ownG;
      if(q-take>goodLeft+1e-9){ setErrMsg(`"${it.name}" — only ${goodLeft} left in this purchase's stock lot (the rest was already sold).`);return; }
    }

    { const se=soaDateErr(soaDate,"purchase",bill.supplierId,prefillRet?.date); if(se){setErrMsg(se);return;} }
    const today=todayS();
    const __tx=costTxBegin();
    const retId  = prefillRet?prefillRet.id:genId();
    const refNo  = prefillRet?prefillRet.refNo:nextRetNo("purchase");
    const ref    = `purchase-return-${retId}`;
    const origDate = prefillRet?.date || today; // preserve the return's original date — editing must not shift it
    const origCreatedAt = prefillRet?.createdAt || new Date().toISOString(); // preserve original time too

    const retItems=billItems.filter(it=>(returnQtys[it.itemId]||0)>0).map(it=>{
      const q=returnQtys[it.itemId]||0, dq=Math.min(q,dmgQtys[it.itemId]||0);
      const lot=fifoState(it.itemId).byId["P|"+bill.id];
      const own=(prefillRet?.items||[]).find(x=>x.itemId===it.itemId);
      const take=Math.min(dq,(lot?.dmgHeld ?? 0)+fifoNum(own?.dmgQty)-fifoNum(own?.dmgDirect));
      return {itemId:it.itemId, name:it.name, rate:netRateOf(it),
        returnQty:q, dmgQty:dq, dmgDirect:dq-take,
        returnPrice:q*netRateOf(it)};
    });

    const retRecord={
      id:retId, refNo, billId:bill.id, billNo:bill.no,
      supplierId:bill.supplierId, supplierName:bill.supplierName,
      items:retItems, subTotal, discRs:discRsNum, discPct:discPctNum,
      totalDisc, netRefundable:netRef,
      cashRefund:cashNum, bankRefund:bankNum,
      bankId:bankNum>0?selBankId:null,
      soaAdjust:soaAdj,
      reason:reason, note:note.trim(),
      date:origDate, createdAt:origCreatedAt,
      ...(soaDateAllowed()?(soaDate?{soaDate}:{}):(prefillRet?.soaDate?{soaDate:prefillRet.soaDate}:{})),
      ...(prefillRet&&prefillRet.createdBy?{createdBy:prefillRet.createdBy}:{}),
      ...(prefillRet?{editLog:soaLogAdd(prefillRet,{soaDate:soaDateAllowed()?soaDate:(prefillRet.soaDate||"")})}:{}),
      updatedAt:prefillRet?new Date().toISOString():undefined,
    };

    const rets=DB.get("purchase_returns")||[];
    if(prefillRet){
      const idx=rets.findIndex(r=>r.id===prefillRet.id);
      if(idx!==-1) rets[idx]=retRecord; else rets.push(retRecord);
    } else {
      rets.push(retRecord);
    }
    DB.set("purchase_returns",rets);

    // Sync the linked "Purchase Return Discount" P&L expense record (create/update/
    // remove). A discount here means we return goods worth `subTotal` (at cost —
    // already removed from Inventory Value below) but the supplier only credits us
    // `netRefundable` (less) — the difference is a real loss with nowhere else to
    // go, so it must hit P&L as a POSITIVE expense or the Financial Position's
    // Total Assets and Owner's Equity silently drift apart by that amount.
    discountEntrySync({sourceType:"pur_return_discount", sourceId:retId, title:"Purchase Return Deduction",
      amount:(totalDisc>0?totalDisc:0), date:origDate, createdAt:origCreatedAt,
      refNo, party:bill.supplierName||"Supplier", note:`Return of Bill #${bill.no}`});

    // Stock: undo old OUT if editing, then re-apply OUT
    if(prefillRet){
      const allM=DB.get("stock_movements")||[];
      const oldRetMoves=allM.filter(m=>m.sourceId===retId&&m.type==="out");
      DB.set("stock_movements",allM.filter(m=>m.sourceId!==retId));
      const invNow=DB.get("inventory")||[];
      oldRetMoves.forEach(m=>{
        const i=invNow.findIndex(x=>x.id===m.itemId);
        if(i!==-1) invNow[i].stock=(invNow[i].stock||0)+m.qty; // undo OUT = add back
      });
      DB.set("inventory",invNow);
    }
    // Purchase Return → Stock OUT (returning goods to supplier)
    retItems.forEach(it=>{
      const gq=it.returnQty-(it.dmgQty-it.dmgDirect);   // the part taken from the damaged bucket does not touch sellable stock
      if(gq<=0) return;
      stockMovement({itemId:it.itemId,type:"out",qty:gq,
        source:"purchase_return",sourceId:retId,sourceNo:refNo,
        note:`Purchase Return #${refNo} — ${bill.supplierName}`,date:origDate,createdAt:origCreatedAt});
    });
    // Recompute cost fresh from full history — correct regardless of how many
    // times this return has been edited, or what else has happened to the item.
    { const ids=[...new Set(retItems.map(it=>it.itemId))]; ids.forEach(id=>recomputeItemCost(id));
      const cm=costTxEnd(__tx,ids); if(cm){ busyRef.current=false; setErrMsg(cm); return; } }

    // Cash/Bank IN — supplier refunds us (opposite of sale return)
    const detail=`${bill.supplierName} — Return #${refNo} (Bill #${bill.no})`;
    const allC=DB.get("cashbook")||[];
    const allB=DB.get("bank_transactions")||[];
    const keptC=allC.filter(e=>e.ref!==ref);
    const keptB=allB.filter(e=>e.ref!==ref);
    if(cashNum>0) keptC.push({id:genId(),type:"in",amount:cashNum,ref,date:origDate,
      transaction:"Purchase Return — Cash Refund",detail,note:`Return #${refNo}`,createdAt:origCreatedAt});
    if(bankNum>0&&selBankId) keptB.push({id:genId(),bankId:selBankId,type:"in",amount:bankNum,ref,date:origDate,
      transaction:"Purchase Return — Bank Refund",detail,note:`Return #${refNo}`,createdAt:origCreatedAt});
    DB.set("cashbook",keptC);
    DB.set("bank_transactions",keptB);

    // Bank balance: when editing, first undo what the old saved refund did, then apply the new one (otherwise an edit adds the refund twice)
    {
      const banksDB=DB.get("banks")||[];
      allB.filter(e=>e.ref===ref).forEach(e=>{ const oi=banksDB.findIndex(b=>b.id===e.bankId); if(oi!==-1) banksDB[oi].balance=r2((banksDB[oi].balance||0)+(e.type==="in"?-(e.amount||0):(e.amount||0))); });
      if(bankNum>0&&selBankId){
        const i=banksDB.findIndex(b=>b.id===selBankId);
        if(i!==-1) banksDB[i].balance=r2((banksDB[i].balance||0)+bankNum);
      }
      DB.set("banks",banksDB);
    }

    busyRef.current=true; setTimeout(()=>{ busyRef.current=false; },30000);
    afterSave(()=>{
      busyRef.current=false;
      if(printA4) printReturn(retRecord,"purchase");
      setInvoiceSearch("");
      playConfirmSound();
      setBill(null);
      setReturnQtys({}); setDmgQtys({}); setReason(""); setNote("");
      setDiscRs("");setDiscPct("");setCashRefund("");setBankRefund("");
      if(prefillRet&&onSaved) onSaved();
    });
  };

  const ro =(x={})=>({height:32,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 9px",
    fontSize:13,color:"var(--as-text-2)",background:C.slate[50],width:"100%",...x});
  // Return Qty + Deduction fields — amber highlight (these directly change the refund math)
  const ed =(x={})=>({height:36,border:`1.5px solid ${C.amber[400]||"#fbbf24"}`,borderRadius:6,padding:"0 10px",
    fontSize:14,color:"var(--as-text)",background:"#fff",width:"100%",...x});
  // Standard fields (Cash / Bank amount etc.) — normal app input style, no amber
  const std=(x={})=>({height:36,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",
    fontSize:14,color:"var(--as-text)",background:"#fff",width:"100%",...x});
  const lbl=(x={})=>({fontSize:13,fontWeight:500,color:"var(--as-text-2)",marginBottom:4,...x});
  const sectionLbl=(label)=>(
    <div style={{fontSize:12.5,fontWeight:600,color:"var(--as-text-3)",textTransform:"uppercase",
      letterSpacing:.6,marginBottom:12}}>{label}</div>
  );

  return(
    <div className="mod" style={{padding:"14px 20px 40px"}}>

      {/* Header */}
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:16}}>
        <span style={{fontSize:22,fontWeight:700,color:"var(--as-text)"}}>Purchase Return</span>
        <div style={{display:"flex",gap:8}}>
          <button onClick={()=>{setBill(null);setInvoiceSearch("");setErrMsg("");}}
            style={{display:"flex",alignItems:"center",gap:6,height:36,padding:"0 14px",
              borderRadius:8,border:`1px solid ${C.slate[200]}`,background:"#fff",
              color:"var(--as-text)",fontSize:13,fontWeight:600,cursor:"pointer"}}>
            <RotateCcw size={13}/> New Search
          </button>
          <button onClick={onHistory}
            style={{display:"flex",alignItems:"center",gap:6,height:36,padding:"0 14px",
              borderRadius:8,border:`1px solid ${C.slate[200]}`,background:"#fff",
              color:"var(--as-text)",fontSize:13,fontWeight:600,cursor:"pointer"}}>
            <RotateCcw size={13} style={{transform:"scaleX(-1)"}}/> History
          </button>
        </div>
      </div>

      {/* Search bar */}
      <div style={{display:"flex",gap:10,marginBottom:16}}>
        <input value={invoiceSearch} onChange={e=>setInvoiceSearch(e.target.value)}
          onKeyDown={e=>e.key==="Enter"&&handleSearch()}
          placeholder="Search by purchase bill number…"
          style={{flex:1,height:44,border:`1px solid ${C.slate[200]}`,borderRadius:8,
            padding:"0 14px",fontSize:14,color:"var(--as-text)",background:"#fff"}}/>
        <button onClick={handleSearch}
          style={{display:"flex",alignItems:"center",gap:7,height:44,padding:"0 22px",
            borderRadius:8,border:"none",background:"#1769e0",color:"#fff",
            fontSize:14,fontWeight:700,cursor:"pointer"}}>
          <SquarePen size={14}/> Search
        </button>
      </div>
      <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>

      {/* Bill info bar */}
      <div style={{background:C.slate[50],border:`1px solid ${C.slate[150]||C.slate[200]}`,
        borderRadius:8,padding:"14px 18px",marginBottom:0}}>
        <div style={{display:"grid",gridTemplateColumns:"repeat(5,1fr)",gap:12}}>
          {[
            ["Bill No",`#${String(bill.no)}`],
            ["Supplier",bill.supplierName||"—"],
            ["Phone",supplier?.phone||bill.phone||"—"],
            ["Address",supplier?.address||bill.address||"—"],
            ["Bill Date",fmtDate(bill.date)],
          ].map(([l,v])=>(
            <div key={l}>
              <div style={{fontSize:12,fontWeight:600,color:"var(--as-text-3)",textTransform:"uppercase",
                letterSpacing:.5,marginBottom:4}}>{l}</div>
              <div style={{fontSize:14,fontWeight:l==="Bill No"?700:600,color:"var(--as-text)",
                overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{v}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Items Table */}
      <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderTop:"none",overflow:"hidden",marginBottom:24}}>
        <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
          <thead>
            <tr style={{background:"#fff"}}>
              {["Item Name","Rate","Qty Received","Amount","Already Returned","Return Qty","Damaged","Return Price"].map((h,i)=>(
                <th key={h} style={{padding:"10px 12px",textAlign:i===0?"left":"right",
                  fontWeight:600,fontSize:12.5,color:"var(--as-text-3)",
                  textTransform:"uppercase",letterSpacing:.5,borderBottom:`1px solid ${C.slate[200]}`}}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {billItems.map((it,idx)=>{
              const rate=netRateOf(it);
              const alrRet=alreadyMap[it.itemId]||0;
              // FIFO: only what is still left in THIS purchase's lot can go back (the rest was already sold)
              const lotSt=fifoState(it.itemId).byId["P|"+bill.id];
              const lotLeft=lotSt?.remaining ?? 0, lotDmg=lotSt?.dmgHeld ?? 0;
              const ownRow=(prefillRet?.items||[]).find(x=>x.itemId===it.itemId);
              const ownPrev=(ownRow?.returnQty)||0;
              const maxQty=Math.max(0,Math.min(it.qty-alrRet, lotLeft+lotDmg+ownPrev));
              const soldOut=maxQty===0 && it.qty-alrRet>0;
              const rq=returnQtys[it.itemId]||0;
              return(
                <tr key={it.itemId} style={{borderBottom:`1px solid ${C.slate[100]}`}}>
                  <td style={{padding:"12px",fontWeight:600,color:"var(--as-text)"}}>{it.name}</td>
                  <td style={{padding:"12px",textAlign:"right",color:"var(--as-text-2)"}}>{cur} {fmtAmt(rate)}</td>
                  <td style={{padding:"12px",textAlign:"right",color:"var(--as-text-2)"}}>{it.qty}</td>
                  <td style={{padding:"12px",textAlign:"right",color:"var(--as-text-2)"}}>{cur} {fmtAmt(it.qty*rate)}</td>
                  <td style={{padding:"12px",textAlign:"right",color:alrRet>0?C.amber[600]:C.slate[300],fontWeight:alrRet>0?600:400}}>{alrRet>0?alrRet:"—"}</td>
                  <td style={{padding:"10px 12px",textAlign:"right"}}>
                    {maxQty===0
                      ?<span style={{fontSize:13,color:C.red[400],fontWeight:500}}>{soldOut?"Already sold — nothing left in this lot":"Fully Returned"}</span>
                      :<div style={{display:"flex",flexDirection:"column",alignItems:"flex-end",gap:2}}>
                        <input type="number" min={0} max={maxQty}
                          value={rawQ["q"+it.itemId]!==undefined?rawQ["q"+it.itemId]:(rq||"")} onChange={e=>{ const v=e.target.value; setRawQ(p=>({...p,["q"+it.itemId]:v})); setQty(it.itemId,v,maxQty); }}
                          onBlur={()=>setRawQ(p=>{ const n={...p}; delete n["q"+it.itemId]; return n; })}
                          style={{...ed(),width:88,textAlign:"right"}}/>
                        <span style={{fontSize:12,color:"var(--as-text-3)"}}>{maxQty<it.qty-alrRet?`${maxQty} left in lot / ${it.qty}`:`/ ${it.qty}`}</span>
                      </div>
                    }
                  </td>
                  <td style={{padding:"10px 12px",textAlign:"right"}}>
                    <input type="number" min={0} max={rq} disabled={rq===0}
                      value={rawQ["d"+it.itemId]!==undefined?rawQ["d"+it.itemId]:((dmgQtys[it.itemId]||0)||"")} onChange={e=>{ const v=e.target.value; setRawQ(p=>({...p,["d"+it.itemId]:v})); setDmg(it.itemId,v,rq); }}
                      onBlur={()=>setRawQ(p=>{ const n={...p}; delete n["d"+it.itemId]; return n; })}
                      style={{...ed(),width:72,textAlign:"right",...(rq===0?{opacity:.45}:{})}}/>
                  </td>
                  <td style={{padding:"12px",textAlign:"right",
                    color:rq>0?C.indigo[600]:C.slate[300],fontWeight:rq>0?700:400}}>
                    {rq>0?`${cur} ${fmtAmt(lineValue(it,rq))}`:`${cur} 0`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {/* Original Bill Summary */}
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",
          padding:"11px 16px",borderTop:`1px solid ${C.slate[100]}`,background:"#fff"}}>
          <span style={{fontSize:13,fontWeight:600,color:"var(--as-text-2)"}}>Original Bill Summary</span>
          <div style={{display:"flex",gap:22,fontSize:13,color:"var(--as-text-2)"}}>
            <span>Discount: <strong style={{color:"var(--as-text)"}}>{cur} {fmtAmt(bill.discAmt||0)}</strong></span>
            <span>Paid: <strong style={{color:"var(--as-text)"}}>{cur} {fmtAmt(bill.netPaid||0)}</strong></span>
            <span>Total Bill: <strong style={{color:"var(--as-text)"}}>{cur} {fmtAmt(bill.netTotal||0)}</strong></span>
          </div>
        </div>
      </div>

      {/* Bottom section — full-width white card; form content right-aligned at 50% */}
      <div style={{width:"100%",background:"#fff",border:`1px solid ${C.slate[200]}`,
        borderRadius:8,padding:"24px 28px"}}>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:28}}>
          <div>
            <div style={lbl()}>Reason</div>
            <select value={reason} onChange={e=>setReason(e.target.value)}
              style={{width:"100%",height:36,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:14,color:"var(--as-text)",background:"#fff",marginBottom:14}}>
              <option value="">—</option>
              {SUP_RETURN_REASONS.map(r=><option key={r} value={r}>{r}</option>)}
            </select>
            {prefillRet&&bill.serverPurchase&&(<>
              <div style={lbl()}>Reason for this change (required)</div>
              <input value={editReason} onChange={e=>setEditReason(e.target.value)} maxLength={120}
                style={{width:"100%",height:32,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:13,marginBottom:10,color:"var(--as-text)"}}/>
            </>)}
            <div style={lbl()}>Comments</div>
            <textarea value={note} onChange={e=>setNote(e.target.value)} rows={3} maxLength={300}
              style={{width:"100%",border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"8px 10px",fontSize:13,
                color:"var(--as-text)",resize:"none",fontFamily:"'Inter',sans-serif"}}
              onFocus={e=>e.target.style.borderColor=C.indigo[500]}
              onBlur={e=>e.target.style.borderColor=C.slate[200]}/>
          </div>
          <div style={{width:"100%"}}>
          {sectionLbl("Deductions")}
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:14,marginBottom:14}}>
            <div>
              <div style={lbl()}>Deduct (Rs.)</div>
              <input type="number" min={0} value={discRs}
                onChange={e=>{setDiscRs(e.target.value);setDiscPct("");}}
                placeholder="0" style={ed()}/>
            </div>
            <div>
              <div style={lbl()}>Deduct (%)</div>
              <input type="number" min={0} max={100} value={discPct}
                onChange={e=>{setDiscPct(e.target.value);setDiscRs("");}}
                placeholder="0" style={ed()}/>
            </div>
          </div>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
            <span style={{fontSize:13,color:"var(--as-text-2)"}}>Sub Total:</span>
            <span style={{fontSize:14,fontWeight:600,color:"var(--as-text)"}}>{cur} {fmtAmt(subTotal)}</span>
          </div>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",
            paddingBottom:20,borderBottom:`1px solid ${C.slate[100]}`,marginBottom:20}}>
            <span style={{fontSize:14,fontWeight:700,color:"var(--as-text)"}}>Net Refundable:</span>
            <span style={{fontSize:19,fontWeight:800,color:C.indigo[600]}}>{cur} {fmtAmt(netRef)}</span>
          </div>

          {sectionLbl("Return Amount")}
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:14,marginBottom:8}}>
            <div>
              <div style={lbl()}>Received in Cash</div>
              <input type="number" min={0} value={cashRefund}
                onChange={e=>setCashRefund(e.target.value)}
                placeholder="0.00" style={std()}/>
            </div>
            <div>
              <div style={lbl()}>Received in Bank</div>
              <input type="number" min={0} value={bankRefund}
                onChange={e=>setBankRefund(e.target.value)}
                placeholder="0.00" style={std()}/>
            </div>
          </div>
          {bankNum>0&&(
            <div style={{marginBottom:20}}>
              <div style={lbl({color:C.indigo[600]})}>Select Bank</div>
              <select value={selBankId} onChange={e=>setSelBankId(e.target.value)}
                style={{width:"100%",height:34,border:`1px solid ${C.indigo[300]}`,borderRadius:6,
                  padding:"0 10px",fontSize:13,color:"var(--as-text)",background:"#fff"}}>
                {allBanks.filter(b=>b.status!=="inactive").map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
          )}

          {sectionLbl("Ledger Impact")}
          <div style={{display:"flex",gap:0,marginBottom:20,border:`1px solid ${C.slate[150]||C.slate[200]}`,
            borderRadius:8,overflow:"hidden"}}>
            <div style={{flex:1,padding:"10px 14px",borderRight:`1px solid ${C.slate[150]||C.slate[200]}`}}>
              <div style={lbl()}>Current Balance</div>
              <div style={{fontSize:14,fontWeight:700,color:soaBal>0?C.red[600]:C.green[600]}}>
                {soaBal>0?"Payable":"Receivable"} {cur} {fmtAmt(Math.abs(soaBal))}
              </div>
            </div>
            <div style={{flex:1,padding:"10px 14px"}}>
              <div style={lbl()}>New Balance</div>
              <div style={{fontSize:14,fontWeight:700,color:remBal>0?C.red[600]:C.green[600]}}>
                {remBal>0?"Payable":"Receivable"} {cur} {fmtAmt(Math.abs(remBal))}
              </div>
            </div>
          </div>

          <div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",marginBottom:10}}>
            <label style={{display:"flex",alignItems:"center",gap:8,fontSize:13,color:"var(--as-text)",cursor:"pointer",width:"fit-content"}}>
              <input data-pt="print-a4" type="radio" checked={printA4} onChange={()=>{}} onClick={()=>setPrintA4(v=>!v)}/> Print A4 on save
            </label>
            {soaDateAllowed()&&<><span aria-hidden="true" style={{color:C.slate[300],fontSize:16,lineHeight:1,margin:"0 2px"}}>|</span><SoaDate value={soaDate} onChange={setSoaDate} base={prefillRet?.date}/></>}
          </div>
          <button data-pt="submit" onClick={handleFinalize}
            style={{width:"100%",height:46,borderRadius:8,border:"none",cursor:"pointer",
              background:"#4F46E5",color:"#fff",fontSize:14,fontWeight:700}}>
            {saving?"Saving...":(prefillRet?"Update Return":"Finalize Return")}
          </button>
          <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>
          </div>
        </div>
      </div>
    </div>
  );
}
