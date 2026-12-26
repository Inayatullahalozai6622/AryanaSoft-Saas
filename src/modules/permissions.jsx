// AryanaSoft: module "permissions" (auto-split from the original single file; code unchanged)

import { authHash, normUser, passwordIssue, randHex } from "./auth-crypto.jsx";
import { r2 } from "./bill-common.jsx";
import { cancelDayMsg } from "./customer-payment.jsx";
import { bankEntry, cashbookEntry, genId, todayS } from "./dates-entries.jsx";
import { DB, DB_KEY, __set__dbCache, _dbCache, byStamp, dbLoad, dbSave, reverseCashBankByRefs } from "./db.jsx";
import { expCheck, expOpts, nextExpNo } from "./expenses.jsx";
import { fmtAmt } from "./format-utils.jsx";
import { authMatches, makeAuth, ownerPassCheck, ownerPassIsSet } from "./locks.jsx";
import { toastShow } from "./toast.jsx";

// ══════════════════════════════════════════════════════════════
// STAFF ACCOUNTS & PERMISSIONS
// The Owner is the account created in Setup. Every employee has their own login, a role (default options) and a full list
// of individual switches the Owner can change per employee. Three layers enforce it: (1) links and buttons are hidden,
// (2) every page is checked, (3) every save of an important record is checked again before it is written. Edit and Cancel
// can be Off, "PIN" (the Owner or an approver must type the Approval PIN each time) or On.
// ══════════════════════════════════════════════════════════════
export const PERM_GROUPS=[
  ["General",[["dashboard","Dashboard","V"],["daily_act","Daily Activities","V"],["hotkeys","Hotkeys","V"],["sysinfo","System Info","V"],["other","Other","V"],["shifts","Shifts","VA"]]],
  ["Sales",[["sale","Sale Bills","VAEC"],["sale_return","Sale Return","VAEC"],["cust_payment","Customer Payment","VAEC"],["quotation","Quotation","VAEC"]]],
  ["Purchases",[["purchase","Purchase Bills","VAEC"],["purchase_order","Purchase Order","VAEC"],["purchase_return","Purchase Return","VAEC"],["sup_payment","Supplier Payment","VAEC"]]],
  ["Parties",[["customers","Customers","VEC"],["suppliers","Suppliers","VEC"],["cust_soa","Customer SOA","V"],["sup_soa","Supplier SOA","V"],["debit_credit","Debit / Credit List","V"],["areas","Area List","VEC"]]],
  ["Inventory",[["inventory","Inventory","VEC"]]],
  ["Money",[["cashbook","Cashbook","V"],["banks","Banks","VEC"],["expenses","Expenses","VAEC"],["assets","Assets","VAEC"],["dasti","Dasti","VAEC"],["investment","Investment","VEC"],["withdrawal","Withdrawal","VEC"]]],
  ["Reports",[["reports","Reports","V"],["profit_loss","Profit & Loss","V"],["financial","Financial","V"]]],
];

export const PERM_ACT={V:"view",A:"add",E:"edit",C:"cancel"};

export const PERM_FEAT={};
 PERM_GROUPS.forEach(g=>g[1].forEach(f=>{ PERM_FEAT[f[0]]={id:f[0],label:f[1],acts:f[2],group:g[0]}; }));

const NAV_PERM={shifts:"shifts.view",cust_dashboard:"dashboard.view",sup_dashboard:"dashboard.view",daily_act:"daily_act.view",hotkeys:"hotkeys.view",sysinfo:"sysinfo.view",other:"other.view",
  cust_bill:"sale.add",cust_records:"sale.view",sale_return:"sale_return.view",cust_payment:"cust_payment.view",quotation:"quotation.view",
  sup_bill:"purchase.add",sup_records:"purchase.view",sup_po:"purchase_order.view",purchase_return:"purchase_return.view",sup_payment:"sup_payment.view",cheques:"cust_payment.view",
  customers:"customers.view",suppliers:"suppliers.view",total_suppliers:"suppliers.view",cust_soa:"cust_soa.view",sup_soa:"sup_soa.view",
  debit_list:"debit_credit.view",credit_list:"debit_credit.view",sup_credit:"debit_credit.view",sup_debit:"debit_credit.view",areas:"areas.view",
  inventory:"inventory.view",cashbook:"cashbook.view",banks:"banks.view",expenses:"expenses.view",assets:"assets.view",dasti:"dasti.view",
  investment:"investment.view",withdrawal:"withdrawal.view",reports:"reports.view",pl_report:"profit_loss.view",financial:"financial.view"};

