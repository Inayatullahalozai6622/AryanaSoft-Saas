// AryanaSoft: module "ui-kit" (auto-split from the original single file; code unchanged)

import { useLayoutEffect, useRef } from "react";
import { C } from "./layout.jsx";

// ── SHARED UI ─────────────────────────────────────────────────
export const Label = ({children}) => (
  <div style={{fontSize:12,fontWeight:500,color:"var(--as-text-2)",marginBottom:4,lineHeight:1.3}}>{children}</div>
);


/** @param {{value:any, onChange:(v:string)=>void, placeholder?:string, type?:string, style?:object, disabled?:boolean}} props */
export const Inp = ({value,onChange,placeholder,type="text",style={},disabled=false}) => (
  <input value={value} onChange={e=>onChange(e.target.value)} placeholder={placeholder} type={type}
    disabled={disabled}
    style={{width:"100%",height:34,border:"1px solid var(--as-border)",borderRadius:6,
      padding:"0 10px",fontSize:13,color:"var(--as-text)",background:"#fff",
      transition:"border-color .12s, box-shadow .12s",
      ...(disabled?{background:"var(--as-subtle)",color:"var(--as-text-3)",cursor:"not-allowed"}:{}),...style}}/>
);


export const Sel = ({value,onChange,children,style={},disabled=false}) => (
  <select value={value} onChange={e=>onChange(e.target.value)} disabled={disabled}
    style={{width:"100%",height:34,border:"1px solid var(--as-border)",borderRadius:6,
      padding:"0 8px",fontSize:13,color:"var(--as-text)",background:"#fff",
      transition:"border-color .12s, box-shadow .12s",
      ...(disabled?{background:"var(--as-subtle)",color:"var(--as-text-3)",cursor:"not-allowed"}:{}),...style}}>
    {children}
  </select>
);


export const Btn = ({onClick,children,variant="primary",size="sm",disabled=false,style={}}) => {
  const bgs  = {primary:C.indigo[600],danger:C.red[600],success:C.green[600],ghost:"#fff",amber:C.amber[600]};
  const cols = {primary:"#fff",danger:"#fff",success:"#fff",ghost:"var(--as-text)",amber:"#fff"};
  const h    = {xs:26,sm:32,md:36}[size]||32;
  const px   = {xs:10,sm:14,md:18}[size]||14;
  return (
    <button onClick={onClick} disabled={disabled}
      style={{height:h,padding:`0 ${px}px`,borderRadius:6,cursor:disabled?"not-allowed":"pointer",
        border:variant==="ghost"?"1px solid var(--as-border)":"none",
        background:disabled?"var(--as-divider)":bgs[variant]||C.indigo[600],
        color:disabled?"var(--as-text-3)":cols[variant]||"#fff",
        fontSize:size==="xs"?12:13,fontWeight:500,whiteSpace:"nowrap",
        boxShadow:variant==="ghost"||disabled?"var(--as-shadow)":"none",transition:"filter .12s, background .12s",...style}}
      onMouseEnter={e=>{ if(!disabled) e.currentTarget.style.filter=variant==="ghost"?"none":"brightness(.94)"; if(!disabled&&variant==="ghost") e.currentTarget.style.background="var(--as-subtle)"; }}
      onMouseLeave={e=>{ e.currentTarget.style.filter="none"; if(variant==="ghost"&&!disabled) e.currentTarget.style.background="#fff"; }}>
      {children}
    </button>
  );
};


// The printer icon itself (shared by PrintBtn and the little print icon in the SOA rows).
// fill = icon colour · cut = colour of the cut-outs (match the background behind the icon)
export const PrintGlyph = ({size=17, fill="#fff", cut="#2255d8"}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" style={{flexShrink:0}}>
    <rect x="6.5" y="2.6" width="11" height="6" rx="1.6" fill="none" stroke={fill} strokeWidth="2"/>
    <rect x="1.8" y="8" width="20.4" height="9.4" rx="3" fill={fill}/>
    <circle cx="18" cy="11.2" r="1.15" fill={cut}/>
    <rect x="6.5" y="13" width="11" height="8.6" rx="1.6" fill={fill} stroke={cut} strokeWidth="1.6"/>
    <line x1="9" y1="17" x2="15" y2="17" stroke={cut} strokeWidth="1.6" strokeLinecap="round"/>
  </svg>
);


