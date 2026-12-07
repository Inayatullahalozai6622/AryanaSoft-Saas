// AryanaSoft: module "banks" (auto-split from the original single file; code unchanged)

import { useRef, useState } from "react";
import { r2 } from "./bill-common.jsx";
import { CB_COLS, cbNoteText, cbRefNo, cbSource } from "./cashbook.jsx";
import { cancelDayMsg } from "./customer-payment.jsx";
import { BillQuickViewModal } from "./customer-soa.jsx";
import { normPartyName } from "./customers.jsx";
import { rangeFromFor } from "./dashboard.jsx";
import { bankEntry, cashbookEntry, genId, todayS } from "./dates-entries.jsx";
import { ByCells, ByLine, CancelTag, ColsMenu, DB, WasAmt, byHeads, hidePos, ledgerGhosts, modeOf, useColSet } from "./db.jsx";
import { rpAddDays } from "./financial-reports.jsx";
import { DateTimeCell, fmtAmt, fmtDate, fmtDateTime, pad, wrapText } from "./format-utils.jsx";
import { C } from "./layout.jsx";
import { actionLevel } from "./permissions.jsx";
import { buildReportHTML, dropIdx, hiddenIdx, openPrintWindow, printCompanyHeader, printTitleBar, rpEsc, rpMoney } from "./print.jsx";
import { DateChips, ErrBox, PremKpi, RowActionsMenu, useBackState } from "./shell-widgets.jsx";
import { AmountInWords, Btn, Empty, Inp, Label, Modal, PrintBtn, Sel, TD, TR, Tbl, numberToWords } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// BANKS
// ══════════════════════════════════════════════════════════════
export const BK_OPT_DEFAULTS={layout:"modern",negative:"warn",search:true,source:true,slip:true,compare:true,reverse:true,verify:true};

const bankOpts=()=>({...BK_OPT_DEFAULTS,...(DB.getObj("company").bankOpts||{})});

const BANK_TYPES=["Current","Savings","Mobile Wallet","Other"];

// True balance of every bank = sum of its history (single pass).
export const bankLedgerMap=()=>{ const m={}; (DB.get("bank_transactions")||[]).forEach(t=>{ m[t.bankId]=r2((m[t.bankId]||0)+(t.type==="in"?t.amount:-t.amount)); }); return m; };

const bankHasHistory=id=>(DB.get("bank_transactions")||[]).some(t=>t.bankId===id);

const bkIsInternal=t=>/^(rev-)?b2b-/.test(t.ref||"");

// Where a bank entry came from: bill detail or another module. Cash deposits / transfers / opening have no source.
function bkSource(e){
  if(/^(pay|b2b|rev|opening)/.test(e.ref||"")) return null;
  const s=cbSource(e); if(!s||s.key==="banks") return null; return s;
}

const bkCmpSub=(cmp,now,prev,upGood)=>{
  if(!cmp||(prev===0&&now===0)) return {};
  const lab=cmp.days===1?"yesterday":`previous ${cmp.days} days`;
  if(prev===0) return {sub:`New — none ${cmp.days===1?"yesterday":"before"}`,subColor:"#6B7280"};
  const pct=Math.round((now-prev)/prev*100);
  if(pct===0) return {sub:`Same as ${lab}`,subColor:"#6B7280"};
  const up=pct>0; return {sub:`${up?"▲":"▼"} ${Math.abs(pct)}% vs ${lab}`,subColor:(up===upGood)?"#16A34A":"#DC2626"};
};

// Reverse a Cash Deposit / Withdrawal / Bank Transfer: opposite entries on both sides, originals marked, nothing deleted.
function bankReverseByRef(ref, reason){
  const bt=(DB.get("bank_transactions")||[]).filter(t=>t.ref===ref&&!t.reversed);
  const cb=(DB.get("cashbook")||[]).filter(t=>t.ref===ref&&!t.reversed);
  if(!bt.length) return false;
  const nref=`rev-${ref}`, today=todayS();
  bt.forEach(t=>bankEntry({bankId:t.bankId,type:t.type==="in"?"out":"in",amount:t.amount,ref:nref,date:today,
    transaction:"Reversal",detail:`Reversal of ${t.transaction||"entry"}`,note:`Reason: ${reason}`}));
  cb.forEach(t=>cashbookEntry({type:t.type==="in"?"out":"in",amount:t.amount,ref:nref,date:today,
    transaction:"Reversal",detail:`Reversal of ${t.transaction||"entry"}`,note:`Reason: ${reason}`}));
  const L=DB.get("bank_transactions"); L.forEach(t=>{ if(t.ref===ref) t.reversed=true; }); DB.set("bank_transactions",L);
  const K=DB.get("cashbook"); K.forEach(t=>{ if(t.ref===ref) t.reversed=true; }); DB.set("cashbook",K);
  return true;
}