export const ROLE_DEFS={
  manager:{label:"Manager",desc:"Runs the shop day to day. Edit and Cancel need the Approval PIN. No Settings, Staff, Investment or Withdrawal.",
    p:{dashboard:"1",daily_act:"1",hotkeys:"1",other:"1",shifts:"1 1",sale:"1 1 p p",sale_return:"1 1 p p",cust_payment:"1 1 p p",quotation:"1 1 p p",purchase:"1 1 p p",purchase_order:"1 1 p p",purchase_return:"1 1 p p",sup_payment:"1 1 p p",customers:"1 p p",suppliers:"1 p p",cust_soa:"1",sup_soa:"1",debit_credit:"1",areas:"1 p p",inventory:"1 p p",cashbook:"1",banks:"1 0 0",expenses:"1 1 p p",assets:"1 1 p p",dasti:"1 1 p p",reports:"1",profit_loss:"1",financial:"1"}},
  accountant:{label:"Accountant",desc:"Sees everything for accounts and reports; records payments and expenses. Cannot create or change bills.",
    p:{dashboard:"1",daily_act:"1",hotkeys:"1",sale:"1 0 0 0",sale_return:"1 0 0 0",purchase:"1 0 0 0",purchase_return:"1 0 0 0",cust_payment:"1 1 p p",sup_payment:"1 1 p p",customers:"1 0 0",suppliers:"1 0 0",cust_soa:"1",sup_soa:"1",debit_credit:"1",inventory:"1 0 0",cashbook:"1",banks:"1 0 0",expenses:"1 1 p p",assets:"1 1 p p",reports:"1",profit_loss:"1",financial:"1"}},
  cashier:{label:"Cashier",desc:"Makes sale bills, takes customer payments and records expenses. Edit and Cancel need the Approval PIN.",
    p:{daily_act:"1",hotkeys:"1",shifts:"1 1",sale:"1 1 p p",sale_return:"1 1 p p",cust_payment:"1 1 p p",quotation:"1 1 p p",customers:"1 0 0",cust_soa:"1",debit_credit:"1",inventory:"1 0 0",cashbook:"1",expenses:"1 1 p p"}},
  salesman:{label:"Salesman",desc:"Makes sale bills and quotations and looks up customers and stock.",
    p:{hotkeys:"1",sale:"1 1 p p",quotation:"1 1 p p",customers:"1 0 0",cust_soa:"1",inventory:"1 0 0"}},
  storekeeper:{label:"Store Keeper",desc:"Handles purchases, purchase orders and stock.",
    p:{hotkeys:"1",purchase:"1 1 p p",purchase_order:"1 1 p p",purchase_return:"1 1 p p",suppliers:"1 0 0",inventory:"1 p p"}},
};

export function permRoleDefault(role,fid,act){
  const f=PERM_FEAT[fid]; if(!f) return false;
  const L=Object.keys(PERM_ACT).find(k=>PERM_ACT[k]===act); const i=f.acts.indexOf(L); if(i<0) return false;
  const spec=(ROLE_DEFS[role]&&ROLE_DEFS[role].p[fid])||""; const t=spec.split(" ")[i];
  if(act==="edit"||act==="cancel") return t==="1"?true:t==="p"?"pin":false;
  return t==="1";
}

export function permNorm(act,v){ return (act==="edit"||act==="cancel")?(v===true?true:v==="pin"?"pin":false):!!v; }

// Super admin can switch whole modules off for a company (company.features = {module: false}). Missing = ON.
export function featureOn(fid){ try{ const c=dbLoad().company; return !(c&&c.features&&c.features[fid]===false); }catch{ return true; } }

export function permOf(user,fid,act){
  if(!featureOn(fid)) return false;
  if(!user) return act==="edit"||act==="cancel"?true:true;
  if(user.disabled) return false;
  const f=PERM_FEAT[fid]; if(!f) return false;
  const L=Object.keys(PERM_ACT).find(k=>PERM_ACT[k]===act); if(f.acts.indexOf(L)<0) return false;
  const k=fid+"."+act; const o=user.perms||{};
  return permNorm(act,(k in o)?o[k]:permRoleDefault(user.role,fid,act));
}

export function permEffective(user){ const m={}; Object.keys(PERM_FEAT).forEach(fid=>{ [...PERM_FEAT[fid].acts].forEach(L=>{ m[fid+"."+PERM_ACT[L]]=permOf({role:user.role,perms:user.perms},fid,PERM_ACT[L]); }); }); PERM_SPECIALS.forEach(sp=>{ m["sp."+sp.id]=specOf({role:user.role,perms:user.perms},sp.id); }); return m; }

