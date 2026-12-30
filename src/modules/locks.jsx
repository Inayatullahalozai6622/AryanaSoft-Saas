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
export function ownerPassIsSet(){ const s=DB.getObj("security"); return !!(s.editLockHash||s.editLockPassword); }

export function ownerPassCheck(p){ return lockPassOk(DB.getObj("security"),p); }

// Entries dated before a costing-method change stay sealed. Everything else is closed with Lock Dates (server).
const _pad2=n=>String(n).padStart(2,"0");

function fyBounds(date){
  const m=parseInt(DB.getObj("company").fyStartMonth)||1; const [y,mo]=String(date).slice(0,10).split("-").map(Number);
  const sy=mo>=m?y:y-1; const from=`${sy}-${_pad2(m)}-01`;
  const ey=m===1?sy:sy+1, em=m===1?12:m-1;
  return {from,to:`${ey}-${_pad2(em)}-${_pad2(new Date(ey,em,0).getDate())}`,label:m===1?String(sy):`${sy}-${String(sy+1).slice(2)}`};
}

export function methodLockDate(){ let e=""; costLog().forEach(x=>{ if(x.effective>"1970-01-01"&&x.effective<=todayS()) e=x.effective; }); return e; }

export function isMethodLocked(date){ const ml=methodLockDate(); return !!(date&&ml&&date<ml); }

export function methodLockMsg(date){
  return isMethodLocked(date) ? `Entries before ${fmtDate(methodLockDate())} are locked because the costing method changed on that date.` : "";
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
