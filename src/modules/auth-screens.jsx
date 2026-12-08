// AryanaSoft: module "auth-screens" (auto-split from the original single file; code unchanged)

import { CalendarCheck, Coins, Eye, EyeOff, LockKeyhole, Mail, MapPin, Phone, ShieldCheck, Store, UserRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { authFailed, authLockLeft, authReset, normUser, passwordIssue, passwordStrength, takePendingRecKey } from "./auth-crypto.jsx";
import { genId } from "./dates-entries.jsx";
import { DB } from "./db.jsx";
import { AS_LOGO_ICON, C } from "./layout.jsx";
import { setCurrentUser, staffList, staffLog, staffLogin } from "./permissions.jsx";
import { Btn, Modal } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// SETUP WIZARD
// ══════════════════════════════════════════════════════════════
// Defined at module level so its identity is stable — if it lived inside SetupWizard,
// every keystroke would remount the inputs (focus lost / autoFocus re-fired on Shop Name).
function WizField({label,icon,children}) {
  return (
    <>
      <div className="lg-lbl">{label}</div>
      <div style={{position:"relative",marginBottom:16}}>{icon}{children}</div>
    </>
  );
}


export function SetupWizard({onDone}) {
  const [step,setStep]       = useState(1);
  const [company,setCompany] = useState({name:"",address:"",phone:"",email:"",currency:"Rs."});
  const [auth,setAuth]       = useState({username:"admin",password:"",confirm:""});
  const [inv,setInv]         = useState({method:"fifo",fyMonth:"1"});
  const [err,setErr]         = useState("");
  const [recKey,setRecKey]   = useState("");
  const [showPw,setShowPw]   = useState(false);

  function next() {
    if(step===1){
      if(!company.name.trim()){setErr("Company name is required");return;}
      setErr(""); setStep(2);
    } else if(step===2){
      setErr(""); setStep(3);
    } else {
      if(!auth.username.trim()){setErr("Username required");return;}
      { const pi=passwordIssue(auth.password,auth.username); if(pi){setErr(pi);return;} }
      if(auth.password!==auth.confirm){setErr("Passwords do not match");return;}
      const rkey=DB.setup({...company,fyStartMonth:parseInt(inv.fyMonth)||1},normUser(auth.username),auth.password);
      if(inv.method==="avg") DB.set("cost_method_log",[{id:genId(),effective:"1970-01-01",method:"avg",from:"fifo",at:new Date().toISOString(),by:normUser(auth.username)}]);
      setRecKey(rkey);
    }
  }

  const H = 680;   // both sides use the same fixed height so every row lines up
  const setC = (f,v)=>setCompany(p=>({...p,[f]:v}));
  const setA = (f,v)=>setAuth(p=>({...p,[f]:v}));
  const ico  = {size:18,color:"#38bdf8",strokeWidth:1.9,style:{position:"absolute",left:15,top:14}};
  const Field = WizField;

  if(recKey) return (
    <div className="lg-wrap">
      <AuthBrandPanel h={H}/>
      <div className="lg-right">
        <div className="lg-inner" style={{height:H}}>
          <RecoveryKeyPanel keyText={recKey} btn="Continue to Sign In" onDone={onDone}/>
        </div>
      </div>
    </div>
  );

  return (
    <div className="lg-wrap">
      <AuthBrandPanel h={H}/>

      <div className="lg-right">
        <div className="lg-inner" style={{height:H}}
          onKeyDown={e=>{ if(e.key==="Enter") next(); }}>
          <div className="lg-logo">
            <div style={{width:156,height:156,borderRadius:10,display:"flex",alignItems:"center",justifyContent:"center",
              border:"1px dashed #0ea5e9",background:"rgba(14,165,233,0.06)"}}>
              <Store size={64} color="#38bdf8" strokeWidth={1.8}/>
            </div>
          </div>
          <div className="lg-title lg-shop" style={{color:"#fff"}}>{step===1 ? "Shop Setup" : step===2 ? "Inventory Setup" : "Create Login"}</div>
          <div className="lg-sub">
            <div style={{height:22,display:"flex",alignItems:"center",fontSize:12.5,color:"#64748b",textAlign:"center"}}>
              {step===1 ? "Step 1 of 3 — Enter your shop details" : step===2 ? "Step 2 of 3 — Choose how stock is costed" : "Step 3 of 3 — Set your username and password"}</div>
            <div style={{width:200,height:3,borderRadius:99,background:"#1e293b",marginTop:8}}>
              <div style={{height:"100%",width:step===1?"33%":step===2?"66%":"100%",background:"#0ea5e9",borderRadius:99,transition:"width .3s ease"}}/>
            </div>
          </div>

          <div className="lg-col">
            {step===1 ? (
              <>
                <Field label="Shop Name *" icon={<Store {...ico}/>}>
                  <input className="lg-in" value={company.name} onChange={e=>{setC("name",e.target.value);setErr("");}}
                    placeholder="Enter shop name" autoFocus={typeof window!=="undefined" && window.innerWidth>800}/>
                </Field>
                <Field label="Address" icon={<MapPin {...ico}/>}>
                  <input className="lg-in" value={company.address} onChange={e=>setC("address",e.target.value)} placeholder="Enter address"/>
                </Field>
                <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12}}>
                  <div>
                    <Field label="Phone" icon={<Phone {...ico}/>}>
                      <input className="lg-in" value={company.phone} onChange={e=>setC("phone",e.target.value)} placeholder="Phone number"/>
                    </Field>
                  </div>
                  <div>
                    <Field label="Email" icon={<Mail {...ico}/>}>
                      <input className="lg-in" type="email" value={company.email} onChange={e=>setC("email",e.target.value)} placeholder="Email"/>
                    </Field>
                  </div>
                </div>
                <Field label="Currency" icon={<Coins {...ico}/>}>
                  <select className="lg-in" value={company.currency} onChange={e=>setC("currency",e.target.value)}>
                    <option>Rs.</option><option>USD</option><option>EUR</option><option>AED</option>
                  </select>
                </Field>
              </>
            ) : step===2 ? (
              <>
                <Field label="Costing Method" icon={<Coins {...ico}/>}>
                  <select className="lg-in" value={inv.method} onChange={e=>setInv(p=>({...p,method:e.target.value}))}>
                    <option value="fifo">FIFO (First In, First Out)</option><option value="avg">Average Cost</option>
                  </select>
                </Field>
                <Field label="Financial Year Starts" icon={<CalendarCheck {...ico}/>}>
                  <select className="lg-in" value={inv.fyMonth} onChange={e=>setInv(p=>({...p,fyMonth:e.target.value}))}>
                    {["January","February","March","April","May","June","July","August","September","October","November","December"].map((m,i)=><option key={m} value={i+1}>{m}</option>)}
                  </select>
                </Field>
              </>
            ) : (
              <>
                <Field label="Username" icon={<UserRound {...ico}/>}>
                  <input className="lg-in" value={auth.username} onChange={e=>{setA("username",e.target.value);setErr("");}}
                    placeholder="Enter username" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false}/>
                </Field>
                <Field label="Password" icon={<LockKeyhole {...ico}/>}>
                  <input className="lg-in" type={showPw?"text":"password"} value={auth.password} onChange={e=>{setA("password",e.target.value);setErr("");}}
                    placeholder="At least 6 characters" autoComplete="new-password" autoCapitalize="none" autoCorrect="off" spellCheck={false}/>
                  <button type="button" onClick={()=>setShowPw(v=>!v)} title={showPw?"Hide password":"Show password"} tabIndex={-1}
                    style={{position:"absolute",right:10,top:9,width:30,height:30,border:"none",background:"transparent",cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center"}}>
                    {showPw?<EyeOff size={18} color="#64748b"/>:<Eye size={18} color="#64748b"/>}
                  </button>
                </Field>
                <div style={{marginTop:-10,marginBottom:12}}><PwMeter pass={auth.password}/></div>
                <Field label="Confirm Password" icon={<ShieldCheck {...ico}/>}>
                  <input className="lg-in" type={showPw?"text":"password"} value={auth.confirm} onChange={e=>{setA("confirm",e.target.value);setErr("");}}
                    placeholder="Re-enter password" autoComplete="new-password" autoCapitalize="none" autoCorrect="off" spellCheck={false}/>
                </Field>
              </>
            )}

            {err && <div style={{marginBottom:14,padding:"9px 12px",borderRadius:8,fontSize:13,
              background:"rgba(239,68,68,0.12)",border:"1px solid rgba(239,68,68,0.35)",color:"#fca5a5"}}>{err}</div>}
            <div style={{display:"flex",gap:10,marginTop:4}}>
              {step>1 && <button className="lg-btn-ghost" onClick={()=>{setStep(step-1);setErr("");}}>← Back</button>}
              <button className="lg-btn" onClick={next}>{step<3 ? "Next →" : "Create & Launch"}</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}


// Left brand panel shared by the Login screen and the first-run Setup Wizard
export function AuthBrandPanel({h}) {
  return (
      <div className="lg-left">
        <div className="lg-inner" style={h?{height:h}:undefined}>
          <div className="lg-logo">
            <img src={AS_LOGO_ICON} alt="AryanaSoft" style={{height:156,width:"auto",display:"block",filter:"drop-shadow(0 0 22px rgba(56,189,248,0.35))"}}/>
          </div>
          <div className="lg-title" style={{background:"linear-gradient(90deg,#a5f3fc,#38bdf8)",WebkitBackgroundClip:"text",
            backgroundClip:"text",WebkitTextFillColor:"transparent",color:"#7dd3fc"}}>ARYANASOFT COMPANY</div>
          <div className="lg-sub">
            <div style={{height:22,display:"flex",alignItems:"center",gap:12}}>
              <span style={{width:28,height:1.5,background:"#38bdf8"}}/>
              <span style={{fontSize:12,fontWeight:700,letterSpacing:"3.2px",color:"#38bdf8",textAlign:"center"}}>ACCOUNTING SYSTEM SOLUTION</span>
              <span style={{width:28,height:1.5,background:"#38bdf8"}}/>
            </div>
            <div style={{marginTop:8,fontSize:11.5,letterSpacing:"2.4px",color:"#94a3b8",textAlign:"center"}}>SMART IDEAS · DIGITAL GROWTH</div>
          </div>

          <div className="lg-col">
            <div className="lg-lbl" style={{color:"#38bdf8"}}>Address</div>
            <div className="lg-val"><div><MapPin size={17} color="#38bdf8" strokeWidth={1.9}/>Pol-e-alam Logar, Afghanistan</div></div>
            <div className="lg-lbl" style={{color:"#38bdf8"}}>Contact</div>
            <div className="lg-val">
              <div>
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#25D366" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-label="WhatsApp">
                  <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>
                  <g transform="translate(6.96 6.96) scale(0.42)"><path strokeWidth="4.4" d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></g>
                </svg>+93 748109584</div>
              <div><Phone size={17} color="#38bdf8" strokeWidth={1.9}/>+93 771029709</div>
            </div>
          </div>
        </div>
      </div>
  );
}


// ── Bottom bar helpers ───────────────────────────────────────
export function WaIcon({size=14,color="#25D366"}){
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-label="WhatsApp" style={{flexShrink:0}}>
      <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>
      <g transform="translate(6.96 6.96) scale(0.42)"><path strokeWidth="4.4" d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></g>
    </svg>
  );
}

