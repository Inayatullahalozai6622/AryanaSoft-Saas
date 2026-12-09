// AryanaSoft: module "db" (auto-split from the original single file; code unchanged)

import { useEffect, useRef, useState } from "react";
import { __set__pendingRecKey, _pendingRecKey, authHash, normRecoveryKey, normUser } from "./auth-crypto.jsx";
import { cancelBillCore0 } from "./bill-common.jsx";
import { cancelPaymentCore0 } from "./customer-payment.jsx";
import { dastiCancelCore0 } from "./dasti.jsx";
import { genId, localDateS } from "./dates-entries.jsx";
import { cancelExpenseCore0, reverseCashBankByRefs0 } from "./expenses.jsx";
import { fmtAmt, fmtDateTime } from "./format-utils.jsx";
import { TRAIL_KEYS, _trailShadow, authMatches, makeAuth, makeRecovery, trailCapture } from "./locks.jsx";
import { CUR_ID, PROTECT_KEYS, curUser, staffDeny, staffGuard, staffSnap } from "./permissions.jsx";
import { cancelReturnCore0 } from "./sale-return.jsx";

// ── DATABASE — stable singleton, no re-reads ──────────────────
export let DB_KEY = "aryanasoft_v1";

// Cloud mode: every company gets its own browser-cache key so two companies on one computer never mix.
export function dbUseCompany(id){ DB_KEY = id ? "aryanasoft_v1_"+id : "aryanasoft_v1"; _dbCache = null; }

export let _dbCache = null;


const SNAP_KEY = "aryanasoft_snapshot";

export let _dbRecovered = false, _saveFailed = false;

export function dbLoad() {
  if (_dbCache) return _dbCache;
  try { _dbCache = JSON.parse(localStorage.getItem(DB_KEY) || "{}"); }
  catch {
    // The main data could not be read — fall back to the last automatic snapshot instead of starting empty
    _dbCache = {};
    try { const sn=JSON.parse(localStorage.getItem(SNAP_KEY)||"null"); if(sn&&sn.data){ _dbCache=JSON.parse(sn.data); _dbRecovered=true; } }catch{ /* no usable snapshot */ }
  }
  const def = { areas:[], banks:[], bank_transactions:[], cashbook:[],
    customers:[], suppliers:[], inventory:[], bills:[], payments:[],
    expenses:[], assets:[], investments:[], eod:[], stock_movements:[] };
  Object.keys(def).forEach(k => { if (!_dbCache[k]) _dbCache[k] = def[k]; });
  return _dbCache;
}

// Many changes in one go (e.g. posting a stock count) are written to storage once, at the end
let _saveDepth=0, _savePending=false;

export function dbBatch(fn){
  _saveDepth++;
  try { return fn(); }
  finally { _saveDepth--; if(_saveDepth===0&&_savePending){ _savePending=false; dbSave(); } }
}

// All-or-nothing: if anything fails half-way through a save, every change made inside is undone and the error is rethrown.
// It also writes to storage once at the end instead of after every single change.
export function dbTxn(fn){
  const before=JSON.stringify(dbLoad()); let good=false;
  _saveDepth++;
  try { const r=fn(); good=true; return r; }
  catch(e){ try{ _dbCache=JSON.parse(before); }catch{ /* keep current */ } _savePending=false; throw e; }
  finally { _saveDepth--; if(good&&_saveDepth===0&&_savePending){ _savePending=false; dbSave(); } }
}

// Two windows / tabs of the app share one browser storage. Each keeps its own copy of the data in memory and saves the WHOLE copy, so the
// window that saves last would silently erase what the other one saved. When the storage changes under us we stop saving and ask for a reload.
let _staleTab=false;

