// AryanaSoft: module "app-shell" (auto-split from the original single file; code unchanged)

import { CLOUD, cloudLogout } from "../lib/cloud.js";
import { createStaff, updateStaff } from "../lib/staffApi.ts";
import { Bell, Calculator, ChevronDown, LockKeyhole, LogOut, Phone, Settings } from "lucide-react";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { normUser, passwordIssue, passwordStrength, randHex } from "./auth-crypto.jsx";
import { TermsModal, WaIcon } from "./auth-screens.jsx";
import { r2 } from "./bill-common.jsx";
import { CalcPopup } from "./calculator.jsx";
import { cancelDayMsg } from "./customer-payment.jsx";
import { DISPLAY_ZOOM } from "./dashboard.jsx";
import { genId, todayS } from "./dates-entries.jsx";
import { DB, _dbRecovered, dbSnapshotDaily } from "./db.jsx";
import { CancelEntryModal } from "./expenses.jsx";
import { HOTKEY_DEFS, HOTKEY_LOOKUP, PageGuard, renderModule } from "./financial-reports.jsx";
import { AMT_MAX, LiveClock, computeDailyClosing, fmtAmt, fmtDate, useOutside } from "./format-utils.jsx";
import { fifoMigrateAll } from "./inventory-core.jsx";
import { AS_LOGO_ICON, AS_LOGO_WORD, C, CrumbSlot, Icon, PG_BG, SB_BG, SB_BORDER, TB_BG, TB_BORDER } from "./layout.jsx";
import { _trailShadow, authMatches, dayAutoCloseOlder, dayClose, dayIsClosed, dayRelock, makeAuth, reopenMap, trailShadowBuild } from "./locks.jsx";
import { ATT_LABEL, CUR_ID, CUR_MODULE, PERM_ACT, PERM_FEAT, PERM_GROUPS, PERM_SPECIALS, ROLE_DEFS, __set_CUR_MODULE, advOutstanding, advanceCancel, advanceGive, approvalCheck, attMonth, attSet, curUser, firstAllowedNav, navAllowed, openShift, permEffective, permNorm, permOf, permOverrides, permRoleDefault, pinIssue, pinSet, salList, salaryCalc, salaryCancel, salaryPay, specDefault, specOf, staffChangePassword, staffLedger, staffList, staffLog, staffNextNo, staffOpts } from "./permissions.jsx";
import { buildReportHTML, openPrintWindow, rpMoney } from "./print.jsx";
import { billOpts } from "./print-options.jsx";
import { GEAR_MAP, SettingsModule, showNotice } from "./settings.jsx";
import { CUSTOMER_KEYS, CUST_NAV, CUST_QUICK, DayLockHost, ErrBox, GLOBAL_MODULES, MODERN_NAV, ModernSidebar, SUPPLIER_KEYS, SUP_NAV, SUP_QUICK, SoaEditHost, __set_backNotify, backNotify, backUndo, modernActiveKey } from "./shell-widgets.jsx";
import { backfillPurchaseBillDiscounts, migrateDiscountsOutOfExpenses, playConfirmSound, purchaseDiscountIntoCost, rebuildSupplierPaymentDiscounts } from "./sounds-discounts.jsx";
import { toastShow } from "./toast.jsx";
import { Btn, Inp, Label, Modal } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// APP SHELL
// ══════════════════════════════════════════════════════════════
export function AppShell() {
  const [con,setCon]           = useState(()=>SUPPLIER_KEYS.has(firstAllowedNav())?"supplier":"customer");
  const [key,setKey]           = useState(firstAllowedNav);
  const [soaRev,setSoaRev]       = useState(0);
  const [sideHover,setSide]    = useState(false);
  const sideTch = useRef({touch:false,wasClosed:false});
  useEffect(()=>{ const d=e=>{ if(!sideTch.current.touch) return; const el=document.querySelector("[data-pt=csb]"); if(el&&!el.contains(e.target)) setSide(false); };
    document.addEventListener("pointerdown",d,true); return ()=>document.removeEventListener("pointerdown",d,true); },[]);
  const [dropOpen,setDrop]     = useState(false);
  const dropTimer   = useRef(null);      // delayed close so the pointer can cross the small gap to the menu
  const dropByHover = useRef(false);     // true when a mouse hover (not a click) opened the menu
  const [bellOpen,setBell]     = useState(false);
  const [calcOpen,setCalcOpen] = useState(false);
  const [eodModal,setEodModal]       = useState(false);
  const [eodIssues,setEodIssues]       = useState([]);
  const [termsOpen,setTermsOpen]       = useState(false);
  const [gearOpen,setGearOpen]         = useState(false);
  const [lockIssues,setLockIssues]     = useState(null);
  useEffect(()=>{ if(Object.keys(reopenMap()).length && !_trailShadow) trailShadowBuild(); },[]);
  const [gearAsk,setGearAsk]           = useState(false);
  const [,setSetVer]                   = useState(0);
  const gearDirty                      = useRef(false);
  useEffect(()=>{ const h=()=>setSetVer(v=>v+1); window.addEventListener("as-settings-saved",h); window.addEventListener("as-day-lock",h); return ()=>{ window.removeEventListener("as-settings-saved",h); window.removeEventListener("as-day-lock",h); }; },[]);
  const closeGear = (force)=>{ if(!force&&gearDirty.current){ setGearAsk(true); return; } gearDirty.current=false; setGearAsk(false); setGearOpen(false); };
  const [eodSnapshot,setEodSnapshot] = useState(null);
  const [eodIsPrevDay,setEodIsPrevDay] = useState(false);
  const [logoutMod,setLogout]  = useState(false);
  const [pwMod,setPwMod]       = useState(false);
  const [toast,setToast]       = useState(false);
  const [notice,setNotice]     = useState(null);
  useEffect(()=>{ const h=e=>{ const d=e.detail; setNotice(d?(typeof d==="string"?{title:"Not allowed",msg:d}:d):null); }; window.addEventListener("as-notice",h); return ()=>window.removeEventListener("as-notice",h); },[]);
  useEffect(()=>{ try{ document.documentElement.classList.toggle("as-plain",(DB.getObj("company").numColors||"plain")!=="colour"); }catch(e){ /* optional */ } });
  useEffect(()=>{ dbSnapshotDaily(); if(_dbRecovered) showNotice({title:"Data restored",msg:"The main data could not be read, so the last automatic daily snapshot was loaded. Please check your latest entries."}); },[]);

  const openEod = (dateStr) => {
    setEodSnapshot(computeDailyClosing(dateStr));
    setEodIsPrevDay(dateStr !== todayS());
    setEodModal(true);
  };

  // One-time data upgrades (idempotent): book old Purchase Bill discounts, then move every discount out of Expenses.
  const _migrated = useRef(false);
  if(!_migrated.current){ _migrated.current = true; backfillPurchaseBillDiscounts(); migrateDiscountsOutOfExpenses(); fifoMigrateAll(); purchaseDiscountIntoCost(); rebuildSupplierPaymentDiscounts(); }

  // Show previous day's closing automatically, once per day, the first time the app opens
  useEffect(()=>{
    // The popup is no longer "once per day": it comes back on every open / refresh / login until the day is closed (by anyone allowed to).
    const target = dayAutoCloseOlder(todayS());
    if(target) openEod(target);
  },[]);

  const dR=useRef(null); useOutside(dR, useCallback(()=>setDrop(false),[]));
  const bR=useRef(null); useOutside(bR, useCallback(()=>setBell(false),[]));
  const cR=useRef(null); useOutside(cR, useCallback(()=>setCalcOpen(false),[]));

  useEffect(()=>localStorage.setItem("as_con",con),[con]);
  useEffect(()=>localStorage.setItem("as_key",key),[key]);

  // One rule for every number field in the software: at most 12 digits before the decimal point. A bigger value (typed or pasted) is refused
  // and the field goes back to its last good value, so no number can ever stretch a page.
  useEffect(()=>{
    const chk=e=>{
      const el=e.target; if(!el||el.tagName!=="INPUT"||el.type!=="number") return;
      const raw=el.value; if(raw===""||raw==null) { el.__ok=""; return; }
      const n=parseFloat(raw); const intDigits=String(raw).replace(/^[-+]/,"").split(".")[0].length;
      if(isFinite(n)&&Math.abs(n)<=AMT_MAX&&intDigits<=12&&!/e/i.test(raw)){ el.__ok=raw; return; }
      e.stopImmediatePropagation();
      const back=el.__ok!=null?el.__ok:""; const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set;
      setter.call(el,back); el.dispatchEvent(new Event("input",{bubbles:true}));
      toastShow("amtcap","Amount is too large. The maximum is 999,999,999,999.99.","warning");
    };
    document.addEventListener("input",chk,true); return ()=>document.removeEventListener("input",chk,true);
  },[]);

  const [,setCoTick] = useState(0);        // Settings announces company changes (e.g. Display Size)
  useEffect(()=>{ const h=()=>setCoTick(x=>x+1); window.addEventListener("as-company-changed",h); return ()=>window.removeEventListener("as-company-changed",h); },[]);
  const company   = DB.getObj("company");
  const auth      = DB.getObj("auth");
  const cur       = company.currency ?? "Rs.";
  const dispZoom  = DISPLAY_ZOOM[company.displaySize] || 1;
  __set_CUR_MODULE( key);
  const hist      = useRef([]);          // page history for the Back button
  const [histLen,setHistLen] = useState(0);
  const pushHist  = ()=>{ hist.current.push({con,key}); if(hist.current.length>50) hist.current.shift(); setHistLen(hist.current.length); };
  const nav       = (k,c)=>{ if(!navAllowed(k)){ toastShow("perm","Your account does not have access to this page.","error"); return; } const cc=(c==="customer"||c==="supplier")?c:null; if(k!==key||(cc&&cc!==con)) pushHist(); if(cc) setCon(cc); setKey(k); setDrop(false); setBell(false); };
  const switchCon = c=>{ pushHist(); setCon(c); setKey(c==="customer"?"cust_dashboard":"sup_dashboard"); setDrop(false); };
  const [,setBackTick] = useState(0);
  __set_backNotify( ()=>setBackTick(x=>x+1));
  // One step back: close the open popup, else undo the last tab/filter/view/date change, else go to the previous page.
  const eodMust   = ()=>!!(eodModal&&eodSnapshot&&eodIsPrevDay&&!dayIsClosed(eodSnapshot.date));   // an unclosed previous day must be closed with Close Day
  const goBack    = ()=>{
    const m = [...document.querySelectorAll("[data-modal]")].pop();
    if(m){ const b = m.querySelector("[data-modal-close]"); if(b){ b.click(); return; } }
    if(eodModal){ if(!eodMust()) setEodModal(false); return; }
    if(logoutMod){ setLogout(false); return; }
    if(backUndo()) return;
    const p = hist.current.pop(); setHistLen(hist.current.length);
    if(p){ setCon(p.con); setKey(p.key); setDrop(false); setBell(false); }
  };
  const navMods   = con==="customer" ? CUST_NAV : (billOpts().purchaseOrders ? [...SUP_NAV.slice(0,2),{key:"sup_po",label:"Purchase Order",icon:"bills_record"},...SUP_NAV.slice(2)] : SUP_NAV);
  const modern    = DB.getObj("company").sidebarStyle==="modern";
  const conName   = con==="customer" ? "Customer Console" : "Supplier Console";
  const navM      = k=>{ nav(k, SUPPLIER_KEYS.has(k)?"supplier":CUSTOMER_KEYS.has(k)?"customer":undefined); };
  const modernLbl   = modern ? (modernActiveKey(key)==="cust_dashboard" ? "Dashboard" : MODERN_NAV.flatMap(g=>g.items).find(i=>i.key===modernActiveKey(key))?.label) : null;
  const activeLabel = modernLbl ? modernLbl : key==="hotkeys" ? "Hotkeys" : ([...CUST_NAV,...SUP_NAV,...GLOBAL_MODULES,...CUST_QUICK,...SUP_QUICK].find(m=>m.key===key)?.label||HOTKEY_DEFS.find(d=>d.route===key)?.label||key);

  // ── Hotkeys: one global listener; the latest handler lives in a ref so it never goes stale.
  const hkRef = useRef(null);
  hkRef.current = (e)=>{
    if(e.isComposing) return;
    const ctrl=e.ctrlKey||e.metaKey, alt=e.altKey, shift=e.shiftKey, c=e.code;
    if(["ControlLeft","ControlRight","AltLeft","AltRight","ShiftLeft","ShiftRight","MetaLeft","MetaRight"].includes(c)) return;
    const id = (ctrl?"Ctrl+":"")+(alt?"Alt+":"")+(shift&&(alt||ctrl)?"Shift+":"")+c;
    const stop = ()=>{ e.preventDefault(); e.stopPropagation(); };
    const topModal = [...document.querySelectorAll("[data-modal]")].pop();
    const popup = eodModal || logoutMod;
    const tag = (e.target?.tagName||"").toLowerCase();
    const typing = tag==="input"||tag==="textarea"||tag==="select"||e.target?.isContentEditable;

    if(id==="Escape"){
      if(topModal){ const b=topModal.querySelector("[data-modal-close]"); if(b){ b.click(); stop(); } }
      else if(eodModal){ if(!eodMust()) setEodModal(false); stop(); }
      else if(logoutMod){ setLogout(false); stop(); }
      return;
    }
    const defs = (HOTKEY_LOOKUP[id]||[]).filter(d=>d.scope==="all"||d.scope===con);
    if(!defs.length) return;
    if(e.repeat){ stop(); return; }
    const d = defs[0];
    const root = topModal || document.querySelector("[data-hk-content]");
    if(d.route==="action:save"){
      stop(); if(popup||!root) return;
      const btns=[...root.querySelectorAll("button")].filter(b=>!b.disabled && b.offsetParent && b.dataset.hk!=="print" && /^\W*(submit|update|save|finalize)\b/i.test(b.textContent.trim()));
      if(topModal ? btns.length>=1 : btns.length===1) btns[0].click();
      return;
    }
    if(d.route==="action:print"){
      if(popup||!root) return;
      const b=root.querySelector('[data-hk="print"]:not([disabled])');
      if(b){ stop(); b.click(); }
      return;                       // no Print button on this page: leave the browser's own Ctrl+P alone
    }
    if(d.route==="action:back"){ stop(); goBack(); return; }
    // everything below navigates, so it is ignored while a popup is open
    if(topModal||popup) return;
    if(id==="Insert" && typing) return;
    stop();
    if(d.route==="action:switch")      switchCon(con==="customer"?"supplier":"customer");
    else if(d.route==="action:new")    nav(con==="customer"?"cust_bill":"sup_bill");
    else if(d.route==="action:dash")   nav(con==="customer"?"cust_dashboard":"sup_dashboard");
    else if(!d.route.startsWith("action:")) nav(d.route);
  };
  useEffect(()=>{
    const h = e=>{ if(hkRef.current) hkRef.current(e); };
    window.addEventListener("keydown", h, true);
    return ()=>window.removeEventListener("keydown", h, true);
  },[]);

  const lowItems = DB.get("inventory").filter(i=>(i.lowAlert||0)>0&&(i.stock||0)<=(i.lowAlert||0));

  return (
    <div style={{display:"flex",height:`${100/dispZoom}vh`,width:dispZoom===1?undefined:`${100/dispZoom}vw`,zoom:dispZoom===1?undefined:dispZoom,fontFamily:"'Inter',system-ui,sans-serif",
      background:PG_BG,overflow:"hidden"}}>

      {modern ? (
        <ModernSidebar activeKey={modernActiveKey(key)} onNav={navM} poOn={!!billOpts().purchaseOrders} shop={DB.getObj("company").name}/>
      ) : (<>
      {/* Sidebar spacer */}
      <div style={{width:52,minWidth:52,flexShrink:0}}/>

      {/* Sidebar — Hover expand 52px → 220px */}
      <div data-pt="csb"
        onPointerDownCapture={e=>{ sideTch.current={touch:e.pointerType==="touch"||e.pointerType==="pen",wasClosed:!sideHover}; }}
        onPointerEnter={e=>{ if(e.pointerType==="mouse") setSide(true); }}
        onPointerLeave={e=>{ if(e.pointerType==="mouse") setSide(false); }}
        onClickCapture={e=>{ if(sideTch.current.touch&&sideTch.current.wasClosed){ const onItem=e.target&&e.target.closest&&e.target.closest(".nav-item"); if(!onItem){ e.stopPropagation(); e.preventDefault(); } setSide(true); sideTch.current.wasClosed=false; sideTch.current.keep=!!onItem; } }}
        onClick={()=>{ if(sideTch.current.touch&&!sideTch.current.keep) setTimeout(()=>setSide(false),0); sideTch.current.keep=false; }}
        style={{
          position:"absolute",top:0,left:0,
          width: sideHover ? 220 : 52,
          height:"100%",
          background:SB_BG,
          borderRight:`1px solid ${SB_BORDER}`,
          display:"flex",flexDirection:"column",
          transition:"width 0.2s cubic-bezier(.4,0,.2,1)",
          overflow:"hidden",zIndex:100,
          boxShadow: sideHover ? "4px 0 24px rgba(0,0,0,0.25)" : "2px 0 8px rgba(0,0,0,0.15)",
        }}>

        {/* Logo — hexagon icon only when collapsed, icon + AryanaSoft when open */}
        <div style={{height:60,flexShrink:0,display:"flex",alignItems:"center",
          padding:"0 8px",borderBottom:`1px solid ${SB_BORDER}`,
          background:"rgba(0,0,0,0.2)",overflow:"hidden"}}>
          <div style={{display:"flex",alignItems:"center",gap:10,flexShrink:0}}>
            <img src={AS_LOGO_ICON} alt="AryanaSoft" style={{height:38,width:"auto",display:"block",flexShrink:0}}/>
            <img src={AS_LOGO_WORD} alt="" aria-hidden="true"
              style={{height:24,width:"auto",display:"block",flexShrink:0,
                opacity:sideHover?1:0,transition:"opacity 0.15s"}}/>
          </div>
        </div>

        {/* Nav */}
        <div style={{flex:1,overflowY:"auto",overflowX:"hidden",padding:0,background:"#333",marginTop:0,
          borderTop:"1px solid #1c1c1c"}}>
          {navMods.filter(m=>navAllowed(m.key)).map(m=>{
            const active=key===m.key;
            return (
              <div key={m.key} className={`nav-item${active?" active":""}`}
                onClick={()=>nav(m.key)}
                style={{display:"flex",alignItems:"center",height:50,
                  padding:"0 14px",margin:0,borderRadius:0,
                  borderBottom:"1px solid #1c1c1c",
                  boxShadow:active?"inset 0 0 0 1px #5db3e8":"none",
                  cursor:"pointer",gap:14,whiteSpace:"nowrap",
                  background:active?"#1f7ab8":"#333"}}>
                <span style={{width:24,height:24,
                  display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0,
                  color:"#fff"}}>
                  <Icon name={m.icon} size={24}/>
                </span>
                <span style={{fontSize:13,fontWeight:active?600:400,
                  color:"#fff",
                  opacity:sideHover?1:0,transition:"opacity 0.12s",
                  letterSpacing:"0.1px"}}>{m.label}</span>
              </div>
            );
          })}
        </div>

        {/* Settings footer */}
        <div style={{padding:0,borderTop:"1px solid #1c1c1c",background:"#333",display:navAllowed("settings")?"block":"none"}}>
          <div className={`nav-item${key==="settings"?" active":""}`} onClick={()=>nav("settings")}
            style={{display:"flex",alignItems:"center",height:50,
              padding:"0 14px",borderRadius:0,cursor:"pointer",gap:14,
              whiteSpace:"nowrap",
              boxShadow:key==="settings"?"inset 0 0 0 1px #5db3e8":"none",
              background:key==="settings"?"#1f7ab8":"#333"}}>
            <span style={{width:24,height:24,display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0,
              color:"#fff"}}>
              <Icon name="settings" size={24}/>
            </span>
            <span style={{fontSize:13,color:"#fff",fontWeight:key==="settings"?600:400,
              opacity:sideHover?1:0,transition:"opacity 0.12s"}}>Settings</span>
          </div>
        </div>
      </div>

      </>)}

      {/* Main */}
      <div style={{flex:1,display:"flex",flexDirection:"column",overflow:"hidden"}}>

        {/* Top bar — brand blue, flat controls */}
        <div style={{height:42,background:TB_BG,borderBottom:`1px solid ${TB_BORDER}`,
          display:"flex",alignItems:"center",padding:"0 16px",
          flexShrink:0,zIndex:19,gap:8,
          boxShadow:"0 1px 3px rgba(0,0,0,0.12)"}}>

          <div style={{minWidth:220,flexShrink:0}}>
            <span style={{fontSize:13,fontWeight:500,color:"rgba(255,255,255,0.75)",
              fontVariantNumeric:"tabular-nums",letterSpacing:"0.2px"}}><LiveClock/></span>
          </div>

          <div style={{flex:1,display:"flex",alignItems:"center",justifyContent:"center",gap:8}}>
            <span style={{color:"#fff",fontSize:13,fontWeight:700,letterSpacing:"0.2px"}}>
              {modern ? activeLabel : (con==="customer"?"Customer Console":"Supplier Console")}
            </span>
          </div>

          <div style={{display:"flex",alignItems:"center",gap:2,flexShrink:0}}>

            {/* EOD */}
            <button className="topbtn" onClick={()=>openEod(todayS())}
              style={{height:30,padding:"0 11px",borderRadius:6,cursor:"pointer",
                fontSize:13,fontWeight:600,display:"flex",alignItems:"center",gap:5,
                background:"transparent",color:"#fff",border:"none"}}
              onMouseEnter={e=>e.currentTarget.style.background="rgba(255,255,255,0.14)"}
              onMouseLeave={e=>e.currentTarget.style.background="transparent"}>
              End of Day
            </button>

            {/* Bell */}
            <div ref={bR} style={{position:"relative"}}>
              <button className="topbtn" onClick={()=>{setBell(o=>!o);setDrop(false);}}
                style={{width:30,height:30,borderRadius:6,border:"none",
                  background:bellOpen?"rgba(255,255,255,0.18)":"transparent",cursor:"pointer",fontSize:16.5,
                  display:"flex",alignItems:"center",justifyContent:"center",position:"relative"}}
                onMouseEnter={e=>{if(!bellOpen)e.currentTarget.style.background="rgba(255,255,255,0.14)";}}
                onMouseLeave={e=>{if(!bellOpen)e.currentTarget.style.background="transparent";}}>
                <Bell size={16} strokeWidth={2} color="#fff"/>
                {lowItems.length>0&&(
                  <span style={{position:"absolute",top:3,right:3,width:14,height:14,
                    borderRadius:"50%",background:C.red[500],color:"#fff",fontSize:10.5,fontWeight:800,
                    display:"flex",alignItems:"center",justifyContent:"center",
                    boxShadow:`0 0 0 2px ${TB_BG}`}}>
                    {lowItems.length>9?"9+":lowItems.length}
                  </span>
                )}
              </button>
              {bellOpen&&(
                <div className="dd" style={{position:"absolute",top:38,right:0,width:290,
                  background:"#fff",borderRadius:8,border:`1px solid ${C.slate[100]}`,
                  boxShadow:"0 12px 40px rgba(0,0,0,0.11)",zIndex:500,overflow:"hidden"}}>
                  <div style={{padding:"10px 14px",borderBottom:`1px solid ${C.slate[100]}`,
                    display:"flex",alignItems:"center",justifyContent:"space-between"}}>
                    <span style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>Notifications</span>
                    {lowItems.length>0&&<span style={{background:"#fee2e2",color:C.red[600],
                      fontSize:12.5,fontWeight:600,padding:"2px 7px",borderRadius:8}}>
                      {lowItems.length} Low Stock</span>}
                  </div>
                  {lowItems.length===0
                    ? <div style={{padding:"22px",textAlign:"center"}}>
                        <div style={{fontSize:22,marginBottom:8}}>✅</div>
                        <div style={{fontSize:13,color:"var(--as-text-2)",fontWeight:500}}>All clear!</div>
                      </div>
                    : <div style={{maxHeight:240,overflowY:"auto"}}>
                        {lowItems.map(it=>(
                          <div key={it.id} style={{padding:"8px 14px",borderBottom:`1px solid ${C.slate[50]}`,
                            display:"flex",alignItems:"center",gap:10}}>
                            <span style={{fontSize:14}}>⚠️</span>
                            <div>
                              <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{it.name}</div>
                              <div style={{fontSize:13,color:C.red[600]}}>Stock: {it.stock||0} / Min: {it.lowAlert}</div>
                            </div>
                          </div>
                        ))}
                      </div>
                  }
                </div>
              )}
            </div>

            {/* Console / global menu — also carries Sign Out */}
            <div ref={dR} style={{position:"relative"}}
              onPointerEnter={e=>{ if(e.pointerType!=="mouse") return;
                clearTimeout(dropTimer.current); dropByHover.current=true; setDrop(true); setBell(false); }}
              onPointerLeave={e=>{ if(e.pointerType!=="mouse") return;
                clearTimeout(dropTimer.current); dropTimer.current=setTimeout(()=>{ dropByHover.current=false; setDrop(false); },220); }}>
              <button className="topbtn" onClick={()=>{
                  if(dropByHover.current){ dropByHover.current=false; return; }   // mouse already opened it by hover — keep it open
                  setDrop(o=>!o);setBell(false);}}
                style={{width:34,height:34,borderRadius:10,border:"none",
                  background:"#EC4899",color:"#fff",cursor:"pointer",
                  boxShadow:dropOpen?"0 2px 5px rgba(219,39,119,0.35)":"0 3px 8px rgba(219,39,119,0.4)",
                  transform:dropOpen?"translateY(1px)":"translateY(0)",
                  transition:"transform 0.12s, box-shadow 0.12s",
                  display:"flex",alignItems:"center",justifyContent:"center"}}
                onMouseEnter={e=>e.currentTarget.style.background="#DB2777"}
                onMouseLeave={e=>e.currentTarget.style.background="#EC4899"}>
                <ChevronDown size={17} strokeWidth={2.6} color="#fff"
                  style={{transition:"transform 0.15s",transform:dropOpen?"rotate(180deg)":"rotate(0deg)"}}/>
              </button>
              {dropOpen&&(
                <div className="dd" style={{position:"absolute",top:38,right:0,width:225,
                  background:"#fff",borderRadius:10,border:`1px solid ${C.slate[100]}`,
                  boxShadow:"0 12px 40px rgba(0,0,0,0.11)",zIndex:500,overflow:"hidden"}}>
                  {!modern&&<div style={{padding:"8px 13px 4px",fontSize:12,fontWeight:700,
                    color:C.slate[400],letterSpacing:"0.8px",textTransform:"uppercase"}}>Switch Console</div>}
                  {(modern?[]:[{k:"customer",label:"Customer Console",icon:"customers"},{k:"supplier",label:"Supplier Console",icon:"truck"}]).map(c=>(
                    <div key={c.k} onClick={()=>switchCon(c.k)}
                      style={{display:"flex",alignItems:"center",gap:9,padding:"9px 13px",cursor:"pointer",
                        fontSize:13,fontWeight:con===c.k?600:400,
                        background:con===c.k?"#eef2ff":"transparent",
                        color:con===c.k?C.indigo[600]:C.slate[700]}}
                      onMouseEnter={e=>{if(con!==c.k)e.currentTarget.style.background=C.slate[50];}}
                      onMouseLeave={e=>{if(con!==c.k)e.currentTarget.style.background="transparent";}}>
                      <span style={{display:"flex",alignItems:"center",flexShrink:0,color:"inherit"}}><Icon name={c.icon} size={14}/></span> {c.label}
                      {con===c.k&&<span style={{marginLeft:"auto",color:C.indigo[600]}}>✓</span>}
                    </div>
                  ))}
                  {!modern&&<div style={{height:1,background:C.slate[100],margin:"4px 0"}}/>}
                  {!modern&&<div style={{padding:"6px 13px 4px",fontSize:12,fontWeight:700,
                    color:C.slate[400],letterSpacing:"0.8px",textTransform:"uppercase"}}>Global</div>}
                  {(modern?[]:GLOBAL_MODULES.filter(g=>navAllowed(g.key))).map((g,i)=>(
                    <div key={i} onClick={()=>nav(g.key)}
                      style={{display:"flex",alignItems:"center",gap:9,padding:"8px 13px",cursor:"pointer",
                        fontSize:13,background:key===g.key?"#eef2ff":"transparent",
                        color:key===g.key?C.indigo[600]:C.slate[700]}}
                      onMouseEnter={e=>{if(key!==g.key)e.currentTarget.style.background=C.slate[50];}}
                      onMouseLeave={e=>{if(key!==g.key)e.currentTarget.style.background="transparent";}}>
                      <span style={{display:"flex",alignItems:"center",flexShrink:0,color:"inherit"}}><Icon name={g.icon} size={14}/></span> {g.label}
                    </div>
                  ))}
                  {!modern&&<div style={{height:1,background:C.slate[100],margin:"4px 0"}}/>}
                  {CUR_ID&&<div data-pt="menu-changepw" onClick={()=>{setDrop(false);setPwMod(true);}}
                    style={{display:"flex",alignItems:"center",gap:9,padding:"9px 13px",cursor:"pointer",fontSize:13,color:"var(--as-text)"}}
                    onMouseEnter={e=>e.currentTarget.style.background=C.slate[50]}
                    onMouseLeave={e=>e.currentTarget.style.background=""}>
                    <LockKeyhole size={14}/> Change Password
                  </div>}
                  <div onClick={()=>{setDrop(false);setLogout(true);}}
                    style={{display:"flex",alignItems:"center",gap:9,padding:"9px 13px",
                      cursor:"pointer",fontSize:13,color:C.red[600]}}
                    onMouseEnter={e=>e.currentTarget.style.background="#fef2f2"}
                    onMouseLeave={e=>e.currentTarget.style.background=""}>
                    <LogOut size={14}/> Sign Out
                  </div>
                </div>
              )}
            </div>

            {/* Calculator */}
            <div ref={cR} style={{position:"relative"}}>
              <button className="topbtn" onClick={()=>{setCalcOpen(o=>!o);setDrop(false);setBell(false);}}
                style={{width:30,height:30,borderRadius:6,border:"none",
                  background:calcOpen?"rgba(255,255,255,0.18)":"transparent",cursor:"pointer",
                  display:"flex",alignItems:"center",justifyContent:"center"}}
                onMouseEnter={e=>{if(!calcOpen)e.currentTarget.style.background="rgba(255,255,255,0.14)";}}
                onMouseLeave={e=>{if(!calcOpen)e.currentTarget.style.background="transparent";}}>
                <Calculator size={16} strokeWidth={2} color="#fff"/>
              </button>
              {calcOpen&&(
                <CalcPopup onClose={()=>setCalcOpen(false)}/>
              )}
            </div>
          </div>
        </div>

        {/* Breadcrumb — full-width light gray row, changes per module */}
        <div style={{background:"#F1F5F9",borderBottom:"1px solid #E2E8F0",
          padding:"8px 18px",display:"flex",alignItems:"center",gap:5,fontSize:13,
          color:"var(--as-text-3)",flexShrink:0}}>
          <span onClick={()=>nav(con==="customer"?"cust_dashboard":"sup_dashboard")}
            title="Go to Dashboard"
            style={{display:"inline-flex",alignItems:"center",gap:6,cursor:"pointer"}}>
            <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" style={{flexShrink:0}}>
              <rect x="16.6" y="3.6" width="2.8" height="5.4" fill="#000"/>
              <polyline points="1.8,12.2 12,3 22.2,12.2" fill="none" stroke="#000" strokeWidth="2.6" strokeLinejoin="round" strokeLinecap="round"/>
              <path d="M5 12.4 L12 6.2 L19 12.4 V21 H14.4 V14.6 H9.6 V21 H5 Z" fill="#000"/>
            </svg>
            {!modern&&<span style={{color:"var(--as-text)",fontWeight:500}}>{conName}</span>}
          </span>
          <span>›</span>
          <span style={{color:"var(--as-text)",fontWeight:500}}>{activeLabel}</span>
          <span style={{marginLeft:"auto",display:"inline-flex",alignItems:"center",gap:8,flexShrink:0}}>
            <CrumbSlot/>
            {GEAR_MAP[key]&&!/dashboard$/.test(key)&&navAllowed("settings")&&(
              <button type="button" data-pt="gear" onClick={()=>{ gearDirty.current=false; setGearAsk(false); setGearOpen(true); }} title={activeLabel+" settings"}
                style={{height:26,width:30,display:"inline-flex",alignItems:"center",justifyContent:"center",
                  border:"1px solid var(--as-border)",borderRadius:6,background:"#fff",color:"var(--as-text-2)",cursor:"pointer",flexShrink:0}}>
                <Settings size={15}/>
              </button>)}
          </span>
        </div>

        {/* Content */}
        <div data-hk-content="1" style={{flex:1,overflow:"auto",padding:"14px 18px"}}>
          <PageGuard resetKey={key+"|"+con} onBack={goBack} onHome={()=>nav(con==="supplier"?"sup_dashboard":"cust_dashboard")}>
            <Fragment key={/^(cust_soa|sup_soa)$/.test(key)?soaRev:0}>{navAllowed(key)?renderModule(key, nav):<DeniedPage/>}</Fragment>
            <SoaEditHost onSaved={()=>setSoaRev(v=>v+1)}/><DayLockHost/>
          </PageGuard>
        </div>

        {/* Bottom bar — 44px, two-line blocks, responsive */}
        <style>{`.as-bb{height:44px;min-height:44px}.as-bb-mid{font-size:clamp(11px,1vw,12.5px)}.as-bb-ct{font-size:12px}@media (max-width:980px){.as-bb-ct{display:none!important}}@media (max-width:760px){.as-bb-opt{display:none!important}}@media (max-width:520px){.as-bb-hk-txt{display:none!important}}`}</style>
        <div className="as-bb" style={{background:"#F1F5F9",borderTop:`1px solid #E2E8F0`,
          display:"flex",alignItems:"center",gap:12,padding:"0 12px",flexShrink:0,boxSizing:"border-box",overflow:"hidden"}}>
          <button type="button" onClick={()=>nav("hotkeys")} title="Keyboard shortcuts (Ctrl+H)"
            style={{height:24,padding:"0 10px",display:"inline-flex",alignItems:"center",gap:6,flexShrink:0,
              border:"1px solid #CBD5E1",borderRadius:6,background:key==="hotkeys"?"#E2E8F0":"#fff",
              color:"var(--as-text-2)",fontSize:12,fontWeight:600,cursor:"pointer",whiteSpace:"nowrap"}}>
            <span aria-hidden="true">⌨</span><span className="as-bb-hk-txt">Hotkeys</span>
            <span style={{color:"var(--as-text-3)",fontWeight:500}}>Ctrl+H</span>
          </button>
          <div className="as-bb-mid" style={{flex:1,minWidth:0,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:1,whiteSpace:"nowrap",overflow:"hidden",lineHeight:1.25}}>
            <span style={{fontWeight:600,color:"var(--as-text-2)"}}>AryanaSoft Pvt. Ltd<span className="as-bb-opt"> · Accounting System Solution</span></span>
            <span style={{color:"var(--as-text-3)"}}>Version 1.1</span>
          </div>
          <div className="as-bb-ct" style={{display:"flex",flexDirection:"column",justifyContent:"center",gap:1,flexShrink:0,whiteSpace:"nowrap",color:"var(--as-text-2)",lineHeight:1.25}}>
            <span style={{display:"inline-flex",alignItems:"center",gap:6}}><WaIcon size={14}/>+93 748109584</span>
            <span style={{display:"inline-flex",alignItems:"center",gap:6}}><Phone size={14} color="#0284c7" strokeWidth={1.9}/>+93 771029709</span>
          </div>
          <button type="button" onClick={()=>setTermsOpen(true)} title="Terms & Conditions"
            style={{height:24,padding:"0 10px",flexShrink:0,border:"1px solid #CBD5E1",borderRadius:6,background:"#fff",
              color:"var(--as-text-2)",fontSize:12,fontWeight:600,cursor:"pointer",whiteSpace:"nowrap"}}>
            Terms & Conditions
          </button>
        </div>
      </div>

      {termsOpen && <TermsModal onClose={()=>setTermsOpen(false)}/>}
      {(()=>{ const ro=reopenMap(); const ds=Object.keys(ro); if(!ds.length) return null; const mins=Math.max(1,Math.ceil((Math.max(...ds.map(d=>ro[d]))-Date.now())/60000));
        return (
        <div data-pt="reopen-bar" style={{position:"fixed",top:8,left:"50%",transform:"translateX(-50%)",zIndex:9000,display:"flex",alignItems:"center",gap:12,padding:"7px 8px 7px 16px",borderRadius:8,background:"#FFFBEB",border:"1px solid #F59E0B",boxShadow:"0 6px 20px rgba(0,0,0,0.15)",fontSize:13,color:"#92400E",fontWeight:600}}>
          <span>Day reopened: {ds.map(d=>fmtDate(d)).join(", ")} · locks in {mins} min</span>
          <button type="button" data-pt="relock" onClick={()=>{ const r=dayRelock(); if(!r.ok) setLockIssues(r.issues); }} style={{height:28,padding:"0 14px",borderRadius:6,border:"none",background:"#B45309",color:"#fff",fontWeight:700,fontSize:13,cursor:"pointer"}}>Lock Day</button>
        </div>); })()}
      {lockIssues&&(
        <Modal title="Cannot lock the day yet" onClose={()=>setLockIssues(null)} width={460}>
          <div data-pt="relock-issues" style={{fontSize:13,color:"var(--as-text)",lineHeight:1.6,padding:"2px 4px 12px"}}>
            <div style={{marginBottom:8}}>Please fix the following before locking the day:</div>
            {lockIssues.map((x,i)=><div key={i}>• {x}</div>)}
          </div>
          <div style={{display:"flex",justifyContent:"flex-end"}}><Btn onClick={()=>setLockIssues(null)} variant="primary" size="md">Keep Editing</Btn></div>
        </Modal>)}
      {gearOpen&&GEAR_MAP[key]&&navAllowed("settings")&&(
        <Modal title={activeLabel+" Settings"} onClose={()=>closeGear(false)} width={1040}>
          {gearAsk&&(
            <div data-pt="gear-ask" style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,flexWrap:"wrap",padding:"8px 12px",marginBottom:10,background:C.amber[50],border:`1px solid ${C.amber[600]}`,borderRadius:8,fontSize:13,color:C.amber[700],fontWeight:600}}>
              <span>You have unsaved changes. Close without saving?</span>
              <span style={{display:"flex",gap:8}}>
                <button type="button" data-pt="gear-keep" onClick={()=>setGearAsk(false)} style={{height:30,padding:"0 12px",borderRadius:6,border:`1px solid ${C.slate[200]}`,background:"#fff",cursor:"pointer",fontWeight:600}}>Keep editing</button>
                <button type="button" data-pt="gear-discard" onClick={()=>closeGear(true)} style={{height:30,padding:"0 12px",borderRadius:6,border:"none",background:C.red[600],color:"#fff",cursor:"pointer",fontWeight:600}}>Close without saving</button>
              </span>
            </div>)}
          <SettingsModule embed={GEAR_MAP[key]} navigate={nav} onEmbedClose={()=>closeGear(false)} onDirty={d=>{ gearDirty.current=d; }}/>
          <div style={{marginTop:10,textAlign:"right"}}>
            <button type="button" data-pt="gear-all" onClick={()=>{ closeGear(true); nav("settings"); }} style={{border:"none",background:"transparent",color:C.indigo[600],fontSize:13,fontWeight:600,cursor:"pointer"}}>Open all settings</button>
          </div>
        </Modal>)}

      {/* EOD Modal — Close Day */}
      {eodModal&&eodSnapshot&&(()=>{
        const mustClose=eodIsPrevDay&&!dayIsClosed(eodSnapshot.date);
        const stats=[
          [eodIsPrevDay?"Cash at Day End":"Available Cash",`${eodSnapshot.availableCash<0?"-":""}${cur} ${fmtAmt(Math.abs(eodSnapshot.availableCash))}`,eodSnapshot.availableCash<0?"#E05252":"#1F2937"],
          [eodIsPrevDay?"Banks at Day End":"Cash in Banks",`${eodSnapshot.availableBank<0?"-":""}${cur} ${fmtAmt(Math.abs(eodSnapshot.availableBank))}`,eodSnapshot.availableBank<0?"#E05252":"#1F2937"],
          [eodIsPrevDay?"Expenses of the Day":"Today's Expenses",`${cur} ${fmtAmt(eodSnapshot.todayExpenses)}`,"#E05252"],
          [eodIsPrevDay?"Sales of the Day":"Today's Sales",`${cur} ${fmtAmt(eodSnapshot.todaySales)}`,"#00A09D"],
          [eodIsPrevDay?"Profit of the Day":"Today's Profit",`${eodSnapshot.todayProfit<0?"-":""}${cur} ${fmtAmt(Math.abs(eodSnapshot.todayProfit))}`,eodSnapshot.todayProfit<0?"#E05252":"#00A09D"],
        ];
        const doClose=()=>{ if(mustClose){
            if(!specOf(CUR_ID?curUser():null,"close_day")){ toastShow("eodwait","Waiting for admin: the Owner has not closed "+fmtDate(eodSnapshot.date)+" yet. Please ask the Owner to close the day.","warning"); return; }
            if(dayIsClosed(eodSnapshot.date)){ setEodModal(false); return; }
            const iss=dayClose(eodSnapshot.date); setEodIssues(iss); if(iss.length){ return; } } setEodModal(false); setEodIssues([]); };
        return (
        <div data-pt="eod" style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.45)",zIndex:9999,display:"flex",alignItems:"center",justifyContent:"center"}}
          onClick={()=>{ if(!mustClose&&!eodIssues.length) setEodModal(false); }}>
          <div onClick={e=>e.stopPropagation()} style={{background:"#fff",borderRadius:14,padding:"24px 28px",width:"min(860px,94vw)",boxShadow:"0 24px 64px rgba(0,0,0,0.2)"}}>
            <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,flexWrap:"wrap",marginBottom:16}}>
              <div>
                <div style={{fontSize:17,fontWeight:700,color:"var(--as-text)"}}>{eodIsPrevDay?"Previous Day Closing":"Daily Closing"} <span style={{fontWeight:500,color:"var(--as-text-2)",fontSize:13}}>· {fmtDate(eodSnapshot.date)}</span></div>
                {mustClose&&<div style={{fontSize:13,color:"var(--as-text-2)",marginTop:3}}>Review the figures and close the day. A closed day is locked and can only be reopened by the Owner.</div>}
              </div>
              {eodIsPrevDay&&<span style={{padding:"3px 10px",borderRadius:999,background:dayIsClosed(eodSnapshot.date)?"#DCFCE7":"#FEF3C7",color:dayIsClosed(eodSnapshot.date)?"#166534":"#92400E",fontSize:12.5,fontWeight:600}}>{dayIsClosed(eodSnapshot.date)?"Day closed":"Figures of "+fmtDate(eodSnapshot.date)+" only"}</span>}
            </div>
            <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(140px,1fr))",gap:10}}>
              {stats.map(([k,v,c])=>(
                <div key={k} style={{border:"1px solid var(--as-border)",borderRadius:8,padding:"12px 14px",background:"#F9FAFB"}}>
                  <div style={{fontSize:13,color:"var(--as-text-2)"}}>{k}</div>
                  <div style={{fontSize:16.5,fontWeight:700,color:c,fontFamily:"'Inter',system-ui,sans-serif",marginTop:4,whiteSpace:"nowrap"}}>{v}</div>
                </div>))}
            </div>
            {eodIssues.length>0&&(
              <div data-pt="eod-issues" style={{marginTop:14,padding:"10px 14px",borderRadius:8,background:"#FFFBEB",border:"1px solid #FCD34D",fontSize:13,color:"#92400E"}}>
                <div style={{fontWeight:700,marginBottom:4}}>The day is closed, but these items need attention:</div>
                {eodIssues.map((x,i)=><div key={i}>• {x}</div>)}
              </div>)}
            <div style={{display:"flex",justifyContent:"flex-end",marginTop:18,gap:8}}>
              {mustClose&&CUR_ID&&!specOf(curUser(),"close_day")&&(
                <button type="button" data-pt="eod-signout" onClick={()=>{localStorage.removeItem("as_con");localStorage.removeItem("as_key");window.location.reload();}}
                  style={{height:38,padding:"0 22px",borderRadius:8,border:"1px solid var(--as-border)",cursor:"pointer",background:"#fff",color:"var(--as-text-2)",fontSize:14,fontWeight:600}}>
                  Sign Out
                </button>)}
              <button type="button" data-pt={mustClose?"eod-closeday":"eod-close"} onClick={eodIssues.length?()=>{setEodModal(false);setEodIssues([]);}:doClose}
                style={{height:38,padding:"0 26px",borderRadius:8,border:"none",cursor:"pointer",background:"#1769e0",color:"#fff",fontSize:14,fontWeight:600}}>
                {eodIssues.length?"OK":mustClose?"Close Day":"Close"}
              </button>
            </div>
          </div>
        </div>);
      })()}

      {/* Logout Modal */}
      {pwMod&&<ChangePasswordModal onClose={()=>setPwMod(false)}/>}
      {logoutMod&&(
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.4)",zIndex:9999,
          display:"flex",alignItems:"center",justifyContent:"center"}}>
          <div style={{background:"#fff",borderRadius:14,padding:"28px 32px",width:310,
            boxShadow:"0 24px 64px rgba(0,0,0,0.18)"}}>
            <div style={{textAlign:"center",fontSize:26,marginBottom:12}}>⏻</div>
            <div style={{textAlign:"center",fontSize:14,fontWeight:700,color:"var(--as-text)",marginBottom:8}}>Sign Out</div>
            <div style={{textAlign:"center",fontSize:13,color:"var(--as-text-2)",marginBottom:20}}>Are you sure?</div>
            <div style={{display:"flex",gap:10}}>
              <Btn onClick={()=>setLogout(false)} variant="ghost" size="md" style={{flex:1}}>Cancel</Btn>
              <Btn onClick={()=>{localStorage.removeItem("as_con");localStorage.removeItem("as_key");if(CLOUD){ cloudLogout().finally(()=>window.location.reload()); } else window.location.reload();}}
                variant="primary" size="md" style={{flex:1}}>Sign Out</Btn>
            </div>
          </div>
        </div>
      )}

      {notice&&(
        <Modal title={notice.title||"Not allowed"} onClose={()=>setNotice(null)} width={420}>
          <div style={{padding:"4px 4px 14px",fontSize:13,color:"var(--as-text)",lineHeight:1.6}}>{notice.msg}</div>
          <div style={{display:"flex",justifyContent:"flex-end"}}><Btn onClick={()=>setNotice(null)} variant="primary" size="md">OK</Btn></div>
        </Modal>
      )}

      {/* Toast */}
      {toast&&(
        <div style={{position:"fixed",bottom:24,right:24,zIndex:9999,background:C.green[600],
          color:"#fff",borderRadius:8,padding:"11px 18px",display:"flex",alignItems:"center",
          gap:9,boxShadow:"0 8px 32px rgba(0,0,0,0.15)",fontSize:13,fontWeight:600}}>
          ✅ End of Day completed!
        </div>
      )}
    </div>
  );
}



