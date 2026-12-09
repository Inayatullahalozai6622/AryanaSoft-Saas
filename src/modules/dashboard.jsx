// AryanaSoft: module "dashboard" (auto-split from the original single file; code unchanged)

import { Component, useEffect, useMemo, useRef, useState } from "react";
import { SoaStamp } from "./customer-soa.jsx";
import { DA_OPT_DEFAULTS, buildDayRows } from "./daily-activities.jsx";
import { isoToLocalDate, localDateS, todayS } from "./dates-entries.jsx";
import { DB } from "./db.jsx";
import { rpAddDays, rpCompact, rpNice } from "./financial-reports.jsx";
import { fmtAmt, fmtDate, fmtDateTime } from "./format-utils.jsx";
import { expiryRows } from "./inventory-core.jsx";
import { CRUMB_HOSTS, QuickIcon, setCrumbNode } from "./layout.jsx";
import { calcCustomerDisplayBalance, calcSupplierDisplayBalance } from "./ledger.jsx";
import { costHidden, navAllowed } from "./permissions.jsx";
import { billOpts } from "./print-options.jsx";
import { plCalc } from "./profit-loss.jsx";
import { CUST_QUICK, KpiOverlay, KpiVal, SUP_QUICK, kpiShortOn, kpiShortText, useBackState, useKpiHold } from "./shell-widgets.jsx";
import { Modal } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// DASHBOARDS
// ══════════════════════════════════════════════════════════════
const _d = n => { const t=new Date(); t.setDate(t.getDate()-n); return localDateS(t); };

export const _pct = (curr,prev) => {
  if(prev===0){
    if(curr===0) return {dir:"flat",v:0,isNew:false};
    return {dir:"up",v:0,isNew:true}; // no meaningful base to compare against — show "New" instead of a huge %
  }
  const change = ((curr-prev)/Math.abs(prev))*100;
  const overCap = Math.abs(change)>999;
  const v = Math.min(Math.abs(Math.round(change)),999);
  return {v, dir: change>0.5?"up":change<-0.5?"down":"flat", isNew:false, overCap};
};

// One-shot navigation preset: a dashboard click can ask the next page to open on a tab / date range / filter.
// It is valid for 2 seconds only, so it can never leak into a later visit.
let NAV_PRESET = null;

export const setNavPreset = p => { NAV_PRESET = {...p, until:Date.now()+2000}; };

export const navPreset = () => (NAV_PRESET && NAV_PRESET.until>Date.now()) ? NAV_PRESET : null;

export const presetTab = def => navPreset()?.tab || def;

export const monthStartS = () => todayS().slice(0,7)+"-01";

// Start date a list opens on. kind "month" = review screens (always This Month); "daily" = follows Settings > Default date range.
export const rangeFromFor = kind => {
  const p = navPreset();
  if(p?.range==="today") return todayS();
  if(p?.range==="month") return monthStartS();
  if(p?.from) return p.from;
  if(kind==="month") return monthStartS();
  const v = DB.getObj("company").defaultListRange;
  return v==="month" ? monthStartS() : v==="week" ? rpAddDays(todayS(),-6) : todayS();
};