function dbMarkStale(){
  if(_staleTab) return; _staleTab=true;
  try{
    const wrap=document.createElement("div"); wrap.id="__aryana_stale_tab"; wrap.setAttribute("data-pt","stale-tab");
    wrap.style.cssText="position:fixed;inset:0;z-index:20000;background:rgba(15,23,42,.72);display:flex;align-items:center;justify-content:center;padding:20px";
    wrap.innerHTML='<div style="background:#fff;border-radius:12px;max-width:440px;padding:22px 24px;font:14px/1.6 Arial,sans-serif;color:#1e293b;box-shadow:0 20px 60px rgba(0,0,0,.4)"><div style="font-size:17px;font-weight:700;margin-bottom:8px">Data was changed in another window</div>This app is open in another window or tab and it saved new data. To keep that data safe, this window has stopped saving. Please reload this page to continue with the latest data.<div style="margin-top:16px;text-align:right"><button type="button" data-pt="stale-reload" style="background:#1e293b;color:#fff;border:0;border-radius:8px;padding:9px 18px;font:600 14px Arial,sans-serif;cursor:pointer">Reload now</button></div></div>';
    document.body.appendChild(wrap);
    wrap.querySelector("button").onclick=()=>window.location.reload();
  }catch(e){ /* the saving stop below still protects the data */ }
}

if(typeof window!=="undefined" && !window.__as_storage_guard){
  window.__as_storage_guard=true;
  window.addEventListener("storage",e=>{ if(!_cloudMode && e.key===DB_KEY && e.storageArea===window.localStorage) dbMarkStale(); });
}

// Cloud mode: business data lives on the server and in memory only. Only these per-browser keys are kept in localStorage
// (the server never stores them). Must match cloud_local_only() in the database.
export const CLOUD_LOCAL_KEYS = ["company","auth","staff_users","security","ui_by_cols","quotation_to_convert","purchase_prefill","held_bills","migrations"];
let _cloudMode = false;
export function dbSetCloudMode(on){ _cloudMode = !!on; }

// Cloud mode: called after every successful local save so the change can be sent to the server
let _saveHook = null;
export function dbSetSaveHook(fn){ _saveHook = fn; }

export function dbSave() {
  if(_staleTab) return false;           // never overwrite data another window saved
  if(_saveDepth>0){ _savePending=true; return true; }
  try { localStorage.setItem(DB_KEY, JSON.stringify(_cloudMode ? CLOUD_LOCAL_KEYS.reduce((o,k)=>{ if(_dbCache[k]!==undefined) o[k]=_dbCache[k]; return o; },{}) : _dbCache)); _saveFailed=false; if(_saveHook){ try{ _saveHook(); }catch{ /* sync problems must never break a local save */ } } return true; }
  catch(e) {
    // Storage full or blocked: tell the user once, never fail silently
    if(!_saveFailed){ _saveFailed=true;
      try{ window.dispatchEvent(new CustomEvent("as-notice",{detail:{title:"Data not saved",
        msg:"The last change could not be saved because the browser storage is full or blocked. Download a backup now (Settings > Backup) and free some space before continuing."}})); }catch{ /* ignore */ } }
    return false;
  }
}

// One automatic safety copy per day (skipped when the data is large, so it can never use up the storage itself)
export function dbSnapshotDaily() {
  if(_cloudMode) return;   // the server keeps the data; no browser copy
  try{
    const sn=JSON.parse(localStorage.getItem(SNAP_KEY)||"null");
    if(sn&&sn.date===localDateS(new Date())) return;
    const raw=localStorage.getItem(DB_KEY); if(!raw||raw.length>900000){ localStorage.removeItem(SNAP_KEY); return; }
    localStorage.setItem(SNAP_KEY,JSON.stringify({date:localDateS(new Date()),data:raw}));
  }catch{ try{ localStorage.removeItem(SNAP_KEY); }catch{ /* ignore */ } }
}

export function dbSnapshotInfo(){ try{ const sn=JSON.parse(localStorage.getItem(SNAP_KEY)||"null"); return sn?{date:sn.date,size:(sn.data||"").length}:null; }catch{ return null; } }

export function storageUsage(){
  let chars=0; try{ for(let i=0;i<localStorage.length;i++){ const k=localStorage.key(i); chars+=k.length+(localStorage.getItem(k)||"").length; } }catch{ /* ignore */ }
  const used=chars*2, limit=5*1024*1024;
  return {used,limit,pct:Math.min(100,Math.round(used/limit*100))};
}