// ══════════════════════════════════════════════════════════════
// STAFF MODULE (Owner only) + APPROVAL POPUP
// ══════════════════════════════════════════════════════════════
const _stInp={width:"100%",height:34,border:"1px solid var(--as-border)",borderRadius:6,padding:"0 10px",fontSize:13,marginBottom:8,boxSizing:"border-box",background:"#fff"};

const _stBtn=(bg,fg,x)=>({height:34,borderRadius:6,border:bg==="#fff"?"1px solid var(--as-border)":"none",background:bg,color:fg,cursor:"pointer",fontSize:13,fontWeight:600,padding:"0 14px",...(x||{})});


export function ApprovalHost(){
  const [req,setReq]=useState(null); const [code,setCode]=useState(""); const [err,setErr]=useState("");
  useEffect(()=>{ const h=e=>{ setReq(prev=>{ if(prev&&prev.done) prev.done(false); return e.detail; }); setCode(""); setErr(""); };
    window.addEventListener("as-approval",h); return ()=>window.removeEventListener("as-approval",h); },[]);
  if(!req) return null;
  const close=ok=>{ const r=req; setReq(null); r.done&&r.done(ok); };
  const submit=()=>{ const r=approvalCheck(code); if(!r.ok){ setErr(r.error); setCode(""); return; } close(true); };
  return (
    <Modal title="Approval required" onClose={()=>close(false)} width={400}>
      <div data-pt="appr-modal" onKeyDown={e=>{ if(e.key==="Enter") submit(); }}>
        <div style={{fontSize:13,color:"var(--as-text-2)",lineHeight:1.55,marginBottom:12}}>
          The Owner's approval is needed{req.reason?<> for <b>{req.reason}</b></>:null}. Enter the Approval PIN (or the Owner password).
        </div>
        <input data-pt="appr-code" type="password" autoFocus value={code} onChange={e=>setCode(e.target.value)} placeholder="Approval PIN" autoComplete="off" style={_stInp}/>
        {err&&<div data-pt="appr-err" style={{fontSize:13,color:C.red[600],marginBottom:8}}>{err}</div>}
        <div style={{display:"flex",gap:8}}>
          <button type="button" onClick={()=>close(false)} style={_stBtn("#fff","#374151",{flex:1})}>Cancel</button>
          <button type="button" data-pt="appr-go" onClick={submit} style={_stBtn("#1769e0","#fff",{flex:1.6})}>Approve</button>
        </div>
      </div>
    </Modal>);
}