// Modern Print button — one shared look (blue gradient, rounded, soft shadow, printer icon)
// for EVERY Print button in the app. Change it here and all modules follow.
export const PrintBtn = ({onClick, label="Print", disabled=false, style={}}) => (
  <button type="button" data-hk="print" onClick={disabled?undefined:onClick} disabled={disabled}
    style={{height:32,padding:"0 14px",display:"inline-flex",alignItems:"center",justifyContent:"center",gap:7,
      border:"none",borderRadius:6,cursor:disabled?"not-allowed":"pointer",flexShrink:0,whiteSpace:"nowrap",
      background:disabled?"#c3cad6":C.indigo[600],
      color:"#fff",fontSize:13,fontWeight:500,
      boxShadow:"none",
      transition:"filter .12s ease",...style}}
    onMouseEnter={e=>{ if(!disabled){ e.currentTarget.style.filter="brightness(.94)"; } }}
    onMouseLeave={e=>{ e.currentTarget.style.filter="none"; e.currentTarget.style.transform="none"; }}>
    <PrintGlyph size={15} fill="#fff" cut="#1769e0"/>
    {label}
  </button>
);


export const Modal = ({title, onClose, children, width=480}) => (
  <div data-modal="1"
    style={{
      position:"fixed", inset:0, zIndex:9000,
      display:"flex", alignItems:"center", justifyContent:"center", padding:20,
      background:"rgba(15,23,42,0.42)",
      backdropFilter:"blur(2px)",
      WebkitBackdropFilter:"blur(2px)",
    }}>
    <div style={{
      background:"#fff",
      borderRadius:12,
      width, maxWidth:"94vw", maxHeight:"88vh",
      display:"flex", flexDirection:"column",
      boxShadow:"0 0 0 1px rgba(16,24,40,0.05), 0 12px 32px rgba(16,24,40,0.14)",
      animation:"modIn 0.16s ease",
      overflow:"hidden",
    }}>
      <div style={{
        display:"flex", alignItems:"center", justifyContent:"space-between",
        padding:"14px 20px",
        borderBottom:"1px solid var(--as-divider)",
        flexShrink:0,
      }}>
        <span style={{fontSize:14, fontWeight:600, color:"var(--as-text)"}}>{title}</span>
        <button data-modal-close="1" onClick={onClose} style={{
          width:26, height:26, borderRadius:6, border:"none",
          background:"transparent", color:"var(--as-text-3)",
          fontSize:14, cursor:"pointer",
          display:"flex", alignItems:"center", justifyContent:"center",
        }}
        onMouseEnter={e=>e.currentTarget.style.background="var(--as-divider)"}
        onMouseLeave={e=>e.currentTarget.style.background="transparent"}>
          ✕
        </button>
      </div>
      <div style={{padding:"16px 20px", overflowY:"auto", flex:1}}>
        {children}
      </div>
    </div>
  </div>
);


// ── TABLE — Enterprise Professional ──────────────────────────
// Auto-fit: when a table has more columns than the screen can hold, everything in it (text and padding) shrinks together so it always fits.
export function useFitZoom(){
  const box=useRef(null);
  useLayoutEffect(()=>{
    const el=box.current; if(!el) return; const tb=el.querySelector(":scope > table")||el.firstChild; if(!tb||!tb.style||tb.tagName==="STYLE") return;
    let lastW=-1;
    // The box keeps its current height while measuring (so the page never grows/shrinks for a moment and a page scrollbar cannot
    // pop in and out under us), and a table that is already scaled needs a little room before it is un-scaled again (hysteresis).
    // Together this stops the on/off flicker some zoom levels caused.
    const fit=()=>{
      const wasScaled=!!tb.style.transform;
      tb.style.transform=""; tb.style.width="100%"; tb.style.zoom="";
      const avail=el.clientWidth; if(avail<60) return;
      lastW=avail;
      const need=el.scrollWidth;
      if(need<=avail+(wasScaled?-2:1)){ el.style.height=""; el.style.overflowX="auto"; return; }   // fits
      const z=Math.max(0.5,(avail/need)*0.995);
      tb.style.transformOrigin="0 0"; tb.style.transform=`scale(${z})`; tb.style.width=(100/z)+"%";
      el.style.height=Math.ceil(tb.offsetHeight*z)+2+"px";        // a transform does not shrink the layout height
      // The browser still counts the table's UNscaled layout width as scrollable area, which left an empty strip to scroll to on the right.
      // When the scaled table fully fits there is nothing to scroll, so no horizontal scroll at all; at the 50% floor it stays scrollable.
      el.style.overflowX = (avail/need*0.995>=0.5) ? "hidden" : "auto";
    };
    fit();
    let ro=null;
    // Run inside the observer callback (before the browser paints), only when the width really changed — no stale frame is ever shown.
    if(typeof ResizeObserver!=="undefined"){ ro=new ResizeObserver(()=>{ if(el.clientWidth!==lastW) fit(); }); ro.observe(el); }
    return()=>{ if(ro) ro.disconnect(); };
  });
  return box;
}