// ── Cancelled-entry archive + "Entry By" stamps (v105) ──
let _cancelCap=null, _cancelDepth=0;

const OWNER_STAMP={id:"owner",name:"Owner"};

const STAMP_KEYS=["bills","customer_payments","supplier_payments","sale_returns","purchase_returns","expenses","assets","dasti","investments","withdrawals"];

export function byStamp(){ const u=CUR_ID?curUser():null; return u?{id:u.id,name:u.name||"Staff"}:OWNER_STAMP; }

function stampFromIso(){ const d=dbLoad(); if(!d.stampFrom) d.stampFrom=new Date(Date.now()-60000).toISOString(); return d.stampFrom; }

// When a cancel succeeds, the cash / bank rows it removed are kept in `cancelled_ledger` (display only, never counted)
function capWrap(fn){
  return function(...a){
    if(_cancelDepth===0) _cancelCap=[];
    _cancelDepth++; let res;
    try{ res=fn.apply(this,a); } catch(e){ _cancelDepth--; if(_cancelDepth===0) _cancelCap=null; throw e; }
    _cancelDepth--;
    if(_cancelDepth===0){
      const cap=_cancelCap; _cancelCap=null;
      if(!res&&cap&&cap.length){
        try{ const at=new Date().toISOString(), by=byStamp(); const last=a[a.length-1]; const rs=(a.length>1&&typeof last==="string")?last.trim():"";
          DB.set("cancelled_ledger",[...(DB.get("cancelled_ledger")||[]),...cap.map(r=>({...r,origId:r.id,id:genId(),cancelledAt:at,cancelledBy:by,cancelReason:rs}))]);
        }catch(e){ console.error("[cancelled_ledger]",e); }
      }
    }
    return res;
  };
}

export const ledgerGhosts=src=>(DB.get("cancelled_ledger")||[]).filter(r=>r._src===src).map(r=>({...r,ghost:true}));

function byParts(rec){ if(!rec) return []; const o=[];
  if(rec.createdBy&&rec.createdBy.name) o.push("By "+rec.createdBy.name);
  if(rec.editedBy&&rec.editedBy.name) o.push("Edited by "+rec.editedBy.name);
  if(rec.cancelledBy&&rec.cancelledBy.name) o.push("Cancelled by "+rec.cancelledBy.name);
  return o; }

// Column pickers: a "Columns ▾" checkbox menu per list and per user (like Inventory). Owner default shows Entry By / Last Edit, employee hides them.
export function useColSet(key,defOwner,defEmp){
  const k=(CUR_ID||"owner")+":"+key+":set";
  const [set,setSet]=useState(()=>{ const m=DB.getObj("ui_by_cols")||{}; return Array.isArray(m[k])?m[k]:(CUR_ID?defEmp:defOwner); });
  const save=n=>{ const m={...(DB.getObj("ui_by_cols")||{})}; m[k]=n; DB.setObj("ui_by_cols",m); };
  const toggle=id=>setSet(c=>{ const n=c.includes(id)?c.filter(x=>x!==id):[...c,id]; save(n); return n; });
  const reset=()=>{ const n=CUR_ID?defEmp:defOwner; save(n); setSet(n); };
  return {set,has:id=>set.includes(id),toggle,reset};
}

const BY_ALL=[["entry","Entry By"],["edit","Last Edit"]];

// hidePos(cs,{colId:position}) -> 1-based positions of the columns that are un-ticked
export const hidePos=(cs,m)=>Object.keys(m).filter(k=>!cs.has(k)).map(k=>m[k]);

export const modeOf=(cs,edit=true)=>{ const e=cs.has("entry"), l=edit&&cs.has("edit"); return e&&l?"both":e?"entry":l?"edit":""; };

export function useByCols(key,edit=true){ const cs=useColSet(key,edit?["entry","edit"]:["entry"],[]); return [modeOf(cs,edit),{...cs,edit}]; }

