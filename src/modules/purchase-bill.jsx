// AryanaSoft: module "purchase-bill" (auto-split from the original single file; code unchanged)

import { afterSave } from "../lib/sync.ts";
import { useSaving } from "./save-gate.jsx";
import { useEffect, useMemo, useRef, useState } from "react";
import { HeldBillsModal, PayFields, PrintToggle, cleanSplits, normInvNo, qtyNum, r2, splitCheck, splitsFromSnap, splitsTotal } from "./bill-common.jsx";
import { normPartyName } from "./customers.jsx";
import { navPreset } from "./dashboard.jsx";
import { SoaDate, bankEntry, cashbookEntry, genId, soaDateAllowed, soaDateErr, todayS } from "./dates-entries.jsx";
import { DB, byStamp, dbTxn } from "./db.jsx";
import { runCommand } from "../lib/serverCommands.ts";
import { AMT_MAX, PName, fmtAmt, fmtDate, round2 } from "./format-utils.jsx";
import { lastPurchaseRate, normItemName, recomputeItemCost, stockMovement } from "./inventory-core.jsx";
import { findItemByCode, logPriceChange } from "./inventory-ui.jsx";
import { C } from "./layout.jsx";
import { calcSupplierDisplayBalance } from "./ledger.jsx";
import { staffAllowInvFields } from "./permissions.jsx";
import { buildBillReceiptHTML, openPrintWindow } from "./print.jsx";
import { DueDateBox, autoDraftClear, autoDraftLoad, autoDraftSave, billOpts, costSuggestion, defaultPrintOpt, heldBillRemove, heldBillSave, heldBillsList } from "./print-options.jsx";
import { hbStyle, nextPurchaseBillNo, nextSeqOf } from "./sale-bill.jsx";
import { KpiVal, RowActionsMenu } from "./shell-widgets.jsx";
import { playConfirmSound, syncPurchaseBillDiscount } from "./sounds-discounts.jsx";
import { Msg, useMsg } from "./toast.jsx";
import { Btn, Modal } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// PURCHASE BILL MODULE
// ══════════════════════════════════════════════════════════════
// v131: Sale Price + Margin % joined box for new AND edit purchase bills.
// margin = markup over P.Price (max +100, minus = selling below cost). Sale price stays freely editable.
// Default +5% is applied only while the sale price is empty (new item, or an old item that has no sale price yet).
const SM_MAX=100, SM_DEFAULT=5;

export function useSaleMargin(ppRef,rpRef){
  const [mgS,setMgS]=useState(""); const [rpKick,setRpKick]=useState(0);
  const ppNow=()=>parseFloat(ppRef.current)||0;
  const putRp=(pp,m)=>{ rpRef.current=String(round2(pp*(1+m/100))); setRpKick(k=>k+1); };
  return {mgS,rpKick,rpRef,
    reset:()=>setMgS(""),
    load:()=>{ const pp=ppNow(), rp=parseFloat(rpRef.current)||0; setMgS(pp>0&&rp>0?String(round2((rp-pp)/pp*100)):""); },
    onPP:(v)=>{ ppRef.current=v; const pp=parseFloat(v)||0; if(!(pp>0)) return;
      const rp=parseFloat(rpRef.current)||0, m=parseFloat(mgS);
      if(!(rp>0)&&!isFinite(m)){ setMgS(String(SM_DEFAULT)); putRp(pp,SM_DEFAULT); }   // empty sale price -> P.Price + 5%
      else if(isFinite(m)) putRp(pp,m); },
    onRP:(v)=>{ rpRef.current=v; const rp=parseFloat(v)||0, pp=ppNow();
      if(!(rp>0)) setMgS(""); else if(pp>0) setMgS(String(round2((rp-pp)/pp*100))); },
    onMG:(v)=>{ if(v===""||v==="-"){ setMgS(v); return; }
      let m=parseFloat(v); if(!isFinite(m)) return; m=Math.max(-100,Math.min(SM_MAX,m)); const out=(m!==parseFloat(v))?String(m):v;
      setMgS(out); const pp=ppNow(); if(pp>0) putRp(pp,m); },
  };
}

// Margin is a tiny text on the label row (top-right of the Sale Price box): click it to edit. Shown/typed value never goes above 100.
function SaleMgText({sm}){
  const [ed,setEd]=useState(false);
  const raw=parseFloat(sm.mgS); const m=isFinite(raw)?Math.min(SM_MAX,raw):NaN;
  const col=!isFinite(m)||m===0?"#64748b":m>0?"#16a34a":"#dc2626";
  if(ed) return <input type="number" autoFocus step="0.01" min={-100} max={SM_MAX} value={isFinite(m)?String(m):sm.mgS}
      onChange={e=>sm.onMG(e.target.value)} onBlur={()=>setEd(false)} onKeyDown={e=>{ if(e.key==="Enter"||e.key==="Escape"){ e.preventDefault(); setEd(false); } }}
      style={{width:46,height:16,padding:"0 3px",border:`1px solid ${col}`,borderRadius:4,fontSize:11,fontWeight:700,color:col,textAlign:"right",boxSizing:"border-box",outline:"none"}}/>;
  return <span role="button" tabIndex={0} title="Click to edit margin % (max 100)" onClick={()=>setEd(true)}
      style={{fontSize:7.6,fontWeight:700,color:col,cursor:"pointer",whiteSpace:"nowrap",lineHeight:1}}>{isFinite(m)?(m>0?"+":"")+round2(m)+"%":"—"}</span>;
}

export function SaleMgGroup({sm,base,onKeyDown,kseed,lbl}){
  return (<>
    <div style={{...lbl,display:"flex",justifyContent:"space-between",alignItems:"baseline",gap:2,whiteSpace:"nowrap",overflow:"visible"}}><span>Sale Price</span><SaleMgText sm={sm}/></div>
    <input type="number" min={0} onKeyDown={onKeyDown} onChange={e=>sm.onRP(e.target.value)} defaultValue={sm.rpRef.current} key={kseed+"|"+sm.rpKick} style={base}/>
  </>);
}


