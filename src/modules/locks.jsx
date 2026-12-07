// AryanaSoft: module "locks" (auto-split from the original single file; code unchanged)

import { authFailed, authHash, authLockLeft, authReset, lockPassOk, newRecoveryKey, normRecoveryKey, normUser, randHex } from "./auth-crypto.jsx";
import { bankLedgerMap } from "./banks.jsx";
import { r2 } from "./bill-common.jsx";
import { genId, todayS } from "./dates-entries.jsx";
import { DB, byStamp } from "./db.jsx";
import { computeDailyClosing, fmtDate } from "./format-utils.jsx";
import { FIFO_CONFLICTS, costLog, fifoNum, fifoState } from "./inventory-core.jsx";
import { plCalc } from "./profit-loss.jsx";

// ── DAY LOCK ─────────────────────────────────────────────────────────────────────────────────
// Entries of every previous day are always locked. Only the Owner (password) can reopen a day for a limited time.
// While a day is reopened, changes to its entries are kept in a private Owner Audit Trail and the normal edit
// history of those entries is not shown, so they look exactly like the original entries.
export const REOPEN_MIN=30;

export const TRAIL_KEYS=["bills","customer_payments","supplier_payments","sale_returns","purchase_returns","expenses","assets","dasti","quotations","discounts"];

export let _trailShadow=null;

export function ownerPassIsSet(){ const s=DB.getObj("security"); return !!(s.editLockHash||s.editLockPassword); }

export function ownerPassCheck(p){ return lockPassOk(DB.getObj("security"),p); }

export function reopenMap(){ const m=DB.getObj("day_reopen"); const now=Date.now(); const out={}; Object.keys(m).forEach(d=>{ if(m[d]>now) out[d]=m[d]; }); return out; }

export function isDayLocked(date){ if(!date||date>=todayS()) return false; return !reopenMap()[date]; }

export function trailShadowBuild(){ _trailShadow={}; TRAIL_KEYS.forEach(k=>{ const m={}; (DB.get(k)||[]).forEach(r=>{ if(r&&r.id!=null) m[r.id]=JSON.stringify(r); }); _trailShadow[k]=m; }); }

function trailAdd(e){ const L=DB.get("owner_trail"); L.unshift({id:"T"+Date.now()+Math.floor(Math.random()*1000),ts:new Date().toISOString(),by:"Owner",...e}); if(L.length>500) L.length=500; DB.set("owner_trail",L); }

function trailLabel(k,r){ const no=r.billNo||r.no||r.refNo||r.number||r.ref||""; return `${k.replace(/_/g," ")} ${no}`.trim(); }

export function trailCapture(k,v){
  const open=reopenMap(); if(!Object.keys(open).length){ _trailShadow=null; return v; }
  if(!Array.isArray(v)||!_trailShadow) return v;
  const sh=_trailShadow[k]||{}; const seen={};
  v.forEach(r=>{
    if(!r||r.id==null) return; seen[r.id]=1;
    const prevS=sh[r.id]; if(prevS===undefined){ sh[r.id]=JSON.stringify(r); return; }
    if(!r.date||!open[r.date]){ sh[r.id]=JSON.stringify(r); return; }          // only entries of a reopened day
    const prev=JSON.parse(prevS);
    if(prev.editLog!==undefined) r.editLog=prev.editLog; else if(r.editLog!==undefined) delete r.editLog;   // keep the entry looking original
    const now=JSON.stringify(r);
    if(now!==prevS){
      const ch=[]; Object.keys({...prev,...r}).forEach(f=>{ if(f==="editLog") return; const a=JSON.stringify(prev[f]), b=JSON.stringify(r[f]); if(a!==b) ch.push({f,from:(a===undefined?"":a).slice(0,120),to:(b===undefined?"":b).slice(0,120)}); });
      trailAdd({type:"edit",key:k,recId:r.id,label:trailLabel(k,r),date:r.date,changes:ch});
      sh[r.id]=now;
    }
  });
  Object.keys(sh).forEach(id=>{ if(!seen[id]){ let p={}; try{ p=JSON.parse(sh[id]); }catch(e){} if(p.date&&open[p.date]) trailAdd({type:"removed",key:k,recId:id,label:trailLabel(k,p),date:p.date,changes:[]}); delete sh[id]; } });
  _trailShadow[k]=sh; return v;
}

