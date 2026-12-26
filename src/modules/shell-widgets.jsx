// AryanaSoft: module "shell-widgets" (auto-split from the original single file; code unchanged)

import { LockKeyhole, MoreVertical } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { authFailed, authReset, lockPassSet } from "./auth-crypto.jsx";
import { BackupNotice, DashboardPage } from "./dashboard.jsx";
import { SoaDate, localDateS, soaDateErr, soaLogAdd, todayS } from "./dates-entries.jsx";
import { DB } from "./db.jsx";
import { rpAddDays } from "./financial-reports.jsx";
import { fmtDate, useOutside } from "./format-utils.jsx";
import { AS_LOGO_ICON, AS_LOGO_WORD, C, NAV_ICONS, QUICK_ICONS } from "./layout.jsx";
import { REOPEN_MIN, dayReopen, isDayLocked, isYearLocked, ownerPassCheck, ownerPassIsSet, reopenMap, yearLockMsg } from "./locks.jsx";
import { CUR_ID, actionLevel, approvalActive, askApproval, navAllowed } from "./permissions.jsx";
import { Btn } from "./ui-kit.jsx";

// Quick date shortcuts used by the list / history modules. The chip whose range equals the
// current from/to is filled, so the active filter is always visible. All Time = no date limit.
// ── BACK HISTORY inside a module ────────────────────────────────────────────
// Every tab / filter / view change (useBackState) and every DateChips click pushes one "undo" step here.
// The Back button (and Alt+Left) pops the newest step first; only when none is left does it change page.
const BACK_STACK = [];

export let backNotify = null;

const backChanged = ()=>{ if(backNotify) queueMicrotask(backNotify); };

export const backUndo = ()=>{ const e = BACK_STACK.pop(); if(!e) return false; backChanged(); e.fn(); return true; };

function useBackPush(){
  const tok = useRef({}).current;
  useEffect(()=>()=>{                       // component gone: its steps can no longer be undone
    let n = 0;
    for(let i=BACK_STACK.length-1;i>=0;i--) if(BACK_STACK[i].tok===tok){ BACK_STACK.splice(i,1); n++; }
    if(n) backChanged();
  },[tok]);
  return useCallback(fn=>{ BACK_STACK.push({tok,fn}); if(BACK_STACK.length>80) BACK_STACK.shift(); backChanged(); },[tok]);
}

// Drop-in replacement for useState: same value and setter, but every real change can be undone with Back.
export function useBackState(init){
  const [v,setV] = useState(init);
  const ref = useRef(v); ref.current = v;
  const push = useBackPush();
  const set = useCallback(n=>{
    const prev = ref.current;
    const next = typeof n==="function" ? n(prev) : n;
    if(Object.is(prev,next)) return;
    push(()=>{ ref.current = prev; setV(prev); });
    ref.current = next;
    setV(next);
  },[push]);
  return [v,set];
}


export function DateChips({from,to,onPick:onPickRaw,color="#2563EB"}){
  const push = useBackPush();
  const onPick = (f,e)=>{ const pf=from||"", pt=to||""; if(pf!==f||pt!==e) push(()=>onPickRaw(pf,pt)); onPickRaw(f,e); };
  const t=todayS(), m=t.slice(0,7)+"-01";
  const chips=[["Today",t,t],["Last 7 Days",rpAddDays(t,-6),t],["This Month",m,t],["All Time","",""]];
  return (
    <div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center"}}>
      {chips.map(([l,f,e])=>{
        const a=(from||"")===f && (to||"")===e;
        return (
          <button key={l} type="button" onClick={()=>onPick(f,e)}
            style={{height:30,padding:"0 12px",borderRadius:15,cursor:"pointer",fontSize:13,fontWeight:600,whiteSpace:"nowrap",
              border:`1px solid ${a?color:"#E5E7EB"}`,background:a?color:"#fff",color:a?"#fff":"#4B5563"}}>{l}</button>
        );
      })}
    </div>
  );
}


// ---- KPI numbers: auto-fit font, optional short numbers (K / M / B) and "hold to see the full value" ----
export function kpiShortOn(){ return (DB.getObj("company")||{}).kpiShort===true; }

// "Rs. 1,250,000" -> "Rs. 1.25M". Only a single number of 100,000 or more is shortened; everything else stays exactly as it is.
export function kpiShortText(v){
  if(typeof v==="number") v=String(v);
  if(typeof v!=="string") return null;
  const toks=v.match(/\d[\d,]*(?:\.\d+)?/g); if(!toks||toks.length!==1) return null;
  const n=parseFloat(toks[0].replace(/,/g,"")); if(!(n>=100000)) return null;
  const t=x=>String(parseFloat(x.toFixed(2)));
  let out;
  if(n>=1e9) out=t(n/1e9)+"B";
  else if(n>=1e6) out=(Math.round(n/1e6*100)/100>=1000?"1B":t(n/1e6)+"M");
  else out=(Math.round(n/1e3*100)/100>=1000?"1M":t(n/1e3)+"K");
  return v.replace(toks[0],out);
}

// The value text shrinks (down to a minimum) until it fits the card; if it still does not fit it wraps instead of hiding.
export function KpiVal({text,max,min=12,style}){
  const ref=useRef(null);
  useLayoutEffect(()=>{
    const el=ref.current; if(!el) return; let lastW=-1;
    const fit=()=>{ el.style.whiteSpace="nowrap"; el.style.wordBreak="normal"; let sz=max; el.style.fontSize=sz+"px";
      while(el.scrollWidth>el.clientWidth+0.5&&sz>min){ sz-=0.5; el.style.fontSize=sz+"px"; }
      if(el.scrollWidth>el.clientWidth+0.5){ el.style.whiteSpace="normal"; el.style.wordBreak="break-all"; } };
    fit();
    if(typeof ResizeObserver==="undefined") return;
    const ro=new ResizeObserver(()=>{ const w=el.clientWidth; if(w!==lastW){ lastW=w; fit(); } }); ro.observe(el);
    return ()=>ro.disconnect();
  },[text,max,min]);
  return <div data-kpi="val" ref={ref} style={{...style,fontSize:max,overflow:"hidden",whiteSpace:"nowrap",minWidth:0}}>{text}</div>;
}

