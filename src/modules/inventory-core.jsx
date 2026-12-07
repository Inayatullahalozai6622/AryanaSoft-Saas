// AryanaSoft: module "inventory-core" (auto-split from the original single file; code unchanged)

import { useState } from "react";
import { genId, isoToLocalDate, todayS } from "./dates-entries.jsx";
import { DB, __set__dbCache, _dbCache, dbLoad, dbSave } from "./db.jsx";
import { fmtDate } from "./format-utils.jsx";
import { C } from "./layout.jsx";

// ============================================================
// AryanaSoft — INVENTORY MODULE
// ============================================================

// ── INVENTORY DB HELPERS ──────────────────────────────────────
// Called from the Sale/Purchase Bill modules on every stock movement.
// Stock IN  → purchaseBillStockIn(itemId, qty, billId, billNo)
// Stock OUT → saleBillStockOut(itemId, qty, billId, billNo)

export function stockMovement({ itemId, type, qty, source, sourceId, sourceNo, note, date, createdAt, extra }) {
  // type: 'in' | 'out' | 'audit'
  // source: 'purchase' | 'sale' | 'audit' | 'opening'
  const movements = DB.get("stock_movements");
  const items = DB.get("inventory");
  const idx = items.findIndex(i => i.id === itemId);
  if (idx === -1) return;

  const prevStock = items[idx].stock || 0;
  const newStock  = type === "in" ? prevStock + Number(qty) : prevStock - Number(qty);

  movements.push({
    id:       genId(),
    itemId,
    type,
    qty:      Number(qty),
    source,
    sourceId:  sourceId  || "",
    sourceNo:  sourceNo  || "",
    note:      note      || "",
    prevStock,
    newStock,
    date:      date      || todayS(),
    createdAt: createdAt || new Date().toISOString(),
    ...(extra||{}),
  });

  items[idx].stock = newStock;
  DB.set("stock_movements", movements);
  DB.set("inventory", items);
  return newStock;
}


// Called from Purchase Bill (future)
function purchaseBillStockIn(itemId, qty, billId, billNo, date, createdAt) {
  stockMovement({ itemId, type:"in", qty, source:"purchase", sourceId:billId, sourceNo:billNo, note:`Purchase Bill #${billNo}`, date, createdAt });
}


// Called from Sale Bill (future)
export function saleBillStockOut(itemId, qty, billId, billNo, date, createdAt) {
  stockMovement({ itemId, type:"out", qty, source:"sale", sourceId:billId, sourceNo:billNo, note:`Sale Bill #${billNo}`, date, createdAt });
}


// ══════════════════════════════════════════════════════════════
// FIFO LOT ENGINE  (allocation-based)
//
// Every purchase bill line / opening stock / Dasti-received / audit-in becomes a LOT.
// Every consumer (sale line, Dasti-given, audit-out) stores the exact lots it took from
// (`lots:[{lotId,qty}]`) at the moment it was created. A lot's remaining stock is never
// stored — it is always derived: qty − purchase-returned − Σ(net consumers).
//
//  • A new sale takes the OLDEST lots first.
//  • Editing a sale keeps the lots it already holds; extra qty comes only from lots that
//    existed when the bill was created (lot.createdAt <= bill.createdAt) and still have live
//    stock; removed qty goes back to the lot it came from (newest lot first).
//  • Sale returns / Dasti returns go back into the same lots the original document took from.
//  • A purchase return can only return what is still left in that purchase's lot.
//  • DAMAGED bucket: units can be moved out of a lot's good stock into that same lot's damaged stock
//    (damaged sale-return units, audit "Damaged"). They stay valued at the lot cost until they leave:
//    returned to the supplier, sold from the damaged bucket, or scrapped (the only step that is a loss).
//    good remaining = qty − purRet − sold − other − dmgIn ;  damaged held = dmgIn − pDmg − sDmg − scrap
// ══════════════════════════════════════════════════════════════
const FIFO_EPS = 1e-7;

export const fifoNum  = v => parseFloat(v)||0;

const fifoR6   = v => Math.round(v*1e6)/1e6;


// Takes qty units off the TAIL (newest lot first) of an allocation, one call at a time.
function fifoTailTaker(alloc){
  const stack = (alloc||[]).map(a=>({...a}));
  return function take(q){
    const got=[]; let need=q;
    for(let i=stack.length-1;i>=0&&need>FIFO_EPS;i--){
      const t=Math.min(stack[i].qty,need);
      if(t>0){ stack[i].qty-=t; need-=t; got.push({lotId:stack[i].lotId,qty:t,cost:stack[i].cost}); }
    }
    return got;
  };
}


// ══════════════════════════════════════════════════════════════
// COSTING METHOD  (FIFO ⇄ Average)
// Quantities always come from the stock lots above. The method only decides the UNIT COST used when
// stock leaves (sale, audit-out, scrap, Dasti-out). Method changes are recorded in `cost_method_log`
// ({effective:"YYYY-MM-DD", method}); a document uses the method in force on its own date.
// With no entry in the log nothing below runs and everything stays pure FIFO.
//   • FIFO   : cost = cost of the lots the document took from.
//   • Average: cost = running average (value ÷ qty) at that moment; every purchase re-averages.
//   • Returns go back at the ORIGINAL document's cost; a purchase return leaves at that bill's own rate.
//   • Damaged units stay in the item's value (they are valued at the same average) until they leave.
//   • avg → FIFO: remaining lots are re-priced to the average of that moment (value is preserved).
// ══════════════════════════════════════════════════════════════
export const costLog = () => (DB.get("cost_method_log")||[]).filter(e=>e&&e.effective&&e.method).slice().sort((a,b)=>a.effective.localeCompare(b.effective));

const costMethodAt = (date,log) => { let m="fifo"; for(const e of (log||costLog())){ if(e.effective<=(date||"")) m=e.method; else break; } return m; };

export const costMethodNow = () => costMethodAt(todayS());

// Last method change that has already taken effect — documents dated before it are closed for stock/cost edits.
const costLockDate = () => { const t=todayS(); let d=""; costLog().forEach(e=>{ if(e.effective<=t) d=e.effective; }); return d; };

export const costLockMsg = date => { const L=costLockDate(); return (L&&(date||"")<L) ? `This entry is dated before the costing method change of ${fmtDate(L)}, so it can no longer be changed. Please create a new entry instead.` : ""; };