export function dayReopen(date,p){
  if(isYearLocked(date)) return {ok:false,error:"This date belongs to a closed financial year. The Owner can reopen the year from Settings."};
  if(!ownerPassIsSet()) return {ok:false,error:"Owner password is not set."};
  const wait=authLockLeft(); if(wait>0) return {ok:false,error:`Too many attempts. Try again in ${wait} seconds.`};
  if(!ownerPassCheck(p)){ authFailed(); return {ok:false,error:"Incorrect Owner password."}; }
  authReset();
  const m={...DB.getObj("day_reopen")}; m[date]=Date.now()+REOPEN_MIN*60000; DB.setObj("day_reopen",m);
  if(!_trailShadow) trailShadowBuild();
  trailAdd({type:"reopen",key:"",recId:"",label:"Day reopened",date,changes:[]});
  try{ window.dispatchEvent(new Event("as-day-lock")); }catch(e){ /* optional */ }
  return {ok:true};
}

function dayLockCheck(){
  const issues=[]; const led=bankLedgerMap();
  (DB.get("banks")||[]).forEach(b=>{ if(r2(b.balance)!==r2(led[b.id]||0)) issues.push(`Bank "${b.name}": the balance does not match its transaction history.`); });
  (DB.get("inventory")||[]).forEach(i=>{ if((i.stock||0)<-1e-9) issues.push(`Item "${i.name}": stock is below zero.`); });
  return issues;
}

export function dayRelock(){ const issues=dayLockCheck(); if(issues.length) return {ok:false,issues}; DB.setObj("day_reopen",{}); _trailShadow=null;
  try{ window.dispatchEvent(new Event("as-day-lock")); }catch(e){ /* optional */ } return {ok:true,issues:[]}; }

export function dayClose(date,opt){ const issues=dayLockCheck(); const c=computeDailyClosing(date); const L=(DB.get("closed_days")||[]).filter(x=>x.date!==date);
  const by=opt&&opt.auto?{id:"system",name:"System (auto)"}:byStamp();
  L.push({date,closedAt:new Date().toISOString(),cash:c.availableCash,bank:c.availableBank,issues,closedBy:by.name,closedById:by.id,...(opt&&opt.auto?{auto:true}:{})}); DB.set("closed_days",L); return issues; }

// Days before `today` that had any entry and were never closed, oldest first.
const DAY_ACT_KEYS=["bills","cashbook","bank_transactions","expenses","assets","customer_payments","supplier_payments","sale_returns","purchase_returns","dasti"];

function pendingCloseDays(today){ const act=new Set(); DAY_ACT_KEYS.forEach(k=>{ (DB.get(k)||[]).forEach(r=>{ const d=r&&r.date; if(typeof d==="string"&&d.length===10&&d<today) act.add(d); }); });
  return [...act].filter(d=>!dayIsClosed(d)).sort(); }

// Several days without anyone closing: the LATEST day stays as the popup, every earlier unclosed day is closed automatically.
export function dayAutoCloseOlder(today){ const p=pendingCloseDays(today); if(!p.length) return null; p.slice(0,-1).forEach(d=>dayClose(d,{auto:true})); return p[p.length-1]; }

export function dayIsClosed(date){ return (DB.get("closed_days")||[]).some(x=>x.date===date); }


// ══════════════════════════════════════════════════════════════
// FINANCIAL YEAR LOCK
// A financial year (starting on the month chosen in Settings) can be CLOSED after its last day. A closed year is
// sealed: its entries lose Edit / Cancel everywhere and cannot be reopened day by day. Only the Owner can reopen
// the year, and only from Settings. Years before a costing-method change are sealed for good.
// ══════════════════════════════════════════════════════════════
const _pad2=n=>String(n).padStart(2,"0");

const _addDay=(s,n)=>{ const [y,m,d]=String(s).slice(0,10).split("-").map(Number); const t=new Date(y,m-1,d+n); return `${t.getFullYear()}-${_pad2(t.getMonth()+1)}-${_pad2(t.getDate())}`; };

