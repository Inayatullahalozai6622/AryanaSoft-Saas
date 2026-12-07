// AryanaSoft: module "investment-withdrawal" (auto-split from the original single file; code unchanged)

import { ArrowDownCircle, ArrowUpCircle } from "lucide-react";
import { useState } from "react";
import { rangeFromFor } from "./dashboard.jsx";
import { bankEntry, cashbookEntry, genId, todayS } from "./dates-entries.jsx";
import { DB, dbTxn } from "./db.jsx";
import { DateTimeCell, fmtAmt, fmtDateTime, wrapText } from "./format-utils.jsx";
import { C } from "./layout.jsx";
import { buildReportHTML, openPrintWindow } from "./print.jsx";
import { DateChips, PremKpi, RowActionsMenu, useBackState } from "./shell-widgets.jsx";
import { Msg, useMsg } from "./toast.jsx";
import { AmountInWords, Empty, PrintBtn } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// OTHER MODULE — Hub for Investment / Withdrawal
// ══════════════════════════════════════════════════════════════
export function OtherModule({navigate}) {
  const cur = DB.getObj("company").currency ?? "Rs.";
  const investTotal = (DB.get("investments")||[]).reduce((s,i)=>s+(i.amount||0),0);
  const withdrawTotal = (DB.get("withdrawals")||[]).reduce((s,w)=>s+(w.amount||0),0);

  const cardSt = (color) => ({
    background:"#fff", border:`1.5px solid ${C.slate[200]}`, borderRadius:12,
    padding:"22px 20px", cursor:"pointer", transition:"all 0.15s",
    display:"flex", alignItems:"center", gap:16,
  });

  return(
    <div className="mod">
      <div style={{fontSize:14,fontWeight:600,color:"var(--as-text)",marginBottom:4}}>Other</div>
      <div style={{fontSize:13,color:"var(--as-text-3)",marginBottom:20}}>Owner investments & withdrawals</div>

      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:16,maxWidth:680}}>
        <div onClick={()=>navigate("investment")} style={cardSt(C.green[600])}
          onMouseEnter={e=>e.currentTarget.style.borderColor=C.green[400]}
          onMouseLeave={e=>e.currentTarget.style.borderColor=C.slate[200]}>
          <div style={{width:48,height:48,borderRadius:8,background:"#f0fdf4",
            display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}><ArrowDownCircle size={24} strokeWidth={1.8} style={{color:C.green[600]}}/></div>
          <div>
            <div style={{fontSize:14,fontWeight:700,color:"var(--as-text)"}}>Investment</div>
            <div style={{fontSize:13,color:"var(--as-text-3)",marginTop:2}}>Money brought into business</div>
            <div style={{fontSize:14,fontWeight:700,color:C.green[600],marginTop:6}}>
              {cur} {fmtAmt(investTotal)}
            </div>
          </div>
        </div>

        <div onClick={()=>navigate("withdrawal")} style={cardSt(C.red[600])}
          onMouseEnter={e=>e.currentTarget.style.borderColor=C.red[400]}
          onMouseLeave={e=>e.currentTarget.style.borderColor=C.slate[200]}>
          <div style={{width:48,height:48,borderRadius:8,background:"#fef2f2",
            display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}><ArrowUpCircle size={24} strokeWidth={1.8} style={{color:C.red[600]}}/></div>
          <div>
            <div style={{fontSize:14,fontWeight:700,color:"var(--as-text)"}}>Withdrawal</div>
            <div style={{fontSize:13,color:"var(--as-text-3)",marginTop:2}}>Money taken out by owner</div>
            <div style={{fontSize:14,fontWeight:700,color:C.red[600],marginTop:6}}>
              {cur} {fmtAmt(withdrawTotal)}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}


// ══════════════════════════════════════════════════════════════
// INVESTMENT MODULE
// ══════════════════════════════════════════════════════════════
export function InvestmentModule({navigate}) {
  const [tab, setTab] = useBackState("entry"); // "entry" | "list"
  const tabSt = active => ({
    padding:"8px 20px", border:"none", cursor:"pointer",
    fontSize:14, fontWeight:600, borderRadius:"8px 8px 0 0",
    background: active ? C.green[600] : "transparent",
    color: active ? "#fff" : C.slate[500],
    transition:"all 0.2s",
  });
  return(
    <div className="mod">
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:10}}>
        <button onClick={()=>navigate("other")}
          style={{border:"none",background:"transparent",color:"var(--as-text-3)",cursor:"pointer",fontSize:13}}>← Other</button>
      </div>
      <div style={{display:"flex",gap:4,borderBottom:`2px solid ${C.slate[200]}`,marginBottom:16}}>
        <button style={tabSt(tab==="entry")} onClick={()=>setTab("entry")}>Investment</button>
        <button style={tabSt(tab==="list")}  onClick={()=>setTab("list")}>Investment List</button>
      </div>
      {tab==="entry" && <MoneyEntryTab kind="investment" color={C.green[600]} cashType="in"/>}
      {tab==="list"  && <MoneyListTab  kind="investment" color={C.green[600]}/>}
    </div>
  );
}