export function BanksModule({navigate}) {
  const [tab, setTab]          = useBackState("accounts"); // accounts | payment | b2b
  const [banks,setBanks]       = useState(()=>DB.get("banks"));
  const [showAdd,setShowAdd]   = useBackState(false);
  const [editBank,setEditBank] = useState(null);
  const [histBank, setHistBank] = useState(null);
  const [bq,setBq]=useState(""); const [bStat,setBStat]=useState("all"); const [vMsg,setVMsg]=useState(""); const [fixAsk,setFixAsk]=useState(false);
  const bo=bankOpts(); const bModern=bo.layout!=="classic";
  const cur = DB.getObj("company").currency ?? "Rs.";
  const reload = ()=>setBanks([...DB.get("banks")]);
  const activeBanks   = banks.filter(b=>b.status!=="inactive");
  const inactiveBanks = banks.filter(b=>b.status==="inactive");
  const activeBal   = activeBanks.reduce((s,b)=>s+(b.balance||0),0);
  const inactiveBal = inactiveBanks.reduce((s,b)=>s+(b.balance||0),0);
  const totalBal    = banks.reduce((s,b)=>s+(b.balance||0),0);
  const ledger = bankLedgerMap();
  const mismatched = banks.filter(b=>r2(b.balance)!==r2(ledger[b.id]||0));
  const todayStr = todayS();
  const perBank = {}; (DB.get("bank_transactions")||[]).forEach(t=>{
    const p=perBank[t.bankId]||(perBank[t.bankId]={tin:0,tout:0,last:""});
    if(t.date===todayStr && t.ref!=="opening"){
      if(t.type==="in") p.tin+=t.amount; else p.tout+=t.amount;
      if(!bkIsInternal(t)){ if(t.type==="in") p.rin=(p.rin||0)+t.amount; else p.rout=(p.rout||0)+t.amount; }
    }
    const k=`${t.date}${t.createdAt||""}`; if(k>(p.lastKey||"")){ p.lastKey=k; p.last=t.date; }
  });
  const todayIn=Object.values(perBank).reduce((a,p)=>a+(p.rin||0),0), todayOut=Object.values(perBank).reduce((a,p)=>a+(p.rout||0),0);
  const fixBalances=()=>{ const l=bankLedgerMap(); const L=DB.get("banks"); L.forEach(b=>{ b.balance=l[b.id]||0; }); DB.set("banks",L); setFixAsk(false); setVMsg("Balances corrected from history."); reload(); };
  const bNeedle=bq.trim().toLowerCase();
  const visBanks=banks.filter(b=>(bStat==="all"||(bStat==="inactive")===(b.status==="inactive"))
    &&(!bNeedle||`${b.name} ${b.number||""} ${b.accType||""}`.toLowerCase().includes(bNeedle)));

  // Full-page History view — swaps out the whole module, same pattern as StockLedger
  if (histBank) {
    return <BankHistoryPage bank={histBank} cur={cur} navigate={navigate}
      onBack={()=>{setHistBank(null);reload();}}/>;
  }

  const tabSt = active => ({
    padding:"8px 20px", border:"none", cursor:"pointer",
    fontSize:14, fontWeight:600, borderRadius:"8px 8px 0 0",
    background: active ? "#1769e0" : "transparent",
    color: active ? "#fff" : C.slate[500],
    transition:"all 0.2s",
  });

  return (
    <div className="mod">
      <div style={{display:"flex",alignItems:"center",gap:4,borderBottom:`2px solid ${C.slate[200]}`,marginBottom:16}}>
        <button style={tabSt(tab==="accounts")} onClick={()=>setTab("accounts")}>Bank Accounts</button>
        <button style={tabSt(tab==="payment")}  onClick={()=>setTab("payment")}>Payment</button>
        <button style={tabSt(tab==="b2b")}      onClick={()=>setTab("b2b")}>B to B Transfer</button>
        <div style={{flex:1}}/>
        <Btn onClick={()=>setShowAdd(true)} style={{background:"#1769e0",marginBottom:6}}>+ Add Bank</Btn>
      </div>

      {tab==="accounts" && (
        <>
          <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:10,marginBottom:14}}>
            <PremKpi plain label="Total Bank Balance"
              value={`${totalBal<0?"-":""}${cur} ${fmtAmt(Math.abs(totalBal))}`}
              valueColor={totalBal<0?"#E05252":"#1F2937"}
              sub={`${activeBanks.length} active${inactiveBanks.length?` · ${inactiveBanks.length} inactive`:""}`}/>
            <PremKpi plain label="Active Banks Balance"
              value={`${activeBal<0?"-":""}${cur} ${fmtAmt(Math.abs(activeBal))}`}
              valueColor={activeBal<0?"#E05252":"#1F2937"}
              sub={inactiveBanks.length?`Inactive: ${cur} ${fmtAmt(inactiveBal)}`:"No inactive banks"}/>
            <PremKpi plain label="Today — Money In" value={`${cur} ${fmtAmt(todayIn)}`} valueColor="#00A09D" sub="Excl. bank to bank transfers"/>
            <PremKpi plain label="Today — Money Out" value={`${cur} ${fmtAmt(todayOut)}`} valueColor="#E05252" sub="Excl. bank to bank transfers"/>
          </div>

          {bo.verify && (mismatched.length>0 || vMsg) && (
            <div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",padding:"9px 14px",marginBottom:12,borderRadius:8,
              background:mismatched.length?"#FEF2F2":"#F0FDF4",border:`1px solid ${mismatched.length?"#FECACA":"#BBF7D0"}`,
              color:mismatched.length?"#B91C1C":"#15803D",fontSize:13,fontWeight:600}}>
              <span style={{flex:1}}>{mismatched.length
                ? `${mismatched.length} bank${mismatched.length>1?"s have":" has"} a balance that does not match its history: ${mismatched.map(b=>b.name).join(", ")}.`
                : vMsg}</span>
              {mismatched.length>0 && !fixAsk && <Btn size="xs" onClick={()=>setFixAsk(true)}>Fix balances</Btn>}
              {mismatched.length>0 && fixAsk && <>
                <span style={{fontWeight:500}}>Set each balance to the total of its history?</span>
                <Btn size="xs" onClick={fixBalances}>Confirm</Btn><Btn size="xs" variant="ghost" onClick={()=>setFixAsk(false)}>Cancel</Btn></>}
            </div>)}

          <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap",marginBottom:12}}>
            {bo.search && <>
              <input value={bq} onChange={e=>setBq(e.target.value)} placeholder="Search bank name or account number…"
                style={{height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:13,width:280}}/>
              {[["all","All"],["active","Active"],["inactive","Inactive"]].map(([k,l])=>(
                <button key={k} type="button" onClick={()=>setBStat(k)}
                  style={{height:30,padding:"0 12px",borderRadius:15,cursor:"pointer",fontSize:13,fontWeight:600,whiteSpace:"nowrap",
                    border:`1px solid ${bStat===k?"#1769e0":"#E5E7EB"}`,background:bStat===k?"#1769e0":"#fff",color:bStat===k?"#fff":"#4B5563"}}>{l}</button>))}
            </>}
            <div style={{flex:1}}/>
            {bo.verify && <Btn size="xs" variant="ghost" onClick={()=>setVMsg(mismatched.length?"":"All bank balances match their history.")}>Verify Balances</Btn>}
          </div>

          {banks.length===0
            ? <Empty icon="🏦" msg="No bank accounts yet. Add your first bank account."/>
            : visBanks.length===0
            ? <Empty icon="🔍" msg="No bank matches your search."/>
            : bModern
            ? <div data-plain="1" style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(270px,1fr))",gap:12}}>
                {visBanks.map(b=>{
                  const inactive=b.status==="inactive"; const p=perBank[b.id]||{tin:0,tout:0,last:""}; const bad=r2(b.balance)!==r2(ledger[b.id]||0);
                  return (
                  <div key={b.id} onClick={()=>setHistBank(b)} style={{cursor:"pointer",background:inactive?"#FFF7ED":"#fff",border:`1px solid ${bad?"#FECACA":"#E3E8EF"}`,
                    borderTop:`3px solid ${inactive?"#F59E0B":"#1769e0"}`,borderRadius:12,padding:"12px 14px",boxShadow:"0 1px 2px rgba(16,24,40,.05)"}}>
                    <div style={{display:"flex",alignItems:"center",gap:8}}>
                      <div style={{fontSize:14,fontWeight:700,color:"var(--as-text)",flex:1,minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{b.name}</div>
                      {inactive && <span style={{fontSize:11.5,fontWeight:700,color:"#C2650A",background:"#FFE1C2",borderRadius:4,padding:"2px 6px"}}>INACTIVE</span>}
                      <span onClick={e=>e.stopPropagation()}><RowActionsMenu actions={[{label:"Edit", onClick:()=>setEditBank(b), bg:C.indigo[50], color:C.indigo[600], guard:false}]}/></span>
                    </div>
                    <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:2}}>{b.accType||"Current"}{b.number?` · •••• ${String(b.number).slice(-4)}`:""}</div>
                    <div style={{fontSize:21,fontWeight:700,margin:"10px 0 8px",color:b.balance<0?C.red[600]:"#1F2937"}}>{b.balance<0?"-":""}{cur} {fmtAmt(Math.abs(b.balance||0))}</div>
                    <div style={{display:"flex",justifyContent:"space-between",fontSize:13,color:"var(--as-text-2)"}}>
                      <span>Today In <b style={{color:"#00A09D"}}>{fmtAmt(p.tin)}</b></span>
                      <span>Today Out <b style={{color:"#E05252"}}>{fmtAmt(p.tout)}</b></span>
                    </div>
                    <div style={{fontSize:12.5,color:"var(--as-text-3)",marginTop:6}}>Last activity: {p.last?fmtDate(p.last):"—"}{bad && <span style={{color:"#DC2626",fontWeight:700}}> · Balance mismatch</span>}</div>
                  </div>);
                })}
              </div>
            : <Tbl headers={["#","Bank Name","Type","Account Number","Last Activity","Today In","Today Out","Balance",""]} colRight={[5,6,7]}>
                {visBanks.map((b,i)=>{
                  const inactive = b.status==="inactive"; const p=perBank[b.id]||{tin:0,tout:0,last:""}; const bad=r2(b.balance)!==r2(ledger[b.id]||0);
                  return (
                  <TR key={b.id}
                    onClick={()=>setHistBank(b)} style={{cursor:"pointer",
                      background: inactive ? "#FFF1E6" : (i%2===0?"#fff":"#F9FAFB")}}>
                    <TD muted>{i+1}</TD>
                    <TD bold>{b.name}{inactive && <span style={{marginLeft:8,fontSize:12,fontWeight:700,
                      color:"#C2650A",background:"#FFE1C2",borderRadius:4,padding:"2px 6px"}}>INACTIVE</span>}
                      {bad && <span style={{marginLeft:8,fontSize:12,fontWeight:700,color:"#DC2626"}}>Mismatch</span>}</TD>
                    <TD muted>{b.accType||"Current"}</TD>
                    <TD muted>{b.number||"—"}</TD>
                    <TD muted>{p.last?fmtDate(p.last):"—"}</TD>
                    <TD right color={C.green[600]}>{p.tin?`${cur} ${fmtAmt(p.tin)}`:"—"}</TD>
                    <TD right color={C.red[600]}>{p.tout?`${cur} ${fmtAmt(p.tout)}`:"—"}</TD>
                    <TD right bold color={b.balance<0?C.red[600]:C.slate[800]}>
                      {b.balance<0?"-":""}{cur} {fmtAmt(Math.abs(b.balance||0))}
                    </TD>
                    <TD right>
                      <span onClick={e=>e.stopPropagation()}><RowActionsMenu actions={[{label:"Edit", onClick:()=>setEditBank(b), bg:C.indigo[50], color:C.indigo[600], guard:false}]}/></span>
                    </TD>
                  </TR>
                  );
                })}
              </Tbl>
          }
        </>
      )}

      {tab==="payment" && <BankPaymentTab cur={cur} banks={banks} onDone={reload}/>}
      {tab==="b2b"     && <BankB2BTab     cur={cur} banks={banks} onDone={reload}/>}

      {showAdd && <AddBankModal cur={cur} onClose={()=>{setShowAdd(false);reload();}}/>}
      {editBank && <AddBankModal cur={cur} editBank={editBank} onClose={()=>{setEditBank(null);reload();}}/>}
    </div>
  );
}