/** @param {{headers:any[], colRight?:number[], sort?:any, hide?:any, children?:any}} props */
export const Tbl = ({headers, colRight=[], sort, hide, children}) => {
  const fitRef=useFitZoom();
  const autoSn = !(headers&&headers[0]==="#");
  // hide = 1-based positions of the columns un-ticked in the Columns menu (CSS only, so every row kind stays in step)
  const hid=(hide&&hide.length)?hide.slice().sort((a,b)=>a-b):null; const hcls=hid?"hc"+hid.join("_"):undefined;
  return (
  <div ref={fitRef} className={[hcls,autoSn?"tbn":""].filter(Boolean).join(" ")||undefined} style={{border:"1px solid var(--as-border)",borderRadius:8,overflowX:"auto",overflowY:"hidden",
    background:"#fff",boxShadow:"var(--as-shadow)"}}>
    <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
      <thead>
        <tr style={{background:"var(--as-subtle)",borderBottom:"1px solid var(--as-border)"}}>
          {headers.map((h,i)=>{
            const sk=sort?.keys?.[i], act=!!sk&&sort.by===sk;
            return (
            <th key={i} onClick={sk?()=>sort.onSort(sk):undefined}
              title={sk?"Click to sort":undefined}
              style={{
              padding:"10px 14px",
              textAlign:colRight.includes(i)?"right":"left",
              fontWeight:600,
              color:act?C.indigo[600]:"var(--as-text-2)",
              fontSize:12,
              textTransform:"none",
              letterSpacing:"0",
              whiteSpace:"nowrap",
              cursor:sk?"pointer":"default",
              userSelect:sk?"none":"auto",
            }}>
              {h}{sk && <span style={{marginLeft:4,fontSize:11,opacity:act?1:0.35}}>{act?(sort.dir==="asc"?"▲":"▼"):"↕"}</span>}
            </th>
          );})}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
    {hid&&<style>{hid.map(p=>`.${hcls} th:nth-child(${p}),.${hcls} td:nth-child(${p})`).join(",")+"{display:none}"}</style>}
  </div>
  );
};


// Sortable header cells for the hand-built Bills Record tables (same look as the old plain header)
export const SortHeadRow = ({heads, keys, right=[], sort}) => (
  <tr style={{background:"var(--as-subtle)"}}>
    {heads.map((h,i)=>{
      const sk=keys[i], act=!!sk&&sort.by===sk;
      return (
        <th key={i} onClick={sk?()=>sort.onSort(sk):undefined} title={sk?"Click to sort":undefined}
          style={{padding:"10px 12px",textAlign:right.includes(i)?"right":"left",fontWeight:600,
            color:act?C.indigo[600]:"var(--as-text-2)",fontSize:12,borderBottom:"1px solid var(--as-border)",
            whiteSpace:"nowrap",cursor:sk?"pointer":"default",userSelect:sk?"none":"auto"}}>
          {h}{sk && <span style={{marginLeft:4,fontSize:11,opacity:act?1:0.35}}>{act?(sort.dir==="asc"?"▲":"▼"):"↕"}</span>}
        </th>);
    })}
  </tr>
);


/** @param {{children?:any, isTotal?:boolean, onClick?:(e?:any)=>void, style?:object}} props */
export const TR = ({children,isTotal=false,onClick,style={}}) => (
  <tr className={isTotal?"":"trow"} data-nosn={isTotal?"1":undefined} onClick={onClick}
    style={{
      background:isTotal?"var(--as-subtle)":"#fff",
      borderBottom:"1px solid var(--as-divider)",
      cursor:onClick?"pointer":"default",
      ...style,
    }}>
    {children}
  </tr>
);


/** @param {{children?:any, right?:boolean, bold?:boolean, color?:string, muted?:boolean, style?:object}} props */
export const TD = ({children,right=false,bold=false,color,muted=false,style={}}) => (
  <td style={{
    padding:"10px 14px",
    textAlign:right?"right":"left",
    fontWeight:bold?600:400,
    color:color||(muted?"var(--as-text-3)":"var(--as-text)"),
    fontVariantNumeric:"tabular-nums",
    fontSize:13,
    ...style,
  }}>
    {children}
  </td>
);


