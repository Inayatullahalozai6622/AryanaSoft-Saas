// AryanaSoft: module "toast" (auto-split from the original single file; code unchanged)

import { useCallback, useEffect, useRef, useState } from "react";

// ── TOAST MESSAGES: one floating message at a time, top-centre, same place in every module ──
// <Msg text=… /> sits where the old inline banner was and shows the text as a toast instead (the page never shifts).
const _toast={set:null,owner:null};

export function toastShow(owner,text,type,onClear){ _toast.owner=owner; _toast.set&&_toast.set({id:Date.now()+Math.random(),at:Date.now(),owner,text,type,onClear}); }

function toastHide(owner){ if(_toast.owner===owner){ _toast.owner=null; _toast.set&&_toast.set(null); } }

let _msgSeq=0;

export function useMsg(init=""){
  const [st,setSt]=useState({t:init,n:0});
  const set=useCallback(x=>setSt(p=>({t:typeof x==="function"?x(p.t):x,n:p.n+1})),[]);
  return [st.t,set,st.n];
}

export function Msg({text,k,type="error",onClear}){
  const idRef=useRef(0); if(!idRef.current) idRef.current=++_msgSeq;
  const clr=useRef(onClear); clr.current=onClear;
  const kind=(type==="error"&&/(Press SUBMIT again|^Warning)/i.test(String(text||"")))?"warning":type;
  useEffect(()=>{ if(text) toastShow(idRef.current,String(text),kind,()=>clr.current&&clr.current()); else toastHide(idRef.current); },[text,k,kind]);
  useEffect(()=>()=>toastHide(idRef.current),[]);
  return null;
}

// Material-style success check: a circle draws itself, then the tick. Short (about 0.9 s), never blocks the screen, and is skipped for people who use "reduce motion".
export function SuccessAnimHost(){
  const [n,setN]=useState(0);
  useEffect(()=>{
    let t=0;
    const h=()=>{ try{ if(window.matchMedia&&window.matchMedia("(prefers-reduced-motion: reduce)").matches) return; }catch(e){ /* ignore */ }
      clearTimeout(t); setN(x=>x+1); t=setTimeout(()=>setN(0),1000); };
    window.addEventListener("as-success-anim",h); return ()=>{ window.removeEventListener("as-success-anim",h); clearTimeout(t); };
  },[]);
  if(!n) return null;
  return (
    <div key={n} data-pt="success-anim" style={{position:"fixed",inset:0,zIndex:19000,display:"flex",alignItems:"center",justifyContent:"center",pointerEvents:"none"}}>
      <style>{"@keyframes asSaPop{0%{opacity:0;transform:scale(.6)}18%{opacity:1;transform:scale(1)}80%{opacity:1;transform:scale(1)}100%{opacity:0;transform:scale(.94)}}@keyframes asSaCircle{from{stroke-dashoffset:176}to{stroke-dashoffset:0}}@keyframes asSaTick{from{stroke-dashoffset:48}to{stroke-dashoffset:0}}"}</style>
      <div style={{width:112,height:112,borderRadius:"50%",background:"#fff",boxShadow:"0 12px 40px rgba(15,23,42,.22)",display:"flex",alignItems:"center",justifyContent:"center",animation:"asSaPop .95s ease forwards"}}>
        <svg width="72" height="72" viewBox="0 0 72 72" fill="none" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="36" cy="36" r="28" stroke="#16A34A" strokeWidth="4" strokeDasharray="176" strokeDashoffset="176" style={{animation:"asSaCircle .45s cubic-bezier(.65,0,.35,1) .05s forwards",transformOrigin:"36px 36px",transform:"rotate(-90deg)"}}/>
          <path d="M23 37 L32 46 L50 26" stroke="#16A34A" strokeWidth="4.5" strokeDasharray="48" strokeDashoffset="48" style={{animation:"asSaTick .3s ease-out .42s forwards"}}/>
        </svg>
      </div>
    </div>
  );
}

// When a form shows a warning/error ("Please select a customer", "Enter a valid amount"), take the user to the field that needs fixing:
// scroll it to the centre of the screen, put the cursor in it and flash a red outline. Only acts when the message clearly names a field.
const FOCUS_RULES=[
  [/customer|supplier|party/i,/customer|supplier|party/i],
  [/\bitem\b/i,/item|product|search/i],
  [/bank/i,/bank/i],
  [/category/i,/categor/i],
  [/note|reason/i,/note|reason/i],
  [/password|passcode|\bpin\b|recovery key/i,/pass|pin|recovery/i],
  [/username/i,/user/i],
  [/quantity|\bqty\b/i,/qty|quant/i],
  [/amount|rate|price|cost/i,/amount|rate|price|cost|0\.00/i],
  [/name|title|region/i,/name|title|region/i],
];