function DeniedPage(){
  return <div data-pt="denied" style={{padding:60,textAlign:"center",color:"var(--as-text-2)"}}>
    <LockKeyhole size={34} style={{marginBottom:10}}/>
    <div style={{fontSize:18,fontWeight:700,color:"var(--as-text)",marginBottom:6}}>Not available for your account</div>
    <div style={{fontSize:13}}>The Owner has not given your account access to this page.</div></div>;
}


function ApprovalPinModal({onClose,onDone}){
  const [pin,setPin]=useState(""); const [pin2,setPin2]=useState(""); const [err,setErr]=useState("");
  const go=()=>{
    const pi=pinIssue(pin); if(pi){ setErr(pi); return; }
    if(pin!==pin2){ setErr("The PIN and its confirmation do not match."); return; }
    DB.setObj("security",{...DB.getObj("security"),approvalPin:pinSet(pin)}); staffLog("pin_set","Approval PIN changed"); onDone();
  };
  return (
    <Modal title="Approval PIN" onClose={onClose} width={400}>
      <div data-pt="pin-modal">
        <div style={{fontSize:13,color:"var(--as-text-2)",lineHeight:1.55,marginBottom:12}}>This PIN lets you (or an approver) allow an employee to edit or cancel an entry. Keep it private. 4 to 8 digits.</div>
        <input data-pt="pin-new" type="password" inputMode="numeric" value={pin} onChange={e=>setPin(e.target.value)} placeholder="New PIN" style={_stInp}/>
        <input data-pt="pin-new2" type="password" inputMode="numeric" value={pin2} onChange={e=>setPin2(e.target.value)} placeholder="Confirm PIN" style={_stInp}/>
        {err&&<div data-pt="pin-err" style={{fontSize:13,color:C.red[600],marginBottom:8}}>{err}</div>}
        <div style={{display:"flex",gap:8}}>
          <button type="button" onClick={onClose} style={_stBtn("#fff","#374151",{flex:1})}>Cancel</button>
          <button type="button" data-pt="pin-go" onClick={go} style={_stBtn("#1769e0","#fff",{flex:1.6})}>Save PIN</button>
        </div>
      </div>
    </Modal>);
}