// ══════════════════════════════════════════════════════════════
// WITHDRAWAL MODULE
// ══════════════════════════════════════════════════════════════
export function WithdrawalModule({navigate}) {
  const [tab, setTab] = useBackState("entry");
  const tabSt = active => ({
    padding:"8px 20px", border:"none", cursor:"pointer",
    fontSize:14, fontWeight:600, borderRadius:"8px 8px 0 0",
    background: active ? C.red[600] : "transparent",
    color: active ? "#fff" : C.slate[500],
    transition:"all 0.2s",
  });
  return(
    <div className="mod">
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:10}}>
        <button onClick={()=>navigate("other")}
          style={{border:"none",background:"transparent",color:"var(--as-text-3)",cursor:"pointer",fontSize:13}}>← Other</button>
      </div>
      <div style={{display:"flex",gap:4,borderBottom:`2px solid ${C.slate[200]}`,marginBottom:16}}>
        <button style={tabSt(tab==="entry")} onClick={()=>setTab("entry")}>Withdrawal</button>
        <button style={tabSt(tab==="list")}  onClick={()=>setTab("list")}>Withdrawal List</button>
      </div>
      {tab==="entry" && <MoneyEntryTab kind="withdrawal" color={C.red[600]} cashType="out"/>}
      {tab==="list"  && <MoneyListTab  kind="withdrawal" color={C.red[600]}/>}
    </div>
  );
}


