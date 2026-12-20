// AryanaSoft: module "settings" (auto-split from the original single file; code unchanged)

import { useEffect, useState } from "react";
import { lockPassOk, lockPassSet, passwordIssue, passwordStrength } from "./auth-crypto.jsx";
import { BK_OPT_DEFAULTS } from "./banks.jsx";
import { CALC_OPT_DEFAULTS } from "./calculator.jsx";
import { CB_OPT_DEFAULTS } from "./cashbook.jsx";
import { PAY_OPT_DEFAULTS } from "./customer-payment.jsx";
import { SOA_OPT_DEFAULTS } from "./customer-soa.jsx";
import { PARTY_OPT_DEFAULTS } from "./customers.jsx";
import { DA_OPT_DEFAULTS, PL_OPT_DEFAULTS } from "./daily-activities.jsx";
import { DASH_OPT_DEFAULTS, DASH_PERIODS, getLastBackup, setLastBackup } from "./dashboard.jsx";
import { DASTI_OPT_DEFAULTS } from "./dasti.jsx";
import { genId, todayS } from "./dates-entries.jsx";
import { DB, DB_KEY, dbSnapshotInfo, storageUsage } from "./db.jsx";
import { saveCompanyOptions } from "../lib/companySettings.ts";
import { runCommand } from "../lib/serverCommands.ts";
import { listTaxRates, saveTaxRate, removeTaxRate, formatMoney } from "../lib/tax.ts";
import { EXP_OPT_DEFAULTS } from "./expenses.jsx";
import { REP_OPT_DEFAULTS } from "./financial-reports.jsx";
import { fmtDate } from "./format-utils.jsx";
import { costLog, costMethodNow, fifoNum, recomputeItemCost } from "./inventory-core.jsx";
import { C } from "./layout.jsx";
import { REOPEN_MIN, methodLockDate, ownerPassIsSet, yearClose, yearCloseIssues, yearFingerprint, yearList, yearRecs, yearReopen, yearReopenBlock } from "./locks.jsx";
import { CUR_ID, STAFF_OPT_DEFAULTS, navAllowed } from "./permissions.jsx";
import { BILL_OPT_DEFAULTS } from "./print-options.jsx";
import { RET_OPT_DEFAULTS } from "./sale-return.jsx";
import { ErrBox, OwnerDayPanel, useBackState } from "./shell-widgets.jsx";
import { Btn, Inp, Label, Modal, Sel } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// SETTINGS + SYSINFO
// ══════════════════════════════════════════════════════════════
// Global notice (used where a stock/cost entry is closed for changes)
export const showNotice = msg => window.dispatchEvent(new CustomEvent("as-notice",{detail:msg}));
   // msg: text, or {title,msg}


function YearActionModal({mode,b,onClose,onDone}){
  const needSet=!ownerPassIsSet();
  const [pw,setPw]=useState(""); const [pw2,setPw2]=useState(""); const [reason,setReason]=useState(""); const [err,setErr]=useState("");
  const issues=mode==="close"?yearCloseIssues(b):[];
  const inp={width:"100%",height:36,border:"1px solid var(--as-border)",borderRadius:6,padding:"0 10px",fontSize:14,marginBottom:8,boxSizing:"border-box"};
  const submit=()=>{
    if(needSet){
      if(pw.length<4){ setErr("The password must be at least 4 characters."); return; }
      if(pw!==pw2){ setErr("The password and its confirmation do not match."); return; }
      DB.setObj("security",lockPassSet(DB.getObj("security"),pw));
    }
    const r=mode==="close"?yearClose(b,pw):yearReopen(b,pw,reason);
    if(!r.ok){ setErr(r.error||"Not possible."); return; }
    onDone(mode);
  };
  return (
    <Modal title={mode==="close"?`Close Financial Year ${b.label}`:`Reopen Financial Year ${b.label}`} onClose={onClose} width={470}>
      <div data-pt="fy-modal">
        <div style={{fontSize:13,color:"var(--as-text-2)",lineHeight:1.6,marginBottom:12}}>
          {mode==="close"
            ? `Closing seals every entry dated ${fmtDate(b.from)} to ${fmtDate(b.to)}: Edit and Cancel disappear from them and nothing in this year can change. Only the Owner can reopen the year, and only from Settings. Make a backup first.`
            : `Reopening lets the Owner correct entries of ${fmtDate(b.from)} to ${fmtDate(b.to)} again (each previous day still needs the Owner password). Close the year again when the corrections are done. This action is recorded.`}
        </div>
        {mode==="close"&&(
          <div style={{marginBottom:12}}>
            <div style={{fontSize:13,fontWeight:700,color:"var(--as-text-2)",textTransform:"uppercase",letterSpacing:.4,marginBottom:6}}>Checks</div>
            {issues.length===0
              ? <div data-pt="fy-checks-ok" style={{fontSize:13,color:C.green[700],fontWeight:600}}>All checks passed.</div>
              : <div data-pt="fy-checks-bad" style={{background:C.red[50],borderRadius:6,padding:"8px 10px"}}>{issues.slice(0,8).map((x,i)=><div key={i} style={{fontSize:13,color:C.red[600],marginBottom:3}}>• {x}</div>)}{issues.length>8&&<div style={{fontSize:13,color:C.red[600]}}>…and {issues.length-8} more.</div>}</div>}
          </div>)}
        {mode==="reopen"&&<input data-pt="fy-reason" value={reason} onChange={e=>setReason(e.target.value)} placeholder="Reason for reopening (required)" style={inp}/>}
        <input data-pt="fy-pw" type="password" value={pw} onChange={e=>setPw(e.target.value)} placeholder={needSet?"Create Owner password":"Owner password"} style={inp}/>
        {needSet&&<input data-pt="fy-pw2" type="password" value={pw2} onChange={e=>setPw2(e.target.value)} placeholder="Confirm password" style={inp}/>}
        {err&&<div data-pt="fy-err" style={{fontSize:13,color:C.red[600],marginBottom:8}}>{err}</div>}
        <div style={{display:"flex",gap:8,marginTop:4}}>
          <button type="button" onClick={onClose} style={{flex:1,height:36,borderRadius:6,border:"1px solid var(--as-border)",background:"#fff",cursor:"pointer",fontSize:13,fontWeight:600,color:"var(--as-text)"}}>Cancel</button>
          <button type="button" data-pt="fy-go" disabled={mode==="close"&&issues.length>0} onClick={submit}
            style={{flex:1.6,height:36,borderRadius:6,border:"none",background:(mode==="close"&&issues.length>0)?"#9CA3AF":"#1769e0",color:"#fff",cursor:(mode==="close"&&issues.length>0)?"not-allowed":"pointer",fontSize:13,fontWeight:600}}>
            {mode==="close"?"Close Year":"Reopen Year"}</button>
        </div>
      </div>
    </Modal>);
}


function FinancialYearCard({ fyMonth, onFyMonth, onBackup, card, ttl }) {
  const [, force] = useState(0);
  const [act, setAct] = useState(null);
  const [note, setNote] = useState("");
  const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];
  const rows = yearList().slice().reverse();
  const anyClosed = yearRecs().length>0;
  const th = {padding:"8px 10px",fontSize:12.5,fontWeight:600,color:"var(--as-text-3)",textTransform:"uppercase",letterSpacing:.4,borderBottom:`1px solid ${C.slate[200]}`,textAlign:"left"};
  const td = {padding:"9px 10px",fontSize:13,color:"var(--as-text)",borderTop:`1px solid ${C.slate[100]}`,verticalAlign:"middle"};
  const btn = (bg,fg,bd)=>({height:30,padding:"0 12px",borderRadius:6,border:bd||"none",background:bg,color:fg,cursor:"pointer",fontSize:13,fontWeight:600});
  const ml = methodLockDate();
  const done = mode => { setAct(null); setNote(mode==="close"?"✓ Financial year closed. All its entries are sealed.":"✓ Financial year reopened."); try{ onBackup&&onBackup(); }catch(e){ /* optional */ } force(n=>n+1); };
  return (
    <div style={card}>
      <div style={ttl}>Financial Year</div>
      <div style={{maxWidth:300,marginBottom:6}}><Label>Year Starts On (1st of)</Label>
        <Sel value={String(fyMonth||1)} onChange={v=>onFyMonth(parseInt(v))} disabled={anyClosed}>{MONTHS.map((m,i)=><option key={m} value={i+1}>{m}</option>)}</Sel></div>
      {anyClosed&&<div style={{fontSize:13,color:"var(--as-text-3)",marginBottom:12}}>The start month is locked once a year has been closed.</div>}
      <div style={{overflowX:"auto",marginTop:10}}>
        <table style={{width:"100%",borderCollapse:"collapse"}}>
          <thead><tr><th style={th}>Year</th><th style={th}>Period</th><th style={th}>Status</th><th style={{...th,textAlign:"right"}}>Action</th></tr></thead>
          <tbody>{rows.map(y=>{
            const rec=y.rec; const sealedByMethod=!!(ml&&y.to<ml);
            let status="Open", col=C.slate[600], bg=C.slate[100];
            if(y.current){ status="Current"; col=C.indigo[600]; bg="#E0E7FF"; }
            else if(rec&&rec.status==="closed"){ status="Closed"; col=C.green[700]; bg="#DCFCE7"; }
            else if(rec&&rec.status==="reopened"){ status="Reopened"; col="#B45309"; bg="#FEF3C7"; }
            else if(sealedByMethod){ status="Locked"; col=C.green[700]; bg="#DCFCE7"; }
            else if(y.to<todayS()){ status="Ended, not closed"; col="#B45309"; bg="#FEF3C7"; }
            const fp = rec&&rec.status==="closed" ? yearFingerprint(rec.from,rec.to) : null;
            const tampered = fp && fp.hash!==rec.hash;
            const blk = rec&&rec.status==="closed" ? yearReopenBlock(y) : "";
            return (
              <tr key={y.from} data-pt={`fy-row-${y.from}`}>
                <td style={{...td,fontWeight:700}}>{y.label}</td>
                <td style={td}>{fmtDate(y.from)} – {fmtDate(y.to)}</td>
                <td style={td}>
                  <span data-pt={`fy-status-${y.from}`} style={{fontSize:12.5,fontWeight:700,padding:"3px 10px",borderRadius:12,background:bg,color:col}}>{status}</span>
                  {tampered&&<div data-pt={`fy-tamper-${y.from}`} style={{fontSize:12.5,color:C.red[600],marginTop:4,fontWeight:600}}>Records of this year changed after it was closed.</div>}
                  {rec&&rec.status==="reopened"&&rec.reopenReason&&<div style={{fontSize:12.5,color:"var(--as-text-3)",marginTop:4}}>Reason: {rec.reopenReason}</div>}
                  {sealedByMethod&&!rec&&<div style={{fontSize:12.5,color:"var(--as-text-3)",marginTop:4}}>Sealed by the costing method change on {fmtDate(ml)}.</div>}
                </td>
                <td style={{...td,textAlign:"right"}}>
                  {!y.current&&!sealedByMethod&&(!rec||rec.status!=="closed")&&<button type="button" data-pt={`fy-close-${y.from}`} onClick={()=>{setNote("");setAct({mode:"close",b:y});}} style={btn("#1769e0","#fff")}>{rec&&rec.status==="reopened"?"Close Again":"Close Year"}</button>}
                  {rec&&rec.status==="closed"&&!blk&&<button type="button" data-pt={`fy-reopen-${y.from}`} onClick={()=>{setNote("");setAct({mode:"reopen",b:y});}} style={btn("#fff","#B45309","1px solid #FCD34D")}>Reopen Year</button>}
                  {rec&&rec.status==="closed"&&blk&&<span data-pt={`fy-block-${y.from}`} style={{fontSize:12.5,color:"var(--as-text-3)",display:"inline-block",maxWidth:240,textAlign:"right"}}>{blk}</span>}
                </td>
              </tr>);
          })}</tbody>
        </table>
      </div>
      {note&&<div data-pt="fy-note" style={{fontSize:13,fontWeight:600,marginTop:12,color:C.green[700]}}>{note}</div>}
      {act&&<YearActionModal mode={act.mode} b={act.b} onClose={()=>setAct(null)} onDone={done}/>}
    </div>
  );
}


function CostingSettings({ onBackup, fyMonth, onFyMonth }) {
  const [, force]   = useState(0);
  const [open, setOpen] = useState(false);
  const [eff, setEff]   = useState("");
  const [pw, setPw]     = useState("");
  const [msg, setMsg]   = useState({type:"",text:""});
  const log     = costLog();
  const today   = todayS();
  const nowM    = costMethodNow();
  const latest  = log[log.length-1];
  const pending = latest && latest.effective>today ? latest : null;
  const lastM   = latest ? latest.method : "fifo";
  const other   = lastM==="fifo" ? "avg" : "fifo";
  const mName   = m => m==="avg" ? "Average Cost" : "FIFO";
  const since   = (()=>{ let e=""; log.forEach(x=>{ if(x.effective<=today) e=x.effective; }); return e; })();
  const fd = d => d<="1970-01-01" ? "Start" : fmtDate(d);
  // When may the method change?  (1) nothing recorded yet → today;  (2) no stock on hand anywhere → from tomorrow;
  // (3) otherwise only on the first day of the Financial Year.
  const items     = DB.get("inventory")||[];
  const zeroStock = items.every(i=>Math.abs(fifoNum(i.stock))<1e-9 && Math.abs(fifoNum(i.dmgStock))<1e-9);
  const noTxn     = !["bills","stock_movements","sale_returns","purchase_returns","dasti","damaged_scraps"].some(k=>(DB.get(k)||[]).length>0);
  const dates   = (()=>{
    const f=(y,m)=>`${y}-${String(m+1).padStart(2,"0")}-01`;
    const out=[]; const now=new Date(); const fm=(fyMonth||1)-1;
    for(let k=0;k<3;k++){ const y=now.getFullYear()+k; const dt=f(y,fm); if(dt>today) out.push(dt); }
    if(zeroStock){ const t=new Date(now.getFullYear(),now.getMonth(),now.getDate()+1); out.push(f(t.getFullYear(),t.getMonth()).slice(0,8)+String(t.getDate()).padStart(2,"0")); }
    if(noTxn) out.push(today);
    return [...new Set(out)].sort().filter(x=>x>(latest?.effective||"") || (x===today && !latest));
  })();
  const auth = DB.getObj("auth");
  const refreshAll = () => (DB.get("inventory")||[]).forEach(i=>recomputeItemCost(i.id));
  const checkPw = () => { if(!pw){ setMsg({type:"err",text:"Enter your login password."}); return false; }
    if(!DB.verifyPassword(pw)){ setMsg({type:"err",text:"Incorrect password."}); return false; } return true; };
  const apply = () => {
    if(!eff){ setMsg({type:"err",text:"Select the effective date."}); return; }
    if(!checkPw()) return;
    onBackup();
    DB.set("cost_method_log",[...(DB.get("cost_method_log")||[]),{id:genId(),effective:eff,method:other,from:lastM,at:new Date().toISOString(),by:auth.username||""}]);
    refreshAll(); setOpen(false); setPw(""); setEff(""); setMsg({type:"ok",text:"✓ Costing method change saved."}); force(n=>n+1);
  };
  const cancelPending = () => {
    if(!checkPw()) return;
    DB.set("cost_method_log",(DB.get("cost_method_log")||[]).filter(e=>e.id!==pending.id));
    refreshAll(); setPw(""); setMsg({type:"ok",text:"✓ Scheduled change cancelled."}); force(n=>n+1);
  };
  const card = {background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"18px 20px",maxWidth:760,marginBottom:16};
  const ttl  = {fontSize:13,fontWeight:700,color:C.indigo[600],marginBottom:14,textTransform:"uppercase",letterSpacing:"0.5px"};
  const th   = {padding:"8px 12px",fontSize:12.5,fontWeight:600,color:"var(--as-text-3)",textTransform:"uppercase",letterSpacing:.4,borderBottom:`1px solid ${C.slate[200]}`,textAlign:"left"};
  const td   = {padding:"8px 12px",fontSize:13,color:"var(--as-text)",borderTop:`1px solid ${C.slate[100]}`};
  return (
    <div>
      <div style={card}>
        <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:14}}>
          <div style={{...ttl,marginBottom:0}}>Inventory Costing</div>
          <span style={{fontSize:13,fontWeight:700,padding:"3px 12px",borderRadius:12,background:"#DCFCE7",color:C.green[700]}}>{mName(nowM)}</span>
        </div>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12,marginBottom:14}}>
          <div><Label>Method in force</Label><div style={{fontSize:14,fontWeight:600,color:"var(--as-text)"}}>{mName(nowM)}</div></div>
          <div><Label>Since</Label><div style={{fontSize:14,fontWeight:600,color:"var(--as-text)"}}>{since?fd(since):"Start"}</div></div>
        </div>
        {pending&&(
          <div style={{background:"#FFFBEB",border:"1px solid #FDE68A",borderRadius:6,padding:"10px 12px",marginBottom:14,display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}>
            <div style={{flex:1,fontSize:13,color:"var(--as-text)",minWidth:200}}>Scheduled: <b>{mName(pending.method)}</b> from <b>{fmtDate(pending.effective)}</b></div>
            <div style={{width:180}}><Inp value={pw} onChange={setPw} type="password" placeholder="Login password"/></div>
            <Btn onClick={cancelPending} variant="ghost" size="md">Cancel Change</Btn>
          </div>
        )}
        {!pending&&!open&&<Btn onClick={()=>{setOpen(true);setMsg({type:"",text:""});setEff(dates[0]||"");}} variant="primary" size="md">Change to {mName(other)}</Btn>}
        {!pending&&open&&(
          <div style={{background:C.slate[50],border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:14}}>
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12,marginBottom:12}}>
              <div><Label>New Method</Label><Inp value={mName(other)} onChange={()=>{}} disabled/></div>
              <div><Label>Effective Date</Label>
                <Sel value={eff} onChange={setEff}>{dates.map(d=><option key={d} value={d}>{fmtDate(d)}</option>)}</Sel></div>
            </div>
            {!zeroStock&&!noTxn&&<div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:12}}>Stock is on hand, so the method can change only on the Financial Year start.</div>}
            <div style={{fontSize:13,color:"#B45309",background:"#FFFBEB",border:"1px solid #FDE68A",borderRadius:6,padding:"8px 10px",marginBottom:12}}>After the change takes effect, every entry before the effective date is locked permanently and can never be edited or reopened.</div>
            <div style={{marginBottom:12,maxWidth:260}}><Label>Login Password</Label><Inp value={pw} onChange={setPw} type="password" placeholder="Login password"/></div>
            <div style={{display:"flex",gap:8}}>
              <Btn onClick={apply} variant="primary" size="md">Apply Change</Btn>
              <Btn onClick={()=>{setOpen(false);setPw("");setMsg({type:"",text:""});}} variant="ghost" size="md">Cancel</Btn>
            </div>
          </div>
        )}
        {msg.text&&<div style={{fontSize:13,fontWeight:600,marginTop:12,color:msg.type==="ok"?C.green[700]:C.red[600]}}>{msg.text}</div>}
      </div>
      <FinancialYearCard fyMonth={fyMonth} onFyMonth={onFyMonth} onBackup={onBackup} card={card} ttl={ttl}/>
      <div style={card}>
        <div style={ttl}>Method History</div>
        {log.length===0 ? <div style={{fontSize:13,color:"var(--as-text-3)"}}>No changes yet. FIFO has been used from the start.</div> : (
          <table style={{width:"100%",borderCollapse:"collapse"}}>
            <thead><tr><th style={th}>Effective</th><th style={th}>Change</th><th style={th}>Saved On</th><th style={th}>By</th></tr></thead>
            <tbody>{log.slice().reverse().map(e=>(
              <tr key={e.id}><td style={td}>{fd(e.effective)}</td><td style={td}>{e.effective<="1970-01-01"?mName(e.method):`${mName(e.from||"fifo")} → ${mName(e.method)}`}</td>
                <td style={td}>{e.at?fmtDate(e.at.slice(0,10)):"—"}</td><td style={td}>{e.by||"—"}</td></tr>))}
            </tbody>
          </table>)}
      </div>
    </div>
  );
}