// ══════════════════════════════════════════════════════════════
// STAFF HR: attendance, advances, salary, statement + SHIFTS + IDLE LOCK
// ══════════════════════════════════════════════════════════════
const _hrCur=()=>DB.getObj("company").currency ?? "Rs.";

const _hrMoney=v=>`${_hrCur()} ${fmtAmt(v)}`;

const _hrTh={textAlign:"left",fontSize:12.5,fontWeight:700,color:"var(--as-text-2)",textTransform:"uppercase",letterSpacing:.4,padding:"8px 10px",borderBottom:"1px solid var(--as-border)",whiteSpace:"nowrap"};

const _hrTd={padding:"8px 10px",fontSize:13,borderBottom:"1px solid #F3F4F6",color:"var(--as-text)"};

const _hrCard={background:"#fff",border:"1px solid var(--as-border)",borderRadius:8,padding:14,marginBottom:14};

const activeStaff=()=>staffList().filter(u=>u.status==="active");

const monthNow=()=>todayS().slice(0,7);

const monthLabel=ym=>{ const [y,m]=ym.split("-").map(Number); return new Date(y,m-1,1).toLocaleString("en-US",{month:"long",year:"numeric"}); };

function BankMethod({method,setMethod,bankId,setBankId,dp}){
  const banks=(DB.get("banks")||[]).filter(b=>b.status!=="inactive");
  return (<div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>
    <select data-pt={dp+"-method"} value={method} onChange={e=>setMethod(e.target.value)} style={{..._stInp,width:120,marginBottom:0}}><option value="cash">Cash</option><option value="bank">Bank</option></select>
    {method==="bank"&&<select data-pt={dp+"-bank"} value={bankId} onChange={e=>setBankId(e.target.value)} style={{..._stInp,width:170,marginBottom:0}}><option value="">Select bank</option>{banks.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select>}
  </div>);
}

function StaffAttendance({refresh}){
  const [date,setDate]=useState(todayS()); const [ym,setYm]=useState(monthNow());
  const L=activeStaff(); const att=DB.get("staff_attendance")||[];
  const cur=(id)=>{ const a=att.find(x=>x.empId===id&&x.date===date); return a?a.status:""; };
  const set=(id,s)=>{ attSet(id,date,cur(id)===s?"":s); refresh(); };
  const markAll=()=>{ L.forEach(u=>{ if(!cur(u.id)&&(!u.joinDate||date>=u.joinDate)) attSet(u.id,date,"P"); }); refresh(); };
  const colr={P:"#16A34A",A:"#DC2626",L:"#D97706",H:"#7C3AED"};
  return (<div data-pt="att-tab">
    <div style={_hrCard}>
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:10,flexWrap:"wrap"}}>
        <b style={{color:"var(--as-text)"}}>Mark attendance for</b>
        <input data-pt="att-date" type="date" max={todayS()} value={date} onChange={e=>setDate(e.target.value||todayS())} style={{..._stInp,width:160,marginBottom:0}}/>
        <button type="button" data-pt="att-all" onClick={markAll} style={_stBtn("#fff","#374151")}>Mark all unmarked Present</button></div>
      <table style={{width:"100%",borderCollapse:"collapse"}}><thead><tr><th style={_hrTh}>Employee</th><th style={_hrTh}>Role</th><th style={{..._hrTh,textAlign:"center"}}>Attendance</th></tr></thead>
        <tbody>{L.length===0&&<tr><td colSpan={3} style={{..._hrTd,textAlign:"center",color:"var(--as-text-3)"}}>No active employees.</td></tr>}
          {L.map(u=><tr key={u.id}><td style={_hrTd}><b>{u.name}</b></td><td style={_hrTd}>{ROLE_DEFS[u.role]?ROLE_DEFS[u.role].label:u.role}</td>
            <td style={{..._hrTd,textAlign:"center"}}>{["P","A","L","H"].map(s=>{ const on=cur(u.id)===s; return <button key={s} type="button" data-pt={`att-${u.username}-${s}`} onClick={()=>set(u.id,s)}
              style={{height:30,minWidth:84,margin:"0 3px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,border:`1px solid ${on?colr[s]:"#E5E7EB"}`,background:on?colr[s]:"#fff",color:on?"#fff":C.slate[600]}}>{ATT_LABEL[s]}</button>; })}</td></tr>)}</tbody></table>
    </div>
    <div style={_hrCard}>
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:10}}><b style={{color:"var(--as-text)"}}>Month summary</b>
        <input data-pt="att-month" type="month" max={monthNow()} value={ym} onChange={e=>setYm(e.target.value||monthNow())} style={{..._stInp,width:170,marginBottom:0}}/></div>
      <table style={{width:"100%",borderCollapse:"collapse"}}><thead><tr><th style={_hrTh}>Employee</th>{["Present","Absent","Leave","Half day","Unmarked"].map(h=><th key={h} style={{..._hrTh,textAlign:"center"}}>{h}</th>)}</tr></thead>
        <tbody>{L.map(u=>{ const c=attMonth(u,ym); return <tr key={u.id} data-pt={"att-sum-"+u.username}><td style={_hrTd}><b>{u.name}</b></td>{[c.P,c.A,c.L,c.H,c.U].map((v,i)=><td key={i} style={{..._hrTd,textAlign:"center"}}>{v}</td>)}</tr>; })}</tbody></table>
      <div style={{fontSize:12.5,color:"var(--as-text-2)",marginTop:8}}>Unmarked days are counted as {staffOpts().unmarked==="present"?"Present":"Absent"} in the salary (Settings, Staff and HR).</div>
    </div></div>);
}

function StaffAdvances({refresh}){
  const L=activeStaff(); const [emp,setEmp]=useState(""); const [amt,setAmt]=useState(""); const [method,setMethod]=useState("cash"); const [bankId,setBankId]=useState(""); const [note,setNote]=useState("");
  const [err,setErr]=useState(""); const [cancelFor,setCancelFor]=useState(null);
  const give=()=>{ const e=advanceGive({empId:emp,amount:parseFloat(amt),method,bankId,note}); if(e){ setErr(e); return; } setErr(""); setAmt(""); setNote(""); playConfirmSound(); refresh(); };
  const all=[...(DB.get("staff_advances")||[])].sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)));
  return (<div data-pt="adv-tab">
    <div style={_hrCard}>
      <b style={{color:"var(--as-text)"}}>Give an advance</b>
      <div style={{fontSize:13,color:"var(--as-text-2)",margin:"2px 0 10px"}}>The money goes out of Cash or the bank today and is recorded in Expenses as "Salary Advance". It is recovered from a later salary.</div>
      <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
        <select data-pt="adv-emp" value={emp} onChange={e=>setEmp(e.target.value)} style={{..._stInp,width:200,marginBottom:0}}><option value="">Select employee</option>{L.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select>
        <input data-pt="adv-amt" type="number" min={0} value={amt} onChange={e=>setAmt(e.target.value)} placeholder="Amount" style={{..._stInp,width:130,marginBottom:0}}/>
        <BankMethod method={method} setMethod={setMethod} bankId={bankId} setBankId={setBankId} dp="adv"/>
        <input data-pt="adv-note" value={note} onChange={e=>setNote(e.target.value)} placeholder="Note (optional)" style={{..._stInp,width:200,marginBottom:0}}/>
        <button type="button" data-pt="adv-go" onClick={give} style={_stBtn("#1769e0","#fff")}>Give Advance</button></div>
      {emp&&<div data-pt="adv-due" style={{fontSize:13,color:"var(--as-text-2)",marginTop:8}}>Outstanding advance of this employee: <b>{_hrMoney(advOutstanding(emp))}</b></div>}
      {err&&<div data-pt="adv-err" style={{fontSize:13,color:C.red[600],marginTop:8}}>{err}</div>}
    </div>
    <div style={_hrCard}>
      <table style={{width:"100%",borderCollapse:"collapse"}}><thead><tr><th style={_hrTh}>Date</th><th style={_hrTh}>No</th><th style={_hrTh}>Employee</th><th style={{..._hrTh,textAlign:"right"}}>Amount</th><th style={_hrTh}>Paid from</th><th style={_hrTh}>Note</th><th style={_hrTh}>Status</th><th style={_hrTh}></th></tr></thead>
        <tbody>{all.length===0&&<tr><td colSpan={8} style={{..._hrTd,textAlign:"center",color:"var(--as-text-3)",padding:24}}>No advances yet.</td></tr>}
          {all.map(a=><tr key={a.id} data-pt={"adv-row-"+a.no} style={{opacity:a.cancelled?.55:1}}>
            <td style={_hrTd}>{fmtDate(a.date)}</td><td style={_hrTd}>{a.no}</td><td style={_hrTd}><b>{a.empName}</b></td><td style={{..._hrTd,textAlign:"right"}}>{_hrMoney(a.amount)}</td>
            <td style={_hrTd}>{a.method==="bank"?(a.bankName||"Bank"):"Cash"}</td><td style={_hrTd}>{a.note||"—"}</td>
            <td style={_hrTd}>{a.cancelled?<span title={a.cancelReason} style={{color:C.red[600],fontWeight:600}}>Cancelled</span>:<span style={{color:C.green[700],fontWeight:600}}>Given</span>}</td>
            <td style={{..._hrTd,textAlign:"right"}}>{!a.cancelled&&!cancelDayMsg(a.date)&&<button type="button" data-pt={"adv-cancel-"+a.no} onClick={()=>setCancelFor(a)} style={_stBtn("#fff","#B91C1C",{height:28})}>Cancel</button>}</td></tr>)}</tbody></table>
    </div>
    {cancelFor&&<CancelEntryModal title={`Cancel ${cancelFor.no}`} desc="The money returns to Cash or the bank and the advance is removed from the employee's balance. Same day only." confirmLabel="Cancel Advance" onClose={()=>setCancelFor(null)} onSubmit={r=>advanceCancel(cancelFor.id,r)} onDone={()=>{ setCancelFor(null); refresh(); }}/>}
  </div>);
}

function SalaryPayModal({emp,ym,vals,onClose,onDone}){
  const [method,setMethod]=useState("cash"); const [bankId,setBankId]=useState(""); const [note,setNote]=useState(""); const [err,setErr]=useState("");
  const sc=salaryCalc(emp,ym); const net=r2(sc.gross+vals.bonus-vals.otherDed-vals.advRec);
  const go=()=>{ const e=salaryPay({empId:emp.id,ym,bonus:vals.bonus,otherDed:vals.otherDed,advRec:vals.advRec,method,bankId,note}); if(e){ setErr(e); return; } playConfirmSound(); onDone(); };
  return (<Modal title={`Pay salary: ${emp.name}`} onClose={onClose} width={460}>
    <div data-pt="sal-modal">
      <div style={{fontSize:13,color:"var(--as-text)",lineHeight:1.9,marginBottom:10}}>
        {monthLabel(ym)}<br/>Earned salary: <b>{_hrMoney(sc.gross)}</b><br/>Bonus: {_hrMoney(vals.bonus)} &nbsp; Deduction: {_hrMoney(vals.otherDed)}<br/>Advance recovered: {_hrMoney(vals.advRec)}<br/>
        <span style={{fontSize:16}}>Pay now: <b data-pt="sal-net">{_hrMoney(net)}</b></span></div>
      {net>0&&<BankMethod method={method} setMethod={setMethod} bankId={bankId} setBankId={setBankId} dp="sal"/>}
      <input data-pt="sal-note" value={note} onChange={e=>setNote(e.target.value)} placeholder="Note (optional)" style={{..._stInp,marginTop:10}}/>
      {err&&<div data-pt="sal-err" style={{fontSize:13,color:C.red[600],marginBottom:8}}>{err}</div>}
      <div style={{display:"flex",gap:8}}><button type="button" onClick={onClose} style={_stBtn("#fff","#374151",{flex:1})}>Cancel</button>
        <button type="button" data-pt="sal-go" onClick={go} style={_stBtn("#1769e0","#fff",{flex:1.6})}>Pay Salary</button></div>
    </div></Modal>);
}

function StaffSalary({refresh}){
  const [ym,setYm]=useState(monthNow()); const [inp,setInp]=useState({}); const [pay,setPay]=useState(null); const [cancelFor,setCancelFor]=useState(null);
  const L=activeStaff();
  const val=(id,k)=>{ const v=inp[id]&&inp[id][k]; return v===undefined?"":v; };
  const setV=(id,k,v)=>setInp(p=>({...p,[id]:{...(p[id]||{}),[k]:v}}));
  const num=(id,k)=>Math.max(0,parseFloat(val(id,k))||0);
  const paid=id=>salList(id).find(s=>s.ym===ym);
  return (<div data-pt="sal-tab">
    <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:10}}><b style={{color:"var(--as-text)"}}>Salary month</b>
      <input data-pt="sal-month" type="month" max={monthNow()} value={ym} onChange={e=>setYm(e.target.value||monthNow())} style={{..._stInp,width:170,marginBottom:0}}/></div>
    <div style={_hrCard}><div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse"}}>
      <thead><tr><th style={_hrTh}>Employee</th><th style={_hrTh}>Salary</th><th style={{..._hrTh,textAlign:"center"}}>P / A / L / H / U</th><th style={{..._hrTh,textAlign:"right"}}>Earned</th><th style={{..._hrTh,textAlign:"right"}}>Advance due</th><th style={_hrTh}>Recover</th><th style={_hrTh}>Bonus</th><th style={_hrTh}>Deduction</th><th style={{..._hrTh,textAlign:"right"}}>Net</th><th style={_hrTh}></th></tr></thead>
      <tbody>{L.length===0&&<tr><td colSpan={10} style={{..._hrTd,textAlign:"center",color:"var(--as-text-3)",padding:24}}>No active employees.</td></tr>}
        {L.map(u=>{ const sc=salaryCalc(u,ym); const ps=paid(u.id); const out=advOutstanding(u.id);
          const ar=Math.min(num(u.id,"adv"),out), b=num(u.id,"bonus"), od=num(u.id,"ded"); const net=r2(sc.gross+b-od-ar);
          return <tr key={u.id} data-pt={"sal-row-"+u.username}>
            <td style={_hrTd}><b>{u.name}</b></td>
            <td style={_hrTd}>{Number(u.salary)>0?`${_hrMoney(u.salary)} ${u.salaryType==="daily"?"/ day":"/ month"}`:<span style={{color:C.red[600]}}>Not set</span>}</td>
            <td style={{..._hrTd,textAlign:"center",whiteSpace:"nowrap"}}>{sc.c.P} / {sc.c.A} / {sc.c.L} / {sc.c.H} / {sc.c.U}</td>
            <td style={{..._hrTd,textAlign:"right"}} data-pt={"sal-earned-"+u.username}>{_hrMoney(sc.gross)}</td>
            <td style={{..._hrTd,textAlign:"right"}} data-pt={"sal-due-"+u.username}>{_hrMoney(out)}</td>
            {ps?<td colSpan={3} style={{..._hrTd,textAlign:"center",color:"var(--as-text-2)"}}>Paid {fmtDate(ps.date)} ({ps.no}): recovered {_hrMoney(ps.advRec)}, bonus {_hrMoney(ps.bonus)}, deduction {_hrMoney(ps.otherDed)}</td>
            :[["adv",out>0],["bonus",true],["ded",true]].map(([k,en])=><td key={k} style={_hrTd}><input data-pt={`sal-${k}-${u.username}`} type="number" min={0} disabled={!en} value={val(u.id,k)} onChange={e=>setV(u.id,k,e.target.value)} style={{..._stInp,width:90,height:30,marginBottom:0}}/></td>)}
            <td style={{..._hrTd,textAlign:"right",fontWeight:700}} data-pt={"sal-net-"+u.username}>{_hrMoney(ps?ps.net:net)}</td>
            <td style={{..._hrTd,textAlign:"right",whiteSpace:"nowrap"}}>{ps?(!cancelDayMsg(ps.date)&&<button type="button" data-pt={"sal-cancel-"+u.username} onClick={()=>setCancelFor(ps)} style={_stBtn("#fff","#B91C1C",{height:28})}>Cancel</button>)
              :<button type="button" data-pt={"sal-pay-"+u.username} onClick={()=>setPay({emp:u,vals:{bonus:b,otherDed:od,advRec:ar}})} style={_stBtn("#1769e0","#fff",{height:28})}>Pay</button>}</td></tr>; })}</tbody></table></div>
      <div style={{fontSize:12.5,color:"var(--as-text-2)",marginTop:8}}>Monthly salary is reduced for Absent and Half days; daily-wage salary is paid for the days worked. Paid salary appears in Expenses as "Salary" and in Profit & Loss.</div></div>
    {pay&&<SalaryPayModal emp={pay.emp} ym={ym} vals={pay.vals} onClose={()=>setPay(null)} onDone={()=>{ setPay(null); setInp(p=>({...p,[pay.emp.id]:{}})); refresh(); }}/>}
    {cancelFor&&<CancelEntryModal title={`Cancel ${cancelFor.no}`} desc="The salary payment is reversed in Cash/bank and Expenses, and any advance recovered comes back. Same day only." confirmLabel="Cancel Salary" onClose={()=>setCancelFor(null)} onSubmit={r=>salaryCancel(cancelFor.id,r)} onDone={()=>{ setCancelFor(null); refresh(); }}/>}
  </div>);
}