export const Empty = ({icon,msg}) => (
  <div style={{padding:"48px 0",textAlign:"center"}}>
    <div style={{fontSize:28,marginBottom:10}}>{icon}</div>
    <div style={{fontSize:13,color:"var(--as-text-3)",maxWidth:320,margin:"0 auto",lineHeight:1.7}}>{msg}</div>
  </div>
);


const KpiCard = ({label,value,sub,color,icon}) => (
  <div style={{background:"#fff",borderRadius:8,padding:"14px 16px",
    border:`1px solid ${C.slate[200]}`,
    boxShadow:"0 1px 2px rgba(0,0,0,0.04)",
    position:"relative",overflow:"hidden"}}>
    <div style={{position:"absolute",top:0,left:0,right:0,height:"2px",
      background:color||C.indigo[600],opacity:0.8}}/>
    <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:8}}>
      <span style={{fontSize:12.5,fontWeight:500,color:"var(--as-text-2)",
        textTransform:"uppercase",letterSpacing:"0.4px"}}>{label}</span>
      {icon&&<span style={{fontSize:14,opacity:0.7}}>{icon}</span>}
    </div>
    <div style={{fontSize:20,fontWeight:700,color:color||C.slate[800],
      fontVariantNumeric:"tabular-nums",letterSpacing:"-0.5px"}}>{value}</div>
    {sub&&<div style={{fontSize:12.5,color:"var(--as-text-3)",marginTop:4}}>{sub}</div>}
  </div>
);


// Premium mini KPI card — same visual language as the Dashboard KPI cards.
// Used across SOA / Cashbook / Daily Activities for a consistent, high-end feel.
// Converts a positive number into English words (e.g. 1250 → "One thousand two hundred fifty")
export function numberToWords(num) {
  num = Math.round(Math.abs(num||0));
  if (num === 0) return "Zero";
  if (num >= 1e12) return "";            // beyond 12 digits no words are shown (amount fields cannot reach this)
  const ones = ["","One","Two","Three","Four","Five","Six","Seven","Eight","Nine",
    "Ten","Eleven","Twelve","Thirteen","Fourteen","Fifteen","Sixteen","Seventeen","Eighteen","Nineteen"];
  const tens = ["","","Twenty","Thirty","Forty","Fifty","Sixty","Seventy","Eighty","Ninety"];
  const twoDigit = n => {
    if (n < 20) return ones[n];
    return tens[Math.floor(n/10)] + (n%10 ? " " + ones[n%10] : "");
  };
  const threeDigit = n => {
    if (n < 100) return twoDigit(n);
    return ones[Math.floor(n/100)] + " Hundred" + (n%100 ? " " + twoDigit(n%100) : "");
  };
  // South-Asian numbering: kharab / arab / crore / lakh / thousand / hundred
  const kharab = Math.floor(num / 100000000000); num %= 100000000000;
  const arab  = Math.floor(num / 1000000000); num %= 1000000000;
  const crore = Math.floor(num / 10000000); num %= 10000000;
  const lakh  = Math.floor(num / 100000);    num %= 100000;
  const thousand = Math.floor(num / 1000);   num %= 1000;
  const rest = num;
  const parts = [];
  if (kharab)   parts.push(twoDigit(kharab) + " Kharab");
  if (arab)     parts.push(twoDigit(arab) + " Arab");
  if (crore)    parts.push(twoDigit(crore) + " Crore");
  if (lakh)     parts.push(twoDigit(lakh) + " Lakh");
  if (thousand) parts.push(twoDigit(thousand) + " Thousand");
  if (rest)     parts.push(threeDigit(rest));
  return parts.join(" ") || "Zero";
}


// Small helper text shown below amount inputs — "Rs. One hundred" — to catch typos before saving.
export const AmountInWords = ({amount, cur}) => {
  const n = parseFloat(amount);
  if (!n || n<=0) return null;
  const words = Math.round(n)>=1e12 ? "" : numberToWords(n);
  if (!words) return <div style={{fontSize:12.5,color:"var(--as-text-3)",marginTop:4,fontStyle:"italic"}}>{cur||"Rs."}</div>;
  return (
    <div style={{fontSize:12.5,color:"var(--as-text-3)",marginTop:4,fontStyle:"italic"}}>
      {cur?`${cur} `:""}{words}{cur?"":" only"}
    </div>
  );
};