export function permOverrides(role,eff){ const o={}; Object.keys(eff).forEach(k=>{ if(k.slice(0,3)==="sp."){ const id=k.slice(3); const nv=id==="disc_limit"?Math.max(0,Number(eff[k])||0):!!eff[k]; if(nv!==specDefault(role,id)) o[k]=nv; return; } const [fid,act]=k.split("."); const d=permRoleDefault(role,fid,act); if(permNorm(act,eff[k])!==d) o[k]=permNorm(act,eff[k]); }); return o; }


export let CUR_ID=null, CUR_MODULE="";

export const staffList=()=>DB.get("staff_users")||[];

export function curUser(){ if(!CUR_ID) return null; const u=staffList().find(x=>x.id===CUR_ID); return (u&&u.status==="active")?u:{id:CUR_ID,name:"(removed)",role:"",perms:{},disabled:true}; }

export function setCurrentUser(id){ CUR_ID=id||null; _apGrant=0; _apCons=false; if(CUR_ID) staffShadowBuild(); else _stShadow=null; }

export function navAllowed(key){
  if(NAV_PERM[key]&&!featureOn(NAV_PERM[key].split(".")[0])) return false;
  if(!CUR_ID) return true;
  const p=NAV_PERM[key]; if(!p) return false;
  const [f,a]=p.split("."); return permOf(curUser(),f,a)===true;
}

export function firstAllowedNav(){ const L=["cust_dashboard","cust_bill","cust_records","sup_bill","sup_records","inventory","cashbook","customers","hotkeys"]; return L.find(navAllowed)||"hotkeys"; }

function staffLogRaw(type,detail,extra){
  const d=dbLoad(); const u=curUser(); const L=d.staff_log||[];
  L.push({id:Date.now()+"-"+randHex(3),at:new Date().toISOString(),userId:CUR_ID||"owner",user:u?u.name:"Owner",type,detail:String(detail||""),...(extra||{})});
  d.staff_log=L.length>3000?L.slice(-3000):L;
}

export function staffLog(type,detail,extra){ staffLogRaw(type,detail,extra); dbSave(); }

// Approval PIN — typed by the Owner (or an employee the Owner made an approver); one approval covers one save
let _apGrant=0, _apFail=0, _apUntil=0, _apCons=false;

const APPROVAL_MIN=10;

export function approvalActive(){ return Date.now()<_apGrant; }

export function approvalCheck(code){
  if(Date.now()<_apUntil) return {ok:false,error:`Too many wrong attempts. Try again in ${Math.ceil((_apUntil-Date.now())/1000)} seconds.`};
  const c=String(code||"").trim(); if(!c) return {ok:false,error:"Enter the Approval PIN or the Owner password."};
  const sec=DB.getObj("security"); let by=null;
  if(sec.approvalPin&&authHash(c,sec.approvalPin.salt)===sec.approvalPin.hash) by="Owner";
  else if(DB.verifyPassword(c)||(ownerPassIsSet()&&ownerPassCheck(c))) by="Owner";
  else { const u=staffList().find(x=>x.status==="active"&&x.approver&&x.pin&&x.id!==CUR_ID&&authHash(c,x.pin.salt)===x.pin.hash); if(u) by=u.name; }
  if(!by){ _apFail++; if(_apFail>=5){ _apUntil=Date.now()+60000; _apFail=0; } staffLog("approval_failed","Wrong Approval PIN"); return {ok:false,error:"Incorrect PIN."}; }
  _apFail=0; _apGrant=Date.now()+APPROVAL_MIN*60000; staffLog("approval","Approved by "+by,{approver:by});
  return {ok:true,by};
}

export function askApproval(reason){
  return new Promise(res=>{ if(!CUR_ID){ res(true); return; } try{ window.dispatchEvent(new CustomEvent("as-approval",{detail:{reason,done:res}})); }catch(e){ res(false); } });
}

export function pinSet(plain){ const salt=randHex(16); return {salt,hash:authHash(String(plain),salt)}; }

export const pinIssue=p=>/^\d{4,8}$/.test(String(p||""))?"":"The PIN must be 4 to 8 digits.";


// What an action in a 3-dot menu is (edit / cancel) decides whether it needs the PIN or is hidden
function actionClass(label){ const s=String(label||"").toLowerCase(); if(/cancel|reverse|delete|remove|void|scrap|undo|close/.test(s)) return "cancel"; if(/edit|change|modify|adjust|correct|rename|audit/.test(s)) return "edit"; return null; }

export function actionLevel(label){
  if(!CUR_ID) return true; const c=actionClass(label); if(!c) return true;
  const p=NAV_PERM[CUR_MODULE]; if(!p) return "pin"; const v=permOf(curUser(),p.split(".")[0],c);
  return v===true?true:v==="pin"?"pin":false;
}