function StaffStatement(){
  const [emp,setEmp]=useState(""); const L=staffList(); const u=L.find(x=>x.id===emp);
  const rows=u?staffLedger(u.id):[]; const live=rows.filter(r=>!r.cancelled);
  const earned=r2(live.reduce((s,r)=>s+(r.earned||0),0)), advGiven=r2(live.filter(r=>r.type==="Advance given").reduce((s,r)=>s+r.paid,0)), salPaid=r2(live.filter(r=>r.type!=="Advance given").reduce((s,r)=>s+r.paid,0));
  const out=u?advOutstanding(u.id):0;
  const print=()=>{ if(!u) return; const cur=_hrCur();
    openPrintWindow(buildReportHTML({title:`Employee Statement: ${u.name}`,subLines:[`Role: ${ROLE_DEFS[u.role]?ROLE_DEFS[u.role].label:u.role}`,`Salary: ${cur} ${fmtAmt(u.salary||0)} ${u.salaryType==="daily"?"per day":"per month"}`],fromDate:"",toDate:"",
      columns:[{label:"Date"},{label:"Ref No."},{label:"Type"},{label:"Details"},{label:"Earned",align:"right"},{label:"Paid",align:"right"},{label:"Advance balance",align:"right"}],
      rows:rows.map(r=>[fmtDate(r.date),r.no,r.type+(r.cancelled?" (cancelled)":""),r.note||"—",r.earned!=null?`${cur} ${fmtAmt(r.earned)}`:"—",`${cur} ${fmtAmt(r.paid)}`,`${cur} ${fmtAmt(r.bal)}`]),
      totalRow:[{t:"Total",b:true,span:4,al:"right"},{t:`${cur} ${fmtAmt(earned)}`,b:true},{t:`${cur} ${fmtAmt(advGiven+salPaid)}`,b:true},{t:`${cur} ${fmtAmt(out)}`,b:true}]}),"a4"); };
  const kpi=(l,v,id)=><div style={{flex:"1 1 160px",background:"#F9FAFB",border:"1px solid var(--as-border)",borderRadius:8,padding:"10px 12px"}}><div style={{fontSize:12.5,color:"var(--as-text-2)"}}>{l}</div><div data-pt={id} style={{fontSize:18,fontWeight:700,color:"var(--as-text)"}}>{_hrMoney(v)}</div></div>;
  return (<div data-pt="stm-tab"><div style={_hrCard}>
    <div style={{display:"flex",gap:10,alignItems:"center",marginBottom:12}}>
      <select data-pt="stm-emp" value={emp} onChange={e=>setEmp(e.target.value)} style={{..._stInp,width:240,marginBottom:0}}><option value="">Select employee</option>{L.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select>
      {u&&<button type="button" data-pt="stm-print" onClick={print} style={_stBtn("#fff","#374151")}>Print</button>}</div>
    {u&&<><div style={{display:"flex",gap:10,flexWrap:"wrap",marginBottom:12}}>{kpi("Salary earned",earned,"stm-earned")}{kpi("Advances given",advGiven,"stm-adv")}{kpi("Salary paid in cash/bank",salPaid,"stm-paid")}{kpi("Advance outstanding",out,"stm-out")}</div>
      <table style={{width:"100%",borderCollapse:"collapse"}}><thead><tr><th style={_hrTh}>Date</th><th style={_hrTh}>Ref No.</th><th style={_hrTh}>Type</th><th style={_hrTh}>Details</th><th style={{..._hrTh,textAlign:"right"}}>Earned</th><th style={{..._hrTh,textAlign:"right"}}>Paid</th><th style={{..._hrTh,textAlign:"right"}}>Advance balance</th></tr></thead>
        <tbody>{rows.length===0&&<tr><td colSpan={7} style={{..._hrTd,textAlign:"center",color:"var(--as-text-3)",padding:24}}>No entries yet.</td></tr>}
          {rows.map((r,i)=><tr key={i} style={{opacity:r.cancelled?.5:1,textDecoration:r.cancelled?"line-through":"none"}}><td style={_hrTd}>{fmtDate(r.date)}</td><td style={_hrTd}>{r.no}</td><td style={_hrTd}>{r.type}</td><td style={_hrTd}>{r.note||"—"}</td>
            <td style={{..._hrTd,textAlign:"right"}}>{r.earned!=null?_hrMoney(r.earned):"—"}</td><td style={{..._hrTd,textAlign:"right"}}>{_hrMoney(r.paid)}</td><td style={{..._hrTd,textAlign:"right"}}>{_hrMoney(r.bal)}</td></tr>)}</tbody></table></>}
  </div></div>);
}


// ── Shifts ──
function shiftCash(s){
  const from=s.openedAt, to=s.closedAt||new Date().toISOString();
  return r2((DB.get("cashbook")||[]).filter(e=>e.createdAt&&e.createdAt>=from&&e.createdAt<=to).reduce((t,e)=>t+(e.type==="in"?e.amount:-e.amount),0));
}

function shiftOpen(empId,empName,opening){
  if(openShift(empId)) return "A shift is already open.";
  const o=r2(opening); if(o<0||isNaN(o)) return "Enter the opening cash.";
  const L=DB.get("staff_shifts")||[];
  DB.set("staff_shifts",[...L,{id:genId(),no:staffNextNo("staff_shifts","SH-"),empId,empName,openedAt:new Date().toISOString(),openDate:todayS(),openingCash:o,status:"open"}]);
  return "";
}

function shiftClose(id,counted,note){
  const s=(DB.get("staff_shifts")||[]).find(x=>x.id===id); if(!s||s.status!=="open") return "This shift is not open.";
  const c=parseFloat(counted); if(isNaN(c)||c<0) return "Enter the counted cash.";
  const closedAt=new Date().toISOString(); const expected=r2(s.openingCash+shiftCash({...s,closedAt}));
  DB.set("staff_shifts",(DB.get("staff_shifts")||[]).map(x=>x.id===id?{...x,status:"closed",closedAt,closedDate:todayS(),counted:r2(c),expected,diff:r2(c-expected),note:(note||"").trim()}:x));
  return "";
}

export function ShiftsModule(){
  const [,force]=useState(0); const refresh=()=>force(x=>x+1); const u=curUser(); const owner=!u;
  const me=owner?"owner":u.id, meName=owner?"Owner":u.name;
  const mine=openShift(me); const [open,setOpen]=useState(""); const [counted,setCounted]=useState(""); const [note,setNote]=useState(""); const [err,setErr]=useState("");
  const [closeFor,setCloseFor]=useState(null); const [cc,setCc]=useState(""); const [cn,setCn]=useState(""); const [cerr,setCerr]=useState("");
  const canAdd=owner||permOf(u,"shifts","add")===true;
  const all=[...(DB.get("staff_shifts")||[])].filter(s=>owner||s.empId===me).sort((a,b)=>String(b.openedAt).localeCompare(String(a.openedAt)));
  const doOpen=()=>{ const e=shiftOpen(me,meName,parseFloat(open)); if(e){ setErr(e); return; } setErr(""); setOpen(""); playConfirmSound(); refresh(); };
  const doClose=()=>{ const e=shiftClose(mine.id,counted,note); if(e){ setErr(e); return; } setErr(""); setCounted(""); setNote(""); playConfirmSound(); refresh(); };
  const doCloseOther=()=>{ const e=shiftClose(closeFor.id,cc,cn); if(e){ setCerr(e); return; } setCloseFor(null); setCc(""); setCn(""); setCerr(""); refresh(); };
  const fmtT=t=>t?new Date(t).toLocaleString():"—";
  const expNow=mine?r2(mine.openingCash+shiftCash(mine)):0;
  const print=()=>{ const cur=_hrCur(); openPrintWindow(buildReportHTML({title:"Shifts",subLines:[],fromDate:"",toDate:"",
    columns:[{label:"No"},{label:"Employee"},{label:"Opened"},{label:"Closed"},{label:"Opening",align:"right"},{label:"Expected",align:"right"},{label:"Counted",align:"right"},{label:"Difference",align:"right"}],
    rows:all.map(s=>[s.no,s.empName,fmtT(s.openedAt),fmtT(s.closedAt),`${cur} ${fmtAmt(s.openingCash)}`,s.status==="closed"?`${cur} ${fmtAmt(s.expected)}`:"—",s.status==="closed"?`${cur} ${fmtAmt(s.counted)}`:"—",s.status==="closed"?rpMoney(s.diff,cur):"Open"])}),"a4"); };
  return (<div data-pt="shifts-module" style={{padding:20}}>
    <div style={{display:"flex",alignItems:"center",marginBottom:14}}><div style={{fontSize:20,fontWeight:700,color:"var(--as-text)",flex:1}}>Shifts</div>
      <button type="button" data-pt="shift-print" onClick={print} style={_stBtn("#fff","#374151")}>Print</button></div>
    <div style={_hrCard}>
      {mine?<div data-pt="shift-open-card">
        <div style={{fontSize:14,fontWeight:700,color:"var(--as-text)",marginBottom:4}}>Your shift {mine.no} is open</div>
        <div style={{fontSize:13,color:"var(--as-text-2)",lineHeight:1.8}}>Opened {fmtT(mine.openedAt)}<br/>Opening cash: {_hrMoney(mine.openingCash)}<br/>Cash expected in the drawer now: <b data-pt="shift-expected">{_hrMoney(expNow)}</b></div>
        {canAdd&&<div style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:10}}>
          <input data-pt="shift-counted" type="number" min={0} value={counted} onChange={e=>setCounted(e.target.value)} placeholder="Counted cash" style={{..._stInp,width:160,marginBottom:0}}/>
          <input data-pt="shift-note" value={note} onChange={e=>setNote(e.target.value)} placeholder="Note (optional)" style={{..._stInp,width:220,marginBottom:0}}/>
          <button type="button" data-pt="shift-close" onClick={doClose} style={_stBtn("#DC2626","#fff")}>Close Shift</button></div>}
      </div>:<div data-pt="shift-new-card">
        <div style={{fontSize:14,fontWeight:700,color:"var(--as-text)",marginBottom:4}}>No shift is open</div>
        {canAdd?<div style={{display:"flex",gap:8,alignItems:"center",marginTop:8}}>
          <input data-pt="shift-opening" type="number" min={0} value={open} onChange={e=>setOpen(e.target.value)} placeholder="Opening cash in drawer" style={{..._stInp,width:200,marginBottom:0}}/>
          <button type="button" data-pt="shift-start" onClick={doOpen} style={_stBtn("#1769e0","#fff")}>Open Shift</button></div>
        :<div style={{fontSize:13,color:"var(--as-text-2)"}}>You can only view shifts.</div>}
      </div>}
      {err&&<div data-pt="shift-err" style={{fontSize:13,color:C.red[600],marginTop:8}}>{err}</div>}
    </div>
    <div style={_hrCard}><table style={{width:"100%",borderCollapse:"collapse"}}><thead><tr><th style={_hrTh}>No</th><th style={_hrTh}>Employee</th><th style={_hrTh}>Opened</th><th style={_hrTh}>Closed</th><th style={{..._hrTh,textAlign:"right"}}>Opening</th><th style={{..._hrTh,textAlign:"right"}}>Expected</th><th style={{..._hrTh,textAlign:"right"}}>Counted</th><th style={{..._hrTh,textAlign:"right"}}>Difference</th><th style={_hrTh}></th></tr></thead>
      <tbody>{all.length===0&&<tr><td colSpan={9} style={{..._hrTd,textAlign:"center",color:"var(--as-text-3)",padding:24}}>No shifts yet.</td></tr>}
        {all.map(s=><tr key={s.id} data-pt={"shift-row-"+s.no}><td style={_hrTd}>{s.no}</td><td style={_hrTd}><b>{s.empName}</b></td><td style={_hrTd}>{fmtT(s.openedAt)}</td><td style={_hrTd}>{fmtT(s.closedAt)}</td>
          <td style={{..._hrTd,textAlign:"right"}}>{_hrMoney(s.openingCash)}</td>
          <td style={{..._hrTd,textAlign:"right"}}>{s.status==="closed"?_hrMoney(s.expected):"—"}</td><td style={{..._hrTd,textAlign:"right"}}>{s.status==="closed"?_hrMoney(s.counted):"—"}</td>
          <td style={{..._hrTd,textAlign:"right",fontWeight:700,color:s.status!=="closed"?C.slate[400]:s.diff<-0.004?C.red[600]:s.diff>0.004?C.amber[600]:C.green[700]}}>{s.status!=="closed"?"Open":s.diff<-0.004?`Short ${fmtAmt(-s.diff)}`:s.diff>0.004?`Over ${fmtAmt(s.diff)}`:"Matched"}</td>
          <td style={{..._hrTd,textAlign:"right"}}>{owner&&s.status==="open"&&s.empId!==me&&<button type="button" data-pt={"shift-force-"+s.no} onClick={()=>setCloseFor(s)} style={_stBtn("#fff","#B91C1C",{height:28})}>Close</button>}</td></tr>)}</tbody></table></div>
    {closeFor&&<Modal title={`Close shift ${closeFor.no}`} onClose={()=>setCloseFor(null)} width={420}><div data-pt="shift-force-modal">
      <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:10}}>Count the cash in {closeFor.empName}'s drawer and enter it. Expected: <b>{_hrMoney(r2(closeFor.openingCash+shiftCash(closeFor)))}</b></div>
      <input data-pt="shift-force-counted" type="number" min={0} value={cc} onChange={e=>setCc(e.target.value)} placeholder="Counted cash" style={_stInp}/>
      <input value={cn} onChange={e=>setCn(e.target.value)} placeholder="Note (optional)" style={_stInp}/>
      {cerr&&<div style={{fontSize:13,color:C.red[600],marginBottom:8}}>{cerr}</div>}
      <div style={{display:"flex",gap:8}}><button type="button" onClick={()=>setCloseFor(null)} style={_stBtn("#fff","#374151",{flex:1})}>Cancel</button><button type="button" data-pt="shift-force-go" onClick={doCloseOther} style={_stBtn("#DC2626","#fff",{flex:1.6})}>Close Shift</button></div></div></Modal>}
  </div>);
}