// Hold (about 0.35 s) on a card in short mode shows the full value. Release brings it back.
export function useKpiHold(on){
  const [held,setHeld]=useState(false); const ref=useRef(null); const tm=useRef(0); const did=useRef(false); const heldAt=useRef(0);
  const cancel=()=>{ clearTimeout(tm.current); setHeld(false); };
  useEffect(()=>()=>clearTimeout(tm.current),[]);
  useEffect(()=>{ if(!on) cancel(); },[on]);
  // While the full value is showing, ANY end of the gesture closes it: finger lifted, the browser took the touch over to scroll (pointercancel / touchcancel / scroll), tab switched. Without this a scroll after the hold left the popup stuck.
  useEffect(()=>{ if(!held) return;
    const off=e=>{ if(e&&e.type==="pointercancel"&&Date.now()-heldAt.current<700) return; setHeld(false); };
    const evs=["pointerup","pointercancel","touchend","touchcancel","scroll","wheel","blur","visibilitychange","keydown"];
    evs.forEach(n=>window.addEventListener(n,off,{capture:true,passive:true}));
    const fs=setTimeout(()=>setHeld(false),15000);
    return ()=>{ evs.forEach(n=>window.removeEventListener(n,off,{capture:true})); clearTimeout(fs); }; },[held]);
  const st0=useRef(null);
  const bind=on?{
    onPointerDown:e=>{ if(e.button!==undefined&&e.button!==0) return; did.current=false; st0.current={x:e.clientX,y:e.clientY}; clearTimeout(tm.current); tm.current=setTimeout(()=>{ did.current=true; heldAt.current=Date.now(); setHeld(true); },350); },
    // a finger always moves a little: only a real move (scroll) cancels the hold
    onPointerMove:e=>{ const o=st0.current; if(o&&!held&&Math.hypot(e.clientX-o.x,e.clientY-o.y)>14) clearTimeout(tm.current); },
    onPointerUp:cancel, onPointerLeave:e=>{ if(e.pointerType==="mouse") cancel(); }, onPointerCancel:e=>{ if(!did.current||Date.now()-heldAt.current>=700) cancel(); },
    onContextMenu:e=>e.preventDefault(),
    onClickCapture:e=>{ if(did.current){ e.stopPropagation(); e.preventDefault(); did.current=false; } },
  }:{};
  return {held,ref,bind};
}

export function KpiOverlay({anchor,label,full,color,sub}){
  const ov=useRef(null); const [pos,setPos]=useState(null); const [vis,setVis]=useState(false);
  useLayoutEffect(()=>{
    const a=anchor.current,el=ov.current; if(!a||!el) return;
    // The app can run inside a CSS zoom (Display Size), so measure how many screen pixels one CSS pixel is, then place in those units.
    const tf=el.style.transform; el.style.transform="none"; el.style.left="0px"; el.style.top="0px"; const o0=el.getBoundingClientRect(); el.style.left="100px"; el.style.top="100px";
    const vw=Math.min(window.innerWidth,document.documentElement.clientWidth||window.innerWidth),vh=window.innerHeight;
    // a very long value is shrunk until the whole popup fits between the screen edges
    const big=el.querySelector("[data-kpi-big]"); let fs=28; const mw=el.style.maxWidth; el.style.maxWidth="none"; if(big){ big.style.fontSize=fs+"px"; while(fs>11&&el.getBoundingClientRect().width>vw-16){ fs-=1; big.style.fontSize=fs+"px"; } } el.style.maxWidth=mw;
    const m=el.getBoundingClientRect(); const zx=((m.left-o0.left)/100)||1, zy=((m.top-o0.top)/100)||1; el.style.transform=tf;
    const r=a.getBoundingClientRect(),w=m.width,h=m.height;
    let left=r.left+r.width/2-w/2,top=r.top+r.height/2-h/2;
    left=Math.max(8,Math.min(left,vw-8-w)); top=Math.max(8,Math.min(top,vh-8-h)); setPos({left:(left-o0.left)/zx,top:(top-o0.top)/zy});
    const id=requestAnimationFrame(()=>setVis(true)); return ()=>cancelAnimationFrame(id);
  },[]);
  // Placed by measuring where the browser really puts a fixed box (a transformed / zoomed parent moves its origin), so it always lands inside the screen.
  return (
    <div data-kpi="full" ref={ov} style={{position:"fixed",left:pos?pos.left:0,top:pos?pos.top:0,zIndex:300,pointerEvents:"none",
      background:"#fff",border:"1px solid var(--as-border)",borderRadius:12,boxShadow:"0 14px 36px rgba(0,0,0,0.22)",padding:"14px 24px",
      maxWidth:"calc(100vw - 16px)",boxSizing:"border-box",visibility:pos?"visible":"hidden",
      opacity:vis?1:0,transform:vis?"scale(1)":"scale(0.9)",transition:"opacity .18s ease, transform .2s cubic-bezier(.2,.8,.3,1)"}}>
      <div style={{fontSize:12.5,fontWeight:500,color:"var(--as-text-2)",marginBottom:4}}>{label}</div>
      <div data-kpi-big="1" style={{fontSize:28,fontWeight:700,color:color||"var(--as-text)",letterSpacing:"-0.01em",whiteSpace:"nowrap",fontVariantNumeric:"tabular-nums"}}>{full}</div>
      {sub?<div style={{fontSize:12,color:"var(--as-text-3)",marginTop:4}}>{sub}</div>:null}
    </div>
  );
}

export const kpiHoldStyle={cursor:"pointer",userSelect:"none",WebkitUserSelect:"none",WebkitTouchCallout:"none"};