function AddBankModal({cur,onClose,editBank}) {
  const isEdit = !!editBank;
  const [name,setName]       = useState(editBank?.name||"");
  const [number,setNumber]   = useState(editBank?.number||"");
  const [opening,setOpening] = useState(isEdit?String(editBank.balance||0):"");
  const [status,setStatus]   = useState(editBank?.status||"active");
  const [accType,setAccType] = useState(editBank?.accType||"Current");
  const [delAsk,setDelAsk]   = useState(false);
  const [err,setErr]         = useState("");
  const canDelete = isEdit && !bankHasHistory(editBank.id) && !(Number(editBank.balance)||0);

  const doDelete = ()=>{
    if(!canDelete) return;
    DB.set("banks",(DB.get("banks")||[]).filter(b=>b.id!==editBank.id));
    onClose();
  };
  const save = ()=>{
    if(isEdit){
      const list = DB.get("banks");
      const idx = list.findIndex(b=>b.id===editBank.id);
      if(idx!==-1){ list[idx] = {...list[idx], status, accType}; DB.set("banks",list); }
      onClose();
      return;
    }
    if(!name.trim()){setErr("Bank name is required");return;}
    if((DB.get("banks")||[]).some(b=>normPartyName(b.name)===normPartyName(name))){setErr("A bank with this name already exists");return;}
    const openAmt = parseFloat(opening)||0;
    const nb = {id:genId(),name:name.trim(),number:number.trim(),accType,balance:openAmt,status,createdAt:new Date().toISOString()};
    const list = DB.get("banks"); list.push(nb); DB.set("banks",list);
    if(openAmt!==0){   // a negative opening (overdraft) also needs its ledger row, otherwise the balance never matches the ledger
      const txs = DB.get("bank_transactions");
      txs.push({id:genId(),bankId:nb.id,type:openAmt>0?"in":"out",amount:Math.abs(openAmt),transaction:"Opening Balance",note:"Opening Balance",ref:"opening",date:todayS(),createdAt:new Date().toISOString()});
      DB.set("bank_transactions",txs);
    }
    onClose();
  };

  const fldSt = {height:36,borderRadius:8,background:"#F9FAFB",fontSize:13};
  const lbl   = { fontSize:13, fontWeight:600, color:"var(--as-text)", marginBottom:6, display:"block" };
  const sectionLbl = (label) => (
    <div style={{fontSize:13,fontWeight:700,color:C.indigo[600],
      textTransform:"uppercase",letterSpacing:"0.5px",
      paddingBottom:8,marginBottom:16,borderBottom:`1px solid ${C.slate[100]}`}}>
      {label}
    </div>
  );

  return (
    <Modal
      title={
        <span style={{display:"flex",alignItems:"center",gap:9}}>
          <span style={{width:8,height:8,borderRadius:"50%",background:C.indigo[600],flexShrink:0}}/>
          <span style={{fontSize:13,fontWeight:700,letterSpacing:"0.4px",textTransform:"uppercase",color:"var(--as-text)"}}>
            {isEdit ? "Edit Bank Account" : "Add Bank Account"}
          </span>
        </span>
      }
      onClose={onClose} width={780}>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"0 32px"}}>

        <div>
          {sectionLbl("Account Information")}
          <div style={{marginBottom:16}}>
            <label style={lbl}>Bank Name <span style={{color:C.red[500]}}>*</span></label>
            <Inp value={name} onChange={setName} disabled={isEdit}
              placeholder="e.g. HBL Main Branch / DAB" style={fldSt}/>
          </div>
          <div style={{marginBottom:16}}>
            <label style={lbl}>Account Number / IBAN</label>
            <Inp value={number} onChange={setNumber} disabled={isEdit}
              placeholder="e.g. 01234567890123" style={fldSt}/>
          </div>
          <div>
            <label style={lbl}>Account Type</label>
            <Sel value={accType} onChange={setAccType} style={fldSt}>
              {BANK_TYPES.map(t=><option key={t} value={t}>{t}</option>)}
            </Sel>
          </div>
        </div>

        <div>
          {sectionLbl("Financial Balance & Status")}
          <div style={{marginBottom:16}}>
            <label style={lbl}>Opening Balance</label>
            <Inp value={opening} onChange={setOpening} disabled={isEdit}
              placeholder="0.00" type="number" style={fldSt}/>
          </div>
          <div>
            <label style={lbl}>Status</label>
            <Sel value={status} onChange={setStatus} style={fldSt}>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </Sel>
            {status==="inactive" && <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:6}}>
              An inactive bank cannot be used for new payments, but its balance and history stay in your reports{isEdit&&Number(editBank.balance)?` (balance ${cur} ${fmtAmt(editBank.balance)})`:""}.</div>}
          </div>
        </div>
      </div>

      <ErrBox msg={err}/>
      <div style={{display:"flex",gap:8,justifyContent:"flex-end",marginTop:20,
        paddingTop:16,borderTop:`1px solid ${C.slate[100]}`}}>
        {isEdit && (canDelete
          ? (delAsk
              ? <><span style={{alignSelf:"center",fontSize:13,color:C.red[600]}}>Delete this bank permanently?</span>
                  <Btn onClick={doDelete} style={{background:C.red[600]}}>Confirm Delete</Btn><Btn onClick={()=>setDelAsk(false)} variant="ghost">No</Btn></>
              : (actionLevel("Delete")!==false && <Btn onClick={()=>setDelAsk(true)} variant="ghost" style={{color:C.red[600],marginRight:"auto"}}>Delete</Btn>))
          : <span style={{alignSelf:"center",marginRight:"auto",fontSize:13,color:"var(--as-text-3)"}}>A bank with history cannot be deleted. Set it to Inactive instead.</span>)}
        <Btn onClick={onClose} variant="ghost">Cancel</Btn>
        <Btn onClick={save} style={{background:"#1769e0"}}>{isEdit?"Save Changes":"Add Bank"}</Btn>
      </div>
    </Modal>
  );
}