// ── LIVE PREVIEW of the Sale / Purchase Bill screen (Settings). Pure drawing: no data is read or written. ──
function BillPreview({ bo }) {
  const [kind,setKind]=useState("sale");
  const sale=kind==="sale"; const modern=bo.billLayout!=="classic";
  const T={fontSize:10.5,color:"var(--as-text-2)"}; const L={fontSize:9.5,fontWeight:700,color:"var(--as-text-3)",letterSpacing:"0.4px",marginBottom:2};
  const box=(extra)=>({border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"5px 7px",background:"#fff",...extra});
  const fld=(label,val)=>(<div style={{marginBottom:4}}><div style={L}>{label}</div><div style={{...box({padding:"3px 6px"}),...T,color:"var(--as-text-3)"}}>{val}</div></div>);
  const chip=(txt,col)=>(<span style={{display:"inline-block",fontSize:9.5,fontWeight:600,padding:"1px 6px",borderRadius:8,background:col?col[0]:C.slate[100],color:col?col[1]:C.slate[600],marginRight:4}}>{txt}</span>);
  const accent=sale?"#1769e0":C.teal[600];
  const holdBtns=bo.holdDraft&&(<span style={{display:"inline-flex",gap:4}}>{["Hold","Held"].map(x=><span key={x} data-pt={"bp-"+x.toLowerCase()} style={{fontSize:9.5,fontWeight:600,padding:"1px 7px",borderRadius:4,background:"rgba(255,255,255,.25)",color:"#fff"}}>{x}</span>)}</span>);
  const cart=(
    <div style={box({padding:0,overflow:"hidden"})}>
      <div style={{display:"grid",gridTemplateColumns:"1fr 30px 38px 42px",background:C.slate[100],padding:"3px 7px",...L,marginBottom:0}}><span>ITEM</span><span>QTY</span><span>RATE</span><span style={{textAlign:"right"}}>AMT</span></div>
      <div style={{display:"grid",gridTemplateColumns:"1fr 30px 38px 42px",padding:"4px 7px",...T,alignItems:"center"}}><span>Soap 100g</span><span>2</span><span>{sale?120:98}</span><span style={{textAlign:"right"}}>{sale?240:196}</span></div>
      {sale&&bo.lastSoldRate&&<div data-pt="bp-lastrate" style={{padding:"0 7px 3px"}}>{chip("Last sold: 115")}</div>}
      {!sale&&bo.recentRates&&<div data-pt="bp-recent" style={{padding:"0 7px 3px"}}>{chip("Recent: 98")}{chip("95")}{chip("92")}</div>}
      {!sale&&bo.costSuggest&&<div data-pt="bp-costhint" style={{padding:"0 7px 3px"}}>{chip("Rate changed. Sale price 118?",[C.amber[100],C.amber[700]])}{chip("Use",[C.indigo[100],C.indigo[700]])}</div>}
      <div style={{display:"grid",gridTemplateColumns:"1fr 30px 38px 42px",padding:"4px 7px",...T,borderTop:`1px solid ${C.slate[100]}`}}><span>Tea 250g</span><span>1</span><span>{sale?340:300}</span><span style={{textAlign:"right"}}>{sale?340:300}</span></div>
    </div>);
  const summary=(
    <div style={box()}>
      <div style={L}>SUMMARY</div>
      <div style={{...T,display:"flex",justifyContent:"space-between"}}><span>Sub total</span><span>{sale?580:496}</span></div>
      <div style={{...T,display:"flex",justifyContent:"space-between"}}><span>Discount</span><span>0</span></div>
      {sale&&bo.extraCharges&&<div data-pt="bp-extra" style={{...T,display:"flex",justifyContent:"space-between"}}><span>Delivery / Extra</span><span>50</span></div>}
      <div style={{...T,fontWeight:700,color:"var(--as-text)",display:"flex",justifyContent:"space-between",borderTop:`1px solid ${C.slate[100]}`,marginTop:3,paddingTop:3}}><span>Total</span><span>{sale?630:496}</span></div>
      {bo.dueDate&&<div data-pt="bp-due" style={{...T,marginTop:3}}>Due date: <span style={{color:"var(--as-text-3)"}}>dd/mm/yyyy</span></div>}
      <div style={{...T,marginTop:3}}>☑ Print A4</div>
      <div style={{marginTop:4,height:20,borderRadius:4,background:accent,color:"#fff",fontSize:10.5,fontWeight:700,display:"flex",alignItems:"center",justifyContent:"center"}}>Submit</div>
      {sale&&bo.waShare&&bo.afterSave==="screen"&&<div data-pt="bp-wa" style={{...T,marginTop:3,textAlign:"center",color:"#15803d"}}>After saving: Share on WhatsApp</div>}
      {bo.afterSave==="new"&&<div style={{...T,marginTop:3,textAlign:"center"}}>After saving: new bill</div>}
    </div>);
  const party=(
    <div style={box()}>
      <div style={L}>{sale?"CUSTOMER INFO":"SUPPLIER INFO"}</div>
      <div style={T}>Ali Khan</div>
      <div style={{...T,color:"var(--as-text-3)"}}>Balance: 1,200</div>
      {sale&&bo.priceLevels&&<div data-pt="bp-level" style={{marginTop:2}}>{chip("Price level: Retail",[C.indigo[50],C.indigo[700]])}</div>}
      {sale&&bo.creditLimitMode!=="off"&&<div data-pt="bp-credit" style={{marginTop:2}}>{chip(bo.creditLimitMode==="block"?"Credit limit: Block":"Credit limit: Warn",[C.amber[100],C.amber[700]])}</div>}
      {!sale&&bo.dupInvoice!=="off"&&bo.supInvoice&&<div style={{marginTop:2}}>{chip("Duplicate invoice: "+(bo.dupInvoice==="block"?"Block":"Warn"),[C.amber[100],C.amber[700]])}</div>}
    </div>);
  const head=(<div style={{background:accent,color:"#fff",padding:"5px 8px",fontSize:11.5,fontWeight:700,display:"flex",alignItems:"center",justifyContent:"space-between"}}><span>{sale?"SALE BILL":"PURCHASE BILL"}</span>{holdBtns}</div>);
  const supInv=!sale&&bo.supInvoice&&<div data-pt="bp-supinv">{fld("SUPPLIER INVOICE NO.","INV-1001")}</div>;
  return (
    <div data-pt="bill-preview" style={{border:`1px solid ${C.slate[200]}`,borderRadius:8,background:C.slate[50],padding:10}}>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:8}}>
        <div style={{fontSize:12,fontWeight:700,color:"var(--as-text-2)",letterSpacing:"0.5px"}}>LIVE PREVIEW</div>
        <div style={{display:"flex",gap:4}}>
          {[["sale","Sale"],["purchase","Purchase"]].map(([k,l])=>(<button key={k} type="button" data-pt={"bp-"+k} onClick={()=>setKind(k)} style={{height:22,padding:"0 10px",borderRadius:6,cursor:"pointer",fontSize:11.5,fontWeight:600,border:`1px solid ${kind===k?C.indigo[600]:C.slate[200]}`,background:kind===k?C.indigo[600]:"#fff",color:kind===k?"#fff":C.slate[600]}}>{l}</button>))}
        </div>
      </div>
      <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:6,overflow:"hidden"}}>
        {head}
        <div style={{padding:8}}>
          {modern?(
            <div data-pt="bp-modern">
              <div style={{display:"flex",gap:6,marginBottom:6}}><div style={{flex:1}}>{fld(sale?"CUSTOMER":"SUPPLIER","Ali Khan")}</div>{supInv&&<div style={{flex:1}}>{supInv}</div>}</div>
              <div style={{...box({padding:"3px 6px"}),...T,color:"var(--as-text-3)",marginBottom:6}}>Search item / scan barcode...</div>
              <div style={{display:"grid",gridTemplateColumns:"7fr 3fr",gap:6,alignItems:"start"}}>
                <div>{cart}</div>
                <div style={{display:"grid",gap:6}}>{party}{summary}</div>
              </div>
            </div>
          ):(
            <div data-pt="bp-classic" style={{display:"grid",gridTemplateColumns:"3fr 5fr 3fr",gap:6,alignItems:"start"}}>
              <div style={{display:"grid",gap:6}}>{fld(sale?"CUSTOMER":"SUPPLIER","Ali Khan")}{supInv}{party}</div>
              <div><div style={{...box({padding:"3px 6px"}),...T,color:"var(--as-text-3)",marginBottom:6}}>Search item...</div>{cart}</div>
              <div>{summary}</div>
            </div>
          )}
        </div>
      </div>
      <div style={{fontSize:11,color:"var(--as-text-3)",marginTop:6}}>Picture only. It changes as you change the options on the left.</div>
    </div>);
}


// Module key -> Settings section opened by the gear icon in the breadcrumb row
export const GEAR_MAP={cust_bill:"bills",cust_records:"bills",sup_bill:"bills",sup_records:"bills",sup_po:"bills",
  cust_payment:"payments",sup_payment:"payments",sale_return:"returns",purchase_return:"returns",
  cashbook:"cashbook",banks:"banks",expenses:"expenses",assets:"expenses",dasti:"dasti",
  customers:"parties",suppliers:"parties",total_suppliers:"parties",cust_soa:"parties",sup_soa:"parties",
  cust_dashboard:"dashboard",sup_dashboard:"dashboard",reports:"reports",pl_report:"reports",daily_act:"reports",inventory:"items"};

const SETTINGS_GROUPS=["Organization","Sales & Purchases","Money","Parties & Reports","Inventory","System"];

const SETTINGS_SECTIONS=[
  {id:"company",group:"Organization",label:"Company",desc:"Shop name, address, contact and currency.",kw:"name address phone email currency profile"},
  {id:"tax",group:"Organization",label:"Tax (GST / VAT)",desc:"Tax on or off, the tax name, tax rates and whether prices include tax.",kw:"tax gst vat sales tax rate inclusive exclusive ntn strn registration"},
  {id:"print",group:"Organization",label:"Print & Branding",desc:"Logo, header, footer, terms and print defaults.",kw:"logo header footer terms print a4 thermal previous balance"},
  {id:"numbering",group:"Organization",label:"Numbering & Formats",desc:"Bill, payment and order number prefixes and date format.",kw:"prefix number invoice format date"},
  {id:"bills",group:"Sales & Purchases",label:"Sale & Purchase Bill",desc:"Layout, hold, credit limit, split payment and bill rules.",kw:"sale purchase bill hold credit limit split delivery charges layout purchase order invoice"},
  {id:"returns",group:"Sales & Purchases",label:"Returns",desc:"Sale Return and Purchase Return rules.",kw:"return refund damaged"},
  {id:"payments",group:"Sales & Purchases",label:"Payments",desc:"Customer and Supplier Payment rules.",kw:"payment overpay duplicate same day cancel receipt soa statement date picker"},
  {id:"cashbook",group:"Money",label:"Cashbook",desc:"Cashbook layout, slip, day report and links.",kw:"cash cashbook slip day report"},
  {id:"banks",group:"Money",label:"Banks",desc:"Bank module rules.",kw:"bank negative balance reverse"},
  {id:"expenses",group:"Money",label:"Expenses & Assets",desc:"Expense and asset rules.",kw:"expense asset category duplicate"},
  {id:"dasti",group:"Money",label:"Dasti",desc:"Dasti (loan) rules.",kw:"dasti loan borrow lend"},
  {id:"parties",group:"Parties & Reports",label:"Customers & Suppliers",desc:"Party lists and Statement (SOA) options.",kw:"customer supplier party soa statement ledger"},
  {id:"dashboard",group:"Parties & Reports",label:"Dashboard",desc:"Which cards and charts the dashboard shows.",kw:"dashboard cards chart kpi"},
  {id:"reports",group:"Parties & Reports",label:"Reports & P&L",desc:"Reports, Profit & Loss and Daily Activities options.",kw:"report profit loss p&l daily activities day book number colour color plain colourful red green"},
  {id:"items",group:"Inventory",label:"Items & Stock",desc:"Low stock and expiry alerts.",kw:"stock low expiry alert reorder item"},
  {id:"costing",group:"Inventory",label:"Inventory Costing",desc:"FIFO or Average costing and financial year.",kw:"fifo average costing financial year"},
  {id:"display",group:"System",label:"Display & Alerts",desc:"Display size, date range, list style, sound and reminders.",kw:"short numbers kpi cards 100k display size zoom font date range list style paging hotkeys sound overdue backup reminder"},
  {id:"staff",group:"System",label:"Staff & HR",desc:"Idle lock, attendance and salary rules, shifts, discount and cost limits.",kw:"staff employee hr salary attendance leave shift idle lock discount limit below cost hide cost"},
  {id:"calculator",group:"System",label:"Calculator",desc:"Top bar calculator options and tax rate.",kw:"calculator tax rate memory history"},
  {id:"security",group:"System",label:"Security",desc:"Login, recovery key, Owner password and day lock.",kw:"password login lock security owner reopen day audit trail"},
  {id:"backup",group:"System",label:"Backup & Data",desc:"Backup, restore and data tools.",kw:"backup restore import export delete data"},
];