const SOFTWARE_TERMS = [
  ["License","AryanaSoft Accounting Software is licensed to the shop that purchased it, not sold. The licence is for use in that business only. Copying, reselling, sharing or reverse-engineering the software is not allowed."],
  ["Free Help Center","Help Center support is free for 5 months from the date the software is delivered. After that period, support and any new work are charged at AryanaSoft's service rates."],
  ["Your Data and Backups","The software works offline and all data stays on your own computer. Taking regular backups (Settings > Backup) is the shop owner's responsibility. AryanaSoft is not responsible for data lost because of a missing backup, a damaged computer or a deleted browser or app storage."],
  ["Accuracy of Reports","Reports and balances are calculated from the entries you make. Please review important figures before making business, tax or legal decisions."],
  ["Updates","New versions may add or change features. Updates may be provided free or paid, as announced by AryanaSoft."],
  ["Limit of Liability","AryanaSoft's responsibility for any loss that arises from using the software is limited to the amount paid for the software."],
  ["Contact","AryanaSoft Pvt. Ltd, Pol-e-alam Logar, Afghanistan. WhatsApp +93 748109584, Phone +93 771029709."],
];

export function TermsModal({onClose}){
  return (
    <Modal title="Terms & Conditions" onClose={onClose} width={560}>
      <div style={{fontSize:13,color:C.slate[400],marginBottom:12}}>AryanaSoft Pvt. Ltd · Accounting System Solution · v1.1</div>
      <div style={{display:"flex",flexDirection:"column",gap:12,maxHeight:"60vh",overflow:"auto",paddingRight:4}}>
        {SOFTWARE_TERMS.map(([h,t],i)=>(
          <div key={h}>
            <div style={{fontSize:13,fontWeight:700,color:C.slate[700],marginBottom:3}}>{i+1}. {h}</div>
            <div style={{fontSize:13,color:C.slate[500],lineHeight:1.6}}>{t}</div>
          </div>
        ))}
      </div>
      <div style={{display:"flex",justifyContent:"flex-end",marginTop:16,paddingTop:14,borderTop:`1px solid ${C.slate[100]}`}}>
        <Btn onClick={onClose} variant="ghost">Close</Btn>
      </div>
    </Modal>
  );
}