function costReplay(o){
  const {lots,consumers,retList,segs,itemId,dastiIn}=o;
  const methodOf=d=>costMethodAt(d,segs);
  const lotCost={}, orig={}, rem={}, dmg={};
  const out={saleCost:{},retCost:{},auditCost:{},scrapCost:{},unitByKey:{},evUnit:{}};
  const unitByLot={};
  const ev=[]; let seq=0;
  const push=(t,p,e)=>{ e.t=t||""; e.p=p; e.s=seq++; ev.push(e); };
  lots.forEach(l=>push(l.createdAt||l.date,0,{type:"in",lot:l}));
  (dastiIn||[]).forEach(d=>{ if(fifoNum(d.returned)>0) push(d.createdAt||d.date,1,{type:"dret",lotId:"D|"+d.id,q:fifoNum(d.returned)}); });
  consumers.forEach(c=>{
    if(!c.alloc||!c.alloc.length) return;
    let alloc=c.alloc;
    if(c.kind==="dasti"&&c.returned>0){                       // net of what came back
      const take=fifoTailTaker(c.alloc), back=take(c.returned), g={}; c.alloc.forEach(a=>g[a.lotId]=(g[a.lotId]||0)+a.qty);
      back.forEach(b=>g[b.lotId]-=b.qty); alloc=Object.keys(g).map(id=>({lotId:id,qty:g[id]})).filter(a=>a.qty>FIFO_EPS);
    }
    push(c.createdAt||c.date,3,{type:"out",c,alloc});
  });
  retList.forEach(r=>push(r.createdAt||r.date,2,{type:"ret",r}));
  (DB.get("purchase_returns")||[]).forEach(r=>(r.items||[]).forEach(it=>{
    if(it.itemId!==itemId) return;
    push(r.createdAt||r.date,4,{type:"pr",r,it});
  }));
  (DB.get("damaged_scraps")||[]).filter(x=>x.itemId===itemId).forEach(x=>push(x.createdAt||x.date,5,{type:"scrap",x}));
  ev.sort((a,b)=>a.t<b.t?-1:a.t>b.t?1:(a.p-b.p)||(a.s-b.s));

  let V=0,Q=0,lastAvg=0,lastIn=null,curM="fifo";
  const avgNow=()=>Q>FIFO_EPS?V/Q:lastAvg;
  const bump=m=>{ if(m===curM) return;
    if(curM==="avg"&&m==="fifo"){ const a=avgNow(); Object.keys(lotCost).forEach(id=>{ if((rem[id]||0)+(dmg[id]||0)>FIFO_EPS) lotCost[id]=a; }); }
    curM=m; };
  const unitOf=(m,lotId)=>m==="avg"?avgNow():(lotCost[lotId]??0);
  const takers={};
  ev.forEach(e=>{
    if(e.type==="in"){ const l=e.lot; let c=l.cost;
      if(l.kind==="audit"){ if(Q>FIFO_EPS) c=V/Q; else if(lastIn!==null) c=lastIn; }     // "Found" stock comes in at the average cost on hand at that moment
      else lastIn=c;
      orig[l.id]=c; lotCost[l.id]=c; rem[l.id]=(rem[l.id]||0)+l.qty; V+=l.qty*c; Q+=l.qty; if(Q>FIFO_EPS) lastAvg=V/Q; return; }
    if(e.type==="dret"){ const u=lotCost[e.lotId]??0; rem[e.lotId]=(rem[e.lotId]||0)-e.q; V-=e.q*u; Q-=e.q; return; }
    if(e.type==="out"){
      const c=e.c, m=methodOf(c.date); bump(m);
      const key=c.kind==="sale"?c.docId+(c.dmg?"|d":""):(c.kind==="dasti"?"D|"+c.docId:c.docId);
      if(c.kind==="auditDmg"){ e.alloc.forEach(a=>{ rem[a.lotId]=(rem[a.lotId]||0)-a.qty; dmg[a.lotId]=(dmg[a.lotId]||0)+a.qty; });
        let cost=0; e.alloc.forEach(a=>cost+=a.qty*unitOf(m,a.lotId)); const q=e.alloc.reduce((s,a)=>s+a.qty,0); out.evUnit["audD|"+c.docId]=q>0?cost/q:0; return; }
      let cost=0, q=0; const ul={};
      e.alloc.forEach(a=>{ const u=unitOf(m,a.lotId); ul[a.lotId]=u; cost+=a.qty*u; q+=a.qty;
        if(c.kind==="sale"&&c.dmg) dmg[a.lotId]=(dmg[a.lotId]||0)-a.qty; else rem[a.lotId]=(rem[a.lotId]||0)-a.qty; });
      V-=cost; Q-=q;
      if(c.kind==="sale"){ unitByLot[key]=ul; out.saleCost[c.docId]=(out.saleCost[c.docId]||0)+cost; out.unitByKey[key]=q>0?cost/q:0; if(c.dmg) out.evUnit["sale|"+key]=q>0?cost/q:0; }
      else if(c.kind==="dasti"){ out.unitByKey[key]=q>0?cost/q:0; }
      else if(c.kind==="audit"){ out.auditCost[c.docId]=cost; }
      return;
    }
    if(e.type==="ret"){
      const r=e.r, c0=consumers.find(x=>x.kind==="sale"&&x.docId===r.billId); if(!c0||!c0.alloc) return;
      const key=c0.docId+(c0.dmg?"|d":""), ul=unitByLot[key]; if(!ul) return;
      const tk=takers[r.billId]||(takers[r.billId]=fifoTailTaker(c0.alloc));
      let value=0, dl=c0.dmg?0:r.dmg;
      tk(r.qty).forEach(b=>{ const u=ul[b.lotId]??lotCost[b.lotId]??0; value+=b.qty*u;
        if(c0.dmg) dmg[b.lotId]=(dmg[b.lotId]||0)+b.qty; else rem[b.lotId]=(rem[b.lotId]||0)+b.qty;
        const d=Math.min(b.qty,dl); if(d>0){ rem[b.lotId]-=d; dmg[b.lotId]=(dmg[b.lotId]||0)+d; dl-=d; } });
      V+=value; Q+=r.qty; if(Q>FIFO_EPS) lastAvg=V/Q; out.retCost[r.id]=value; if(r.dmg>0) out.evUnit["ret|"+r.id]=r.qty>0?value/r.qty:0;
      return;
    }
    if(e.type==="pr"){
      const r=e.r, it=e.it, id="P|"+r.billId, m=methodOf(r.date); bump(m);
      const q=fifoNum(it.returnQty); if(q<=0||orig[id]===undefined) return;
      const dq=Math.min(q,fifoNum(it.dmgQty)), dd=Math.min(dq,fifoNum(it.dmgDirect));
      rem[id]=(rem[id]||0)-(q-dq+dd); dmg[id]=(dmg[id]||0)-(dq-dd);
      const u=m==="avg"?orig[id]:(lotCost[id]??0); V-=q*u; Q-=q; out.evUnit["pr|"+r.id]=u;
      return;
    }
    if(e.type==="scrap"){
      const x=e.x, m=methodOf(x.date); bump(m); let cost=0,q=0;
      (x.lots||[]).forEach(a=>{ const u=unitOf(m,a.lotId); cost+=fifoNum(a.qty)*u; q+=fifoNum(a.qty); dmg[a.lotId]=(dmg[a.lotId]||0)-fifoNum(a.qty); });
      V-=cost; Q-=q; out.scrapCost[x.id]=cost; out.evUnit["scrap|"+x.id]=q>0?cost/q:0;
    }
  });
  bump(methodOf(todayS()));          // valuation of what is on hand follows the method in force today
  out.V=V; out.Q=Q; out.avg=avgNow(); out.lotCost=lotCost; out.rem=rem; out.dmg=dmg; out.finalM=curM;
  return out;
}


