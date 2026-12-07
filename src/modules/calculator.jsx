// AryanaSoft: module "calculator" (auto-split from the original single file; code unchanged)

import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { genId, todayS } from "./dates-entries.jsx";
import { DB } from "./db.jsx";
import { PName } from "./format-utils.jsx";
import { C } from "./layout.jsx";
import { playConfirmSound } from "./sounds-discounts.jsx";
import { Modal } from "./ui-kit.jsx";

// ── CALCULATOR POPUP — classic layout, self-contained (no shared state with AppShell) ──
export const CALC_OPT_DEFAULTS={history:true,memory:true,tax:true,taxRate:18,sound:false};

const calcOpts=()=>({...CALC_OPT_DEFAULTS,...(DB.getObj("company").calcOpts||{})});

let CALC_HIST=[];
 let CALC_MEM=0;
 let CALC_POS=null;
      // kept for the whole session, so closing the popup loses nothing
const calcRound=n=>Math.round((n+Number.EPSILON)*1e10)/1e10;

const calcStr=n=>{ const r=calcRound(n); const s=String(r); return /e/i.test(s)?String(Number(r.toPrecision(12))):s; };

const calcFmt=s=>{
  const str=String(s); if(!/^-?\d*\.?\d*$/.test(str)) return str;
  const neg=str.startsWith("-"); const body=neg?str.slice(1):str; const [i,f]=body.split(".");
  return (neg?"-":"")+(i||"0").replace(/\B(?=(\d{3})+(?!\d))/g,",")+(f!==undefined?"."+f:"");
};

const calcCompute=(a,b,op)=>op==="+"?a+b:op==="−"?a-b:op==="×"?a*b:op==="÷"?(b===0?null:a/b):b;

let CALC_AUDIO=null;

const calcClick=()=>{ try{ const AC=window.AudioContext||window.webkitAudioContext; if(!AC) return; CALC_AUDIO=CALC_AUDIO||new AC();
  const o=CALC_AUDIO.createOscillator(), g=CALC_AUDIO.createGain(); o.frequency.value=900; g.gain.value=0.04; o.connect(g); g.connect(CALC_AUDIO.destination); o.start(); o.stop(CALC_AUDIO.currentTime+0.025); }catch(e){ /* sound is optional */ } };