export function PurchaseBillModule({navigate}){
  const saving=useSaving();
  const cur      = DB.getObj("company").currency ?? "Rs.";
  const allBanks = DB.get("banks")||[];
  const getInv   = ()=>(DB.get("inventory")||[]).filter(i=>i.status!=="inactive");
  const getSups  = ()=>(DB.get("suppliers")||[]).filter(s=>s.status!=="inactive" && s.profileType!=="customer");

  // Supplier
  const [supSearch,   setSupSearch]   = useState("");
  const [supDrop,     setSupDrop]     = useState(false);
  const [selSup,      setSelSup]      = useState(null);
  const [isNewSup,    setIsNewSup]    = useState(false);
  const supPhoneRef   = useRef("");
  const supAddressRef = useRef("");
  // Phone field: digits and "+" only — no letters/alphabetic text of any kind
  const phoneOnly=e=>{
    if(["Backspace","Delete","Tab","ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key))return;
    if(!/[0-9+]/.test(e.key))e.preventDefault();
  };
  const sanitizePhone=v=>v.replace(/[^0-9+]/g,"");

  // Item search panel
  const [itemSearch,  setItemSearch]  = useState("");
  const [formResetTick, setFormResetTick] = useState(0);
  const [itemDrop,    setItemDrop]    = useState(false);
  const [selItem,     setSelItem]     = useState(null);
  const [isNewItem,   setIsNewItem]   = useState(false);
  const [lowStock,    setLowStock]    = useState("");
  const ppRef       = useRef("");
  const rpRef       = useRef("");
  const qtyRef      = useRef("1");
  const lowStockRef = useRef("");
  const expiryRef   = useRef("");

  // Cart — each row editable
  const [cart, setCart] = useState([]);

  // Payment
  const [discType,     setDiscType]    = useState("pct");
  const [discVal,      setDiscVal]     = useState("");
  const [bankSplits,  setBankSplits]  = useState([]);
  const [cashAmt,      setCashAmt]     = useState("");
  const [comments,     setComments]    = useState("");
  const [printOpt,     setPrintOpt]    = useState(defaultPrintOpt);
  const [errMsg,setErrMsg,errTick]=useMsg();
  const [priceErr,     setPriceErr]    = useState(false);
  const [successMsg,   setSuccessMsg]  = useState(false);
  const opts=billOpts();
  const itemSearchRef=useRef(null), qtyEl=useRef(null), ppEl=useRef(null);
  const [hi,setHi]=useState(0);
  const [fk,setFk]=useState(0);
  const [okMsg,setOkMsg,okTick]=useMsg();
  const [heldOpen,setHeldOpen]=useState(false);
  const [heldTick,setHeldTick]=useState(0);
  const [supInvNo,setSupInvNo]=useState("");
  const [dupAck,setDupAck]=useState(false);
  const [dueDate,setDueDate]=useState("");
  const [soaDate,setSoaDate]=useState("");
  const [ppKick,setPpKick]=useState(0);
  // v130 margin %: sale price follows P.Price by a markup % (negative = selling below cost). Display + edit both ways; sale price stays free to edit.
  const sm=useSaleMargin(ppRef,rpRef);
  const [poLink,setPoLink]=useState(null);   // {id,no,supplierId,supplierName} when receiving against a Purchase Order
  const subRef=useRef(false);
  const [recov,setRecov]=useState(()=>{ if(!billOpts().autoRecover) return null; const d=autoDraftLoad("purchase"); return d&&d.state&&(d.state.cart||[]).length>0?d:null; });
  useEffect(()=>{ if(!okMsg) return; const t=setTimeout(()=>setOkMsg(""),5000); return ()=>clearTimeout(t); },[okMsg]);
  // Items sent from Inventory > Low stock only > Create Purchase Bill (consumed once)
  useEffect(()=>{
    const pre=DB.getObj("purchase_prefill");
    if(!pre||!Array.isArray(pre.items)||pre.items.length===0) return;
    DB.setObj("purchase_prefill",{});
    const inv=DB.get("inventory")||[]; const rows=[]; let skipped=0;
    const poRec=pre.poId?(DB.get("purchase_orders")||[]).find(p=>p.id===pre.poId):null;
    const poSup=poRec?(DB.get("suppliers")||[]).find(s=>s.id===poRec.supplierId):null;
    if(poRec&&poSup){ setPoLink({id:poRec.id,no:poRec.no,supplierId:poRec.supplierId,supplierName:poRec.supplierName}); pickSup(poSup); }
    pre.items.forEach(x=>{
      const it=inv.find(i=>i.id===x.itemId);
      if(!it||it.status==="inactive"||it.trackExpiry||!(x.qty>0)){ skipped++; return; }
      rows.push({rowId:genId(),itemId:it.id,name:it.name,qty:Math.ceil(x.qty),pp:round2(x.rate||lastPurchaseRate(it.id)||it.cp||it.purchasePrice||0)||"",rp:it.salePrice||0,ls:it.lowAlert||0,stock:it.stock||0,isNew:false,expiry:""});
    });
    if(rows.length){ setCart(rows); setOkMsg(poRec?`${rows.length} item${rows.length!==1?"s":""} added from ${poRec.no}. Check the quantities actually received.`:`${rows.length} item${rows.length!==1?"s":""} added from the Reorder list.${skipped?` ${skipped} skipped (expiry-tracked or no quantity needed).`:""} Select the supplier and check the rates.`); }
  },[]);

  // Calculations
  const subTotal = cart.reduce((s,r)=>s+(Number(r.pp)||0)*(Number(r.qty)||0),0);
  const dv       = Number(discVal)||0;
  const discAmt  = Math.max(0,Math.min(subTotal, discType==="pct" ? subTotal*dv/100 : dv));   // never more than the sub total, never negative
  const netTotal = Math.max(0,subTotal-discAmt);
  const cash     = Number(cashAmt)||0;
  const bank     = splitsTotal(bankSplits);
  const netPaid  = r2(cash+bank);
  const splitEnabled = cash>0&&bank>0;
  const selBankId = bankSplits.find(r=>r.bankId)?.bankId||"";
  const remaining= netTotal - netPaid;
  const outstanding = selSup ? calcSupplierDisplayBalance(selSup.id) : 0;
  // Last 3 purchase rates of the selected item (net of nothing — the rate typed on the bill)
  const recentRates = useMemo(()=>{
    if(!opts.recentRates||!selItem) return [];
    const out=[];
    const bs=(DB.get("bills")||[]).filter(b=>b.type==="purchase"&&!b.cancelled)
      .sort((a,b)=>String(b.date).localeCompare(String(a.date))||String(b.createdAt||"").localeCompare(String(a.createdAt||"")));
    for(const b of bs){ const it=(b.items||[]).find(x=>x.itemId===selItem.id); if(it){ out.push({rate:it.rate,date:b.date,sup:b.supplierName||""}); if(out.length===3) break; } }
    return out;
  },[selItem?.id,opts.recentRates]);
  // Same supplier invoice no. already on another (not cancelled) purchase bill of this supplier
  const dupBill = (opts.supInvoice && selSup && supInvNo.trim())
    ? (DB.get("bills")||[]).find(b=>b.type==="purchase"&&!b.cancelled&&b.supplierId===selSup.id&&normInvNo(b.supplierInvoiceNo)===normInvNo(supInvNo)) : null;

  // Dropdowns
  const filtSups  = !supSearch ? getSups()
    : getSups().filter(s=>s.name?.toLowerCase().includes(supSearch.toLowerCase())||s.phone?.includes(supSearch));
  const filtItems = !itemSearch.trim() ? []
    : getInv().filter(i=>i.name?.toLowerCase().includes(itemSearch.toLowerCase())||i.code?.toLowerCase().includes(itemSearch.toLowerCase()));

  useEffect(()=>{ const id=navPreset()?.billSupId; if(!id) return; const sp=(DB.get("suppliers")||[]).find(x=>x.id===id); if(sp&&sp.status!=="inactive") pickSup(sp); },[]);
  const pickSup = s=>{
    setSelSup(s); setSupSearch(s.name);
    supPhoneRef.current   = s.phone||"";
    supAddressRef.current = s.address||"";
    setIsNewSup(false); setSupDrop(false);
  };
  const handleSupInput = val=>{
    setSupSearch(val); setSupDrop(true);
    const m=getSups().find(s=>s.name.toLowerCase()===val.toLowerCase());
    if(m) pickSup(m);
    else { setSelSup(null); setIsNewSup(val.trim().length>0); }
  };

  const pickItem = i=>{
    setSelItem(i); setItemSearch(i.name);
    const lastRate = lastPurchaseRate(i.id, selSup?.id);          // what you typed last time you bought this item
    const startRate = lastRate || i.cp || i.purchasePrice;
    ppRef.current = startRate ? String(round2(startRate)) : "";
    rpRef.current = (i.rate||i.retailPrice||i.salePrice) ? String(round2(i.rate||i.retailPrice||i.salePrice)) : "";
    sm.load();   // margin the item had at its old sale price
    lowStockRef.current = String(i.lowAlert||"");
    setLowStock(String(i.lowAlert||""));
    expiryRef.current = "";
    setIsNewItem(false); setItemDrop(false);
    if(opts.keyboardFlow) setTimeout(()=>{ qtyEl.current?.focus(); },60);
  };
  const handleItemInput = val=>{
    setHi(0);
    setItemSearch(val); setItemDrop(true);
    // typing never auto-selects (even an exact name): the item loads only when picked from the dropdown
    setSelItem(null);
    const exists=getInv().some(i=>normItemName(i.name)===normItemName(val));
    setIsNewItem(val.trim().length>0&&!exists);
  };

  const addToCart=()=>addCore(selItem,false);
  // scan=true: barcode scan adds 1 piece of the picked item
  const addCore=(sel,scan)=>{
    if(!itemSearch.trim()){setErrMsg("Enter item name.");return;}
    if(!sel&&getInv().some(i=>normItemName(i.name)===normItemName(itemSearch))){ setErrMsg("This item already exists — pick it from the dropdown list."); setItemDrop(true); return; }
    const qty = scan?1:(qtyNum(qtyRef.current)||1);
    const pp  = parseFloat(ppRef.current)||0;
    const rp  = parseFloat(rpRef.current)||0;
    const ls  = scan?(parseInt(sel?.lowAlert)||0):(parseInt(lowStock)||0);
    if(!(qty>0)){setErrMsg("Quantity must be greater than 0.");return;}
    if(pp<1){setPriceErr(true);setErrMsg("Purchase price must be at least 1.");return;}
    if(sel?.trackExpiry && !expiryRef.current){setErrMsg(`Enter the expiry date for "${sel.name}".`);return;}
    setPriceErr(false);

    let itemId, itemName, existingStock=0;
    if(sel){ itemId=sel.id; itemName=sel.name; existingStock=sel.stock||0; }
    else { itemId="new-"+Date.now(); itemName=itemSearch.trim(); }

    const expNow=expiryRef.current||"";
    const existing=cart.findIndex(r=>r.itemId===itemId&&!r.isNew);
    // The same item is already in the cart: a different purchase / sale price must never be dropped silently (it used to be) — ask the user to change it in the cart row
    const _itemSale = parseFloat(sel?.salePrice ?? sel?.rate ?? 0)||0;   // the item's own current sale price is only the form default — not something the user typed
    if(existing!==-1 && (Math.abs(pp-(parseFloat(cart[existing].pp)||0))>0.0001 || (rp>0 && Math.abs(rp-(parseFloat(cart[existing].rp)||0))>0.0001 && Math.abs(rp-_itemSale)>0.0001))){
      setErrMsg(`"${itemName}" is already in the cart at purchase price ${fmtAmt(parseFloat(cart[existing].pp)||0)}. Change the price in the cart row if you want a different price.`);
      return;
    }
    if(existing!==-1){
      const updated=[...cart];
      const ex0=updated[existing].expiry||"", ex1=expNow;
      updated[existing]={...updated[existing],qty:updated[existing].qty+qty,expiry:(ex0&&ex1)?(ex0<ex1?ex0:ex1):(ex0||ex1)};
      setCart(updated);
    } else {
      setCart(p=>[...p,{
        rowId:genId(), itemId, name:itemName,
        qty, pp, rp, ls, stock:existingStock,
        isNew:!sel, expiry:expNow,
      }]);
    }
    setItemSearch(""); setSelItem(null); setIsNewItem(false); setItemDrop(false);
    ppRef.current=""; rpRef.current=""; sm.reset(); qtyRef.current="1"; expiryRef.current=""; setLowStock(""); setFormResetTick(t=>t+1);
    setErrMsg("");
    if(opts.keyboardFlow) setTimeout(()=>{ itemSearchRef.current?.focus(); },0);
  };

  const updateRow=(rowId,field,val)=>{
    setCart(p=>p.map(r=>r.rowId===rowId?{...r,[field]:field==="qty"||field==="pp"||field==="rp"?val:val}:r));
  };

  const handlePaid=()=>setCashAmt(String(Math.max(0,r2(netTotal-bank))));

  const resetForm=()=>{
    setSupSearch(""); setSelSup(null); setIsNewSup(false);
    supPhoneRef.current=""; supAddressRef.current="";
    setCart([]); setDiscVal(""); setDiscType("pct");
    setCashAmt(""); setBankSplits([]);
    setComments(""); setErrMsg(""); setSuccessMsg(false);
    setItemSearch(""); setSelItem(null); setLowStock("");
    setSupInvNo(""); setDupAck(false); setDueDate(""); setSoaDate(""); setFk(k=>k+1); setPoLink(null);
    ppRef.current=""; rpRef.current=""; sm.reset(); qtyRef.current="1"; setFormResetTick(t=>t+1);
  };

  // ── Hold / Resume / Recover (each one is switchable in Settings > Bill Options) ──
  const snapPur=()=>({cart,supSearch,selSupId:selSup?.id||null,isNewSup,phone:supPhoneRef.current,address:supAddressRef.current,
    discType,discVal,cashAmt,bankSplits,comments,printOpt,supInvNo,dueDate});
  const applyPur=(sn)=>{
    const inv=DB.get("inventory")||[]; let dropped=0; const rows=[];
    (sn.cart||[]).forEach(r=>{
      if(r.isNew){ rows.push({...r,rowId:genId(),stock:0}); return; }
      const it=inv.find(i=>i.id===r.itemId);
      if(!it||it.status==="inactive"){ dropped++; return; }
      rows.push({...r,rowId:genId(),name:it.name,stock:it.stock||0});
    });
    setCart(rows);
    const sp=sn.selSupId?(DB.get("suppliers")||[]).find(x=>x.id===sn.selSupId&&x.status!=="inactive"&&x.profileType!=="customer"):null;
    const nm=sp?sp.name:(sn.supSearch||"");
    setSupSearch(nm); setSelSup(sp||null); setIsNewSup(!sp&&nm.trim().length>0);
    supPhoneRef.current=sp?(sp.phone||""):(sn.phone||""); supAddressRef.current=sp?(sp.address||""):(sn.address||"");
    setDiscType(sn.discType||"pct"); setDiscVal(sn.discVal||"");
    setCashAmt(sn.cashAmt||""); setBankSplits(splitsFromSnap(sn));
    setComments(sn.comments||""); setPrintOpt(sn.printOpt||defaultPrintOpt());
    setSupInvNo(sn.supInvNo||""); setDupAck(false); setDueDate(sn.dueDate||"");
    setSelItem(null); setItemSearch(""); setFk(k=>k+1); setErrMsg("");
    return {dropped};
  };
  const loadNote=(lead,r)=>`${lead}${r.dropped?` ${r.dropped} item(s) that no longer exist or need an expiry date were removed.`:""}`;
  const holdNow=()=>{
    if(cart.length===0) return;
    heldBillSave("purchase",`${supSearch.trim()||"No supplier"} · ${cart.length} item${cart.length!==1?"s":""} · ${cur} ${fmtAmt(netTotal)}`,snapPur());
    autoDraftClear("purchase"); resetForm(); setHeldTick(t=>t+1); setOkMsg("Bill put on hold. Find it under Held Bills.");
  };
  const resumeHeld=h=>{
    if(cart.length>0) heldBillSave("purchase",`Auto-held · ${supSearch.trim()||"No supplier"} · ${cart.length} item${cart.length!==1?"s":""}`,snapPur());
    heldBillRemove(h.id); const r=applyPur(h.state); setHeldOpen(false); setHeldTick(t=>t+1);
    setOkMsg(loadNote("Held bill resumed.",r));
  };
  const repeatBill=b=>{
    const inv=DB.get("inventory")||[];
    const r=applyPur({cart:(b.items||[]).filter(it=>{ const x=inv.find(i=>i.id===it.itemId); return !(x&&x.trackExpiry); })
        .map(it=>({itemId:it.itemId,name:it.name,qty:it.qty,pp:it.rate,rp:it.rp||0,ls:0,isNew:false,expiry:""})),
      selSupId:b.supplierId,supSearch:b.supplierName,phone:b.phone,address:b.address,discType:b.discType||"pct",discVal:b.discVal?String(b.discVal):"",printOpt:defaultPrintOpt()});
    const skipped=(b.items||[]).filter(it=>{ const x=inv.find(i=>i.id===it.itemId); return x&&x.trackExpiry; }).length;
    setSuccessMsg(false); setOkMsg(loadNote("Bill copied — check the rates, then submit.",{dropped:r.dropped+skipped}));
  };
  useEffect(()=>{
    if(!opts.autoRecover||successMsg) return;
    const t=setTimeout(()=>{
      if(cart.length===0) return;
      if(recov){ if(opts.holdDraft) heldBillSave("purchase","Recovered draft · "+(recov.state.supSearch||"No supplier")+" · "+(recov.state.cart||[]).length+" item(s)",recov.state); setRecov(null); }
      autoDraftSave("purchase",snapPur());
    },500);
    return ()=>clearTimeout(t);
  },[cart,supSearch,discType,discVal,cashAmt,bankSplits,comments,supInvNo]);

  const quickRef=useRef(null);   // a supplier typed into the bill is created by the SERVER first; the bill then uses the id the server gave
  const quickItemsRef=useRef({});   // the same for a new ITEM typed into the bill, by row
  const priceUpdatesRef=useRef([]);   // sale price / low alert changes of the existing items: sent to the server after the bill is accepted
  const submitBill=async()=>{
    if(subRef.current) return; subRef.current=true;
    let done=false;
    try{
      let r=dbTxn(()=>submitBillCore());
      for(let guard=0; guard<4 && (r==="NEED_PARTY"||r==="NEED_ITEMS"); guard++){
        if(r==="NEED_PARTY"){
          const q=await runCommand("party_save",{p_kind:"supplier",p_party:{name:supSearch.trim(),phone:supPhoneRef.current,address:supAddressRef.current,status:"active",profileType:"supplier"}});
          if(!q.ok){ setErrMsg(q.error); subRef.current=false; return; }
          quickRef.current={key:supSearch.trim()+"|"+supPhoneRef.current,party:q.data.party};
        } else {
          for(const row of cart.filter(x=>x.isNew&&!quickItemsRef.current[x.rowId])){
            const pp=parseFloat(row.pp)||0, rp=parseFloat(row.rp)||0, ls=parseInt(row.ls)||0;
            const q=await runCommand("item_save",{p_item:{name:row.name,purchasePrice:pp,salePrice:rp||pp,lowAlert:ls,trackExpiry:!!row.expiry,source:"Purchase Bill"}});
            if(!q.ok){ setErrMsg(q.error); subRef.current=false; return; }
            quickItemsRef.current[row.rowId]=q.data.item;
          }
        }
        r=dbTxn(()=>submitBillCore());
      }
      done=r===true;
      if(done){ quickRef.current=null; quickItemsRef.current={}; }
    }
    catch(e){ setErrMsg("Could not save — nothing was changed. "+(e&&e.message||e)); }
    finally { setTimeout(()=>{ subRef.current=false; },done?400:0); }
  };
  const submitBillCore=()=>{
    setErrMsg("");
    if(!supSearch.trim()){setErrMsg("Please select or enter a supplier.");return;}
    if(isNewSup && supSearch.trim()){
      const nameToCheck = normPartyName(supSearch);
      const sameDup = (DB.get("suppliers")||[]).find(sp=>normPartyName(sp.name)===nameToCheck);
      if(sameDup){ setErrMsg(`This supplier already exists: ${sameDup.name}. Please select it from the list.`); return; }
      const crossDup = (DB.get("customers")||[]).find(c=>normPartyName(c.name)===nameToCheck);
      if(crossDup){ setErrMsg(`This name already exists in the Customer profile: ${crossDup.name}`); return; }
    }
    if(cart.length===0){setErrMsg("Add at least one item.");return;}
    if(!isFinite(netTotal)||netTotal>AMT_MAX){setErrMsg("Bill total is too large. The maximum is "+fmtAmt(AMT_MAX)+".");return;}
    const zeroQty=cart.find(r=>!(r.qty>0));
    if(zeroQty){setErrMsg(`"${zeroQty.name}" quantity must be greater than 0.`);return;}
    const zeroPP=cart.find(r=>!r.pp||r.pp<1);
    if(zeroPP){setErrMsg(`"${zeroPP.name}" purchase price must be at least 1.`);return;}
    {const se=splitCheck(bankSplits,netTotal); if(se){setErrMsg(se);return;}}
    if(poLink && (!selSup||selSup.id!==poLink.supplierId)){setErrMsg(`This bill is linked to ${poLink.no} (${poLink.supplierName}). Select that supplier, or press Unlink on the banner.`);return;}
    if(opts.dueDate && dueDate && remaining>0 && dueDate<todayS()){setErrMsg("Due date cannot be before today.");return;}
    if(dupBill && opts.dupInvoice==="block"){
      setErrMsg(`Supplier invoice "${supInvNo.trim()}" is already recorded for ${selSup.name} (Bill #${dupBill.no}). A duplicate is not allowed.`); return;
    }
    if(dupBill && opts.dupInvoice==="warn" && !dupAck){
      setDupAck(true);
      setErrMsg(`Supplier invoice "${supInvNo.trim()}" is already recorded for ${selSup.name} (Bill #${dupBill.no}). Press SUBMIT again to save it anyway.`); return;
    }

    { // a typed new item must not duplicate an existing item (spaces and capitals are ignored) or another new row
      const seen=new Set((DB.get("inventory")||[]).map(i=>normItemName(i.name)));
      for(const r of cart.filter(x=>x.isNew)){
        const k=normItemName(r.name);
        if(!k){ setErrMsg("Enter a name for the new item."); return; }
        if(seen.has(k)){ setErrMsg(`"${r.name}" already exists as an item. Select it from the list instead of adding a new one.`); return; }
        seen.add(k);
      }
    }
    { const se=soaDateErr(soaDate,"purchase",selSup?.id); if(se){setErrMsg(se);return;} }
    const billNo=nextPurchaseBillNo(), billId=genId(), today=todayS();

    // Supplier
    let supplierId="walk-in", supplierName=supSearch.trim();
    if(isNewSup&&supSearch.trim()){
      // New supplier: the server creates it (and checks name / phone duplicates, permission) before the bill is saved
      if(!quickRef.current||quickRef.current.key!==supSearch.trim()+"|"+supPhoneRef.current) return "NEED_PARTY";
      supplierId=quickRef.current.party.id; supplierName=quickRef.current.party.name;
    } else if(selSup){
      supplierId=selSup.id; supplierName=selSup.name;
    }

    // a new item typed into the bill is created by the server first (it checks name / duplicates / permission)
    if(cart.some(x=>x.isNew&&!quickItemsRef.current[x.rowId])) return "NEED_ITEMS";
    priceUpdatesRef.current=[];
    // Process cart items — new items come from the server, existing items get their price / alert updated by the server after the bill is accepted
    const finalCart=cart.map(r=>{
      const pp  = parseFloat(r.pp)||0;
      const rp  = parseFloat(r.rp)||0;
      const qty = qtyNum(r.qty);
      const ls  = parseInt(r.ls)||0;

      if(r.isNew){
        const made=quickItemsRef.current[r.rowId];
        return {...r, itemId:made.id, pp, rp, qty};
      } else {
        // Purchase cost is NOT blended here: recomputeItemCost() below derives it fresh from the full bill history.
        if(rp>0||ls>0) priceUpdatesRef.current.push({id:r.itemId,...(rp>0?{salePrice:rp}:{}),...(ls>0?{lowAlert:ls}:{})});
        return {...r, pp, rp, qty};
      }
    });

    const bill={
      id:billId, no:billNo, type:"purchase",
      supplierId, supplierName,
      phone:supPhoneRef.current, address:supAddressRef.current,
      items:finalCart.map(r=>({
        itemId:r.itemId, name:r.name,
        qty:qtyNum(r.qty),
        rate:parseFloat(r.pp)||0,
        cp:parseFloat(r.pp)||0,
        rp:parseFloat(r.rp)||0,
        amount:(qtyNum(r.qty))*(parseFloat(r.pp)||0),
        ...(r.expiry?{expiry:r.expiry}:{}),
      })),
      subTotal, discType, discVal:dv, discAmt, netTotal, netPaid,
      splitEnabled, cashAmt:cash, bankAmt:bank, bankId:selBankId, bankSplits:cleanSplits(bankSplits),
      remaining, comments, printOpt, date:today,
      ...(soaDate&&soaDateAllowed()?{soaDate}:{}),
      ...(opts.supInvoice&&supInvNo.trim()?{supplierInvoiceNo:supInvNo.trim()}:{}),
      ...(opts.dueDate&&dueDate&&remaining>0?{dueDate}:{}),
      ...(poLink?{poId:poLink.id,poNo:poLink.no}:{}),
      createdAt:new Date().toISOString(),
    };
    const bills=DB.get("bills")||[]; bills.push(bill); DB.set("bills",bills);
    syncPurchaseBillDiscount(bill); // bill discount → Discounts ledger (P&L: Discount Received)

    // Stock IN
    const ref=`purchase-${billId}`;
    finalCart.forEach(r=>{
      stockMovement({itemId:r.itemId,type:"in",qty:qtyNum(r.qty),
        source:"purchase",sourceId:billId,sourceNo:billNo,
        note:`Purchase #${billNo} — ${supplierName}`,date:today});
    });
    // Recompute cost fresh from full history now that the bill is saved — the
    // single source of truth for this item's cost basis, correct no matter what.
    [...new Set(finalCart.map(r=>r.itemId))].forEach(id=>recomputeItemCost(id));

    // Cashbook / Bank OUT
    if(cash>0) cashbookEntry({type:"out",amount:cash,ref,date:today,
      transaction:"Payment to Supplier",
      detail:`${supplierName} — #${billNo}${bank>0?" (Cash)":""}`,note:comments});
    cleanSplits(bankSplits).forEach(r=>bankEntry({bankId:r.bankId,type:"out",amount:r.amount,ref,date:today,
      transaction:"Payment to Supplier",
      detail:`${supplierName} — #${billNo} (${(allBanks.find(b=>b.id===r.bankId)||{}).name||"Bank"})`,note:comments}));
    // Sound, printing, animation and clearing the form happen only AFTER the server has accepted the bill
    afterSave(()=>{
      // the bill was accepted: the server now updates the sale price / low alert of the items on it (and writes the price history)
      if(priceUpdatesRef.current.length){ const u=priceUpdatesRef.current; priceUpdatesRef.current=[];
        runCommand("item_update_prices",{p_updates:u,p_source:"Purchase Bill",p_source_no:billNo}).then(q=>{ if(!q.ok){ try{ window.dispatchEvent(new CustomEvent("as-notice",{detail:{title:"Item prices not updated",msg:q.error}})); }catch(e){ /* ignore */ } } }); }
      if(printOpt && printOpt!=="none"){ openPrintWindow(buildBillReceiptHTML(bill,"purchase"), printOpt); }
      playConfirmSound();
      autoDraftClear("purchase");
      if(opts.afterSave==="new"){ resetForm(); setOkMsg(`Bill ${billNo} saved · ${cur} ${fmtAmt(netTotal)}`); }
      else setSuccessMsg(true);
    });
    return true;
  };

  const inp=(x={})=>({height:28,border:`1px solid ${C.slate[200]}`,borderRadius:6,
    padding:"0 8px",fontSize:13,color:"var(--as-text)",background:"#fff",...x});
  const ro=(x={})=>({...inp(x),background:C.slate[50],color:"var(--as-text-2)"});

  if(successMsg){
    const lb=(DB.get("bills")||[]).filter(b=>b.type==="purchase").slice(-1)[0];
    return(
      <div className="mod" style={{display:"flex",flexDirection:"column",
        alignItems:"center",justifyContent:"center",height:"60vh",gap:14}}>
        <div style={{width:56,height:56,borderRadius:"50%",background:"#f0fdf4",
          display:"flex",alignItems:"center",justifyContent:"center",fontSize:28}}>✅</div>
        <div style={{fontSize:16.5,fontWeight:700,color:"var(--as-text)"}}>Purchase Bill Saved!</div>
        <div style={{fontSize:13,color:"var(--as-text-2)"}}>{lb?.no} · {cur} {fmtAmt(lb?.netTotal||0)}</div>
        {lb && (
          <div style={{display:"flex",gap:8,flexWrap:"wrap",justifyContent:"center"}}>
            <Btn variant="ghost" onClick={()=>openPrintWindow(buildBillReceiptHTML(lb,"purchase"),"a4")}>Print</Btn>
            <Btn variant="ghost" onClick={()=>repeatBill(lb)}>⧉ Repeat Bill</Btn>
          </div>)}
        <div style={{display:"flex",gap:10,marginTop:6}}>
          <Btn onClick={resetForm}>+ New Bill</Btn>
          <Btn onClick={()=>navigate("sup_records")} variant="ghost">View Records</Btn>
        </div>
      </div>
    );
  }

  const modern=opts.billLayout!=="classic";
  const itemWrap=(
            <div style={{position:"relative",marginBottom:modern?0:8}}>
              <input ref={itemSearchRef} value={itemSearch}
                onChange={e=>handleItemInput(e.target.value)}
                onBlur={()=>setItemDrop(false)}
                onKeyDown={e=>{
                  if(opts.keyboardFlow && filtItems.length>0 && (e.key==="ArrowDown"||e.key==="ArrowUp")){
                    e.preventDefault(); setItemDrop(true);
                    setHi(h=>Math.max(0,Math.min(filtItems.length-1,h+(e.key==="ArrowDown"?1:-1)))); return;
                  }
                  if(e.key!=="Enter") return;
                  const hit=findItemByCode(getInv(),itemSearch);
                  if(hit){ e.preventDefault(); qtyRef.current="1"; pickItem(hit); addCore(hit,true); return; }
                  if(opts.keyboardFlow && itemSearch.trim()){
                    e.preventDefault();
                    if(filtItems.length>0) pickItem(filtItems[Math.min(hi,filtItems.length-1)]);
                    else setTimeout(()=>{ ppEl.current?.focus(); },0);   // a brand-new item: continue with its price
                  }
                }}
                placeholder="Search or new item…"
                style={inp({width:"100%"})}/>
              {itemDrop&&filtItems.length>0&&(
                <div onMouseDown={e=>e.preventDefault()} style={{position:"absolute",top:34,left:0,right:0,background:"#fff",
                  border:`1px solid ${C.slate[200]}`,borderRadius:6,zIndex:500,
                  maxHeight:180,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,0.12)"}}>
                  {filtItems.map((i,ix)=>(
                    <div key={i.id} onClick={()=>pickItem(i)}
                      style={{padding:"7px 10px",cursor:"pointer",fontSize:13,
                        borderBottom:`1px solid ${C.slate[50]}`,
                        background:(opts.keyboardFlow&&ix===hi)?"#eef2ff":undefined}}
                      onMouseEnter={e=>e.currentTarget.style.background="#eef2ff"}
                      onMouseLeave={e=>e.currentTarget.style.background=""}>
                      <div style={{fontWeight:500,color:"var(--as-text)"}}>{i.name}</div>
                      <div style={{fontSize:12.5,color:"var(--as-text-3)"}}>
                        Stock: {i.stock||0} · CP: {cur}{fmtAmt(i.cp||0)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
  );
  const ppField=<input type="number" min={0} ref={ppEl}
                  onKeyDown={e=>{ if(e.key==="Enter"&&opts.keyboardFlow){ e.preventDefault(); qtyEl.current?.focus(); } }}
                  onChange={e=>{ if(priceErr)setPriceErr(false); sm.onPP(e.target.value); }}
                  defaultValue={ppRef.current}
                  key={(selItem?.id||"new")+"pp"+formResetTick+"k"+ppKick}
                  style={inp({width:"100%",textAlign:"right",
                    border:priceErr?`1.5px solid ${C.red[500]}`:`1px solid ${C.indigo[300]}`})}/>;
  const rpField=(lbl)=><SaleMgGroup lbl={lbl} sm={sm} kseed={(selItem?.id||"new")+"rp"+formResetTick}
                  onKeyDown={e=>{ if(e.key==="Enter"&&opts.keyboardFlow){ e.preventDefault(); qtyEl.current?.focus(); } }}
                  base={inp({width:"100%",textAlign:"right",border:`1px solid ${C.indigo[300]}`})}/>;
  const qtyField=<input type="number" min={1} defaultValue="" placeholder="0" ref={qtyEl}
                  onKeyDown={e=>{ if(e.key==="Enter"&&opts.keyboardFlow){ e.preventDefault(); addToCart(); } }}
                  onChange={e=>qtyRef.current=e.target.value}
                  key={(selItem?.id||"new")+"qty"+formResetTick}
                  style={inp({width:"100%",textAlign:"right",border:`1px solid ${C.indigo[300]}`})}/>;
  const lowField=<input type="number" min={0}
                  value={lowStock}
                  onKeyDown={e=>{ if(e.key==="Enter"&&opts.keyboardFlow){ e.preventDefault(); addToCart(); } }}
                  onChange={e=>setLowStock(e.target.value)}
                  placeholder="0"
                  style={inp({width:"100%",textAlign:"right"})}/>;
  const extrasBlock=(<>
            {recentRates.length>0&&(
              <div style={{marginBottom:6}}>
                <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Recent purchase rates</div>
                {recentRates.map((r,i)=>(
                  <button key={i} type="button" title="Use this rate" onClick={()=>{ ppRef.current=String(round2(r.rate)); setPpKick(k=>k+1); sm.onPP(String(round2(r.rate))); }}
                    style={{display:"flex",width:"100%",justifyContent:"space-between",gap:6,marginBottom:3,padding:"4px 8px",borderRadius:6,cursor:"pointer",
                      border:`1px dashed ${C.indigo[300]}`,background:C.indigo[50],color:C.indigo[700],fontSize:12.5,fontWeight:600}}>
                    <span style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{r.sup||"—"} · {r.date}</span><span>{cur} {fmtAmt(r.rate)}</span>
                  </button>))}
              </div>)}

            {(selItem?.trackExpiry||isNewItem)&&(
              <div style={{marginBottom:6}}>
                <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Expiry Date{selItem?.trackExpiry?" *":" (optional)"}</div>
                <input type="date" onChange={e=>expiryRef.current=e.target.value}
                  key={(selItem?.id||"new")+"ex"+formResetTick}
                  style={inp({width:"100%",border:`1px solid ${C.indigo[300]}`})}/>
              </div>
            )}
            {isNewItem&&(
              <div style={{fontSize:12,color:"#0f766e",marginBottom:5,fontWeight:500}}>
                ✦ New item will be added to inventory
              </div>
            )}
  </>);
  const searchBlock=(
          <div style={{background:"#fff",border:"1px solid var(--as-border)",borderRadius:12,padding:12,boxShadow:"0 1px 2px rgba(16,24,40,.05)"}}>
            <div style={{fontSize:13,fontWeight:700,color:"#0f766e",marginBottom:8,
              textTransform:"uppercase",letterSpacing:"0.5px"}}>Search Stock</div>

            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Item Name</div>
            {itemWrap}
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:6,marginBottom:6}}>
              <div><div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Category</div>
                <input readOnly value={selItem?.category||""} style={ro({width:"100%"})}/></div>
              <div><div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>In Stock</div>
                <input readOnly value={selItem?.stock??""} style={ro({width:"100%",textAlign:"right"})}/></div>
            </div>

            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:5,marginBottom:5}}>
              <div>
                <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>P. Price</div>
                {ppField}
              </div>
              <div>
                {rpField({fontSize:12.5,color:"var(--as-text-2)",marginBottom:2})}
              </div>
              <div>
                <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Qty</div>
                {qtyField}
              </div>
              <div>
                <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Low Stock</div>
                {lowField}
              </div>
            </div>

            {extrasBlock}
            <button onClick={addToCart}
              style={{width:"100%",height:30,background:"linear-gradient(135deg,#0f766e,#14a89b)",color:"#fff",
                border:"none",borderRadius:6,fontSize:13,fontWeight:700,cursor:"pointer"}}>
              🛒 ADD TO CART
            </button>
          </div>
  );
  const supBlock=(
          <div style={{background:"#fff",border:"1px solid var(--as-border)",borderRadius:12,padding:"8px 12px",boxShadow:"0 1px 2px rgba(16,24,40,.05)"}}>
            <div style={{fontSize:13,fontWeight:700,color:"#0f766e",marginBottom:5,
              textTransform:"uppercase",letterSpacing:"0.5px"}}>Supplier Details</div>
            <div style={{display:"grid",gridTemplateColumns:opts.supInvoice?"minmax(0,2fr) minmax(0,1.1fr) minmax(0,2fr) minmax(0,1.5fr) minmax(0,1.1fr)":"minmax(0,2fr) minmax(0,1fr) minmax(0,2fr) minmax(0,1fr)",gap:8}}>

              {/* Name */}
              <div style={{position:"relative"}}>
                <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Supplier Name</div>
                <input value={supSearch}
                  onChange={e=>handleSupInput(e.target.value)}
                  onBlur={()=>setSupDrop(false)}
                  placeholder="Search or type new…"
                  style={inp({width:"100%",
                    color:isNewSup?C.red[600]:C.slate[800],
                    fontWeight:isNewSup?600:400})}/>
                {supDrop&&filtSups.length>0&&supSearch.length>0&&(
                  <div onMouseDown={e=>e.preventDefault()} style={{position:"absolute",top:52,left:0,right:0,background:"#fff",
                    border:`1px solid ${C.slate[200]}`,borderRadius:6,zIndex:500,
                    maxHeight:160,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,0.12)"}}>
                    {filtSups.map(s=>(
                      <div key={s.id} onClick={()=>pickSup(s)}
                        style={{padding:"7px 10px",cursor:"pointer",fontSize:13,
                          borderBottom:`1px solid ${C.slate[50]}`}}
                        onMouseEnter={e=>e.currentTarget.style.background=C.indigo[50]}
                        onMouseLeave={e=>e.currentTarget.style.background=""}>
                        <div style={{fontWeight:500,color:"var(--as-text)"}}><PName p={s}/></div>
                        <div style={{fontSize:12.5,color:"var(--as-text-3)"}}>{s.phone}</div>
                      </div>
                    ))}
                  </div>
                )}
                {isNewSup&&(
                  <div style={{fontSize:12,color:C.red[500],marginTop:2}}>⚠ New — will be created on save</div>
                )}
              </div>

              {/* Phone */}
              <div>
                <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Phone</div>
                <input key={"sph"+fk} defaultValue={supPhoneRef.current}
                  onChange={e=>{const v=sanitizePhone(e.target.value); supPhoneRef.current=v; if(e.target.value!==v)e.target.value=v;}}
                  onKeyDown={phoneOnly}
                  placeholder="Phone"
                  style={inp({width:"100%"})}/>
              </div>

              {/* Address */}
              <div>
                <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Address</div>
                <input key={"sad"+fk} defaultValue={supAddressRef.current}
                  onChange={e=>supAddressRef.current=e.target.value}
                  placeholder="Address"
                  style={inp({width:"100%"})}/>
              </div>

              {/* Supplier invoice no. — same line */}
              {opts.supInvoice&&(
                <div>
                  <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Supplier Invoice No.</div>
                  <input value={supInvNo} maxLength={40} placeholder="Optional"
                    onChange={e=>{ setSupInvNo(e.target.value); setDupAck(false); }}
                    style={inp({width:"100%",border:dupBill?`1.5px solid ${C.amber[600]}`:`1px solid ${C.slate[200]}`})}/>
                </div>)}

              {/* Outstanding — stays inside its box however big the amount is (text shrinks to fit) */}
              <div style={{minWidth:0}}>
                <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Balance</div>
                <div style={{minHeight:28,borderRadius:6,padding:"0 8px",minWidth:0,overflow:"hidden",boxSizing:"border-box",
                  display:"flex",alignItems:"center",justifyContent:"flex-end",
                  background:outstanding>0?"#fef2f2":outstanding<0?"#f0fdf4":C.slate[50],
                  border:`1px solid ${outstanding>0?"#fecaca":outstanding<0?"#bbf7d0":C.slate[200]}`,
                  fontSize:13,fontWeight:700,
                  color:outstanding>0?C.red[600]:outstanding<0?C.green[600]:C.slate[400]}}>
                  <KpiVal max={13} min={9} style={{textAlign:"right",flex:1,minWidth:0,fontWeight:700}}
                    text={outstanding===0?"—":outstanding>0?`${cur} ${fmtAmt(outstanding)}`:`${cur} ${fmtAmt(Math.abs(outstanding))}`}/>
                </div>
              </div>
            </div>
            {opts.supInvoice&&dupBill&&(
              <div style={{marginTop:5,fontSize:13,fontWeight:600,color:opts.dupInvoice==="block"?C.red[600]:C.amber[700]}}>
                Supplier invoice {opts.dupInvoice==="block"?"already recorded":"already recorded — you can still save"} for this supplier (Bill #{dupBill.no}, {dupBill.date}).
              </div>)}
          </div>
  );
  const cartBlock=(
          <div style={{background:"#fff",border:"1px solid var(--as-border)",
            borderRadius:12,overflow:"hidden",boxShadow:"0 1px 2px rgba(16,24,40,.05)"}}>
            <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
              <thead>
                <tr style={{background:"#F2F8F8"}}>
                  {[["#",false],["Item Name",false],
                    ["P. Price",true],["Qty",true],["Amount",true],["In Stock",true],["",false]].map(([h,right],i)=>(
                    <th key={i} style={{padding:"7px 10px",textAlign:right?"right":"left",
                      fontWeight:600,color:"#0f766e",fontSize:12.5,
                      borderBottom:`1px solid #99f6e4`,
                      textTransform:"uppercase",letterSpacing:"0.3px",whiteSpace:"nowrap"}}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {cart.length===0?(
                  <tr><td colSpan={7} style={{padding:"24px",textAlign:"center",
                    color:"var(--as-text-3)",fontSize:13}}>
                    Add items from left panel
                  </td></tr>
                ):cart.map((r,i)=>(
                  <tr key={r.rowId} style={{borderBottom:`1px solid ${C.slate[50]}`,
                    background:r.isNew?"#f0fdfa":"#fff"}}>
                    <td style={{padding:"4px 10px",color:"var(--as-text-3)",fontSize:13}}>{i+1}</td>
                    <td style={{padding:"4px 10px",fontWeight:500,color:"var(--as-text)"}}>
                      {r.isNew
                        ? <input value={r.name}
                            onChange={e=>updateRow(r.rowId,"name",e.target.value)}
                            style={{border:`1px solid ${C.slate[200]}`,borderRadius:6,
                              padding:"2px 6px",fontSize:13,color:"var(--as-text)",
                              background:"transparent",width:"100%"}}/>
                        : <span>{r.name}</span>
                      }
                      {r.isNew&&<span style={{fontSize:12,color:"#0f766e",marginLeft:3,fontWeight:700}}>NEW</span>}
                      {opts.costSuggest&&!r.isNew&&(()=>{ const g=costSuggestion(r); return g?(
                        <div style={{fontSize:12.5,color:C.amber[700],fontWeight:500,marginTop:2}}>
                          Rate {cur} {fmtAmt(g.old)} → {cur} {fmtAmt(g.pp)} ({g.pct>0?"+":""}{g.pct.toFixed(1)}%). Sale price {cur} {fmtAmt(g.sp)} → {cur} {fmtAmt(g.sug)}?{" "}
                          <button type="button" onClick={()=>updateRow(r.rowId,"rp",String(g.sug))}
                            style={{border:`1px solid ${C.amber[600]}`,background:"#fff",color:C.amber[700],borderRadius:4,fontSize:12,fontWeight:700,padding:"0 6px",cursor:"pointer"}}>Use</button>
                        </div>):null; })()}
                      {r.expiry&&<div style={{fontSize:12,color:"var(--as-text-3)",fontWeight:400}}>Exp {fmtDate(r.expiry)}</div>}
                    </td>
                    <td style={{padding:"4px 6px",textAlign:"right"}}>
                      <input type="number" min={0} value={r.pp}
                        onChange={e=>updateRow(r.rowId,"pp",e.target.value)}
                        style={{width:65,height:24,border:(!r.pp||r.pp<1)?`1.5px solid ${C.red[500]}`:`1px solid ${C.indigo[200]}`,
                          borderRadius:6,padding:"0 4px",fontSize:13,textAlign:"right"}}/>
                    </td>
                    <td style={{padding:"4px 6px",textAlign:"right"}}>
                      <input type="number" min={1} value={r.qty}
                        onChange={e=>updateRow(r.rowId,"qty",e.target.value)}
                        style={{width:50,height:24,border:`1px solid ${C.indigo[200]}`,
                          borderRadius:6,padding:"0 4px",fontSize:13,textAlign:"right"}}/>
                    </td>
                    <td style={{padding:"4px 10px",textAlign:"right",fontWeight:600,
                      color:"var(--as-text)",fontVariantNumeric:"tabular-nums"}}>
                      {fmtAmt((parseFloat(r.pp)||0)*(qtyNum(r.qty)))}
                    </td>
                    <td style={{padding:"4px 10px",textAlign:"right",color:"var(--as-text-2)"}}>
                      {r.isNew?"—":r.stock}
                    </td>
                    <td style={{padding:"4px 8px"}}>
                      <button onClick={()=>setCart(cart.filter(c=>c.rowId!==r.rowId))}
                        style={{width:20,height:20,borderRadius:4,border:"none",
                          background:"#fef2f2",color:C.red[500],cursor:"pointer",fontSize:13}}>✕</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {/* Comments bar */}
            <div style={{padding:modern?"5px 10px":"8px 12px",borderTop:`1px solid ${C.slate[100]}`,background:C.slate[50]}}>
              <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:5}}>
                <span style={{fontSize:13,color:"var(--as-text-2)",fontWeight:500}}>💬 Comments</span>
                <div style={{flex:1}}/>
                <span style={{background:C.indigo[50],border:`1px solid ${C.indigo[100]}`,
                  color:C.indigo[600],borderRadius:6,padding:"2px 7px",fontSize:12.5,fontWeight:500}}>
                  Item Types: {cart.length}
                </span>
                <span style={{background:"#f0fdf4",border:"1px solid #dcfce7",
                  color:C.green[600],borderRadius:6,padding:"2px 7px",fontSize:12.5,fontWeight:500}}>
                  Total Pcs: {cart.reduce((s,r)=>s+(qtyNum(r.qty)),0)}
                </span>
              </div>
              <textarea value={comments} onChange={e=>setComments(e.target.value)}
                placeholder="Add remarks or delivery notes…" rows={modern?1:2} maxLength={300}
                style={{width:"100%",border:`1px solid ${C.slate[200]}`,borderRadius:6,
                  padding:"5px 8px",fontSize:13,color:"var(--as-text)",resize:"none",
                  fontFamily:"'Inter',sans-serif"}}/>
            </div>
          </div>
  );
  const submitBtn=(
            <button onClick={submitBill}
              style={{width:"100%",height:modern?42:40,borderRadius:8,border:"none",cursor:"pointer",
                boxShadow:"0 6px 16px rgba(15,118,110,0.28)",background:"linear-gradient(135deg,#0f766e,#14a89b)",color:"#fff",fontSize:14,fontWeight:700,
                letterSpacing:"0.5px",marginTop:modern?0:10}}>
              {saving?"Saving...":"SUBMIT PURCHASE BILL"}
            </button>
  );
  const summaryBlock=(
          <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,
            borderRadius:8,padding:modern?"8px 12px":"12px 14px"}}>
            <div style={{fontSize:13,fontWeight:700,color:"#0f766e",marginBottom:modern?5:10,
              textTransform:"uppercase",letterSpacing:"0.5px"}}>Bill & Payment Summary</div>
            <div style={{display:"grid",gridTemplateColumns:modern?"minmax(0,1fr)":"1fr 1fr 1fr",gap:modern?6:14}}>

              {/* LEFT — Sub Total + Disc + Net Total */}
              <div>
                <div style={{display:"flex",justifyContent:"space-between",marginBottom:5}}>
                  <span style={{fontSize:13,color:"var(--as-text-2)"}}>Sub Total:</span>
                  <span style={{fontSize:13,fontWeight:600,fontVariantNumeric:"tabular-nums"}}>
                    {cur} {fmtAmt(subTotal)}
                  </span>
                </div>
                <div style={{display:"flex",alignItems:"center",gap:6,marginBottom:8}}>
                  <span style={{fontSize:13,color:"var(--as-text-2)"}}>Disc:</span>
                  <div style={{display:"flex",border:`1px solid ${C.slate[200]}`,
                    borderRadius:6,overflow:"hidden"}}>
                    {[["pct","%"],["rs","Rs"]].map(([v,l])=>(
                      <button key={v} onClick={()=>setDiscType(v)}
                        style={{height:22,padding:"0 7px",border:"none",cursor:"pointer",
                          fontSize:12.5,fontWeight:600,
                          background:discType===v?"#0f766e":"#fff",
                          color:discType===v?"#fff":C.slate[500]}}>{l}</button>
                    ))}
                  </div>
                  <input value={discVal} type="number" min={0}
                    onChange={e=>setDiscVal(e.target.value)}
                    style={{width:50,height:24,border:`1px solid ${C.slate[200]}`,
                      borderRadius:6,padding:"0 5px",fontSize:13,textAlign:"right"}}/>
                </div>
                <div style={{display:"flex",justifyContent:"space-between",
                  padding:"6px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                  <span style={{fontSize:14,fontWeight:700,color:"var(--as-text)"}}>Net Total:</span>
                  <span style={{fontSize:modern?19:15,fontWeight:800,color:"#0f766e",fontVariantNumeric:"tabular-nums"}}>
                    {cur} {fmtAmt(netTotal)}
                  </span>
                </div>
              </div>

              {/* MIDDLE — Payment */}
              <PayFields cashAmt={cashAmt} setCashAmt={setCashAmt} onPaid={handlePaid} splits={bankSplits} setSplits={setBankSplits}
                banks={allBanks} netTotal={netTotal} cur={cur} kind="out" h={modern?27:30}/>

              {/* RIGHT — Net Paid + Remaining */}
              <div>
                <div style={{marginBottom:8}}>
                  <div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>Net Paid Amount</div>
                  <input readOnly value={fmtAmt(netPaid)}
                    style={{width:"100%",height:30,border:`1px solid ${C.slate[200]}`,
                      borderRadius:6,padding:"0 8px",fontSize:14,textAlign:"right",
                      fontWeight:700,background:C.slate[50],color:"var(--as-text)"}}/>
                </div>
                <div style={{display:"flex",justifyContent:"space-between",
                  alignItems:"center",marginBottom:6,gap:8}}>
                  <span style={{fontSize:13,fontWeight:600,color:"var(--as-text-2)"}}>Balance Due:</span>
                  <span style={{fontSize:14,fontWeight:700,fontVariantNumeric:"tabular-nums",
                    color:remaining>0?C.red[600]:remaining<0?"#7c3aed":C.green[600]}}>
                    {remaining<0?`-${cur} ${fmtAmt(Math.abs(remaining))}`:`${cur} ${fmtAmt(Math.abs(remaining))}`}
                  </span>
                </div>
                {opts.dueDate && remaining>0 && <DueDateBox value={dueDate} onChange={setDueDate}/>}
              </div>
            </div>

            <PrintToggle on={printOpt==="a4"} onToggle={()=>setPrintOpt(printOpt==="a4"?"none":"a4")} accent="#0f766e" modern={modern} extra={<SoaDate value={soaDate} onChange={setSoaDate}/>}/>

            {/* Submit (Classic keeps it here; Modern shows it under the items) */}
            {!modern&&submitBtn}
          </div>
  );
  const mLbl={fontSize:12,color:"var(--as-text-2)",marginBottom:2};
  const modernSearch=(
    <div style={{background:"#fff",border:"1px solid var(--as-border)",borderRadius:12,padding:"8px 10px",boxShadow:"0 1px 2px rgba(16,24,40,.05)"}}>
      <div style={{display:"grid",gridTemplateColumns:"minmax(170px,3fr) 72px 96px 96px 76px 76px auto",gap:8,alignItems:"end"}}>
        <div><div style={mLbl}>Search item (name / code / barcode)</div>{itemWrap}</div>
        <div><div style={mLbl}>In Stock</div><input readOnly value={selItem?.stock??""} style={ro({width:"100%",textAlign:"right"})}/></div>
        <div><div style={mLbl}>P. Price</div>{ppField}</div>
        <div>{rpField(mLbl)}</div>
                <div><div style={mLbl}>Qty</div>{qtyField}</div>
        <div><div style={mLbl}>Low Stock</div>{lowField}</div>
        <button onClick={addToCart} style={{height:32,padding:"0 16px",background:"linear-gradient(135deg,#0f766e,#14a89b)",color:"#fff",border:"none",borderRadius:6,fontSize:13,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap"}}>+ Add</button>
      </div>
      <div style={{marginTop:(recentRates.length>0||selItem?.trackExpiry||isNewItem)?8:0}}>{extrasBlock}</div>
    </div>
  );
  return(
    <div className="mod" style={{padding:"10px 14px 40px",overflow:"auto"}}>
      {/* Header */}
      <div style={{position:"relative",textAlign:"center",marginBottom:10,padding:"7px 14px",borderRadius:8,
        background:"linear-gradient(90deg,#0f766e,#14a89b)",color:"#fff",fontSize:14,fontWeight:700,letterSpacing:"1.5px"}}>
        PURCHASE BILL
        {opts.holdDraft&&(
          <div style={{position:"absolute",right:8,top:"50%",transform:"translateY(-50%)",display:"flex",gap:6,alignItems:"center",letterSpacing:0}}>
            {<>
            <button type="button" disabled={cart.length===0} onClick={holdNow} style={hbStyle(cart.length===0)}>Hold Bill</button>
            <button type="button" onClick={()=>setHeldOpen(true)} style={hbStyle(false)}>Held Bills ({heldBillsList("purchase").length})</button></>}
          </div>)}
      </div>

      {/* Error */}
      <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>
      <Msg text={okMsg} k={okTick} type="success" onClear={()=>setOkMsg("")}/>
      {poLink&&(
        <div style={{background:"#f0fdfa",border:"1px solid #99f6e4",borderRadius:8,padding:"8px 12px",marginBottom:10,display:"flex",alignItems:"center",gap:10}}>
          <span style={{fontSize:13,color:"#0f766e",fontWeight:600,flex:1}}>Receiving against {poLink.no} · {poLink.supplierName}</span>
          <Btn size="xs" variant="ghost" onClick={()=>setPoLink(null)}>Unlink</Btn>
        </div>)}
      {recov&&(
        <div style={{background:"#fffbeb",border:"1px solid #fde68a",borderRadius:6,padding:"8px 12px",marginBottom:10,display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}>
          <span style={{fontSize:13,color:C.amber[700],fontWeight:500,flex:1}}>
            An unsaved bill was found ({(recov.state.cart||[]).length} item{(recov.state.cart||[]).length!==1?"s":""}, {new Date(recov.savedAt).toLocaleString()}).
          </span>
          <Btn size="xs" onClick={()=>{ const r=applyPur(recov.state); setRecov(null); setOkMsg(loadNote("Unsaved bill restored.",r)); }}>Restore</Btn>
          <Btn size="xs" variant="ghost" onClick={()=>{ autoDraftClear("purchase"); setRecov(null); }}>Discard</Btn>
        </div>)}
      {heldOpen&&<HeldBillsModal kind="purchase" onResume={resumeHeld} onClose={()=>setHeldOpen(false)} onChanged={()=>setHeldTick(t=>t+1)}/>}

      {modern?(
        <div style={{display:"flex",flexDirection:"column",gap:8,maxWidth:1500,margin:"0 auto"}}>
          {supBlock}
          <div style={{display:"grid",gridTemplateColumns:"minmax(0,7fr) minmax(0,3fr)",gap:10,alignItems:"start"}}>
            <div style={{display:"flex",flexDirection:"column",gap:8,minWidth:0}}>
              {modernSearch}
              {cartBlock}
              {submitBtn}
            </div>
            <div style={{position:"sticky",top:6}}>
              {summaryBlock}
            </div>
          </div>
        </div>
      ):(
      <div style={{display:"grid",gridTemplateColumns:"230px 1fr",gap:10}}>
        <div>{searchBlock}</div>
        <div style={{display:"flex",flexDirection:"column",gap:8}}>
          {supBlock}
          {cartBlock}
          {summaryBlock}
        </div>
      </div>
      )}
      {itemDrop&&<div style={{position:"fixed",inset:0,zIndex:400}} onClick={()=>setItemDrop(false)}/>}
    </div>
  );
}




// ══════════════════════════════════════════════════════════════
// PURCHASE ORDER (PO)  —  an order placed with a supplier. It never touches stock, cash or accounts.
// Goods are received on a Purchase Bill (Receive button), and "received" is always derived from the saved bills.
// ══════════════════════════════════════════════════════════════
function nextPoNo(){
  const n=DB.getObj("company").numbering||{};
  return `${n.poPrefix||"PO"}-${String(nextSeqOf(DB.get("purchase_orders")||[],o=>o.no)).padStart(n.padLength||4,"0")}`;
}

function poProgress(po,bills){
  const got={};
  (bills||DB.get("bills")||[]).filter(b=>b.type==="purchase"&&!b.cancelled&&b.poId===po.id).forEach(b=>(b.items||[]).forEach(i=>{ got[i.itemId]=(got[i.itemId]||0)+(Number(i.qty)||0); }));
  const items=(po.items||[]).map(i=>({...i,received:got[i.itemId]||0,remaining:Math.max(0,i.qty-(got[i.itemId]||0))}));
  const recvTotal=Object.values(got).reduce((s,v)=>s+v,0);
  const allDone=items.length>0&&items.every(i=>i.received>=i.qty);
  const status=po.status==="cancelled"?(recvTotal>0?"closed":"cancelled"):allDone?"received":recvTotal>0?"partial":"open";
  return {items,recvTotal,status,billNos:(bills||DB.get("bills")||[]).filter(b=>b.type==="purchase"&&!b.cancelled&&b.poId===po.id).map(b=>b.no)};
}

const PO_STATUS={open:["Open","#1d4ed8","#dbeafe"],partial:["Partly Received","#b45309","#fef3c7"],received:["Received","#15803d","#dcfce7"],cancelled:["Cancelled","#b91c1c","#fee2e2"],closed:["Closed","#475569","#e2e8f0"]};

function PoBadge({st}){ const [l,c,bg]=PO_STATUS[st]||PO_STATUS.open; return <span style={{background:bg,color:c,borderRadius:20,padding:"2px 10px",fontSize:12.5,fontWeight:700,whiteSpace:"nowrap"}}>{l}</span>; }


export function PurchaseOrderModule({navigate}){
  const cur=DB.getObj("company").currency||"";
  const [tick,setTick]=useState(0); const bump=()=>setTick(t=>t+1);
  const [view,setView]=useState("list");            // list | form
  const [editId,setEditId]=useState(null);
  const [filter,setFilter]=useState("all");
  const [q,setQ]=useState("");
  const [detail,setDetail]=useState(null);          // po id
  const [cancelFor,setCancelFor]=useState(null);
  const [errMsg,setErrMsg,errTick]=useMsg();
  const [okMsg,setOkMsg,okTick]=useMsg();
  const bills=DB.get("bills")||[]; void tick;
  const orders=(DB.get("purchase_orders")||[]).map(po=>({po,pg:poProgress(po,bills)})).sort((a,b)=>(b.po.createdAt||"").localeCompare(a.po.createdAt||""));
  const rows=orders.filter(({po,pg})=>(filter==="all"||pg.status===filter)&&(!q.trim()||`${po.no} ${po.supplierName}`.toLowerCase().includes(q.trim().toLowerCase())));
  const cnt=s=>orders.filter(o=>s==="all"||o.pg.status===s).length;
  const th={padding:"8px 10px",textAlign:"left",fontSize:12.5,fontWeight:700,color:"var(--as-text-2)",textTransform:"uppercase",letterSpacing:"0.4px",background:"#F4F7FD",borderBottom:"1px solid var(--as-border)"};
  const td={padding:"9px 10px",fontSize:13,borderBottom:`1px solid ${C.slate[100]}`};

  if(view==="form") return <PurchaseOrderForm editId={editId} cur={cur} onBack={()=>{ setView("list"); setEditId(null); }} onSaved={(no,isEdit)=>{ setView("list"); setEditId(null); setOkMsg(`Purchase Order ${no} ${isEdit?"updated":"saved"}.`); bump(); }}/>;

  const receive=(po,pg)=>{
    const sup=(DB.get("suppliers")||[]).find(s=>s.id===po.supplierId);
    if(!sup||sup.status==="inactive"){ setErrMsg("This supplier is inactive or missing. Reactivate the supplier first."); return; }
    DB.setObj("purchase_prefill",{poId:po.id,items:pg.items.filter(i=>i.remaining>0).map(i=>({itemId:i.itemId,qty:i.remaining,rate:i.rate}))});
    navigate&&navigate("sup_bill","supplier");
  };
  return(
    <div className="mod" style={{padding:"10px 14px 40px",overflow:"auto"}}>
      <div style={{textAlign:"center",marginBottom:10,padding:"7px 14px",borderRadius:8,background:"linear-gradient(90deg,#0f766e,#14a89b)",color:"#fff",fontSize:14,fontWeight:700,letterSpacing:"1.5px"}}>PURCHASE ORDERS</div>
      <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>
      <Msg text={okMsg} k={okTick} type="success" onClear={()=>setOkMsg("")}/>
      <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap",marginBottom:10}}>
        {[["all","All"],["open","Open"],["partial","Partly Received"],["received","Received"],["cancelled","Cancelled"],["closed","Closed"]].map(([k,l])=>(
          <button key={k} onClick={()=>setFilter(k)} style={{height:30,padding:"0 12px",borderRadius:20,cursor:"pointer",fontSize:13,fontWeight:600,
            border:`1px solid ${filter===k?"#0f766e":"#E3E8EF"}`,background:filter===k?"#0f766e":"#fff",color:filter===k?"#fff":C.slate[600]}}>{l} ({cnt(k)})</button>))}
        <div style={{flex:1}}/>
        <input value={q} onChange={e=>setQ(e.target.value)} placeholder="Search PO no. or supplier…" style={{height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:13,width:220}}/>
        <Btn onClick={()=>{ setEditId(null); setView("form"); }}>+ New Purchase Order</Btn>
      </div>
      <div style={{background:"#fff",border:"1px solid var(--as-border)",borderRadius:12,overflow:"hidden",boxShadow:"0 1px 2px rgba(16,24,40,.05)"}}>
        <table style={{width:"100%",borderCollapse:"collapse"}}>
          <thead><tr>{["PO No.","Date","Supplier","Expected","Items","Total","Status","Actions"].map((h,i)=><th key={h} style={{...th,textAlign:(i===4||i===5)?"right":"left"}}>{h}</th>)}</tr></thead>
          <tbody>
            {rows.length===0&&<tr><td colSpan={8} style={{...td,textAlign:"center",color:"var(--as-text-3)",padding:30}}>{orders.length===0?"No purchase orders yet. Click + New Purchase Order.":"No orders match this filter."}</td></tr>}
            {rows.map(({po,pg},ix)=>(
              <tr key={po.id} style={{background:ix%2?"#FAFBFE":"#fff"}}>
                <td style={{...td,fontWeight:700,color:"#0f766e",cursor:"pointer"}} onClick={()=>setDetail(po.id)}>{po.no}</td>
                <td style={td}>{po.date}</td><td style={td}>{po.supplierName}</td><td style={td}>{po.expectedDate||"—"}</td>
                <td style={{...td,textAlign:"right"}}>{pg.items.length}</td>
                <td style={{...td,textAlign:"right",fontWeight:600}}>{cur} {fmtAmt(po.subTotal||0)}</td>
                <td style={td}><PoBadge st={pg.status}/></td>
                <td style={td}>
                  <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
                    <RowActionsMenu actions={[
                      {label:"View", onClick:()=>setDetail(po.id), bg:C.slate[100], color:"var(--as-text)", guard:false},
                      ...((pg.status==="open"||pg.status==="partial")?[{label:"Receive", onClick:()=>receive(po,pg), bg:"#ECFDF5", color:"#047857", guard:false}]:[]),
                      ...(pg.status==="open"?[{label:"Edit", onClick:()=>{ setEditId(po.id); setView("form"); }, bg:C.indigo[50], color:C.indigo[600], guard:false}]:[]),
                      ...((pg.status==="open"||pg.status==="partial")?[{label:pg.status==="partial"?"Close":"Cancel", onClick:()=>setCancelFor(po.id), bg:"#fef2f2", color:C.red[600], guard:false}]:[]),
                    ]}/>
                  </div>
                </td>
              </tr>))}
          </tbody>
        </table>
      </div>
      {detail&&(()=>{ const po=(DB.get("purchase_orders")||[]).find(p=>p.id===detail); if(!po) return null; const pg=poProgress(po,bills);
        return(
        <Modal title={`${po.no} — ${po.supplierName}`} onClose={()=>setDetail(null)} width={680}>
          <div style={{display:"flex",gap:14,flexWrap:"wrap",fontSize:13,color:"var(--as-text-2)",marginBottom:10,alignItems:"center"}}>
            <PoBadge st={pg.status}/><span>Date: <b>{po.date}</b></span><span>Expected: <b>{po.expectedDate||"—"}</b></span>
            {pg.billNos.length>0&&<span>Bills: <b>{pg.billNos.join(", ")}</b></span>}
          </div>
          <table style={{width:"100%",borderCollapse:"collapse"}}>
            <thead><tr>{["Item","Ordered","Received","Pending","Rate","Amount"].map((h,i)=><th key={h} style={{...th,textAlign:i?"right":"left"}}>{h}</th>)}</tr></thead>
            <tbody>{pg.items.map(i=>(<tr key={i.itemId}><td style={td}>{i.name}</td><td style={{...td,textAlign:"right"}}>{i.qty}</td><td style={{...td,textAlign:"right",color:C.green[600]}}>{i.received}</td><td style={{...td,textAlign:"right",color:i.remaining?C.amber[700]:C.slate[400]}}>{i.remaining}</td><td style={{...td,textAlign:"right"}}>{fmtAmt(i.rate)}</td><td style={{...td,textAlign:"right",fontWeight:600}}>{fmtAmt(i.qty*i.rate)}</td></tr>))}</tbody>
          </table>
          <div style={{textAlign:"right",fontWeight:700,marginTop:8}}>Total: {cur} {fmtAmt(po.subTotal||0)}</div>
          {po.notes&&<div style={{marginTop:8,fontSize:13,color:"var(--as-text-2)"}}>Notes: {po.notes}</div>}
          {po.status==="cancelled"&&<div style={{marginTop:8,fontSize:13,color:C.red[600]}}>{pg.status==="closed"?"Closed":"Cancelled"}: {po.cancelReason||"—"}</div>}
        </Modal>); })()}
      {cancelFor&&<PoCancelModal po={(DB.get("purchase_orders")||[]).find(p=>p.id===cancelFor)} partial={(()=>{const po=(DB.get("purchase_orders")||[]).find(p=>p.id===cancelFor); return po?poProgress(po,bills).recvTotal>0:false;})()} onClose={()=>setCancelFor(null)} onDone={(m)=>{ setCancelFor(null); setOkMsg(m); bump(); }}/>}
    </div>
  );
}


function PoCancelModal({po,partial,onClose,onDone}){
  const [reason,setReason]=useState(""); const [err,setErr]=useState("");
  if(!po) return null;
  const go=()=>{
    if(reason.trim().length<3){ setErr("Please enter a reason (at least 3 characters)."); return; }
    const all=DB.get("purchase_orders")||[]; const i=all.findIndex(p=>p.id===po.id); if(i<0) return;
    all[i]={...all[i],status:"cancelled",cancelReason:reason.trim(),cancelledAt:new Date().toISOString(),cancelledBy:byStamp()}; DB.set("purchase_orders",all);
    onDone(`Purchase Order ${po.no} ${partial?"closed":"cancelled"}.`);
  };
  return(
    <Modal title={`${partial?"Close":"Cancel"} ${po.no}`} onClose={onClose} width={480}>
      <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:10,lineHeight:1.5}}>
        {partial?"Goods already received stay in your stock and bills. The pending quantity will no longer be expected.":"This order will be marked Cancelled. No stock or account changes are involved."}
      </div>
      <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Reason (required)</div>
      <textarea value={reason} onChange={e=>{setReason(e.target.value);setErr("");}} rows={3} style={{width:"100%",border:`1px solid ${err?C.red[500]:C.slate[200]}`,borderRadius:6,padding:8,fontSize:13,fontFamily:"inherit",resize:"vertical"}}/>
      {err&&<div style={{fontSize:13,color:C.red[600],marginTop:6}}>{err}</div>}
      <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:12}}>
        <Btn variant="ghost" onClick={onClose}>Back</Btn><Btn variant="danger" onClick={go}>{partial?"Close Order":"Cancel Order"}</Btn>
      </div>
    </Modal>);
}


function PurchaseOrderForm({editId,cur,onBack,onSaved}){
  const existing=editId?(DB.get("purchase_orders")||[]).find(p=>p.id===editId):null;
  const [supQ,setSupQ]=useState(existing?.supplierName||""); const [sup,setSup]=useState(existing?(DB.get("suppliers")||[]).find(s=>s.id===existing.supplierId)||null:null); const [supOpen,setSupOpen]=useState(false);
  const [date,setDate]=useState(existing?.date||todayS()); const [expected,setExpected]=useState(existing?.expectedDate||"");
  const [lines,setLines]=useState(existing?existing.items.map(i=>({...i,key:genId()})):[]);
  const [notes,setNotes]=useState(existing?.notes||"");
  const [itemQ,setItemQ]=useState(""); const [selItem,setSelItem]=useState(null); const [itemOpen,setItemOpen]=useState(false);
  const [qty,setQty]=useState(""); const [rate,setRate]=useState("");
  const [errMsg,setErrMsg,errTick]=useMsg();
  const sups=(DB.get("suppliers")||[]).filter(s=>s.status!=="inactive"&&s.profileType!=="customer");
  const fSups=supQ?sups.filter(s=>(s.name||"").toLowerCase().includes(supQ.toLowerCase())):sups;
  const inv=(DB.get("inventory")||[]).filter(i=>i.status!=="inactive"&&!i.trackExpiry);
  const fInv=(itemQ?inv.filter(i=>`${i.name} ${i.code||""}`.toLowerCase().includes(itemQ.toLowerCase())):inv).slice(0,8);
  const total=lines.reduce((s,l)=>s+(Number(l.qty)||0)*(Number(l.rate)||0),0);
  const inp={height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 8px",fontSize:13,background:"#fff"};
  const lbl={fontSize:12.5,color:"var(--as-text-2)",marginBottom:2};
  const card={background:"#fff",border:"1px solid var(--as-border)",borderRadius:12,padding:12,boxShadow:"0 1px 2px rgba(16,24,40,.05)"};
  const pick=it=>{ setSelItem(it); setItemQ(it.name); setItemOpen(false); setRate(String(round2(lastPurchaseRate(it.id)||it.cp||it.purchasePrice||0)||"")); };
  const addLine=()=>{
    if(!selItem){ setErrMsg("Select an item from the list first."); return; }
    const qn=qtyNum(qty), rn=Number(rate)||0;
    if(!(qn>0)){ setErrMsg("Quantity must be greater than 0."); return; }
    if(rn<=0){ setErrMsg("Rate must be greater than 0."); return; }
    setLines(ls=>{ const i=ls.findIndex(l=>l.itemId===selItem.id); if(i>=0){ const c=[...ls]; c[i]={...c[i],qty:c[i].qty+qn,rate:rn}; return c; } return [...ls,{key:genId(),itemId:selItem.id,name:selItem.name,qty:qn,rate:rn}]; });
    setSelItem(null); setItemQ(""); setQty(""); setRate("");
  };
  const save=()=>{
    if(!sup){ setErrMsg("Please select a supplier from the list."); return; }
    if(lines.length===0){ setErrMsg("Add at least one item."); return; }
    const bad=lines.find(l=>!(qtyNum(l.qty)>0)); if(bad){ setErrMsg(`"${bad.name}" quantity must be greater than 0.`); return; }
    const bad2=lines.find(l=>!(Number(l.rate)>0)); if(bad2){ setErrMsg(`"${bad2.name}" rate must be greater than 0.`); return; }
    if(expected&&expected<date){ setErrMsg("Expected date cannot be before the order date."); return; }
    const items=lines.map(l=>({itemId:l.itemId,name:l.name,qty:qtyNum(l.qty),rate:round2(Number(l.rate))}));
    const subTotal=round2(items.reduce((s,l)=>s+l.qty*l.rate,0));
    const all=DB.get("purchase_orders")||[];
    if(existing){
      const i=all.findIndex(p=>p.id===existing.id); if(i<0) return;
      if(poProgress(all[i]).recvTotal>0){ setErrMsg("Goods were already received against this order, so it cannot be edited."); return; }
      all[i]={...all[i],supplierId:sup.id,supplierName:sup.name,date,expectedDate:expected,items,subTotal,notes:notes.trim(),updatedAt:new Date().toISOString()};
      DB.set("purchase_orders",all); playConfirmSound(); onSaved(all[i].no,true);
    } else {
      const po={id:genId(),no:nextPoNo(),supplierId:sup.id,supplierName:sup.name,date,expectedDate:expected,items,subTotal,notes:notes.trim(),status:"open",createdAt:new Date().toISOString()};
      all.push(po); DB.set("purchase_orders",all); playConfirmSound(); onSaved(po.no,false);
    }
  };
  return(
    <div className="mod" style={{padding:"10px 14px 40px",overflow:"auto"}}>
      <div style={{textAlign:"center",marginBottom:10,padding:"7px 14px",borderRadius:8,background:"linear-gradient(90deg,#0f766e,#14a89b)",color:"#fff",fontSize:14,fontWeight:700,letterSpacing:"1.5px"}}>{existing?`EDIT ${existing.no}`:"NEW PURCHASE ORDER"}</div>
      <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>
      <div style={{display:"flex",flexDirection:"column",gap:10}}>
        <div style={card}>
          <div style={{fontSize:12.5,fontWeight:700,color:"#0f766e",marginBottom:8,textTransform:"uppercase",letterSpacing:"0.6px"}}>Order Details</div>
          <div style={{display:"grid",gridTemplateColumns:"2fr 1fr 1fr",gap:10}}>
            <div style={{position:"relative"}}>
              <div style={lbl}>Supplier</div>
              <input value={supQ} placeholder="Search supplier…" onBlur={()=>setSupOpen(false)} onChange={e=>{ setSupQ(e.target.value); setSup(null); setSupOpen(true); }} style={{...inp,width:"100%",borderColor:sup?C.green[500]:C.slate[200]}}/>
              {supOpen&&fSups.length>0&&(<div onMouseDown={e=>e.preventDefault()} style={{position:"absolute",top:34,left:0,right:0,background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:6,zIndex:500,maxHeight:200,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,0.12)"}}>
                {fSups.slice(0,10).map(s=>(<div key={s.id} onClick={()=>{ setSup(s); setSupQ(s.name); setSupOpen(false); }} style={{padding:"7px 10px",cursor:"pointer",fontSize:13,borderBottom:`1px solid ${C.slate[50]}`}} onMouseEnter={e=>e.currentTarget.style.background="#eef2ff"} onMouseLeave={e=>e.currentTarget.style.background=""}>{s.name}<span style={{color:"var(--as-text-3)",fontSize:12.5}}> {s.phone||""}</span></div>))}
              </div>)}
            </div>
            <div><div style={lbl}>Order Date</div><input type="date" value={date} onChange={e=>setDate(e.target.value)} style={{...inp,width:"100%"}}/></div>
            <div><div style={lbl}>Expected Delivery (optional)</div><input type="date" value={expected} onChange={e=>setExpected(e.target.value)} style={{...inp,width:"100%"}}/></div>
          </div>
        </div>
        <div style={card}>
          <div style={{display:"grid",gridTemplateColumns:"minmax(180px,3fr) 100px 110px auto",gap:8,alignItems:"end"}}>
            <div style={{position:"relative"}}>
              <div style={lbl}>Item (name / code)</div>
              <input value={itemQ} placeholder="Search item…" onBlur={()=>setItemOpen(false)} onChange={e=>{ setItemQ(e.target.value); setSelItem(null); setItemOpen(true); }} style={{...inp,width:"100%"}}/>
              {itemOpen&&fInv.length>0&&(<div onMouseDown={e=>e.preventDefault()} style={{position:"absolute",top:34,left:0,right:0,background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:6,zIndex:500,maxHeight:220,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,0.12)"}}>
                {fInv.map(i=>(<div key={i.id} onClick={()=>pick(i)} style={{padding:"7px 10px",cursor:"pointer",fontSize:13,borderBottom:`1px solid ${C.slate[50]}`}} onMouseEnter={e=>e.currentTarget.style.background="#eef2ff"} onMouseLeave={e=>e.currentTarget.style.background=""}><div style={{fontWeight:500}}>{i.name}</div><div style={{fontSize:12.5,color:"var(--as-text-3)"}}>Stock: {i.stock||0} · CP: {cur}{fmtAmt(i.cp||0)}</div></div>))}
              </div>)}
            </div>
            <div><div style={lbl}>Qty</div><input type="number" min={1} value={qty} placeholder="0" onChange={e=>setQty(e.target.value)} onKeyDown={e=>{ if(e.key==="Enter"){ e.preventDefault(); addLine(); } }} style={{...inp,width:"100%",textAlign:"right"}}/></div>
            <div><div style={lbl}>Rate</div><input type="number" min={0} value={rate} placeholder="0" onChange={e=>setRate(e.target.value)} onKeyDown={e=>{ if(e.key==="Enter"){ e.preventDefault(); addLine(); } }} style={{...inp,width:"100%",textAlign:"right"}}/></div>
            <button onClick={addLine} style={{height:32,padding:"0 16px",background:"linear-gradient(135deg,#0f766e,#14a89b)",color:"#fff",border:"none",borderRadius:6,fontSize:13,fontWeight:700,cursor:"pointer"}}>+ Add</button>
          </div>
          <div style={{fontSize:12.5,color:"var(--as-text-3)",marginTop:6}}>Only items already in Inventory can be ordered. Expiry-tracked items are received directly on a Purchase Bill.</div>
        </div>
        <div style={{...card,padding:0,overflow:"hidden"}}>
          <table style={{width:"100%",borderCollapse:"collapse"}}>
            <thead><tr style={{background:"#F2F8F8"}}>{["#","Item","Qty","Rate","Amount",""].map((h,i)=><th key={i} style={{padding:"8px 10px",fontSize:12.5,fontWeight:700,color:"var(--as-text-2)",textTransform:"uppercase",textAlign:i>=2&&i<=4?"right":"left",borderBottom:"1px solid var(--as-border)"}}>{h}</th>)}</tr></thead>
            <tbody>
              {lines.length===0&&<tr><td colSpan={6} style={{padding:24,textAlign:"center",color:"var(--as-text-3)",fontSize:13}}>No items added yet.</td></tr>}
              {lines.map((l,ix)=>(<tr key={l.key} style={{background:ix%2?"#FAFBFE":"#fff"}}>
                <td style={{padding:"7px 10px",color:"var(--as-text-3)"}}>{ix+1}</td><td style={{padding:"7px 10px",fontSize:13}}>{l.name}</td>
                <td style={{padding:"7px 10px",textAlign:"right"}}><input type="number" min={1} value={l.qty} onChange={e=>setLines(ls=>ls.map(x=>x.key===l.key?{...x,qty:e.target.value===""?"":qtyNum(e.target.value)}:x))} style={{...inp,width:80,textAlign:"right"}}/></td>
                <td style={{padding:"7px 10px",textAlign:"right"}}><input type="number" min={0} value={l.rate} onChange={e=>setLines(ls=>ls.map(x=>x.key===l.key?{...x,rate:e.target.value}:x))} style={{...inp,width:90,textAlign:"right"}}/></td>
                <td style={{padding:"7px 10px",textAlign:"right",fontWeight:600}}>{fmtAmt((Number(l.qty)||0)*(Number(l.rate)||0))}</td>
                <td style={{padding:"7px 10px",textAlign:"right"}}><button title="Remove" onClick={()=>setLines(ls=>ls.filter(x=>x.key!==l.key))} style={{width:24,height:24,border:"none",borderRadius:6,background:"#fef2f2",color:C.red[500],cursor:"pointer"}}>✕</button></td></tr>))}
            </tbody>
          </table>
          <div style={{padding:"8px 12px",borderTop:`1px solid ${C.slate[100]}`,background:C.slate[50]}}>
            <textarea value={notes} onChange={e=>setNotes(e.target.value)} maxLength={300} rows={2} placeholder="Notes for this order (optional)…" style={{width:"100%",border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"5px 8px",fontSize:13,resize:"none",fontFamily:"inherit"}}/>
          </div>
        </div>
        <div style={{display:"flex",alignItems:"center",gap:10,justifyContent:"flex-end"}}>
          <span style={{fontSize:14,color:"var(--as-text-2)"}}>Order Total:</span>
          <span style={{fontSize:22,fontWeight:800,color:"#0f766e"}}>{cur} {fmtAmt(total)}</span>
          <Btn variant="ghost" size="md" onClick={onBack}>Back</Btn>
          <Btn size="md" onClick={save}>{existing?"Update Order":"Save Order"}</Btn>
        </div>
      </div>
      {(supOpen||itemOpen)&&<div style={{position:"fixed",inset:0,zIndex:400}} onClick={()=>{ setSupOpen(false); setItemOpen(false); }}/>}
    </div>
  );
}