export function fifoState(itemId, asOn){
  // asOn (optional, "YYYY-MM-DD"): rebuild the stock as it stood at the end of that day — only documents dated on or before it are replayed
  const inAs = x => !asOn || ((x&&x.date)||"")<=asOn;
  const inv   = (DB.get("inventory")||[]).find(i=>i.id===itemId)||{};
  const bills = (DB.get("bills")||[]).filter(inAs);
  const moves = (DB.get("stock_movements")||[]).filter(inAs);
  const dasti = (DB.get("dasti")||[]).filter(d=>d.kind==="stock"&&d.itemId===itemId&&inAs(d));
  const lotsMap = {};
  const addLot = l=>{
    if(l.qty<=0) return;
    const o=lotsMap[l.id];
    if(o){ const tq=o.qty+l.qty; o.cost=(o.cost*o.qty+l.cost*l.qty)/tq; o.qty=tq; if(l.expiry&&(!o.expiry||l.expiry<o.expiry)) o.expiry=l.expiry; }
    else lotsMap[l.id]={...l,purRet:0,sold:0,other:0,dmgIn:0,pDmg:0,sDmg:0,scrap:0};
  };

  // ── lots ──
  if(fifoNum(inv.openingStock)>0 && inAs({date:isoToLocalDate(inv.createdAt)||"1970-01-01"}))
    addLot({id:"O|"+itemId,kind:"opening",srcId:itemId,srcNo:"Opening",date:isoToLocalDate(inv.createdAt)||"1970-01-01",
            createdAt:inv.createdAt||"",qty:fifoNum(inv.openingStock),cost:fifoNum(inv.openingCost),expiry:inv.openingExpiry||""});
  bills.filter(b=>b.type==="purchase").forEach(b=>{
    // A bill-level discount lowers every line's cost in proportion to its value, so no item carries more
    // (or less) of the discount than its share:  unit cost = rate × (1 − discount ÷ bill subtotal)
    const sub=(b.items||[]).reduce((t,x)=>t+fifoNum(x.qty)*fifoNum(x.cp ?? x.rate),0);
    const factor=sub>0?Math.max(0,1-Math.min(fifoNum(b.discAmt),sub)/sub):1;
    (b.items||[]).forEach(it=>{
      if(it.itemId!==itemId) return;
      addLot({id:"P|"+b.id,kind:"purchase",srcId:b.id,srcNo:b.no,date:b.date,createdAt:b.createdAt||b.date,
              qty:fifoNum(it.qty),cost:fifoNum(it.cp ?? it.rate)*factor,expiry:it.expiry||""});
    });
  });
  dasti.filter(d=>d.direction==="in").forEach(d=>
    addLot({id:"D|"+d.id,kind:"dasti",srcId:d.id,srcNo:d.refNo,date:d.date,createdAt:d.createdAt||d.date,
            qty:fifoNum(d.qty),cost:fifoNum(d.lotCost)}));
  moves.filter(m=>m.itemId===itemId&&m.source==="audit"&&m.type==="in").forEach(m=>
    addLot({id:"A|"+m.id,kind:"audit",srcId:m.id,srcNo:"Audit",date:m.date,createdAt:m.createdAt||m.date,
            qty:fifoNum(m.qty),cost:fifoNum(m.lotCost)}));

  // ── consumption ──
  (DB.get("purchase_returns")||[]).filter(inAs).forEach(r=>(r.items||[]).forEach(it=>{
    if(it.itemId!==itemId) return;
    const L=lotsMap["P|"+r.billId], q=fifoNum(it.returnQty), dq=Math.min(q,fifoNum(it.dmgQty));
    const dd=Math.min(dq,fifoNum(it.dmgDirect));        // damaged units returned straight from good stock (never sat in the bucket)
    if(L&&q>0){ L.purRet+=q-dq+dd; L.pDmg+=dq-dd; }
  }));

  const retByBill={}, retList=[];
  (DB.get("sale_returns")||[]).filter(inAs).forEach(r=>(r.items||[]).forEach(it=>{
    if(it.itemId!==itemId) return;
    const q=fifoNum(it.returnQty); if(q<=0) return;
    retByBill[r.billId]=(retByBill[r.billId]||0)+q;
    retList.push({id:r.id,billId:r.billId,qty:q,dmg:Math.min(q,fifoNum(it.dmgQty)),date:r.date||"",createdAt:r.createdAt||r.date||""});
  }));

  const consumers=[];                    // every document that took stock out of this item
  bills.filter(b=>b.type==="sale").forEach(b=>(b.items||[]).forEach(it=>{
    if(it.itemId!==itemId) return;
    consumers.push({kind:"sale",dmg:!!it.dmg,docId:b.id,no:b.no,date:b.date,createdAt:b.createdAt||b.date,
      qty:fifoNum(it.qty),alloc:it.lots,returned:retByBill[b.id]||0});
  }));
  dasti.filter(d=>d.direction==="out").forEach(d=>
    consumers.push({kind:"dasti",docId:d.id,no:d.refNo,date:d.date,createdAt:d.createdAt||d.date,
      qty:fifoNum(d.qty),alloc:d.lots,returned:fifoNum(d.returned)}));
  moves.filter(m=>m.itemId===itemId&&m.source==="audit"&&m.type==="out").forEach(m=>
    consumers.push({kind:m.toDamaged?"auditDmg":"audit",docId:m.id,no:"Audit",date:m.date,createdAt:m.createdAt||m.date,
      qty:fifoNum(m.qty),alloc:m.lots,returned:0}));

  const issues=[], unallocated=[], saleLineCost={}, saleReturnCost={};
  consumers.forEach(c=>{
    if(!c.alloc||!c.alloc.length){ unallocated.push(c); return; }
    const take=fifoTailTaker(c.alloc);
    const back=take(c.returned);                       // units that came back (newest lot first)
    const gross={}; c.alloc.forEach(a=>gross[a.lotId]=(gross[a.lotId]||0)+a.qty);
    back.forEach(b=>gross[b.lotId]-=b.qty);
    Object.keys(gross).forEach(id=>{
      const L=lotsMap[id]; if(!L){ if(gross[id]>FIFO_EPS) issues.push({type:"orphan",doc:c.no,lotId:id}); return; }
      if(c.kind==="sale"&&c.dmg) L.sDmg+=gross[id];
      else if(c.kind==="auditDmg") L.dmgIn+=gross[id];
      else if(c.kind==="sale"||c.kind==="audit") L.sold+=gross[id]; else L.other+=gross[id];
    });
    if(c.kind==="sale"){
      let cost=0; c.alloc.forEach(a=>{ cost+=a.qty*(lotsMap[a.lotId]?.cost ?? fifoNum(a.cost)); });
      saleLineCost[c.docId]=(saleLineCost[c.docId]||0)+cost;   // gross cost of the sale lines (before returns)
    }
  });
  // Cost of each sale return = cost of the units it takes back from the tail of the sale's lots
  const takers={};
  retList.sort((a,b)=>(a.date+a.createdAt).localeCompare(b.date+b.createdAt)).forEach(r=>{
    const c=consumers.find(x=>x.kind==="sale"&&x.docId===r.billId); if(!c||!c.alloc) return;
    const take=takers[r.billId]||(takers[r.billId]=fifoTailTaker(c.alloc));
    let cost=0, dmgLeft=c.dmg?0:r.dmg;      // units of a damaged-bucket sale go back to the damaged bucket on their own
    take(r.qty).forEach(b=>{
      cost+=b.qty*(lotsMap[b.lotId]?.cost ?? fifoNum(b.cost));
      const d=Math.min(b.qty,dmgLeft); if(d>0&&lotsMap[b.lotId]){ lotsMap[b.lotId].dmgIn+=d; dmgLeft-=d; }
    });
    saleReturnCost[r.id]=cost;
  });
  (DB.get("damaged_scraps")||[]).filter(x=>x.itemId===itemId&&inAs(x)).forEach(x=>
    (x.lots||[]).forEach(a=>{ const L=lotsMap[a.lotId]; if(L) L.scrap+=fifoNum(a.qty); }));
  // Dasti-received lot: units handed back leave the lot
  dasti.filter(d=>d.direction==="in").forEach(d=>{ const L=lotsMap["D|"+d.id]; if(L) L.other+=fifoNum(d.returned); });

  const lots=Object.values(lotsMap).sort((a,b)=>(`${a.date}|${a.createdAt}|${a.id}`).localeCompare(`${b.date}|${b.createdAt}|${b.id}`));
  const byId={};
  lots.forEach(l=>{ l.remaining=fifoR6(l.qty-l.purRet-l.sold-l.other-l.dmgIn); l.dmgHeld=fifoR6(l.dmgIn-l.pDmg-l.sDmg-l.scrap); byId[l.id]=l;
    if(l.remaining<-FIFO_EPS) issues.push({type:"negative",lotId:l.id,remaining:l.remaining});
    if(l.dmgHeld<-FIFO_EPS) issues.push({type:"negativeDamaged",lotId:l.id,remaining:l.dmgHeld}); });
  const open=lots.filter(l=>l.remaining>FIFO_EPS);
  const stock=fifoR6(lots.reduce((s,l)=>s+Math.max(0,l.remaining),0));
  const value=lots.reduce((s,l)=>s+Math.max(0,l.remaining)*l.cost,0);
  const dmgStock=fifoR6(lots.reduce((s,l)=>s+Math.max(0,l.dmgHeld),0));
  const dmgValue=lots.reduce((s,l)=>s+Math.max(0,l.dmgHeld)*l.cost,0);
  let nextCost=open.length?open[0].cost:(lots.length?lots[lots.length-1].cost:(fifoNum(inv.cp)||fifoNum(inv.purchasePrice)));
  let stockValue=value, dmgVal=dmgValue, avgCost=stock>0?value/stock:nextCost;
  lots.forEach(l=>{ l.origCost=l.cost; });
  let extra={};
  const log=costLog();
  if(log.some(e=>e.method==="avg")){
    const rp=costReplay({lots,consumers,retList,segs:log,itemId,dastiIn:dasti.filter(d=>d.direction==="in")});
    lots.forEach(l=>{ if(rp.lotCost[l.id]!==undefined) l.cost=rp.lotCost[l.id]; });
    Object.keys(rp.saleCost).forEach(k=>saleLineCost[k]=rp.saleCost[k]);
    Object.keys(rp.retCost).forEach(k=>saleReturnCost[k]=rp.retCost[k]);
    if(rp.finalM==="avg"){ stockValue=stock*rp.avg; dmgVal=dmgStock*rp.avg; avgCost=rp.avg; nextCost=rp.avg; }
    else { stockValue=lots.reduce((s,l)=>s+Math.max(0,l.remaining)*l.cost,0); dmgVal=lots.reduce((s,l)=>s+Math.max(0,l.dmgHeld)*l.cost,0);
           avgCost=stock>0?stockValue/stock:nextCost; }
    extra={unitByKey:rp.unitByKey,auditCost:rp.auditCost,scrapCost:rp.scrapCost,evUnit:rp.evUnit,costMethod:rp.finalM,replay:rp};
  }
  return {itemId,lots,byId,stock,value:stockValue,dmgStock,dmgValue:dmgVal,avgCost,nextCost,unallocated,issues,saleLineCost,saleReturnCost,...extra};
}


