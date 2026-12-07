// AryanaSoft: module "cashbook" (auto-split from the original single file; code unchanged)

import { useState } from "react";
import { BillQuickViewModal } from "./customer-soa.jsx";
import { rangeFromFor } from "./dashboard.jsx";
import { todayS } from "./dates-entries.jsx";
import { ByCells, ByLine, CancelTag, ColsMenu, DB, WasAmt, byHeads, hidePos, ledgerGhosts, modeOf, useColSet } from "./db.jsx";
import { rpAddDays } from "./financial-reports.jsx";
import { DateTimeCell, fmtAmt, fmtDate, fmtDateTime, pad, wrapText } from "./format-utils.jsx";
import { C } from "./layout.jsx";
import { buildReportHTML, dropIdx, hiddenIdx, openPrintWindow, printCompanyHeader, printTitleBar, rpEsc, rpMoney } from "./print.jsx";
import { DateChips, PremKpi } from "./shell-widgets.jsx";
import { Btn, Inp, Label, PrintBtn, TD, TR, Tbl, numberToWords } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// CASHBOOK
// ══════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════
// CASH BOOK — every cash movement of the shop, in one list.
// The list only READS the existing cash entries. Nothing here can change a balance, a bill or a payment.
// ══════════════════════════════════════════════════════════════
export const CB_OPT_DEFAULTS={layout:"modern",source:true,links:true,slip:true,compare:true,dayReport:true};