// ── Shared Entry Tab (Investment IN / Withdrawal OUT) ─────────
function MoneyEntryTab({kind, color, cashType}) {
  // kind: "investment" | "withdrawal"
  // cashType: "in" (investment) | "out" (withdrawal)
  const dbKey   = kind==="investment" ? "investments" : "withdrawals";
  const txLabel = kind==="investment" ? "Owner Investment" : "Owner Withdrawal";
  const cur      = DB.getObj("company").currency ?? "Rs.";
  const allBanks = DB.get("banks")||[];

  const [title,    setTitle]    = useState(""); // FREE TEXT — not a dropdown
  const [note,     setNote]     = useState("");
  const [method,   setMethod]   = useState("cash");
  const [bankId,   setBankId]   = useState(allBanks[0]?.id||"");
  const [amount,   setAmount]   = useState("");
  const [errMsg,setErrMsg,errTick]=useMsg();
  const [editId,   setEditId]   = useState(null);
  const [list,     setList]     = useState(()=>DB.get(dbKey)||[]);
  const [confirmDelId, setConfirmDelId] = useState(null);

  const reload = ()=>setList([...DB.get(dbKey)||[]]);

  const resetForm = ()=>{
    setTitle(""); setNote(""); setMethod("cash"); setBankId(allBanks[0]?.id||"");
    setAmount(""); setErrMsg(""); setEditId(null);
  };

  const today = todayS();
  const todaysList = list.filter(e=>e.date===today);

  // all-or-nothing: if anything fails half-way, every change made by this save is rolled back
  const addEntry = ()=>{ try{ dbTxn(()=>addEntryRaw()); }catch(err){ setErrMsg("Could not save — nothing was changed. "+(err&&err.message||err)); } };
  const addEntryRaw = ()=>{
    const amt = parseFloat(amount)||0;
    if(!title.trim()){setErrMsg("Enter a title.");return;}
    if(amt<=0){setErrMsg("Enter a valid amount.");return;}
    if(method==="bank"&&!bankId){setErrMsg("Please select a bank.");return;}

    const todayD = todayS();
    const detail = title.trim();

    if(editId){
      const all = DB.get(dbKey)||[];
      const idx = all.findIndex(x=>x.id===editId);
      if(idx===-1){setErrMsg("Entry not found.");return;}
      const old = all[idx];

      const ref = `${kind}-${editId}`;
      const origDate = old.date || todayD; // preserve the entry's original date — editing must not shift it
      const origCreatedAt = old.createdAt || new Date().toISOString(); // preserve original time too
      const allCash=DB.get("cashbook")||[];
      const cashKept=allCash.filter(e=>e.ref!==ref);
      const allBankTx=DB.get("bank_transactions")||[];
      const oldBankE=allBankTx.filter(e=>e.ref===ref);
      const bankKept=allBankTx.filter(e=>e.ref!==ref);
      const banksDB=DB.get("banks")||[];
      oldBankE.forEach(e=>{
        const bi=banksDB.findIndex(b=>b.id===e.bankId);
        if(bi!==-1) banksDB[bi].balance=(banksDB[bi].balance||0)+(cashType==="in"?-e.amount:e.amount);
      });

      if(method==="cash"){
        cashKept.push({id:genId(),type:cashType,amount:amt,ref,date:origDate,
          transaction:txLabel,detail,note,createdAt:origCreatedAt});
        DB.set("cashbook",cashKept);
        DB.set("bank_transactions",bankKept);
        DB.set("banks",banksDB);
      } else {
        bankKept.push({id:genId(),bankId,type:cashType,amount:amt,ref,date:origDate,
          transaction:txLabel,detail,note,createdAt:origCreatedAt});
        const bi=banksDB.findIndex(b=>b.id===bankId);
        if(bi!==-1) banksDB[bi].balance=(banksDB[bi].balance||0)+(cashType==="in"?amt:-amt);
        DB.set("cashbook",cashKept);
        DB.set("bank_transactions",bankKept);
        DB.set("banks",banksDB);
      }

      all[idx]={...old,title:title.trim(),note:note.trim(),method,
        bankId:method==="bank"?bankId:null,
        bankName:method==="bank"?(allBanks.find(b=>b.id===bankId)?.name||""):null,
        amount:amt,updatedAt:new Date().toISOString()};
      DB.set(dbKey,all);
    } else {
      const id = genId();
      const ref = `${kind}-${id}`;
      const record = {
        id, title:title.trim(), note:note.trim(), method,
        bankId: method==="bank"?bankId:null,
        bankName: method==="bank"?(allBanks.find(b=>b.id===bankId)?.name||""):null,
        amount:amt, date:todayD, createdAt:new Date().toISOString(),
      };
      const all=DB.get(dbKey)||[]; all.push(record); DB.set(dbKey,all);

      if(method==="cash"){
        cashbookEntry({type:cashType,amount:amt,ref,date:todayD,transaction:txLabel,detail,note});
      } else {
        bankEntry({bankId,type:cashType,amount:amt,ref,date:todayD,transaction:txLabel,detail,note});
      }
    }

    resetForm();
    reload();
  };

  const startEdit = (e)=>{
    setEditId(e.id); setTitle(e.title); setNote(e.note||"");
    setMethod(e.method); setBankId(e.bankId||allBanks[0]?.id||"");
    setAmount(String(e.amount)); setErrMsg("");
  };

  // all-or-nothing: if anything fails half-way, every change made by this save is rolled back
  const deleteEntry = (e)=>{ try{ dbTxn(()=>deleteEntryRaw(e)); }catch(err){ setErrMsg("Could not save — nothing was changed. "+(err&&err.message||err)); } };
  const deleteEntryRaw = (e)=>{
    const ref = `${kind}-${e.id}`;
    const allCash=DB.get("cashbook")||[];
    DB.set("cashbook",allCash.filter(c=>c.ref!==ref));
    const allBankTx=DB.get("bank_transactions")||[];
    const oldBankE=allBankTx.filter(b=>b.ref===ref);
    DB.set("bank_transactions",allBankTx.filter(b=>b.ref!==ref));
    if(oldBankE.length){
      const banksDB=DB.get("banks")||[];
      oldBankE.forEach(be=>{
        const bi=banksDB.findIndex(b=>b.id===be.bankId);
        if(bi!==-1) banksDB[bi].balance=(banksDB[bi].balance||0)+(cashType==="in"?-be.amount:be.amount);
      });
      DB.set("banks",banksDB);
    }
    const all=(DB.get(dbKey)||[]).filter(x=>x.id!==e.id);
    DB.set(dbKey,all);
    setConfirmDelId(null);
    reload();
  };

  const sorted = [...todaysList].sort((a,b)=>(b.createdAt||b.date).localeCompare(a.createdAt||a.date));
  const total = todaysList.reduce((s,e)=>s+(e.amount||0),0);

  const fld=(x={})=>({height:34,border:`1px solid ${C.slate[200]}`,borderRadius:6,
    padding:"0 10px",fontSize:13,color:"var(--as-text)",background:"#fff",...x});

  return(
    <div>
      <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,
        padding:"14px 16px",marginBottom:16}}>
        <div style={{fontSize:14,fontWeight:700,color:"var(--as-text)",marginBottom:12}}>
          {editId?`Edit ${kind==="investment"?"Investment":"Withdrawal"}`:`Add ${kind==="investment"?"Investment":"Withdrawal"}`}
        </div>
        <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>
        <div style={{display:"grid",gridTemplateColumns:method==="bank"?"1.5fr 1.5fr 1fr 1fr 1fr auto":"1.5fr 1.5fr 1fr 1fr auto",gap:8,alignItems:"end"}}>
          <div>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Title</div>
            <input value={title} onChange={e=>setTitle(e.target.value)}
              placeholder={kind==="investment"?"e.g. Owner Capital Injection":"e.g. Owner Drawing"}
              style={fld({width:"100%"})}/>
          </div>
          <div>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Note</div>
            <input value={note} onChange={e=>setNote(e.target.value)}
              placeholder="Optional note" style={fld({width:"100%"})}/>
          </div>
          <div>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Payment Method</div>
            <select value={method} onChange={e=>setMethod(e.target.value)} style={fld({width:"100%"})}>
              <option value="cash">Cash</option>
              <option value="bank">Bank</option>
            </select>
          </div>
          {method==="bank"&&(
            <div>
              <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Select Bank</div>
              <select value={bankId} onChange={e=>setBankId(e.target.value)} style={fld({width:"100%"})}>
                <option value="">— Select —</option>
                {allBanks.filter(b=>b.status!=="inactive").map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
          )}
          <div>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Amount</div>
            <input type="number" min={0} value={amount} onChange={e=>setAmount(e.target.value)}
              placeholder="0.00" style={fld({width:"100%"})}/>
            <AmountInWords amount={amount} cur={cur}/>
          </div>
          <button onClick={addEntry}
            style={{height:34,padding:"0 18px",background:color,color:"#fff",
              border:"none",borderRadius:6,fontSize:13,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap"}}>
            {editId?"Update":"+ Add"}
          </button>
        </div>
        {editId&&(
          <div style={{marginTop:8}}>
            <button onClick={resetForm}
              style={{fontSize:13,color:"var(--as-text-2)",background:"transparent",border:"none",
                cursor:"pointer",textDecoration:"underline"}}>Cancel Edit</button>
          </div>
        )}
      </div>

      <div style={{display:"grid",gridTemplateColumns:"repeat(2,1fr)",gap:10,marginBottom:16}}>
        <PremKpi label={`Today's ${kind==="investment"?"Investment":"Withdrawal"}`} value={`${cur} ${fmtAmt(total)}`} valueColor={color}/>
        <PremKpi label="Entries Today" value={todaysList.length}/>
      </div>

      {sorted.length===0
        ? <Empty icon={kind==="investment"?<ArrowDownCircle size={32} strokeWidth={1.6} style={{color:C.slate[300],margin:"0 auto"}}/>:<ArrowUpCircle size={32} strokeWidth={1.6} style={{color:C.slate[300],margin:"0 auto"}}/>}
            msg={`No ${kind} recorded today. Check ${kind==="investment"?"Investment":"Withdrawal"} List for full history.`}/>
        : <div style={{border:`1px solid ${C.slate[200]}`,borderRadius:8,overflow:"hidden",
            boxShadow:"0 1px 2px rgba(0,0,0,0.04)"}}>
          <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
            <thead>
              <tr style={{background:C.slate[50]}}>
                {["#","Date & Time","Title","Note","Payment Method","Amount","Action"].map((h,i)=>(
                  <th key={h} style={{padding:"10px 12px",textAlign:i===1?"center":i===5?"right":i===6?"right":"left",
                    fontWeight:600,color:"var(--as-text-2)",fontSize:13,
                    borderBottom:`1px solid ${C.slate[200]}`}}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sorted.map((e,i)=>(
                <tr key={e.id} style={{borderBottom:`1px solid ${C.slate[50]}`,background:i%2===0?"#fff":"#F9FAFB"}}>
                  <td style={{padding:"10px 12px",color:"var(--as-text-3)",fontSize:13,fontFamily:"'Inter',system-ui,sans-serif"}}>{i+1}</td>
                  <td style={{padding:"10px 12px"}}>
                    <DateTimeCell date={e.date} createdAt={e.createdAt}/>
                  </td>
                  <td style={{padding:"10px 12px",fontWeight:600,color:"var(--as-text)"}}>{e.title}</td>
                  <td style={{padding:"10px 12px",fontSize:13,color:"var(--as-text-2)",fontFamily:"'Inter',system-ui,sans-serif",
                    whiteSpace:"pre-wrap",lineHeight:1.45,maxWidth:300}}>
                    {e.note ? wrapText(e.note,[40,40,40]).join("\n") : "—"}
                  </td>
                  <td style={{padding:"10px 12px",color:"var(--as-text-2)"}}>
                    {e.method==="bank"?(e.bankName||"Bank"):"Cash"}
                  </td>
                  <td style={{padding:"10px 12px",textAlign:"right",fontWeight:700,fontFamily:"'Inter',system-ui,sans-serif",color}}>
                    {cur} {fmtAmt(e.amount)}
                  </td>
                  <td style={{padding:"5px 12px",textAlign:"right",position:"relative"}}>
                    <RowActionsMenu entryDate={e.date} actions={[
                      {label:"Edit", onClick:()=>startEdit(e), bg:C.indigo[50], color:C.indigo[600]},
                      {label:"Delete", onClick:()=>setConfirmDelId(e.id), bg:"#fef2f2", color:C.red[600]},
                    ]}/>
                    {confirmDelId===e.id&&(
                      <div style={{position:"absolute",right:0,top:32,zIndex:300,
                        background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,
                        padding:"10px 12px",boxShadow:"0 8px 24px rgba(0,0,0,0.15)",width:190}}>
                        <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:8}}>
                          Delete "{e.title}"? This removes the transaction too.
                        </div>
                        <div style={{display:"flex",gap:6,justifyContent:"flex-end"}}>
                          <button onClick={()=>setConfirmDelId(null)}
                            style={{padding:"3px 10px",fontSize:13,borderRadius:6,border:`1px solid ${C.slate[200]}`,
                              background:"#fff",color:"var(--as-text-2)",cursor:"pointer"}}>Cancel</button>
                          <button onClick={()=>deleteEntry(e)}
                            style={{padding:"3px 10px",fontSize:13,borderRadius:6,border:"none",
                              background:C.red[600],color:"#fff",cursor:"pointer",fontWeight:600}}>Delete</button>
                        </div>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr style={{background:color+"10",borderTop:`2px solid ${color}33`}}>
                <td colSpan={5} style={{padding:"10px 12px",fontSize:13,fontWeight:700,color:"var(--as-text)"}}>
                  Total Today's {kind==="investment"?"Investment":"Withdrawal"}
                </td>
                <td style={{padding:"10px 12px",textAlign:"right",fontSize:14,fontWeight:700,
                  fontFamily:"'Inter',system-ui,sans-serif",color}}>
                  {cur} {fmtAmt(total)}
                </td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>
      }
    </div>
  );
}


// ── Shared List Tab (date filter + print) ─────────────────────
function MoneyListTab({kind, color}) {
  const dbKey = kind==="investment" ? "investments" : "withdrawals";
  const cur = DB.getObj("company").currency ?? "Rs.";
  const [fromDate, setFromDate] = useState(()=>rangeFromFor("month"));
  const [toDate,   setToDate]   = useState(todayS());
  const [applied,  setApplied]  = useState({from:todayS(),to:todayS()});

  const all = DB.get(dbKey)||[];

  const filtered = all.filter(e=>{
    return (!applied.from||e.date>=applied.from)&&(!applied.to||e.date<=applied.to);
  }).sort((a,b)=>(b.createdAt||b.date).localeCompare(a.createdAt||a.date));

  const total = filtered.reduce((s,e)=>s+(e.amount||0),0);

  const handlePrint = ()=>{
    const titleStr = kind==="investment"?"Investment List":"Withdrawal List";
    const rows = filtered.map((e,i)=>[
      i+1,
      fmtDateTime(e.date,e.createdAt),
      e.title,
      e.note||"—",
      e.method==="bank"?(e.bankName||"Bank"):"Cash",
      `${cur} ${fmtAmt(e.amount)}`,
    ]);
    openPrintWindow(buildReportHTML({
      title:titleStr,
      fromDate:applied.from, toDate:applied.to,
      columns:[{label:"#"},{label:"Date & Time"},{label:"Title"},{label:"Note"},
               {label:"Method"},{label:"Amount",align:"right"}],
      rows,
      totalRow:[{t:kind==="investment"?"Total Invested":"Total Withdrawn",b:true,span:5,al:"right"},
                {t:`${cur} ${fmtAmt(total)}`,b:true}],
    }), "a4");
  };


  const fld=(x={})=>({height:32,border:`1px solid ${C.slate[200]}`,borderRadius:6,
    padding:"0 10px",fontSize:13,color:"var(--as-text)",background:"#fff",...x});

  return(
    <div>
      <div style={{display:"flex",gap:8,marginBottom:14,alignItems:"flex-end",
        background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"10px 14px",flexWrap:"wrap"}}>
        <div style={{flex:1,minWidth:120}}>
          <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>From</div>
          <input type="date" value={fromDate} onChange={e=>setFromDate(e.target.value)} style={fld({width:"100%"})}/>
        </div>
        <div style={{flex:1,minWidth:120}}>
          <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>To</div>
          <input type="date" value={toDate} onChange={e=>setToDate(e.target.value)} style={fld({width:"100%"})}/>
        </div>
        <button onClick={()=>setApplied({from:fromDate,to:toDate})}
          style={{height:32,padding:"0 16px",background:color,color:"#fff",
            border:"none",borderRadius:6,fontSize:13,fontWeight:700,cursor:"pointer"}}>Apply</button>
        <DateChips from={applied.from} to={applied.to} color={color}
          onPick={(f,t)=>{setFromDate(f);setToDate(t);setApplied({from:f,to:t});}}/>
        <PrintBtn onClick={handlePrint}/>
      </div>

      <div style={{fontSize:13,color:"var(--as-text-3)",marginBottom:10}}>{filtered.length} entries</div>

      {/* KPI Cards */}
      <div style={{display:"grid",gridTemplateColumns:"repeat(2,1fr)",gap:10,marginBottom:16}}>
        <PremKpi label={kind==="investment"?"Total Invested":"Total Withdrawn"} value={`${cur} ${fmtAmt(total)}`} valueColor={color}/>
        <PremKpi label="Number of Entries" value={filtered.length}/>
      </div>

      {filtered.length===0
        ? <Empty icon={kind==="investment"?<ArrowDownCircle size={32} strokeWidth={1.6} style={{color:C.slate[300],margin:"0 auto"}}/>:<ArrowUpCircle size={32} strokeWidth={1.6} style={{color:C.slate[300],margin:"0 auto"}}/>} msg={`No ${kind} found for this filter.`}/>
        : <div style={{border:`1px solid ${C.slate[200]}`,borderRadius:8,overflow:"hidden",
            boxShadow:"0 1px 2px rgba(0,0,0,0.04)"}}>
          <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
            <thead>
              <tr style={{background:C.slate[50]}}>
                {["Date & Time","Title","Note","Payment Method","Amount"].map((h,i)=>(
                  <th key={h} style={{padding:"10px 12px",textAlign:i===4?"right":"left",
                    fontWeight:600,color:"var(--as-text-2)",fontSize:13,
                    borderBottom:`1px solid ${C.slate[200]}`}}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map((e,i)=>(
                <tr key={e.id} style={{borderBottom:`1px solid ${C.slate[50]}`,background:i%2===0?"#fff":"#F9FAFB"}}>
                  <td style={{padding:"10px 12px",color:"var(--as-text-2)",fontFamily:"'Inter',system-ui,sans-serif",whiteSpace:"nowrap"}}>
                    {<DateTimeCell date={e.date} createdAt={e.createdAt}/>}
                  </td>
                  <td style={{padding:"10px 12px",fontWeight:600,color:"var(--as-text)"}}>{e.title}</td>
                  <td style={{padding:"10px 12px",fontSize:13,color:"var(--as-text-2)",fontFamily:"'Inter',system-ui,sans-serif",
                    whiteSpace:"pre-wrap",lineHeight:1.45,maxWidth:300}}>
                    {e.note ? wrapText(e.note,[40,40,40]).join("\n") : "—"}
                  </td>
                  <td style={{padding:"10px 12px",color:"var(--as-text-2)"}}>
                    {e.method==="bank"?(e.bankName||"Bank"):"Cash"}
                  </td>
                  <td style={{padding:"10px 12px",textAlign:"right",fontWeight:700,fontFamily:"'Inter',system-ui,sans-serif",color}}>
                    {cur} {fmtAmt(e.amount)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr style={{background:color+"10",borderTop:`2px solid ${color}33`}}>
                <td colSpan={4} style={{padding:"10px 12px",fontSize:13,fontWeight:700,color:"var(--as-text)"}}>Total</td>
                <td style={{padding:"10px 12px",textAlign:"right",fontSize:14,fontWeight:700,
                  fontFamily:"'Inter',system-ui,sans-serif",color}}>{cur} {fmtAmt(total)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      }
    </div>
  );
}