// Live stock a document may use: lots that existed when it was created (cutoff = its createdAt).
export function fifoAvailable(itemId,cutoff,st,dmg){
  st=st||fifoState(itemId);
  const f=dmg?"dmgHeld":"remaining";
  return fifoR6(st.lots.filter(l=>l[f]>FIFO_EPS&&(!cutoff||(l.createdAt||"")<=cutoff)).reduce((s,l)=>s+l[f],0));
}


// Decide which lots a line takes from. oldAlloc = lots the line already holds (edit), or [].
export function fifoPlan({itemId,qty,cutoff,oldAlloc,st,dmg}){
  const f=dmg?"dmgHeld":"remaining";   // dmg = take from the damaged bucket instead of good stock
  if(!st) fifoEnsureAllocations(itemId);            // old data gets its lots first
  st=st||fifoState(itemId);
  let alloc=(oldAlloc||[]).map(a=>({...a}));
  const have=alloc.reduce((s,a)=>s+a.qty,0);
  if(qty<have-FIFO_EPS){
    let cut=have-qty;
    for(let i=alloc.length-1;i>=0&&cut>FIFO_EPS;i--){ const t=Math.min(alloc[i].qty,cut); alloc[i].qty-=t; cut-=t; }
    alloc=alloc.filter(a=>a.qty>FIFO_EPS);
  }else if(qty>have+FIFO_EPS){
    let need=qty-have;
    const pool=st.lots.filter(l=>l[f]>FIFO_EPS&&(!cutoff||(l.createdAt||"")<=cutoff));
    const avail=pool.reduce((s,l)=>s+l[f],0);
    if(avail+FIFO_EPS<need) return {ok:false,short:fifoR6(need-avail),available:fifoR6(have+avail)};
    for(const l of pool){
      if(need<=FIFO_EPS) break;
      const t=Math.min(l[f],need), e=alloc.find(a=>a.lotId===l.id);
      if(e) e.qty+=t; else alloc.push({lotId:l.id,qty:t});
      need-=t;
    }
  }
  const ord={}; st.lots.forEach((l,i)=>ord[l.id]=i);
  alloc.sort((a,b)=>(ord[a.lotId]??1e9)-(ord[b.lotId]??1e9));
  alloc=alloc.map(a=>({lotId:a.lotId,qty:fifoR6(a.qty),...(a.cost!==undefined&&!st.byId[a.lotId]?{cost:a.cost}:{})}));
  const total=alloc.reduce((s,a)=>s+a.qty,0);
  const cost=total>0?alloc.reduce((s,a)=>s+a.qty*(st.byId[a.lotId]?.cost ?? fifoNum(a.cost)),0)/total:0;
  return {ok:true,lots:alloc,cost,qty:total};
}


// Weighted unit cost of an allocation, using live lot costs.
export function fifoAllocCost(alloc,st){
  const total=(alloc||[]).reduce((s,a)=>s+a.qty,0);
  return total>0?alloc.reduce((s,a)=>s+a.qty*(st.byId[a.lotId]?.cost ?? fifoNum(a.cost)),0)/total:0;
}


// Stock audit adjustments valued at lot cost: Out = loss, In = gain. Used by P&L, Financial and EOD
// so that an audit changes Inventory (asset) and profit (equity) together and Financial stays balanced.
export const RETURN_REASONS = ["Damaged","Wrong Item","Not Needed","Quality Issue","Other"];

export const SUP_RETURN_REASONS = ["Damaged","Wrong Item","Expired","Excess","Other"];

export const AUDIT_REASONS = ["Damaged","Expired","Theft / Lost","Found / Extra","Count Correction","Other"];