// ── Bank History — full page (not a modal), same pattern as Inventory's Stock Ledger ──
function BankHistoryPage({ cur, bank, onBack, navigate }) {
  const bkCs=useColSet("bank_hist2",["ref","note","entry"],["ref","note"]); const byOn=modeOf(bkCs,false);
  const bo = bankOpts();
  const [from, setFrom] = useState(()=>rangeFromFor("daily"));
  const [to, setTo]     = useState(todayS());
  const [q,setQ]=useState(""); const [typeF,setTypeF]=useState("all"); const [catF,setCatF]=useState("all");
  const [viewBill,setViewBill]=useState(null);
  const [revFor,setRevFor]=useState(null); const [revWhy,setRevWhy]=useState(""); const [revErr,setRevErr]=useState(""); const [tick,setTick]=useState(0);
  const [liveBank,setLiveBank]=useState(bank); const [showCan,setShowCan]=useState(true);
  const bankNow = (DB.get("banks")||[]).find(b=>b.id===bank.id) || liveBank;

  const allTx = [...DB.get("bank_transactions"),...(showCan?ledgerGhosts("bank_transactions"):[])]
    .filter(t => t.bankId === bank.id)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt||"").localeCompare(b.createdAt||""));
  // running balance over the WHOLE history, so every row carries the true balance
  let acc = 0; const withRun = allTx.map(t => { acc = r2(acc + (t.ghost?0:(t.type==="in"?t.amount:-t.amount))); return {...t, run:acc}; });
  const catOfB = t => t.transaction || (t.type==="in" ? "Bank In" : "Bank Out");
  const inRange = withRun.filter(t => (!from || t.date>=from) && (!to || t.date<=to));
  const openingBal = from ? r2(allTx.filter(t=>t.date<from).reduce((sum,t)=>sum+(t.ghost?0:(t.type==="in"?t.amount:-t.amount)),0)) : 0;
  const needle = q.trim().toLowerCase();
  const hasExtra = !!needle || typeF!=="all" || catF!=="all";
  const match = t => (typeF==="all"||t.type===typeF) && (catF==="all"||catOfB(t)===catF)
    && (!needle || `${catOfB(t)} ${t.detail||""} ${t.note||""} ${t.ref||""} ${t.amount}`.toLowerCase().includes(needle));
  const rows = inRange.filter(match);
  const cats = [...new Set(inRange.map(catOfB))].sort();
  const tIn  = rows.reduce((sum, r) => sum + (r.type === "in" && !r.ghost ? r.amount : 0), 0);
  const tOut = rows.reduce((sum, r) => sum + (r.type === "out" && !r.ghost ? r.amount : 0), 0);
  const cls  = inRange.length ? inRange[inRange.length - 1].run : openingBal;

  // Compare with the previous period of the same length (display only)
  const cmp = (()=>{
    if(!bo.compare || !from || !to || to<from) return null;
    const days=Math.round((new Date(to)-new Date(from))/86400000)+1;
    const pTo=rpAddDays(from,-1), pFrom=rpAddDays(from,-days);
    const prev=withRun.filter(t=>!t.ghost&&t.date>=pFrom&&t.date<=pTo&&match(t));
    return {pi:prev.reduce((x,t)=>x+(t.type==="in"?t.amount:0),0), po:prev.reduce((x,t)=>x+(t.type==="out"?t.amount:0),0), days};
  })();

  const refNoOf = t => cbRefNo(t);
  const typeLabel = t => { const s=bkSource(t); return s ? s.label.replace(/ [A-Z]*-?\d.*$/,"") : (t.reversed?"Reversed":""); };
  const openSource = t => { if(!bo.source) return; const s=bkSource(t); if(!s) return; if(s.kind==="bill") setViewBill(s.bill); else navigate&&navigate(s.key,s.con); };
  const canReverse = t => !t.ghost && bo.reverse && /^(pay|b2b)-/.test(t.ref||"") && !t.reversed && !cancelDayMsg(t.date);

  const doReverse = () => {
    const why = revWhy.trim();
    if(!why){ setRevErr("Please write the reason"); return; }
    { const dm=cancelDayMsg(revFor.date); if(dm){ setRevErr(dm); return; } }
    // would a reversal take any bank below zero? (only when the Negative balance rule is Block)
    if(bo.negative==="block"){
      const bad=(DB.get("bank_transactions")||[]).filter(t=>t.ref===revFor.ref&&!t.reversed&&t.type==="in")
        .find(t=>{ const b=(DB.get("banks")||[]).find(x=>x.id===t.bankId); return b && r2((b.balance||0)-t.amount)<0; });
      if(bad){ setRevErr("This reversal would make a bank balance negative."); return; }
    }
    if(!bankReverseByRef(revFor.ref, why)){ setRevErr("Nothing to reverse"); return; }
    setRevFor(null); setRevWhy(""); setRevErr(""); setTick(tick+1);
  };

  const printSlip = t => {
    const isIn=t.type==="in";
    const row=(k,v,big)=>`<tr><td style="padding:6px 0;color:#64748b;width:30%;vertical-align:top">${k}</td><td style="padding:6px 0;${big?"font-size:18px;":""}font-weight:${big?800:600}">${v}</td></tr>`;
    const html=`${printCompanyHeader(false)}${printTitleBar(isIn?"Bank Receipt Voucher":"Bank Payment Voucher")}
      <table style="margin-top:10px;border-top:1.5px solid #000;border-bottom:1px solid #cbd5e1"><tbody>
        ${row("Bank",rpEsc(bank.name)+(bank.number?` (${rpEsc(bank.number)})`:""))}
        ${row("Ref No.",rpEsc(refNoOf(t)||"—"))}
        ${row("Date & Time",rpEsc(fmtDateTime(t.date,t.createdAt)))}
        ${row("Transaction",rpEsc(catOfB(t)))}
        ${row("Detail",rpEsc(cbNoteText(t)||"—"))}
        ${row("Amount",`${rpEsc(cur)} ${fmtAmt(t.amount)}`,true)}
        ${row("In words",(numberToWords(t.amount)?rpEsc(numberToWords(t.amount))+" only":""))}
        ${t.note?row("Note",rpEsc(t.note)):""}
      </tbody></table>
      <div style="display:flex;justify-content:space-between;margin-top:46px;font-size:11.5px;color:#334155">
        <div style="border-top:1px solid #000;padding-top:4px;width:40%;text-align:center">${isIn?"Received by":"Paid by"}</div>
        <div style="border-top:1px solid #000;padding-top:4px;width:40%;text-align:center">${isIn?"Paid by":"Received by"}</div>
      </div>`;
    openPrintWindow(html,"a4");
  };

  const exportCSV = () => {
    const esc=v=>`"${String(v??"").replace(/"/g,'""')}"`;
    const hz=hiddenIdx(bkCs,{ref:[3],note:[4,5]});
    const lines=[dropIdx(["Date","Time","Transaction","Ref No.","Detail","Note","Money In","Money Out","Balance"],hz).map(esc).join(",")];
    rows.forEach(t=>{ if(t.ghost) return; const d=t.createdAt?new Date(t.createdAt):null;
      lines.push(dropIdx([t.date,d?`${pad(d.getHours())}:${pad(d.getMinutes())}`:"",catOfB(t),refNoOf(t),cbNoteText(t),t.note||"",t.type==="in"?t.amount:"",t.type==="out"?t.amount:"",t.run],hz).map(esc).join(",")); });
    const blob=new Blob(["﻿"+lines.join("\r\n")],{type:"text/csv;charset=utf-8"});
    const url=URL.createObjectURL(blob); const a=document.createElement("a");
    a.href=url; a.download=`bank_${bank.name.replace(/\W+/g,"_")}_${from||"all"}_${to||"time"}.csv`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(url),1500);
  };

  const handlePrintReport = () => {
    // Opening Balance = bank's net position strictly before the first printed day
    let runP = openingBal;
    const prow = rows.map((t,i)=>{
      runP = t.run;
      return [
        i+1,
        fmtDateTime(t.date,t.createdAt),
        catOfB(t),
        refNoOf(t) || "—",
        [cbNoteText(t), t.note].filter(Boolean).join("\n") || "—",
        t.type==="in"  ? `${cur} ${fmtAmt(t.amount)}` : "—",
        t.type==="out" ? `${cur} ${fmtAmt(t.amount)}` : "—",
        rpMoney(t.run,cur),
      ];
    });
    openPrintWindow(buildReportHTML({
      title:"Bank Statement",
      details:{heading:"Bank Details", name:`Name: ${bank.name}`, lines:[...(bank.number?[`A/C No: ${bank.number}`]:[]),`Type: ${bank.accType||"Current"}`]},
      fromDate:from, toDate:to, hide:hiddenIdx(bkCs,{ref:[3],note:[4]}),
      columns:[{label:"#"},{label:"Date & Time"},{label:"Transaction"},{label:"Ref No."},{label:"Note"},
               {label:"Money In",align:"right"},{label:"Money Out",align:"right"},{label:"Balance",align:"right"}],
      openingRow:["",from?fmtDate(from):"—",{t:"Opening Balance",b:true},"","Balance Brought Forward","—","—",{t:rpMoney(openingBal,cur),b:true}],
      rows:prow,
      totalRow:["","",{t:"Closing",b:true},"","",
        {t:`${cur} ${fmtAmt(tIn)}`,b:true},{t:`${cur} ${fmtAmt(tOut)}`,b:true},{t:rpMoney(cls,cur),b:true}],
    }), "a4");
  };

  const chip=(on,color)=>({height:30,padding:"0 12px",borderRadius:15,cursor:"pointer",fontSize:13,fontWeight:600,whiteSpace:"nowrap",border:`1px solid ${on?color:"#E5E7EB"}`,background:on?color:"#fff",color:on?"#fff":"#4B5563"});
  const smallBtn={height:26,padding:"0 9px",borderRadius:6,cursor:"pointer",fontSize:12.5,fontWeight:600,border:`1px solid ${C.slate[200]}`,background:"#fff",color:"var(--as-text)"};
  const hdrs=["#","Date","Transaction","Ref No.","Note","Money In","Money Out","Balance",...((bo.slip||bo.reverse)?[""]:[]),...byHeads(byOn,false)];

  return (
    <div className="mod">
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:16}}>
        <button onClick={onBack} style={{height:32,padding:"0 12px",background:"#fff",
          border:`1px solid ${C.slate[200]}`,borderRadius:6,fontSize:13,fontWeight:600,
          color:"var(--as-text)",cursor:"pointer",display:"flex",alignItems:"center",gap:5}}>
          ← Back
        </button>
        <div style={{fontSize:16.5,fontWeight:700,color:"var(--as-text)"}}>{bank.name}</div>
        <div style={{fontSize:13,color:"var(--as-text-2)"}}>· {bankNow.accType||"Current"}{bank.number?` · ${bank.number}`:""}</div>
        <div style={{flex:1}}/>
        <div style={{fontSize:13,color:"var(--as-text-2)"}}>Current balance <b style={{color:(bankNow.balance||0)<0?C.red[600]:"#1F2937"}}>{cur} {fmtAmt(bankNow.balance||0)}</b></div>
      </div>

      {/* KPI Cards */}
      <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:10,marginBottom:16}}>
        <PremKpi plain label="Opening Balance" value={`${openingBal<0?"-":""}${cur} ${fmtAmt(Math.abs(openingBal))}`} valueColor={openingBal<0?"#E05252":"#1F2937"} sub={from?"Brought forward":"From the beginning"}/>
        <PremKpi plain label={`Money In${hasExtra?" (filtered)":""}`}  value={`${cur} ${fmtAmt(tIn)}`}  valueColor="#00A09D" sub="Selected period" {...bkCmpSub(cmp,tIn,cmp?.pi,true)}/>
        <PremKpi plain label={`Money Out${hasExtra?" (filtered)":""}`} value={`${cur} ${fmtAmt(tOut)}`} valueColor="#E05252" sub="Selected period" {...bkCmpSub(cmp,tOut,cmp?.po,false)}/>
        <PremKpi plain label="Closing Balance" value={`${cls<0?"-":""}${cur} ${fmtAmt(Math.abs(cls))}`}
          valueColor={cls<0?"#E05252":"#1F2937"} sub="End of period"/>
      </div>

      {/* Date filter */}
      <div style={{ display: "flex", gap: 10, marginBottom: 10, alignItems: "flex-end", flexWrap:"wrap" }}>
        <div style={{ flex: 1, minWidth:140 }}><Label>From</Label><Inp value={from} onChange={setFrom} type="date" /></div>
        <div style={{ flex: 1, minWidth:140 }}><Label>To</Label><Inp value={to} onChange={setTo} type="date" /></div>
        <DateChips from={from} to={to} onPick={(f,t)=>{setFrom(f);setTo(t);}}/>
        <Btn size="sm" variant="ghost" onClick={exportCSV}>Export CSV</Btn>
        <ColsMenu cs={bkCs} all={CB_COLS}/>
        <PrintBtn onClick={handlePrintReport}/>
      </div>
      {bo.search && (
        <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap",marginBottom:12}}>
          <input value={q} onChange={e=>setQ(e.target.value)} placeholder="Search note, reference or amount…" style={{height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:13,width:260}}/>
          {[["all","All"],["in","Money In"],["out","Money Out"]].map(([k,l])=><button key={k} type="button" onClick={()=>setTypeF(k)} style={chip(typeF===k,k==="in"?"#16a34a":k==="out"?"#dc2626":"#1769e0")}>{l}</button>)}
          <button type="button" data-bk="show-cancelled" onClick={()=>setShowCan(v=>!v)} style={chip(showCan,"#6B7280")}>Show cancelled</button>
          <select value={catF} onChange={e=>setCatF(e.target.value)} style={{height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 8px",fontSize:13,maxWidth:220}}>
            <option value="all">All transaction types</option>
            {cats.map(c=><option key={c} value={c}>{c}</option>)}
          </select>
        </div>)}

      {rows.length === 0
        ? <Empty icon="📋" msg="No transactions found." />
        : (
          <>
          <div style={{overflowX:"auto",overflowY:"visible",height:"auto"}}>
          <Tbl headers={hdrs} colRight={[5, 6, 7]} hide={hidePos(bkCs,{ref:4,note:5})}>
            {from && !hasExtra && (
              <TR style={{background:"#F3F4F6"}}>
                <TD/><TD/><TD bold muted>Opening Balance</TD><TD/><TD/><TD/><TD/>
                <TD right bold>{openingBal<0?"-":""}{cur} {fmtAmt(Math.abs(openingBal))}</TD>
                {(bo.slip||bo.reverse)&&<TD/>}{byOn&&<TD/>}
              </TR>)}
            {rows.map((r, i) => {
              const src = (bo.source&&!r.ghost) ? bkSource(r) : null;
              return (
              <TR key={r.id} style={{background:i%2===0?"#fff":"#F9FAFB",opacity:r.ghost?0.7:1}}>
                <TD muted>{i+1}</TD>
                <TD muted style={{lineHeight:1.5}}>{<DateTimeCell date={r.date} createdAt={r.createdAt}/>}</TD>
                <TD bold style={{lineHeight:1.5}}>
                  {src
                    ? <span onClick={()=>openSource(r)} style={{color:"#1769e0",cursor:"pointer",textDecoration:"underline dotted"}}>{catOfB(r)}</span>
                    : catOfB(r)}
                  {r.reversed && <span style={{marginLeft:8,fontSize:11.5,fontWeight:700,color:"#B45309"}}>REVERSED</span>}
                  {r.ghost&&<div style={{marginTop:3}}><CancelTag/></div>}
                </TD>
                <TD style={{lineHeight:1.4}}>
                  {refNoOf(r) ? <div style={{fontFamily:"'Inter',system-ui,sans-serif",fontSize:13,fontWeight:700,color:"var(--as-text)"}}>{refNoOf(r)}</div> : <span style={{color:C.slate[300]}}>—</span>}
                  {typeLabel(r) && <div style={{fontSize:12,color:"var(--as-text-3)"}}>{typeLabel(r)}</div>}
                </TD>
                <TD style={{lineHeight:1.5}}>
                  {cbNoteText(r) && <div style={{fontSize:13,color:"var(--as-text)"}}>{cbNoteText(r)}</div>}
                  {r.note && (
                    <div style={{fontSize:13,color:"var(--as-text-3)",fontFamily:"'Inter',system-ui,sans-serif",
                      whiteSpace:"pre-wrap",lineHeight:1.45,marginTop:2,maxWidth:240}}>
                      {wrapText(r.note,[40,40,40]).join("\n")}
                    </div>
                  )}
                  <ByLine rec={r} cols/>
                </TD>
                <TD right color={C.green[600]} style={{lineHeight:1.5}}>{r.ghost?(r.type==="in"?<><div>0</div><WasAmt cur={cur} amount={r.amount}/></>:"—"):(r.type === "in"  ? `${cur} ${fmtAmt(r.amount)}` : "—")}</TD>
                <TD right color={C.red[600]} style={{lineHeight:1.5}}>{r.ghost?(r.type==="out"?<><div>0</div><WasAmt cur={cur} amount={r.amount}/></>:"—"):(r.type === "out" ? `${cur} ${fmtAmt(r.amount)}` : "—")}</TD>
                <TD right bold color={r.run < 0 ? C.red[600] : C.slate[800]} style={{lineHeight:1.5}}>
                  {r.run < 0 ? "-" : ""}{cur} {fmtAmt(Math.abs(r.run))}
                </TD>
                {(bo.slip||bo.reverse) && (
                  <TD right>
                    <span style={{display:"inline-flex",gap:6}}>
                      {bo.slip && !r.ghost && <button type="button" title="Print voucher" style={smallBtn} onClick={()=>printSlip(r)}>Slip</button>}
                      {canReverse(r) && <button type="button" title="Reverse this entry" style={{...smallBtn,color:"#B45309"}} onClick={()=>{setRevFor(r);setRevWhy("");setRevErr("");}}>Reverse</button>}
                    </span>
                  </TD>)}
                {byOn&&<ByCells by={byOn} rec={r} edit={false}/>}
              </TR>);
            })}

            <TR isTotal style={{background:"#EFF6FF",borderTop:`2px solid ${C.indigo[200]}`,borderBottom:"none"}}>
              <TD style={{padding:"11px 12px"}} /><TD style={{padding:"11px 12px"}} />
              <TD bold style={{padding:"11px 12px"}}>Totals</TD>
              <TD style={{padding:"11px 12px"}} /><TD style={{padding:"11px 12px"}} />
              <TD right bold color={C.green[700]} style={{padding:"11px 12px"}}>{cur} {fmtAmt(tIn)}</TD>
              <TD right bold color={C.red[700]} style={{padding:"11px 12px"}}>{cur} {fmtAmt(tOut)}</TD>
              <TD right bold color={cls < 0 ? C.red[600] : C.indigo[600]} style={{padding:"11px 12px"}}>
                {cls < 0 ? "-" : ""}{cur} {fmtAmt(Math.abs(cls))}
              </TD>
              {(bo.slip||bo.reverse)&&<TD style={{padding:"11px 12px"}}/>}{byOn&&<TD/>}
            </TR>
          </Tbl>
          </div>
          <div style={{height:24}}/>
          </>
        )
      }

      {viewBill && <BillQuickViewModal bill={viewBill} cur={cur} onClose={()=>setViewBill(null)}/>}
      {revFor && (
        <Modal title="Reverse this entry" onClose={()=>setRevFor(null)} width={460}>
          <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:10}}>
            {catOfB(revFor)} of {cur} {fmtAmt(revFor.amount)} will be cancelled with opposite entries on every account it touched (Cashbook or the other bank). Nothing is deleted; both records stay in history.
          </div>
          <Label>Reason (required)</Label>
          <Inp value={revWhy} onChange={setRevWhy} placeholder="Why is this entry being reversed?"/>
          <ErrBox msg={revErr}/>
          <div style={{display:"flex",gap:8,justifyContent:"flex-end",marginTop:16}}>
            <Btn variant="ghost" onClick={()=>setRevFor(null)}>Cancel</Btn>
            <Btn onClick={doReverse} style={{background:"#B45309"}}>Reverse Entry</Btn>
          </div>
        </Modal>)}
    </div>
  );
}