// ══════════════════════════════════════════════════════════════
// LOGIN — FIX: useState with lazy init, no DB calls on render
// ══════════════════════════════════════════════════════════════
// Shown once: the Recovery Key is the only way back in if the password is forgotten
function RecoveryKeyPanel({keyText,onDone,title,note,btn}) {
  const [saved,setSaved]   = useState(false);
  const [copied,setCopied] = useState(false);
  const copy = () => { try{ navigator.clipboard.writeText(keyText); setCopied(true); }catch(e){ /* clipboard unavailable */ } };
  const download = () => {
    const blob=new Blob([`AryanaSoft Recovery Key\n\n${keyText}\n\nKeep this key in a safe place. It is the only way to reset the password if it is forgotten.\n`],{type:"text/plain"});
    const url=URL.createObjectURL(blob); const a=document.createElement("a"); a.href=url; a.download="AryanaSoft-Recovery-Key.txt"; a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  return (
    <div className="lg-col">
      <div style={{fontSize:17,fontWeight:700,color:"#fff",marginBottom:6,textAlign:"center"}}>{title||"Save Your Recovery Key"}</div>
      <div style={{fontSize:13,color:"#94a3b8",marginBottom:14,textAlign:"center",lineHeight:1.5}}>
        {note||"If you forget your password, this key is the only way to reset it. Save it now — it will not be shown again."}
      </div>
      <div style={{fontFamily:"'Inter',system-ui,sans-serif",fontSize:22,fontWeight:700,letterSpacing:2,color:"#7dd3fc",textAlign:"center",
        background:"rgba(14,165,233,0.08)",border:"1px dashed #0ea5e9",borderRadius:10,padding:"16px 8px",marginBottom:12,userSelect:"all"}}>{keyText}</div>
      <div style={{display:"flex",gap:10,marginBottom:14}}>
        <button className="lg-btn-ghost" style={{flex:1}} onClick={copy}>{copied?"Copied ✓":"Copy"}</button>
        <button className="lg-btn-ghost" style={{flex:1}} onClick={download}>Download</button>
      </div>
      <label style={{display:"flex",alignItems:"center",gap:8,fontSize:13,color:"#cbd5e1",marginBottom:14,cursor:"pointer"}}>
        <input type="checkbox" checked={saved} onChange={e=>setSaved(e.target.checked)}/> I have saved my recovery key
      </label>
      <button className="lg-btn" disabled={!saved} onClick={onDone} style={saved?undefined:{opacity:0.5,cursor:"not-allowed"}}>{btn||"Continue"}</button>
    </div>
  );
}


export function LoginScreen({onLogin}) {
  const [u,setU]         = useState("");
  const [p,setP]         = useState("");
  const [err,setErr]     = useState("");
  const [loading,setLoading] = useState(false);
  const [showPw,setShowPw]   = useState(false);
  const [mode,setMode]       = useState("login");      // login | recover | key
  const [recKey,setRecKey]   = useState("");
  const [afterReset,setAfterReset] = useState(false);
  const [rk,setRk]           = useState({key:"",pass:"",confirm:""});
  const [left,setLeft]       = useState(()=>authLockLeft());

  // Read company once — not on every keystroke
  const company = useRef(DB.getObj("company")).current;

  useEffect(()=>{
    if(left<=0) return;
    const t=setInterval(()=>{ const l=authLockLeft(); setLeft(l); if(l<=0) setErr(""); },1000);
    return ()=>clearInterval(t);
  },[left>0]);

  function failed(msg){
    authFailed(); const l=authLockLeft(); setLeft(l); setLoading(false);
    setErr(l>0?"":msg);
  }
  function login() {
    if(authLockLeft()>0){ setLeft(authLockLeft()); return; }
    if(!u.trim()||!p){setErr("Enter username and password");return;}
    setLoading(true);
    setTimeout(()=>{
      setCurrentUser(null);
      const own=DB.checkLogin(u,p); const su=own?null:staffLogin(u,p);
      if(su){
        authReset(); DB.set("staff_users",staffList().map(x=>x.id===su.id?{...x,lastLogin:new Date().toISOString()}:x)); setCurrentUser(su.id); staffLog("login","Signed in"); onLogin();
      }
      else if(own) {
        authReset();
        const k=takePendingRecKey();
        if(k){ setRecKey(k); setAfterReset(false); setMode("key"); setLoading(false); }
        else onLogin();
      }
      else failed("Invalid username or password");
    },350);
  }
  function recover() {
    if(authLockLeft()>0){ setLeft(authLockLeft()); return; }
    if(!rk.key.trim()){ setErr("Enter your recovery key"); return; }
    const pi=passwordIssue(rk.pass,DB.getObj("auth").username); if(pi){ setErr(pi); return; }
    if(rk.pass!==rk.confirm){ setErr("Passwords do not match"); return; }
    setLoading(true);
    setTimeout(()=>{
      const res=DB.resetWithRecovery(rk.key,rk.pass);
      if(res.ok){ authReset(); setRecKey(res.key); setAfterReset(true); setMode("key"); setRk({key:"",pass:"",confirm:""}); setLoading(false); }
      else failed(res.error);
    },350);
  }

  const noAuto = {autoCapitalize:"none",autoCorrect:"off",spellCheck:false};
  const eye = (
    <button type="button" onClick={()=>setShowPw(v=>!v)} title={showPw?"Hide password":"Show password"} tabIndex={-1}
      style={{position:"absolute",right:10,top:9,width:30,height:30,border:"none",background:"transparent",cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center"}}>
      {showPw?<EyeOff size={18} color="#64748b"/>:<Eye size={18} color="#64748b"/>}
    </button>);
  const lockBox = left>0 && <div style={{marginBottom:14,padding:"9px 12px",borderRadius:8,fontSize:13,
    background:"rgba(245,158,11,0.12)",border:"1px solid rgba(245,158,11,0.35)",color:"#fcd34d"}}>Too many wrong attempts. Try again in {left} second{left===1?"":"s"}.</div>;
  const errBox = err && <div style={{marginBottom:14,padding:"9px 12px",borderRadius:8,fontSize:13,
    background:"rgba(239,68,68,0.12)",border:"1px solid rgba(239,68,68,0.35)",color:"#fca5a5"}}>{err}</div>;
  const ico = {size:18,color:"#38bdf8",strokeWidth:1.9,style:{position:"absolute",left:15,top:14}};

  return (
    <div className="lg-wrap">
      <AuthBrandPanel/>

      {/* RIGHT — shop logo, name and login form */}
      <div className="lg-right">
        <div className="lg-inner" onKeyDown={e=>{ if(e.key==="Enter" && !loading && mode==="login") login(); }}>
          <div className="lg-logo">
            <div style={{width:156,height:156,borderRadius:10,overflow:"hidden",display:"flex",alignItems:"center",justifyContent:"center",
              border:company.logo?"none":"1px dashed #0ea5e9",background:company.logo?"transparent":"rgba(14,165,233,0.06)"}}>
              {company.logo
                ? <img src={company.logo} alt="logo" style={{width:"100%",height:"100%",objectFit:"contain"}}/>
                : <Store size={64} color="#38bdf8" strokeWidth={1.8}/>}
            </div>
          </div>
          <div className="lg-title lg-shop" style={{color:"#fff"}}>
            {company.name || "Shopkeeper Portal"}</div>
          <div className="lg-sub">
            <div style={{height:22,display:"flex",alignItems:"center",fontSize:12.5,color:"#64748b",textAlign:"center"}}>
              {mode==="recover" ? "Reset your password with the recovery key" : "Enter Password to get access your software"}</div>
          </div>

          {mode==="key" ? (
            <RecoveryKeyPanel keyText={recKey}
              title={afterReset?"Password Changed — New Recovery Key":"Save Your Recovery Key"}
              note={afterReset?"Your old recovery key no longer works. Save this new key now — it will not be shown again.":undefined}
              btn={afterReset?"Back to Sign In":"Continue to Software"}
              onDone={()=>{ if(afterReset){ setMode("login"); setErr(""); } else onLogin(); }}/>
          ) : mode==="recover" ? (
            <div className="lg-col">
              <div className="lg-lbl">Recovery Key</div>
              <div style={{position:"relative",marginBottom:16}}>
                <ShieldCheck {...ico}/>
                <input className="lg-in" value={rk.key} onChange={e=>{setRk(x=>({...x,key:e.target.value}));setErr("");}}
                  placeholder="XXXX-XXXX-XXXX-XXXX" autoComplete="off" {...noAuto}/>
              </div>
              <div className="lg-lbl">New Password</div>
              <div style={{position:"relative",marginBottom:6}}>
                <LockKeyhole {...ico}/>
                <input className="lg-in" type={showPw?"text":"password"} value={rk.pass} onChange={e=>{setRk(x=>({...x,pass:e.target.value}));setErr("");}}
                  placeholder="New password" autoComplete="new-password" {...noAuto}/>
                {eye}
              </div>
              <PwMeter pass={rk.pass}/>
              <div className="lg-lbl" style={{marginTop:10}}>Confirm Password</div>
              <div style={{position:"relative",marginBottom:20}}>
                <LockKeyhole {...ico}/>
                <input className="lg-in" type={showPw?"text":"password"} value={rk.confirm} onChange={e=>{setRk(x=>({...x,confirm:e.target.value}));setErr("");}}
                  placeholder="Re-enter password" autoComplete="new-password" {...noAuto}/>
              </div>
              {lockBox}{errBox}
              <div style={{display:"flex",gap:10}}>
                <button className="lg-btn-ghost" onClick={()=>{setMode("login");setErr("");}}>← Back</button>
                <button className="lg-btn" onClick={recover} disabled={loading||left>0} style={(loading||left>0)?{opacity:0.7}:undefined}>
                  {loading ? "Checking…" : "Reset Password"}
                </button>
              </div>
            </div>
          ) : (
          <div className="lg-col">
            <div className="lg-lbl">Username</div>
            <div style={{position:"relative",marginBottom:16}}>
              <UserRound size={18} color="#38bdf8" strokeWidth={1.9} style={{position:"absolute",left:15,top:14}}/>
              <input className="lg-in" value={u} onChange={e=>{setU(e.target.value);setErr("");}}
                placeholder="Enter username" autoComplete="username" {...noAuto} autoFocus={typeof window!=="undefined" && window.innerWidth>800}/>
            </div>
            <div className="lg-lbl">Password</div>
            <div style={{position:"relative",marginBottom:20}}>
              <LockKeyhole size={18} color="#38bdf8" strokeWidth={1.9} style={{position:"absolute",left:15,top:14}}/>
              <input className="lg-in" type={showPw?"text":"password"} value={p} onChange={e=>{setP(e.target.value);setErr("");}}
                placeholder="Enter password" autoComplete="current-password" {...noAuto}/>
              {eye}
            </div>
            {lockBox}{errBox}
            <button className="lg-btn" onClick={login} disabled={loading||left>0}
              style={(loading||left>0)?{opacity:0.7,cursor:loading?"wait":"not-allowed"}:undefined}>
              {loading ? "Signing in…" : "Sign In to Software"}
            </button>
            <div style={{textAlign:"center",marginTop:14}}>
              <span onClick={()=>{setMode("recover");setErr("");}} style={{fontSize:13,color:"#38bdf8",cursor:"pointer",textDecoration:"underline",textUnderlineOffset:3}}>Forgot password?</span>
            </div>
          </div>
          )}
        </div>
      </div>
    </div>
  );
}


// Small strength bar shown under new-password fields (dark Login/Setup screens)
function PwMeter({pass}) {
  const st=passwordStrength(pass);
  if(!pass) return null;
  const col=st.score===1?"#f87171":st.score===2?"#fbbf24":"#4ade80";
  return (
    <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:2}}>
      <div style={{flex:1,display:"flex",gap:4}}>
        {[1,2,3].map(i=><div key={i} style={{flex:1,height:4,borderRadius:2,background:i<=st.score?col:"rgba(148,163,184,0.25)"}}/>)}
      </div>
      <span style={{fontSize:12,fontWeight:600,color:col,minWidth:38}}>{st.label}</span>
    </div>);
}