export function ColsMenu({cs,all,label="Columns"}){
  const [open,setOpen]=useState(false); const [pos,setPos]=useState(null); const bref=useRef(null);
  // The list opens under the button but is clamped inside the screen, so it never slides off the left/right edge on any screen size
  const place=()=>{ const r=bref.current&&bref.current.getBoundingClientRect(); if(!r) return; const vw=window.innerWidth,vh=window.innerHeight,w=Math.min(230,vw-16);
    let left=r.right-w; if(left<8) left=8; if(left+w>vw-8) left=vw-8-w; let top=r.bottom+4; const mh=Math.max(120,vh-top-8); setPos({left,top,w,mh}); };
  useEffect(()=>{ if(!open) return; place(); const h=()=>place(); window.addEventListener("resize",h); window.addEventListener("scroll",h,true); return ()=>{ window.removeEventListener("resize",h); window.removeEventListener("scroll",h,true); }; },[open]);
  return (
    <div style={{position:"relative",display:"inline-block"}}>
      <button type="button" ref={bref} data-by="toggle" onClick={()=>setOpen(v=>!v)} title="Choose which columns to show"
        style={{height:30,padding:"0 12px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,whiteSpace:"nowrap",border:"1px solid var(--as-border)",background:"#fff",color:"var(--as-text)"}}>{label} ▾</button>
      {open&&<>
        <div onClick={()=>setOpen(false)} style={{position:"fixed",inset:0,zIndex:40}}/>
        <div data-by="menu" style={{position:"fixed",left:pos?pos.left:8,top:pos?pos.top:60,width:pos?pos.w:200,maxHeight:pos?pos.mh:"70vh",overflowY:"auto",boxSizing:"border-box",zIndex:41,background:"#fff",border:"1px solid var(--as-border)",borderRadius:8,boxShadow:"0 8px 24px rgba(0,0,0,0.12)",padding:"8px 12px"}}>
          {all.map(([k,l])=>(
            <label key={k} style={{display:"flex",alignItems:"center",gap:8,padding:"5px 0",fontSize:13,color:"var(--as-text)",cursor:"pointer",whiteSpace:"nowrap"}}>
              <input type="checkbox" data-col={k} checked={cs.has(k)} onChange={()=>cs.toggle(k)}/>{l}
            </label>))}
          <div style={{borderTop:"1px solid var(--as-border)",marginTop:4,paddingTop:4}}>
            <button type="button" onClick={()=>cs.reset()} style={{border:0,background:"none",color:"#1769e0",fontSize:12.5,cursor:"pointer",padding:"2px 0"}}>Reset</button>
          </div>
        </div>
      </>}
    </div>);
}

export function ByColsBtn({onClick}){ return <ColsMenu cs={onClick} all={onClick.edit===false?BY_ALL.slice(0,1):BY_ALL}/>; }

const byTdSt={padding:"7px 10px",fontSize:12.5,color:"var(--as-text-2)",whiteSpace:"nowrap"};

export function ByCells({rec,by="both",edit=true}){
  const c=rec&&rec.createdBy&&rec.createdBy.name, e=rec&&rec.editedBy&&rec.editedBy.name;
  const sE=by==="entry"||by==="both", sL=edit&&(by==="edit"||by==="both");
  return <>
    {sE&&<td data-by="entry" style={byTdSt}>{c||"—"}</td>}
    {sL&&<td data-by="edit" style={byTdSt}>{e?<div style={{lineHeight:1.35}}><div style={{fontWeight:600}}>{e}</div>{rec.editedAt&&<div style={{fontSize:11,color:"var(--as-text-3)"}}>{fmtDateTime(rec.editedAt,rec.editedAt)}</div>}</div>:"—"}</td>}
  </>;
}

export const byHeads=(m,edit=true)=>m==="both"?(edit?["Entry By","Last Edit"]:["Entry By"]):m==="entry"?["Entry By"]:(m==="edit"&&edit)?["Last Edit"]:[];

// builds SortHeadRow props from a spec [[head,key,colId|null,right]]; colId columns show only when ticked
export function pickCols(spec,cs){ const v=spec.filter(c=>!c[2]||cs.has(c[2])); return {heads:v.map(c=>c[0]),keys:v.map(c=>c[1]||null),right:v.map((c,i)=>c[3]?i:-1).filter(i=>i>=0)}; }

export function ByLine({rec,cols}){ const p=cols?byParts(rec).filter(x=>/^Cancelled/.test(x)):byParts(rec); return p.length?<div data-by="line" style={{fontSize:11.5,color:"var(--as-text-3)",marginTop:1,lineHeight:1.35,fontWeight:400,whiteSpace:"normal"}}>{p.join(" · ")}</div>:null; }

export function CancelTag(){ return <span data-can="tag" style={{fontSize:11,fontWeight:800,letterSpacing:.6,color:"#B91C1C",background:"#FEE2E2",border:"1px solid #B91C1C55",borderRadius:4,padding:"0 6px",height:20,display:"inline-flex",alignItems:"center"}}>CANCELLED</span>; }

export function WasAmt({cur,amount}){ return <div data-can="was" style={{fontSize:11.5,color:"var(--as-text-3)",fontWeight:400}}>was {cur} {fmtAmt(amount)}</div>; }


export const cancelBillCore=capWrap(cancelBillCore0), cancelPaymentCore=capWrap(cancelPaymentCore0), cancelReturnCore=capWrap(cancelReturnCore0),
  cancelExpenseCore=capWrap(cancelExpenseCore0), dastiCancelCore=capWrap(dastiCancelCore0), reverseCashBankByRefs=capWrap(reverseCashBankByRefs0);

export const DB = {
  get(k)      { return dbLoad()[k] || []; },
  set(k, v)   { if(_cancelCap&&(k==="cashbook"||k==="bank_transactions")&&Array.isArray(v)){ const ids=new Set(v.map(x=>x&&x.id)); (dbLoad()[k]||[]).forEach(x=>{ if(x&&!ids.has(x.id)) _cancelCap.push({...x,_src:k}); }); }
    if(STAMP_KEYS.indexOf(k)>=0&&Array.isArray(v)){ const sf=stampFromIso(); const me=byStamp(); v.forEach(r=>{ if(!r||r.id==null) return;
      if(!CUR_ID&&!r.createdBy&&r.createdAt&&r.createdAt>=sf) r.createdBy=OWNER_STAMP;
      if(r.updatedAt&&r.updatedAt>=sf&&r.editedAt!==r.updatedAt){ r.editedBy=me; r.editedAt=r.updatedAt; } }); }
    if((k==="cashbook"||k==="bank_transactions")&&Array.isArray(v)){ const sf=stampFromIso(); const refBy={}; (dbLoad()[k]||[]).forEach(x=>{ if(x&&x.ref&&x.createdBy) refBy[x.ref]=x.createdBy; });
      v.forEach(r=>{ if(r&&!r.createdBy){ const t=r.ref&&refBy[r.ref]; if(t) r.createdBy=t; else if(r.createdAt&&r.createdAt>=sf) r.createdBy=byStamp(); } }); }
    if(CUR_ID){ staffSnap(); v=staffGuard(k,v); } if(_trailShadow && TRAIL_KEYS.indexOf(k)>=0) v=trailCapture(k,v); dbLoad()[k] = v; dbSave(); return v; },
  getObj(k)   { return dbLoad()[k] || {}; },
  setObj(k,v) { if(CUR_ID){ staffSnap(); if(PROTECT_KEYS.indexOf(k)>=0) staffDeny("only the Owner can change this data.","write "+k,false); } dbLoad()[k] = v; dbSave(); return v; },
  isSetup()   { const d=dbLoad(); return !!(d.company && d.auth); },
  setup(company, user, pass) {
    const d=dbLoad(); d.company=company;
    const r=makeRecovery(); d.auth=makeAuth(user,pass,r.rec); dbSave();
    return r.key;                                   // recovery key — shown once
  },
  verifyPassword(p) { const d=dbLoad(); return authMatches(d.auth,p); },
  checkLogin(u,p) {
    const d=dbLoad(); const a=d.auth; if(!a) return false;
    if(normUser(a.v===2?a.userKey:a.username)!==normUser(u)) return false;
    if(!authMatches(a,p)) return false;
    if(a.v!==2){                                    // first login after the upgrade: hash the old password, create a recovery key
      const r=makeRecovery(); d.auth=makeAuth(a.username,a.password,r.rec); dbSave(); __set__pendingRecKey(r.key);
    } else if(!a.rec){
      const r=makeRecovery(); d.auth={...a,rec:r.rec}; dbSave(); __set__pendingRecKey(r.key);
    }
    return true;
  },
  changePassword(oldPass, newUser, newPass) {
    const d = dbLoad();
    if (!d.auth || !authMatches(d.auth,oldPass)) return { ok:false, error:"Current password incorrect" };
    d.auth = makeAuth(newUser||d.auth.username, newPass, d.auth.rec);
    dbSave();
    return { ok:true };
  },
  resetWithRecovery(key, newPass) {
    const d = dbLoad();
    if (!d.auth || !d.auth.rec || authHash(normRecoveryKey(key),d.auth.rec.salt)!==d.auth.rec.hash) return { ok:false, error:"Recovery key is not correct" };
    const r=makeRecovery(); d.auth=makeAuth(d.auth.username,newPass,r.rec); dbSave();
    return { ok:true, key:r.key };
  },
  newRecoveryKey(password) {
    const d = dbLoad();
    if (!d.auth || !authMatches(d.auth,password)) return { ok:false, error:"Password incorrect" };
    const r=makeRecovery(); d.auth={...d.auth,rec:r.rec}; dbSave();
    return { ok:true, key:r.key };
  },
  exportAll() {
    return JSON.stringify(dbLoad(), null, 2);
  },
  importAll(jsonStr) {
    try {
      const parsed = JSON.parse(jsonStr);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("bad shape");
      // a real backup always carries the company and login records — any other JSON file must never replace the data
      if (typeof parsed.company !== "object" || !parsed.company || typeof parsed.auth !== "object" || !parsed.auth) throw new Error("not a backup");
      try{ const prev=localStorage.getItem(DB_KEY); if(prev&&prev.length<2000000) localStorage.setItem("aryanasoft_pre_import",prev); }catch{ /* no room for a safety copy */ }
      _dbCache = parsed;
      dbSave();
      return { ok:true };
    } catch (e) { return { ok:false, error:"Invalid or corrupted backup file" }; }
  },
  checkWipePassword(password) {
    const d = dbLoad();
    if (!d.auth || !authMatches(d.auth,password)) return { ok:false, error:"Password incorrect" };
    return { ok:true };
  },
  wipeAll(password) {
    const chk = this.checkWipePassword(password);
    if (!chk.ok) return chk;
    _dbCache = {};
    localStorage.removeItem(DB_KEY);
    // "Delete Everything" must really delete everything: also remove the automatic safety copies and saved drafts
    try {
      localStorage.removeItem(SNAP_KEY);
      localStorage.removeItem("aryanasoft_pre_import");
      const drafts = []; for (let i=0;i<localStorage.length;i++){ const k=localStorage.key(i); if(k && k.indexOf("aryana_autodraft_")===0) drafts.push(k); }
      drafts.forEach(k=>localStorage.removeItem(k));
    } catch(e) { /* best effort */ }
    return { ok:true };
  },
  isEODToday(){ return (dbLoad().eod||[]).some(e=>new Date(e.date).toDateString()===new Date().toDateString()); },
  doEOD() {
    if (this.isEODToday()) return { alreadyDone:true };
    const d = dbLoad();
    const todayBills = (d.bills||[]).filter(b=>new Date(b.date).toDateString()===new Date().toDateString());
    const snap = {
      date: new Date().toLocaleDateString("en-PK",{day:"2-digit",month:"short",year:"numeric"}),
      todaySales: todayBills.filter(b=>b.type==="sale").reduce((s,b)=>s+(b.total||0),0),
      todayPurchases: todayBills.filter(b=>b.type==="purchase").reduce((s,b)=>s+(b.total||0),0),
      billCount: todayBills.length,
    };
    d.eod.push({ date:new Date().toISOString(), snapshot:snap });
    dbSave();
    return { alreadyDone:false, snapshot:snap };
  },
};

// setters: other modules cannot assign to an imported variable, so they call these
export function __set__dbCache(v){ _dbCache = v; return v; }