// ── Bank Payment tab (Cash ↔ Bank) — inline card, no longer a modal ──
function BankPaymentTab({ cur, banks, onDone }) {
  const bo = bankOpts(); const busy = useRef(false); const [warnKey,setWarnKey] = useState("");
  const [type, setType]     = useState("send");
  const [bankId, setBankId] = useState((banks.find(b=>b.status!=="inactive")||{}).id || "");
  const [amount, setAmount] = useState("");
  const [note, setNote]     = useState("");
  const [err, setErr]       = useState("");
  const [done, setDone]     = useState(false);

  const bank     = banks.find(b => b.id === bankId);
  const shopBal  = (()=>{
    const cb=DB.get("cashbook")||[];
    return cb.reduce((s,e)=>s+(e.type==="in"?e.amount:-e.amount),0);
  })();
  // live preview: balances as they will be after this entry (amount typed, not yet submitted)
  const liveAmt   = Math.max(parseFloat(amount)||0,0);
  const bankAfter = r2((bank?.balance||0) + (type==="send"?liveAmt:-liveAmt));
  const shopAfter = r2(shopBal + (type==="send"?-liveAmt:liveAmt));

  const save = () => {
    if (!bankId) { setErr("Select a bank"); return; }
    const amt = parseFloat(amount);
    if (!amt || amt <= 0) { setErr("Enter a valid amount"); return; }
    if (!bank || bank.status==="inactive") { setErr("This bank is inactive"); return; }
    if (busy.current) return;
    if (type === "received") {
      const nb = r2((bank.balance||0) - amt);
      if (nb < 0 && bo.negative !== "off") {
        if (bo.negative === "block") { setErr(`Not enough balance in ${bank.name}. Available: ${cur} ${fmtAmt(bank.balance||0)}`); return; }
        const k = `${bankId}|${amt}`;
        if (warnKey !== k) { setWarnKey(k); setErr(`Warning: this withdrawal makes ${bank.name} negative (-${cur} ${fmtAmt(Math.abs(nb))}). Press Submit again to continue.`); return; }
      }
    }
    busy.current = true; setTimeout(()=>{ busy.current=false; }, 800);
    const ref  = `pay-${genId()}`;

    if (type === "send") {
      cashbookEntry({
        type: "out", amount: amt, ref, date: todayS(),
        transaction: "Cash Deposit", detail: `Deposited to ${bank?.name||"Bank"}`, note: note.trim(),
      });
      bankEntry({
        bankId, type: "in", amount: amt, ref, date: todayS(),
        transaction: "Cash Deposit",
        detail: `Deposited from cash`, note: note.trim(),
      });
    } else {
      bankEntry({
        bankId, type: "out", amount: amt, ref, date: todayS(),
        transaction: "Cash Withdrawal",
        detail: `Withdrawn to cash`, note: note.trim(),
      });
      cashbookEntry({
        type: "in", amount: amt, ref, date: todayS(),
        transaction: "Cash Withdrawal", detail: `Received from ${bank?.name||"Bank"}`, note: note.trim(),
      });
    }
    setErr(""); setWarnKey(""); setAmount(""); setNote(""); setDone(true);
    onDone();
    setTimeout(()=>setDone(false),2000);
  };

  const fldSt = {height:36,borderRadius:8,background:"#F9FAFB",fontSize:13};

  return (
    <div style={{maxWidth:900,background:"#fff",borderRadius:8,border:`1px solid ${C.slate[200]}`,overflow:"hidden"}}>
      <div style={{padding:"12px 20px",background:C.slate[100],
        textAlign:"center",fontSize:13,fontWeight:700,letterSpacing:"0.6px",
        color:"var(--as-text)",textTransform:"uppercase"}}>
        Bank Transaction
      </div>

      <div style={{padding:"22px 24px 24px"}}>
        {/* Big toggle: Withdraw / Send */}
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:16,marginBottom:20}}>
          <div onClick={()=>setType("received")}
            style={{padding:"18px 12px",borderRadius:8,cursor:"pointer",textAlign:"center",
              border:`1.5px solid ${type==="received"?"#1769e0":C.slate[200]}`,
              background:type==="received"?"#1769e0":"#F9FAFB",
              color:type==="received"?"#fff":C.slate[700],
              fontSize:14,fontWeight:700,transition:"all 0.12s"}}>
            Withdraw Payment
          </div>
          <div onClick={()=>setType("send")}
            style={{padding:"18px 12px",borderRadius:8,cursor:"pointer",textAlign:"center",
              border:`1.5px solid ${type==="send"?"#1769e0":C.slate[200]}`,
              background:type==="send"?"#1769e0":"#F9FAFB",
              color:type==="send"?"#fff":C.slate[700],
              fontSize:14,fontWeight:700,transition:"all 0.12s"}}>
            Send Payment
          </div>
        </div>

        {/* Name (bank) + Amount side by side */}
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:24,marginBottom:16}}>
          <div>
            <label style={{fontSize:13,fontWeight:600,color:"var(--as-text)",marginBottom:6,display:"block"}}>
              Name <span style={{color:C.red[500]}}>*</span>
            </label>
            <Sel value={bankId} onChange={setBankId} style={fldSt}>
              {banks.length===0 && <option value="">— No banks yet —</option>}
              {banks.filter(b=>b.status!=="inactive").map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Sel>
          </div>
          <div>
            <label style={{fontSize:13,fontWeight:600,color:"var(--as-text)",marginBottom:6,display:"block"}}>
              Amount <span style={{color:C.red[500]}}>*</span>
            </label>
            <Inp value={amount} onChange={setAmount} placeholder="Amount" type="number" style={fldSt}/>
            <AmountInWords amount={amount} cur={cur}/>
          </div>
        </div>

        {/* Comments */}
        <div style={{marginBottom:18}}>
          <Inp value={note} onChange={setNote} placeholder="Comments (Optional)" style={fldSt}/>
        </div>

        <ErrBox msg={err} />
        <div style={{display:"flex",justifyContent:"flex-end"}}>
          <Btn onClick={save} variant={done?"success":"primary"}
            style={done?{}:{background:C.green[600]}} size="md">
            {done?"✓ Submitted":"Submit"}
          </Btn>
        </div>
      </div>

      {/* Bank / Shop Info */}
      <div style={{borderTop:`1px solid ${C.slate[100]}`,padding:"20px 24px 24px"}}>
        <div style={{textAlign:"center",fontSize:14,fontWeight:700,color:"var(--as-text)",marginBottom:16}}>
          Bank / Shop Info
        </div>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",
          padding:"10px 0",borderBottom:`1px solid ${C.slate[100]}`}}>
          <span style={{fontSize:13,color:"var(--as-text-2)"}}>Cash In Bank {bank?`(${bank.name})`:""}</span>
          <div style={{textAlign:"right"}}>
            <div style={{fontSize:12,color:"var(--as-text-3)",textTransform:"uppercase",letterSpacing:"0.4px"}}>Balance</div>
            <div data-pt="bank-live" style={{fontSize:16.5,fontWeight:700,color:(liveAmt?bankAfter:(bank?.balance||0))>=0?C.slate[800]:C.red[600]}}>
              {cur} {fmtAmt(liveAmt?bankAfter:(bank?.balance||0))}
            </div>
            {liveAmt>0&&<div style={{fontSize:12,color:"var(--as-text-3)"}}>Now {cur} {fmtAmt(bank?.balance||0)}</div>}
          </div>
        </div>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"10px 0"}}>
          <span style={{fontSize:13,color:"var(--as-text-2)"}}>Cash In Shop</span>
          <div style={{textAlign:"right"}}>
            <div style={{fontSize:12,color:"var(--as-text-3)",textTransform:"uppercase",letterSpacing:"0.4px"}}>Balance</div>
            <div data-pt="shop-live" style={{fontSize:16.5,fontWeight:700,color:(liveAmt?shopAfter:shopBal)>=0?C.slate[800]:C.red[600]}}>
              {cur} {fmtAmt(liveAmt?shopAfter:shopBal)}
            </div>
            {liveAmt>0&&<div style={{fontSize:12,color:"var(--as-text-3)"}}>Now {cur} {fmtAmt(shopBal)}</div>}
          </div>
        </div>
      </div>
    </div>
  );
}