export function CalcPopup({ onClose }) {
  const opts=calcOpts();
  const [disp,setDisp]=useState("0"); const [prev,setPrev]=useState(null); const [op,setOp]=useState(null);
  const [waiting,setWaiting]=useState(false); const [fresh,setFresh]=useState(false);   // fresh: next digit starts a new number
  const [tape,setTape]=useState(""); const [err,setErr]=useState("");
  const [hist,setHist]=useState(()=>CALC_HIST); const [mem,setMem]=useState(()=>CALC_MEM); const [showHist,setShowHist]=useState(false);
  const [copied,setCopied]=useState(false);
  const [pos,setPos]=useState(()=>CALC_POS||{x:Math.max(8,(typeof window!=="undefined"?window.innerWidth:1200)-340),y:56});
  const W=300;
  const cur=()=>parseFloat(disp)||0;
  const addHist=(expr,res)=>{ const h=[{expr,res},...CALC_HIST].slice(0,10); CALC_HIST=h; setHist(h); };
  const setMemory=v=>{ CALC_MEM=calcRound(v); setMem(CALC_MEM); };
  const showResult=(n,tp)=>{ setDisp(calcStr(n)); setTape(tp); setFresh(true); setWaiting(false); };
  const fail=()=>{ setErr("Cannot divide by zero"); setDisp("0"); setPrev(null); setOp(null); setTape(""); setFresh(true); setWaiting(false); };

  const digit=d=>{ if(err) setErr(""); if(waiting||fresh||err){ setDisp(String(d)); setWaiting(false); setFresh(false); if(fresh&&!op) setTape(""); }
    else setDisp(x=>x==="0"?String(d):(x.replace(/[-.]/g,"").length>=15?x:x+d)); };
  const dot=()=>{ if(err) setErr(""); if(waiting||fresh||err){ setDisp("0."); setWaiting(false); setFresh(false); if(fresh&&!op) setTape(""); } else if(!disp.includes(".")) setDisp(x=>x+"."); };
  const clearAll=()=>{ setDisp("0"); setPrev(null); setOp(null); setWaiting(false); setFresh(false); setTape(""); setErr(""); };
  const clearEntry=()=>{ setErr(""); setDisp("0"); setWaiting(false); setFresh(false); };
  const backspace=()=>{ if(fresh||waiting||err){ if(err) setErr(""); return; } setDisp(x=>x.length>1&&!(x.length===2&&x.startsWith("-"))?x.slice(0,-1):"0"); };
  const negate=()=>{ setDisp(x=>x==="0"?x:(x.startsWith("-")?x.slice(1):"-"+x)); };
  const pickOp=o=>{
    if(err) setErr("");
    const c=cur();
    if(op&&prev!=null&&!waiting){ const r=calcCompute(prev,c,op); if(r==null){ fail(); return; } setPrev(r); setDisp(calcStr(r)); setTape(`${calcFmt(calcStr(r))} ${o}`); }
    else if(op&&waiting){ setTape(`${calcFmt(calcStr(prev))} ${o}`); }
    else { setPrev(c); setTape(`${calcFmt(calcStr(c))} ${o}`); }
    setOp(o); setWaiting(true); setFresh(false);
  };
  const equals=()=>{
    if(op==null||prev==null) return;
    const b=cur(); const r=calcCompute(prev,b,op); if(r==null){ fail(); return; }
    const ex=`${calcFmt(calcStr(prev))} ${op} ${calcFmt(calcStr(b))}`;
    addHist(ex,calcStr(r)); showResult(r,`${ex} =`); setPrev(null); setOp(null);
  };
  // Shopkeeper percent: 500 + 10% = 550, 500 − 10% = 450, 500 × 10% = 50, 10% alone = 0.1
  const percent=()=>{ const c=cur(); const v=(op&&prev!=null&&(op==="+"||op==="−"))?prev*c/100:c/100; setDisp(calcStr(v)); setWaiting(false); setFresh(false); };
  const tax=sign=>{ const c=cur(); const r=sign>0?c*(1+opts.taxRate/100):c/(1+opts.taxRate/100);
    const ex=`${calcFmt(calcStr(c))} ${sign>0?"+":"−"} ${opts.taxRate}% tax`; addHist(ex,calcStr(r)); showResult(r,`${ex} =`); setPrev(null); setOp(null); };
  const memAct=a=>{ const c=cur(); if(a==="mc") setMemory(0); else if(a==="mr"){ setDisp(calcStr(CALC_MEM)); setWaiting(false); setFresh(true); } else if(a==="m+") { setMemory(CALC_MEM+c); setFresh(true); } else { setMemory(CALC_MEM-c); setFresh(true); } };
  const copy=()=>{ try{ navigator.clipboard.writeText(disp); setCopied(true); setTimeout(()=>setCopied(false),1000); }catch(e){ /* clipboard may be blocked */ } };

  // keyboard: only when the user is not typing in a form field
  const api=useRef({}); api.current={digit,dot,pickOp,equals,backspace,clearAll,percent,onClose,sound:opts.sound};
  useEffect(()=>{
    const h=e=>{
      const t=e.target; if(t&&(/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)||t.isContentEditable)) return;
      if(e.ctrlKey||e.metaKey||e.altKey) return;
      const k=e.key; const a=api.current; let used=true;
      if(/^[0-9]$/.test(k)) a.digit(k); else if(k==="."||k===",") a.dot();
      else if(k==="+") a.pickOp("+"); else if(k==="-") a.pickOp("−"); else if(k==="*"||k==="x"||k==="X") a.pickOp("×"); else if(k==="/") a.pickOp("÷");
      else if(k==="Enter"||k==="=") a.equals(); else if(k==="Backspace") a.backspace(); else if(k==="Escape") a.clearAll(); else if(k==="%") a.percent();
      else used=false;
      if(used){ e.preventDefault(); e.stopPropagation(); if(a.sound) calcClick(); }
    };
    window.addEventListener("keydown",h,true); return ()=>window.removeEventListener("keydown",h,true);
  },[]);
  // drag by the title bar
  const startDrag=e=>{
    if(e.target.closest("button")) return;
    const sx=e.clientX-pos.x, sy=e.clientY-pos.y;
    const mv=ev=>{ const np={x:Math.min(Math.max(0,ev.clientX-sx),window.innerWidth-W),y:Math.min(Math.max(0,ev.clientY-sy),window.innerHeight-60)}; CALC_POS=np; setPos(np); };
    const up=()=>{ window.removeEventListener("pointermove",mv); window.removeEventListener("pointerup",up); window.removeEventListener("pointercancel",up); };
    window.addEventListener("pointermove",mv); window.addEventListener("pointerup",up); window.addEventListener("pointercancel",up);
  };

  const press=fn=>()=>{ if(opts.sound) calcClick(); fn(); };
  const base={border:"1px solid #cfd6df",borderRadius:4,height:42,fontSize:17,fontWeight:600,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",fontFamily:"inherit",touchAction:"manipulation",userSelect:"none",WebkitUserSelect:"none",WebkitTouchCallout:"none",WebkitTapHighlightColor:"transparent"};
  const num={...base,background:"#fff",color:"var(--as-text)"};
  const opB=a=>({...base,background:a?"#1769e0":"#e8eef7",color:a?"#fff":"#0b4aa8"});
  const fn={...base,background:"#f1f3f6",color:"var(--as-text-2)"};
  const del={...base,background:"#fdeaea",color:"#b91c1c"};
  const eq={...base,background:"#1769e0",color:"#fff",border:"1px solid #0050b8",fontSize:20,gridColumn:"span 4"};
  const memB={touchAction:"manipulation",userSelect:"none",WebkitUserSelect:"none",border:"none",background:"transparent",color:"var(--as-text-2)",fontSize:12.5,fontWeight:700,cursor:"pointer",height:24,flex:1,borderRadius:3};
  const bigText=calcFmt(disp); const fs=bigText.length>16?20:bigText.length>12?26:34;
  const k=(label,onClick,style,pt)=>(<button type="button" data-pt={pt||("ck-"+label)} style={style} onClick={press(onClick)}>{label}</button>);
  // Hold the delete key: it keeps deleting (like every phone calculator). A normal tap deletes one digit.
  const rep=useRef({t:0,iv:0,did:false});
  const stopRep=()=>{ clearTimeout(rep.current.t); clearInterval(rep.current.iv); };
  useEffect(()=>stopRep,[]);
  const bsBtn=(<button type="button" data-pt="ck-bs" style={{...fn,touchAction:"none",WebkitTouchCallout:"none"}} onContextMenu={e=>e.preventDefault()}
    onPointerDown={e=>{ try{ e.currentTarget.setPointerCapture(e.pointerId); }catch(_){ /* optional */ } rep.current.did=false; stopRep(); rep.current.t=setTimeout(()=>{ rep.current.did=true; rep.current.iv=setInterval(()=>api.current.backspace(),70); },380); }}
    onPointerUp={stopRep} onPointerCancel={stopRep} onLostPointerCapture={stopRep}
    onClick={()=>{ if(rep.current.did){ rep.current.did=false; return; } press(backspace)(); }}>⌫</button>);
  return (
    <div data-pt="calc" onContextMenu={e=>e.preventDefault()} style={{touchAction:"manipulation",userSelect:"none",WebkitUserSelect:"none",WebkitTouchCallout:"none",position:"fixed",left:pos.x,top:pos.y,width:W,background:"#eef1f5",borderRadius:8,border:"1px solid #b9c2cf",boxShadow:"0 14px 40px rgba(0,0,0,0.22)",overflow:"hidden",zIndex:600}}>
      <div onPointerDown={startDrag} style={{touchAction:"none",padding:"7px 10px",background:"#0b4aa8",display:"flex",alignItems:"center",justifyContent:"space-between",cursor:"move"}}>
        <span style={{fontSize:13,fontWeight:600,color:"#fff"}}>Calculator</span>
        <div style={{display:"flex",gap:4}}>
          {opts.history&&<button type="button" data-pt="calc-hist-toggle" onClick={()=>setShowHist(v=>!v)} style={{border:"none",background:showHist?"rgba(255,255,255,.28)":"rgba(255,255,255,.14)",color:"#fff",fontSize:12,fontWeight:600,height:22,padding:"0 8px",borderRadius:4,cursor:"pointer"}}>History</button>}
          <button type="button" data-pt="calc-close" onClick={onClose} style={{border:"none",background:"rgba(255,255,255,.14)",color:"#fff",width:24,height:22,borderRadius:4,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center"}}><X size={14}/></button>
        </div>
      </div>
      <div style={{padding:"8px 12px 6px",background:"#f8f9fb",borderBottom:"1px solid #d6dce5"}}>
        <div data-pt="calc-tape" style={{minHeight:18,fontSize:13,color:"var(--as-text-2)",textAlign:"right",fontFamily:"'Inter',system-ui,sans-serif",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{tape||" "}</div>
        <div style={{display:"flex",alignItems:"center",gap:6}}>
          <span style={{fontSize:11,fontWeight:700,color:"#0b4aa8",width:14}}>{mem!==0?"M":""}</span>
          <div data-pt="calc-display" style={{flex:1,fontFamily:"'Inter',system-ui,sans-serif",fontSize:err?16:fs,fontWeight:600,color:err?"#b91c1c":C.slate[900],textAlign:"right",overflow:"hidden",whiteSpace:"nowrap",lineHeight:"46px"}}>{err||bigText}</div>
          <button type="button" data-pt="calc-copy" onClick={copy} title="Copy result" style={{border:`1px solid ${C.slate[200]}`,background:"#fff",borderRadius:4,fontSize:11,fontWeight:600,height:22,padding:"0 6px",cursor:"pointer",color:"var(--as-text-2)"}}>{copied?"Copied":"Copy"}</button>
        </div>
      </div>
      {opts.memory&&(
        <div style={{display:"flex",gap:2,padding:"3px 8px",background:"#f1f3f6",borderBottom:"1px solid #d6dce5"}}>
          {[["MC","mc"],["MR","mr"],["M+","m+"],["M−","m-"]].map(([l,a])=>(<button key={a} type="button" data-pt={"cm-"+a} style={memB} onClick={press(()=>memAct(a))}>{l}</button>))}
        </div>)}
      <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:5,padding:8}}>
        {k("%",percent,fn)}{k("CE",clearEntry,del)}{k("C",clearAll,del)}{bsBtn}
        {opts.tax&&<button type="button" data-pt="ck-taxadd" style={{...opB(false),gridColumn:"span 2",height:34,fontSize:13}} onClick={press(()=>tax(1))}>+ Tax {opts.taxRate}%</button>}
        {opts.tax&&<button type="button" data-pt="ck-taxsub" style={{...opB(false),gridColumn:"span 2",height:34,fontSize:13}} onClick={press(()=>tax(-1))}>− Tax {opts.taxRate}%</button>}
        {[7,8,9].map(n=>k(String(n),()=>digit(n),num))}{k("÷",()=>pickOp("÷"),opB(op==="÷"),"ck-div")}
        {[4,5,6].map(n=>k(String(n),()=>digit(n),num))}{k("×",()=>pickOp("×"),opB(op==="×"),"ck-mul")}
        {[1,2,3].map(n=>k(String(n),()=>digit(n),num))}{k("−",()=>pickOp("−"),opB(op==="−"),"ck-sub")}
        {k("±",negate,fn,"ck-neg")}{k("0",()=>digit(0),num)}{k(".",dot,num,"ck-dot")}{k("+",()=>pickOp("+"),opB(op==="+"),"ck-add")}
        {k("=",equals,eq,"ck-eq")}
      </div>
      {opts.history&&showHist&&(
        <div data-pt="calc-hist" style={{borderTop:"1px solid #d6dce5",background:"#fff",maxHeight:170,overflowY:"auto"}}>
          {hist.length===0?<div style={{padding:"10px 12px",fontSize:13,color:"var(--as-text-3)"}}>No calculations yet.</div>:
            hist.map((h,i)=>(
              <div key={i} data-pt="calc-hist-row" onClick={()=>{ setDisp(h.res); setFresh(true); setWaiting(false); setErr(""); }} style={{padding:"6px 12px",borderBottom:`1px solid ${C.slate[100]}`,cursor:"pointer"}}>
                <div style={{fontSize:12,color:"var(--as-text-3)",textAlign:"right",fontFamily:"'Inter',system-ui,sans-serif"}}>{h.expr}</div>
                <div style={{fontSize:14,fontWeight:700,color:"var(--as-text)",textAlign:"right",fontFamily:"'Inter',system-ui,sans-serif"}}>{calcFmt(h.res)}</div>
              </div>))}
          {hist.length>0&&<div style={{padding:"4px 8px",textAlign:"right"}}><button type="button" data-pt="calc-hist-clear" onClick={()=>{CALC_HIST=[];setHist([]);}} style={{border:"none",background:"transparent",color:C.red[600],fontSize:12.5,fontWeight:600,cursor:"pointer"}}>Clear history</button></div>}
        </div>)}
    </div>
  );
}


// ── ADD NOTE MODAL — shared by both Customer SOA and Supplier SOA. Lets the user
// search/pick any party and write a standalone note that shows as its own row in
// that party's statement (Note column), with no debit/credit — purely informational.
export function AddNoteModal({ partyType, parties, onClose, onSaved }) {
  const [search, setSearch]   = useState("");
  const [dropOpen, setDropOpen] = useState(false);
  const [selParty, setSelParty] = useState(null);
  const [note, setNote]       = useState("");
  const [err, setErr]         = useState("");

  const filtered = parties.filter(p =>
    !search || p.name?.toLowerCase().includes(search.toLowerCase()) || p.phone?.includes(search)
  );

  const submit = () => {
    if (!selParty) { setErr(`Please select a ${partyType==="customer"?"customer":"supplier"}.`); return; }
    if (!note.trim()) { setErr("Please write a note."); return; }
    const notes = DB.get("soa_notes")||[];
    notes.push({
      id: genId(), partyType, partyId: selParty.id,
      note: note.trim(), date: todayS(), createdAt: new Date().toISOString(),
    });
    DB.set("soa_notes", notes);
    playConfirmSound();
    onSaved(selParty.id);
    onClose();
  };

  return (
    <Modal title="Add Note" onClose={onClose} width={440}>
      <div style={{display:"flex",flexDirection:"column",gap:14}}>
        <div style={{position:"relative"}}>
          <label style={{fontSize:13,fontWeight:600,color:"var(--as-text-2)",marginBottom:4,display:"block"}}>
            {partyType==="customer"?"Customer":"Supplier"}
          </label>
          <input
            value={selParty ? selParty.name : search}
            onChange={e=>{ setSearch(e.target.value); setSelParty(null); setDropOpen(true); setErr(""); }}
            onBlur={()=>setDropOpen(false)}
            placeholder={`Search ${partyType==="customer"?"customer":"supplier"} name or phone…`}
            style={{width:"100%",height:36,border:`1px solid ${C.slate[200]}`,borderRadius:6,
              padding:"0 10px",fontSize:14,color:"var(--as-text)",background:"#fff"}}/>
          {dropOpen && !selParty && filtered.length>0 && (
            <div onMouseDown={e=>e.preventDefault()} style={{position:"absolute",top:60,left:0,right:0,background:"#fff",
              border:`1px solid ${C.slate[200]}`,borderRadius:8,boxShadow:"0 10px 28px rgba(0,0,0,0.14)",
              maxHeight:190,overflowY:"auto",zIndex:60}}>
              {filtered.slice(0,25).map(p=>(
                <div key={p.id}
                  onClick={()=>{ setSelParty(p); setSearch(p.name); setDropOpen(false); setErr(""); }}
                  style={{padding:"8px 12px",cursor:"pointer",borderBottom:`1px solid ${C.slate[50]}`}}
                  onMouseEnter={e=>e.currentTarget.style.background=C.slate[50]}
                  onMouseLeave={e=>e.currentTarget.style.background="transparent"}>
                  <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}><PName p={p}/></div>
                  {p.phone && <div style={{fontSize:12.5,color:"var(--as-text-3)"}}>{p.phone}</div>}
                </div>
              ))}
            </div>
          )}
        </div>

        <div>
          <label style={{fontSize:13,fontWeight:600,color:"var(--as-text-2)",marginBottom:4,display:"block"}}>Note</label>
          <textarea value={note} onChange={e=>setNote(e.target.value)} rows={4}
            placeholder="Write a note for this party's statement…"
            style={{width:"100%",border:`1px solid ${C.slate[200]}`,borderRadius:6,
              padding:"8px 10px",fontSize:14,color:"var(--as-text)",resize:"vertical",fontFamily:"inherit"}}/>
        </div>

        {err && <div style={{fontSize:13,color:C.red[600]}}>{err}</div>}

        <button onClick={submit}
          style={{height:38,border:"none",borderRadius:8,background:C.indigo[600],color:"#fff",
            fontSize:14,fontWeight:600,cursor:"pointer"}}>
          Submit
        </button>
      </div>
    </Modal>
  );
}