// Data-level guard: runs inside DB.set for an employee session, so no screen can save what the employee may not do
const GUARD_FEAT={bills:r=>r.type==="purchase"?"purchase":"sale",customers:"customers",suppliers:"suppliers",inventory:"inventory",banks:"banks",areas:"areas",customer_payments:"cust_payment",supplier_payments:"sup_payment",sale_returns:"sale_return",purchase_returns:"purchase_return",expenses:"expenses",assets:"assets",dasti:"dasti",quotations:"quotation",purchase_orders:"purchase_order"};

export const PROTECT_KEYS=["auth","security","company","staff_users","year_closings","day_reopen","owner_trail","staff_attendance","staff_advances","staff_salaries"];

const _sigSkip=new Set(["lots","cp","createdBy","editedBy","editedAt"]);

// fields the system itself keeps up to date (stock, cost, balance...) are not an employee "edit"
// status / convertedBillId on a quotation are only ever set by the Sale Bill that converts it (a quotation is either open or converted),
// so they are not a separate "edit" by the employee and must not block that bill from being saved.
const _sigSkipKey={inventory:new Set(["stock","nextCost","avgCost","stockValue","dmgStock","dmgValue","rate","retailPrice","purchasePrice"]),banks:new Set(["balance"]),quotations:new Set(["status","convertedBillId"])};

const _sigAuto=/^(last[A-Z]|updatedAt$)/;

const _sig=(r,k)=>{ const e=_sigSkipKey[k]; return JSON.stringify(r,(f,v)=>(_sigSkip.has(f)||(e&&(e.has(f)||_sigAuto.test(f))))?undefined:v); };

const ADD_FREE=new Set(["customers","suppliers","inventory","banks","areas"]);

let _staffSnap=null, _stShadow=null;

// signatures of the saved records, so a record edited in place is still noticed when it is saved
function staffShadowBuild(){ _stShadow={}; Object.keys(GUARD_FEAT).forEach(k=>{ const m={}; (dbLoad()[k]||[]).forEach(r=>{ if(r&&r.id!=null) m[r.id]={s:_sig(r,k),f:_featOf(k,r)}; }); _stShadow[k]=m; }); }

const _featOf=(k,r)=>{ const m=GUARD_FEAT[k]; return typeof m==="function"?m(r):m; };

// the committed state at the start of a save is what a refused save goes back to
export function staffSnap(){ if(_staffSnap===null){ try{ _staffSnap=JSON.stringify(dbLoad()); }catch(e){ _staffSnap=null; } setTimeout(()=>{ _staffSnap=null; },0); } }   // an in-memory copy: the browser storage no longer holds the business data

// Data arrived from the server (other users' changes): the staff permission guard must compare against that, not against an older picture
export function staffShadowReset(){ if(CUR_ID) staffShadowBuild(); }

function staffRollback(){ if(_staffSnap){ try{ __set__dbCache(JSON.parse(_staffSnap)); dbSave(); }catch(e){ /* keep going */ } } if(CUR_ID) staffShadowBuild(); }

export function staffDeny(msg,why,needApproval){
  staffRollback(); const u=curUser();
  staffLog(needApproval?"approval_needed":"denied",why);
  const e=new Error("Permission denied: "+msg); e.permission=true;
  try{ if(needApproval) askApproval(why); else toastShow("perm","Permission denied: "+msg,"error"); }catch(x){ /* optional */ }
  void u; throw e;
}

function staffNeed(fid,act,what){
  const v=permOf(curUser(),fid,act); const fl=PERM_FEAT[fid]?PERM_FEAT[fid].label:fid;
  if(v===true) return;
  if(v==="pin"){ if(approvalActive()){ if(!_apCons){ _apCons=true; setTimeout(()=>{ _apGrant=0; _apCons=false; },0); } return; } staffDeny(`the Owner's approval is required to ${act} ${fl}.`,`${act} ${fl}: ${what}`,true); }
  staffDeny(`you are not allowed to ${act} ${fl}.`,`${act} ${fl}: ${what}`,false);
}

// A Purchase Bill updates the sale price / low-stock alert of an item it contains as part of the bill. That is not a separate "edit item"
// by the employee, so tell the guard those exact new values are expected for this one save (anything else changed on the item is still checked).
export function staffAllowInvFields(id,fields){
  if(!CUR_ID) return;
  try{ if(!_stShadow) staffShadowBuild();
    const sh=_stShadow&&_stShadow.inventory&&_stShadow.inventory[id]; if(!sh) return;
    const old=(dbLoad().inventory||[]).find(r=>r&&r.id===id); if(!old) return;
    sh.s=_sig({...old,...fields},"inventory");
  }catch(e){ /* guard stays strict if anything is unexpected */ }
}