// ── Idle lock (Alt+K locks at once) ──
function ChangePasswordModal({onClose}){
  const [o,setO]=useState(""); const [n,setN]=useState(""); const [n2,setN2]=useState(""); const [err,setErr]=useState(""); const [done,setDone]=useState(false);
  const go=()=>{ const e=staffChangePassword(o,n,n2); if(e){ setErr(e); return; } setErr(""); setDone(true); toastShow("pw","Password changed.","success"); setTimeout(onClose,900); };
  const st=passwordStrength(n);
  return (
    <Modal title="Change Password" onClose={onClose} width={400}>
      <div data-pt="pw-modal" style={{padding:"4px 2px"}}>
        <div style={{marginBottom:10}}><Label>Old password</Label><Inp type="password" value={o} onChange={setO} placeholder="Old password"/></div>
        <div style={{marginBottom:10}}><Label>New password</Label><Inp type="password" value={n} onChange={setN} placeholder="At least 6 characters"/>
          {n&&<div style={{fontSize:12,color:"var(--as-text-3)",marginTop:3}}>Strength: {st.label}</div>}</div>
        <div style={{marginBottom:12}}><Label>Confirm new password</Label><Inp type="password" value={n2} onChange={setN2} placeholder="Type the new password again"/></div>
        <ErrBox msg={err}/>
        <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:6}}>
          <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
          <Btn onClick={go} disabled={done}>{done?"✓ Changed":"Change Password"}</Btn>
        </div>
      </div>
    </Modal>
  );
}