export function stockAdjustments(inRange,sharedCache){
  const moves=(DB.get("stock_movements")||[]).filter(m=>m.source==="audit"&&!m.toDamaged&&inRange(m.date));
  const items=DB.get("inventory")||[]; const cache=sharedCache||{};
  let loss=0, gain=0; const recs=[];
  // Scrapped damaged stock is the loss (value = exact lot cost), it is not booked earlier
  (DB.get("damaged_scraps")||[]).filter(x=>inRange(x.date)).forEach(x=>{
    const st=cache[x.itemId]||(cache[x.itemId]=fifoState(x.itemId));
    const value=st.scrapCost?.[x.id]!==undefined ? st.scrapCost[x.id] : (x.lots||[]).reduce((t,a)=>t+fifoNum(a.qty)*(st.byId[a.lotId]?.cost ?? fifoNum(a.cost)),0);
    loss+=value;
    recs.push({id:x.id,date:x.date,createdAt:x.createdAt,item:items.find(i=>i.id===x.itemId)?.name||"Item",
      type:"out",qty:x.qty,value,reason:"Scrapped",note:x.note||""});
  });
  moves.forEach(m=>{
    let value=0;
    if(m.type==="out"){
      const st=cache[m.itemId]||(cache[m.itemId]=fifoState(m.itemId));
      const lots=m.lots||[];
      value = st.auditCost?.[m.id]!==undefined ? st.auditCost[m.id] : lots.length
        ? lots.reduce((t,a)=>t+fifoNum(a.qty)*(st.byId[a.lotId]?.cost ?? fifoNum(a.cost)),0)
        : fifoNum(m.qty)*fifoNum(items.find(i=>i.id===m.itemId)?.cp);
      loss+=value;
    } else {
      const stI=cache[m.itemId]||(cache[m.itemId]=fifoState(m.itemId));
      value = fifoNum(m.qty)*fifoNum(stI.byId?.["A|"+m.id]?.cost ?? m.lotCost ?? items.find(i=>i.id===m.itemId)?.cp);
      gain+=value;
    }
    recs.push({id:m.id,date:m.date,createdAt:m.createdAt,item:items.find(i=>i.id===m.itemId)?.name||"Item",
      type:m.type,qty:m.qty,value,reason:m.reasonType||"",note:(m.note||"").replace(/^Audit:\s*/,"").replace(m.reasonType?/^[^\u2014]*\u2014\s*/:/^$/,"")});
  });
  return {loss,gain,net:gain-loss,recs};
}


// One-time / lazy: give every consumer that has no allocation yet (old data) its lots,
// replaying them in chronological order (FIFO as if the system had always worked this way).
export function fifoEnsureAllocations(itemId){
  let st=fifoState(itemId);
  const inv0=(DB.get("inventory")||[]).find(i=>i.id===itemId)||{};
  // audit-in movements saved before lots existed have no cost → give them the item's cost now
  let moves=DB.get("stock_movements")||[], mvChanged=false;
  moves.forEach(m=>{ if(m.itemId===itemId&&m.source==="audit"&&m.type==="in"&&m.lotCost===undefined){ m.lotCost=fifoNum(inv0.cp); mvChanged=true; } });
  if(mvChanged){ DB.set("stock_movements",moves); st=fifoState(itemId); }
  // Dasti-received lots saved before lots existed
  let dl=DB.get("dasti")||[], dChanged=false;
  dl.forEach(d=>{ if(d.kind==="stock"&&d.itemId===itemId&&d.direction==="in"&&d.lotCost===undefined){ d.lotCost=fifoNum(inv0.cp); dChanged=true; } });
  if(dChanged){ DB.set("dasti",dl); st=fifoState(itemId); }
  if(!st.unallocated.length) return false;

  const todo=[...st.unallocated].sort((a,b)=>((a.date||"")+(a.createdAt||"")).localeCompare((b.date||"")+(b.createdAt||"")));
  const bills=DB.get("bills")||[]; dl=DB.get("dasti")||[]; moves=DB.get("stock_movements")||[];
  todo.forEach(c=>{
    const net=c.qty;                                   // allocate the full original qty (returns come back from the tail)
    let plan=fifoPlan({itemId,qty:net,cutoff:c.createdAt,oldAlloc:[],st});
    if(!plan.ok){                                      // old data that cannot be satisfied: take what exists, rest at legacy cost
      const pool=st.lots.filter(l=>l.remaining>FIFO_EPS&&(l.createdAt||"")<=(c.createdAt||"")), alloc=[]; let need=net;
      for(const l of pool){ if(need<=FIFO_EPS)break; const t=Math.min(l.remaining,need); alloc.push({lotId:l.id,qty:t}); need-=t; }
      let legacy=0;
      if(c.kind==="sale"){ const b=bills.find(x=>x.id===c.docId); legacy=fifoNum((b?.items||[]).find(i=>i.itemId===itemId)?.cp); }
      if(!legacy) legacy=fifoNum(inv0.cp);
      if(need>FIFO_EPS) alloc.push({lotId:"NEG|"+itemId,qty:fifoR6(need),cost:legacy});
      plan={ok:true,lots:alloc.map(a=>({...a,qty:fifoR6(a.qty)}))};
    }
    plan.lots.forEach(a=>{ const L=st.byId[a.lotId]; if(L){ L.remaining=fifoR6(L.remaining-a.qty); } });
    if(c.kind==="sale"){
      const b=bills.find(x=>x.id===c.docId); const it=b&&(b.items||[]).find(i=>i.itemId===itemId);
      if(it){ it.lots=plan.lots; it.cp=fifoAllocCost(plan.lots,st); }
    }else if(c.kind==="dasti"){
      const d=dl.find(x=>x.id===c.docId); if(d) d.lots=plan.lots;
    }else if(c.kind==="audit"){
      const m=moves.find(x=>x.id===c.docId); if(m) m.lots=plan.lots;
    }
  });
  DB.set("bills",bills); DB.set("dasti",dl); DB.set("stock_movements",moves);
  return true;
}


// ══════════════════════════════════════════════════════════════
// CHRONOLOGICAL ALLOCATION ENGINE  (the single source of truth for "which lot did each unit come from")
//
// Whatever was edited, cancelled or returned, the allocation of every stock-out document is re-derived by
// replaying the item's whole history in time order:  lots arrive → sales / audit-outs / Dasti-given take the
// OLDEST lot that exists at that moment → sale returns go back to the lots of their sale → purchase returns
// leave a named lot → scrap leaves the damaged bucket.  The result is written back to the documents
// (`lots`), so the rest of the app (ledger, P&L, returns) keeps reading the same fields.
// If the replay would be impossible (a document would find no stock, a purchase return no lot stock…)
// nothing is written and a conflict is reported, so the caller can undo the change and tell the user.
// ══════════════════════════════════════════════════════════════
export const FIFO_CONFLICTS = {};

export const fifoConflictMsg = ids => { for(const id of (ids||[])){ const c=FIFO_CONFLICTS[id]; if(c) return c.msg; } return ""; };