export function staffGuard(k,v){
  if(PROTECT_KEYS.indexOf(k)>=0) staffDeny("only the Owner can change this data.","write "+k,false);
  const m=GUARD_FEAT[k]; if(!m||!Array.isArray(v)) return v;
  const who=curUser(); if(who&&who.disabled) staffDeny("this account is no longer active.","inactive account",false);
  if(!_stShadow) staffShadowBuild();
  const sh=_stShadow[k]||{}; const seen={}; const nx={}; const stamp={id:CUR_ID,name:who.name};
  v.forEach(r=>{ if(!r||r.id==null) return; seen[r.id]=1; const sg=_sig(r,k), f=_featOf(k,r); nx[r.id]={s:sg,f};
    if(sh[r.id]===undefined){ if(!ADD_FREE.has(k)) staffNeed(f,"add",String(r.no||r.billNo||r.id)); if(k==="bills"&&f==="sale"){ staffBillChecks(r); staffShiftCheck(); } if(!r.createdBy) r.createdBy=stamp; }
    else if(sh[r.id].s!==sg){ staffNeed(f,"edit",String(r.no||r.billNo||r.id)); if(k==="bills"&&f==="sale") staffBillChecks(r); r.editedBy=stamp; r.editedAt=new Date().toISOString(); } });
  Object.keys(sh).forEach(id=>{ if(!seen[id]) staffNeed(sh[id].f,"cancel",String(id)); });
  _stShadow[k]=nx;
  return v;
}

// ── STAFF & HR OPTIONS, SPECIAL OPTIONS, SHIFTS, ATTENDANCE, ADVANCES, SALARY ─────────────
export const STAFF_OPT_DEFAULTS={idleLock:true,idleMinutes:5,lockOwner:false,paidLeave:true,unmarked:"present",monthDays:"calendar",shiftRequired:false,discLimit:true,belowCost:true,hideCost:true,empSoaDate:false};

export const staffOpts=()=>({...STAFF_OPT_DEFAULTS,...(DB.getObj("company").staffOpts||{})});

export const PERM_SPECIALS=[
  {id:"see_cost",label:"See cost price and profit",hint:"Off hides profit and average cost on the dashboard, bills record, reports and inventory.",type:"bool"},
  {id:"sell_below_cost",label:"Sell below cost without approval",hint:"Off means a bill with an item sold below its cost needs the Approval PIN.",type:"bool"},
  {id:"disc_limit",label:"Discount limit (%) without approval",hint:"A bill with a bigger total discount needs the Approval PIN.",type:"num"},
  {id:"close_day",label:"Can close the day",hint:"Off means the previous-day popup waits for the Owner (or an employee with this On) to press Close Day.",type:"bool"},
];

const ROLE_SPEC={manager:{see_cost:true,sell_below_cost:false,disc_limit:20},accountant:{see_cost:true,sell_below_cost:false,disc_limit:0},
  cashier:{see_cost:false,sell_below_cost:false,disc_limit:5},salesman:{see_cost:false,sell_below_cost:false,disc_limit:5},storekeeper:{see_cost:true,sell_below_cost:false,disc_limit:0}};

export function specDefault(role,id){ const r=ROLE_SPEC[role]; if(r&&id in r) return r[id]; return id==="disc_limit"?0:false; }

export function specOf(user,id){
  if(!user) return id==="disc_limit"?100:true;
  if(user.disabled) return id==="disc_limit"?0:false;
  const o=user.perms||{}; const k="sp."+id; return (k in o)?o[k]:specDefault(user.role,id);
}

export const costHidden=()=>!!CUR_ID&&staffOpts().hideCost&&!specOf(curUser(),"see_cost");

export const openShift=id=>(DB.get("staff_shifts")||[]).find(s=>s.empId===id&&s.status==="open");

function staffSpecialNeed(ok,why){
  if(ok) return;
  if(approvalActive()){ if(!_apCons){ _apCons=true; setTimeout(()=>{ _apGrant=0; _apCons=false; },0); } return; }
  staffDeny("the Owner's approval is required: "+why+".",why,true);
}