function fyBounds(date){
  const m=parseInt(DB.getObj("company").fyStartMonth)||1; const [y,mo]=String(date).slice(0,10).split("-").map(Number);
  const sy=mo>=m?y:y-1; const from=`${sy}-${_pad2(m)}-01`;
  const ey=m===1?sy:sy+1, em=m===1?12:m-1;
  return {from,to:`${ey}-${_pad2(em)}-${_pad2(new Date(ey,em,0).getDate())}`,label:m===1?String(sy):`${sy}-${String(sy+1).slice(2)}`};
}

export const yearRecs=()=>DB.get("year_closings")||[];

export function methodLockDate(){ let e=""; costLog().forEach(x=>{ if(x.effective>"1970-01-01"&&x.effective<=todayS()) e=x.effective; }); return e; }

export function isYearLocked(date){
  if(!date) return false;
  const ml=methodLockDate(); if(ml&&date<ml) return true;
  return yearRecs().some(r=>r.status==="closed"&&date>=r.from&&date<=r.to);
}

export function yearLockMsg(date){
  if(!isYearLocked(date)) return "";
  const ml=methodLockDate();
  if(ml&&date<ml) return `Entries before ${fmtDate(ml)} are locked because the costing method changed on that date.`;
  return `Financial year ${fyBounds(date).label} is closed, so its entries cannot be changed. The Owner can reopen the year from Settings.`;
}

const YEAR_KEYS=["bills","customer_payments","supplier_payments","sale_returns","purchase_returns","expenses","assets","dasti","discounts","quotations"];

function fnvHash(str){ let h1=0x811c9dc5,h2=0x1b873593; for(let i=0;i<str.length;i++){ const c=str.charCodeAt(i); h1^=c; h1=Math.imul(h1,16777619)>>>0; h2=Math.imul(h2^c,2246822519)>>>0; } return h1.toString(16).padStart(8,"0")+h2.toString(16).padStart(8,"0"); }

export function yearFingerprint(from,to){
  const rows=[];
  YEAR_KEYS.forEach(k=>(DB.get(k)||[]).forEach(r=>{ if(r&&r.date&&r.date>=from&&r.date<=to) rows.push(k+"|"+r.id+"|"+r.date+"|"+r2(Number(r.netTotal??r.amount??r.total??r.netRefundable??0)||0)); }));
  (DB.get("stock_movements")||[]).forEach(m=>{ if(m&&m.date&&m.date>=from&&m.date<=to) rows.push("m|"+m.id+"|"+m.date+"|"+r2(Number(m.qty)||0)); });
  rows.sort(); return {count:rows.length,hash:fnvHash(rows.join("\n"))};
}

function firstDataDate(){
  let f="";
  YEAR_KEYS.forEach(k=>(DB.get(k)||[]).forEach(r=>{ if(r&&r.date&&(!f||r.date<f)) f=r.date; }));
  (DB.get("stock_movements")||[]).forEach(m=>{ if(m&&m.date&&(!f||m.date<f)) f=m.date; });
  return f;
}

export function yearList(){
  const today=todayS(); const first=firstDataDate()||today; const cur=fyBounds(today); const out=[]; let b=fyBounds(first);
  for(let g=0;g<80;g++){ out.push({...b,rec:yearRecs().find(r=>r.from===b.from)||null,current:b.from===cur.from}); if(b.from===cur.from) break; b=fyBounds(_addDay(b.to,1)); }
  return out;
}

export function yearCloseIssues(b){
  const iss=[]; const today=todayS();
  if(b.to>=today) iss.push("This year has not ended yet. A financial year can be closed only after its last day.");
  const first=firstDataDate();
  if(first&&first<b.from){ const pb=fyBounds(_addDay(b.from,-1)); if(!isYearLocked(pb.to)) iss.push(`Close financial year ${pb.label} first.`); }
  dayLockCheck().forEach(x=>iss.push(x));
  (DB.get("inventory")||[]).forEach(i=>{ const st=fifoState(i.id); if(Math.abs(fifoNum(i.stock)-fifoNum(st.stock))>1e-6) iss.push(`Item "${i.name}": stock does not match its movement history. Run "Rebuild Item Costs" in Backup settings.`); });
  Object.keys(FIFO_CONFLICTS).forEach(id=>{ const it=(DB.get("inventory")||[]).find(x=>x.id===id); iss.push(`Item "${it?it.name:id}": ${FIFO_CONFLICTS[id].msg}`); });
  return iss;
}