function fifoReallocate(itemId,dry){
  const st0=fifoState(itemId);
  const lots=st0.lots;
  if(!lots.length) return {ok:true,changed:false};
  const bills=DB.get("bills")||[], dl=DB.get("dasti")||[], mv=DB.get("stock_movements")||[];
  const ord={}; lots.forEach((l,i)=>{ ord[l.id]=i; });
  const ev=[]; let seq=0;
  const push=(t,p,e)=>{ e.t=t||""; e.p=p; e.s=seq++; ev.push(e); };
  lots.forEach(l=>push(l.createdAt||l.date,0,{type:"in",lot:l}));
  dl.forEach(d=>{ if(d.kind==="stock"&&d.itemId===itemId&&d.direction==="in"&&fifoNum(d.returned)>0) push(d.createdAt||d.date,1,{type:"dret",lotId:"D|"+d.id,q:fifoNum(d.returned)}); });
  const sales=[];
  bills.forEach(b=>{ if(b.type!=="sale") return; (b.items||[]).forEach(it=>{ if(it.itemId!==itemId) return;
    const c={kind:"sale",ref:it,docId:b.id,no:b.no,dmg:!!it.dmg,qty:fifoNum(it.qty),ret:0}; sales.push(c); push(b.createdAt||b.date,3,{type:"out",c}); }); });
  dl.forEach(d=>{ if(d.kind==="stock"&&d.itemId===itemId&&d.direction==="out") push(d.createdAt||d.date,3,{type:"out",c:{kind:"dasti",ref:d,docId:d.id,no:d.refNo,qty:fifoNum(d.qty),ret:fifoNum(d.returned)}}); });
  mv.forEach(m=>{ if(m.itemId===itemId&&m.source==="audit"&&m.type==="out") push(m.createdAt||m.date,3,{type:"out",c:{kind:m.toDamaged?"auditDmg":"audit",ref:m,docId:m.id,no:"Audit",qty:fifoNum(m.qty),ret:0}}); });
  (DB.get("sale_returns")||[]).forEach(r=>(r.items||[]).forEach(it=>{ if(it.itemId!==itemId) return; const q=fifoNum(it.returnQty); if(q<=0) return;
    push(r.createdAt||r.date,2,{type:"ret",r,q,dmg:Math.min(q,fifoNum(it.dmgQty))}); }));
  (DB.get("purchase_returns")||[]).forEach(r=>(r.items||[]).forEach(it=>{ if(it.itemId!==itemId) return; push(r.createdAt||r.date,4,{type:"pr",r,it}); }));
  (DB.get("damaged_scraps")||[]).filter(x=>x.itemId===itemId).forEach(x=>push(x.createdAt||x.date,5,{type:"scrap",x}));
  ev.sort((a,b)=>a.t<b.t?-1:a.t>b.t?1:(a.p-b.p)||(a.s-b.s));

  const rem={}, dmg={}, cost={}, open={};
  const out=new Map(), auditCost={}, takers={};
  let lo=0, conflict=null, lastIn=null;
  const bad=msg=>{ if(!conflict) conflict={ok:false,msg}; };
  const take=(bucket,q)=>{                              // oldest open lot first
    const got=[]; let need=q; const isRem=bucket===rem;
    if(isRem) while(lo<lots.length&&!(open[lots[lo].id]&&rem[lots[lo].id]>FIFO_EPS)) lo++;
    for(let i=isRem?lo:0;i<lots.length&&need>FIFO_EPS;i++){
      const id=lots[i].id; if(!open[id]||!(bucket[id]>FIFO_EPS)) continue;
      const t=Math.min(bucket[id],need); bucket[id]-=t; need-=t; got.push({lotId:id,qty:t});
    }
    return {got,short:need>FIFO_EPS?fifoR6(need):0};
  };
  const back=(id,q)=>{ rem[id]=(rem[id]||0)+q; const i=ord[id]; if(i!==undefined&&i<lo) lo=i; };
  for(const e of ev){
    if(conflict) break;
    if(e.type==="in"){
      const l=e.lot; open[l.id]=true; rem[l.id]=(rem[l.id]||0)+l.qty; dmg[l.id]=dmg[l.id]||0;
      let c=fifoNum(l.origCost??l.cost);
      if(l.kind==="audit"){                              // "Found" stock comes in at the average cost on hand at that moment
        let V=0,Q=0; lots.forEach(x=>{ if(x.id!==l.id&&open[x.id]&&rem[x.id]>FIFO_EPS){ V+=rem[x.id]*cost[x.id]; Q+=rem[x.id]; } });
        if(Q>FIFO_EPS) c=V/Q; else if(lastIn!==null) c=lastIn; auditCost[l.srcId]=c;
      } else lastIn=c;
      cost[l.id]=c; const i=ord[l.id]; if(i<lo) lo=i; continue;
    }
    if(e.type==="dret"){ rem[e.lotId]=(rem[e.lotId]||0)-e.q; if(rem[e.lotId]<-FIFO_EPS) bad(`Stock received on Dasti would go below zero.`); continue; }
    if(e.type==="out"){
      const c=e.c; const bucket=(c.kind==="sale"&&c.dmg)?dmg:rem;
      const r=take(bucket,c.qty);
      if(r.short>0){ bad(`${c.kind==="sale"?"Sale Bill":c.kind==="dasti"?"Dasti entry":"Stock audit"} ${c.no||""} would be short by ${r.short} pcs after this change, because the stock it used is no longer there.`.replace(/\s+/g," ")); continue; }
      const alloc=r.got; out.set(c,alloc);
      if(c.kind==="auditDmg") alloc.forEach(a=>{ dmg[a.lotId]=(dmg[a.lotId]||0)+a.qty; });
      if(c.kind==="dasti"&&c.ret>0){ const tk=fifoTailTaker(alloc); tk(c.ret).forEach(b=>back(b.lotId,b.qty)); }
      continue;
    }
    if(e.type==="ret"){
      const c0=sales.find(x=>x.docId===e.r.billId); if(!c0) continue; const al=out.get(c0); if(!al) continue;
      const tk=takers[e.r.billId]||(takers[e.r.billId]=fifoTailTaker(al));
      let dl2=c0.dmg?0:e.dmg;
      tk(e.q).forEach(b=>{ if(c0.dmg) dmg[b.lotId]=(dmg[b.lotId]||0)+b.qty; else back(b.lotId,b.qty);
        const d=Math.min(b.qty,dl2); if(d>0){ rem[b.lotId]-=d; dmg[b.lotId]=(dmg[b.lotId]||0)+d; dl2-=d; } });
      continue;
    }
    if(e.type==="pr"){
      const id="P|"+e.r.billId; if(open[id]===undefined) continue;
      const q=fifoNum(e.it.returnQty); if(q<=0) continue;
      const dq=Math.min(q,fifoNum(e.it.dmgQty)), dd=Math.min(dq,fifoNum(e.it.dmgDirect));
      rem[id]-=(q-dq+dd); dmg[id]-=(dq-dd);
      if(rem[id]<-FIFO_EPS||dmg[id]<-FIFO_EPS) bad(`Purchase Return ${e.r.refNo||""} would need ${q} pcs from its purchase lot, but that lot would not have them left after this change.`.replace(/\s+/g," "));
      continue;
    }
    if(e.type==="scrap"){
      (e.x.lots||[]).forEach(a=>{ dmg[a.lotId]=(dmg[a.lotId]||0)-fifoNum(a.qty); if(dmg[a.lotId]<-FIFO_EPS) bad(`Scrapped damaged stock would no longer be available after this change.`); });
    }
  }
  if(conflict) return conflict;
  // never leave a lot below zero
  for(const l of lots){ if(rem[l.id]<-FIFO_EPS||dmg[l.id]<-FIFO_EPS) return {ok:false,msg:`Stock of lot ${l.srcNo||""} would go below zero after this change.`.replace(/\s+/g," ")}; }

  // compare with what is stored
  const norm=a=>JSON.stringify((a||[]).map(x=>({lotId:x.lotId,qty:fifoR6(x.qty)})).sort((p,q)=>(ord[p.lotId]??1e9)-(ord[q.lotId]??1e9)));
  let changed=false; const writes=[];
  out.forEach((alloc,c)=>{
    const al=alloc.map(a=>({lotId:a.lotId,qty:fifoR6(a.qty)})).sort((p,q)=>(ord[p.lotId]??1e9)-(ord[q.lotId]??1e9));
    if(norm(c.ref.lots)!==norm(al)){ changed=true; writes.push([c.ref,al]); }
  });
  const costWrites=[];
  mv.forEach(m=>{ if(m.itemId===itemId&&m.source==="audit"&&m.type==="in"&&auditCost[m.id]!==undefined&&Math.abs(fifoNum(m.lotCost)-auditCost[m.id])>1e-9){ changed=true; costWrites.push([m,auditCost[m.id]]); } });
  if(!changed||dry) return {ok:true,changed,rem,dmg};

  const snap=[JSON.stringify(bills),JSON.stringify(dl),JSON.stringify(mv)];
  writes.forEach(([ref,al])=>{ ref.lots=al; });
  costWrites.forEach(([m,c])=>{ m.lotCost=c; });
  DB.set("bills",bills); DB.set("dasti",dl); DB.set("stock_movements",mv);
  const post=fifoState(itemId);
  const mism=post.lots.some(l=>Math.abs(l.remaining-(rem[l.id]||0))>1e-5||Math.abs(l.dmgHeld-(dmg[l.id]||0))>1e-5)||post.unallocated.length;
  if(mism){ console.error("[fifoReallocate] replay mismatch — kept the previous allocation",itemId);
    DB.set("bills",JSON.parse(snap[0])); DB.set("dasti",JSON.parse(snap[1])); DB.set("stock_movements",JSON.parse(snap[2]));
    return {ok:false,msg:"Stock lots could not be recalculated for this item."}; }
  return {ok:true,changed:true,rem,dmg};
}