function staffBillChecks(r){
  const o=staffOpts(); const u=curUser(); const items=r.items||[];
  if(o.belowCost&&!specOf(u,"sell_below_cost")){
    const sub=r.subTotal||0, dAmt=r.discAmt||0; const kf=sub>0?1-dAmt/sub:1;
    const bad=items.find(i=>(i.cp||0)>0&&(i.qty||0)>0&&(((i.amount!=null?i.amount:(i.qty*(i.rate||0)))*kf)/i.qty)<(i.cp||0)-0.005);
    if(bad) staffSpecialNeed(false,`${bad.name} is sold below cost`);
  }
  if(o.discLimit){
    const gross=items.reduce((s,i)=>s+(i.qty||0)*(i.rate||0),0);
    if(gross>0){ const lim=specOf(u,"disc_limit"); const pct=(gross-((r.subTotal||0)-(r.discAmt||0)))/gross*100;
      if(pct>lim+0.001) staffSpecialNeed(false,`discount ${pct.toFixed(1)}% is above your ${lim}% limit`); }
  }
}

function staffShiftCheck(){ if(staffOpts().shiftRequired&&!openShift(CUR_ID)) staffDeny("open your shift first (Shifts page).","sale bill without an open shift",false); }


// ── HR: attendance, advances, salary ──
export const ATT_LABEL={P:"Present",A:"Absent",L:"Leave",H:"Half day"};

export function attMonth(emp,ym){
  const by={}; (DB.get("staff_attendance")||[]).forEach(a=>{ if(a.empId===emp.id&&a.date.slice(0,7)===ym) by[a.date]=a.status; });
  const [y,m]=ym.split("-").map(Number); const dim=new Date(y,m,0).getDate(); const t=todayS(); const join=emp.joinDate||"";
  const c={P:0,A:0,L:0,H:0,U:0,NJ:0,days:dim};   // NJ = days of this month before the employee joined (not payable)
  for(let d=1;d<=dim;d++){ const ds=`${ym}-${String(d).padStart(2,"0")}`; if(join&&ds<join){ c.NJ++; continue; } if(ds>t) continue; const s=by[ds]; if(s&&c[s]!==undefined) c[s]++; else c.U++; }
  return c;
}

export function salaryCalc(emp,ym){
  const c=attMonth(emp,ym); const o=staffOpts(); const sal=Number(emp.salary)||0; const div=o.monthDays==="30"?30:c.days;
  const pres=c.P+(o.unmarked==="present"?c.U:0), abs=c.A+(o.unmarked==="absent"?c.U:0);
  let gross=0, perDay=0;
  if(emp.salaryType==="daily"){ perDay=sal; gross=perDay*(pres+c.H*0.5+(o.paidLeave?c.L:0)); }
  else { perDay=sal/div; const unpaid=abs+c.H*0.5+(o.paidLeave?0:c.L)+(c.NJ||0); gross=Math.max(0,sal-perDay*unpaid); }   // days before joining are not paid
  return {c,pres,abs,perDay:r2(perDay),gross:r2(gross)};
}

const advList=id=>(DB.get("staff_advances")||[]).filter(a=>!a.cancelled&&(!id||a.empId===id));

export const salList=id=>(DB.get("staff_salaries")||[]).filter(s=>!s.cancelled&&(!id||s.empId===id));

export const advOutstanding=id=>r2(advList(id).reduce((s,a)=>s+a.amount,0)-salList(id).reduce((s,x)=>s+(x.advRec||0),0));

export function staffNextNo(key,pre){ let mx=0; (DB.get(key)||[]).forEach(r=>{ const m=/(\d+)$/.exec(String(r.no||"")); if(m&&String(r.no).startsWith(pre)) mx=Math.max(mx,parseInt(m[1],10)); }); return pre+String(mx+1).padStart(4,"0"); }

function staffExpenseMake({title,amount,method,bankId,vendor,refText,note}){
  const id=genId(); const ref=`expense-${id}`; const banks=DB.get("banks")||[]; const today=todayS();
  const rec={id,title,note:note||"",method,bankId:method==="bank"?bankId:null,bankName:method==="bank"?(banks.find(b=>b.id===bankId)||{}).name||"":null,
    amount,date:today,createdAt:new Date().toISOString(),no:nextExpNo("expense"),vendor:vendor||"",refText:refText||"",staffRef:true};
  DB.set("expenses",[...(DB.get("expenses")||[]),rec]);
  if(method==="cash") cashbookEntry({type:"out",amount,ref,date:today,transaction:"Expense",detail:title+" — "+vendor,note:note||""});
  else bankEntry({bankId,type:"out",amount,ref,date:today,transaction:"Expense",detail:title+" — "+vendor,note:note||""});
  return id;
}

