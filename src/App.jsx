// ============================================================
// AryanaSoft Pvt Ltd — Accounting Software
// v1.1 — Fixes: login flicker, React key warning, DB cache
// ============================================================

import { Component, useEffect, useState } from "react";
import { AppShell, ApprovalHost, IdleLock } from "./modules/app-shell.jsx";
import { LoginScreen, SetupWizard } from "./modules/auth-screens.jsx";
import { todayS } from "./modules/dates-entries.jsx";
import { DB } from "./modules/db.jsx";
import { FontLink } from "./modules/layout.jsx";
import { CloudAuth, CloudBoot, NewPasswordScreen } from "./modules/cloud-auth.jsx";
import { SyncBadge } from "./modules/sync-badge.jsx";
import { SuperAdminApp } from "./modules/super-admin.tsx";
import { CLOUD, isAdminSession, onRecovery, restoreSession } from "./lib/cloud.js";
import { SuccessAnimHost, ToastHost } from "./modules/toast.jsx";

// ══════════════════════════════════════════════════════════════
// ROOT
// ══════════════════════════════════════════════════════════════
// Last line of defence: if anything outside a page fails (the frame itself), the person still gets a clear message,
// a one-click backup download and a reload button — data is never touched.
class RootGuard extends Component {
  constructor(p){ super(p); this.state={err:null}; }
  static getDerivedStateFromError(err){ return {err}; }
  componentDidCatch(err){ try{ console.error("[RootGuard]",err); }catch(e){ /* ignore */ } }
  backup(){ try{ const blob=new Blob([DB.exportAll()],{type:"application/json"}); const url=URL.createObjectURL(blob); const a=document.createElement("a"); a.href=url; a.download=`aryanasoft-backup-${todayS()}.json`; document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url); }catch(e){ alert("Backup could not be created: "+(e&&e.message||e)); } }
  render(){
    const {err}=this.state; if(!err) return this.props.children;
    const txt=String(err&&err.stack||err&&err.message||err).split("\n").slice(0,6).join("\n");
    const btn={height:36,padding:"0 18px",borderRadius:8,fontSize:13.5,fontWeight:600,cursor:"pointer"};
    return (
      <div data-pt="root-guard" style={{minHeight:"100vh",display:"flex",alignItems:"center",justifyContent:"center",background:"#F1F5F9",padding:16}}>
        <div style={{maxWidth:560,width:"100%",background:"#fff",border:"1px solid #FECACA",borderRadius:12,padding:"24px 26px"}}>
          <div style={{fontSize:18,fontWeight:700,color:"#B91C1C",marginBottom:6}}>Something went wrong</div>
          <div style={{fontSize:13.5,color:"#475569",marginBottom:14,lineHeight:1.55}}>Your data is safe and was not changed. Download a backup first if you like, then reload the software. If this keeps happening, copy the details below and send them to support.</div>
          <pre style={{fontSize:12,background:"#F8FAFC",border:"1px solid #E2E8F0",borderRadius:6,padding:10,whiteSpace:"pre-wrap",wordBreak:"break-word",maxHeight:150,overflow:"auto",marginBottom:14}}>{txt}</pre>
          <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
            <button type="button" data-pt="root-backup" onClick={()=>this.backup()} style={{...btn,border:"1px solid #CBD5E1",background:"#fff",color:"#0F172A"}}>Download Backup</button>
            <button type="button" data-pt="root-reload" onClick={()=>window.location.reload()} style={{...btn,border:"none",background:"#2563EB",color:"#fff"}}>Reload Software</button>
          </div>
        </div>
      </div>
    );
  }
}

// One click, one save: a second click on the same Save/Submit/Confirm button within 0.8s is ignored everywhere in the software.
const SAVE_BTN_RE=/^\s*(submit|save|confirm|finali[sz]e|record|post|update|receive|pay)\b/i;

function installDoubleClickGuard(){
  if(typeof document==="undefined"||window.__as_dbl_guard) return; window.__as_dbl_guard=true;
  document.addEventListener("click",e=>{
    const b=e.target&&e.target.closest&&e.target.closest("button"); if(!b) return;
    const isSave=(b.getAttribute("data-pt")==="submit")||SAVE_BTN_RE.test(b.innerText||"");
    if(!isSave) return;
    const now=Date.now(); if(b.__asLast&&now-b.__asLast<800){ e.stopPropagation(); e.preventDefault(); return; }
    b.__asLast=now;
  },true);
}

export default function App() {
  const [screen,setScreen] = useState(()=>CLOUD?"boot":(DB.isSetup()?"login":"setup"));
  useEffect(()=>{ installDoubleClickGuard(); },[]);
  // Cloud mode: purana login session wapas lana + "password reset" email ka link pakarna
  useEffect(()=>{
    if(!CLOUD) return; let off=false;
    const un=onRecovery(()=>{ if(!off) setScreen("newpass"); });
    restoreSession().then(ctx=>{ if(!off) setScreen(s=>s==="newpass"?s:(ctx?(isAdminSession()?"admin":"app"):"clogin")); }).catch(()=>{ if(!off) setScreen(s=>s==="newpass"?s:"clogin"); });
    return ()=>{ off=true; un(); };
  },[]);
  return (
    <RootGuard>
    <>
      <FontLink/>
      {screen==="boot" && <CloudBoot/>}
      {screen==="clogin" && <CloudAuth onLogin={()=>setScreen(isAdminSession()?"admin":"app")}/>}
      {screen==="admin" && <SuperAdminApp/>}
      {screen==="newpass" && <NewPasswordScreen onDone={()=>window.location.replace(window.location.origin)}/>}
      {screen==="setup" && <SetupWizard onDone={()=>setScreen("login")}/>}
      {screen==="login" && <LoginScreen onLogin={()=>setScreen("app")}/>}
      {screen==="app"   && <div className="num-font" style={{display:"contents"}}><ToastHost/><SyncBadge/><SuccessAnimHost/><ApprovalHost/><IdleLock/><AppShell/></div>}
    </>
    </RootGuard>
  );
}