function focusForMessage(text){
  try{
    const msg=String(text||""); if(/not found|already exists|inactive|cannot|belongs to/i.test(msg)&&!/please|enter|select/i.test(msg)) return;
    const rule=FOCUS_RULES.find(r=>r[0].test(msg)); if(!rule) return;
    const modals=[...document.querySelectorAll("[data-modal]")]; const scope=modals.length?modals[modals.length-1]:document;
    const vis=el=>{ const r=el.getBoundingClientRect(); return r.width>0&&r.height>0&&!el.disabled&&el.type!=="hidden"; };
    const hintOf=el=>{ let h=(el.placeholder||"")+" "+(el.getAttribute("data-pt")||"")+" "+(el.getAttribute("aria-label")||"");
      let p=el.previousElementSibling; if(p&&p.innerText&&p.innerText.length<40) h+=" "+p.innerText;
      const par=el.parentElement; if(par&&par.previousElementSibling&&par.previousElementSibling.innerText&&par.previousElementSibling.innerText.length<40) h+=" "+par.previousElementSibling.innerText; return h; };
    const cands=[...scope.querySelectorAll("input,select,textarea")].filter(vis);
    const pick=cands.find(el=>rule[1].test(hintOf(el))&&(el.tagName==="SELECT"?!el.value:el.value===""))||cands.find(el=>rule[1].test(hintOf(el)));
    if(!pick) return;
    pick.scrollIntoView({block:"center",behavior:"smooth"}); pick.focus({preventScroll:true});
    const old=pick.style.boxShadow, oldT=pick.style.transition; pick.style.transition="box-shadow .25s"; pick.style.boxShadow="0 0 0 3px rgba(220,38,38,.45)";
    setTimeout(()=>{ pick.style.boxShadow=old; setTimeout(()=>{ pick.style.transition=oldT; },300); },1600);
  }catch(e){ /* helper only */ }
}

export function ToastHost(){
  const [t,setT]=useState(null); const [leaving,setLeaving]=useState(false);
  useEffect(()=>{ _toast.set=v=>{ if(v){ setLeaving(false); setT(v); } else setLeaving(true); }; return ()=>{ _toast.set=null; }; },[]);
  useEffect(()=>{ if(!leaving) return; const h=setTimeout(()=>{ setT(null); setLeaving(false); },200); return ()=>clearTimeout(h); },[leaving]);
  useEffect(()=>{ if(t&&(t.type==="error"||t.type==="warning")){ const h=setTimeout(()=>focusForMessage(t.text),80); return ()=>clearTimeout(h); } },[t&&t.id]);
  const dismiss=()=>{ if(!t) return; const cb=t.onClear; if(_toast.owner===t.owner) _toast.owner=null; setLeaving(true); cb&&cb(); };
  useEffect(()=>{ // success / info fade away by themselves; errors and warnings stay until closed or the next click
    if(!t||leaving) return;
    let h=null;
    if(t.type==="success"||t.type==="info") h=setTimeout(dismiss,3000);
    const down=e=>{ if(t.type==="success"||t.type==="info") return; if(Date.now()-t.at<400) return; if(e.target.closest&&e.target.closest("[data-toast]")) return; dismiss(); };
    document.addEventListener("pointerdown",down,true);
    return ()=>{ if(h) clearTimeout(h); document.removeEventListener("pointerdown",down,true); };
  },[t,leaving]);
  if(!t) return null;
  const P={error:{bg:"#fef2f2",bd:"#fecaca",fg:"#b91c1c",ic:"✕"},warning:{bg:"#fffbeb",bd:"#fde68a",fg:"#b45309",ic:"!"},success:{bg:"#f0fdf4",bd:"#bbf7d0",fg:"#15803d",ic:"✓"},info:{bg:"#eff6ff",bd:"#bfdbfe",fg:"#1d4ed8",ic:"i"}}[t.type]||{bg:"#fef2f2",bd:"#fecaca",fg:"#b91c1c",ic:"✕"};
  return (
    <div style={{position:"fixed",top:54,left:0,right:0,display:"flex",justifyContent:"center",zIndex:20000,pointerEvents:"none"}}>
      <style>{"@keyframes asToastIn{from{opacity:0;transform:translateY(-10px)}to{opacity:1;transform:translateY(0)}}@keyframes asToastOut{from{opacity:1;transform:translateY(0)}to{opacity:0;transform:translateY(-10px)}}"}</style>
      <div key={t.id} data-toast="1" role="alert"
        style={{pointerEvents:"auto",display:"flex",alignItems:"flex-start",gap:10,maxWidth:560,minWidth:260,margin:"0 16px",padding:"10px 12px",borderRadius:8,
          background:P.bg,border:`1px solid ${P.bd}`,boxShadow:"0 8px 24px rgba(15,23,42,.18)",
          animation:`${leaving?"asToastOut":"asToastIn"} .2s ease forwards`}}>
        <span style={{flex:"0 0 auto",width:20,height:20,borderRadius:"50%",background:P.fg,color:"#fff",fontSize:12,fontWeight:800,display:"flex",alignItems:"center",justifyContent:"center",marginTop:1}}>{P.ic}</span>
        <span style={{flex:1,fontSize:13,lineHeight:1.45,color:P.fg,fontWeight:500}}>{t.text}</span>
        <button type="button" onClick={dismiss} aria-label="Close" style={{border:"none",background:"transparent",cursor:"pointer",color:P.fg,fontSize:14,lineHeight:1,padding:2}}>✕</button>
      </div>
    </div>
  );
}