function staffExpenseUndo(expId,reason){
  const rec=(DB.get("expenses")||[]).find(x=>x.id===expId); if(!rec) return;
  reverseCashBankByRefs([`expense-${expId}`]);
  DB.set("expenses",(DB.get("expenses")||[]).filter(x=>x.id!==expId));
  DB.set("cancelled_expenses",[...(DB.get("cancelled_expenses")||[]),{...rec,cancelled:true,cancelReason:reason,cancelledAt:new Date().toISOString(),cancelledBy:byStamp()}]);
}

function staffFundsMsg(method,bankId,amt){
  const po=expOpts(); if(po.funds!=="block") return "";
  const chk=expCheck({kind:"expense",method,bankId,amt,title:"",vendor:"",po,editId:null}); return chk.funds||"";
}

const STAFF_TX_KEYS=["expenses","cancelled_expenses","cashbook","bank_transactions","banks","staff_advances","staff_salaries"];

function staffTx(fn,failMsg){
  const snap=Object.fromEntries(STAFF_TX_KEYS.map(k=>[k,JSON.stringify(DB.get(k)||[])]));
  try{ return fn(); }catch(e){ console.error("[staffTx]",e); STAFF_TX_KEYS.forEach(k=>DB.set(k,JSON.parse(snap[k]))); return failMsg; }
}

export function advanceGive({empId,amount,method,bankId,note}){
  const emp=staffList().find(x=>x.id===empId); const amt=r2(amount);
  if(!emp) return "Select an employee."; if(!(amt>0)) return "Enter a valid amount.";
  if(method==="bank"&&!bankId) return "Please select a bank.";
  const fm=staffFundsMsg(method,bankId,amt); if(fm) return fm;
  return staffTx(()=>{
    const no=staffNextNo("staff_advances","ADV-");
    const expenseId=staffExpenseMake({title:"Salary Advance",amount:amt,method,bankId,vendor:emp.name,refText:no,note});
    const banks=DB.get("banks")||[];
    DB.set("staff_advances",[...(DB.get("staff_advances")||[]),{id:genId(),no,empId,empName:emp.name,amount:amt,method,bankId:method==="bank"?bankId:null,bankName:method==="bank"?(banks.find(b=>b.id===bankId)||{}).name||"":"",note:(note||"").trim(),date:todayS(),createdAt:new Date().toISOString(),expenseId}]);
    return "";
  },"The advance could not be saved, nothing was changed.");
}

export function advanceCancel(id,reason){
  const rs=String(reason||"").trim(); if(rs.length<3) return "Please write the reason for cancelling this entry.";
  const a=(DB.get("staff_advances")||[]).find(x=>x.id===id); if(!a||a.cancelled) return "Entry not found.";
  const dm=cancelDayMsg(a.date); if(dm) return dm;
  if(advOutstanding(a.empId)-a.amount<-0.004) return "Part of this advance was already recovered from a salary. Cancel that salary first.";
  return staffTx(()=>{
    staffExpenseUndo(a.expenseId,rs);
    DB.set("staff_advances",(DB.get("staff_advances")||[]).map(x=>x.id===id?{...x,cancelled:true,cancelReason:rs,cancelledAt:new Date().toISOString(),cancelledBy:byStamp()}:x));
    return "";
  },"The entry could not be cancelled, nothing was changed.");
}

export function salaryPay({empId,ym,bonus,otherDed,advRec,method,bankId,note}){
  const emp=staffList().find(x=>x.id===empId); if(!emp) return "Select an employee.";
  if(ym>todayS().slice(0,7)) return "A future month cannot be paid yet.";
  if(!(Number(emp.salary)>0)) return "Set this employee's salary in the profile first.";
  if(salList(empId).some(s=>s.ym===ym)) return "This month's salary is already paid for this employee.";
  const sc=salaryCalc(emp,ym); const b=r2(bonus), od=r2(otherDed), ar=r2(advRec);
  if(b<0||od<0||ar<0) return "Amounts cannot be negative.";
  if(ar>advOutstanding(empId)+0.004) return "The advance to recover is more than the outstanding advance.";
  const net=r2(sc.gross+b-od-ar); if(net<-0.004) return "The deductions are more than the salary. Reduce the advance or deduction.";
  if(method==="bank"&&!bankId&&net>0) return "Please select a bank.";
  if(net>0){ const fm=staffFundsMsg(method,bankId,net); if(fm) return fm; }
  return staffTx(()=>{
    const no=staffNextNo("staff_salaries","SAL-"); let expenseId=null; const banks=DB.get("banks")||[];
    if(net>0) expenseId=staffExpenseMake({title:"Salary",amount:net,method,bankId,vendor:emp.name,refText:`${no} (${ym})`,note});
    DB.set("staff_salaries",[...(DB.get("staff_salaries")||[]),{id:genId(),no,empId,empName:emp.name,ym,salaryType:emp.salaryType||"monthly",baseSalary:Number(emp.salary)||0,
      counts:{P:sc.c.P,A:sc.c.A,L:sc.c.L,H:sc.c.H,U:sc.c.U},gross:sc.gross,bonus:b,otherDed:od,advRec:ar,net,method,bankId:method==="bank"?bankId:null,
      bankName:method==="bank"?(banks.find(x=>x.id===bankId)||{}).name||"":"",note:(note||"").trim(),expenseId,date:todayS(),createdAt:new Date().toISOString()}]);
    return "";
  },"The salary could not be saved, nothing was changed.");
}