const PremKpiPlain = ({label,value,valueColor,sub,subColor,compact}) => (
  <div style={{background:"#fff",borderRadius:8,minHeight:compact?54:80,padding:compact?"10px 14px":"14px 16px",
    border:"1px solid var(--as-border)",boxShadow:"var(--as-shadow)",display:"flex",flexDirection:"column",justifyContent:"space-between"}}>
    <div style={{fontSize:12,fontWeight:500,lineHeight:1.2,color:"var(--as-text-2)",
      whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{label}</div>
    <div style={{fontSize:compact?18:22,fontWeight:600,color:valueColor||"var(--as-text)",letterSpacing:"-0.01em",
      marginTop:6,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{value}</div>
    {sub && <div style={{fontSize:12,color:subColor||"var(--as-text-3)",marginTop:3,
      whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{sub}</div>}
  </div>
);



const PremKpiLive = ({label,value,valueColor,sub,subColor,compact}) => {
  const st=kpiShortOn()?kpiShortText(value):null; const hold=useKpiHold(!!st);
  return (
  <div ref={hold.ref} {...hold.bind} style={{background:"#fff",borderRadius:8,minHeight:compact?54:80,padding:compact?"10px 14px":"14px 16px",minWidth:0,
    border:"1px solid var(--as-border)",boxShadow:"var(--as-shadow)",display:"flex",flexDirection:"column",justifyContent:"space-between",...(st?kpiHoldStyle:null)}}>
    <div style={{fontSize:12,fontWeight:500,lineHeight:1.2,color:"var(--as-text-2)",
      whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{label}</div>
    <KpiVal text={st??value} max={compact?18:22} style={{fontWeight:600,color:valueColor||"var(--as-text)",letterSpacing:"-0.01em",marginTop:6}}/>
    {sub && <div style={{fontSize:12,color:subColor||"var(--as-text-3)",marginTop:3,
      whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{sub}</div>}
    {hold.held&&st?<KpiOverlay anchor={hold.ref} label={label} full={value} color={valueColor} sub={sub}/>:null}
  </div>);
};

// Bank, Cashbook and Statement (SOA) screens pass `plain` and keep their original card.
export const PremKpi = (p) => p.plain ? <PremKpiPlain {...p}/> : <PremKpiLive {...p}/>;


export function OwnerDayPanel(){
  const [date,setDate]=useState(()=>{ const d=new Date(); d.setDate(d.getDate()-1); return localDateS(d); });
  const [pw,setPw]=useState(""); const [msg,setMsg]=useState({type:"",text:""});
  const [tpw,setTpw]=useState(""); const [tmsg,setTmsg]=useState(""); const [trail,setTrail]=useState(null);
  const [,tick]=useState(0);
  useEffect(()=>{ const h=()=>tick(v=>v+1); window.addEventListener("as-day-lock",h); return ()=>window.removeEventListener("as-day-lock",h); },[]);
  const open=reopenMap(); const set=ownerPassIsSet();
  const inp={height:34,border:"1px solid var(--as-border)",borderRadius:6,padding:"0 10px",fontSize:13,boxSizing:"border-box"};
  const reopen=()=>{
    if(!set){ setMsg({type:"err",text:"Set the Owner password first."}); return; }
    if(!date||date>=todayS()){ setMsg({type:"err",text:"Choose a previous date."}); return; }
    const r=dayReopen(date,pw); if(!r.ok){ setMsg({type:"err",text:r.error}); return; }
    setPw(""); setMsg({type:"ok",text:`✓ ${fmtDate(date)} is open for ${REOPEN_MIN} minutes.`});
  };
  const showTrail=()=>{
    if(!set){ setTmsg("Set the Owner password first."); return; }
    if(!ownerPassCheck(tpw)){ authFailed(); setTmsg("Incorrect Owner password."); return; }
    authReset(); setTpw(""); setTmsg(""); setTrail(DB.get("owner_trail"));
  };
  return (
    <div data-pt="owner-day" style={{marginTop:22,paddingTop:16,borderTop:`1px solid ${C.slate[100]}`}}>
      <div style={{fontSize:13,fontWeight:700,color:"var(--as-text)",marginBottom:4}}>Reopen a Day</div>
      <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:10}}>Opens a closed day so its entries can be edited. It locks again automatically after {REOPEN_MIN} minutes, or when you press Lock Day.</div>
      <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center",marginBottom:8}}>
        <input data-pt="od-date" type="date" value={date} max={localDateS(new Date(Date.now()-864e5))} onChange={e=>setDate(e.target.value)} style={inp}/>
        <input data-pt="od-pw" type="password" value={pw} onChange={e=>setPw(e.target.value)} placeholder="Owner password" style={{...inp,width:200}}/>
        <Btn onClick={reopen} variant="primary" size="md">Reopen Day</Btn>
      </div>
      {msg.text&&<div data-pt="od-msg" style={{fontSize:13,fontWeight:600,marginBottom:8,color:msg.type==="ok"?C.green[700]:C.red[600]}}>{msg.text}</div>}
      {Object.keys(open).length>0&&<div style={{fontSize:13,color:C.amber[700],marginBottom:8}}>Currently open: {Object.keys(open).map(d=>fmtDate(d)).join(", ")}</div>}

      <div style={{fontSize:13,fontWeight:700,color:"var(--as-text)",margin:"18px 0 4px"}}>Owner Audit Trail</div>
      <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:10}}>A private record of every change made while a day was reopened. It is not shown in any report, print, or screen other than this one.</div>
      {!trail?(
        <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
          <input data-pt="od-tpw" type="password" value={tpw} onChange={e=>setTpw(e.target.value)} placeholder="Owner password" style={{...inp,width:200}}/>
          <Btn onClick={showTrail} variant="ghost" size="md">View Audit Trail</Btn>
          {tmsg&&<span style={{fontSize:13,color:C.red[600]}}>{tmsg}</span>}
        </div>):(
        <div data-pt="od-trail">
          <div style={{display:"flex",justifyContent:"space-between",marginBottom:6}}><span style={{fontSize:13,color:"var(--as-text-2)"}}>{trail.length} record{trail.length===1?"":"s"}</span><Btn onClick={()=>setTrail(null)} variant="ghost" size="sm">Hide</Btn></div>
          <div style={{maxHeight:320,overflowY:"auto",border:`1px solid ${C.slate[200]}`,borderRadius:8}}>
            {trail.length===0?<div style={{padding:14,fontSize:13,color:"var(--as-text-3)"}}>No changes recorded.</div>:trail.map(t=>(
              <div key={t.id} data-pt="od-trail-row" style={{padding:"8px 12px",borderBottom:`1px solid ${C.slate[100]}`,fontSize:13}}>
                <div style={{display:"flex",justifyContent:"space-between",gap:8}}><b style={{color:"var(--as-text)"}}>{t.type==="reopen"?"Day reopened":t.type==="removed"?"Removed":"Edited"}: {t.label}</b><span style={{color:"var(--as-text-3)",whiteSpace:"nowrap"}}>{new Date(t.ts).toLocaleString("en-GB")}</span></div>
                <div style={{color:"var(--as-text-2)"}}>Entry date {fmtDate(t.date)} · by {t.by}</div>
                {(t.changes||[]).slice(0,8).map((c,i)=>(<div key={i} style={{fontFamily:"'Inter',system-ui,sans-serif",fontSize:12.5,color:"var(--as-text-2)"}}>{c.f}: {c.from||"(empty)"} → {c.to||"(empty)"}</div>))}
              </div>))}
          </div>
        </div>)}
    </div>);
}


// The gate is opened through an event and drawn by <DayLockHost/> at App level, so it always sits above the page and
// is never clipped or pushed under a table / zoomed container.
function openDayLockGate(date,onOk){ try{ window.dispatchEvent(new CustomEvent("as-daylock",{detail:{date,onOk}})); }catch(e){ onOk&&onOk(); } }

export function DayLockHost(){
  const [cfg,setCfg]=useState(null);
  useEffect(()=>{ const h=e=>setCfg(e.detail||null); window.addEventListener("as-daylock",h); return ()=>window.removeEventListener("as-daylock",h); },[]);
  if(!cfg) return null;
  return <DayLockGate date={cfg.date} onClose={()=>setCfg(null)} onOk={()=>{ const f=cfg.onOk; setCfg(null); try{ f&&f(); }catch(e){ console.error(e); } }}/>;
}

function DayLockGate({date,onOk,onClose}){
  const needSet=!ownerPassIsSet();
  const [pw,setPw]=useState(""); const [pw2,setPw2]=useState(""); const [err,setErr]=useState("");
  const inp={width:"100%",height:36,border:"1px solid var(--as-border)",borderRadius:6,padding:"0 10px",fontSize:14,marginBottom:8,boxSizing:"border-box"};
  const submit=()=>{
    if(needSet){
      if(pw.length<4){ setErr("The password must be at least 4 characters."); return; }
      if(pw!==pw2){ setErr("The password and its confirmation do not match."); return; }
      DB.setObj("security",lockPassSet(DB.getObj("security"),pw));
    }
    const r=dayReopen(date,pw); if(!r.ok){ setErr(r.error); return; }
    onOk();
  };
  return (
    <div data-pt="daylock-gate" style={{position:"fixed",inset:0,zIndex:9999,background:"rgba(0,0,0,0.45)",display:"flex",alignItems:"center",justifyContent:"center"}} onClick={onClose}>
      <div onClick={e=>e.stopPropagation()} style={{background:"#fff",borderRadius:12,padding:"22px 24px",width:360,boxShadow:"0 24px 64px rgba(0,0,0,0.2)"}}>
        <div style={{fontSize:16,fontWeight:700,color:"var(--as-text)",marginBottom:4}}>{needSet?"Owner Password Required":"This Day Is Locked"}</div>
        <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:14,lineHeight:1.55}}>
          {needSet
            ? "Entries from previous days are locked. To edit this entry, first create an Owner password. Only the Owner can reopen a closed day, so keep this password private."
            : `This entry belongs to ${fmtDate(date)}, which is closed. Enter the Owner password to reopen that day for ${REOPEN_MIN} minutes and continue.`}
        </div>
        <input data-pt="daylock-pw" type="password" autoFocus value={pw} onChange={e=>setPw(e.target.value)} onKeyDown={e=>e.key==="Enter"&&!needSet&&submit()} placeholder={needSet?"New Owner password":"Owner password"} style={inp}/>
        {needSet&&<input data-pt="daylock-pw2" type="password" value={pw2} onChange={e=>setPw2(e.target.value)} onKeyDown={e=>e.key==="Enter"&&submit()} placeholder="Confirm password" style={inp}/>}
        {err&&<div data-pt="daylock-err" style={{fontSize:13,color:"#DC2626",marginBottom:8}}>{err}</div>}
        <div style={{display:"flex",gap:8,marginTop:4}}>
          <button type="button" onClick={onClose} style={{flex:1,height:34,borderRadius:6,border:"1px solid var(--as-border)",background:"#fff",cursor:"pointer",fontSize:13,fontWeight:600,color:"var(--as-text)"}}>Cancel</button>
          <button type="button" data-pt="daylock-go" onClick={submit} style={{flex:1.6,height:34,borderRadius:6,border:"none",background:"#1769e0",color:"#fff",cursor:"pointer",fontSize:13,fontWeight:600}}>{needSet?"Set Password & Reopen Day":"Reopen Day & Continue"}</button>
        </div>
      </div>
    </div>);
}


// ── Change ONLY the statement (SOA) date of an existing entry — works on closed days, never touches stock/cash/reports ──
function openSoaEdit(cfg){ try{ window.dispatchEvent(new CustomEvent("as-soa-edit",{detail:cfg})); }catch(e){ /* optional */ } }

export function SoaEditHost({onSaved}){
  const [cfg,setCfg]=useState(null); const [val,setVal]=useState(""); const [err,setErr]=useState(""); const [gate,setGate]=useState(false);
  useEffect(()=>{ const h=e=>{ const c=e.detail; const rec=(DB.get(c.store)||[]).find(x=>x.id===c.id); if(!rec) return; setCfg({...c,date:rec.date}); setVal(rec.soaDate||""); setErr(""); setGate(false); };
    window.addEventListener("as-soa-edit",h); return ()=>window.removeEventListener("as-soa-edit",h); },[]);
  if(!cfg) return null;
  const save=()=>{
    const se=soaDateErr(val,cfg.kind,cfg.partyId,cfg.date); if(se){ setErr(se); return; }
    const L=DB.get(cfg.store)||[]; const i=L.findIndex(x=>x.id===cfg.id); if(i<0){ setErr("Entry not found."); return; }
    const old=L[i]; const nv=val&&val!==old.date?val:"";
    if((old.soaDate||"")===nv){ setCfg(null); return; }
    L[i]={...old,soaDate:nv||undefined,editLog:soaLogAdd(old,{soaDate:nv}),updatedAt:new Date().toISOString()};
    DB.set(cfg.store,L); setCfg(null); onSaved&&onSaved();
  };
  return (
    <div data-pt="soa-edit" style={{position:"fixed",inset:0,zIndex:9999,background:"rgba(0,0,0,0.45)",display:"flex",alignItems:"center",justifyContent:"center"}} onClick={()=>setCfg(null)}>
      <div onClick={e=>e.stopPropagation()} style={{background:"#fff",borderRadius:12,padding:"20px 22px",width:360,boxShadow:"0 24px 64px rgba(0,0,0,0.2)"}}>
        <div style={{fontSize:16,fontWeight:700,color:"var(--as-text)",marginBottom:4}}>Edit — Statement (SOA) Date</div>
        <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:12,lineHeight:1.55}}>
          {cfg.ref?<b>{cfg.ref} · </b>:null}Entry date {fmtDate(cfg.date)}. Choose the date this entry should show in the party's statement. Stock, cashbook and reports are not affected.
        </div>
        <SoaDate stacked value={val} onChange={setVal} base={cfg.date}/>
        {err&&<div data-pt="soa-edit-err" style={{fontSize:13,color:"#DC2626",marginTop:8}}>{err}</div>}
        {isDayLocked(cfg.date)&&!CUR_ID&&<button type="button" data-pt="soa-edit-reopen" onClick={()=>setGate(true)} style={{marginTop:10,background:"none",border:"none",padding:0,color:"#1769e0",fontSize:12.5,cursor:"pointer",textDecoration:"underline"}}>Need to change other details? Reopen this day (Owner password)</button>}
        {gate&&<DayLockGate date={cfg.date} onClose={()=>setGate(false)} onOk={()=>{ setGate(false); setCfg(null); }}/>}
        <div style={{display:"flex",gap:8,marginTop:14}}>
          <button type="button" onClick={()=>setCfg(null)} style={{flex:1,height:34,borderRadius:6,border:"1px solid var(--as-border)",background:"#fff",cursor:"pointer",fontSize:13,fontWeight:600}}>Cancel</button>
          <button type="button" data-pt="soa-edit-save" onClick={save} style={{flex:1.4,height:34,borderRadius:6,border:"none",background:"#1769e0",color:"#fff",cursor:"pointer",fontSize:13,fontWeight:600}}>Save</button>
        </div>
      </div>
    </div>);
}

// Reusable row-action menu — a 3-dot trigger that reveals action buttons
// with a smooth slide-in-from-right animation, overlaying in place within
// the row. Used consistently across every table's Action column.
export const RowActionsMenu = ({ actions, entryDate }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const [,lockTick]=useState(0);
  useEffect(()=>{ const h=()=>lockTick(v=>v+1); window.addEventListener("as-day-lock",h); return ()=>window.removeEventListener("as-day-lock",h); },[]);
  useOutside(ref, () => setOpen(false));

  const lockActive = !!entryDate && isDayLocked(entryDate);
  const yearSealed = !!entryDate && isYearLocked(entryDate);
  const shownActions = (yearSealed ? actions.filter(a=>a.guard===false) : actions).filter(a=>actionLevel(a.label)!==false);

  const handleClick = (a) => {
    setOpen(false);
    const run = () => { if (lockActive && a.guard !== false) { openDayLockGate(entryDate,()=>a.onClick()); } else { a.onClick(); } };
    if (actionLevel(a.label)==="pin" && !approvalActive()) { askApproval(String(a.label).replace(/[^\w &/-]/g,"").trim()).then(ok=>{ if(ok) run(); }); }
    else run();
  };

  if(CUR_ID && !yearSealed && shownActions.length===0) return null;

  if(yearSealed && shownActions.length===0) return (
    <div data-pt="year-sealed" title={yearLockMsg(entryDate)} style={{height:28,minWidth:28,display:"flex",justifyContent:"flex-end",alignItems:"center",color:"var(--as-text-3)"}}><LockKeyhole size={15}/></div>);
  return (
    <div ref={ref} style={{ position: "relative", height: 28, minWidth: 28, display: "flex", justifyContent: "flex-end" }}>
      {/* 3-dot trigger */}
      <button onClick={() => setOpen(o => !o)}
        style={{
          width: 28, height: 28, display: "flex", alignItems: "center", justifyContent: "center",
          border: "none", background: open ? C.slate[100] : "transparent", cursor: "pointer",
          borderRadius: 6, color: C.slate[500], flexShrink: 0,
          transition: "background 0.15s ease",
        }}>
        <MoreVertical size={16} />
      </button>

      {/* Slide-in actions — overlays to the left of the trigger, in place */}
      <div style={{
        position: "absolute", right: 0, top: 0, height: 28,
        display: "flex", alignItems: "center", gap: 4,
        background: "#fff", borderRadius: 8,
        boxShadow: open ? "0 2px 10px rgba(15,23,42,0.14)" : "none",
        padding: open ? "0 4px" : "0",
        transform: open ? "translateX(0)" : "translateX(24px)",
        opacity: open ? 1 : 0,
        pointerEvents: open ? "auto" : "none",
        transition: "transform 0.24s cubic-bezier(.34,1.35,.64,1), opacity 0.18s ease",
        zIndex: open ? 20 : -1,
      }}>
        {shownActions.map((a, i) => (
          <button key={i} onClick={() => handleClick(a)}
            style={{
              height: 24, padding: "0 10px", borderRadius: 5, border: "none",
              background: a.bg || C.slate[100], color: a.color || C.slate[700],
              fontSize: 13, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap",
              display:"flex",alignItems:"center",gap:3,
            }}>
            {lockActive && a.guard !== false && <span style={{fontSize:12}}>🔒</span>}
            {a.label}
          </button>
        ))}
      </div>

    </div>
  );
};



export const ErrBox = ({msg}) => !msg ? null : (
  <div style={{fontSize:13,color:C.red[600],background:C.red[50],
    padding:"6px 10px",borderRadius:6,marginBottom:12}}>{msg}</div>
);


// ── NAV CONFIG — Professional Icons ──────────────────────────
export const CUST_NAV = [
  {key:"cust_dashboard",label:"Dashboard",   icon:"dashboard"},
  {key:"cust_bill",     label:"New Bill",    icon:"new_bill"},
  {key:"inventory",     label:"Inventory",   icon:"inventory"},
  {key:"cust_records",  label:"Bills Record",icon:"bills_record"},
  {key:"customers",     label:"Customers",   icon:"customers"},
  {key:"dasti",         label:"Dasti",       icon:"dasti"},
  {key:"expenses",      label:"Expenses",    icon:"expense_ic"},
  {key:"assets",        label:"Assets",      icon:"asset_ic"},
  {key:"cust_soa",      label:"SOA",         icon:"soa"},
];

export const SUP_NAV = [
  {key:"sup_dashboard", label:"Dashboard",     icon:"dashboard"},
  {key:"sup_bill",      label:"Purchase Bill", icon:"new_bill"},
  {key:"sup_records",   label:"Bills Record",  icon:"bills_record"},
  {key:"suppliers",     label:"Suppliers",     icon:"truck"},
  {key:"sup_soa",       label:"SOA",           icon:"soa"},
];

// ── MODERN SIDEBAR — one sidebar for the whole app, grouped links, search, collapse ──
// Each link carries a `perm` name so the Employee module can later hide links per role.
export const MODERN_NAV=[
  {group:"",items:[{key:"cust_dashboard",label:"Dashboard",icon:"dashboard",perm:"dashboard"}]},
  {group:"Sales",items:[
    {key:"cust_bill",label:"Sale Bill",icon:"new_bill",perm:"sale_bill"},
    {key:"cust_records",label:"Sale Bills Record",icon:"bills_record",perm:"sale_records"},
    {key:"sale_return",label:"Sale Return",icon:"return_arrow",perm:"sale_return"},
    {key:"cust_payment",label:"Customer Payment",icon:"card",perm:"cust_payment"},
    {key:"quotation",label:"Quotation",icon:"quote",perm:"quotation"}]},
  {group:"Purchases",items:[
    {key:"sup_bill",label:"Purchase Bill",icon:"cart_plus",perm:"purchase_bill"},
    {key:"sup_po",label:"Purchase Order",icon:"quote",perm:"purchase_order"},
    {key:"sup_records",label:"Purchase Bills Record",icon:"bills_record",perm:"purchase_records"},
    {key:"purchase_return",label:"Purchase Return",icon:"return_arrow",perm:"purchase_return"},
    {key:"sup_payment",label:"Supplier Payment",icon:"card",perm:"sup_payment"},
    {key:"cheques",label:"Cheques",icon:"cheque",perm:"cust_payment"}]},
  {group:"Parties",items:[
    {key:"customers",label:"Customers",icon:"customers",perm:"customers"},
    {key:"suppliers",label:"Suppliers",icon:"truck",perm:"suppliers"},
    {key:"cust_soa",label:"Customer SOA",icon:"soa",perm:"cust_soa"},
    {key:"sup_soa",label:"Supplier SOA",icon:"soa",perm:"sup_soa"},
    {key:"debit_list",label:"Debit List",icon:"arrow_down_circle",perm:"debit_list"},
    {key:"credit_list",label:"Credit List",icon:"arrow_up_circle",perm:"credit_list"},
    {key:"areas",label:"Area List",icon:"area",perm:"areas"}]},
  {group:"Inventory",items:[{key:"inventory",label:"Inventory",icon:"inventory",perm:"inventory"}]},
  {group:"Money",items:[
    {key:"cashbook",label:"Cashbook",icon:"cashbook",perm:"cashbook"},
    {key:"shifts",label:"Shifts",icon:"grid",perm:"shifts"},
    {key:"banks",label:"Banks",icon:"bank",perm:"banks"},
    {key:"expenses",label:"Expenses",icon:"expense_ic",perm:"expenses"},
    {key:"assets",label:"Assets",icon:"asset_ic",perm:"assets"},
    {key:"dasti",label:"Dasti",icon:"dasti",perm:"dasti"},
    {key:"investment",label:"Investment",icon:"wallet",perm:"investment"},
    {key:"withdrawal",label:"Withdrawal",icon:"wallet",perm:"withdrawal"}]},
  {group:"Reports",items:[
    {key:"reports",label:"Reports",icon:"reports",perm:"reports"},
    {key:"pl_report",label:"Profit & Loss",icon:"trend_bars",perm:"pl"},
    {key:"financial",label:"Financial",icon:"financial",perm:"financial"},
    {key:"daily_act",label:"Daily Activities",icon:"calendar_check",perm:"daily_act"}]},
  {group:"System",items:[
    {key:"settings",label:"Settings",icon:"settings",perm:"settings"},
    {key:"sysinfo",label:"System Info",icon:"info",perm:"sysinfo"},
    {key:"hotkeys",label:"Hotkeys",icon:"grid",perm:"hotkeys"},
    {key:"audit_log",label:"Audit Log",icon:"info",perm:"staff"},
    {key:"health",label:"Health Check",icon:"info",perm:"staff"},
    {key:"staff",label:"Staff",icon:"customers",perm:"staff"}]},
];

export const SUPPLIER_KEYS=new Set(["sup_dashboard","sup_bill","sup_po","sup_records","suppliers","total_suppliers","sup_soa","sup_payment","sup_credit","sup_debit","purchase_return"]);

export const CUSTOMER_KEYS=new Set(["cust_dashboard","cust_bill","cust_records","customers","cust_soa","cust_payment","sale_return","quotation","debit_list","credit_list"]);

export const modernActiveKey=k=>k==="sup_dashboard"?"cust_dashboard":k==="total_suppliers"?"suppliers":k==="sup_credit"?"credit_list":k==="sup_debit"?"debit_list":k;


export function ModernSidebar({activeKey,onNav,poOn,shop}){
  const [open,setOpen]=useState(false);
  const collapsed=!open;
  const boxRef=useRef(null);
  const [q,setQ]=useState("");
  const [closed,setClosed]=useState(()=>{ try{ return JSON.parse(localStorage.getItem("as_sb_closed")||"{}"); }catch(e){ return {}; } });
  const inputRef=useRef(null);
  const tch=useRef({touch:false,wasClosed:false});   // touch screens have no hover: a tap opens the bar, a tap on a module goes there and closes it
  const qq=q.trim().toLowerCase();
  const shown=MODERN_NAV.map(g=>({...g,items:g.items.filter(i=>navAllowed(i.key)&&!(i.key==="sup_po"&&!poOn)&&(!qq||(i.label+" "+g.group).toLowerCase().includes(qq)))})).filter(g=>g.items.length);
  const toggleGroup=n=>{ const c={...closed,[n]:!closed[n]}; setClosed(c); try{ localStorage.setItem("as_sb_closed",JSON.stringify(c)); }catch(e){ /* optional */ } };
  useEffect(()=>{
    const h=e=>{ if((e.ctrlKey||e.metaKey)&&!e.altKey&&String(e.key).toLowerCase()==="k"){ e.preventDefault(); setOpen(true); setTimeout(()=>{ if(inputRef.current) inputRef.current.focus(); },60); } };
    const d=e=>{ if(boxRef.current&&!boxRef.current.contains(e.target)) setOpen(false); };
    window.addEventListener("keydown",h); document.addEventListener("pointerdown",d,true);
    return ()=>{ window.removeEventListener("keydown",h); document.removeEventListener("pointerdown",d,true); };
  },[]);
  const first=shown.length?shown[0].items[0]:null;
  const W=collapsed?64:252;
  const coarse=typeof window!=="undefined"&&window.matchMedia&&window.matchMedia("(pointer: coarse)").matches;
  return (<>
    <div style={{width:64,minWidth:64,flexShrink:0}}/>
    <div ref={boxRef} data-pt="msb" data-open={open?"1":"0"}
      onPointerDownCapture={e=>{ tch.current={touch:e.pointerType==="touch"||e.pointerType==="pen",wasClosed:!open}; }}
      onPointerEnter={e=>{ if(e.pointerType==="mouse") setOpen(true); }}
      onPointerLeave={e=>{ if(e.pointerType==="mouse"&&!(inputRef.current&&document.activeElement===inputRef.current)) setOpen(false); }}
      onClickCapture={e=>{ if(tch.current.touch&&tch.current.wasClosed){ const onItem=e.target&&e.target.closest&&e.target.closest("[data-navitem]"); if(!onItem){ e.stopPropagation(); e.preventDefault(); } if(!onItem) setOpen(true); tch.current.wasClosed=false; tch.current.keep=false; } }}
      onClick={()=>{ if(!open&&!tch.current.touch) setOpen(true); }}
      style={{touchAction:"manipulation",WebkitTapHighlightColor:"transparent",contain:"layout paint",position:"absolute",top:0,left:0,width:W,boxSizing:"border-box",height:"100%",background:"#111827",borderRight:"1px solid #1F2937",display:"flex",flexDirection:"column",transition:coarse?"none":"width .2s cubic-bezier(.4,0,.2,1)",overflow:"hidden",zIndex:100,boxShadow:open?"4px 0 24px rgba(0,0,0,0.25)":"2px 0 8px rgba(0,0,0,0.15)"}}>
      <div style={{height:60,flexShrink:0,display:"flex",alignItems:"center",justifyContent:collapsed?"center":"flex-start",padding:collapsed?0:"0 14px",borderBottom:"1px solid #1F2937"}}>
        <div style={{display:"flex",alignItems:"center",gap:10,overflow:"hidden"}}>
          <img src={AS_LOGO_ICON} alt="AryanaSoft" style={{height:34,width:"auto",display:"block",flexShrink:0}}/>
          {!collapsed&&<img src={AS_LOGO_WORD} alt="" aria-hidden="true" style={{height:22,width:"auto",flexShrink:0}}/>}
        </div>
      </div>
      {!collapsed&&(
        <div style={{padding:"10px 12px 6px",flexShrink:0}}>
          <input ref={inputRef} data-pt="msb-search" value={q} onChange={e=>setQ(e.target.value)} placeholder="Search modules...   Ctrl+K"
            onKeyDown={e=>{ if(e.key==="Enter"&&first){ onNav(first.key); setQ(""); e.currentTarget.blur(); } if(e.key==="Escape"){ setQ(""); e.currentTarget.blur(); e.stopPropagation(); } }}
            style={{width:"100%",height:34,boxSizing:"border-box",borderRadius:8,border:"1px solid #374151",background:"#1F2937",color:"#F9FAFB",padding:"0 10px",fontSize:13,outline:"none"}}/>
        </div>)}
      <div style={{flex:1,overflowY:"auto",overflowX:"hidden",padding:"4px 0 10px"}}>
        {shown.map((g,gi)=>{
          const isClosed=!qq&&g.group&&closed[g.group];
          return (
            <div key={g.group||"top"} data-pt={"msb-group-"+(g.group||"top")}>
              {g.group&&(collapsed
                ?<div style={{height:1,background:"#1F2937",margin:"8px 14px"}}/>
                :<button type="button" onClick={()=>toggleGroup(g.group)} style={{display:"flex",width:"100%",alignItems:"center",justifyContent:"space-between",border:"none",background:"transparent",cursor:"pointer",padding:"12px 18px 4px",color:"#6B7280",fontSize:11.5,fontWeight:700,letterSpacing:"0.8px"}}>
                   <span>{g.group.toUpperCase()}</span><span style={{fontSize:10,transform:isClosed?"rotate(-90deg)":"none",transition:"transform .15s"}}>▼</span></button>)}
              {!isClosed&&g.items.map(it=>{
                const on=activeKey===it.key;
                return (
                  <div key={it.key} data-pt={"msb-"+it.key} data-navitem="1" onClick={()=>{ if(tch.current.touch){ setOpen(false); tch.current.keep=false; setTimeout(()=>onNav(it.key),0); } else onNav(it.key); }} title={collapsed?it.label:undefined}
                    style={{display:"flex",alignItems:"center",gap:12,height:38,margin:"1px 8px",padding:collapsed?0:"0 12px",justifyContent:collapsed?"center":"flex-start",borderRadius:8,cursor:"pointer",whiteSpace:"nowrap",
                      background:on?"#1769e0":"transparent",color:on?"#fff":"#CBD5E1"}}
                    onMouseEnter={e=>{ if(!on) e.currentTarget.style.background="rgba(255,255,255,0.07)"; }}
                    onMouseLeave={e=>{ if(!on) e.currentTarget.style.background="transparent"; }}>
                    <span style={{width:20,height:20,display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>{(()=>{ const IC=NAV_ICONS[it.icon]||QUICK_ICONS[it.icon]; return IC?<IC size={20} strokeWidth={2} style={{display:"block"}}/>:null; })()}</span>
                    {!collapsed&&<span style={{fontSize:13,fontWeight:on?600:500,overflow:"hidden",textOverflow:"ellipsis"}}>{it.label}</span>}
                  </div>);
              })}
            </div>);
        })}
        {shown.length===0&&!collapsed&&<div style={{padding:"14px 18px",fontSize:13,color:"#6B7280"}}>No module found.</div>}
      </div>
      {!collapsed&&<div style={{padding:"10px 16px",borderTop:"1px solid #1F2937",fontSize:12.5,color:"#9CA3AF",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{shop||"AryanaSoft"}</div>}
    </div></>);
}


export function ModernDashboard({navigate,initial}) {
  const [mode,setMode]=useBackState(initial||"customer");
  return (
    <div className="mod">
      <BackupNotice navigate={navigate}/>
      <div style={{display:"flex",gap:6,marginBottom:10}}>
        {[["customer","Sales"],["supplier","Purchases"]].map(([k,l])=>(
          <button key={k} type="button" data-pt={"md-"+k} onClick={()=>setMode(k)} style={{height:30,padding:"0 16px",borderRadius:15,cursor:"pointer",fontSize:13,fontWeight:600,
            border:`1px solid ${mode===k?"#1769e0":"#E5E7EB"}`,background:mode===k?"#1769e0":"#fff",color:mode===k?"#fff":"#4B5563"}}>{l}</button>))}
      </div>
      <DashboardPage mode={mode} navigate={navigate} noQuick/>
    </div>
  );
}


export const GLOBAL_MODULES = [
  {key:"banks",    label:"Banks",      icon:"bank"},
  {key:"cashbook", label:"Cashbook",   icon:"cashbook"},
  {key:"cheques",  label:"Cheques",    icon:"cheque"},
  {key:"areas",    label:"Area List",  icon:"area"},
  {key:"reports",  label:"Reports",    icon:"reports"},
  {key:"pl_report",label:"Profit & Loss",icon:"trend_bars"},
  {key:"financial",label:"Financial",  icon:"financial"},
  {key:"other",    label:"Other",      icon:"grid"},
  {key:"sysinfo",  label:"System Info",icon:"info"},
  {key:"settings", label:"Settings",   icon:"settings"},
  {key:"shifts",   label:"Shifts",     icon:"grid"},
  {key:"staff",    label:"Staff",      icon:"customers"},
  {key:"audit_log",label:"Audit Log",  icon:"info"},
  {key:"health",label:"Health Check",icon:"info"},
];

export const CUST_QUICK = [
  {key:"cust_bill",   label:"New Bill",         icon:"cart_plus",         color:"#2563EB", bg:"#DBEAFE"},
  {key:"quotation",   label:"Quotation",        icon:"quote",             color:"#6366F1", bg:"#E0E7FF"},
  {key:"daily_act",   label:"Daily Activities", icon:"calendar_check",    color:"#059669", bg:"#D1FAE5"},
  {key:"cust_payment",label:"Customer Payment", icon:"card",              color:"#A855F7", bg:"#F3E8FF"},
  {key:"sale_return", label:"Sale Return",      icon:"return_arrow",      color:"#DC2626", bg:"#FEE2E2"},
  {key:"debit_list",  label:"Debit List",       icon:"arrow_down_circle", color:"#D97706", bg:"#FEF3C7"},
  {key:"credit_list", label:"Credit List",      icon:"arrow_up_circle",   color:"#16A34A", bg:"#DCFCE7"},
  {key:"pl_report",   label:"Profit & Loss",    icon:"trend_bars",        color:"#7C3AED", bg:"#EDE9FE"},
  {key:"financial",   label:"Financial",        icon:"wallet",            color:"#475569", bg:"#F1F5F9"},
];

export const SUP_QUICK = [
  {key:"sup_bill",        label:"Purchase Bill",   icon:"cart_plus",        color:"#2563EB", bg:"#DBEAFE"},
  {key:"sup_po",          label:"Purchase Order",  icon:"quote",            color:"#0F766E", bg:"#CCFBF1"},
  {key:"sup_payment",     label:"Supplier Payment",icon:"card",             color:"#A855F7", bg:"#F3E8FF"},
  {key:"sup_credit",      label:"Supplier Credit", icon:"arrow_up_circle", color:"#16A34A", bg:"#DCFCE7"},
  {key:"purchase_return", label:"Purchase Return", icon:"return_arrow",     color:"#DC2626", bg:"#FEE2E2"},
  {key:"total_suppliers", label:"Total Suppliers", icon:"truck",            color:"#475569", bg:"#F1F5F9"},
];

// setters: other modules cannot assign to an imported variable, so they call these
export function __set_backNotify(v){ backNotify = v; return v; }