// Dashboard KPI card: label, big value, one quiet comparison line (no arrows, colour carries the meaning).
// kind: "good" = rising is good (sales), "bad" = rising is bad (expenses, returns), "neutral" = no judgement.
export function DashKpi({label,value,cmp,kind="neutral",sub,onClick,vs="yesterday",valueColor="#111827",dk}){
  const st=kpiShortOn()?kpiShortText(value):null; const hold=useKpiHold(!!st);
  let line=null, color="#6B7280";
  if(cmp){
    if(cmp.isNew){ line=vs==="yesterday"?"Nothing yesterday":"Nothing in previous period"; }
    else if(cmp.dir==="flat"){ line=`Same as ${vs}`; }
    else {
      const up=cmp.dir==="up";
      // Beyond +100% the exact number is noise: show "100%+" (one sign only, colour already says up)
      line = (up && (cmp.v>100||cmp.overCap)) ? `100%+ vs ${vs}` : `${up?"+":"-"}${Math.min(cmp.v,100)}% vs ${vs}`;
      if(kind==="good") color=up?"#16A34A":"#DC2626";
      else if(kind==="bad") color=up?"#DC2626":"#16A34A";
    }
  } else if(sub){ line=sub; }
  return (
    <div className="dkpi" data-dash={dk} ref={hold.ref} {...hold.bind} onClick={onClick} title={onClick?`Open ${label}`:undefined}
      role={onClick?"button":undefined} tabIndex={onClick?0:undefined}
      onKeyDown={onClick?(e=>{ if(e.key==="Enter"||e.key===" "){ e.preventDefault(); onClick(); } }):undefined}
      style={{background:"#fff",border:"1px solid var(--as-border)",borderRadius:8,padding:"10px 14px",minHeight:74,minWidth:0,cursor:onClick?"pointer":"default",
      display:"flex",flexDirection:"column",justifyContent:"center",gap:3,...(st?{userSelect:"none",WebkitUserSelect:"none",WebkitTouchCallout:"none"}:null)}}>
      <div style={{fontSize:12,fontWeight:600,color:"var(--as-text-2)",letterSpacing:".2px",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{label}</div>
      <KpiVal text={st??value} max={21} style={{fontWeight:700,color:valueColor,letterSpacing:"-0.02em",lineHeight:1.15}}/>
      <div style={{fontSize:11.5,color,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis",minHeight:14}}>{line||"\u00A0"}</div>
      {hold.held&&st?<KpiOverlay anchor={hold.ref} label={label} full={value} color={valueColor} sub={line}/>:null}
    </div>
  );
}

// Negative values keep their minus; the red text is only used when Number Colours = Colourful.
const numColourOn=()=>{ try{ return (DB.getObj("company").numColors||"plain")==="colour"; }catch(e){ return false; } };

const dashNegColor=(v,base="#111827")=>(v<-0.004&&numColourOn())?"#DC2626":base;

export const dashKpiGrid = {display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(136px,1fr))",gap:10};

// Cash in hand + bank balance, and open receivable/payable totals (same rules as the Business Overview charts)
function dashCashBank(){
  const cash=(DB.get("cashbook")||[]).reduce((a,e)=>a+(e.type==="in"?e.amount:-e.amount),0);
  const txs=DB.get("bank_transactions")||[];
  const bank=(DB.get("banks")||[]).reduce((a,b)=>a+(b.openingBalance||0)+txs.filter(t=>t.bankId===b.id).reduce((x,t)=>x+(t.type==="in"?t.amount:-t.amount),0),0);
  return {cash,bank};
}

function dashPayable(){
  let pay=0;
  (DB.get("customers")||[]).filter(c=>c.profileType!=="supplier").forEach(c=>{ const v=calcCustomerDisplayBalance(c.id); if(v<0) pay+=-v; });
  (DB.get("suppliers")||[]).filter(sp=>sp.profileType!=="customer"&&!sp.linkedCustomerId).forEach(sp=>{ const v=calcSupplierDisplayBalance(sp.id); if(v>0) pay+=v; });
  return pay;
}


// ══════════════════════════════════════════════════════════════
// DASHBOARD CHARTS (below the quick-access links, both consoles)
// ══════════════════════════════════════════════════════════════
const DC = {blue:"#2563EB", amber:"#D97706", green:"#16A34A", red:"#DC2626", slate:"#94A3B8"};


export function DashCard({title,sub,right,viewAll,viewAllAttr,children,auto}){
  // On a narrow card (phone / small tablet) the title and sub-line take the first rows and the toggle + "View all" drop beneath them, so nothing overlaps.
  const cref=useRef(null); const [narrow,setNarrow]=useState(false);
  useEffect(()=>{ const el=cref.current; if(!el) return; const chk=()=>setNarrow(el.clientWidth>0&&el.clientWidth<420);
    chk(); let ro=null; if(typeof ResizeObserver!=="undefined"){ ro=new ResizeObserver(chk); ro.observe(el); } window.addEventListener("resize",chk);
    return ()=>{ if(ro) ro.disconnect(); window.removeEventListener("resize",chk); }; },[]);
  const hasCtl=!!(right||viewAll);
  return (
    <div ref={cref} data-narrow={narrow?"1":"0"} style={{background:"#fff",border:"1px solid var(--as-border)",borderRadius:8,padding:"14px 16px 12px",minWidth:0,height:auto?"auto":"100%",boxSizing:"border-box"}}>
      <div style={{display:"flex",flexDirection:narrow?"column":"row",alignItems:narrow?"stretch":"flex-start",justifyContent:"space-between",gap:narrow?6:8,marginBottom:8}}>
        <div style={{minWidth:0}}>
          <div style={{fontSize:13,fontWeight:700,color:"var(--as-text)"}}>{title}</div>
          {sub && <div style={{fontSize:12.5,color:"var(--as-text-2)",marginTop:1}}>{sub}</div>}
        </div>
        {hasCtl&&<div data-dash="card-ctl" style={{display:"flex",alignItems:"center",gap:10,flexShrink:0,flexWrap:"wrap",justifyContent:narrow?"space-between":"flex-end"}}>
          {right}
          {viewAll && <button type="button" data-dash={viewAllAttr||"view-all"} onClick={viewAll} style={{background:"none",border:"none",padding:0,cursor:"pointer",fontSize:13,fontWeight:600,color:DC.blue,whiteSpace:"nowrap",marginLeft:"auto"}}>View all</button>}
        </div>}
      </div>
      {children}
    </div>
  );
}

export function DashToggle({value,onChange,options}){
  return (
    <div style={{display:"flex",gap:4}}>
      {options.map(([k,l])=>(
        <button key={k} type="button" onClick={()=>onChange(k)}
          style={{height:24,padding:"0 10px",borderRadius:12,cursor:"pointer",fontSize:12.5,fontWeight:600,
            border:`1px solid ${value===k?DC.blue:"#E5E7EB"}`,background:value===k?DC.blue:"#fff",color:value===k?"#fff":"#4B5563"}}>{l}</button>
      ))}
    </div>
  );
}

// Line trend: series=[{k,label,color}], data=[{key,label,<k>:number}]
export function DashLine({data,series,cur,money=true,W:W0=560,H=215}){
  const [hi,setHi]=useState(-1);
  // Draw at the real pixel width of the card so text never stretches when the card is wide or the display zoom changes
  const boxRef=useRef(null); const [bw,setBw]=useState(0);
  useEffect(()=>{
    const el=boxRef.current; if(!el) return;
    const read=()=>{ const w=Math.round(el.clientWidth); if(w>120) setBw(prev=>prev===w?prev:w); };
    read();
    if(typeof ResizeObserver==="undefined") return;
    const ro=new ResizeObserver(read); ro.observe(el); return ()=>ro.disconnect();
  },[]);
  const W=bw||W0;
  const L=46,R=14,T=10,B=26;
  const all=data.flatMap(d=>series.map(sr=>d[sr.k]||0));
  const top=rpNice(Math.max(0,...all),money), ph=H-T-B;
  const y=v=>T+(top-v)/top*ph;
  const gw=(W-L-R)/Math.max(data.length,1);
  const x=i=>L+gw*i+gw/2;
  const every=data.length>16?Math.ceil(data.length/12):1;
  const has=all.some(v=>v>0);
  const h=hi>=0?data[hi]:null;
  const ticks=[0,1,2,3,4].map(i=>top/4*i);
  const pts=k=>data.map((d,i)=>`${x(i)},${y(d[k]||0)}`).join(" ");
  return (
    <div ref={boxRef} style={{width:"100%"}}>
    <svg data-dash="line" viewBox={`0 0 ${W} ${H}`} width="100%" height={bw?H:undefined} style={{display:"block"}} role="img">
      {ticks.map((v,i)=>(
        <g key={i}>
          <line x1={L} x2={W-R} y1={y(v)} y2={y(v)} stroke={v===0?"#D1D5DB":"#F3F4F6"}/>
          <text x={L-6} y={y(v)+4} textAnchor="end" fontSize="12" fill="#6B7280">{rpCompact(v)}</text>
        </g>))}
      {has && data.length>1 && <polygon points={`${x(0)},${y(0)} ${pts(series[0].k)} ${x(data.length-1)},${y(0)}`} fill={series[0].color} opacity=".07"/>}
      {has && series.map(sr=><polyline key={sr.k} points={pts(sr.k)} fill="none" stroke={sr.color} strokeWidth="2.6" strokeLinejoin="round" strokeLinecap="round"/>)}
      {has && series.map(sr=>data.map((d,i)=>(data.length<=8||hi===i)&&<circle key={sr.k+i} cx={x(i)} cy={y(d[sr.k]||0)} r={hi===i?4.5:3} fill="#fff" stroke={sr.color} strokeWidth="2"/>))}
      {data.map((d,i)=>(
        <g key={d.key} onMouseEnter={()=>setHi(i)} onMouseLeave={()=>setHi(-1)} onClick={()=>setHi(hi===i?-1:i)} style={{cursor:"pointer"}}>
          <rect x={L+gw*i} y={T} width={gw} height={ph} fill="transparent"/>
          {hi===i&&<line x1={x(i)} x2={x(i)} y1={T} y2={T+ph} stroke="#9CA3AF" strokeDasharray="3 3"/>}
          {i%every===0 && <text x={x(i)} y={H-8} textAnchor="middle" fontSize="12" fill="#6B7280">{d.label}</text>}
        </g>))}
      {!has && <text x={(L+W-R)/2} y={T+ph/2} textAnchor="middle" fontSize="13" fill="#9CA3AF">No data for this period</text>}
      {h && (()=>{ const tw=190, th=26+series.length*16; const tx=Math.min(Math.max(x(hi)-tw/2,L),W-R-tw); const ty=T+2;
        return (
          <g pointerEvents="none">
            <rect x={tx} y={ty} width={tw} height={th} rx="6" fill="#111827" opacity=".94"/>
            <text x={tx+10} y={ty+16} fontSize="12.5" fontWeight="700" fill="#fff">{String(h.key).length===10?fmtDate(h.key):h.key}</text>
            {series.map((sr,j)=>(
              <g key={sr.k}>
                <rect x={tx+10} y={ty+25+j*16-1} width="8" height="8" rx="2" fill={sr.color}/>
                <text x={tx+24} y={ty+33+j*16-1} fontSize="12" fill="#E5E7EB">{sr.label}</text>
                <text x={tx+tw-10} y={ty+33+j*16-1} fontSize="12" fill="#fff" textAnchor="end">{money?`${cur} ${fmtAmt(h[sr.k]||0)}`:String(Math.round((h[sr.k]||0)*100)/100)}</text>
              </g>))}
          </g>); })()}
    </svg>
    </div>
  );
}

// Horizontal bars: rows=[{label,value,onClick?}]
export function DashHBars({rows,cur,color,empty}){
  const max=Math.max(0,...rows.map(r=>r.value));
  if(!rows.length||max<=0) return <div style={{padding:"34px 0",textAlign:"center",fontSize:13,color:"var(--as-text-3)"}}>{empty||"No data for this period"}</div>;
  return (
    <div style={{display:"flex",flexDirection:"column",gap:9,paddingTop:2}}>
      {rows.map((r,i)=>(
        <div key={i} onClick={r.onClick} style={{cursor:r.onClick?"pointer":"default"}} title={`${r.label}: ${cur} ${fmtAmt(r.value)}`}>
          <div style={{display:"flex",justifyContent:"space-between",gap:10,fontSize:13,marginBottom:3}}>
            <span style={{color:"var(--as-text)",fontWeight:500,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{r.label}</span>
            <span style={{color:"var(--as-text)",fontWeight:600,whiteSpace:"nowrap"}}>{cur} {fmtAmt(r.value)}</span>
          </div>
          <div style={{height:8,background:"#F3F4F6",borderRadius:4,overflow:"hidden"}}>
            <div style={{width:`${Math.max(r.value/max*100,2)}%`,height:"100%",background:color,borderRadius:4}}/>
          </div>
        </div>
      ))}
    </div>
  );
}

function DashDonut({slices,cur}){
  const [hi,setHi]=useState(-1);
  const total=slices.reduce((a,x)=>a+Math.max(x.value,0),0);
  const R=64,r=40,cx=80,cy=80; let a0=-Math.PI/2;
  const arcs=slices.map(sl=>{
    const v=Math.max(sl.value,0), ang=total>0?v/total*Math.PI*2:0, a1=a0+ang; const big=ang>Math.PI?1:0;
    const full=ang>=Math.PI*2-1e-6;
    const p=(rad,a)=>[cx+rad*Math.cos(a),cy+rad*Math.sin(a)];
    const [x0,y0]=p(R,a0),[x1,y1]=p(R,a1-(full?0.0001:0)),[x2,y2]=p(r,a1-(full?0.0001:0)),[x3,y3]=p(r,a0);
    const d=ang<=0?"":`M${x0} ${y0} A${R} ${R} 0 ${big} 1 ${x1} ${y1} L${x2} ${y2} A${r} ${r} 0 ${big} 0 ${x3} ${y3}Z`;
    a0+=ang; return {...sl,d};
  });
  return (
    <div style={{display:"flex",alignItems:"center",gap:18,flexWrap:"wrap",justifyContent:"center"}}>
      <svg viewBox="0 0 160 160" width="160" height="160" role="img">
        {total<=0 && <circle cx={cx} cy={cy} r={(R+r)/2} fill="none" stroke="#E5E7EB" strokeWidth={R-r}/>}
        {arcs.map((sl,i)=>sl.d && <path key={i} d={sl.d} fill={sl.color} opacity={hi<0||hi===i?1:.45}
          onMouseEnter={()=>setHi(i)} onMouseLeave={()=>setHi(-1)} style={{cursor:"pointer"}}/>)}
        <text x={cx} y={cy-2} textAnchor="middle" fontSize="11.5" fill="#6B7280">{hi>=0?slices[hi].label:"Total"}</text>
        <text x={cx} y={cy+15} textAnchor="middle" fontSize="14" fontWeight="700" fill="#111827">{rpCompact(hi>=0?slices[hi].value:total)}</text>
      </svg>
      <div style={{display:"flex",flexDirection:"column",gap:8,minWidth:150}}>
        {slices.map((sl,i)=>(
          <div key={i} onMouseEnter={()=>setHi(i)} onMouseLeave={()=>setHi(-1)} style={{display:"flex",alignItems:"center",gap:8,fontSize:13}}>
            <span style={{width:10,height:10,borderRadius:2,background:sl.color,flexShrink:0}}/>
            <span style={{color:"var(--as-text-2)",flex:1}}>{sl.label}</span>
            <span style={{color:dashNegColor(sl.value,"var(--as-text)"),fontWeight:600}}>{sl.value<-0.004?"-":""}{cur} {fmtAmt(sl.value)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}


// ── Settings-driven helpers: display size, alerts, backup reminder ──
export const DISPLAY_ZOOM = {xsmall:0.72, small:0.8, normal:0.9, large:1.1, xlarge:1.25};

export const daysBetween = (fromS,toS)=>Math.max(0,Math.round((new Date(toS+"T00:00:00")-new Date(fromS+"T00:00:00"))/86400000));

const LAST_BACKUP_KEY = "as_last_backup";

export const getLastBackup = ()=>{ try{ return localStorage.getItem(LAST_BACKUP_KEY)||""; }catch(e){ return ""; } };

export const setLastBackup = ()=>{ try{ localStorage.setItem(LAST_BACKUP_KEY,new Date().toISOString()); }catch(e){ /* ignore */ } };

// Parties with an open balance whose "overdue clock" is older than `limit` days.
// Clock rule: it starts at the first debit (bill) AFTER the party's last payment, and it resets whenever a payment
// is made, including a payment entered inside the bill itself. A party with no payment ever counts from its first bill.
export function overdueParties(isCust,limit){
  if(!(limit>0)) return [];
  const today=todayS(), bills=(DB.get("bills")||[]).filter(b=>b.type===(isCust?"sale":"purchase"));
  const pays=DB.get(isCust?"customer_payments":"supplier_payments")||[];
  const partyOf = x=>isCust?x.customerId:x.supplierId;
  const list = isCust
    ? (DB.get("customers")||[]).filter(c=>c.profileType!=="supplier")
    : (DB.get("suppliers")||[]).filter(sp=>sp.profileType!=="customer"&&!sp.linkedCustomerId);
  const rows=[];
  list.forEach(p=>{
    const bal = isCust?calcCustomerDisplayBalance(p.id):calcSupplierDisplayBalance(p.id);
    if(bal<=0.0001) return;
    const myBills=bills.filter(b=>partyOf(b)===p.id);
    const payDates=[...pays.filter(x=>partyOf(x)===p.id).map(x=>x.date), ...myBills.filter(b=>(b.netPaid||0)>0).map(b=>b.date)].filter(Boolean).sort();
    const lastPay=payDates[payDates.length-1];
    const debits=myBills.filter(b=>b.date && (!lastPay || b.date>lastPay || (b.date===lastPay && !((b.netPaid||0)>0)))).map(b=>b.date).sort();
    const since = debits[0] || lastPay || isoToLocalDate(p.createdAt);
    if(!since) return;
    const days=daysBetween(since,today);
    if(days>=limit) rows.push({id:p.id,label:p.name,value:bal,days,never:!lastPay});
  });
  return rows.sort((a,b)=>b.days-a.days||b.value-a.value);
}

export function BackupNotice({navigate}){
  const limit = DB.getObj("company").backupReminderDays ?? 7;
  if(!(limit>0)) return null;
  if(!(DB.get("bills")||[]).length) return null;          // nothing worth backing up yet
  const last = getLastBackup();
  const days = last ? daysBetween(last.slice(0,10),todayS()) : null;
  if(last && days<limit) return null;
  return (
    <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,flexWrap:"wrap",
      background:"#FFFBEB",border:"1px solid #FDE68A",borderRadius:8,padding:"9px 14px",marginBottom:14}}>
      <span style={{fontSize:13,color:"#92400E"}}>
        {last ? `Your last backup was ${days} day${days===1?"":"s"} ago.` : "You have not taken a backup yet."} Download one to keep your data safe.
      </span>
      <button type="button" onClick={()=>navigate("settings")}
        style={{height:28,padding:"0 12px",borderRadius:6,border:"1px solid #F59E0B",background:"#fff",color:"#92400E",fontSize:13,fontWeight:600,cursor:"pointer"}}>
        Open Backup
      </button>
    </div>
  );
}


// ══════════════════════════════════════════════════════════════
// DASHBOARD (Customer and Supplier side share one layout). Display only: it writes no data and changes no balance.
// ══════════════════════════════════════════════════════════════
export const DASH_OPT_DEFAULTS={period:true,compare:true,profit:true,recv:true,bank:true,quick:true,trend:true,top:true,attention:true,activity:true,money:true,owed:true};

const dashOpts=()=>({...DASH_OPT_DEFAULTS,...(DB.getObj("company").dashOpts||{})});

export const DASH_PERIODS=[["today","Today"],["7d","7 Days"],["month","Month"],["year","Year"]];

function dashRange(p){
  const t=todayS();
  const from=p==="7d"?_d(6):p==="month"?monthStartS():p==="year"?t.slice(0,4)+"-01-01":t;
  const n=daysBetween(from,t)+1;
  return {from,to:t,pFrom:rpAddDays(from,-n),pTo:rpAddDays(from,-1)};
}

// Open receivable / payable totals (same rules as the Money Position chart)
function dashOwed(){
  let recv=0,pay=0,recvN=0;
  (DB.get("customers")||[]).filter(c=>c.profileType!=="supplier").forEach(c=>{ const v=calcCustomerDisplayBalance(c.id); if(v>0){ recv+=v; recvN++; } else pay+=-v; });
  (DB.get("suppliers")||[]).filter(sp=>sp.profileType!=="customer"&&!sp.linkedCustomerId).forEach(sp=>{ const v=calcSupplierDisplayBalance(sp.id); if(v>0) pay+=v; else if(v<0){ recv+=-v; } });
  return {recv,pay,recvN};
}

// A failing section shows a small notice instead of taking the whole dashboard down.
export class DashGuard extends Component {
  constructor(p){ super(p); this.state={err:null}; }
  static getDerivedStateFromError(err){ return {err}; }
  render(){
    if(this.state.err) return <div data-dash="guard" style={{background:"#fff",border:"1px solid var(--as-border)",borderRadius:8,padding:"14px 16px",fontSize:13,color:"var(--as-text-3)"}}>{this.props.name} is not available right now.</div>;
    return this.props.children;
  }
}

const DASH_TAG={OVERDUE:["#B91C1C","#FEE2E2"],EXPIRY:["#92400E","#FEF3C7"],LOW:["#92400E","#FEF3C7"]};


export function DashboardPage({mode,navigate,noQuick}){
  const isCust=mode==="customer";
  const company=DB.getObj("company");
  const cur=company.currency ?? "Rs.";
  const o=dashOpts();
  const [period,setPeriod]=useBackState(company.dashPeriod||"today");
  const [inCrumb,setInCrumb]=useState(()=>CRUMB_HOSTS>0);
  useEffect(()=>{ if(!inCrumb||!o.period) return;
    setCrumbNode(<div data-dash="period" style={{display:"flex",border:"1px solid var(--as-border)",borderRadius:6,overflow:"hidden",background:"#fff"}}>
      {DASH_PERIODS.map(([k,l])=>(
        <button key={k} type="button" data-dash={"period-"+k} onClick={()=>setPeriod(k)}
          style={{height:26,padding:"0 12px",border:"none",cursor:"pointer",fontSize:12,fontWeight:600,background:pr===k?"#1769e0":"#fff",color:pr===k?"#fff":"var(--as-text-2)"}}>{l}</button>))}
    </div>);
  });
  useEffect(()=>()=>setCrumbNode(null),[]);
  useEffect(()=>{ setInCrumb(CRUMB_HOSTS>0); },[]);
  const [range,setRange]=useBackState(7);
  const [topBy,setTopBy]=useBackState(isCust?"customers":"suppliers");
  const [showAll,setShowAll]=useState(false);
  const pr=o.period?period:(company.dashPeriod||"today");
  const R=dashRange(pr);
  const vs=pr==="today"?"yesterday":"previous period";
  const bills=DB.get("bills")||[];
  const sumIn=(arr,f,t,k)=>arr.filter(x=>x.date&&x.date>=f&&x.date<=t).reduce((a,x)=>a+(Number(x[k])||0),0);
  const both=(arr,k)=>[sumIn(arr,R.from,R.to,k),sumIn(arr,R.pFrom,R.pTo,k)];
  const presetFor=()=>pr==="today"?{range:"today"}:pr==="month"?{range:"month"}:{from:R.from};
  const go=(key,p,con)=>()=>{ setNavPreset({...presetFor(),...(p||{})}); navigate(key,con); };
  const goPlain=key=>()=>navigate(key);

  const saleBills=bills.filter(b=>b.type==="sale"), purBills=bills.filter(b=>b.type==="purchase");
  const [sale,pSale]=both(saleBills,"netTotal"), [pur,pPur]=both(purBills,"netTotal");
  const [sret,pSret]=both(DB.get("sale_returns")||[],"netRefundable"), [pret,pPret]=both(DB.get("purchase_returns")||[],"netRefundable");
  const [exp,pExp]=both(DB.get("expenses")||[],"amount"), [paid,pPaid]=both(DB.get("supplier_payments")||[],"amount");
  const {cash,bank}=dashCashBank();
  const owed=dashOwed();
  const bankCount=(DB.get("banks")||[]).filter(b=>b.status!=="inactive").length;
  const supCount=(DB.get("suppliers")||[]).filter(sp=>sp.status!=="inactive"&&sp.profileType!=="customer").length;
  const pl=useMemo(()=>{
    if(!o.profit) return null;
    try{ const sh={fcm:null,cache:{}}; return {cur:plCalc(R.from,R.to,sh),prev:plCalc(R.pFrom,R.pTo,sh)}; }catch(e){ return null; }
  },[pr,o.profit,R.from]);
  const cmpOn=o.compare;
  const kc=(arr)=>cmpOn?_pct(arr[0],arr[1]):undefined;
  const signed=v=>`${v<0?"-":""}${fmtAmt(Math.abs(v))}`;
  const kmoney=v=>`${v<-0.004?"-":""}${cur} ${fmtAmt(Math.abs(v))}`;   // currency from Settings, minus kept

  const profitCard=pl&&!costHidden()&&(()=>{ const n=pl.cur.netProfit, pv=pl.prev.netProfit; const loss=n<-0.004;
    return <DashKpi key="np" dk="profit" label={loss?"Net Loss":"Net Profit"} value={kmoney(n)} valueColor={loss?DC.red:n>0.004?DC.green:"#111827"}
      cmp={cmpOn?_pct(n,pv):undefined} kind="good" vs={vs} sub={loss?"Loss in this period":`${pl.cur.netMargin.toFixed(1)}% margin`} onClick={goPlain("pl_report")}/>; })();
  const cashCard=<DashKpi key="cash" dk="cash" label="Cash in Hand" value={kmoney(cash)} valueColor={dashNegColor(cash)} sub="Right now" onClick={goPlain("cashbook")}/>;
  const bankCard=o.bank&&<DashKpi key="bank" dk="bank" label="Bank" value={kmoney(bank)} valueColor={dashNegColor(bank)} sub={`${bankCount} account${bankCount===1?"":"s"}`} onClick={goPlain("banks")}/>;
  const kpis=isCust?[
    <DashKpi key="s" dk="sale" label="Sale" value={kmoney(sale)} cmp={kc([sale,pSale])} vs={vs} kind="good" onClick={go("cust_records")}/>,
    <DashKpi key="sr" dk="sret" label="Sale Return" value={kmoney(sret)} cmp={kc([sret,pSret])} vs={vs} kind="bad" onClick={go("sale_return",{tab:"history"})}/>,
    <DashKpi key="e" dk="exp" label="Expenses" value={kmoney(exp)} cmp={kc([exp,pExp])} vs={vs} kind="bad" onClick={go("expenses",{tab:"list"})}/>,
    profitCard,
    o.recv&&<DashKpi key="r" dk="recv" label="Receivable" value={kmoney(owed.recv)} sub={`Right now · ${owed.recvN} customer${owed.recvN===1?"":"s"}`} onClick={()=>{ setNavPreset({tab:"debit",who:"customer"}); navigate("debit_list"); }}/>,
    cashCard,bankCard,
  ]:[
    <DashKpi key="p" dk="pur" label="Purchase" value={kmoney(pur)} cmp={kc([pur,pPur])} vs={vs} onClick={go("sup_records",{},"supplier")}/>,
    <DashKpi key="pp" dk="paid" label="Payments Made" value={kmoney(paid)} cmp={kc([paid,pPaid])} vs={vs} onClick={go("sup_payment",{tab:"history"})}/>,
    <DashKpi key="pr" dk="pret" label="Purchase Return" value={kmoney(pret)} cmp={kc([pret,pPret])} vs={vs} onClick={go("purchase_return",{tab:"history"},"supplier")}/>,
    profitCard,
    o.recv&&<DashKpi key="py" dk="payable" label="Payable" value={kmoney(dashPayable())} sub={`Right now · ${supCount} supplier${supCount===1?"":"s"}`} onClick={goPlain("sup_credit")}/>,
    cashCard,bankCard,
  ];

  // quick access: one compact row of buttons
  // v130: Credit List / P&L / Financial are not dashboard tiles (modules + routes stay; P&L & Financial live in the Reports group)
  const quick=(isCust?CUST_QUICK:SUP_QUICK).filter(q=>q.key!=="sup_po"||billOpts().purchaseOrders).filter(q=>!["credit_list","pl_report","financial"].includes(q.key)).filter(q=>navAllowed(q.key));

  // trend
  const main=isCust?saleBills:purBills;
  const second=isCust?(DB.get("expenses")||[]):(DB.get("purchase_returns")||[]);
  const secField=isCust?"amount":"netRefundable";
  const days=[]; for(let i=range-1;i>=0;i--) days.push(_d(i));
  const trend=days.map(d=>({key:d,label:range<=7?["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][new Date(d+"T00:00:00").getDay()]:String(+d.slice(8)),
    a:main.filter(b=>b.date===d).reduce((x,b)=>x+(b.netTotal||0),0), b:second.filter(x=>x.date===d).reduce((t,x)=>t+(x[secField]||0),0)}));
  const sA=isCust?"Sales":"Purchases", sB=isCust?"Expenses":"Returns";
  const sub1=range===7?"Last 7 days":"Last 30 days";

  // top list
  const inRange=main.filter(b=>b.date>=days[0]);
  let topRows=[];
  // Top lists are NET: returns inside the same window are deducted (customer: sale returns, supplier: purchase returns)
  const retsIn=(isCust?(DB.get("sale_returns")||[]):(DB.get("purchase_returns")||[])).filter(r=>r.date>=days[0]);
  if(topBy==="items"){
    const m={}; inRange.forEach(b=>{ const sub=b.subTotal||0, kf=sub>0?Math.max(0,1-(b.discAmt||0)/sub):1; (b.items||[]).forEach(it=>{ const k=it.itemId||it.name; m[k]=m[k]||{label:it.name||"Item",value:0}; m[k].value+=(it.amount||0)*kf; }); });
    retsIn.forEach(r=>{ const sub=r.subTotal||0, kf=sub>0&&r.netRefundable!==undefined?r.netRefundable/sub:1; (r.items||[]).forEach(it=>{ const k=it.itemId||it.name; if(m[k]) m[k].value-=(it.returnPrice||0)*kf; }); });
    topRows=Object.values(m);
  } else {
    const m={}; inRange.forEach(b=>{ const id=isCust?b.customerId:b.supplierId; const nm=isCust?b.customerName:b.supplierName; const k=id||nm||"-"; m[k]=m[k]||{label:nm||"Walk-in",value:0}; m[k].value+=(b.netTotal||0); });
    retsIn.forEach(r=>{ const id=isCust?r.customerId:r.supplierId; const nm=isCust?r.customerName:r.supplierName; const k=id||nm||"-"; if(m[k]) m[k].value-=(r.netRefundable||0); });
    topRows=Object.values(m);
  }
  topRows=topRows.filter(r=>r.value>0).sort((x,y)=>y.value-x.value).slice(0,5);
  const topTitle=topBy==="items"?(isCust?"Top Items by Sales":"Top Items by Purchase"):(isCust?"Top Customers by Net Sales":"Top Suppliers by Net Purchase");
  const openTop=()=>{ setNavPreset({from:_d(range-1),tab:topBy==="items"?"items":(isCust?"flow":"pur")}); navigate("reports"); };

  // owed list
  const customers=(DB.get("customers")||[]).filter(c=>c.profileType!=="supplier");
  const suppliers=(DB.get("suppliers")||[]).filter(sp=>sp.profileType!=="customer"&&!sp.linkedCustomerId);
  const owedRows=(isCust
    ?customers.map(c=>({label:c.name,value:calcCustomerDisplayBalance(c.id),onClick:()=>{DB.set("soa_open_customer",c.id);navigate("cust_soa");}}))
    :suppliers.map(sp=>({label:sp.name,value:calcSupplierDisplayBalance(sp.id),onClick:()=>{DB.set("soa_open_supplier",sp.id);navigate("sup_soa");}}))
  ).filter(r=>r.value>0.0001).sort((x,y)=>y.value-x.value).slice(0,5);
  const openOwed=()=>{ if(isCust){ setNavPreset({tab:"debit",who:"customer"}); navigate("debit_list"); } else navigate("sup_credit"); };

  // needs attention: overdue + expiry + low stock in one list
  const overdue=overdueParties(isCust,company.overdueDays ?? 30);
  const expDays=company.expiryAlertDays ?? 30;
  const hasTrackExp=(DB.get("inventory")||[]).some(i=>i.trackExpiry&&i.status!=="inactive");
  const expRows=hasTrackExp?expiryRows().filter(r=>r.days<=expDays):[];
  const low=(DB.get("inventory")||[]).filter(i=>(i.lowAlert||0)>0&&(i.stock||0)<=(i.lowAlert||0)).sort((x,y)=>(x.stock||0)-(y.stock||0));
  const alerts=[
    ...overdue.map(r=>({tag:"OVERDUE",label:r.label,right:<><span style={{color:DC.red}}>{`${cur} ${fmtAmt(r.value)}`}</span><span style={{color:"var(--as-text-2)",fontWeight:500}}>{` · ${r.days} days`}</span></>,rc:"#374151",
      go:()=>{DB.set(isCust?"soa_open_customer":"soa_open_supplier",r.id);navigate(isCust?"cust_soa":"sup_soa");}})),
    ...expRows.map(r=>({tag:"EXPIRY",label:r.item.name,right:r.days<0?`Expired ${-r.days} day${-r.days>1?"s":""} ago`:r.days===0?"Expires today":`${r.days} day${r.days>1?"s":""} left`,rc:r.days<0?DC.red:DC.amber,go:()=>navigate("inventory")})),
    ...low.map(i=>({tag:"LOW",label:i.name,right:`${i.stock||0} / alert ${i.lowAlert}`,rc:(i.stock||0)<=0?DC.red:DC.amber,go:()=>{setNavPreset({low:true});navigate("inventory");}})),
  ];
  const shownAlerts=alerts.slice(0,6);
  const alertSub=alerts.length?[overdue.length&&`${overdue.length} overdue`,low.length&&`${low.length} low stock`,expRows.length&&`${expRows.length} expiry`].filter(Boolean).join(" · "):"Nothing needs attention";

  // recent activity (the Daily Activities feed)
  let recent=[];
  if(o.activity){ try{ recent=buildDayRows({...DA_OPT_DEFAULTS,...(company.dayOpts||{}),amount:true,bankCols:true}).slice(0,8); }catch(e){ recent=[]; } }
  const money=v=>`${cur} ${fmtAmt(v)}`;

  const row2=[o.activity,o.money,o.owed].filter(Boolean).length;
  const row1=[o.trend,o.top,o.attention].filter(Boolean).length;
  const cols=n=>({display:"grid",gap:12,marginTop:12,gridTemplateColumns:n===3?"minmax(0,1.4fr) minmax(0,1fr) minmax(0,1fr)":`repeat(${Math.max(n,1)},minmax(0,1fr))`});

  return (
    <div data-dash="page">
      {o.period&&(()=>{ const sel=(
        <div data-dash="period" style={{display:"flex",border:"1px solid var(--as-border)",borderRadius:6,overflow:"hidden",background:"#fff"}}>
          {DASH_PERIODS.map(([k,l])=>(
            <button key={k} type="button" data-dash={"period-"+k} onClick={()=>setPeriod(k)}
              style={{height:26,padding:"0 12px",border:"none",cursor:"pointer",fontSize:12,fontWeight:600,background:pr===k?"#1769e0":"#fff",color:pr===k?"#fff":"var(--as-text-2)"}}>{l}</button>))}
        </div>);
        return inCrumb?null:<div style={{display:"flex",justifyContent:"flex-end",marginBottom:12}}>{sel}</div>; })()}

      {o.quick&&!noQuick&&(
        <DashGuard name="Quick access">
          <div data-dash="quick" style={{display:"grid",gridTemplateColumns:`repeat(${Math.max(1,quick.length)},minmax(0,1fr))`,marginTop:-14,marginBottom:12,border:"1px solid #dbe3ee",borderTop:"none",borderRadius:"0 0 12px 12px",overflow:"hidden",background:"linear-gradient(180deg,#f8fafd,#eef3fa)",boxShadow:"0 1px 2px rgba(16,24,40,.04)"}}>
            {quick.map((q,qi)=>(
              <button key={q.key} type="button" onClick={()=>navigate(q.key)} title={q.label}
                onMouseEnter={e=>e.currentTarget.style.background="#eef4fe"} onMouseLeave={e=>e.currentTarget.style.background="transparent"}
                style={{display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:5,minHeight:64,padding:"7px 4px",border:"none",borderLeft:qi?"1px solid #dbe3ee":"none",borderRadius:0,background:"transparent",cursor:"pointer",fontSize:12.5,fontWeight:600,color:"var(--as-text)",textAlign:"center",lineHeight:1.2,minWidth:0}}>
                <QuickIcon name={q.icon} size={20} strokeWidth={2} color="#1769e0"/>
                <span style={{overflow:"hidden",textOverflow:"ellipsis",maxWidth:"100%",whiteSpace:"nowrap"}}>{q.label}</span>
              </button>))}
          </div>
        </DashGuard>)}

      <DashGuard name="Key figures"><div data-dash="kpis" style={dashKpiGrid}>{kpis.filter(Boolean)}</div></DashGuard>

      {row1>0&&(
        <div style={cols(row1)}>
          {o.trend&&<DashGuard name="Trend chart"><div data-dash="trend" style={{height:"100%"}}><DashCard title={isCust?"Sales vs Expenses":"Purchases vs Purchase Returns"} sub={sub1}
            right={<DashToggle value={range} onChange={setRange} options={[[7,"7 Days"],[30,"30 Days"]]}/>}>
            <div style={{display:"flex",gap:14,marginBottom:4}}>
              {[[sA,DC.blue],[sB,DC.amber]].map(([l,c])=>(<span key={l} style={{display:"flex",alignItems:"center",gap:5,fontSize:12.5,color:"var(--as-text-2)"}}><span style={{width:10,height:10,borderRadius:2,background:c}}/>{l}</span>))}
            </div>
            <DashLine data={trend} cur={cur} series={[{k:"a",label:sA,color:DC.blue},{k:"b",label:sB,color:DC.amber}]}/>
          </DashCard></div></DashGuard>}
          {o.top&&<DashGuard name="Top list"><div data-dash="top" style={{height:"100%"}}><DashCard title={topTitle} sub={sub1} viewAll={openTop}
            right={<DashToggle value={topBy} onChange={setTopBy} options={[[isCust?"customers":"suppliers",isCust?"Customers":"Suppliers"],["items","Items"]]}/>}>
            <DashHBars rows={topRows} cur={cur} color={DC.blue}/>
          </DashCard></div></DashGuard>}
          {o.attention&&<DashGuard name="Needs attention"><div data-dash="attention" style={{height:"100%"}}><DashCard title="Needs attention" sub={alertSub} viewAll={alerts.length>6?()=>setShowAll(true):undefined} viewAllAttr="alert-more">
            {alerts.length===0
              ?<div style={{padding:"26px 0",textAlign:"center",fontSize:13,color:"#16A34A",fontWeight:600}}>All clear</div>
              :<div style={{display:"flex",flexDirection:"column"}}>
                {shownAlerts.map((a,i)=>{ const [tc,tb]=DASH_TAG[a.tag]; return (
                  <div key={a.tag+i} data-dash="alert" onClick={a.go} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,padding:"7px 2px",borderBottom:"1px solid #F3F4F6",cursor:"pointer",fontSize:13}}>
                    <span style={{display:"flex",alignItems:"center",gap:7,minWidth:0}}>
                      <span style={{fontSize:10.5,fontWeight:800,letterSpacing:.5,color:tc,background:tb,borderRadius:4,padding:"1px 6px",flexShrink:0}}>{a.tag}</span>
                      <span style={{color:"var(--as-text)",fontWeight:500,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{a.label}</span>
                    </span>
                    <span style={{whiteSpace:"nowrap",fontWeight:700,color:a.rc,fontSize:13}}>{a.right}</span>
                  </div>); })}
              </div>}
          </DashCard></div></DashGuard>}
        </div>)}
      {showAll&&(
        <Modal title={`Needs attention (${alerts.length})`} onClose={()=>setShowAll(false)} width={560}>
          <div data-dash="alert-modal" style={{maxHeight:"60vh",overflowY:"auto",display:"flex",flexDirection:"column"}}>
            {alerts.map((a,i)=>{ const [tc,tb]=DASH_TAG[a.tag]; return (
              <div key={a.tag+i} data-dash="alert-full" onClick={()=>{ setShowAll(false); a.go&&a.go(); }} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,padding:"9px 4px",borderBottom:"1px solid #F3F4F6",cursor:"pointer",fontSize:13.5}}>
                <span style={{display:"flex",alignItems:"center",gap:8,minWidth:0}}>
                  <span style={{fontSize:10.5,fontWeight:800,letterSpacing:.5,color:tc,background:tb,borderRadius:4,padding:"1px 6px",flexShrink:0}}>{a.tag}</span>
                  <span style={{color:"var(--as-text)",fontWeight:500,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{a.label}</span>
                </span>
                <span style={{whiteSpace:"nowrap",fontWeight:700,color:a.rc}}>{a.right}</span>
              </div>); })}
          </div>
        </Modal>)}

      {row2>0&&(
        <div style={cols(row2)}>
          {o.activity&&<DashGuard name="Recent activity"><div data-dash="activity" data-plain="1" style={{height:"100%"}}><DashCard title="Recent Activity" sub="Latest entries from Daily Activities" viewAll={()=>navigate("daily_act")}>
            {recent.length===0
              ?<div style={{padding:"26px 0",textAlign:"center",fontSize:13,color:"var(--as-text-3)"}}>No activity yet</div>
              :<div style={{display:"flex",flexDirection:"column"}}>
                {recent.map((r,i)=>{ const net=r.credit-r.debit;
                  return (
                  <div key={i} data-dash="act-row" onClick={()=>navigate("daily_act")} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,padding:"6px 2px",borderBottom:"1px solid #F3F4F6",cursor:"pointer"}}>
                    <div style={{minWidth:0}}>
                      <div style={{display:"flex",alignItems:"center",gap:6,fontSize:13,fontWeight:600,color:"var(--as-text)"}}>
                        <span style={{whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{r.title}</span>
                        {r.cancelled&&!r.reversal&&<span style={{fontSize:10.5,fontWeight:800,color:"#B91C1C",background:"#FEE2E2",borderRadius:4,padding:"0 5px"}}>CANCELLED</span>}
                        {!r.cancelled&&<SoaStamp e={{sourceType:r.sourceType==="sale_bill"?"sale":r.sourceType==="purchase_bill"?"purchase":"",sourceId:r.sourceId}} o={{stamp:true}}/>}
                      </div>
                      <div style={{fontSize:12,color:"var(--as-text-3)",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{r.account} · {fmtDateTime(r.date,r.createdAt)}</div>
                    </div>
                    <span style={{whiteSpace:"nowrap",fontWeight:700,fontSize:13,color:net>0.004?DC.green:net<-0.004?DC.red:"#6B7280"}}>
                      {r.debit>0&&r.credit>0?`Dr ${fmtAmt(r.debit)} · Cr ${fmtAmt(r.credit)}`:r.debit>0?money(r.debit):r.credit>0?money(r.credit):"—"}</span>
                  </div>); })}
              </div>}
          </DashCard></div></DashGuard>}
          {o.money&&<DashGuard name="Money position"><div data-dash="money" style={{height:"100%"}}><DashCard title="Money Position" sub="Right now">
            <DashDonut cur={cur} slices={[{label:"Cash",value:cash,color:DC.green},{label:"Bank",value:bank,color:DC.blue},{label:"Receivable",value:owed.recv,color:DC.amber},{label:"Payable",value:owed.pay,color:DC.red}]}/>
          </DashCard></div></DashGuard>}
          {o.owed&&<DashGuard name="Balances"><div data-dash="owed" style={{height:"100%"}}><DashCard title={isCust?"Top Receivables (Customers owe you)":"Top Payables (You owe suppliers)"} sub="Click a row to open the statement" viewAll={openOwed}>
            <DashHBars rows={owedRows} cur={cur} color={isCust?DC.amber:DC.red} empty={isCust?"No customer balance pending":"No supplier balance pending"}/>
          </DashCard></div></DashGuard>}
        </div>)}
    </div>
  );
}


export function CustomerDashboard({navigate}) {
  return (
    <div className="mod">
      <BackupNotice navigate={navigate}/>
      <DashboardPage mode="customer" navigate={navigate}/>
    </div>
  );
}


export function SupplierDashboard({navigate}) {
  return (
    <div className="mod">
      <BackupNotice navigate={navigate}/>
      <DashboardPage mode="supplier" navigate={navigate}/>
    </div>
  );
}