// ── B to B Transfer tab — inline card, no longer a modal ──
function BankB2BTab({ cur, banks, onDone }) {
  const bo = bankOpts(); const busy = useRef(false); const [warnKey,setWarnKey] = useState("");
  const actB = banks.filter(b=>b.status!=="inactive");
  const [fromId, setFromId] = useState(actB[0]?.id || "");
  const [toId, setToId]     = useState(actB[1]?.id || actB[0]?.id || "");
  const [amount, setAmount] = useState("");
  const [note, setNote]     = useState("");
  const [err, setErr]       = useState("");
  const [done, setDone]     = useState(false);

  const fromBank = banks.find(b => b.id === fromId);
  const toBank   = banks.find(b => b.id === toId);
  const amtNum   = parseFloat(amount) || 0;
  const fromClosing = (fromBank?.balance||0) - amtNum;
  const toClosing   = (toBank?.balance||0)   + amtNum;

  const save = () => {
    if (actB.length < 2) { setErr("Need at least 2 active bank accounts"); return; }
    if (fromId === toId)  { setErr("From and To bank cannot be same"); return; }
    const amt   = parseFloat(amount);
    if (!amt || amt <= 0) { setErr("Enter a valid amount"); return; }
    const fromB = banks.find(b => b.id === fromId);
    const toB   = banks.find(b => b.id === toId);
    if (!fromB || !toB || fromB.status==="inactive" || toB.status==="inactive") { setErr("Both banks must be active"); return; }
    if (busy.current) return;
    const nb = r2((fromB.balance||0) - amt);
    if (nb < 0 && bo.negative !== "off") {
      if (bo.negative === "block") { setErr(`Not enough balance in ${fromB.name}. Available: ${cur} ${fmtAmt(fromB.balance||0)}`); return; }
      const k = `${fromId}|${toId}|${amt}`;
      if (warnKey !== k) { setWarnKey(k); setErr(`Warning: this transfer makes ${fromB.name} negative (-${cur} ${fmtAmt(Math.abs(nb))}). Press Submit again to continue.`); return; }
    }
    busy.current = true; setTimeout(()=>{ busy.current=false; }, 800);
    const ref   = `b2b-${genId()}`;

    bankEntry({ bankId: fromId, type: "out", amount: amt, ref, date: todayS(),
      transaction: "Bank Transfer", detail: `To ${toB?.name}`, note: note.trim() });
    bankEntry({ bankId: toId,   type: "in",  amount: amt, ref, date: todayS(),
      transaction: "Bank Transfer", detail: `From ${fromB?.name}`, note: note.trim() });

    setErr(""); setWarnKey(""); setAmount(""); setNote(""); setDone(true);
    onDone();
    setTimeout(()=>setDone(false),2000);
  };

  const fldSt = {height:36,borderRadius:8,background:"#F9FAFB",fontSize:13};
  const cellSt = {padding:"9px 14px",fontSize:13,color:"var(--as-text)"};

  return (
    <div style={{maxWidth:900}}>
      <div style={{background:"#fff",borderRadius:8,border:`1px solid ${C.slate[200]}`,overflow:"hidden",marginBottom:20}}>
        <div style={{padding:"12px 20px",background:C.slate[100],
          textAlign:"center",fontSize:13,fontWeight:700,letterSpacing:"0.6px",
          color:"var(--as-text)",textTransform:"uppercase"}}>
          Bank Transaction
        </div>

        <div style={{padding:"22px 24px 24px"}}>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:24,marginBottom:16}}>
            <div>
              <label style={{fontSize:13,fontWeight:600,color:"var(--as-text)",marginBottom:6,display:"block"}}>
                From Bank <span style={{color:C.red[500]}}>*</span>
              </label>
              <Sel value={fromId} onChange={setFromId} style={fldSt}>
                {banks.filter(b=>b.status!=="inactive").map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Sel>
            </div>
            <div>
              <label style={{fontSize:13,fontWeight:600,color:"var(--as-text)",marginBottom:6,display:"block"}}>
                To Bank <span style={{color:C.red[500]}}>*</span>
              </label>
              <Sel value={toId} onChange={setToId} style={fldSt}>
                {banks.filter(b=>b.status!=="inactive").map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Sel>
            </div>
          </div>

          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:24,marginBottom:18}}>
            <div>
              <label style={{fontSize:13,fontWeight:600,color:"var(--as-text)",marginBottom:6,display:"block"}}>
                Amount <span style={{color:C.red[500]}}>*</span>
              </label>
              <Inp value={amount} onChange={setAmount} placeholder="0.00" type="number" style={fldSt}/>
              <AmountInWords amount={amount} cur={cur}/>
            </div>
            <div>
              <label style={{fontSize:13,fontWeight:600,color:"var(--as-text)",marginBottom:6,display:"block"}}>
                Comments
              </label>
              <Inp value={note} onChange={setNote} placeholder="Comments (Optional)" style={fldSt}/>
            </div>
          </div>

          <ErrBox msg={err} />
          <Btn onClick={save} variant={done?"success":"primary"}
            style={done?{}:{background:C.green[600]}} size="md">
            {done?"✓ Transferred":"Submit"}
          </Btn>
        </div>
      </div>

      {/* Balance Information */}
      <div style={{background:"#fff",borderRadius:8,border:`1px solid ${C.slate[200]}`,overflow:"hidden"}}>
        <div style={{padding:"14px 20px",fontSize:13,fontWeight:700,color:"var(--as-text)",
          textTransform:"uppercase",letterSpacing:"0.5px",borderBottom:`1px solid ${C.slate[100]}`}}>
          Balance Information
        </div>
        <table style={{width:"100%",borderCollapse:"collapse"}}>
          <thead>
            <tr style={{background:C.slate[50]}}>
              <th style={{...cellSt,textAlign:"left",fontWeight:600,color:"var(--as-text-3)",fontSize:13,textTransform:"uppercase"}}></th>
              <th style={{...cellSt,textAlign:"left",fontWeight:700,color:"var(--as-text-2)"}}>From Bank</th>
              <th style={{...cellSt,textAlign:"left",fontWeight:700,color:"var(--as-text-2)"}}>Amount</th>
              <th style={{...cellSt,textAlign:"left",fontWeight:700,color:"var(--as-text-2)"}}>To Bank</th>
            </tr>
          </thead>
          <tbody>
            <tr style={{borderTop:`1px solid ${C.slate[100]}`}}>
              <td style={{...cellSt,fontWeight:600,color:"var(--as-text)"}}>Name of Bank:</td>
              <td style={cellSt}>{fromBank?.name||"—"}</td>
              <td style={cellSt}></td>
              <td style={cellSt}>{toBank?.name||"—"}</td>
            </tr>
            <tr style={{borderTop:`1px solid ${C.slate[100]}`,background:C.slate[50]}}>
              <td style={{...cellSt,fontWeight:600,color:"var(--as-text)"}}>Opening Balance</td>
              <td style={cellSt}>{cur} {fmtAmt(fromBank?.balance||0)}</td>
              <td style={cellSt}></td>
              <td style={cellSt}>{cur} {fmtAmt(toBank?.balance||0)}</td>
            </tr>
            <tr style={{borderTop:`1px solid ${C.slate[100]}`}}>
              <td style={{...cellSt,fontWeight:600,color:"var(--as-text)"}}>Transfer Amount</td>
              <td style={cellSt}></td>
              <td style={{...cellSt,fontWeight:700,color:C.indigo[600]}}>{amtNum>0?`${cur} ${fmtAmt(amtNum)}`:"—"}</td>
              <td style={cellSt}></td>
            </tr>
            <tr style={{borderTop:`1px solid ${C.slate[100]}`,background:C.slate[50]}}>
              <td style={{...cellSt,fontWeight:700,color:"var(--as-text)"}}>Closing Balance</td>
              <td style={{...cellSt,fontWeight:700,color:fromClosing>=0?C.slate[800]:C.red[600]}}>{cur} {fmtAmt(fromClosing)}</td>
              <td style={cellSt}></td>
              <td style={{...cellSt,fontWeight:700,color:toClosing>=0?C.slate[800]:C.red[600]}}>{cur} {fmtAmt(toClosing)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