// Settings are Owner-only. This wrapper is the single gate for both the full Settings page and the gear-icon panel.
export function SettingsModule(props) {
  if (CUR_ID && !navAllowed("settings")) {
    return <div style={{padding:24,fontSize:14,color:"var(--as-text-2)"}}>Settings can only be opened by the Owner.</div>;
  }
  return <SettingsModuleInner {...props}/>;
}

function SettingsModuleInner({navigate,embed,onEmbedClose,onDirty}) {
  const [sec,setSecRaw] = useBackState("company");
  const [q,setQ] = useState("");
  const secId = embed||sec;
  const SEC_LIST = SETTINGS_SECTIONS;
  const qq = q.trim().toLowerCase();
  const matched = qq ? new Set(SEC_LIST.filter(x=>(x.label+" "+x.kw+" "+x.group).toLowerCase().includes(qq)).map(x=>x.id)) : null;
  const vis = id => embed ? id===embed : (matched ? matched.has(id) : secId===id);
  const sh = (id,st) => vis(id) ? st : {...st,display:"none"};   // hide (not unmount) so each card keeps its state

  // ── General company state (Profile + Branding + Numbering share this) ──
  const [company,setCompany] = useState(()=>DB.getObj("company"));
  const [saved,setSaved]     = useState(false);
  const [base,setBase]       = useState(()=>JSON.stringify(DB.getObj("company")));
  const patch = (obj)=>setCompany(p=>({...p,...obj}));
  const patchNum = (obj)=>setCompany(p=>({...p,numbering:{...p.numbering,...obj}}));
  const [savingOpts,setSavingOpts] = useState(false);
  // the server saves first; "Saved" appears only after the server accepted it. If it refuses, nothing changes and the reason is shown.
  const save = async ()=>{
    if(savingOpts) return; setSavingOpts(true);
    const r = await saveCompanyOptions({...company,displaySize:(DB.getObj("company")||{}).displaySize});
    setSavingOpts(false);
    if(!r.ok){ showNotice({title:"Options not saved",msg:r.error}); return; }
    const c=DB.getObj("company"); setCompany(c); setBase(JSON.stringify(c));
    setSaved(true); setTimeout(()=>setSaved(false),2000); try{ window.dispatchEvent(new Event("as-settings-saved")); }catch(e){ /* optional */ }
  };
  const dirty = JSON.stringify(company)!==base;
  useEffect(()=>{ if(onDirty) onDirty(dirty); },[dirty]); // report dirty state to the parent popup
  const discard = ()=>{ const c=DB.getObj("company"); setCompany(c); setBase(JSON.stringify(c)); };

  // ── Tax rates: a list kept by the server. Each change is saved at once (the options above them go with Save Changes). Only the Owner can change them. ──
  const [taxRates,setTaxRates] = useState([]);
  const [taxMsg,setTaxMsg]     = useState("");
  const [taxForm,setTaxForm]   = useState(null);   // null = closed, {id?,name,rate} = adding / editing
  const [taxBusy,setTaxBusy]   = useState(false);
  const loadTaxRates = async ()=>{ const r=await listTaxRates(); if(r.ok){ setTaxRates(r.data.taxRates||[]); setTaxMsg(""); } else setTaxMsg(r.error); };
  useEffect(()=>{ if(vis("tax")) loadTaxRates(); },[secId,embed,qq]);   // eslint-disable-line react-hooks/exhaustive-deps
  const runTax = async (fn)=>{ if(taxBusy) return; setTaxBusy(true); setTaxMsg(""); const r=await fn(); setTaxBusy(false); if(!r.ok){ setTaxMsg(r.error); return false; } await loadTaxRates(); return true; };

  // ── Logo upload ──
  const [logoWarn,setLogoWarn] = useState("");
  const onLogoSelect = (e)=>{
    const file = e.target.files[0];
    if(!file) return;
    if(file.size>350*1024){ setLogoWarn("⚠ This logo is too large. Keep it under 350KB or the app may become slow."); }
    else setLogoWarn("");
    const reader = new FileReader();
    reader.onload = ()=> patch({logo:reader.result});
    reader.readAsDataURL(file);
    e.target.value = "";
  };

  // ── Security / password change ──
  const authInfo = DB.getObj("auth");
  const [pwForm,setPwForm] = useState({oldPass:"",newUser:authInfo.username||"",newPass:"",confirm:""});
  const [pwMsg,setPwMsg]   = useState({type:"",text:""});
  const [rkPass,setRkPass] = useState("");
  const [rkMsg,setRkMsg]   = useState({type:"",text:""});
  const [rkKey,setRkKey]   = useState("");
  const makeRecKey = ()=>{
    if(!rkPass){ setRkMsg({type:"err",text:"Enter your current password."}); return; }
    const r=DB.newRecoveryKey(rkPass);
    if(r.ok){ setRkKey(r.key); setRkPass(""); setRkMsg({type:"ok",text:"New recovery key created. The old key no longer works. Save this one now — it is shown only once."}); }
    else { setRkKey(""); setRkMsg({type:"err",text:r.error}); }
  };
  const changePassword = ()=>{
    if(!pwForm.oldPass){ setPwMsg({type:"err",text:"Enter your current password."}); return; }
    if(!pwForm.newUser.trim()){ setPwMsg({type:"err",text:"Username cannot be empty."}); return; }
    { const pi=passwordIssue(pwForm.newPass,pwForm.newUser); if(pi){ setPwMsg({type:"err",text:pi+"."}); return; } }
    if(pwForm.newPass!==pwForm.confirm){ setPwMsg({type:"err",text:"New password and confirmation do not match."}); return; }
    const res = DB.changePassword(pwForm.oldPass, pwForm.newUser, pwForm.newPass);
    if(res.ok){
      setPwForm({oldPass:"",newUser:pwForm.newUser,newPass:"",confirm:""});
      setPwMsg({type:"ok",text:"✓ Password changed successfully."});
    } else setPwMsg({type:"err",text:res.error});
  };

  // ── Edit-Lock password — required to edit/delete past-day entries ──
  const security = DB.getObj("security");
  const [lockForm,setLockForm] = useState({current:"",newPass:"",confirm:""});
  const [lockMsg,setLockMsg]   = useState({type:"",text:""});
  const hasLockPass = !!(security.editLockHash||security.editLockPassword);
  const saveLockPassword = ()=>{
    if(hasLockPass && !lockPassOk(security,lockForm.current)){
      setLockMsg({type:"err",text:"The current Owner password is incorrect."}); return;
    }
    if(lockForm.newPass.length<4){ setLockMsg({type:"err",text:"Password must be at least 4 characters."}); return; }
    if(lockForm.newPass!==lockForm.confirm){ setLockMsg({type:"err",text:"Password and confirmation do not match."}); return; }
    DB.setObj("security",lockPassSet(security,lockForm.newPass));
    setLockForm({current:"",newPass:"",confirm:""});
    setLockMsg({type:"ok",text:"✓ Owner password saved."});
  };

  // ── Backup / Import / Delete ──
  const doExport = ()=>{
    const blob = new Blob([DB.exportAll()],{type:"application/json"});
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `aryanasoft-backup-${todayS()}.json`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setLastBackup(); setLastBk(new Date().toISOString());
  };
  const [lastBk,setLastBk] = useState(()=>getLastBackup());
  const setDisplaySize = (v)=>{ DB.setObj("company",{...DB.getObj("company"),displaySize:v}); patch({displaySize:v}); window.dispatchEvent(new Event("as-company-changed")); };
  // Costing: rebuild every item's stock/cost from its documents
  const [rebuildAsk,setRebuildAsk] = useState(false);
  const [rebuildMsg,setRebuildMsg] = useState("");
  const rebuildCosts = ()=>{
    const before = (DB.get("inventory")||[]).map(i=>({id:i.id,stock:i.stock||0,cp:i.cp||0}));
    before.forEach(b=>recomputeItemCost(b.id));
    const after = DB.get("inventory")||[];
    const changed = before.filter(b=>{ const a=after.find(x=>x.id===b.id); return a && (Math.abs((a.stock||0)-b.stock)>0.0001 || Math.abs((a.cp||0)-b.cp)>0.0001); }).length;
    setRebuildAsk(false);
    setRebuildMsg(`✓ ${before.length} item${before.length===1?"":"s"} checked, ${changed} corrected.`);
  };
  // the server applies the SAVED default alert (Owner only)
  const applyDefaultAlert = async ()=>{
    const r = await runCommand("items_apply_default_alert",{});
    if(!r.ok){ setAlertMsg(r.error); return; }
    setAlertMsg(`✓ Low-stock alert set to ${r.data.alert} on ${r.data.updated} item${r.data.updated===1?"":"s"} that had none.`);
  };
  const [alertMsg,setAlertMsg] = useState("");
  const [importFile,setImportFile]       = useState(null);
  const [showImportModal,setShowImportModal] = useState(false);
  const [importConfirmText,setImportConfirmText] = useState("");
  const [importErr,setImportErr]         = useState("");
  const onFilePicked = (e)=>{
    const file = e.target.files[0];
    if(!file) return;
    const reader = new FileReader();
    reader.onload = ()=>{
      let info=null;
      try{
        const d=JSON.parse(reader.result);
        if(d && typeof d==="object"){
          const bl=Array.isArray(d.bills)?d.bills:[];
          info={company:(d.company&&d.company.name)||"-",hasLogin:!!d.auth,
            sale:bl.filter(b=>b.type==="sale").length, purchase:bl.filter(b=>b.type==="purchase").length,
            customers:(d.customers||[]).length, suppliers:(d.suppliers||[]).length, items:(d.inventory||[]).length,
            lastBill:bl.map(b=>b.date||"").sort().pop()||""};
        }
      }catch(err){ info=null; }
      setImportFile({name:file.name,content:reader.result,info}); setImportConfirmText(""); setImportErr(info?"":"This file is not a valid AryanaSoft backup."); setShowImportModal(true);
    };
    reader.readAsText(file);
    e.target.value = "";
  };
  const confirmImport = ()=>{
    if(importConfirmText.trim().toUpperCase()!=="IMPORT"){ setImportErr('Type "IMPORT" in the box to confirm.'); return; }
    if(!importFile.info){ setImportErr("This file is not a valid AryanaSoft backup."); return; }
    doExport();                                   // safety backup of the CURRENT data before it is replaced
    const res = DB.importAll(importFile.content);
    if(res.ok) setTimeout(()=>window.location.reload(),700);
    else setImportErr(res.error);
  };

  const [showDeleteModal,setShowDeleteModal] = useState(false);
  const [delPass,setDelPass]           = useState("");
  const [delConfirmText,setDelConfirmText] = useState("");
  const [delErr,setDelErr]             = useState("");
  const confirmDelete = ()=>{
    if(delConfirmText.trim().toUpperCase()!=="DELETE"){ setDelErr('Type "DELETE" in the box to confirm.'); return; }
    if(!delPass){ setDelErr("Enter your password."); return; }
    const chk = DB.checkWipePassword(delPass);   // verify the password first, WITHOUT deleting anything yet
    if(!chk.ok){ setDelErr(chk.error); return; }
    doExport();                                   // safety-net backup is downloaded while the data still exists
    setTimeout(()=>{ const res = DB.wipeAll(delPass); if(!res.ok){ setDelErr(res.error); return; } window.location.reload(); }, 900);
  };

  // ── Shared style tokens — flat/clean, matching Bank module's page style ──
  const cardSt = {marginBottom:22,paddingBottom:22,borderBottom:`1px solid ${C.slate[100]}`};
  const panelSt = {background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"18px 20px",maxWidth:760};
  const helpTx = {fontSize:13,color:"var(--as-text-2)",lineHeight:1.6,marginBottom:14};
  const sectionTitle = {fontSize:13,fontWeight:700,color:C.indigo[600],marginBottom:16,
    textTransform:"uppercase",letterSpacing:"0.5px"};
  const row2 = {display:"grid",gridTemplateColumns:"1fr 1fr",gap:12};
  const row3 = {display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:12};
  // Compact two-column page layout: cards sit side by side on wide screens, stack on narrow ones
  const gridWrap = {display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(400px,1fr))",gap:16,maxWidth:1040,alignItems:"start"};
  const gridCard = {...panelSt,maxWidth:"none"};
  const cardTitle = {...sectionTitle,marginBottom:14};


  return (
    <div className="mod">
      {!embed&&(
        <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,flexWrap:"wrap",marginBottom:14}}>
          <div style={{fontSize:20,fontWeight:700,color:"var(--as-text)"}}>Settings</div>
          <input data-pt="set-search" value={q} onChange={e=>setQ(e.target.value)} placeholder="Search settings..."
            style={{width:300,maxWidth:"100%",height:36,border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"0 12px",fontSize:13,background:"#fff"}}/>
        </div>)}
      <div style={{display:"flex",gap:18,alignItems:"flex-start"}}>
      {!embed&&(
        <div data-pt="set-nav" style={{width:230,flexShrink:0,background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"6px 0",position:"sticky",top:0,maxHeight:"calc(100vh - 150px)",overflowY:"auto"}}>
          {SETTINGS_GROUPS.map(g=>{
            const items=SEC_LIST.filter(x=>x.group===g&&(!matched||matched.has(x.id)));
            if(!items.length) return null;
            return (<div key={g}>
              <div style={{fontSize:11.5,fontWeight:700,color:"var(--as-text-3)",letterSpacing:"0.6px",padding:"10px 14px 4px"}}>{g.toUpperCase()}</div>
              {items.map(x=>{ const on=!matched&&secId===x.id; return (
                <button key={x.id} type="button" data-pt={"set-sec-"+x.id} onClick={()=>{ setQ(""); setSecRaw(x.id); }}
                  style={{display:"block",width:"100%",textAlign:"left",border:"none",cursor:"pointer",padding:"8px 14px",fontSize:13,fontWeight:on?700:500,
                    background:on?"#1769e0":"transparent",color:on?"#fff":C.slate[700]}}>{x.label}</button>); })}
            </div>);
          })}
          {matched&&matched.size===0&&<div style={{padding:"12px 14px",fontSize:13,color:"var(--as-text-3)"}}>No settings found.</div>}
        </div>)}
      <div style={{flex:1,minWidth:0}}>
      {!matched&&!embed&&(()=>{ const x=SEC_LIST.find(y=>y.id===secId); return x?(
        <div style={{marginBottom:14}}><div style={{fontSize:18,fontWeight:700,color:"var(--as-text)"}}>{x.label}</div><div style={{fontSize:13,color:"var(--as-text-2)",marginTop:2}}>{x.desc}</div></div>):null; })()}
      {/* Content — full width, flat/clean forms */}
      <div>

        {/* ── PROFILE ── */}
        {vis("company") && (
          <div style={{...panelSt,maxWidth:820}}>
            <div style={sectionTitle}>Company Profile</div>
            <div style={{...row2,marginBottom:12}}>
              <div><Label>Company Name</Label>
                <Inp value={company.name||""} onChange={v=>patch({name:v})} placeholder="Company Name"/></div>
              <div><Label>Phone</Label>
                <Inp value={company.phone||""} onChange={v=>patch({phone:v})} placeholder="Phone" /></div>
            </div>
            <div style={{...row2,marginBottom:12}}>
              <div><Label>Address</Label>
                <Inp value={company.address||""} onChange={v=>patch({address:v})} placeholder="Address"/></div>
              <div><Label>Email</Label>
                <Inp value={company.email||""} onChange={v=>patch({email:v})} placeholder="Email" type="email"/></div>
            </div>
            <div style={{...row2,marginBottom:16}}>
              <div><Label>NTN / STRN (optional)</Label>
                <Inp value={company.ntn||""} onChange={v=>patch({ntn:v})} placeholder="e.g. 1234567-8"/></div>
              <div><Label>Currency (shown next to every amount)</Label>
                <Sel value={company.currency ?? "Rs."} onChange={v=>patch({currency:v})}>
                  <option value="">Default (no currency symbol)</option>
                  {[...new Set(["Rs.","PKR","AFN","$","USD","\u20AC","EUR","\u00A3","GBP","AED","SAR","INR",company.currency].filter(x=>x!==undefined&&x!==null&&x!==""))].map(x=><option key={x} value={x}>{x}</option>)}
                </Sel></div>
            </div>
            <div style={{...row2,marginBottom:16}}>
              <div><Label>Currency position</Label>
                <Sel value={company.currencyPosition||"before"} onChange={v=>patch({currencyPosition:v})}>
                  <option value="before">Before the amount</option>
                  <option value="after">After the amount</option>
                </Sel></div>
              <div><Label>Example</Label>
                <div style={{height:36,display:"flex",alignItems:"center",fontSize:14,fontWeight:600,color:C.slate[700]}}>{formatMoney(1234.5,{currency:company.currency??"Rs.",currencyPosition:company.currencyPosition||"before"})}</div></div>
            </div>
          </div>
        )}

        {/* ── TAX (GST / VAT) ── */}
        {vis("tax") && (()=>{
          const seg=(on,label,fn)=>(<button key={label} type="button" onClick={fn}
            style={{height:30,padding:"0 14px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[700]}}>{label}</button>);
          const tn=company.taxName||"GST";
          const rowSt={display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,padding:"10px 0",borderBottom:`1px solid ${C.slate[100]}`,flexWrap:"wrap"};
          const active=taxRates.filter(r=>r.isActive);
          return (
          <div data-sec="tax" style={{...panelSt,maxWidth:820}}>
            <div style={sectionTitle}>Tax ({tn})</div>
            <div style={helpTx}>Switch tax on if you charge GST, VAT or sales tax. The server keeps the tax rates and does the tax arithmetic, so every bill is checked the same way. Press Save Changes after changing the options; tax rates are saved at once. Only the Owner can change them.</div>
            <div style={rowSt}><div><div style={{fontWeight:600,fontSize:14}}>Charge tax on bills</div><div style={{fontSize:12.5,color:"var(--as-text-2)"}}>Off = no tax lines anywhere.</div></div>
              <div style={{display:"flex",gap:6}}>{seg(!!company.taxEnabled,"On",()=>patch({taxEnabled:true}))}{seg(!company.taxEnabled,"Off",()=>patch({taxEnabled:false}))}</div></div>
            <div style={rowSt}><div><div style={{fontWeight:600,fontSize:14}}>Tax name</div><div style={{fontSize:12.5,color:"var(--as-text-2)"}}>Printed on bills (up to 20 characters).</div></div>
              <div style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}}>
                {["GST","VAT","Sales Tax"].map(x=>seg(company.taxName===x,x,()=>patch({taxName:x})))}
                <div style={{width:130}}><Inp value={company.taxName||""} onChange={v=>patch({taxName:v||null})} placeholder="GST" /></div></div></div>
            <div style={rowSt}><div><div style={{fontWeight:600,fontSize:14}}>Prices already include tax</div><div style={{fontSize:12.5,color:"var(--as-text-2)"}}>Yes = the price you type is the total with tax; the tax is taken out of it. No = tax is added on top.</div></div>
              <div style={{display:"flex",gap:6}}>{seg(!!company.pricesIncludeTax,"Yes",()=>patch({pricesIncludeTax:true}))}{seg(!company.pricesIncludeTax,"No",()=>patch({pricesIncludeTax:false}))}</div></div>
            <div style={{...rowSt,alignItems:"flex-end"}}><div style={{flex:1,minWidth:220}}><Label>Your tax registration no. (NTN / STRN / GST / VAT no.)</Label>
              <Inp value={company.ntn||""} onChange={v=>patch({ntn:v})} placeholder="e.g. 1234567-8"/></div>
              <div style={{flex:1,minWidth:220}}><Label>Default tax rate</Label>
                <Sel value={company.defaultTaxRateId||""} onChange={v=>patch({defaultTaxRateId:v||null})}>
                  <option value="">None</option>
                  {active.map(r=><option key={r.id} value={r.id}>{r.name} ({r.rate}%)</option>)}
                </Sel></div></div>

            <div style={{...sectionTitle,marginTop:18}}>Tax rates</div>
            {taxMsg&&<div style={{background:"#fef2f2",border:"1px solid #fecaca",color:"#b91c1c",borderRadius:6,padding:"8px 12px",fontSize:13,marginBottom:10}}>{taxMsg}</div>}
            {taxRates.length===0&&<div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:10}}>No tax rates yet. Add one, for example "{tn} 17%" with the rate 17.</div>}
            {taxRates.map(r=>(
              <div key={r.id} style={{...rowSt,opacity:r.isActive?1:0.6}}>
                <div><span style={{fontWeight:600}}>{r.name}</span> <span style={{color:"var(--as-text-2)"}}>{r.rate}%</span>{!r.isActive&&<span style={{marginLeft:8,fontSize:12,color:"#b45309"}}>inactive</span>}{company.defaultTaxRateId===r.id&&<span style={{marginLeft:8,fontSize:12,color:"#15803d"}}>default</span>}</div>
                <div style={{display:"flex",gap:6}}>
                  <Btn onClick={()=>setTaxForm({id:r.id,name:r.name,rate:String(r.rate)})} variant="ghost" size="sm">Edit</Btn>
                  <Btn onClick={()=>runTax(()=>saveTaxRate({id:r.id,isActive:!r.isActive}))} variant="ghost" size="sm" disabled={taxBusy}>{r.isActive?"Deactivate":"Activate"}</Btn>
                  <Btn onClick={()=>{ if(window.confirm("Delete the tax rate \""+r.name+"\"? A rate that is in use can only be deactivated.")) runTax(()=>removeTaxRate(r.id)); }} variant="ghost" size="sm" disabled={taxBusy}>Delete</Btn>
                </div>
              </div>))}
            {!taxForm&&<div style={{marginTop:12}}><Btn onClick={()=>{ setTaxMsg(""); setTaxForm({name:"",rate:""}); }} variant="primary" size="md">Add tax rate</Btn></div>}
            {taxForm&&(
              <div style={{marginTop:12,padding:12,border:`1px solid ${C.slate[200]}`,borderRadius:8}}>
                <div style={{...row2,marginBottom:10}}>
                  <div><Label>Name</Label><Inp value={taxForm.name} onChange={v=>setTaxForm(f=>({...f,name:v}))} placeholder={tn+" 17%"}/></div>
                  <div><Label>Rate (percent, 0 to 100)</Label><Inp value={taxForm.rate} onChange={v=>setTaxForm(f=>({...f,rate:v}))} placeholder="17" /></div>
                </div>
                <div style={{display:"flex",gap:8}}>
                  <Btn onClick={async()=>{ const ok=await runTax(()=>saveTaxRate({...(taxForm.id?{id:taxForm.id}:{}),name:taxForm.name.trim(),rate:String(taxForm.rate).trim()})); if(ok) setTaxForm(null); }} variant="primary" size="md" disabled={taxBusy}>{taxForm.id?"Save rate":"Add rate"}</Btn>
                  <Btn onClick={()=>{ setTaxForm(null); setTaxMsg(""); }} variant="ghost" size="md">Cancel</Btn>
                </div>
              </div>)}
          </div>);
        })()}

        {/* ── BRANDING & PRINT ── */}
        {true && (
          <div style={gridWrap}>
            <div data-sec="print" style={sh("print",gridCard)}>
              <div style={cardTitle}>Logo & Header</div>
            <Label>Company Logo</Label>
            <div style={{display:"flex",alignItems:"center",gap:12,marginBottom:14}}>
              <div style={{width:90,height:90,borderRadius:8,border:`1px dashed ${C.slate[300]}`,
                display:"flex",alignItems:"center",justifyContent:"center",overflow:"hidden",flexShrink:0,background:C.slate[50]}}>
                {company.logo
                  ? <img src={company.logo} alt="logo" style={{width:"100%",height:"100%",objectFit:"contain"}}/>
                  : <span style={{fontSize:12,color:"var(--as-text-3)"}}>No Logo</span>}
              </div>
              <div>
                <label style={{display:"inline-block",height:30,lineHeight:"30px",padding:"0 12px",
                  borderRadius:6,background:C.indigo[600],color:"#fff",fontSize:13,fontWeight:600,
                  cursor:"pointer"}}>
                  Upload Logo
                  <input type="file" accept="image/*" onChange={onLogoSelect} style={{display:"none"}}/>
                </label>
                {company.logo && (
                  <Btn onClick={()=>patch({logo:""})} variant="ghost" size="xs" style={{marginLeft:8}}>Remove</Btn>
                )}
                {logoWarn && <div style={{fontSize:12.5,color:C.amber[600],marginTop:5}}>{logoWarn}</div>}
              </div>
            </div>

            <div style={{marginBottom:12}}>
              <Label>Bill Header Tagline (optional)</Label>
              <Inp value={company.headerTagline||""} onChange={v=>patch({headerTagline:v})}
                placeholder="e.g. Wholesale & Retail Distributors"/>
            </div>
            <div style={{marginBottom:0}}>
              <Label>Signature Line Label</Label>
              <Inp value={company.signatureLabel||"Authorized Signature"} onChange={v=>patch({signatureLabel:v})}
                placeholder="Authorized Signature"/>
            </div>

            </div>

            <div data-sec="print" style={sh("print",gridCard)}>
              <div style={cardTitle}>Footers & Terms</div>
            <div style={{marginBottom:12}}>
              <Label>Bill Footer / Terms & Conditions</Label>
              <textarea value={company.billTermsText||""} onChange={e=>patch({billTermsText:e.target.value})}
                placeholder="e.g. Goods once sold will not be returned. Payment due within 7 days."
                rows={3}
                style={{width:"100%",border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"8px 9px",
                  fontSize:13,color:"var(--as-text)",fontFamily:"inherit",resize:"vertical"}}
                onFocus={e=>e.target.style.borderColor=C.indigo[600]}
                onBlur={e=>e.target.style.borderColor=C.slate[200]}/>
            </div>
            <div style={{marginBottom:0}}>
              <Label>SOA Footer / Terms & Conditions</Label>
              <textarea value={company.soaTermsText||""} onChange={e=>patch({soaTermsText:e.target.value})}
                placeholder="e.g. This statement is system-generated and reflects the account as of print time."
                rows={3}
                style={{width:"100%",border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"8px 9px",
                  fontSize:13,color:"var(--as-text)",fontFamily:"inherit",resize:"vertical"}}
                onFocus={e=>e.target.style.borderColor=C.indigo[600]}
                onBlur={e=>e.target.style.borderColor=C.slate[200]}/>
            </div>
            </div>

            <div data-sec="print" style={sh("print",gridCard)}>
              <div style={cardTitle}>Print Defaults</div>
              <div style={helpTx}>Applies to every printed bill, statement and report.</div>
              <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,
                padding:"11px 13px",borderRadius:8,background:C.slate[50],border:`1px solid ${C.slate[100]}`,marginBottom:14}}>
                <div>
                  <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>Show logo on printouts</div>
                  <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:1}}>Turn off to save ink or when your paper is pre-printed</div>
                </div>
                <div onClick={()=>patch({printShowLogo: company.printShowLogo===false})}
                  style={{width:40,height:22,borderRadius:11,cursor:"pointer",flexShrink:0,
                    background:company.printShowLogo===false?C.slate[300]:C.indigo[600],position:"relative",transition:"background .15s"}}>
                  <div style={{position:"absolute",top:2,left:company.printShowLogo===false?2:20,width:18,height:18,borderRadius:8,background:"#fff",transition:"left .15s"}}/>
                </div>
              </div>
              <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",
                padding:"11px 13px",borderRadius:8,background:C.slate[50],border:`1px solid ${C.slate[100]}`}}>
                <div>
                  <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>Print A4 on save (default)</div>
                  <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:1}}>New Sale / Purchase Bills start with Print ticked; you can still untick it on any bill</div>
                </div>
                <div onClick={()=>patch({defaultPrintSize: company.defaultPrintSize==="a4"?"none":"a4"})}
                  style={{width:40,height:22,borderRadius:11,cursor:"pointer",flexShrink:0,
                    background:company.defaultPrintSize==="a4"?C.indigo[600]:C.slate[300],position:"relative",transition:"background .15s"}}>
                  <div style={{position:"absolute",top:2,left:company.defaultPrintSize==="a4"?20:2,width:18,height:18,borderRadius:8,background:"#fff",transition:"left .15s"}}/>
                </div>
              </div>
            </div>

            <div data-sec="display" style={sh("display",{...gridCard,gridColumn:"1 / -1"})}>
              <div style={cardTitle}>Preferences</div>
              <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(340px,1fr))",gap:14,alignItems:"start"}}>
            <div style={{marginBottom:0,display:"flex",alignItems:"center",justifyContent:"space-between",
              padding:"11px 13px",borderRadius:8,background:C.slate[50],border:`1px solid ${C.slate[100]}`}}>
              <div>
                <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>Sound Effects</div>
                <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:1}}>Play a short confirm sound on Save/Submit actions</div>
              </div>
              <div onClick={()=>patch({soundEnabled: company.soundEnabled===false})}
                style={{width:40,height:22,borderRadius:11,cursor:"pointer",flexShrink:0,
                  background: company.soundEnabled===false ? C.slate[200] : C.indigo[600],
                  position:"relative",transition:"background 0.15s"}}>
                <div style={{width:18,height:18,borderRadius:"50%",background:"#fff",position:"absolute",
                  top:2,left: company.soundEnabled===false ? 2 : 20,
                  boxShadow:"0 1px 3px rgba(0,0,0,0.25)",transition:"left 0.15s"}}/>
              </div>
            </div>

            <div style={{marginBottom:0,display:"flex",alignItems:"center",justifyContent:"space-between",
              padding:"11px 13px",borderRadius:8,background:C.slate[50],border:`1px solid ${C.slate[100]}`}}>
              <div>
                <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>Success Animation</div>
                <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:1}}>Show a short green check mark after a successful Save/Submit</div>
              </div>
              <div data-pt="success-anim-toggle" onClick={()=>patch({successAnim: company.successAnim===false})}
                style={{width:40,height:22,borderRadius:11,cursor:"pointer",flexShrink:0,
                  background: company.successAnim===false ? C.slate[200] : C.indigo[600],
                  position:"relative",transition:"background 0.15s"}}>
                <div style={{width:18,height:18,borderRadius:"50%",background:"#fff",position:"absolute",
                  top:2,left: company.successAnim===false ? 2 : 20,
                  boxShadow:"0 1px 3px rgba(0,0,0,0.25)",transition:"left 0.15s"}}/>
              </div>
            </div>

            {/* Previous Balance on printed Bills / Returns — one switch per document */}
            <div style={{marginBottom:0,padding:"11px 13px",borderRadius:8,background:C.slate[50],border:`1px solid ${C.slate[100]}`}}>
              <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>Previous Balance on Print</div>
              <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:1,marginBottom:10}}>
                ON = Previous Balance and Total Balance are printed. OFF = they are left out of that document.
              </div>
              {[
                {k:"saleBill",       label:"Sale Bill"},
                {k:"purchaseBill",   label:"Purchase Bill"},
                {k:"saleReturn",     label:"Sale Return"},
                {k:"purchaseReturn", label:"Purchase Return"},
              ].map(o=>{
                const on = company.printPrevBalance?.[o.k] !== false;
                return (
                  <div key={o.k} style={{display:"flex",alignItems:"center",justifyContent:"space-between",
                    padding:"8px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                    <span style={{fontSize:13,color:"var(--as-text)",fontWeight:500}}>{o.label}</span>
                    <div role="switch" aria-checked={on} aria-label={`${o.label} previous balance`}
                      onClick={()=>patch({printPrevBalance:{...(company.printPrevBalance||{}),[o.k]:!on}})}
                      style={{width:40,height:22,borderRadius:11,cursor:"pointer",flexShrink:0,
                        background:on?C.indigo[600]:C.slate[200],position:"relative",transition:"background 0.15s"}}>
                      <div style={{width:18,height:18,borderRadius:"50%",background:"#fff",position:"absolute",
                        top:2,left:on?20:2,boxShadow:"0 1px 3px rgba(0,0,0,0.25)",transition:"left 0.15s"}}/>
                    </div>
                  </div>
                );
              })}
            </div>

              </div>
            </div>

          </div>
        )}

        {/* ── DISPLAY & ALERTS ── */}
        {true && (
          <div style={gridWrap}>
            <div data-sec="display" style={sh("display",gridCard)}>
              <div style={cardTitle}>Display Size</div>
              <div style={helpTx}>Makes text and spacing across the whole software smaller or larger. It applies immediately. Normal suits a 150% Windows scaling laptop; pick Small or Extra Small if everything still looks big, or Large for a big monitor at 100%.{typeof window!=="undefined"&&window.devicePixelRatio?` Your screen scaling is about ${Math.round(window.devicePixelRatio*100)}%.`:""}</div>
              <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
                {[["xsmall","Extra Small"],["small","Small"],["normal","Normal"],["large","Large"],["xlarge","Extra Large"]].map(([k,l])=>{
                  const on=(company.displaySize||"normal")===k;
                  return <button key={k} type="button" onClick={()=>setDisplaySize(k)}
                    style={{height:34,padding:"0 18px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
                      border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[700]}}>{l}</button>;
                })}
              </div>
            </div>

            <div data-sec="display" style={sh("display",gridCard)}>
              <div style={cardTitle}>Default Date Range</div>
              <div style={helpTx}>The period that day-to-day lists (Cashbook, Bank History, Payments, Return History, Daily Activities) open on. Review screens such as Item Ledger, Bills Record, Expenses, P&L and Reports always open on This Month.</div>
              <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
                {[["today","Today"],["week","Last 7 Days"],["month","This Month"]].map(([k,l])=>{
                  const on=(company.defaultListRange||"today")===k;
                  return <button key={k} type="button" onClick={()=>patch({defaultListRange:k})}
                    style={{height:34,padding:"0 16px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
                      border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[700]}}>{l}</button>;
                })}
              </div>
            </div>

            <div data-sec="display" style={sh("display",gridCard)}>
              <div style={cardTitle}>List Style</div>
              <div style={helpTx}>How long lists (Inventory and others) are split. Modern shows the first 100 rows and a "Load more" button. Classic shows page numbers with 25, 50 or 100 rows per page.</div>
              <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
                {[["modern","Modern"],["classic","Classic"]].map(([k,l])=>{
                  const on=(company.listStyle||"modern")===k;
                  return <button key={k} type="button" onClick={()=>patch({listStyle:k})}
                    style={{height:34,padding:"0 16px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
                      border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[700]}}>{l}</button>;
                })}
              </div>
            </div>

            <div data-sec="display" style={sh("display",gridCard)}>
              <div style={cardTitle}>Short Numbers on Cards</div>
              <div style={helpTx}>On shows big card values in short form (100,000 as 100K, 1,250,000 as 1.25M). Hold a card to see the full number, release to go back. Off (default) shows the full number; text only gets smaller when it does not fit. Bank, Cashbook and Statement (SOA) screens always show full numbers.</div>
              <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
                {[[true,"On"],[false,"Off"]].map(([v,l])=>{
                  const on=(company.kpiShort===true)===v;
                  return <button key={String(v)} type="button" data-pt={`kpi-short-${v}`} onClick={()=>patch({kpiShort:v})}
                    style={{height:34,padding:"0 16px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
                      border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[700]}}>{l}</button>;
                })}
              </div>
            </div>

            <div data-sec="display" style={sh("display",gridCard)}>
              <div style={cardTitle}>Keyboard Shortcuts</div>
              <div style={helpTx}>See every shortcut of every module, with details. You can also press Ctrl+H anywhere.</div>
              <Btn onClick={()=>navigate&&navigate("hotkeys")} variant="primary" size="md">⌨ Open Hotkeys</Btn>
            </div>

            <div data-sec="items" style={sh("items",gridCard)}>
              <div style={cardTitle}>Stock Alert</div>
              <div style={helpTx}>Default low-stock level for every NEW item. Each item can still have its own level in its profile. Leave 0 for no default.</div>
              <Label>Default Low Stock Alert</Label>
              <Inp value={company.defaultLowAlert??""} onChange={v=>patch({defaultLowAlert:v.replace(/[^0-9]/g,"")})} placeholder="0"/>
              <div style={{display:"flex",alignItems:"center",gap:10,marginTop:10,flexWrap:"wrap"}}>
                <Btn onClick={applyDefaultAlert} variant="ghost" size="md" disabled={!(parseFloat(company.defaultLowAlert)>0)}>Apply to items without an alert</Btn>
                {alertMsg && <span style={{fontSize:13,color:C.green?.[600]||"#16A34A"}}>{alertMsg}</span>}
              </div>
            </div>

            <div data-sec="display" style={sh("display",gridCard)}>
              <div style={cardTitle}>Overdue Alert</div>
              <div style={helpTx}>The dashboard lists customers (and suppliers) who still have an open balance after this many days. The day count starts at the first bill after their last payment and restarts whenever they pay, including a payment made inside a bill. Set 0 to turn it off.</div>
              <Label>Overdue after (days)</Label>
              <Inp value={company.overdueDays??30} onChange={v=>patch({overdueDays:v===""?"":parseInt(v.replace(/[^0-9]/g,""),10)||0})} placeholder="30"/>
            </div>

            <div data-sec="items" style={sh("items",gridCard)}>
              <div style={cardTitle}>Expiry Alert</div>
              <div style={helpTx}>Items with Track Expiry show on the dashboard when a batch with stock is expired or will expire within this many days.</div>
              <Label>Alert before expiry (days)</Label>
              <Inp value={company.expiryAlertDays??30} onChange={v=>patch({expiryAlertDays:v===""?"":parseInt(v.replace(/[^0-9]/g,""),10)||0})} placeholder="30"/>
            </div>

            <div data-sec="display" style={sh("display",gridCard)}>
              <div style={cardTitle}>Backup Reminder</div>
              <div style={helpTx}>Shows a notice on the dashboard when your last backup is older than this many days. Set 0 to turn it off.</div>
              <Label>Remind me after (days)</Label>
              <Inp value={company.backupReminderDays??7} onChange={v=>patch({backupReminderDays:v===""?"":parseInt(v.replace(/[^0-9]/g,""),10)||0})} placeholder="7"/>
            </div>

            <div data-sec="parties" style={sh("parties",{...gridCard,gridColumn:"1 / -1"})}>
              <div style={cardTitle}>Customers & Suppliers Options</div>
              <div style={helpTx}>Both lists share these options. Every option can be switched off.</div>
              {(()=>{
                const pO={...PARTY_OPT_DEFAULTS,...(company.partyOpts||{})};
                const setP=(k,v)=>patch({partyOpts:{...(company.partyOpts||{}),[k]:v}});
                const oo=k=>(
                  <div style={{display:"flex",gap:6}}>
                    {[[true,"On"],[false,"Off"]].map(([v,l])=>{ const on=pO[k]===v; return (
                      <button key={String(v)} type="button" onClick={()=>setP(k,v)}
                        style={{height:30,padding:"0 14px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
                          border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[700]}}>{l}</button>); })}
                  </div>);
                const rows=[
                  ["Balance filter chips","Quick filters: Receivable, Payable, Settled, Over limit, Overdue.",oo("chips")],
                  ["Credit limit usage bar","Shows how much of the credit limit a customer has used, and the Over Credit Limit card.",oo("usage")],
                  ["Overdue tag and card","Marks parties unpaid for the overdue days set in Display & Alerts.",oo("overdue")],
                  ["Last Activity column","Date of the latest bill, payment or return.",oo("last")],
                  ["Quick action buttons","New Bill, Receive / Make Payment and WhatsApp Reminder buttons on each row.",oo("quick")],
                  ["Overview popup","Row menu > Overview: totals, last bill and payment, recent entries.",oo("overview")],
                  ["CSV export","Downloads the rows shown as a CSV file.",oo("csv")],
                  ["Print","Prints the rows shown as a list report.",oo("print")],
                  ["WhatsApp number and Notes fields","Two extra fields in the Add / Edit form. The WhatsApp number is used for reminders.",oo("extra")],
                ];
                return rows.map(([t,d,ctl])=>(
                  <div key={t} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:16,flexWrap:"wrap",padding:"10px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                    <div style={{flex:"1 1 320px",minWidth:0}}>
                      <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{t}</div>
                      <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:2}}>{d}</div>
                    </div>
                    <div>{ctl}</div>
                  </div>));
              })()}
            </div>

            <div data-sec="expenses" style={sh("expenses",{...gridCard,gridColumn:"1 / -1"})}>
              <div style={cardTitle}>Expenses & Assets Options</div>
              <div style={helpTx}>Shared by the Expenses and Assets modules. Cancel works only on the same day (see Payment Options). Press Save Changes after changing.</div>
              {(()=>{
                const eO={...EXP_OPT_DEFAULTS,...(company.expOpts||{})};
                const setE=(k,v)=>patch({expOpts:{...(company.expOpts||{}),[k]:v}});
                const sg=(k,opts)=>(
                  <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
                    {opts.map(([v,l])=>{ const on=eO[k]===v; return (
                      <button key={String(v)} type="button" onClick={()=>setE(k,v)}
                        style={{height:30,padding:"0 14px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
                          border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[700]}}>{l}</button>); })}
                  </div>);
                const oo=k=>sg(k,[[true,"On"],[false,"Off"]]);
                const wb=k=>sg(k,[["off","Off"],["warn","Warn"],["block","Block"]]);
                const rows=[
                  ["Paid To / Purchased From","Optional name field on every expense and asset (and Buyer on Sale Out).",oo("vendor")],
                  ["Ref No. field","Optional bill, cheque or transaction number.",oo("ref")],
                  ["Not enough cash or bank balance","Checked when a new entry is saved. Off, Warn or Block.",wb("funds")],
                  ["Duplicate entry today","Same category, amount and name already saved today. Off, Warn or Block.",wb("dup")],
                  ["Quick category buttons","The most used categories as one-click buttons on the entry form.",oo("quick")],
                  ["Summary cards","Total, Cash, Bank, Top Category and Entries cards (Assets: Active Value, Sold, Gain / Loss).",oo("kpi")],
                  ["By Category chart","Bars showing the biggest categories. Click a bar to filter.",oo("chart")],
                  ["CSV export","Downloads the rows shown as a CSV file.",oo("csv")],
                  ["Print list","Prints the rows shown as a list report.",oo("printList")],
                  ["Cancel with reason","Row menu > Cancel (and Cancel Sale for assets). The entry stays in the list as Cancelled.",oo("cancel")],
                ];
                return rows.map(([t,d,ctl])=>(
                  <div key={t} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:16,flexWrap:"wrap",padding:"10px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                    <div style={{flex:"1 1 320px",minWidth:0}}>
                      <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{t}</div>
                      <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:2}}>{d}</div>
                    </div>
                    <div>{ctl}</div>
                  </div>));
              })()}
            </div>

            <div data-sec="reports" style={sh("reports",{...gridCard,gridColumn:"1 / -1"})}>
              <div style={cardTitle}>Profit & Loss Options</div>
              <div style={helpTx}>Choose what the Profit & Loss page shows next to the statement. The statement and all figures never change. Press Save Changes after changing.</div>
              {(()=>{
                const pO={...PL_OPT_DEFAULTS,...(company.plOpts||{})};
                const setP=(k,v)=>patch({plOpts:{...(company.plOpts||{}),[k]:v}});
                const rows=[["Profit Trend chart","Small chart of Revenue, Expenses and Net Profit.","chart"],["Top Expenses","The five biggest expense categories as bars.","breakdown"],["Compare with previous period","A line under each summary card comparing with the period before.","compare"]];
                return rows.map(([t,d,k])=>(
                  <div key={k} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:16,flexWrap:"wrap",padding:"10px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                    <div style={{flex:"1 1 320px",minWidth:0}}><div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{t}</div><div style={{fontSize:13,color:"var(--as-text-2)",marginTop:2}}>{d}</div></div>
                    <div style={{display:"flex",gap:6}}>
                      {[[true,"On"],[false,"Off"]].map(([v,l])=>{ const on=pO[k]===v; return (
                        <button key={String(v)} type="button" onClick={()=>setP(k,v)} style={{height:30,padding:"0 14px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
                          border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[700]}}>{l}</button>); })}
                    </div>
                  </div>));
              })()}
            </div>

            <div data-sec="returns" style={sh("returns",{...gridCard,gridColumn:"1 / -1"})}>
              <div style={cardTitle}>Return Options</div>
              <div style={helpTx}>Shared by Sale Return and Purchase Return. Cancel works only on the same day (see Payment Options). Press Save Changes after changing.</div>
              {(()=>{
                const rO={...RET_OPT_DEFAULTS,...(company.retOpts||{})};
                const setR=(k,v)=>patch({retOpts:{...(company.retOpts||{}),[k]:v}});
                const sg=(k,opts)=>(
                  <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
                    {opts.map(([v,l])=>{ const on=rO[k]===v; return (
                      <button key={String(v)} type="button" onClick={()=>setR(k,v)}
                        style={{height:30,padding:"0 14px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
                          border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[700]}}>{l}</button>); })}
                  </div>);
                const oo=k=>sg(k,[[true,"On"],[false,"Off"]]);
                const rows=[
                  ["Recent bills list","Shows the latest bills under the search bar so a bill can be picked with one click.",oo("recent")],
                  ["Summary cards","Returns, Net Refund, Cash, Bank and Adjusted cards on the history page.",oo("kpi")],
                  ["Not enough cash or bank for the refund","Sale Return only. Checked when a new return is saved. Off, Warn or Block.",sg("funds",[["off","Off"],["warn","Warn"],["block","Block"]])],
                  ["Print A4 ticked by default","The Print A4 box on the return form starts ticked.",oo("printA4")],
                  ["CSV export","Downloads the rows shown on the history page.",oo("csv")],
                  ["Print list","Prints the rows shown on the history page.",oo("printList")],
                  ["Cancel with reason","Row menu > Cancel. The return stays in the history as Cancelled.",oo("cancel")],
                ];
                return rows.map(([t,d,ctl])=>(
                  <div key={t} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:16,flexWrap:"wrap",padding:"10px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                    <div style={{flex:"1 1 320px",minWidth:0}}>
                      <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{t}</div>
                      <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:2}}>{d}</div>
                    </div>
                    <div>{ctl}</div>
                  </div>));
              })()}
            </div>

            <div data-sec="dasti" style={sh("dasti",{...gridCard,gridColumn:"1 / -1"})}>
              <div style={cardTitle}>Dasti Options</div>
              <div style={helpTx}>Cancel works only on the same day (see Payment Options). Press Save Changes after changing.</div>
              {(()=>{
                const dO={...DASTI_OPT_DEFAULTS,...(company.dastiOpts||{})};
                const setD=(k,v)=>patch({dastiOpts:{...(company.dastiOpts||{}),[k]:v}});
                const sg=(k,opts)=>(
                  <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
                    {opts.map(([v,l])=>{ const on=dO[k]===v; return (
                      <button key={String(v)} type="button" onClick={()=>setD(k,v)}
                        style={{height:30,padding:"0 14px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
                          border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[700]}}>{l}</button>); })}
                  </div>);
                const oo=k=>sg(k,[[true,"On"],[false,"Off"]]);
                const wb=k=>sg(k,[["off","Off"],["warn","Warn"],["block","Block"]]);
                const rows=[
                  ["Summary cards","Cash to Receive, Cash to Pay, Net Cash and Open Entries on the Dasti page.",oo("kpi")],
                  ["Not enough cash to give","Checked when cash is given out. Off, Warn or Block.",wb("funds")],
                  ["Duplicate Dasti today","Same party, type and amount already saved today. Off, Warn or Block.",wb("dup")],
                  ["Overdue tag","Marks an open Dasti older than 30 days with OVERDUE.",oo("overdue")],
                  ["CSV export","Downloads the rows shown on Dasti History.",oo("csv")],
                  ["Print list","Prints the rows shown on Dasti History.",oo("printList")],
                  ["Cancel with reason","Row menu > Cancel, and Cancel on a return. Same day only.",oo("cancel")],
                ];
                return rows.map(([t,d,ctl])=>(
                  <div key={t} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:16,flexWrap:"wrap",padding:"10px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                    <div style={{flex:"1 1 320px",minWidth:0}}>
                      <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{t}</div>
                      <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:2}}>{d}</div>
                    </div>
                    <div>{ctl}</div>
                  </div>));
              })()}
            </div>

            <div data-sec="calculator" style={sh("calculator",{...gridCard,gridColumn:"1 / -1"})}>
              <div style={cardTitle}>Calculator Options</div>
              <div style={helpTx}>Options for the top bar calculator. Press Save Changes after changing.</div>
              {(()=>{
                const kO={...CALC_OPT_DEFAULTS,...(company.calcOpts||{})};
                const setK=(k,v)=>patch({calcOpts:{...(company.calcOpts||{}),[k]:v}});
                const oo=k=>(
                  <div style={{display:"flex",gap:6}}>
                    {[[true,"On"],[false,"Off"]].map(([v,l])=>{ const on=kO[k]===v; return (
                      <button key={String(v)} type="button" onClick={()=>setK(k,v)}
                        style={{height:30,padding:"0 14px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
                          border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[700]}}>{l}</button>); })}
                  </div>);
                const rows=[
                  ["History","The last 10 calculations, click one to use its result.",oo("history")],
                  ["Memory buttons","MC, MR, M+ and M− buttons.",oo("memory")],
                  ["Tax buttons","+ Tax and − Tax buttons that add or remove tax from the number on screen.",oo("tax")],
                  ["Key click sound","A soft click on every button.",oo("sound")],
                ];
                return (<>
                  {rows.map(([t,d,ctl])=>(
                    <div key={t} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:16,flexWrap:"wrap",padding:"10px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                      <div style={{flex:"1 1 320px",minWidth:0}}><div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{t}</div><div style={{fontSize:13,color:"var(--as-text-2)",marginTop:2}}>{d}</div></div>
                      <div>{ctl}</div>
                    </div>))}
                  <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:16,flexWrap:"wrap",padding:"10px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                    <div style={{flex:"1 1 320px",minWidth:0}}><div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>Tax rate (%)</div><div style={{fontSize:13,color:"var(--as-text-2)",marginTop:2}}>Used by the tax buttons. Default is 18.</div></div>
                    <input data-pt="calc-taxrate" type="number" min={0} max={100} value={kO.taxRate} onChange={e=>{ const v=parseFloat(e.target.value); setK("taxRate",isNaN(v)?0:Math.min(100,Math.max(0,v))); }}
                      style={{width:90,height:32,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:13}}/>
                  </div>
                </>);
              })()}
            </div>

            <div data-sec="staff" style={sh("staff",{...gridCard,gridColumn:"1 / -1"})}>
              <div style={cardTitle}>Staff & HR Options</div>
              <div style={helpTx}>Rules for employee sessions, attendance, salary and shifts. Press Save Changes after changing.</div>
              {(()=>{
                const sO={...STAFF_OPT_DEFAULTS,...(company.staffOpts||{})};
                const setS=(k,v)=>patch({staffOpts:{...(company.staffOpts||{}),[k]:v}});
                const btns=(k,opts)=>(
                  <div style={{display:"flex",gap:6}}>
                    {opts.map(([v,l])=>{ const on=sO[k]===v; return (
                      <button key={String(v)} type="button" data-pt={`so-${k}-${String(v)}`} onClick={()=>setS(k,v)}
                        style={{height:30,padding:"0 14px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
                          border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[700]}}>{l}</button>); })}
                  </div>);
                const OO=[[true,"On"],[false,"Off"]];
                const rows=[
                  ["Idle lock","Lock the screen after no activity. The employee types their password to continue. Alt+K locks at once.",btns("idleLock",OO)],
                  ["Idle lock for the Owner too","Off means only employee sessions lock.",btns("lockOwner",OO)],
                  ["Leave is paid","On means a Leave day does not reduce salary.",btns("paidLeave",OO)],
                  ["Unmarked attendance days count as","Days with no attendance mark up to today.",btns("unmarked",[["present","Present"],["absent","Absent"]])],
                  ["Daily rate of a monthly salary uses","Salary divided by the real days of the month, or always 30.",btns("monthDays",[["calendar","Calendar days"],["30","30 days"]])],
                  ["Sale bill needs an open shift","An employee cannot make a sale bill until they open their shift.",btns("shiftRequired",OO)],
                  ["Discount limit check","A bill with more discount than the employee's limit needs the Approval PIN.",btns("discLimit",OO)],
                  ["Below-cost check","A bill that sells an item below cost needs the Approval PIN.",btns("belowCost",OO)],
                  ["Employee can set the Statement (SOA) date","On means an employee can pick a statement date on a bill, payment or return. It changes only that party's account statement, never stock, cashbook or reports. Off means the date field is hidden for employees (the Owner has it whenever the picker is On in Settings > Payments).",btns("empSoaDate",OO)],
                  ["Hide cost and profit","Employees without the 'See cost price and profit' option do not see profit and average cost.",btns("hideCost",OO)],
                ];
                return (<>
                  {rows.map(([t,d,ctl])=>(
                    <div key={t} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:16,flexWrap:"wrap",padding:"10px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                      <div style={{flex:"1 1 320px",minWidth:0}}><div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{t}</div><div style={{fontSize:13,color:"var(--as-text-2)",marginTop:2}}>{d}</div></div>
                      <div>{ctl}</div>
                    </div>))}
                  <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:16,flexWrap:"wrap",padding:"10px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                    <div style={{flex:"1 1 320px",minWidth:0}}><div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>Lock after (minutes)</div><div style={{fontSize:13,color:"var(--as-text-2)",marginTop:2}}>Idle time before the screen locks.</div></div>
                    <input data-pt="so-idleMinutes" type="number" min={1} max={120} value={sO.idleMinutes} onChange={e=>{ const v=parseInt(e.target.value,10); setS("idleMinutes",isNaN(v)?5:Math.min(120,Math.max(1,v))); }}
                      style={{width:90,height:32,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:13}}/>
                  </div>
                </>);
              })()}
            </div>

            <div data-sec="display" style={sh("display",{...gridCard,gridColumn:"1 / -1"})}>
              <div style={cardTitle}>Sidebar Style</div>
              <div style={helpTx}>Choose how the side menu looks. Modern shows one sidebar for the whole app with grouped links, a search box and a collapse button. Classic keeps the two consoles. Press Save Changes after changing.</div>
              <div style={{display:"flex",gap:10,flexWrap:"wrap"}}>
                {[["classic","Classic","Customer and Supplier consoles, hover sidebar."],["modern","Modern","One sidebar, grouped links, search (Ctrl+K), collapse."]].map(([v,t,d])=>{ const on=(company.sidebarStyle||"classic")===v; return (
                  <button key={v} type="button" data-pt={"sb-style-"+v} onClick={()=>patch({sidebarStyle:v})}
                    style={{flex:"1 1 240px",textAlign:"left",padding:"12px 14px",borderRadius:8,cursor:"pointer",border:`2px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[50]:"#fff"}}>
                    <div style={{fontSize:13,fontWeight:700,color:on?C.indigo[700]:C.slate[800]}}>{t}{on?"  (selected)":""}</div>
                    <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:3}}>{d}</div>
                  </button>); })}
              </div>
            </div>

            <div data-sec="display" style={sh("display",{...gridCard,gridColumn:"1 / -1"})}>
              <div style={cardTitle}>Number Colours</div>
              <div style={helpTx}>Plain shows every amount and digit inside tables and lists in the normal text colour (a minus sign still shows negatives). Colourful shows green and red for money in and out. Cards at the top of each page keep their colours in both styles. Press Save Changes after changing.</div>
              <div style={{display:"flex",gap:10,flexWrap:"wrap"}}>
                {[["plain","Plain","One text colour for all values."],["colour","Colourful","Green and red values, as before."]].map(([v,t,d])=>{ const on=(company.numColors||"plain")===v; return (
                  <button key={v} type="button" data-pt={"numcol-"+v} onClick={()=>patch({numColors:v})}
                    style={{flex:"1 1 240px",textAlign:"left",padding:"12px 14px",borderRadius:8,cursor:"pointer",border:`2px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[50]:"#fff"}}>
                    <div style={{fontSize:13,fontWeight:700,color:on?C.indigo[700]:C.slate[800]}}>{t}{on?"  (selected)":""}</div>
                    <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:3}}>{d}</div>
                  </button>); })}
              </div>
            </div>

            <div data-sec="payments" style={sh("payments",{...gridCard,gridColumn:"1 / -1"})}>
              <div style={cardTitle}>Payment Options</div>
              <div style={helpTx}>Customer Payment and Supplier Payment share these options. Press Save Changes after changing.</div>
              {(()=>{
                const pO={...PAY_OPT_DEFAULTS,...(company.payOpts||{})};
                const setP=(k,v)=>patch({payOpts:{...(company.payOpts||{}),[k]:v}});
                const sg=(k,opts)=>(
                  <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
                    {opts.map(([v,l])=>{ const on=pO[k]===v; return (
                      <button key={String(v)} type="button" onClick={()=>setP(k,v)}
                        style={{height:30,padding:"0 14px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
                          border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[700]}}>{l}</button>); })}
                  </div>);
                const oo=k=>sg(k,[[true,"On"],[false,"Off"]]);
                const wb=k=>sg(k,[["off","Off"],["warn","Warn"],["block","Block"]]);
                const rows=[
                  ["Statement (SOA) date picker","On shows a small SOA date field on bills, payments and returns. It can only go back (never later than the entry date) and changes only that party's account statement. Off (default) hides it everywhere.",
                    <div key="soaOn" style={{display:"flex",gap:6}}>{[[true,"On"],[false,"Off"]].map(([v,l])=>{ const on=(company.soaOn===true)===v; return (
                      <button key={String(v)} type="button" data-pt={`soa-on-${v}`} onClick={()=>patch({soaOn:v})}
                        style={{height:30,padding:"0 14px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[700]}}>{l}</button>); })}</div>],
                  ["Overpayment","Off = no check. Warn = an amber notice when the payment is more than the balance. Block = the payment cannot be saved.",wb("overpay")],
                  ["Not enough cash or bank balance","Checked when money is paid out. Off, Warn or Block.",wb("funds")],
                  ["Duplicate payment today","Same party, same mode and same amount already saved today. Off, Warn or Block.",wb("dup")],
                  ["Full Balance button","One click fills the amount with the full balance.",oo("quick")],
                  ["Ref No. field","Optional field shown when the payment goes to a bank.",oo("ref")],
                  ["Summary cards in History","Received, Sent, Net, Discount and Transactions cards.",oo("kpi")],
                  ["CSV export","Downloads the History rows shown as a CSV file.",oo("csv")],
                  ["Print list","Prints the History rows shown as a list report.",oo("printList")],
                  ["Cancel payment with reason","Row menu > Cancel. The payment is kept in History as Cancelled.",oo("cancel")],
                  ["Cancel / Reverse only on the same day","Applies to payments, bills and bank reversals. Older entries need a return or a correcting entry.",oo("sameDay")],
                  ["Previous and New Balance on receipt","Shows the party balance before and after the payment on the printed receipt.",oo("recBal")],
                  ["Print on submit (default)","The choice that is ticked when the page opens. A4 or 80mm prints when the payment is saved.",sg("printDefault",[["none","None"],["a4","A4"],["80","80mm"]])],
                ];
                return rows.map(([t,d,ctl])=>(
                  <div key={t} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:16,flexWrap:"wrap",padding:"10px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                    <div style={{flex:"1 1 320px",minWidth:0}}>
                      <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{t}</div>
                      <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:2}}>{d}</div>
                    </div>
                    <div>{ctl}</div>
                  </div>));
              })()}
            </div>

            <div data-sec="reports" style={sh("reports",{...gridCard,gridColumn:"1 / -1"})}>
              <div style={cardTitle}>Reports Options</div>
              <div style={helpTx}>Every option below can be switched off.</div>
              {(()=>{
                const rO={...REP_OPT_DEFAULTS,...(company.repOpts||{})};
                const setR=(k,v)=>patch({repOpts:{...(company.repOpts||{}),[k]:v}});
                const oo=k=>(
                  <div style={{display:"flex",gap:6}}>
                    {[[true,"On"],[false,"Off"]].map(([v,l])=>{ const on=rO[k]===v; return (
                      <button key={String(v)} type="button" onClick={()=>setR(k,v)}
                        style={{height:30,padding:"0 14px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
                          border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[700]}}>{l}</button>); })}
                  </div>);
                const rows=[
                  ["Comparison with previous period","The small line under each key figure.",oo("compare")],
                  ["Charts section","The Daily / Monthly / Yearly trend chart.",oo("charts")],
                  ["Charts open by default","Turn off to open Reports with the chart hidden, so the table starts higher.",oo("chartsOpen")],
                  ["Profit column and Gross Profit","Profit per bill (Sale Report) and per item. Turn off to hide profit from the screen and print.",oo("profitCol")],
                  ["Show cancelled bills option","Lets you show cancelled bills (faded, never counted in totals).",oo("cancelled")],
                  ["Paid / Partial / Unpaid stamp","The stamp beside the bill number in Sale and Purchase reports.",oo("stamp")],
                  ["Click to open bill or return","Click a bill number, return ref or customer name to open its detail.",oo("click")],
                  ["Sort by column","Click a column heading to sort.",oo("sort")],
                  ["Search box","Search name, number or amount.",oo("search")],
                  ["Party / category filter","Drop-down to report on one customer, supplier or category.",oo("party")],
                  ["CSV export","Downloads the rows shown as a CSV file.",oo("csv")],
                  ["Expense and Payments reports","Two extra tabs.",oo("extra")],
                ];
                return rows.map(([t,d,ctl])=>(
                  <div key={t} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:16,flexWrap:"wrap",padding:"10px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                    <div style={{flex:"1 1 320px",minWidth:0}}>
                      <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{t}</div>
                      <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:2}}>{d}</div>
                    </div>
                    <div>{ctl}</div>
                  </div>));
              })()}
            </div>

            <div data-sec="dashboard" style={sh("dashboard",{...gridCard,gridColumn:"1 / -1"})}>
              <div style={cardTitle}>Dashboard Options</div>
              <div style={helpTx}>Choose what the Customer and Supplier dashboards show. Every option below can be switched off.</div>
              {(()=>{
                const dO={...DASH_OPT_DEFAULTS,...(company.dashOpts||{})};
                const setD=(k,v)=>patch({dashOpts:{...(company.dashOpts||{}),[k]:v}});
                const btn=(on,l,fn)=>(<button key={l} type="button" onClick={fn}
                  style={{height:30,padding:"0 14px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
                    border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[700]}}>{l}</button>);
                const oo=k=>(<div style={{display:"flex",gap:6}}>{[[true,"On"],[false,"Off"]].map(([v,l])=>btn(dO[k]===v,l,()=>setD(k,v)))}</div>);
                const dp=company.dashPeriod||"today";
                const rows=[
                  ["Period selector","Today / 7 Days / Month / Year buttons above the key figures. Off keeps the default period below.",oo("period")],
                  ["Comparison with previous period","The small line under each figure (for example +12% vs yesterday).",oo("compare")],
                  ["Net Profit / Loss card","Net profit for the period, taken from the Profit & Loss report. Shows Net Loss in red when negative. Turn off to hide profit from the screen.",oo("profit")],
                  ["Receivable / Payable card","Total balance customers owe you, or you owe suppliers, right now.",oo("recv")],
                  ["Bank card","Total bank balance next to Cash in Hand.",oo("bank")],
                  ["Quick Access buttons","The row of shortcut buttons.",oo("quick")],
                  ["Trend chart","Line chart of sales and expenses (or purchases and returns).",oo("trend")],
                  ["Top customers / items list","Top 5 by sales or purchase.",oo("top")],
                  ["Needs attention","Overdue balances, low stock and expiry in one list.",oo("attention")],
                  ["Recent Activity","The latest entries from Daily Activities.",oo("activity")],
                  ["Money Position chart","Cash, bank, receivable and payable at a glance.",oo("money")],
                  ["Top Receivables / Payables","The five biggest open balances.",oo("owed")],
                  ["Default period","The period the dashboard opens on.",<div style={{display:"flex",gap:6,flexWrap:"wrap"}}>{DASH_PERIODS.map(([k,l])=>btn(dp===k,l,()=>patch({dashPeriod:k})))}</div>],
                ];
                return rows.map(([t,d,ctl])=>(
                  <div key={t} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:16,flexWrap:"wrap",padding:"10px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                    <div style={{flex:"1 1 320px",minWidth:0}}>
                      <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{t}</div>
                      <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:2}}>{d}</div>
                    </div>
                    <div>{ctl}</div>
                  </div>));
              })()}
            </div>

            <div data-sec="bills" style={sh("bills",{...gridCard,gridColumn:"1 / -1"})}>
              <div style={cardTitle}>Bill Options (Sale Bill & Purchase Bill)</div>
              <div style={helpTx}>Every option below can be switched off. Press Save Changes after changing.</div>
              {(()=>{
                const bo={...BILL_OPT_DEFAULTS,...(company.billOpts||{})};
                const setO=(k,v)=>patch({billOpts:{...(company.billOpts||{}),[k]:v}});
                const seg=(k,opts)=>(
                  <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
                    {opts.map(([v,l])=>{ const on=bo[k]===v; return (
                      <button key={String(v)} type="button" onClick={()=>setO(k,v)}
                        style={{height:30,padding:"0 14px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
                          border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[700]}}>{l}</button>); })}
                  </div>);
                const onOff=k=>seg(k,[[true,"On"],[false,"Off"]]);
                const rows=[
                  ["Hold & Held Bills","Park a half-made bill and serve the next customer. Parked bills stay saved until you resume or delete them.",onOff("holdDraft")],
                  ["Auto-recover unsaved bill","If the power goes or the page closes before saving, the bill is offered back the next time you open the form.",onOff("autoRecover")],
                  ["Keyboard flow","Arrow keys + Enter to pick an item, Enter moves Qty → Rate → Add, and the cursor returns to Search Stock.",onOff("keyboardFlow")],
                  ["Credit limit on Sale Bill","Off = no check. Warn = amber notice only. Block = the bill cannot be saved when the customer would go over the limit.",seg("creditLimitMode",[["off","Off"],["warn","Warn"],["block","Block"]])],
                  ["Show last sold rate","Shows what this customer paid for the selected item last time (tap to use it).",onOff("lastSoldRate")],
                  ["After saving a bill","Success screen (print, WhatsApp, repeat) or start a fresh bill straight away.",seg("afterSave",[["screen","Success screen"],["new","New bill"]])],
                  ["WhatsApp button","Adds a Share on WhatsApp button to the Sale Bill success screen.",<div style={{display:"flex",gap:10,alignItems:"center",flexWrap:"wrap"}}>{onOff("waShare")}<span style={{fontSize:13,color:"var(--as-text-2)"}}>Country code</span><div style={{width:70}}><Inp value={bo.waCountry} onChange={v=>setO("waCountry",v.replace(/[^0-9]/g,"").slice(0,4))} placeholder="92"/></div></div>],
                  ["Price levels","Retail, Wholesale and Special prices on each item, and a default price level on each customer. The Sale Bill picks the customer's level automatically.",onOff("priceLevels")],
                  ["Due date on bills","Optional due date on Sale and Purchase Bills that are not fully paid. Shown in the Bills Record and on the print.",onOff("dueDate")],
                  ["Recent purchase rates","Shows the last 3 purchase rates of the selected item on the Purchase Bill (tap to use).",onOff("recentRates")],
                  ["Purchase from Reorder list","Adds a Create Purchase Bill button to Inventory (Low stock only) that fills the Purchase Bill with the items to reorder.",onOff("reorderToBill")],
                  ["Delivery / extra charges (Sale Bill)","Adds a Delivery / Extra Charges amount to the Sale Bill. It is added to the bill total after the discount, so the customer balance, profit and Financial all include it.",onOff("extraCharges")],
                  ["Cost changed → sale price hint","On the Purchase Bill, when an item's purchase rate differs from its last rate and the sale price was not changed, shows the sale price that keeps the same markup, with a Use button.",onOff("costSuggest")],
                  ["Purchase Orders","Adds a Purchase Order module to the Supplier Console (order from a supplier, then Receive into a Purchase Bill). An order never changes stock or accounts by itself.",onOff("purchaseOrders")],
                  ["Bill layout (Sale & Purchase Bill)","Modern = search bar on top, clean cart, and a Total card on the right that stays in view. Classic = the earlier three-panel layout (new colours, same positions).",seg("billLayout",[["modern","Modern"],["classic","Classic"]])],
                  ["Sale Bill style","Standard = the Modern / Classic layout chosen above. Quick POS = a counter screen for fast billing: big scan box, top-selling tiles, quantity buttons, cash received with change, walk-in sales and F-keys (F2 customer, F4 discount, F8 save, F9 hold). Same stock, ledger and numbers as the Standard bill.",seg("saleStyle",[["standard","Standard"],["pos","Quick POS"]])],
                  ["Quick POS receipt","What is printed when a Quick POS bill is saved (80mm / 58mm are thermal paper).",seg("posPrint",[["none","No print"],["80","80mm"],["58","58mm"],["a4","A4"]])],
                  ["Quick POS item tiles","Shows your top-selling items (last 90 days) as tap-to-add tiles, with category buttons.",onOff("posTiles")],
                  ["Split payment style","Modern = a Split Payment link that opens a popup for cash and bank rows. Classic = the bank rows are shown directly under the Bank Amount field.",seg("splitStyle",[["modal","Modern (popup)"],["inline","Classic (inline)"]])],
                  ["Supplier invoice no.","Adds a Supplier Invoice No. field to the Purchase Bill.",onOff("supInvoice")],
                  ["Duplicate supplier invoice","When the same invoice no. is already recorded for the same supplier: Off = ignore, Warn = ask to submit again, Block = cannot save.",seg("dupInvoice",[["off","Off"],["warn","Warn"],["block","Block"]])],
                ];
                return (
                  <div style={{display:"flex",gap:20,alignItems:"flex-start",flexWrap:"wrap"}}>
                    <div style={{flex:"1 1 460px",minWidth:0}}>
                      {rows.map(([t,d,ctl])=>(
                        <div key={t} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:16,flexWrap:"wrap",padding:"10px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                          <div style={{flex:"1 1 280px",minWidth:0}}>
                            <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{t}</div>
                            <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:2}}>{d}</div>
                          </div>
                          <div>{ctl}</div>
                        </div>))}
                    </div>
                    <div style={{flex:"0 0 380px",maxWidth:"100%",position:"sticky",top:8}}><BillPreview bo={bo}/></div>
                  </div>);
              })()}
            </div>

            <div data-sec="cashbook" style={sh("cashbook",{...gridCard,gridColumn:"1 / -1"})}>
              <div style={cardTitle}>Cashbook Options</div>
              <div style={helpTx}>Every option below can be switched off. Press Save Changes after changing.</div>
              {(()=>{
                const co={...CB_OPT_DEFAULTS,...(company.cashOpts||{})};
                const setC=(k,v)=>patch({cashOpts:{...(company.cashOpts||{}),[k]:v}});
                const sg=(k,opts)=>(
                  <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
                    {opts.map(([v,l])=>{ const on=co[k]===v; return (
                      <button key={String(v)} type="button" onClick={()=>setC(k,v)}
                        style={{height:30,padding:"0 14px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
                          border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[700]}}>{l}</button>); })}
                  </div>);
                const oo=k=>sg(k,[[true,"On"],[false,"Off"]]);
                const rows=[
                  ["Cashbook layout","Modern = a blue title bar and a rounded toolbar card above the list. Classic = the earlier plain layout. Both have the same features and the same four cards (Opening Balance, Cash In, Cash Out, Closing Balance).",sg("layout",[["modern","Modern"],["classic","Classic"]])],
                  ["Click a transaction to open its source","Clicking the transaction name opens the bill, or the module that made the entry.",oo("source")],
                  ["Shortcut buttons","Three buttons on the Cashbook toolbar: + Investment, − Withdrawal and Bank Deposit / Withdraw. Each opens that page.",oo("links")],
                  ["Print voucher (Slip)","A Slip button on every row prints a small cash receipt or payment voucher with the amount in words and signature lines.",oo("slip")],
                  ["Compare with previous period","Under Cash In and Cash Out, shows the change against yesterday (or the previous period of the same length).",oo("compare")],
                  ["Day Summary opens Day Report","In a date range, clicking a Day Summary row opens the Day Report for that day.",oo("dayReport")],
                ];
                return rows.map(([t,d,ctl])=>(
                  <div key={t} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:16,flexWrap:"wrap",padding:"10px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                    <div style={{flex:"1 1 320px",minWidth:0}}>
                      <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{t}</div>
                      <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:2}}>{d}</div>
                    </div>
                    <div>{ctl}</div>
                  </div>));
              })()}
            </div>

            <div data-sec="parties" style={sh("parties",{...gridCard,gridColumn:"1 / -1"})}>
              <div style={cardTitle}>Statement (SOA) Options</div>
              <div style={helpTx}>Customer and Supplier statements. Every option below can be switched off. Press Save Changes after changing.</div>
              {(()=>{
                const so={...SOA_OPT_DEFAULTS,...(company.soaOpts||{})};
                const setS=(k,v)=>patch({soaOpts:{...(company.soaOpts||{}),[k]:v}});
                const oo=k=>(
                  <div style={{display:"flex",gap:6}}>
                    {[[true,"On"],[false,"Off"]].map(([v,l])=>{ const on=so[k]===v; return (
                      <button key={String(v)} type="button" onClick={()=>setS(k,v)}
                        style={{height:30,padding:"0 14px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
                          border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[700]}}>{l}</button>); })}
                  </div>);
                const rows=[
                  ["Balance b/f row","When a From Date is set, shows the balance brought forward from before that date so the running balance stays correct.",oo("opening")],
                  ["Merge bill and its payment","A bill and the payment made inside that same bill show as one row (Debit = bill, Credit = paid). Display only; cashbook and bank entries stay separate.",oo("merge")],
                  ["Verify Balance button","Checks that the statement total matches the account balance and reports any difference. Changes nothing.",oo("verify")],
                  ["Type chips","Chips to show only Invoices, Payments, Returns or Notes.",oo("chips")],
                  ["Paid / Partial / Unpaid stamp","A small stamp next to the invoice number showing the bill status when it was saved.",oo("stamp")],
                  ["Credit limit bar (Customer)","Shows how much of the customer's credit limit is used.",oo("creditBar")],
                  ["Receive / Make Payment button","Opens the payment page with this party already selected.",oo("payBtn")],
                  ["WhatsApp reminder (Customer)","Prepares a payment reminder message with the current balance.",oo("waRemind")],
                  ["Edit / Delete notes","A note can be edited or deleted only on the day it was written. Deleted notes are kept in a log.",oo("noteEdit")],
                  ["CSV export","Downloads the rows shown on the statement as a CSV file.",oo("csv")],
                  ["Sticky header","Column headings stay visible while scrolling a long statement.",oo("sticky")],
                ];
                return rows.map(([t,d,ctl])=>(
                  <div key={t} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:16,flexWrap:"wrap",padding:"10px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                    <div style={{flex:"1 1 320px",minWidth:0}}>
                      <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{t}</div>
                      <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:2}}>{d}</div>
                    </div>
                    <div>{ctl}</div>
                  </div>));
              })()}
            </div>

            <div data-sec="reports" style={sh("reports",{...gridCard,gridColumn:"1 / -1"})}>
              <div style={cardTitle}>Daily Activities Options</div>
              <div style={helpTx}>The day book of every entry. Each option below can be switched off.</div>
              {(()=>{
                const dO={...DA_OPT_DEFAULTS,...(company.dayOpts||{})};
                const setD=(k,v)=>patch({dayOpts:{...(company.dayOpts||{}),[k]:v}});
                const oo=k=>(
                  <div style={{display:"flex",gap:6}}>
                    {[[true,"On"],[false,"Off"]].map(([v,l])=>{ const on=dO[k]===v; return (
                      <button key={String(v)} type="button" onClick={()=>setD(k,v)}
                        style={{height:30,padding:"0 14px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
                          border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[700]}}>{l}</button>); })}
                  </div>);
                const rows=[
                  ["Cancelled bills","Shows a cancelled bill with a Cancelled stamp and the reversal entry on the day it was cancelled.",oo("cancelled")],
                  ["Bank deposits, withdrawals, transfers","Shows these bank movements (and their reversals) in the feed.",oo("bankRows")],
                  ["Stock audit adjustments","Shows audit gains and losses (value only, no cash).",oo("audit")],
                  ["Type chips","Quick filter: Sales, Purchases, Returns, Payments, Expenses, Other.",oo("chips")],
                  ["Search box","Search by title, account, bank or amount.",oo("search")],
                  ["Summary boxes","Count and amount of Sales, Purchases, Returns, Payments and Expenses under the table.",oo("summary")],
                  ["CSV export","Downloads the rows shown as a CSV file.",oo("csv")],
                  ["Print","Prints the rows shown as a list report.",oo("print")],
                ];
                return rows.map(([t,d,ctl])=>(
                  <div key={t} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:16,flexWrap:"wrap",padding:"10px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                    <div style={{flex:"1 1 320px",minWidth:0}}>
                      <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{t}</div>
                      <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:2}}>{d}</div>
                    </div>
                    <div>{ctl}</div>
                  </div>));
              })()}
            </div>

            <div data-sec="banks" style={sh("banks",{...gridCard,gridColumn:"1 / -1"})}>
              <div style={cardTitle}>Bank Options</div>
              <div style={helpTx}>Every option below can be switched off. Press Save Changes after changing.</div>
              {(()=>{
                const bko={...BK_OPT_DEFAULTS,...(company.bankOpts||{})};
                const setB=(k,v)=>patch({bankOpts:{...(company.bankOpts||{}),[k]:v}});
                const sg=(k,opts)=>(
                  <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
                    {opts.map(([v,l])=>{ const on=bko[k]===v; return (
                      <button key={String(v)} type="button" onClick={()=>setB(k,v)}
                        style={{height:30,padding:"0 14px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
                          border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":C.slate[700]}}>{l}</button>); })}
                  </div>);
                const oo=k=>sg(k,[[true,"On"],[false,"Off"]]);
                const rows=[
                  ["Bank list layout","Modern = one card per bank (balance, today in/out, last activity). Classic = a table with the same details.",sg("layout",[["modern","Modern"],["classic","Classic"]])],
                  ["Negative balance rule","When a withdrawal or bank transfer would take a bank below zero: Off = allow, Warn = ask to press Submit again, Block = do not allow.",sg("negative",[["off","Off"],["warn","Warn"],["block","Block"]])],
                  ["Search and filters","Search box and All / Active / Inactive chips on the bank list, and search, In / Out chips and type filter on a bank's history.",oo("search")],
                  ["Click a transaction to open its source","In a bank's history, clicking the transaction name opens the bill, or the module that made the entry.",oo("source")],
                  ["Print voucher (Slip)","A Slip button on every history row prints a bank receipt or payment voucher.",oo("slip")],
                  ["Compare with previous period","Under Money In and Money Out in a bank's history, shows the change against the previous period of the same length.",oo("compare")],
                  ["Reverse an entry","Cash Deposit, Cash Withdrawal and Bank Transfer rows get a Reverse button. A reason is required and nothing is deleted.",oo("reverse")],
                  ["Verify Balances","Shows a Verify Balances button and a warning (with a Fix button) when a bank balance does not match the total of its history.",oo("verify")],
                ];
                return rows.map(([t,d,ctl])=>(
                  <div key={t} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:16,flexWrap:"wrap",padding:"10px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                    <div style={{flex:"1 1 320px",minWidth:0}}>
                      <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{t}</div>
                      <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:2}}>{d}</div>
                    </div>
                    <div>{ctl}</div>
                  </div>));
              })()}
            </div>

          </div>
        )}

        {/* ── NUMBERING & FORMAT ── */}
        {vis("numbering") && (
          <div style={{...panelSt,maxWidth:820}}>
            <div style={sectionTitle}>Numbering & Format</div>

            <div style={{...row3,marginBottom:12}}>
              <div><Label>Sale Invoice Prefix</Label>
                <Inp value={company.numbering?.salePrefix||"INV"} onChange={v=>patchNum({salePrefix:v.toUpperCase()})} placeholder="INV"/></div>
              <div><Label>Purchase Bill Prefix</Label>
                <Inp value={company.numbering?.purchasePrefix||"PUR"} onChange={v=>patchNum({purchasePrefix:v.toUpperCase()})} placeholder="PUR"/></div>
              <div><Label>Quotation Prefix</Label>
                <Inp value={company.numbering?.quotationPrefix||"QTN"} onChange={v=>patchNum({quotationPrefix:v.toUpperCase()})} placeholder="QTN"/></div>
            </div>
            <div style={{...row2,marginBottom:6}}>
              <div><Label>Number Digits</Label>
                <Sel value={String(company.numbering?.padLength||4)} onChange={v=>patchNum({padLength:Number(v)})}>
                  <option value="3">3 (e.g. 001)</option>
                  <option value="4">4 (e.g. 0001)</option>
                  <option value="5">5 (e.g. 00001)</option>
                </Sel></div>
              <div><Label>Date Display Format</Label>
                <Sel value={company.dateFormat||"DD MMM YYYY"} onChange={v=>patch({dateFormat:v})}>
                  <option value="DD MMM YYYY">02 Jul 2026</option>
                  <option value="DD-MM-YYYY">02-07-2026</option>
                  <option value="MM-DD-YYYY">07-02-2026</option>
                  <option value="YYYY-MM-DD">2026-07-02</option>
                </Sel></div>
            </div>
            <div style={{fontSize:12.5,color:"var(--as-text-3)",marginBottom:16}}>
              Preview: <strong style={{color:"var(--as-text-2)"}}>{company.numbering?.salePrefix||"INV"}-{String(1).padStart(company.numbering?.padLength||4,"0")}</strong>
              {"  ·  "}
              <strong style={{color:"var(--as-text-2)"}}>{fmtDate(todayS())}</strong>
            </div>
          </div>
        )}

        {/* ── SECURITY ── */}
        {vis("costing") && <CostingSettings onBackup={doExport} fyMonth={company.fyStartMonth||1}
          onFyMonth={async m=>{ const r=await saveCompanyOptions({...DB.getObj("company"),fyStartMonth:m}); if(!r.ok){ showNotice({title:"Not saved",msg:r.error}); return; } patch({fyStartMonth:m}); }}/>}

        {vis("security") && (
          <div style={gridWrap}>
          <div style={gridCard}>
            <div style={sectionTitle}>Login Credentials</div>
            <div style={helpTx}>Change the username and password used to sign in to this software.</div>
            <div style={{...row2,marginBottom:12}}>
              <div><Label>Current Password</Label>
                <Inp value={pwForm.oldPass} onChange={v=>setPwForm(p=>({...p,oldPass:v}))} type="password" placeholder="Current Password"/></div>
              <div><Label>Username</Label>
                <Inp value={pwForm.newUser} onChange={v=>setPwForm(p=>({...p,newUser:v}))} placeholder="Username"/></div>
            </div>
            <div style={{...row2,marginBottom:12}}>
              <div><Label>New Password</Label>
                <Inp value={pwForm.newPass} onChange={v=>setPwForm(p=>({...p,newPass:v}))} type="password" placeholder="New Password"/></div>
              <div><Label>Confirm New Password</Label>
                <Inp value={pwForm.confirm} onChange={v=>setPwForm(p=>({...p,confirm:v}))} type="password" placeholder="Confirm Password"/></div>
            </div>
            {pwMsg.text && (
              <div style={{fontSize:13,fontWeight:600,marginBottom:12,
                color:pwMsg.type==="ok"?C.green[700]:C.red[600]}}>{pwMsg.text}</div>
            )}
            {pwForm.newPass && <div style={{fontSize:13,marginBottom:12,color:"var(--as-text-2)"}}>Strength: <strong style={{color:passwordStrength(pwForm.newPass).score===1?C.red[600]:passwordStrength(pwForm.newPass).score===2?C.amber[600]:C.green[700]}}>{passwordStrength(pwForm.newPass).label}</strong></div>}
            <Btn onClick={changePassword} variant="primary" size="md">Update Password</Btn>
          </div>

          <div style={gridCard}>
            <div style={sectionTitle}>Recovery Key</div>
            <div style={helpTx}>The recovery key is the only way to reset the login password if it is forgotten. Creating a new key cancels the old one.</div>
            <div style={{marginBottom:12}}><Label>Current Password</Label>
              <Inp value={rkPass} onChange={setRkPass} type="password" placeholder="Current Password"/></div>
            {rkKey && <div style={{fontFamily:"'Inter',system-ui,sans-serif",fontSize:20,fontWeight:700,letterSpacing:2,color:C.indigo[600],background:C.indigo[50],
              border:`1px dashed ${C.indigo[300]}`,borderRadius:8,padding:"12px 10px",textAlign:"center",marginBottom:12,userSelect:"all"}}>{rkKey}</div>}
            {rkMsg.text && (
              <div style={{fontSize:13,fontWeight:600,marginBottom:12,color:rkMsg.type==="ok"?C.green[700]:C.red[600]}}>{rkMsg.text}</div>
            )}
            <Btn onClick={makeRecKey} variant="primary" size="md">Create New Recovery Key</Btn>
          </div>

          <div style={{...gridCard,gridColumn:"1 / -1"}}>
            <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:16}}>
              <div style={{...sectionTitle,marginBottom:0}}>Day Lock & Owner Password</div>
              <span style={{fontSize:12.5,fontWeight:700,padding:"3px 10px",borderRadius:12,background:"#DCFCE7",color:C.green[700]}}>Always On</span>
            </div>
            <div style={helpTx}>
              Entries from previous days are always locked. Only the Owner can reopen a day, by entering the Owner password.
              A reopened day locks itself again after {REOPEN_MIN} minutes.
            </div>
            {hasLockPass && (
              <div style={{marginBottom:12}}>
                <Label>Current Owner Password</Label>
                <Inp value={lockForm.current} onChange={v=>setLockForm(p=>({...p,current:v}))} type="password" placeholder="Current Owner Password"/>
              </div>
            )}
            <div style={{...row2,marginBottom:12}}>
              <div><Label>{hasLockPass?"New Owner Password":"Owner Password"}</Label>
                <Inp value={lockForm.newPass} onChange={v=>setLockForm(p=>({...p,newPass:v}))} type="password" placeholder="Password"/></div>
              <div><Label>Confirm</Label>
                <Inp value={lockForm.confirm} onChange={v=>setLockForm(p=>({...p,confirm:v}))} type="password" placeholder="Confirm Password"/></div>
            </div>
            {lockMsg.text && (
              <div style={{fontSize:13,fontWeight:600,marginBottom:12,color:lockMsg.type==="ok"?C.green[700]:C.red[600]}}>{lockMsg.text}</div>
            )}
            <Btn onClick={saveLockPassword} variant="primary" size="md">{hasLockPass?"Change Owner Password":"Set Owner Password"}</Btn>
            <OwnerDayPanel/>
          </div>
          </div>
        )}

        {/* ── BACKUP & DATA ── */}
        {vis("backup") && (
          <div style={gridWrap}>

            <div style={gridCard}>
              <div style={sectionTitle}>Data Safety</div>
              {(()=>{ const su=storageUsage(), sn=dbSnapshotInfo(); const col=su.pct>=80?C.red[600]:su.pct>=60?C.amber[600]:C.green[600];
                return (<>
                  <div style={helpTx}>The software keeps its data in this browser's storage. Keep an eye on the space used, and keep a regular backup file.</div>
                  <div style={{display:"flex",justifyContent:"space-between",fontSize:13,color:"var(--as-text-2)",marginBottom:6}}>
                    <span>Storage used</span><strong style={{color:col}}>{(su.used/1048576).toFixed(2)} MB of about 5 MB ({su.pct}%)</strong>
                  </div>
                  <div style={{height:8,background:C.slate[100],borderRadius:4,overflow:"hidden",marginBottom:12}}>
                    <div style={{width:`${Math.max(2,su.pct)}%`,height:"100%",background:col}}/>
                  </div>
                  {su.pct>=80 && <div style={{fontSize:13,fontWeight:600,color:C.red[600],marginBottom:10}}>Storage is almost full. Download a backup now.</div>}
                  <div style={{fontSize:13,color:"var(--as-text-2)"}}>Automatic daily snapshot: <strong style={{color:"var(--as-text)"}}>{sn?fmtDate(sn.date):"not available (data is large or storage is tight)"}</strong></div>
                </>); })()}
            </div>

            <div style={gridCard}>
              <div style={sectionTitle}>Backup</div>
              <div style={helpTx}>
                Download a complete backup of your company data (customers, suppliers, bills, inventory and settings)
                as a single JSON file. Back up regularly and keep the file in a safe place.
              </div>
              <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:12}}>
                Last backup: <strong style={{color:"var(--as-text)"}}>{lastBk?fmtDate(lastBk.slice(0,10)):"never"}</strong>
              </div>
              <Btn onClick={doExport} variant="primary" size="md">⇩ Download Backup</Btn>
            </div>

            <div style={gridCard}>
              <div style={sectionTitle}>Restore</div>
              <div style={helpTx}>
                Restore your data from a previously downloaded backup file.{" "}
                <strong style={{color:C.red[600]}}>This replaces all current data.</strong>
              </div>
              <label style={{display:"inline-block",height:34,lineHeight:"34px",padding:"0 16px",
                borderRadius:6,background:"#fff",color:"var(--as-text)",fontSize:13,fontWeight:600,
                cursor:"pointer",border:`1px solid ${C.slate[200]}`}}>
                Choose Backup File
                <input type="file" accept="application/json" onChange={onFilePicked} style={{display:"none"}}/>
              </label>
            </div>

            <div style={{...gridCard,gridColumn:"1 / -1"}}>
              <div style={sectionTitle}>Costing & Stock</div>
              <div style={helpTx}>
                Item cost method: <strong style={{color:"var(--as-text)"}}>FIFO</strong> (First In, First Out). Every purchase is kept as its own stock batch and sales use the oldest batch first.
                If a stock quantity or cost ever looks wrong (for example after restoring a backup), rebuild it from the bills. Bills and balances are not changed.
              </div>
              {!rebuildAsk
                ? <Btn onClick={()=>{setRebuildAsk(true);setRebuildMsg("");}} variant="ghost" size="md">Rebuild Item Costs</Btn>
                : <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>
                    <span style={{fontSize:13,color:"var(--as-text-2)"}}>Recalculate stock and cost of all items now?</span>
                    <Btn onClick={rebuildCosts} variant="primary" size="md">Yes, Rebuild</Btn>
                    <Btn onClick={()=>setRebuildAsk(false)} variant="ghost" size="md">Cancel</Btn>
                  </div>}
              {rebuildMsg && <div style={{marginTop:10,fontSize:13,color:"#16A34A",fontWeight:600}}>{rebuildMsg}</div>}
            </div>

            <div style={{...gridCard,gridColumn:"1 / -1",borderLeft:`3px solid ${C.red[300]}`,background:C.red[50]}}>
              <div style={{...sectionTitle,color:C.red[700]}}>⚠ Danger Zone</div>
              <div style={{fontSize:13,color:C.red[600],lineHeight:1.6,marginBottom:14}}>
                Permanently deletes all company data, the login and the settings, and restarts the Setup Wizard.
                A safety backup is downloaded automatically before anything is deleted.
              </div>
              <Btn onClick={()=>{setShowDeleteModal(true);setDelPass("");setDelConfirmText("");setDelErr("");}}
                variant="danger" size="md">Delete All Data</Btn>
            </div>

          </div>
        )}
      </div>
      {matched&&matched.size===0&&<div style={{padding:30,textAlign:"center",color:"var(--as-text-3)",fontSize:14}}>No settings found.</div>}
      {(dirty||saved)&&(
        <div data-pt="set-savebar" style={{position:embed?"static":"sticky",bottom:0,marginTop:16,display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,flexWrap:"wrap",
          padding:"10px 16px",background:"#fff",border:`1px solid ${dirty?C.amber[600]:C.green[600]}`,borderRadius:8,boxShadow:"0 -4px 14px rgba(0,0,0,0.06)",zIndex:5}}>
          <div style={{fontSize:13,fontWeight:600,color:dirty?C.amber[700]:C.green[700]}}>{dirty?"You have unsaved changes":"Saved"}</div>
          <div style={{display:"flex",gap:8}}>
            {dirty&&<button type="button" data-pt="set-discard" onClick={discard} style={{height:34,padding:"0 16px",borderRadius:6,cursor:"pointer",border:`1px solid ${C.slate[200]}`,background:"#fff",color:"var(--as-text-2)",fontSize:13,fontWeight:600}}>Discard</button>}
            {dirty&&<button type="button" data-pt="set-save" onClick={save} disabled={savingOpts} style={{height:34,padding:"0 16px",borderRadius:6,cursor:"pointer",border:"none",background:C.indigo[600],color:"#fff",fontSize:13,fontWeight:600}}>{savingOpts?"Saving...":"Save Changes"}</button>}
            {embed&&!dirty&&<Btn onClick={onEmbedClose} variant="ghost" size="md">Close</Btn>}
          </div>
        </div>)}
      </div>
      </div>

      {/* ── Import confirmation modal ── */}
      {showImportModal && (
        <Modal title="Confirm Data Restore" onClose={()=>setShowImportModal(false)} width={420}>
          <div style={{padding:"18px 20px"}}>
            <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:10}}>
              File: <strong>{importFile?.name}</strong>
            </div>
            <div style={{fontSize:13,color:C.red[600],marginBottom:14}}>
              This will permanently replace all current data. A safety backup of your current data is downloaded first. To confirm, type <strong>IMPORT</strong> below.
            </div>
            {importFile?.info && (()=>{
              const cb=DB.get("bills")||[]; const cur2={company:DB.getObj("company").name||"-",
                sale:cb.filter(b=>b.type==="sale").length,purchase:cb.filter(b=>b.type==="purchase").length,
                customers:(DB.get("customers")||[]).length,suppliers:(DB.get("suppliers")||[]).length,items:(DB.get("inventory")||[]).length,
                lastBill:cb.map(b=>b.date||"").sort().pop()||""};
              const rows=[["Company","company"],["Sale bills","sale"],["Purchase bills","purchase"],["Customers","customers"],["Suppliers","suppliers"],["Items","items"],["Last bill date","lastBill"]];
              const th={textAlign:"left",padding:"6px 8px",fontSize:12.5,color:"var(--as-text-2)",borderBottom:`1px solid ${C.slate[200]}`};
              const td={padding:"6px 8px",fontSize:13,color:"var(--as-text)",borderBottom:`1px solid ${C.slate[100]}`};
              return (
                <table style={{width:"100%",borderCollapse:"collapse",marginBottom:14}}>
                  <thead><tr><th style={th}></th><th style={th}>Backup file</th><th style={th}>Current data</th></tr></thead>
                  <tbody>{rows.map(([l,k])=>(<tr key={k}><td style={{...td,fontWeight:600}}>{l}</td><td style={td}>{k==="lastBill"?(importFile.info[k]?fmtDate(importFile.info[k]):"-"):importFile.info[k]}</td><td style={td}>{k==="lastBill"?(cur2[k]?fmtDate(cur2[k]):"-"):cur2[k]}</td></tr>))}</tbody>
                </table>);
            })()}
            <Inp value={importConfirmText} onChange={setImportConfirmText} placeholder='Type "IMPORT"'/>
            <ErrBox msg={importErr}/>
            <div style={{display:"flex",gap:8,marginTop:14}}>
              <Btn onClick={()=>setShowImportModal(false)} variant="ghost" size="md" style={{flex:1}}>Cancel</Btn>
              <Btn onClick={confirmImport} variant="danger" size="md" style={{flex:1}}>Restore & Reload</Btn>
            </div>
          </div>
        </Modal>
      )}

      {/* ── Delete-all confirmation modal ── */}
      {showDeleteModal && (
        <Modal title="Delete All Data" onClose={()=>setShowDeleteModal(false)} width={420}>
          <div style={{padding:"18px 20px"}}>
            <div style={{fontSize:13,color:C.red[600],marginBottom:14}}>
              This cannot be undone. The entire database (customers, bills, inventory, login and settings) will be deleted.
            </div>
            <div style={{marginBottom:12}}>
              <Label>Enter Password</Label>
              <Inp value={delPass} onChange={setDelPass} type="password" placeholder="Current Password"/>
            </div>
            <div style={{marginBottom:6}}>
              <Label>Type "DELETE" to confirm</Label>
              <Inp value={delConfirmText} onChange={setDelConfirmText} placeholder='DELETE'/>
            </div>
            <ErrBox msg={delErr}/>
            <div style={{display:"flex",gap:8,marginTop:14}}>
              <Btn onClick={()=>setShowDeleteModal(false)} variant="ghost" size="md" style={{flex:1}}>Cancel</Btn>
              <Btn onClick={confirmDelete} variant="danger" size="md" style={{flex:1}}>Delete Everything</Btn>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}


export function SysInfoModule() {
  const company=DB.getObj("company");
  const size=new Blob([localStorage.getItem(DB_KEY)||""]).size;
  const rows=[
    ["Software","AryanaSoft Pvt Ltd — Accounting Software"],
    ["Version","1.1 — Phase 2A (Area · Banks · Cashbook)"],
    ["Company",company.name||"—"],["Currency",company.currency ?? "Rs."],
    ["Database","localStorage → SQLite (Tauri)"],
    ["Storage",`${(size/1024).toFixed(2)} KB`],
    ["Customers",DB.get("customers").length],["Suppliers",DB.get("suppliers").length],
    ["Inventory",DB.get("inventory").length],["Bills",DB.get("bills").length],
    ["Banks",DB.get("banks").length],["Cashbook Entries",DB.get("cashbook").length],
    ["Areas",DB.get("areas").length],["EOD Records",DB.get("eod").length],
  ];
  return (
    <div className="mod" style={{maxWidth:520}}>
      <div style={{background:"#fff",borderRadius:8,border:`1px solid ${C.slate[100]}`,
        overflow:"hidden",boxShadow:"0 1px 4px rgba(0,0,0,0.04)"}}>
        <div style={{padding:"11px 15px",borderBottom:`1px solid ${C.slate[100]}`,
          fontSize:13,fontWeight:600,color:"var(--as-text)"}}>System Information</div>
        {rows.map(([k,v],i)=>(
          <div key={k} style={{display:"flex",padding:"8px 15px",
            background:i%2===0?"#fff":C.slate[50],
            borderBottom:i<rows.length-1?`1px solid ${C.slate[50]}`:"none"}}>
            <span style={{fontSize:13,color:"var(--as-text-2)",width:155,flexShrink:0}}>{k}</span>
            <span style={{fontSize:13,fontWeight:500,color:"var(--as-text)"}}>{String(v)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