export function IdleLock(){
  const [locked,setLocked]=useState(false); const [pw,setPw]=useState(""); const [err,setErr]=useState(""); const last=useRef(Date.now());
  useEffect(()=>{
    const touch=()=>{ if(!lockedRef.current) last.current=Date.now(); };
    const evs=["mousemove","mousedown","keydown","touchstart","wheel"]; evs.forEach(e=>window.addEventListener(e,touch,true));
    const key=e=>{ if(e.altKey&&String(e.key).toLowerCase()==="k"){ e.preventDefault(); setLocked(true); } };
    window.addEventListener("keydown",key);
    const t=setInterval(()=>{ const o=staffOpts(); if(!o.idleLock||lockedRef.current) return; if(!CUR_ID&&!o.lockOwner) return;
      if(Date.now()-last.current>=Math.max(1,Number(o.idleMinutes)||5)*60000) setLocked(true); },5000);
    const now=()=>setLocked(true); window.addEventListener("as-lock-now",now);
    return ()=>{ evs.forEach(e=>window.removeEventListener(e,touch,true)); window.removeEventListener("keydown",key); window.removeEventListener("as-lock-now",now); clearInterval(t); };
  },[]);
  const lockedRef=useRef(false); lockedRef.current=locked;
  if(!locked) return null;
  const u=curUser();
  const go=()=>{ const ok=u?(!u.disabled&&authMatches(u,pw)):DB.verifyPassword(pw); if(!ok){ setErr("Incorrect password."); setPw(""); return; } last.current=Date.now(); setPw(""); setErr(""); setLocked(false); };
  return (<div data-pt="idle-lock" style={{position:"fixed",inset:0,zIndex:100000,background:"rgba(15,23,42,.94)",display:"flex",alignItems:"center",justifyContent:"center"}} onKeyDown={e=>{ if(e.key==="Enter") go(); e.stopPropagation(); }}>
    <div style={{background:"#fff",borderRadius:12,padding:26,width:340,textAlign:"center"}}>
      <LockKeyhole size={30} style={{color:"#1769e0",marginBottom:8}}/>
      <div style={{fontSize:18,fontWeight:700,color:"var(--as-text)"}}>Screen locked</div>
      <div style={{fontSize:13,color:"var(--as-text-2)",margin:"4px 0 14px"}}>{u?u.name:"Owner"}, enter your password to continue.</div>
      <input data-pt="idle-pw" type="password" autoFocus value={pw} onChange={e=>setPw(e.target.value)} placeholder="Password" style={_stInp}/>
      {err&&<div data-pt="idle-err" style={{fontSize:13,color:C.red[600],marginBottom:8}}>{err}</div>}
      <button type="button" data-pt="idle-go" onClick={go} style={_stBtn("#1769e0","#fff",{width:"100%"})}>Unlock</button>
    </div></div>);
}


function StaffEditor({id,onClose,onSaved}){
  const rec=id?staffList().find(x=>x.id===id):null;
  const [tab,setTab]=useState("details");
  const [f,setF]=useState(()=>rec?{name:rec.name,username:rec.username,role:rec.role,phone:rec.phone||"",notes:rec.notes||"",status:rec.status,approver:!!rec.approver,password:"",pin:"",joinDate:rec.joinDate||"",salaryType:rec.salaryType||"monthly",salary:rec.salary!=null?String(rec.salary):"",cnic:rec.cnic||"",address:rec.address||"",emName:rec.emName||"",emPhone:rec.emPhone||""}
    :{name:"",username:"",role:"cashier",phone:"",notes:"",status:"active",approver:false,password:"",pin:"",joinDate:todayS(),salaryType:"monthly",salary:"",cnic:"",address:"",emName:"",emPhone:""});
  const [eff,setEff]=useState(()=>rec?permEffective(rec):permEffective({role:"cashier",perms:{}}));
  const [err,setErr]=useState(""); const [busy,setBusy]=useState(false);
  const set=(k,v)=>setF(p=>({...p,[k]:v}));
  const setRole=r=>{ set("role",r); setEff(permEffective({role:r,perms:{}})); };
  const setCell=(fid,act,v)=>setEff(p=>({...p,[fid+"."+act]:v}));
  const validate=()=>{
    if(!f.name.trim()) return "Enter the employee name.";
    const un=normUser(f.username); if(!un) return "Enter a username.";
    if(CLOUD&&!rec&&!/^[a-z0-9][a-z0-9._-]{2,29}$/.test(un)) return "Username must be 3 to 30 characters: a-z, 0-9, dot, dash or underscore.";
    const a=DB.getObj("auth"); if(un===normUser(a.v===2?a.userKey:a.username)) return "This username belongs to the Owner. Choose another.";
    if(staffList().some(x=>x.userKey===un&&x.id!==id)) return "This username is already used by another employee.";
    if(!rec||f.password){ const pi=passwordIssue(f.password,un); if(pi) return pi; }
    if(f.pin){ const pi=pinIssue(f.pin); if(pi) return pi; }
    if(f.approver&&!f.pin&&!(rec&&rec.pin)) return "An approver needs their own PIN (4 to 8 digits).";
    return "";
  };
  const trySave=()=>{ const e=validate(); if(e){ setErr(e); return; } setErr(""); doSave(); };
  const cloudSave=async()=>{
    if(busy) return; setBusy(true);
    try{
      const un=normUser(f.username); const perms=permOverrides(f.role,eff); let mid=id;
      if(rec) await updateStaff(id,{name:f.name.trim(),role:f.role,perms,status:f.status,password:f.password});
      else mid=await createStaff({username:un,name:f.name.trim(),role:f.role,perms,password:f.password});
      const ex={phone:f.phone.trim(),notes:f.notes.trim(),approver:f.approver,joinDate:f.joinDate||"",salaryType:f.salaryType,salary:Math.max(0,parseFloat(f.salary)||0),cnic:f.cnic.trim(),address:f.address.trim(),emName:f.emName.trim(),emPhone:f.emPhone.trim()};
      DB.set("staff_users",staffList().map(x=>{ if(x.id!==mid) return x; const r={...x,...ex}; if(f.pin&&f.approver) r.pin=pinSet(f.pin); if(!f.approver) delete r.pin; return r; }));
      staffLog(rec?"staff_edit":"staff_add",`${f.name.trim()}: ${rec?"profile and permissions updated":"employee created"}`); onSaved(mid);
    }catch(e){ setErr(String(e&&e.message||e)); }
    finally{ setBusy(false); }
  };
  const doSave=()=>{
    if(CLOUD){ cloudSave(); return; }
    const un=normUser(f.username); const L=[...staffList()];
    const base={name:f.name.trim(),username:un,userKey:un,role:f.role,phone:f.phone.trim(),notes:f.notes.trim(),status:f.status,approver:f.approver,perms:permOverrides(f.role,eff),joinDate:f.joinDate||"",salaryType:f.salaryType,salary:Math.max(0,parseFloat(f.salary)||0),cnic:f.cnic.trim(),address:f.address.trim(),emName:f.emName.trim(),emPhone:f.emPhone.trim()};
    let r;
    if(rec){ r={...rec,...base}; if(f.password) Object.assign(r,makeAuth(un,f.password)); if(f.pin) r.pin=pinSet(f.pin); if(!f.approver) delete r.pin; L[L.findIndex(x=>x.id===id)]=r; staffLog("staff_edit",`${r.name}: profile and permissions saved`); }
    else { r={id:"E"+Date.now()+randHex(2),...base,...makeAuth(un,f.password),createdAt:new Date().toISOString()}; if(f.pin&&f.approver) r.pin=pinSet(f.pin); L.push(r); staffLog("staff_add",`${r.name} (${ROLE_DEFS[r.role]?ROLE_DEFS[r.role].label:r.role}) created`); }
    DB.set("staff_users",L); onSaved(r.id);
  };
  const th={fontSize:12,fontWeight:700,color:"var(--as-text-2)",textTransform:"uppercase",letterSpacing:.4,padding:"6px 8px",textAlign:"center"};
  const cellSel=(fid,act)=>{
    const L=Object.keys(PERM_ACT).find(k=>PERM_ACT[k]===act); if(PERM_FEAT[fid].acts.indexOf(L)<0) return <span style={{color:C.slate[300]}}>—</span>;
    const v=eff[fid+"."+act]; const d=permRoleDefault(f.role,fid,act); const diff=permNorm(act,v)!==d;
    const st={height:28,border:"1px solid "+(diff?"#F59E0B":"#E5E7EB"),borderRadius:6,background:diff?"#FFFBEB":"#fff",fontSize:13,padding:"0 4px"};
    if(act==="edit"||act==="cancel")
      return <select data-pt={`perm-${fid}-${act}`} value={v===true?"on":v==="pin"?"pin":"off"} title={diff?"Differs from the role default":""} onChange={e=>setCell(fid,act,e.target.value==="on"?true:e.target.value==="pin"?"pin":false)} style={st}>
        <option value="off">Off</option><option value="pin">PIN</option><option value="on">On</option></select>;
    return <input data-pt={`perm-${fid}-${act}`} type="checkbox" checked={!!v} title={diff?"Differs from the role default":""} onChange={e=>setCell(fid,act,e.target.checked)} style={{width:18,height:18,accentColor:diff?"#F59E0B":"#2563EB",cursor:"pointer"}}/>;
  };
  const log=(DB.get("staff_log")||[]).filter(x=>rec&&x.userId===rec.id).slice(-150).reverse();
  const tabBtn=(k,l)=><button type="button" data-pt={"tab-"+k} onClick={()=>setTab(k)} style={{height:32,padding:"0 14px",border:"none",borderBottom:tab===k?"2px solid #2563EB":"2px solid transparent",background:"transparent",color:tab===k?"#1D4ED8":C.slate[500],fontWeight:600,fontSize:13,cursor:"pointer"}}>{l}</button>;
  return (
    <Modal title={rec?`Employee: ${rec.name}`:"New Employee"} onClose={onClose} width={760}>
      <div data-pt="staff-editor">
        <div style={{display:"flex",gap:4,borderBottom:"1px solid var(--as-border)",marginBottom:12}}>{tabBtn("details","Details")}{tabBtn("perms","Permissions")}{rec&&tabBtn("log","Activity")}</div>
        {tab==="details"&&<div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"0 12px"}}>
            <div><Label>Name</Label><input data-pt="f-name" value={f.name} onChange={e=>set("name",e.target.value)} style={_stInp}/></div>
            <div><Label>{CLOUD?`Username (Login ID: ${normUser(f.username)||"username"}@${(DB.getObj("company")||{}).code||"company"})`:"Username"}</Label><input data-pt="f-user" value={f.username} onChange={e=>set("username",e.target.value)} autoComplete="off" style={_stInp}/></div>
            <div><Label>{rec?"New password (leave empty to keep)":"Password"}</Label><input data-pt="f-pass" type="password" value={f.password} onChange={e=>set("password",e.target.value)} autoComplete="new-password" style={_stInp}/></div>
            <div><Label>Role (sets the default options)</Label>
              <select data-pt="f-role" value={f.role} onChange={e=>setRole(e.target.value)} style={_stInp}>{Object.keys(ROLE_DEFS).map(k=><option key={k} value={k}>{ROLE_DEFS[k].label}</option>)}</select></div>
            <div><Label>Phone</Label><input data-pt="f-phone" value={f.phone} onChange={e=>set("phone",e.target.value)} style={_stInp}/></div>
            <div><Label>Status</Label><select data-pt="f-status" value={f.status} onChange={e=>set("status",e.target.value)} style={_stInp}><option value="active">Active</option><option value="disabled">Disabled</option></select></div>
          </div>
          <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:10}}>{ROLE_DEFS[f.role]&&ROLE_DEFS[f.role].desc} Changing the role resets the permission switches to that role's defaults.</div>
          <div style={{fontSize:12.5,fontWeight:700,color:"var(--as-text-2)",textTransform:"uppercase",letterSpacing:.4,margin:"4px 0 6px"}}>HR and salary</div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:"0 12px"}}>
            <div><Label>Joining date</Label><input data-pt="f-join" type="date" value={f.joinDate} onChange={e=>set("joinDate",e.target.value)} style={_stInp}/></div>
            <div><Label>Salary type</Label><select data-pt="f-saltype" value={f.salaryType} onChange={e=>set("salaryType",e.target.value)} style={_stInp}><option value="monthly">Monthly</option><option value="daily">Daily wage</option></select></div>
            <div><Label>{f.salaryType==="daily"?"Wage per day":"Monthly salary"}</Label><input data-pt="f-salary" type="number" min={0} value={f.salary} onChange={e=>set("salary",e.target.value)} style={_stInp}/></div>
            <div><Label>CNIC</Label><input data-pt="f-cnic" value={f.cnic} onChange={e=>set("cnic",e.target.value)} style={_stInp}/></div>
            <div><Label>Emergency contact</Label><input data-pt="f-emname" value={f.emName} onChange={e=>set("emName",e.target.value)} style={_stInp}/></div>
            <div><Label>Emergency phone</Label><input data-pt="f-emphone" value={f.emPhone} onChange={e=>set("emPhone",e.target.value)} style={_stInp}/></div>
          </div>
          <Label>Address</Label><input data-pt="f-address" value={f.address} onChange={e=>set("address",e.target.value)} style={_stInp}/>
          <Label>Notes</Label><input data-pt="f-notes" value={f.notes} onChange={e=>set("notes",e.target.value)} style={_stInp}/>
          <label style={{display:"flex",alignItems:"center",gap:8,fontSize:13,color:"var(--as-text)",margin:"4px 0 8px"}}>
            <input data-pt="f-approver" type="checkbox" checked={f.approver} onChange={e=>set("approver",e.target.checked)}/> Can approve other employees' Edit / Cancel with their own PIN</label>
          {f.approver&&<input data-pt="f-pin" type="password" inputMode="numeric" value={f.pin} onChange={e=>set("pin",e.target.value)} placeholder={rec&&rec.pin?"New PIN (leave empty to keep)":"Approver PIN (4 to 8 digits)"} style={_stInp}/>}
        </div>}
        {tab==="perms"&&<div>
          <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:8}}>
            <div style={{fontSize:13,color:"var(--as-text-2)",flex:1}}>View opens the page, Add creates entries. Edit and Cancel: <b>Off</b>, <b>PIN</b> (Approval PIN needed every time) or <b>On</b>. Highlighted switches differ from the role default. Settings, Staff, Reopen Day and Close Year are always Owner only.</div>
            <button type="button" data-pt="perm-reset" onClick={()=>setEff(permEffective({role:f.role,perms:{}}))} style={_stBtn("#fff","#374151")}>Reset to role default</button></div>
          <div style={{maxHeight:"46vh",overflowY:"auto",border:"1px solid var(--as-border)",borderRadius:8}}>
            <table style={{width:"100%",borderCollapse:"collapse"}}>
              <thead style={{position:"sticky",top:0,background:"#F9FAFB",zIndex:1}}><tr><th style={{...th,textAlign:"left"}}>Option</th><th style={th}>View</th><th style={th}>Add</th><th style={th}>Edit</th><th style={th}>Cancel</th></tr></thead>
              <tbody>{PERM_GROUPS.map(g=><Fragment key={g[0]}>
                <tr><td colSpan={5} style={{background:"#F3F4F6",fontSize:12.5,fontWeight:700,color:"var(--as-text-2)",padding:"5px 8px",textTransform:"uppercase",letterSpacing:.4}}>{g[0]}</td></tr>
                {g[1].map(ft=><tr key={ft[0]} style={{borderTop:"1px solid #F3F4F6"}}>
                  <td style={{padding:"5px 8px",fontSize:13,color:"var(--as-text)"}}>{ft[1]}</td>
                  {["view","add","edit","cancel"].map(a=><td key={a} style={{textAlign:"center",padding:"4px 6px"}}>{cellSel(ft[0],a)}</td>)}</tr>)}
              </Fragment>)}</tbody></table></div>
          <div style={{fontSize:12.5,fontWeight:700,color:"var(--as-text-2)",textTransform:"uppercase",letterSpacing:.4,margin:"12px 0 6px"}}>Special options</div>
          <div style={{border:"1px solid var(--as-border)",borderRadius:8}}>{PERM_SPECIALS.map(sp=>{ const v=eff["sp."+sp.id]; const diff=(sp.id==="disc_limit"?Number(v)||0:!!v)!==specDefault(f.role,sp.id);
            return <div key={sp.id} style={{display:"flex",alignItems:"center",gap:12,padding:"8px 10px",borderTop:"1px solid #F3F4F6",background:diff?"#FFFBEB":"#fff"}}>
              <div style={{flex:1}}><div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{sp.label}</div><div style={{fontSize:12.5,color:"var(--as-text-2)"}}>{sp.hint}</div></div>
              {sp.type==="bool"?<input data-pt={"perm-sp-"+sp.id} type="checkbox" checked={!!v} onChange={e=>setEff(p=>({...p,["sp."+sp.id]:e.target.checked}))} style={{width:18,height:18,cursor:"pointer"}}/>
              :<input data-pt={"perm-sp-"+sp.id} type="number" min={0} max={100} value={v} onChange={e=>setEff(p=>({...p,["sp."+sp.id]:Math.min(100,Math.max(0,parseFloat(e.target.value)||0))}))} style={{..._stInp,width:80,height:30,marginBottom:0}}/>}</div>; })}</div>
        </div>}
        {tab==="log"&&<div style={{maxHeight:"46vh",overflowY:"auto"}}>
          {log.length===0?<div style={{color:"var(--as-text-3)",fontSize:13,padding:12}}>No activity yet.</div>
          :log.map(x=><div key={x.id} style={{display:"flex",gap:10,fontSize:13,padding:"5px 2px",borderBottom:"1px solid #F3F4F6"}}>
            <span style={{color:"var(--as-text-3)",width:150,flexShrink:0}}>{new Date(x.at).toLocaleString()}</span><b style={{width:120,flexShrink:0,color:"var(--as-text-2)"}}>{x.type.replace(/_/g," ")}</b><span style={{color:"var(--as-text)"}}>{x.detail}</span></div>)}
        </div>}
        {err&&<div data-pt="staff-err" style={{fontSize:13,color:C.red[600],margin:"8px 0"}}>{err}</div>}
        <div style={{display:"flex",gap:8,marginTop:12}}>
          <button type="button" onClick={onClose} style={_stBtn("#fff","#374151",{flex:1})}>Cancel</button>
          <button type="button" data-pt="staff-save" onClick={trySave} disabled={busy} style={_stBtn("#1769e0","#fff",{flex:1.6})}>{busy?"Please wait…":rec?"Save changes":"Create employee"}</button></div>
      </div>
    </Modal>);
}