// The document number inside an entry's detail text, e.g. "Ali Khan — #INV-0001 (Cash)" -> "INV-0001"
export const cbRefNo=e=>{ const m=/#([A-Za-z0-9][\w-]*)/.exec(e.detail||"")||/#([A-Za-z0-9][\w-]*)/.exec(e.note||""); return m?m[1]:""; };

export const cbNoteText=e=>String(e.detail||"").replace(/\s*\u2014\s*#[\w-]+/,"").trim();

const cashOpts=()=>({...CB_OPT_DEFAULTS,...(DB.getObj("company").cashOpts||{})});


// Where a cash entry came from: a saved bill (opens its detail) or the module that created it.
export function cbSource(e){
  const m=/^(sale|edit|purchase|ret)-(.+)$/.exec(e.ref||"");
  if(m){ const b=(DB.get("bills")||[]).find(x=>x.id===m[2]); if(b) return {kind:"bill",bill:b,label:`${b.type==="sale"?"Sale":"Purchase"} Bill ${b.no}`}; }
  const t=e.transaction||"";
  const map=[[/Owner Investment/,"investment",undefined,"Investment"],[/Owner Withdrawal/,"withdrawal",undefined,"Withdrawal"],
    [/Cash Deposit|Cash Withdrawal/,"banks",undefined,"Banks"],[/Sale Return/,"sale_return","customer","Sale Return"],
    [/Purchase Return/,"purchase_return","supplier","Purchase Return"],[/Supplier/,"sup_payment","supplier","Supplier Payment"],
    [/Customer/,"cust_payment","customer","Customer Payment"],[/Expense/,"expenses","customer","Expenses"],
    [/Asset/,"assets","customer","Assets"],[/Dasti/,"dasti","customer","Dasti"]];
  for(const [re,key,con,label] of map) if(re.test(t)) return {kind:"module",key,con,label};
  return null;
}


export const CB_COLS=[["ref","Ref No."],["note","Note"],["entry","Entry By"]];

export function CashbookModule({navigate}) {
  const cbCs=useColSet("cashbook2",["ref","note","entry"],["ref","note"]); const byOn=modeOf(cbCs,false);
  const opts=cashOpts(); const modern=opts.layout!=="classic";
  const [from, setFrom]                 = useState(()=>rangeFromFor("daily"));
  const [to, setTo]                     = useState(todayS());
  const [filterActive, setFilterActive] = useState(()=>rangeFromFor("daily")!==todayS());
  const [showAll, setShowAll]           = useState(false); const [showCan,setShowCan]=useState(true);
  const [q,setQ]=useState(""); const [typeF,setTypeF]=useState("all"); const [catF,setCatF]=useState("all");
  const [viewBill,setViewBill]=useState(null);
  const cur = DB.getObj("company").currency ?? "Rs.";

  const allEntries = [...DB.get("cashbook"),...(showCan?ledgerGhosts("cashbook"):[])]
    .sort((a, b) => String(a.date||"").localeCompare(String(b.date||"")) || String(a.createdAt||"").localeCompare(String(b.createdAt||"")));
  let globalBal = 0;
  const withBal = allEntries.map(e => { globalBal += e.ghost?0:(e.type === "in" ? e.amount : -e.amount); return { ...e, run: globalBal }; });
  const closingOn = d => { let b=0; for(const e of withBal){ if(e.date<=d) b=e.run; else break; } return b; };

  const period = showAll ? withBal : (filterActive ? withBal.filter(e => e.date >= from && e.date <= to) : withBal.filter(e => e.date === todayS()));
  const rangeStart = showAll ? null : (filterActive ? from : todayS());
  const openingBal = rangeStart===null ? 0 : closingOn(rpAddDays(rangeStart,-1));
  const needle=q.trim().toLowerCase();
  const hasExtra=!!needle||typeF!=="all"||catF!=="all";
  const shown = period.filter(e=>(typeF==="all"||e.type===typeF)&&(catF==="all"||(e.transaction||(e.type==="in"?"Cash In":"Cash Out"))===catF)
    &&(!needle||`${e.transaction||""} ${e.detail||""} ${e.note||""} ${e.ref||""} ${e.amount}`.toLowerCase().includes(needle)));
  const cats=[...new Set(period.map(e=>e.transaction||(e.type==="in"?"Cash In":"Cash Out")))].sort();
  const sumIn  = a=>a.reduce((s,e)=>s+(e.type==="in"&&!e.ghost?e.amount:0),0);
  const sumOut = a=>a.reduce((s,e)=>s+(e.type==="out"&&!e.ghost?e.amount:0),0);
  const kIn=sumIn(hasExtra?shown:period), kOut=sumOut(hasExtra?shown:period);
  const cls = period.length ? period[period.length-1].run : openingBal;
  const lbl = showAll ? "All Time" : (filterActive ? "Period" : "Today");

  // Date-range view: a quiet row for days without entries, and a Day Summary under each busy day (only when no search/filter is active)
  const dayRows = (()=>{
    const out = []; let sn = 0;
    const multi = !(showAll || !filterActive || !from || !to || from>=to);
    if(hasExtra || !multi){ shown.forEach(e=>out.push({entry:e, sn:++sn})); return out; }
    const end = to > todayS() ? todayS() : to;
    const byDay = {}; shown.forEach(e=>{ (byDay[e.date]=byDay[e.date]||[]).push(e); });
    let bal = openingBal, d = from, guard = 0;
    while(d <= end && guard++ < 400){
      if(byDay[d]){ byDay[d].forEach(e=>{ out.push({entry:e, sn:++sn}); bal = e.run; }); out.push({sum:d,inn:sumIn(byDay[d]),out:sumOut(byDay[d]),close:bal}); }
      else out.push({gap:d, bal});
      d = rpAddDays(d,1);
    }
    return out;
  })();

  const rFrom = showAll ? "" : (filterActive ? from : todayS());
  const rTo   = showAll ? "" : (filterActive ? to   : todayS());
  const catOf = e => e.transaction || (e.type==="in" ? "Cash In" : "Cash Out");
  const COLS=[{label:"#"},{label:"Date & Time"},{label:"Transaction"},{label:"Ref No."},{label:"Note"},{label:"Cash In",align:"right"},{label:"Cash Out",align:"right"},{label:"Balance",align:"right"}];
  const entryRow=(e,i)=>[ i+1, fmtDateTime(e.date,e.createdAt), catOf(e)+(e.ghost?" (CANCELLED)":""), cbRefNo(e)||"—",
      [cbNoteText(e), e.note].filter(Boolean).join("\n") || "—",
      e.ghost?(e.type==="in"?`0 (was ${cur} ${fmtAmt(e.amount)})`:"—"):(e.type==="in"  ? `${cur} ${fmtAmt(e.amount)}` : "—"), e.ghost?(e.type==="out"?`0 (was ${cur} ${fmtAmt(e.amount)})`:"—"):(e.type==="out" ? `${cur} ${fmtAmt(e.amount)}` : "—"), rpMoney(e.run,cur) ];
  const handlePrintReport = () => {
    openPrintWindow(buildReportHTML({
      title:"Cash Book Statement", fromDate:rFrom, toDate:rTo, columns:COLS, hide:hiddenIdx(cbCs,{ref:[3],note:[4]}),
      openingRow:["",rFrom?fmtDate(rFrom):"—",{t:"Opening Balance",b:true},"","Balance Brought Forward","—","—",{t:rpMoney(openingBal,cur),b:true}],
      rows:shown.map(entryRow),
      totalRow:["","",{t:"Closing",b:true},"","",{t:`${cur} ${fmtAmt(sumIn(shown))}`,b:true},{t:`${cur} ${fmtAmt(sumOut(shown))}`,b:true},{t:rpMoney(cls,cur),b:true}],
    }), "a4");
  };
  // One-day report: opening, every entry, closing and category totals
  const handleDayReport = (dayArg) => {
    const d = dayArg || (showAll ? todayS() : (filterActive ? to : todayS()));
    const day = withBal.filter(e=>e.date===d); const op=closingOn(rpAddDays(d,-1)); const cl=day.length?day[day.length-1].run:op;
    const cm={}; day.filter(e=>!e.ghost).forEach(e=>{ const k=catOf(e); const r=cm[k]||(cm[k]=[0,0]); if(e.type==="in") r[0]+=e.amount; else r[1]+=e.amount; });
    const catPrint=Object.entries(cm).map(([k,[a,b]],i)=>["",i===0?"By category":"",k,"","",a?`${cur} ${fmtAmt(a)}`:"—",b?`${cur} ${fmtAmt(b)}`:"—",""]);
    openPrintWindow(buildReportHTML({
      title:"Daily Cash Report", fromDate:d, toDate:d, columns:COLS, hide:hiddenIdx(cbCs,{ref:[3],note:[4]}),
      openingRow:["",fmtDate(d),{t:"Opening Balance",b:true},"","Balance Brought Forward","—","—",{t:rpMoney(op,cur),b:true}],
      rows:[...day.map(entryRow),...catPrint],
      totalRow:["","",{t:"Closing",b:true},"","",{t:`${cur} ${fmtAmt(sumIn(day))}`,b:true},{t:`${cur} ${fmtAmt(sumOut(day))}`,b:true},{t:rpMoney(cl,cur),b:true}],
    }), "a4");
  };
  // Small cash voucher for one entry
  const printSlip = (e) => {
    const refNo=cbRefNo(e), isIn=e.type==="in";
    const row=(k,v,big)=>`<tr><td style="padding:6px 0;color:#64748b;width:30%;vertical-align:top">${k}</td><td style="padding:6px 0;${big?"font-size:18px;":""}font-weight:${big?800:600}">${v}</td></tr>`;
    const html=`${printCompanyHeader(false)}${printTitleBar(isIn?"Cash Receipt Voucher":"Cash Payment Voucher")}
      <table style="margin-top:10px;border-top:1.5px solid #000;border-bottom:1px solid #cbd5e1"><tbody>
        ${row("Voucher / Ref No.",rpEsc(refNo||"—"))}
        ${row("Date & Time",rpEsc(fmtDateTime(e.date,e.createdAt)))}
        ${row("Transaction",rpEsc(catOf(e)))}
        ${row(isIn?"Received from":"Paid to",rpEsc(cbNoteText(e)||"—"))}
        ${row("Amount",`${rpEsc(cur)} ${fmtAmt(e.amount)}`,true)}
        ${row("In words",(numberToWords(e.amount)?rpEsc(numberToWords(e.amount))+" only":""))}
        ${e.note?row("Note",rpEsc(e.note)):""}
      </tbody></table>
      <div style="display:flex;justify-content:space-between;margin-top:46px;font-size:11.5px;color:#334155">
        <div style="border-top:1px solid #000;padding-top:4px;width:40%;text-align:center">${isIn?"Received by":"Paid by"}</div>
        <div style="border-top:1px solid #000;padding-top:4px;width:40%;text-align:center">${isIn?"Paid by":"Received by"}</div>
      </div>`;
    openPrintWindow(html,"a4");
  };
  const exportCSV = () => {
    const esc=v=>`"${String(v??"").replace(/"/g,'""')}"`;
    const hz=hiddenIdx(cbCs,{ref:[3],note:[4,5]});
    const lines=[dropIdx(["Date","Time","Transaction","Ref No.","Detail","Note","Cash In","Cash Out","Balance"],hz).map(esc).join(",")];
    shown.forEach(e=>{ if(e.ghost) return; const t=e.createdAt?new Date(e.createdAt):null; lines.push(dropIdx([e.date,t?`${pad(t.getHours())}:${pad(t.getMinutes())}`:"",catOf(e),cbRefNo(e),cbNoteText(e),e.note||"",e.type==="in"?e.amount:"",e.type==="out"?e.amount:"",e.run],hz).map(esc).join(",")); });
    const blob=new Blob(["\ufeff"+lines.join("\r\n")],{type:"text/csv;charset=utf-8"});
    const url=URL.createObjectURL(blob); const a=document.createElement("a");
    a.href=url; a.download=`cashbook_${rFrom||"all"}_${rTo||"time"}.csv`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(url),1500);
  };

  const openSource=e=>{ if(!opts.source) return; const s=cbSource(e); if(!s) return; if(s.kind==="bill") setViewBill(s.bill); else navigate&&navigate(s.key,s.con); };
  const card={background:"#fff",border:modern?"1px solid var(--as-border)":`1px solid ${C.slate[100]}`,borderRadius:modern?12:8,padding:"10px 14px",boxShadow:modern?"0 1px 2px rgba(16,24,40,.05)":"none"};
  const chip=(on,color)=>({height:30,padding:"0 12px",borderRadius:15,cursor:"pointer",fontSize:13,fontWeight:600,whiteSpace:"nowrap",border:`1px solid ${on?color:"#E5E7EB"}`,background:on?color:"#fff",color:on?"#fff":"#4B5563"});
  const linkBtn=(color)=>({height:30,padding:"0 12px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,whiteSpace:"nowrap",border:`1px solid ${color}`,background:"#fff",color});
  const neg=v=>v<0?C.red[600]:C.slate[800];

  // Compare with the previous period of the same length (Today -> yesterday). Display only.
  const cmp=(()=>{
    if(!opts.compare||showAll) return null;
    const a=rangeStart, b=filterActive?to:todayS(); if(!a||!b||b<a) return null;
    const days=Math.round((new Date(b)-new Date(a))/86400000)+1;
    const pTo=rpAddDays(a,-1), pFrom=rpAddDays(a,-days);
    const prev=withBal.filter(e=>!e.ghost&&e.date>=pFrom&&e.date<=pTo&&(typeF==="all"||e.type===typeF)&&(catF==="all"||catOf(e)===catF)
      &&(!needle||`${e.transaction||""} ${e.detail||""} ${e.note||""} ${e.ref||""} ${e.amount}`.toLowerCase().includes(needle)));
    return {pi:sumIn(prev),po:sumOut(prev),days};
  })();
  const cmpSub=(now,prev,upGood)=>{
    if(!cmp||(prev===0&&now===0)) return {};
    const lab=cmp.days===1?"yesterday":`previous ${cmp.days} days`;
    if(prev===0) return {sub:`New — none ${cmp.days===1?"yesterday":"before"}`,subColor:"#6B7280"};
    const pct=Math.round((now-prev)/prev*100);
    if(pct===0) return {sub:`Same as ${lab}`,subColor:"#6B7280"};
    const up=pct>0; return {sub:`${up?"▲":"▼"} ${Math.abs(pct)}% vs ${lab}`,subColor:(up===upGood)?"#16A34A":"#DC2626"};
  };
  const kpis = (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 10, marginBottom: 14 }}>
      <PremKpi plain label="Opening Balance" value={`${openingBal < 0 ? "-" : ""}${cur} ${fmtAmt(Math.abs(openingBal))}`} valueColor={openingBal < 0 ? "#E05252" : "#1F2937"} sub={showAll ? "From the beginning" : "Brought forward"} />
      <PremKpi plain label={`${lbl} — Cash In${hasExtra?" (filtered)":""}`} value={`${cur} ${fmtAmt(kIn)}`} valueColor="#00A09D" {...cmpSub(kIn,cmp?.pi,true)} />
      <PremKpi plain label={`${lbl} — Cash Out${hasExtra?" (filtered)":""}`} value={`${cur} ${fmtAmt(kOut)}`} valueColor="#E05252" {...cmpSub(kOut,cmp?.po,false)} />
      <PremKpi plain label="Closing Balance" value={`${cls < 0 ? "-" : ""}${cur} ${fmtAmt(Math.abs(cls))}`} valueColor={cls < 0 ? "#E05252" : "#1F2937"} sub={`${lbl} end`} />
    </div>
  );

  const toolbar=(
    <div style={{...card,marginBottom:10}}>
      <div style={{display:"flex",gap:10,alignItems:"flex-end",flexWrap:"wrap",marginBottom:10}}>
        <div style={{width:150}}><Label>From</Label><Inp value={from} onChange={setFrom} type="date" /></div>
        <div style={{width:150}}><Label>To</Label><Inp value={to} onChange={setTo} type="date" /></div>
        <Btn onClick={() => {setFilterActive(true);setShowAll(false);}}>Apply</Btn>
        <DateChips from={showAll?"":(filterActive?from:todayS())} to={showAll?"":(filterActive?to:todayS())}
          onPick={(f,t)=>{ if(f===""&&t===""){ setShowAll(true); return; } setFrom(f); setTo(t); setShowAll(false); setFilterActive(!(f===todayS()&&t===todayS())); }}/>
        <div style={{flex:1}}/>
        {opts.links&&<>
          <button type="button" style={linkBtn(C.green[600])} onClick={()=>navigate&&navigate("investment")}>+ Investment</button>
          <button type="button" style={linkBtn(C.red[600])} onClick={()=>navigate&&navigate("withdrawal")}>− Withdrawal</button>
          <button type="button" style={linkBtn("#1769e0")} onClick={()=>navigate&&navigate("banks")}>Bank Deposit / Withdraw</button>
        </>}
      </div>
      <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>
        <input value={q} onChange={e=>setQ(e.target.value)} placeholder="Search note, party, reference or amount…" style={{height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:13,width:280}}/>
        {[["all","All"],["in","Cash In"],["out","Cash Out"]].map(([k,l])=><button key={k} type="button" onClick={()=>setTypeF(k)} style={chip(typeF===k,k==="in"?"#16a34a":k==="out"?"#dc2626":"#1769e0")}>{l}</button>)}
        <select value={catF} onChange={e=>setCatF(e.target.value)} style={{height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 8px",fontSize:13,maxWidth:220}}>
          <option value="all">All transaction types</option>
          {cats.map(c=><option key={c} value={c}>{c}</option>)}
          {catF!=="all"&&!cats.includes(catF)&&<option value={catF}>{catF}</option>}
        </select>
        <button type="button" data-cb="show-cancelled" onClick={()=>setShowCan(v=>!v)} style={chip(showCan,"#6B7280")}>Show cancelled</button>
        {hasExtra&&<button type="button" onClick={()=>{setQ("");setTypeF("all");setCatF("all");}} style={{...chip(false,"#1769e0"),color:"#1769e0"}}>Clear filters</button>}
        <div style={{flex:1}}/>
        <button type="button" onClick={exportCSV} style={linkBtn("#475569")}>Export CSV</button>
        <button type="button" onClick={()=>handleDayReport()} style={linkBtn("#475569")}>Day Report</button>
        <ColsMenu cs={cbCs} all={CB_COLS}/>
        <PrintBtn onClick={handlePrintReport}/>
      </div>
    </div>);

  const srcStyle=e=>(opts.source&&cbSource(e))?{cursor:"pointer",color:"#1769e0",textDecoration:"underline",textDecorationStyle:"dotted",textUnderlineOffset:3}:{};
  const sl=opts.slip;
  const heads=["#","Date","Transaction","Ref No.","Note","Cash In","Cash Out","Balance",...(sl?[""]:[]),...byHeads(byOn,false)];
  const table=(
    <Tbl headers={heads} colRight={[5, 6, 7]} hide={hidePos(cbCs,{ref:4,note:5})}>
      {!showAll && (
        <TR style={{background:"#F8FAFC"}}>
          <TD /><TD /><TD bold color={C.slate[500]}>Opening Balance</TD><TD /><TD />
          <TD right>—</TD><TD right>—</TD>
          <TD right bold color={openingBal < 0 ? C.red[600] : C.slate[600]}>{openingBal < 0 ? "-" : ""}{cur} {fmtAmt(openingBal)}</TD>
          {sl&&<TD/>}{byOn&&<TD/>}
        </TR>)}
      {shown.length === 0 && (
        <TR><TD/><TD/><TD style={{color:"var(--as-text-3)",fontStyle:"italic"}}>{hasExtra?"No entries match your filters":"No transactions yet"}</TD><TD/><TD/><TD right>—</TD><TD right>—</TD><TD right>—</TD>{sl&&<TD/>}{byOn&&<TD/>}</TR>)}
      {dayRows.map((r) => r.gap ? (
          <TR key={"gap"+r.gap} style={{background:"#E5E7EB"}}>
            <TD /><TD muted>{fmtDate(r.gap)}</TD><TD bold color={C.slate[500]}>Opening Balance</TD><TD />
            <TD><span style={{fontSize:13,color:"var(--as-text-2)",fontStyle:"italic"}}>No transaction on this day</span></TD>
            <TD right>—</TD><TD right>—</TD>
            <TD right bold color={r.bal < 0 ? C.red[600] : C.slate[600]}>{r.bal < 0 ? "-" : ""}{cur} {fmtAmt(r.bal)}</TD>
            {sl&&<TD/>}{byOn&&<TD/>}
          </TR>
        ) : r.sum ? (
          <TR key={"sum"+r.sum} style={{background:"#F1F5FB",cursor:opts.dayReport?"pointer":"default"}} onClick={opts.dayReport?()=>handleDayReport(r.sum):undefined}>
            <TD /><TD muted>{fmtDate(r.sum)}</TD>
            <TD bold color="#1769e0"><span title={opts.dayReport?"Open the Day Report for this day":undefined}>Day Summary{opts.dayReport?" ›":""}</span></TD><TD /><TD />
            <TD right bold color={C.green[700]}>{cur} {fmtAmt(r.inn)}</TD><TD right bold color={C.red[700]}>{cur} {fmtAmt(r.out)}</TD>
            <TD right bold color={r.close<0?C.red[600]:"#1769e0"}>{r.close < 0 ? "-" : ""}{cur} {fmtAmt(r.close)}</TD>
            {sl&&<TD/>}{byOn&&<TD/>}
          </TR>
        ) : ((e)=>{
          const refNo=cbRefNo(e), src=cbSource(e), typeTxt=src&&src.kind==="bill"?(src.bill.type==="sale"?"Sale Bill":"Purchase Bill"):"";
          return(
          <TR key={e.id} style={{background:r.sn%2===1?"#fff":"#F9FAFB",opacity:e.ghost?0.7:1}}>
            <TD muted>{r.sn}</TD>
            <TD muted><DateTimeCell date={e.date} createdAt={e.createdAt}/></TD>
            <TD bold>
              <span onClick={e.ghost?undefined:()=>openSource(e)} title={!e.ghost&&opts.source&&src?`Open ${src.label}`:undefined}
                style={{display:"inline-flex",alignItems:"center",gap:6,...(e.ghost?{}:srcStyle(e))}}>
                <span style={{fontSize:11,fontWeight:800,borderRadius:4,padding:"1px 5px",background:e.type==="in"?"#dcfce7":"#fee2e2",color:e.type==="in"?"#15803d":"#b91c1c",textDecoration:"none"}}>{e.type==="in"?"IN":"OUT"}</span>
                {catOf(e)}
              </span>
              {e.ghost&&<div style={{marginTop:3}}><CancelTag/></div>}
            </TD>
            <TD>
              {refNo?(<><div style={{fontFamily:"'Inter',system-ui,sans-serif",fontSize:13,fontWeight:700,color:"var(--as-text)"}}>{refNo}</div>{typeTxt&&<div style={{fontSize:12,color:"var(--as-text-3)"}}>{typeTxt}</div>}</>):<span style={{color:C.slate[300]}}>—</span>}
            </TD>
            <TD>
              {cbNoteText(e) && (<div style={{ fontSize: 14, color: C.slate[700] }}>{cbNoteText(e)}</div>)}
              {e.note && (<div style={{fontSize:13,color:"var(--as-text-3)",fontFamily:"'Inter',system-ui,sans-serif",whiteSpace:"pre-wrap",lineHeight:1.45,marginTop:2,maxWidth:380}}>{wrapText(e.note,[50,50,50]).join("\n")}</div>)}
              {!cbNoteText(e)&&!e.note&&<span style={{color:C.slate[300]}}>—</span>}
              <ByLine rec={e} cols/>
            </TD>
            <TD right color={C.green[600]}>{e.ghost?(e.type==="in"?<><div>0</div><WasAmt cur={cur} amount={e.amount}/></>:"—"):(e.type === "in"  ? `${cur} ${fmtAmt(e.amount)}` : "—")}</TD>
            <TD right color={C.red[600]}>{e.ghost?(e.type==="out"?<><div>0</div><WasAmt cur={cur} amount={e.amount}/></>:"—"):(e.type === "out" ? `${cur} ${fmtAmt(e.amount)}` : "—")}</TD>
            <TD right bold color={neg(e.run)}>{e.run < 0 ? "-" : ""}{cur} {fmtAmt(e.run)}</TD>
            {sl&&<TD right>{!e.ghost&&<button type="button" title="Print voucher" onClick={()=>printSlip(e)} style={{height:26,padding:"0 9px",border:`1px solid ${C.slate[200]}`,borderRadius:6,background:"#fff",color:"var(--as-text-2)",fontSize:12.5,fontWeight:600,cursor:"pointer"}}>Slip</button>}</TD>}
          {byOn&&<ByCells by={byOn} rec={e} edit={false}/>}
          </TR>);
        })(r.entry))}
      <TR isTotal style={{background:"#EEF2FF",borderTop:`2px solid ${C.indigo[200]}`}}>
        <TD /><TD /><TD bold>Closing</TD><TD /><TD />
        <TD right bold color={C.green[700]}>{cur} {fmtAmt(sumIn(shown))}</TD>
        <TD right bold color={C.red[700]}>{cur} {fmtAmt(sumOut(shown))}</TD>
        <TD right bold color={cls < 0 ? C.red[600] : C.indigo[600]}>{cls < 0 ? "-" : ""}{cur} {fmtAmt(cls)}</TD>
        {sl&&<TD/>}{byOn&&<TD/>}
      </TR>
    </Tbl>);

  return (
    <div className="mod" style={{overflow:"auto"}}>
      {modern&&<div style={{textAlign:"center",marginBottom:10,padding:"7px",borderRadius:8,background:"#1769e0",color:"#fff",fontSize:14,fontWeight:700,letterSpacing:"1.5px"}}>CASH BOOK</div>}
      {kpis}
      {toolbar}
      <div style={{ fontSize: 13, color: C.slate[400], marginBottom: 10 }}>
        {showAll ? `Showing: All Entries · ${shown.length} entries`
          : filterActive ? `Showing: ${fmtDate(from)} — ${fmtDate(to)} · ${shown.length} entries`
          : `Showing: Today (${fmtDate(todayS())}) · ${shown.length} entries`}
        {hasExtra&&` (filtered from ${period.length})`}
      </div>
      {table}
      {viewBill&&<BillQuickViewModal bill={viewBill} cur={cur} onClose={()=>setViewBill(null)}/>}
    </div>
  );
}