// kept under its old name: every caller that used to "rebalance" now gets the full chronological replay
function fifoRebalance(itemId){ const r=fifoReallocate(itemId); return !!(r&&r.ok&&r.changed); }

// All-or-nothing guard for edits: snapshot before, and if the full replay finds the change impossible, undo everything.
export function costTxBegin(){ try{ return JSON.stringify(dbLoad()); }catch(e){ return null; } }

export function costTxEnd(tx,ids){
  const m=fifoConflictMsg(ids); if(!m) return "";
  if(tx){ try{ __set__dbCache(JSON.parse(tx)); dbSave(); }catch(e){ console.error("[costTxEnd]",e); } }
  (ids||[]).forEach(id=>{ delete FIFO_CONFLICTS[id]; });
  return "This change cannot be saved. "+m;
}


// THE single entry point (kept under its old name — every save already calls it).
// Rebuilds lots, writes stock + cost fields on the item and refreshes the frozen cost on sale lines.
export function recomputeItemCost(itemId){
  const inv=DB.get("inventory")||[];
  const idx=inv.findIndex(i=>i.id===itemId);
  if(idx===-1) return;
  fifoEnsureAllocations(itemId);
  { const re=fifoReallocate(itemId); if(re&&re.ok===false) FIFO_CONFLICTS[itemId]=re; else delete FIFO_CONFLICTS[itemId]; }
  const st=fifoState(itemId);
  // refresh the frozen unit cost on sale lines / dasti-out records (a purchase-rate edit changes lot cost)
  const bills=DB.get("bills")||[]; let bChanged=false;
  bills.forEach(b=>{ if(b.type!=="sale") return; (b.items||[]).forEach(it=>{
    if(it.itemId!==itemId||!it.lots||!it.lots.length) return;
    const c=st.unitByKey?.[b.id+(it.dmg?"|d":"")] ?? fifoAllocCost(it.lots,st);
    if(Math.abs(c-fifoNum(it.cp))>1e-9){ it.cp=c; bChanged=true; }
  }); });
  if(bChanged) DB.set("bills",bills);
  const dl=DB.get("dasti")||[]; let dChanged=false;
  dl.forEach(d=>{ if(d.kind==="stock"&&d.itemId===itemId&&d.direction==="out"&&d.lots&&d.lots.length){
    const c=st.unitByKey?.["D|"+d.id] ?? fifoAllocCost(d.lots,st); if(Math.abs(c-fifoNum(d.unitCost))>1e-9){ d.unitCost=c; dChanged=true; } } });
  if(dChanged) DB.set("dasti",dl);
  const cur=DB.get("inventory")||[]; const i2=cur.findIndex(i=>i.id===itemId); if(i2===-1) return st;
  cur[i2].stock=st.stock;
  if(st.lots.length){ cur[i2].cp=st.avgCost; cur[i2].purchasePrice=st.avgCost; }   // shown cost = average of stock on hand (profit still uses exact lots)
  cur[i2].nextCost=st.nextCost;
  cur[i2].avgCost=st.avgCost; cur[i2].stockValue=st.value;
  cur[i2].dmgStock=st.dmgStock; cur[i2].dmgValue=st.dmgValue;   // damaged bucket (held at cost, outside sellable stock)
  DB.set("inventory",cur);
  return {stock:st.stock,cost:st.nextCost};
}


// Rate typed on the most recent Purchase Bill for this item (same supplier first) — pre-fills the purchase form.
export function lastPurchaseRate(itemId,supplierId,excludeBillId){
  const rows=[];
  (DB.get("bills")||[]).forEach(b=>{
    if(b.type!=="purchase"||b.id===excludeBillId) return;
    const it=(b.items||[]).find(x=>x.itemId===itemId); if(!it) return;
    const r=fifoNum(it.rate ?? it.cp); if(r<=0) return;
    rows.push({r,sup:supplierId&&b.supplierId===supplierId?1:0,at:(b.createdAt||b.date||"")});
  });
  if(!rows.length) return 0;
  rows.sort((a,b)=>(b.sup-a.sup)||b.at.localeCompare(a.at));
  return rows[0].r;
}

// Item worth at cost (sum of remaining lots) — falls back for items never rebuilt.
export const fifoItemWorth = i => (i.stockValue!==undefined ? i.stockValue : (i.stock||0)*(i.purchasePrice||i.cp||0));


// How much of a purchase lot is already gone (sold, returned to supplier, given on Dasti…).
export function fifoLotUsage(itemId,lotId){
  const L=fifoState(itemId).byId[lotId];
  return L?fifoR6(L.qty-L.remaining):0;
}

// Exact FIFO cost of every sale line and sale return, for P&L. Keys: `${billId}|${itemId}` / `${returnId}|${itemId}`.
export function fifoCostMaps(){
  const line={}, ret={};
  (DB.get("inventory")||[]).forEach(i=>{
    const st=fifoState(i.id);
    Object.keys(st.saleLineCost).forEach(k=>line[k+"|"+i.id]=st.saleLineCost[k]);
    Object.keys(st.saleReturnCost).forEach(k=>ret[k+"|"+i.id]=st.saleReturnCost[k]);
  });
  return {line,ret};
}