export function salaryCancel(id,reason){
  const rs=String(reason||"").trim(); if(rs.length<3) return "Please write the reason for cancelling this entry.";
  const s=(DB.get("staff_salaries")||[]).find(x=>x.id===id); if(!s||s.cancelled) return "Entry not found.";
  const dm=cancelDayMsg(s.date); if(dm) return dm;
  return staffTx(()=>{
    if(s.expenseId) staffExpenseUndo(s.expenseId,rs);
    DB.set("staff_salaries",(DB.get("staff_salaries")||[]).map(x=>x.id===id?{...x,cancelled:true,cancelReason:rs,cancelledAt:new Date().toISOString(),cancelledBy:byStamp()}:x));
    return "";
  },"The entry could not be cancelled, nothing was changed.");
}

export function attSet(empId,date,status){
  const L=(DB.get("staff_attendance")||[]).filter(a=>!(a.empId===empId&&a.date===date));
  if(status) L.push({id:genId(),empId,date,status,at:new Date().toISOString()});
  DB.set("staff_attendance",L);
}

// Employee ledger (advances given, salaries paid, advance recovered)
export function staffLedger(empId){
  const rows=[];
  (DB.get("staff_advances")||[]).filter(a=>a.empId===empId).forEach(a=>rows.push({at:a.createdAt,date:a.date,no:a.no,type:"Advance given",paid:a.amount,adv:a.amount,note:a.note||"",cancelled:!!a.cancelled}));
  (DB.get("staff_salaries")||[]).filter(s=>s.empId===empId).forEach(s=>{
    rows.push({at:s.createdAt,date:s.date,no:s.no,type:`Salary ${s.ym}`,earned:r2(s.gross+s.bonus-s.otherDed),paid:s.net,adv:-(s.advRec||0),note:[s.bonus>0?`Bonus ${fmtAmt(s.bonus)}`:"",s.otherDed>0?`Deduction ${fmtAmt(s.otherDed)}`:"",s.advRec>0?`Advance recovered ${fmtAmt(s.advRec)}`:"",s.note||""].filter(Boolean).join(", "),cancelled:!!s.cancelled});
  });
  rows.sort((a,b)=>String(a.at).localeCompare(String(b.at)));
  let bal=0; rows.forEach(r=>{ if(!r.cancelled) bal=r2(bal+(r.adv||0)); r.bal=bal; });
  return rows;
}


export function staffLogin(u,p){
  const k=normUser(u); const a=DB.getObj("auth"); if(!k||k===normUser(a.v===2?a.userKey:a.username)) return null;
  const s=staffList().find(x=>x.userKey===k&&x.status==="active"); if(!s||!authMatches(s,p)) return null;
  return s;
}


// An employee changes ONLY their own password, after proving the old one. Returns "" on success or the message to show.
export function staffChangePassword(oldP,newP,newP2){
  const me=CUR_ID?staffList().find(x=>x.id===CUR_ID):null;
  if(!me) return "Only an employee can change a password here.";
  if(!oldP) return "Enter your old password.";
  if(!authMatches(me,oldP)) return "Old password is not correct.";
  if(!newP) return "Enter a new password.";
  if(newP===oldP) return "New password must be different from the old one.";
  const pi=passwordIssue(newP,me.userKey); if(pi) return pi;
  if(newP!==newP2) return "New password and confirm password do not match.";
  const id=CUR_ID, L=staffList().map(x=>x.id===id?{...x,...makeAuth(x.userKey,newP),passwordChangedAt:new Date().toISOString()}:x);
  CUR_ID=null;                       // the Staff list is Owner-protected; this one controlled write is allowed after the old password was verified
  try{ DB.set("staff_users",L); } finally { CUR_ID=id; }
  staffLog("password_changed","Changed own password");
  return "";
}

// setters: other modules cannot assign to an imported variable, so they call these
export function __set_CUR_MODULE(v){ CUR_MODULE = v; return v; }