function ownerAuthStep(p){
  if(!ownerPassIsSet()) return {ok:false,error:"Owner password is not set."};
  const wait=authLockLeft(); if(wait>0) return {ok:false,error:`Too many attempts. Try again in ${wait} seconds.`};
  if(!ownerPassCheck(p)){ authFailed(); return {ok:false,error:"Incorrect Owner password."}; }
  authReset(); return {ok:true};
}

export function yearClose(b,p){
  const a=ownerAuthStep(p); if(!a.ok) return a;
  const issues=yearCloseIssues(b); if(issues.length) return {ok:false,error:issues.join(" "),issues};
  const fp=yearFingerprint(b.from,b.to); const prev=yearRecs().find(r=>r.from===b.from);
  let totals={}; try{ const c=plCalc(b.from,b.to); totals={sales:r2(c.netRevenue),grossProfit:r2(c.grossProfit),netProfit:r2(c.netProfit)}; }catch(e){ /* optional */ }
  const L=yearRecs().filter(r=>r.from!==b.from);
  L.push({id:prev?prev.id:genId(),from:b.from,to:b.to,label:b.label,status:"closed",closedAt:new Date().toISOString(),count:fp.count,hash:fp.hash,totals,
    history:[...((prev&&prev.history)||[]),{type:"close",at:new Date().toISOString()}]});
  DB.set("year_closings",L);
  const dr={...DB.getObj("day_reopen")}; Object.keys(dr).forEach(d=>{ if(d>=b.from&&d<=b.to) delete dr[d]; }); DB.setObj("day_reopen",dr);
  trailAdd({type:"year_close",key:"",recId:"",label:`Financial year ${b.label} closed`,date:b.to,changes:[]});
  try{ window.dispatchEvent(new Event("as-day-lock")); }catch(e){ /* optional */ }
  return {ok:true};
}

export function yearReopenBlock(b){
  const ml=methodLockDate(); if(ml&&b.to<ml) return `The costing method changed on ${fmtDate(ml)}. Years before that date can no longer be reopened.`;
  const later=yearRecs().find(r=>r.status==="closed"&&r.from>b.from); if(later) return `Reopen financial year ${later.label} first. Years are reopened from the newest to the oldest.`;
  return "";
}

export function yearReopen(b,p,reason){
  const blk=yearReopenBlock(b); if(blk) return {ok:false,error:blk};
  if(String(reason||"").trim().length<3) return {ok:false,error:"Enter the reason for reopening this year."};
  const a=ownerAuthStep(p); if(!a.ok) return a;
  const L=yearRecs().map(r=>r.from===b.from?{...r,status:"reopened",reopenedAt:new Date().toISOString(),reopenReason:String(reason).trim(),history:[...(r.history||[]),{type:"reopen",at:new Date().toISOString(),reason:String(reason).trim()}]}:r);
  DB.set("year_closings",L);
  trailAdd({type:"year_reopen",key:"",recId:"",label:`Financial year ${b.label} reopened: ${String(reason).trim()}`,date:b.from,changes:[]});
  try{ window.dispatchEvent(new Event("as-day-lock")); }catch(e){ /* optional */ }
  return {ok:true};
}


export function makeAuth(user,pass,prevRec){
  const salt=randHex(16);
  const a={username:normUser(user),userKey:normUser(user),v:2,salt,hash:authHash(pass,salt)};
  if(prevRec) a.rec=prevRec;
  return a;
}

export function makeRecovery(){
  const key=newRecoveryKey(), salt=randHex(16);
  return {key, rec:{salt,hash:authHash(normRecoveryKey(key),salt)}};
}

export function authMatches(a,p){
  if(!a) return false;
  const cands=[...new Set([String(p||""),String(p||"").trim()])];
  if(a.v===2) return cands.some(c=>authHash(c,a.salt)===a.hash);
  return cands.some(c=>a.password===c);          // old plain-text account
}