// One-time upgrade: give every old document its lots and rebuild every item.
export function fifoMigrateAll(){
  try{
    const mig=DB.getObj("migrations");
    if(mig.fifoLots) return;
    (DB.get("inventory")||[]).forEach(i=>recomputeItemCost(i.id));
    DB.setObj("migrations",{...DB.getObj("migrations"),fifoLots:true});
  }catch(e){ console.error("[fifoMigrateAll]",e); }
}


// Lots that still have stock and an expiry date (only items with "Track Expiry"), soonest first
export function expiryRows(){
  const t0=new Date(todayS()+"T00:00:00"), rows=[];
  (DB.get("inventory")||[]).filter(i=>i.trackExpiry&&i.status!=="inactive").forEach(i=>{
    fifoState(i.id).lots.forEach(l=>{
      if(!l.expiry||l.remaining<=FIFO_EPS) return;
      rows.push({item:i,lot:l,expiry:l.expiry,qty:l.remaining,days:Math.round((new Date(l.expiry+"T00:00:00")-t0)/86400000)});
    });
  });
  return rows.sort((a,b)=>a.expiry.localeCompare(b.expiry));
}

// Extra facts per item for the Inventory list: last purchase / last sale and the nearest expiry
export function invMeta(){
  const m={}, g=id=>m[id]||(m[id]={});
  (DB.get("bills")||[]).forEach(b=>{
    const at=b.createdAt||b.date||"";
    (b.items||[]).forEach(it=>{
      const x=g(it.itemId);
      if(b.type==="purchase"){ if(!x.pAt||at>x.pAt){ x.pAt=at; x.pRate=fifoNum(it.rate ?? it.cp); x.pDate=b.date; x.pSup=b.supplierName||""; } }
      else if(b.type==="sale"){ if(!x.sAt||at>x.sAt){ x.sAt=at; x.sDate=b.date; } }
    });
  });
  expiryRows().forEach(r=>{ const x=g(r.item.id); if(!x.exp||r.expiry<x.exp) x.exp=r.expiry; });
  return m;
}


// ── ITEM RULES: names, history, master lists ──────────────────
// Same idea as party names: spaces and capitals are ignored ("Sugar 1Kg" = "Sugar1kg"). Dots and dashes still count.
export const normItemName = n => String(n||"").toLowerCase().replace(/[\s ]+/g,"");


// Everything that has ever touched an item (the opening-stock entry does not count)
export function itemHistory(itemId){
  const parts=[]; const add=(label,n)=>{ if(n>0) parts.push({label,n}); };
  const bills=DB.get("bills")||[];
  add("Sale bills",bills.filter(b=>b.type==="sale"&&(b.items||[]).some(i=>i.itemId===itemId)).length);
  add("Purchase bills",bills.filter(b=>b.type==="purchase"&&(b.items||[]).some(i=>i.itemId===itemId)).length);
  add("Sale returns",(DB.get("sale_returns")||[]).filter(r=>(r.items||[]).some(i=>i.itemId===itemId)).length);
  add("Purchase returns",(DB.get("purchase_returns")||[]).filter(r=>(r.items||[]).some(i=>i.itemId===itemId)).length);
  add("Stock movements",(DB.get("stock_movements")||[]).filter(m=>m.itemId===itemId&&m.source!=="opening").length);
  add("Dasti entries",(DB.get("dasti")||[]).filter(d=>d.kind==="stock"&&d.itemId===itemId).length);
  add("Damaged-stock records",(DB.get("damaged_scraps")||[]).filter(x=>x.itemId===itemId).length);
  add("Quotations",(DB.get("quotations")||[]).filter(q=>(q.items||[]).some(i=>i.itemId===itemId)).length);
  return {total:parts.reduce((t,p)=>t+p.n,0),parts};
}

export const canEditOpening = item => itemHistory(item.id).total===0;


// Category / Brand master lists (stored as names; renaming a name updates every item that uses it)
export const ITEM_LISTS = {category:{key:"item_categories",field:"category",label:"Category"}, brand:{key:"item_brands",field:"brand",label:"Brand"}};

export function masterNames(kind){
  const L=ITEM_LISTS[kind]; const list=DB.get(L.key)||[]; let changed=false;
  (DB.get("inventory")||[]).forEach(i=>{ const v=String(i[L.field]||"").trim();
    if(v && !list.some(x=>normItemName(x.name)===normItemName(v))){ list.push({id:genId(),name:v}); changed=true; } });
  if(changed) DB.set(L.key,list);
  return list.map(x=>x.name).sort((a,b)=>a.localeCompare(b));
}

export function masterAdd(kind,name){
  const L=ITEM_LISTS[kind], v=String(name||"").trim().replace(/\s+/g," ");
  if(!v) return {ok:false,error:`Enter a ${L.label.toLowerCase()} name.`};
  const list=DB.get(L.key)||[];
  const dup=list.find(x=>normItemName(x.name)===normItemName(v));
  if(dup) return {ok:false,error:`"${dup.name}" already exists.`,name:dup.name};
  list.push({id:genId(),name:v}); DB.set(L.key,list); return {ok:true,name:v};
}


// Dropdown used in the Item form: pick from the list, or add a new entry on the spot
export function ListSelect({kind,value,onChange,style,onFocus,onBlur}){
  const [names,setNames]=useState(()=>masterNames(kind));
  const [adding,setAdding]=useState(false);
  const [txt,setTxt]=useState(""); const [msg,setMsg]=useState("");
  const L=ITEM_LISTS[kind];
  const add=()=>{ const r=masterAdd(kind,txt);
    if(r.ok||r.name){ setNames(masterNames(kind)); onChange(r.name); setAdding(false); setTxt(""); setMsg(""); }
    else setMsg(r.error); };
  if(adding) return (
    <div>
      <div style={{display:"flex",gap:6}}>
        <input autoFocus value={txt} onChange={e=>{setTxt(e.target.value);setMsg("");}} onKeyDown={e=>{ if(e.key==="Enter"){ e.preventDefault(); add(); } }}
          placeholder={`New ${L.label.toLowerCase()}`} style={{...style,flex:1,minWidth:0}} onFocus={onFocus} onBlur={onBlur}/>
        <button type="button" onClick={add} style={{height:36,padding:"0 10px",border:"none",borderRadius:8,background:C.indigo[600],color:"#fff",fontWeight:600,cursor:"pointer"}}>Add</button>
        <button type="button" onClick={()=>{setAdding(false);setMsg("");}} style={{height:36,padding:"0 8px",border:`1px solid ${C.slate[200]}`,borderRadius:8,background:"#fff",cursor:"pointer"}}>✕</button>
      </div>
      {msg && <div style={{fontSize:12,color:C.red[600],marginTop:3}}>{msg}</div>}
    </div>);
  return (
    <select value={value||""} onChange={e=>{ if(e.target.value==="__new"){ setAdding(true); } else onChange(e.target.value); }} style={style}>
      <option value="">— None —</option>
      {names.map(n=><option key={n} value={n}>{n}</option>)}
      <option value="__new">+ Add new {L.label.toLowerCase()}…</option>
    </select>);
}