export function StaffModule(){
  const [,force]=useState(0); const [edit,setEdit]=useState(null); const [pinOpen,setPinOpen]=useState(false); const [tab,setTab]=useState("staff"); const [fil,setFil]=useState("");
  if(curUser()) return <DeniedPage/>;
  const L=staffList(); const sec=DB.getObj("security");
  const refresh=()=>force(x=>x+1);
  const toggle=u=>{ if(CLOUD){ updateStaff(u.id,{status:u.status==="active"?"disabled":"active"}).then(()=>{ staffLog("staff_status",`${u.name}: ${u.status==="active"?"disabled":"enabled"}`); refresh(); }).catch(e=>alert(String(e&&e.message||e))); return; } DB.set("staff_users",staffList().map(x=>x.id===u.id?{...x,status:x.status==="active"?"disabled":"active"}:x)); staffLog("staff_status",`${u.name}: ${u.status==="active"?"disabled":"enabled"}`); refresh(); };
  const log=(DB.get("staff_log")||[]).filter(x=>!fil||x.userId===fil).slice(-300).reverse();
  const roleLbl=r=>ROLE_DEFS[r]?ROLE_DEFS[r].label:r;
  const th={textAlign:"left",fontSize:12.5,fontWeight:700,color:"var(--as-text-2)",textTransform:"uppercase",letterSpacing:.4,padding:"8px 10px",borderBottom:"1px solid var(--as-border)"};
  const td={padding:"8px 10px",fontSize:13,borderBottom:"1px solid #F3F4F6",color:"var(--as-text)"};
  return (
    <div data-pt="staff-module" style={{padding:20}}>
      <div style={{display:"flex",alignItems:"center",gap:12,marginBottom:14}}>
        <div style={{fontSize:20,fontWeight:700,color:"var(--as-text)",flex:1}}>Staff</div>
        <button type="button" data-pt="staff-pin" onClick={()=>setPinOpen(true)} style={_stBtn("#fff","#374151")}>{sec.approvalPin?"Change Approval PIN":"Set Approval PIN"}</button>
        <button type="button" data-pt="staff-new" onClick={()=>setEdit("new")} style={_stBtn("#1769e0","#fff")}>+ New Employee</button></div>
      {!sec.approvalPin&&<div data-pt="staff-nopin" style={{background:"#FFFBEB",border:"1px solid #FDE68A",color:"#92400E",borderRadius:8,padding:"8px 12px",fontSize:13,marginBottom:12}}>No Approval PIN is set yet. Until you set one, only your Owner password can approve an employee's Edit or Cancel.</div>}
      <div style={{display:"flex",gap:4,borderBottom:"1px solid var(--as-border)",marginBottom:10}}>
        {[["staff","Employees"],["att","Attendance"],["adv","Advances"],["sal","Salary"],["stm","Statement"],["log","Activity log"]].map(([k,l])=><button key={k} type="button" data-pt={"st-tab-"+k} onClick={()=>setTab(k)} style={{height:32,padding:"0 14px",border:"none",borderBottom:tab===k?"2px solid #2563EB":"2px solid transparent",background:"transparent",color:tab===k?"#1D4ED8":C.slate[500],fontWeight:600,fontSize:13,cursor:"pointer"}}>{l}</button>)}</div>
      {tab==="staff"&&<table style={{width:"100%",borderCollapse:"collapse",background:"#fff",borderRadius:8}}>
        <thead><tr><th style={th}>Name</th><th style={th}>{CLOUD?"Login ID":"Username"}</th><th style={th}>Role</th><th style={th}>Salary</th><th style={th}>Status</th><th style={th}>Last sign-in</th><th style={{...th,textAlign:"right"}}>Actions</th></tr></thead>
        <tbody>{L.length===0&&<tr><td colSpan={7} style={{...td,textAlign:"center",color:"var(--as-text-3)",padding:30}}>No employees yet. Create one with "+ New Employee".</td></tr>}
          {L.map(u=><tr key={u.id} data-pt={"staff-row-"+u.username}>
            <td style={td}><b>{u.name}</b>{u.approver&&<span style={{marginLeft:8,fontSize:11.5,background:"#DBEAFE",color:"#1D4ED8",borderRadius:8,padding:"1px 7px"}}>Approver</span>}</td>
            <td style={td}>{CLOUD&&u.cloud?`${u.username}@${(DB.getObj("company")||{}).code||""}`:u.username}</td><td style={td}>{roleLbl(u.role)}{Object.keys(u.perms||{}).length>0&&<span style={{marginLeft:6,fontSize:12,color:"#B45309"}}>({Object.keys(u.perms).length} custom)</span>}</td>
            <td style={td}>{Number(u.salary)>0?`${fmtAmt(u.salary)}${u.salaryType==="daily"?" /day":" /mo"}`:"—"}</td>
            <td style={td}><span style={{color:u.status==="active"?C.green[700]:C.red[600],fontWeight:600}}>{u.status==="active"?"Active":"Disabled"}</span></td>
            <td style={td}>{u.lastLogin?new Date(u.lastLogin).toLocaleString():"—"}</td>
            <td style={{...td,textAlign:"right",whiteSpace:"nowrap"}}>
              <button type="button" data-pt={"staff-open-"+u.username} onClick={()=>setEdit(u.id)} style={_stBtn("#fff","#374151",{height:30,marginRight:6})}>Profile & Permissions</button>
              <button type="button" data-pt={"staff-toggle-"+u.username} onClick={()=>toggle(u)} style={_stBtn("#fff",u.status==="active"?"#B91C1C":"#15803D",{height:30})}>{u.status==="active"?"Disable":"Enable"}</button></td></tr>)}</tbody></table>}
      {tab==="log"&&<div>
        <select data-pt="st-log-fil" value={fil} onChange={e=>setFil(e.target.value)} style={{..._stInp,width:240}}><option value="">All employees</option>{L.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select>
        <div style={{background:"#fff",borderRadius:8,border:"1px solid var(--as-border)"}}>{log.length===0?<div style={{padding:20,color:"var(--as-text-3)"}}>No activity yet.</div>
          :log.map(x=><div key={x.id} style={{display:"flex",gap:10,fontSize:13,padding:"6px 10px",borderBottom:"1px solid #F3F4F6"}}>
            <span style={{color:"var(--as-text-3)",width:150,flexShrink:0}}>{new Date(x.at).toLocaleString()}</span><span style={{width:110,flexShrink:0,fontWeight:600}}>{x.user}</span><b style={{width:130,flexShrink:0,color:"var(--as-text-2)"}}>{x.type.replace(/_/g," ")}</b><span style={{color:"var(--as-text)"}}>{x.detail}</span></div>)}</div></div>}
      {tab==="att"&&<StaffAttendance refresh={refresh}/>}
      {tab==="adv"&&<StaffAdvances refresh={refresh}/>}
      {tab==="sal"&&<StaffSalary refresh={refresh}/>}
      {tab==="stm"&&<StaffStatement/>}
      {edit&&<StaffEditor id={edit==="new"?null:edit} onClose={()=>setEdit(null)} onSaved={()=>{ setEdit(null); refresh(); }}/>}
      {pinOpen&&<ApprovalPinModal onClose={()=>setPinOpen(false)} onDone={()=>{ setPinOpen(false); refresh(); }}/>}
    </div>);
}
