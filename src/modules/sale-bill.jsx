// AryanaSoft: module "sale-bill" (auto-split from the original single file; code unchanged)

import { afterSave } from "../lib/sync.ts";
import { useSaving } from "./save-gate.jsx";
import { Printer } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { HeldBillsModal, PayFields, PrintToggle, amtNum, cleanSplits, r2, splitCheck, splitsFromSnap, splitsTotal } from "./bill-common.jsx";
import { normPartyName } from "./customers.jsx";
import { navPreset } from "./dashboard.jsx";
import { SoaDate, bankEntry, cashbookEntry, genId, soaDateAllowed, soaDateErr, todayS } from "./dates-entries.jsx";
import { DB, dbTxn } from "./db.jsx";
import { runCommand } from "../lib/serverCommands.ts";
import { AMT_MAX, PName, fmtAmt } from "./format-utils.jsx";
import { fifoPlan, recomputeItemCost, saleBillStockOut } from "./inventory-core.jsx";
import { findItemByCode } from "./inventory-ui.jsx";
import { C } from "./layout.jsx";
import { calcCustomerDisplayBalance } from "./ledger.jsx";
import { buildBillReceiptHTML, openPrintWindow } from "./print.jsx";
import { DueDateBox, autoDraftClear, autoDraftLoad, autoDraftSave, billOpts, billShareText, defaultPrintOpt, heldBillRemove, heldBillSave, heldBillsList, parseMulti, printDefaultSale, waLink } from "./print-options.jsx";
import { playConfirmSound } from "./sounds-discounts.jsx";
import { Msg, useMsg } from "./toast.jsx";
import { Btn } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// NEW BILL MODULE
// ══════════════════════════════════════════════════════════════
// Next number = highest number already used + 1 (never "how many records", which repeats a number if one is ever removed)
export function nextSeqOf(rows,noFn){ let mx=0; (rows||[]).forEach(r=>{ const m=/(\d+)\s*$/.exec(String(noFn(r)||"")); if(m) mx=Math.max(mx,parseInt(m[1],10)); }); return Math.max(mx,0)+1; }

function nextBillNo(){
  const bills=[...DB.get("bills"),...(DB.get("cancelled_bills")||[])].filter(b=>b.type==="sale");
  const num = DB.getObj("company").numbering || {};
  return `${num.salePrefix||"INV"}-${String(nextSeqOf(bills,b=>b.no)).padStart(num.padLength||4,"0")}`;
}

export function nextQuotationNo(){
  const qs=DB.get("quotations")||[];
  const num = DB.getObj("company").numbering || {};
  return `${num.quotationPrefix||"QTN"}-${String(nextSeqOf(qs,q=>q.no)).padStart(num.padLength||4,"0")}`;
}

export function nextPurchaseBillNo(){
  const bills=[...(DB.get("bills")||[]),...(DB.get("cancelled_bills")||[])].filter(b=>b.type==="purchase");
  const num = DB.getObj("company").numbering || {};
  return `${num.purchasePrefix||"PUR"}-${String(nextSeqOf(bills,b=>b.no)).padStart(num.padLength||4,"0")}`;
}

export function relativeTime(dateStr){
  if(!dateStr)return"—";
  const days=Math.floor((Date.now()-new Date(dateStr).getTime())/86400000);
  if(days===0)return"Today";
  if(days===1)return"Yesterday";
  if(days<30) return`${days} Days Ago`;
  if(days<365)return`${Math.floor(days/30)} Month${Math.floor(days/30)>1?"s":""} Ago`;
  return`${Math.floor(days/365)} Year${Math.floor(days/365)>1?"s":""} Ago`;
}


export const hbStyle=dis=>({height:26,padding:"0 11px",borderRadius:6,border:"1px solid rgba(255,255,255,.55)",background:"rgba(255,255,255,.16)",
  color:"#fff",fontSize:13,fontWeight:600,letterSpacing:0,cursor:dis?"not-allowed":"pointer",opacity:dis?0.5:1,whiteSpace:"nowrap"});

export function NewBillModule({navigate}){
  const saving=useSaving();
  const cur       = DB.getObj("company").currency ?? "Rs.";
  const allBanks  = DB.get("banks");
  const areas     = DB.get("areas");
  const getItems  = ()=>DB.get("inventory").filter(i=>i.status!=="inactive");
  const getCusts  = ()=>DB.get("customers").filter(c=>c.status!=="inactive" && c.profileType!=="supplier");

  // Block non-numeric keys globally
  const numOnly=e=>{
    if(["Backspace","Delete","Tab","ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key))return;
    if(!/[0-9.]/.test(e.key))e.preventDefault();
  };
  // Phone fields: digits and "+" only — no letters/alphabetic text of any kind
  const phoneOnly=e=>{
    if(["Backspace","Delete","Tab","ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key))return;
    if(!/[0-9+]/.test(e.key))e.preventDefault();
  };
  const sanitizePhone=v=>v.replace(/[^0-9+]/g,"");

  // Search stock
  const [itemSearch,setItemSearch]    =useState("");
  const [itemDropOpen,setItemDropOpen]=useState(false);
  const [selItem,setSelItem]          =useState(null);
  const [cpVisible,setCpVisible]      =useState({});
  const qtyInputRef =useRef(null);
  const rateInputRef=useRef(null);

  // Cart
  const [cart,setCart]=useState([]);

  // Customer
  const [custSearch,setCustSearch]    =useState("");
  const [custDropOpen,setCustDropOpen]=useState(false);
  const [selCust,setSelCust]          =useState(null);
  const [isNewCust,setIsNewCust]      =useState(false);
  const custPhoneRef  =useRef("");
  const custAddressRef=useRef("");
  const [custArea,setCustArea]=useState("");

  // Payment — all useState for real-time display
  const [discType,setDiscType]       =useState("pct");
  const [discVal,setDiscVal]         =useState("");
  const [cashAmt,setCashAmt]         =useState("");
  const [returnCash,setReturnCash]   =useState(false);
  const [bankSplits,setBankSplits]  =useState([]);
  const [extraAmt,setExtraAmt]      =useState("");
  const [comments,setComments]       =useState("");
  const [printSize,setPrintSize]     =useState(printDefaultSale);
  const [successMsg,setSuccessMsg]   =useState(false);
  const [errMsg,setErrMsg,errTick]=useMsg();
  const [priceErr,setPriceErr]       =useState(false);
  const [sellDmg,setSellDmg]         =useState(false);
  const opts=billOpts();
  const itemSearchRef=useRef(null);
  const [hi,setHi]=useState(0);               // highlighted row in the item dropdown (keyboard flow)
  const [fk,setFk]=useState(0);               // remounts the uncontrolled phone / address inputs
  const [okMsg,setOkMsg,okTick]=useMsg();
  const [heldOpen,setHeldOpen]=useState(false);
  const [heldTick,setHeldTick]=useState(0);
  const subRef=useRef(false);                  // blocks a double click from saving the bill twice
  const [dueDate,setDueDate]=useState("");
  const [soaDate,setSoaDate]=useState("");
  const [payMode,setPayMode]=useState("cash");   // Quick POS only
  const [recv,setRecv]=useState("");              // Quick POS: cash received from the customer
  const [posCat,setPosCat]=useState("");
  const [posClr,setPosClr]=useState(false);
  const [recov,setRecov]=useState(()=>{ if(!billOpts().autoRecover) return null; const d=autoDraftLoad("sale"); return d&&d.state&&(d.state.cart||[]).length>0?d:null; });
  useEffect(()=>{ if(!okMsg) return; const t=setTimeout(()=>setOkMsg(""),5000); return ()=>clearTimeout(t); },[okMsg]);

  // Calculations — all derived, no manual netPaid
  const subTotal=cart.reduce((s,r)=>s+r.amount,0);
  const dv      =parseFloat(discVal)||0;
  const discAmt =Math.max(0,Math.min(subTotal,discType==="pct"?subTotal*dv/100:dv));   // never more than the sub total, never negative
  const extra   =opts.extraCharges?amtNum(extraAmt):0;
  const netTotal=Math.max(0,subTotal-discAmt)+extra;
  const cash    =parseFloat(cashAmt)||0;
  const bank    =splitsTotal(bankSplits);
  const netPaid =r2(cash+bank);
  const splitEnabled=cash>0&&bank>0;
  const selBankId=bankSplits.find(r=>r.bankId)?.bankId||"";

  // ── Quotation → Sale Bill prefill ──────────────────────────
  const [fromQuotationId, setFromQuotationId] = useState(null);
  useEffect(()=>{
    const q = DB.get("quotation_to_convert");
    if(q){
      // Same checks as adding an item by hand: it must still exist and be active, and the row must know its stock
      const _skipped=[];
      const _rows=[];
      (q.items||[]).forEach(it=>{
        const iv=(DB.get("inventory")||[]).find(i=>i.id===it.itemId);
        if(!iv || iv.status==="inactive"){ _skipped.push(it.name); return; }
        _rows.push({ rowId:genId(), itemId:it.itemId, name:it.name, qty:it.qty, rate:it.rate, disc:it.disc||0,
          amount:it.amount, cp:iv.purchasePrice||iv.cp||0, stock:iv.stock||0, dmg:false });
      });
      setCart(_rows);
      if(_skipped.length) setErrMsg(`Not added to the cart (inactive or deleted item): ${_skipped.join(", ")}.`);
      setCustSearch(q.customerName||"");
      custPhoneRef.current = q.phone||"";
      const cust = (DB.get("customers")||[]).find(c=>c.id===q.customerId);
      if(cust){ setSelCust(cust); setIsNewCust(false); }
      else { setSelCust(null); setIsNewCust(!!q.customerName); }
      setFromQuotationId(q.id);
      DB.set("quotation_to_convert", null); // consume once
    }
  },[]);
  const remaining=netTotal-netPaid;

  // CRM stats — real-time from SOA
  const stats=selCust?(()=>{
    const bills=DB.get("bills").filter(b=>b.type==="sale"&&b.customerId===selCust.id);
    const sorted=[...bills].sort((a,b)=>a.date.localeCompare(b.date));
    const oldBal=calcCustomerDisplayBalance(selCust.id); // real-time from SOA (linked-party aware)
    return{
      firstVisit:     sorted[0]?.date?relativeTime(sorted[0].date):"—",
      lastVisit:      sorted[sorted.length-1]?.date?relativeTime(sorted[sorted.length-1].date):"—",
      totalInvoices:  bills.length,
      // net of this customer's sale returns
      totalSales:     bills.reduce((s,b)=>s+(b.netTotal||0),0)-(DB.get("sale_returns")||[]).filter(r=>r.customerId===selCust.id).reduce((s,r)=>s+(r.netRefundable||0),0),
      creditLimit:    selCust.creditLimit||0,
      oldOutstanding: oldBal,                        // current balance before this bill
      finalOutstanding: oldBal+remaining, // after this bill — remaining can go negative on overpayment
    };
  })():null;

  // Price level of the selected customer (Retail when none / when the option is OFF)
  const lvl = opts.priceLevels ? (selCust?.priceLevel||"retail") : "retail";
  const lvlLabel = lvl==="wholesale"?"Wholesale":lvl==="special"?"Special":"Retail";
  const priceFor = it => (lvl==="wholesale"&&it.wholesalePrice>0) ? it.wholesalePrice : (lvl==="special"&&it.specialPrice>0) ? it.specialPrice : (it.salePrice||0);
  // Credit limit: only when this bill leaves credit behind and the customer ends above the limit
  const limitHit = !!(stats && stats.creditLimit>0 && remaining>0 && stats.finalOutstanding>stats.creditLimit);
  // Last rate this customer paid for the selected item
  const lastSold = useMemo(()=>{
    if(!opts.lastSoldRate||!selItem||!selCust) return null;
    const bs=(DB.get("bills")||[]).filter(b=>b.type==="sale"&&!b.cancelled&&b.customerId===selCust.id)
      .sort((a,b)=>String(b.date).localeCompare(String(a.date))||String(b.createdAt||"").localeCompare(String(a.createdAt||"")));
    for(const b of bs){ const it=(b.items||[]).find(x=>x.itemId===selItem.id&&!x.dmg); if(it) return {rate:it.rate,disc:it.disc||0,date:b.date,no:b.no}; }
    return null;
  },[selItem?.id,selCust?.id,opts.lastSoldRate]);

  const _iq=(opts.saleStyle==="pos"?parseMulti(itemSearch).term:itemSearch);
  const filteredItems=_iq.trim()==="" ? [] : getItems().filter(i=>
    i.name?.toLowerCase().includes(_iq.toLowerCase())||
    i.code?.toLowerCase().includes(_iq.toLowerCase()));
  const filteredCusts=getCusts().filter(c=>
    c.name?.toLowerCase().includes(custSearch.toLowerCase())||
    c.phone?.includes(custSearch));

  const pickItem=item=>{
    setSelItem(item);setItemSearch(item.name);setItemDropOpen(false);setSellDmg(false);
    if(rateInputRef.current)rateInputRef.current.value=priceFor(item);
    if(qtyInputRef.current) qtyInputRef.current.value="";
    if(opts.keyboardFlow) setTimeout(()=>{ qtyInputRef.current?.focus(); },0);
  };

  const calcAmt=r=>Math.max(0,r.rate*r.qty*(1-(r.disc||0)/100));

  const addToCart=()=>addCore(selItem,false);
  // scan=true: barcode scan adds 1 piece at the sale price
  const addCore=(it,scan,qOv)=>{
    if(!it){setErrMsg("Please select an item.");return;}
    const q=scan?(qOv>0?qOv:1):(parseFloat(qtyInputRef.current?.value)||0);
    const dmg=scan?false:sellDmg;
    const r=scan?priceFor(it):(parseFloat(rateInputRef.current?.value)||priceFor(it));
    if(q<=0){setErrMsg("Quantity must be greater than 0.");return;}
    if(r<1){setPriceErr(true);setErrMsg("Please enter a valid Sale Price (must be at least 1).");return;}
    setPriceErr(false);
    const avail=dmg?(it.dmgStock||0):(it.stock||0);
    if(q>avail){
      setErrMsg(`Only ${avail} ${it.unit||""} in ${dmg?"damaged ":""}stock.`);
      return;
    }
    setErrMsg("");
    const existing=cart.findIndex(c=>c.itemId===it.id&&!!c.dmg===dmg);
    // The same item is already in the cart: a different rate must never be dropped silently (it used to be) — ask the user to change the rate in the cart row
    if(existing!==-1 && !scan && (parseFloat(rateInputRef.current?.value)||0)>0 && Math.abs(r-(cart[existing].rate||0))>0.0001){
      setErrMsg(`"${it.name}" is already in the cart at ${fmtAmt(cart[existing].rate||0)}. Change the rate in the cart row if you want a different price.`);
      return;
    }
    if(existing!==-1){
      setCart(prev=>{
        const u=[...prev];
        const nq=u[existing].qty+q;
        if(nq>avail){
          setErrMsg(`Quantity exceeds available stock.`);
          return prev;
        }
        u[existing]={...u[existing],qty:nq};
        u[existing].amount=calcAmt(u[existing]);
        return u;
      });
    }else{
      const row={rowId:genId(),itemId:it.id,name:it.name,
        stock:avail,cp:it.purchasePrice||0,disc:0,rate:r,qty:q,amount:0,dmg};
      row.amount=calcAmt(row);
      setCart(prev=>[...prev,row]);
    }
    setSelItem(null);setItemSearch("");setSellDmg(false);
    if(qtyInputRef.current) qtyInputRef.current.value="";
    if(rateInputRef.current)rateInputRef.current.value=0;
    if(opts.keyboardFlow) setTimeout(()=>{ itemSearchRef.current?.focus(); },0);
  };

  const updateRow=(rowId,field,val)=>{
    setCart(prev=>prev.map(r=>{
      if(r.rowId!==rowId)return r;
      let u={...r,[field]: val===""?"":(parseFloat(val)||0)};
      if(field==="qty"&&u.qty>u.stock)u.qty=u.stock;
      u.amount=calcAmt(u);
      return u;
    }));
  };

  useEffect(()=>{ const id=navPreset()?.billCustId; if(!id) return; const c=(DB.get("customers")||[]).find(x=>x.id===id); if(c&&c.status!=="inactive") pickCust(c); },[]);
  const pickCust=c=>{
    setSelCust(c);setCustSearch(c.name);
    custPhoneRef.current=c.phone||"";
    custAddressRef.current=c.address||"";
    setCustArea(c.area||"");
    setIsNewCust(false);setCustDropOpen(false);
  };

  const handleCustInput=val=>{
    setCustSearch(val);setCustDropOpen(true);
    const m=getCusts().find(c=>c.name.toLowerCase()===val.toLowerCase());
    if(m)pickCust(m);
    else{setSelCust(null);setIsNewCust(val.trim().length>0);}
  };

  // Paid button — fill netTotal into cash
  const handlePaid=()=>setCashAmt(String(Math.max(0,r2(netTotal-bank))));

  const resetForm=()=>{
    setCart([]);setCustSearch("");setSelCust(null);setIsNewCust(false);
    setCustArea("");custPhoneRef.current="";custAddressRef.current="";
    setDiscType("pct");setDiscVal("");setCashAmt("");setBankSplits([]);setExtraAmt("");
    setReturnCash(false);
    setComments("");setPrintSize(printDefaultSale());setSuccessMsg(false);setErrMsg("");setDueDate("");setSoaDate("");setRecv("");setPayMode("cash");
    setSelItem(null);setItemSearch("");setFk(k=>k+1);
    if(qtyInputRef.current) qtyInputRef.current.value="";
    if(rateInputRef.current)rateInputRef.current.value=0;
  };

  // ── Hold / Resume / Recover (each one is switchable in Settings > Bill Options) ──
  const snapSale=()=>({cart,custSearch,selCustId:selCust?.id||null,isNewCust,phone:custPhoneRef.current,address:custAddressRef.current,
    custArea,discType,discVal,extraAmt,cashAmt,bankSplits,comments,returnCash,printSize,dueDate,payMode});
  // Loads a saved bill into the form. Stock is re-read, so removed items and quantities above stock are corrected, never trusted blindly.
  const applySale=(sn)=>{
    const inv=DB.get("inventory")||[]; let dropped=0, trimmed=0; const rows=[];
    (sn.cart||[]).forEach(r=>{
      const it=inv.find(i=>i.id===r.itemId);
      if(!it||it.status==="inactive"){ dropped++; return; }
      const avail=r.dmg?(it.dmgStock||0):(it.stock||0);
      let q=Number(r.qty)||0; if(q>avail){ q=avail; trimmed++; }
      if(q<1){ dropped++; return; }
      const row={rowId:genId(),itemId:it.id,name:it.name,stock:avail,cp:it.purchasePrice||0,disc:Number(r.disc)||0,rate:Number(r.rate)||0,qty:q,amount:0,dmg:!!r.dmg};
      row.amount=calcAmt(row); rows.push(row);
    });
    setCart(rows);
    const c=sn.selCustId?(DB.get("customers")||[]).find(x=>x.id===sn.selCustId&&x.status!=="inactive"&&x.profileType!=="supplier"):null;
    const nm=c?c.name:(sn.custSearch||"");
    setCustSearch(nm); setSelCust(c||null); setIsNewCust(!c&&nm.trim().length>0);
    custPhoneRef.current=c?(c.phone||""):(sn.phone||""); custAddressRef.current=c?(c.address||""):(sn.address||"");
    setCustArea(c?(c.area||""):(sn.custArea||""));
    setDiscType(sn.discType||"pct"); setDiscVal(sn.discVal||""); setExtraAmt(sn.extraAmt||"");
    setCashAmt(sn.cashAmt||""); setBankSplits(splitsFromSnap(sn));
    setComments(sn.comments||""); setReturnCash(!!sn.returnCash);
    setPrintSize(sn.printSize||printDefaultSale()); setDueDate(sn.dueDate||""); setRecv(""); if(sn.payMode) setPayMode(sn.payMode);
    setSelItem(null); setItemSearch(""); setFk(k=>k+1); setErrMsg("");
    return {dropped,trimmed};
  };
  const loadNote=(lead,r)=>`${lead}${r.dropped?` ${r.dropped} item(s) no longer available were removed.`:""}${r.trimmed?` ${r.trimmed} quantity(ies) reduced to the available stock.`:""}`;
  const holdNow=()=>{
    if(cart.length===0) return;
    heldBillSave("sale",`${custSearch.trim()||"No customer"} · ${cart.length} item${cart.length!==1?"s":""} · ${cur} ${fmtAmt(netTotal)}`,snapSale());
    autoDraftClear("sale"); resetForm(); setHeldTick(t=>t+1); setOkMsg("Bill put on hold. Find it under Held Bills.");
  };
  const resumeHeld=h=>{
    if(cart.length>0) heldBillSave("sale",`Auto-held · ${custSearch.trim()||"No customer"} · ${cart.length} item${cart.length!==1?"s":""}`,snapSale());
    heldBillRemove(h.id); const r=applySale(h.state); setHeldOpen(false); setHeldTick(t=>t+1);
    setOkMsg(loadNote("Held bill resumed.",r));
  };
  const repeatBill=b=>{
    const r=applySale({cart:(b.items||[]).map(it=>({itemId:it.itemId,qty:it.qty,rate:it.rate,disc:it.disc||0,dmg:!!it.dmg})),
      selCustId:b.customerId!=="walk-in"?b.customerId:null,custSearch:b.customerId!=="walk-in"?b.customerName:"",
      phone:b.phone,address:b.address,custArea:b.area,discType:b.discType||"pct",discVal:b.discVal?String(b.discVal):"",printSize:defaultPrintOpt()});
    setSuccessMsg(false); setOkMsg(loadNote("Bill copied — check the rates, then submit.",r));
  };
  // Keeps the latest unsaved bill safe (small separate key, never touches the main data)
  useEffect(()=>{
    if(!opts.autoRecover||successMsg) return;
    const t=setTimeout(()=>{
      if(cart.length===0) return;
      if(recov){ if(opts.holdDraft) heldBillSave("sale","Recovered draft · "+(recov.state.custSearch||"No customer")+" · "+(recov.state.cart||[]).length+" item(s)",recov.state); setRecov(null); }
      autoDraftSave("sale",snapSale());
    },500);
    return ()=>clearTimeout(t);
  },[cart,custSearch,discType,discVal,extraAmt,cashAmt,bankSplits,comments,returnCash]);

  const quickRef=useRef(null);   // a customer typed into the bill is created by the SERVER first; the bill then uses the id the server gave
  const submitBill=async()=>{
    if(subRef.current) return; subRef.current=true;
    let done=false;
    try{
      let r=dbTxn(()=>submitBillCore());
      if(r==="NEED_PARTY"){
        const q=await runCommand("party_save",{p_kind:"customer",p_party:{name:custSearch.trim(),phone:custPhoneRef.current,address:custAddressRef.current,area:custArea,status:"active",profileType:"customer",creditLimit:0}});
        if(!q.ok){ setErrMsg(q.error); subRef.current=false; return; }
        quickRef.current={key:custSearch.trim()+"|"+custPhoneRef.current,party:q.data.party};
        r=dbTxn(()=>submitBillCore());
      }
      done=r===true;
      if(done) quickRef.current=null;
    }
    catch(e){ setErrMsg("Could not save — nothing was changed. "+(e&&e.message||e)); }
    finally {
      if(done){ afterSave(()=>{ subRef.current=false; }); setTimeout(()=>{ subRef.current=false; },30000); }   // released once the server has confirmed
      else setTimeout(()=>{ subRef.current=false; },0);
    }
  };
  const submitBillCore=()=>{
    if(cart.length===0){setErrMsg("Add at least one item.");return;}
    if(!isFinite(netTotal)||netTotal>AMT_MAX){setErrMsg("Bill total is too large. The maximum is "+fmtAmt(AMT_MAX)+".");return;}
    const zeroQty=cart.find(r=>!(r.qty>0));
    if(zeroQty){setErrMsg(`"${zeroQty.name}" has invalid quantity — please enter a quantity of at least 1.`);return;}
    const zeroRate=cart.find(r=>!r.rate||r.rate<1);
    if(zeroRate){setErrMsg(`"${zeroRate.name}" has invalid Sale Price — please enter a price of at least 1.`);return;}
    if(!selCust && !(isNewCust&&custSearch.trim())){
      // Quick POS: a walk-in sale (no customer) is fine when it is paid in full; credit needs a customer
      if(!(opts.saleStyle==="pos" && remaining<=0.005)){ setErrMsg(opts.saleStyle==="pos"?"Select a customer for a credit sale. A walk-in sale must be paid in full.":"Please select a customer."); return; }
    }
    if(isNewCust && custSearch.trim()){
      const nameToCheck = normPartyName(custSearch);
      const sameDup = (DB.get("customers")||[]).find(c=>normPartyName(c.name)===nameToCheck);
      if(sameDup){ setErrMsg(`This customer already exists: ${sameDup.name}. Please select it from the list.`); return; }
      const crossDup = (DB.get("suppliers")||[]).find(s=>normPartyName(s.name)===nameToCheck);
      if(crossDup){ setErrMsg(`This name already exists in the Supplier profile: ${crossDup.name}`); return; }
    }
    {const se=splitCheck(bankSplits,netTotal); if(se){setErrMsg(se);return;}}
    if(opts.dueDate && dueDate && remaining>0 && dueDate<todayS()){setErrMsg("Due date cannot be before today.");return;}
    if(opts.creditLimitMode==="block" && limitHit){
      setErrMsg(`Credit limit exceeded. Limit ${cur} ${fmtAmt(stats.creditLimit)}, balance after this bill ${cur} ${fmtAmt(stats.finalOutstanding)}. Receive more payment or reduce the credit.`); return;
    }
    // Stock re-validate on submit + choose the FIFO lots each line will take from (oldest first)
    const billCreatedAt=new Date().toISOString();
    const lotPlans={};
    for(const r of cart){
      const inv=getItems().find(i=>i.id===r.itemId);
      if(!inv||(r.dmg?(inv.dmgStock||0):(inv.stock||0))<r.qty){
        setErrMsg(`"${r.name}" quantity exceeds available ${r.dmg?"damaged ":""}stock.`);return;
      }
      const p=fifoPlan({itemId:r.itemId,qty:r.qty,cutoff:billCreatedAt,oldAlloc:[],dmg:!!r.dmg});
      if(!p.ok){ setErrMsg(`"${r.name}" — only ${p.available} available in stock lots.`);return; }
      lotPlans[r.rowId]=p;
    }
    { const se=soaDateErr(soaDate,"sale",selCust?.id); if(se){setErrMsg(se);return;} }
    const billNo=nextBillNo(),billId=genId(),today=todayS();
    let customerId="walk-in",customerName=custSearch.trim()||"Walk In Customer";
    if(isNewCust&&custSearch.trim()){
      // New customer: the server creates it (and checks name / phone duplicates, area, permission) before the bill is saved
      if(!quickRef.current||quickRef.current.key!==custSearch.trim()+"|"+custPhoneRef.current) return "NEED_PARTY";
      customerId=quickRef.current.party.id;customerName=quickRef.current.party.name;
    }else if(selCust){customerId=selCust.id;customerName=selCust.name;}

    const bill={id:billId,no:billNo,type:"sale",customerId,customerName,
      phone:custPhoneRef.current,address:custAddressRef.current,area:custArea,
      items:cart.map(r=>({itemId:r.itemId,name:r.name,qty:r.qty,rate:r.rate,disc:r.disc,
        cp:lotPlans[r.rowId].cost,lots:lotPlans[r.rowId].lots,amount:r.amount,...(r.dmg?{dmg:true}:{})})),
      subTotal,discType,discVal:dv,discAmt,...(extra>0?{extraCharges:extra}:{}),netTotal,netPaid,splitEnabled,
      cashAmt:cash,bankAmt:bank,bankId:selBankId,bankSplits:cleanSplits(bankSplits),returnCash,remaining,
      comments,printSize,date:today,createdAt:billCreatedAt,
      ...(soaDate&&soaDateAllowed()?{soaDate}:{}),
      ...(opts.dueDate&&dueDate&&remaining>0?{dueDate}:{})};
    const bills=DB.get("bills");bills.push(bill);DB.set("bills",bills);

    // If this bill originated from a quotation, mark it converted now (not before)
    if(fromQuotationId){
      const qs = DB.get("quotations")||[];
      const qi = qs.findIndex(q=>q.id===fromQuotationId);
      if(qi!==-1){ qs[qi].status="converted"; qs[qi].convertedBillId=billId; DB.set("quotations",qs); }
    }

    // Stock OUT
    cart.forEach(r=>{ if(!r.dmg) saleBillStockOut(r.itemId,r.qty,billId,billNo,today); });
    [...new Set(cart.map(r=>r.itemId))].forEach(id=>recomputeItemCost(id));
    const ref=`sale-${billId}`;

    // Cashbook + Bank — auto entries
    if(cash>0)cashbookEntry({type:"in",amount:cash,ref,date:today,
      transaction:"Received from Customer",detail:`${customerName} — #${billNo}${bank>0?" (Cash)":""}`,note:comments});
    cleanSplits(bankSplits).forEach(r=>bankEntry({bankId:r.bankId,type:"in",amount:r.amount,ref,date:today,
      transaction:"Received from Customer",detail:`${customerName} — #${billNo} (${(allBanks.find(b=>b.id===r.bankId)||{}).name||"Bank"})`,note:comments}));
    if(returnCash&&netPaid>netTotal){
      cashbookEntry({type:"out",amount:netPaid-netTotal,ref:`ret-${billId}`,date:today,
        transaction:"Cash Return to Customer",detail:`${customerName} — #${billNo}`,note:"Change returned"});
    }
    // NOTE: No manual customer.balance update — calcSOABalance() reads from bills directly
    // Sound, printing, animation and clearing the form happen only AFTER the server has accepted the bill
    afterSave(()=>{
      if(printSize && printSize!=="none"){ openPrintWindow(buildBillReceiptHTML(bill,"sale"), printSize); }
      playConfirmSound();
      autoDraftClear("sale");
      if(opts.afterSave==="new"||opts.saleStyle==="pos"){ resetForm(); setOkMsg(`Bill ${billNo} saved · ${cur} ${fmtAmt(netTotal)}`); }
      else { setErrMsg("");setSuccessMsg(true); }
    });
    return true;
  };

  // ══════════════ QUICK POS (v124) — same state, same submitBill; only the screen is different ══════════════
  const isPos=opts.saleStyle==="pos";
  const posSearchRef=useRef(null), posCustRef=useRef(null), posDiscRef=useRef(null);
  const posKeys=useRef({});
  posKeys.current={submitBill,holdNow,openHeld:()=>setHeldOpen(true)};
  useEffect(()=>{
    if(!isPos) return;
    const onKey=e=>{
      const k=posKeys.current;
      if(e.key==="F2"){ e.preventDefault(); posCustRef.current?.focus(); posCustRef.current?.select?.(); }
      else if(e.key==="F4"){ e.preventDefault(); posDiscRef.current?.focus(); posDiscRef.current?.select?.(); }
      else if(e.key==="F8"){ e.preventDefault(); k.submitBill(); }
      else if(e.key==="F9"){ e.preventDefault(); k.holdNow(); }
      else if(e.key==="F10"){ e.preventDefault(); k.openHeld(); }
      else if(e.key==="F3"||(e.key==="/"&&!/^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement||{}).tagName||""))){ e.preventDefault(); posSearchRef.current?.focus(); posSearchRef.current?.select?.(); }
    };
    window.addEventListener("keydown",onKey); return ()=>window.removeEventListener("keydown",onKey);
  },[isPos]);
  useEffect(()=>{ if(isPos&&cart.length===0) setTimeout(()=>posSearchRef.current?.focus(),50); },[isPos,cart.length]);
  const posSold=useMemo(()=>{
    const sold={}; if(!isPos) return sold; const cut=Date.now()-90*86400000;
    (DB.get("bills")||[]).forEach(b=>{ if(b.type!=="sale") return; const t=Date.parse(b.createdAt||b.date)||0; if(t<cut) return; (b.items||[]).forEach(it=>{ sold[it.itemId]=(sold[it.itemId]||0)+(Number(it.qty)||0); }); });
    return sold;
  },[isPos,okTick,successMsg]);
  useEffect(()=>{ if(!isPos) return;
    if(payMode==="cash"){ const want=recv!==""?Math.min(parseFloat(recv)||0,netTotal):netTotal; setCashAmt(want>0?String(r2(want)):""); }
    else if(payMode==="bank"){ setBankSplits(bs=>bs.length?[{...bs[0],amount:netTotal>0?String(r2(netTotal)):""}]:bs); }
  },[isPos,payMode,netTotal,recv]);
  // Styles
  const inp=(x={})=>({height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 8px",fontSize:13,color:"var(--as-text)",background:"#fff",...x});
  const ro =(x={})=>({...inp(x),background:C.slate[50],color:"var(--as-text-2)"});

  // Success screen
  if(successMsg){
    const lb=DB.get("bills").filter(b=>b.type==="sale").slice(-1)[0];
    return(
      <div className="mod" style={{display:"flex",flexDirection:"column",
        alignItems:"center",justifyContent:"center",height:"60vh",gap:14}}>
        <div style={{width:56,height:56,borderRadius:"50%",background:"#f0fdf4",
          display:"flex",alignItems:"center",justifyContent:"center",fontSize:28}}>✅</div>
        <div style={{fontSize:16.5,fontWeight:700,color:"var(--as-text)"}}>Bill Saved Successfully!</div>
        <div style={{fontSize:13,color:"var(--as-text-2)"}}>{lb?.no} · {cur} {fmtAmt(lb?.netTotal||0)}</div>
        {lb && (
          <div style={{display:"flex",gap:8,flexWrap:"wrap",justifyContent:"center"}}>
            <Btn variant="ghost" onClick={()=>openPrintWindow(buildBillReceiptHTML(lb,"sale"),"a4")}>Print</Btn>
            {opts.waShare && <Btn variant="success" onClick={()=>window.open(waLink(lb.phone,billShareText(lb,cur),opts.waCountry),"_blank")}>WhatsApp</Btn>}
            <Btn variant="ghost" onClick={()=>repeatBill(lb)}>⧉ Repeat Bill</Btn>
          </div>)}
        <div style={{display:"flex",gap:10,marginTop:6}}>
          <Btn onClick={resetForm}>+ New Bill</Btn>
          <Btn onClick={()=>navigate("cust_records")} variant="ghost">View Bills</Btn>
        </div>
      </div>
    );
  }

  const posBody=!isPos?null:(()=>{
    const money=v=>`${cur} ${fmtAmt(v)}`;
    const parsed=parseMulti(itemSearch);
    const activeBanks=allBanks.filter(b=>b.status!=="inactive");
    const bankSel=bankSplits[0]?.bankId||"";
    const catList=[...new Set(getItems().map(i=>i.category).filter(Boolean))].sort();
    const tiles=(opts.posTiles===false)?[]:getItems().filter(i=>!posCat||i.category===posCat)
      .sort((a,b)=>(posSold[b.id]||0)-(posSold[a.id]||0)||String(a.name).localeCompare(String(b.name))).slice(0,posCat?60:24);
    const setMode=m=>{ setPayMode(m); setRecv("");
      if(m==="cash"){ setBankSplits([]); }
      else if(m==="bank"){ setCashAmt(""); setBankSplits(activeBanks.length?[{bankId:bankSel||activeBanks[0].id,amount:netTotal>0?String(r2(netTotal)):""}]:[]); }
      else if(m==="credit"){ setCashAmt(""); setBankSplits([]); }
    };
    const addTyped=()=>{
      const t=parsed.term.trim(); if(!t) return;
      const hit=findItemByCode(getItems(),t);
      if(hit){ addCore(hit,true,parsed.qty); setItemDropOpen(false); setItemSearch(""); return; }
      if(filteredItems.length===0){ setErrMsg(`No item found: ${t}.`); setItemSearch(""); return; }
      addCore(filteredItems[Math.min(hi,filteredItems.length-1)],true,parsed.qty); setItemDropOpen(false); setItemSearch(""); setHi(0);
    };
    const mode=payMode;
    const received=parseFloat(recv)||0;
    const changeDue=mode==="cash"&&recv!==""?Math.max(0,r2(received-netTotal)):0;
    const shortBy=mode==="cash"&&recv!==""&&received<netTotal?r2(netTotal-received):0;
    const card={background:"#fff",border:"1px solid var(--as-border)",borderRadius:12,padding:"10px 12px",boxShadow:"0 1px 2px rgba(16,24,40,.05)"};
    const lbl={fontSize:12,fontWeight:700,color:"#1769e0",textTransform:"uppercase",letterSpacing:"0.6px",marginBottom:6};
    const chip=(on,color="#1769e0")=>({height:34,padding:"0 14px",borderRadius:8,border:`1px solid ${on?color:"var(--as-border)"}`,background:on?color:"#fff",color:on?"#fff":"var(--as-text-2)",fontSize:13,fontWeight:700,cursor:"pointer"});
    return (
      <div data-pt="pos" className="pos-grid">
        <style>{`.pos-grid{display:grid;grid-template-columns:minmax(0,1fr) 390px;gap:10px;align-items:start;max-width:1600px;margin:0 auto}
          .pos-right{position:sticky;top:6px;display:flex;flex-direction:column;gap:8px;min-width:0}
          .pos-tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(128px,1fr));gap:8px}
          @media (max-width:980px){.pos-grid{grid-template-columns:minmax(0,1fr)}.pos-right{position:static}}`}</style>
        <div style={{display:"flex",flexDirection:"column",gap:8,minWidth:0}}>
          {/* scan / search */}
          <div style={{...card,padding:"10px 12px"}}>
            <div style={{position:"relative"}}>
              <input data-pt="pos-search" ref={posSearchRef} value={itemSearch} autoComplete="off"
                onChange={e=>{ setItemSearch(e.target.value); setItemDropOpen(true); setSelItem(null); setHi(0); }}
                onBlur={()=>setItemDropOpen(false)}
                onKeyDown={e=>{
                  if(e.key==="ArrowDown"||e.key==="ArrowUp"){ if(filteredItems.length){ e.preventDefault(); setItemDropOpen(true); setHi(h=>Math.max(0,Math.min(filteredItems.length-1,h+(e.key==="ArrowDown"?1:-1)))); } return; }
                  if(e.key==="Escape"){ setItemSearch(""); setItemDropOpen(false); return; }
                  if(e.key==="Enter"){ e.preventDefault(); addTyped(); }
                }}
                placeholder="Scan barcode or type item name / code  ·  5*code for quantity"
                style={{width:"100%",height:50,border:"2px solid #1769e0",borderRadius:10,padding:"0 16px",fontSize:17,fontWeight:500,boxSizing:"border-box",outline:"none",background:"#fff",color:"var(--as-text)"}}/>
              {itemDropOpen&&filteredItems.length>0&&(
                <div onMouseDown={e=>e.preventDefault()} style={{position:"absolute",top:54,left:0,right:0,background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:10,zIndex:500,maxHeight:300,overflowY:"auto",boxShadow:"0 10px 28px rgba(0,0,0,0.14)"}}>
                  {filteredItems.slice(0,40).map((i,ix)=>(
                    <div key={i.id} data-pt="pos-hit" onClick={()=>{ addCore(i,true,parsed.qty); setItemDropOpen(false); setItemSearch(""); }}
                      style={{padding:"9px 14px",cursor:"pointer",display:"flex",justifyContent:"space-between",gap:10,alignItems:"center",borderBottom:`1px solid ${C.slate[50]}`,background:ix===hi?C.indigo[50]:undefined}}
                      onMouseEnter={()=>setHi(ix)}>
                      <div style={{minWidth:0}}><div style={{fontSize:14.5,fontWeight:600,color:"var(--as-text)",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{i.name}</div>
                        <div style={{fontSize:12.5,color:(i.stock||0)>0?"var(--as-text-3)":C.red[600]}}>{i.code?i.code+" · ":""}Stock: {i.stock||0} {i.unit||""}</div></div>
                      <div style={{fontSize:15,fontWeight:700,color:"#1769e0",fontVariantNumeric:"tabular-nums"}}>{money(priceFor(i))}</div>
                    </div>))}
                </div>)}
            </div>
          </div>
          {/* cart */}
          <div style={{...card,padding:0,overflow:"hidden"}}>
            {cart.length===0?(
              <div data-pt="pos-empty" style={{padding:"34px 16px",textAlign:"center",color:"var(--as-text-3)",fontSize:15}}>Scan a barcode or type an item name to start the bill</div>
            ):cart.map((r,i)=>(
              <div key={r.rowId} data-pt="pos-row" style={{display:"grid",gridTemplateColumns:"28px minmax(0,1fr) 92px 126px 104px 34px",gap:8,alignItems:"center",padding:"8px 12px",borderBottom:`1px solid ${C.slate[100]}`,background:i%2?"#FAFBFE":"#fff"}}>
                <span style={{color:"var(--as-text-3)",fontSize:13}}>{i+1}</span>
                <div style={{minWidth:0}}><div style={{fontSize:14.5,fontWeight:600,color:"var(--as-text)",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{r.name}{r.dmg&&<span style={{marginLeft:6,fontSize:11.5,fontWeight:700,color:C.red[600]}}>DMG</span>}</div>
                  <div style={{fontSize:12,color:"var(--as-text-3)"}}>In stock {r.stock}{r.disc>0?` · ${r.disc}% off`:""}</div></div>
                <input data-pt="pos-rate" value={r.rate} type="number" min={0} onKeyDown={numOnly} onChange={e=>updateRow(r.rowId,"rate",e.target.value)}
                  style={{width:"100%",height:36,border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"0 8px",fontSize:14,textAlign:"right",boxSizing:"border-box"}}/>
                <div style={{display:"flex",alignItems:"center",gap:4}}>
                  <button type="button" data-pt="pos-minus" onClick={()=>updateRow(r.rowId,"qty",String(Math.max(1,(r.qty||1)-1)))} style={{width:34,height:36,borderRadius:8,border:`1px solid ${C.slate[200]}`,background:"#fff",fontSize:18,fontWeight:700,cursor:"pointer",color:"var(--as-text-2)"}}>−</button>
                  <input data-pt="pos-qty" value={r.qty} type="number" min={1} max={r.stock} onKeyDown={numOnly} onChange={e=>updateRow(r.rowId,"qty",e.target.value)}
                    style={{width:48,height:36,border:`1px solid ${C.indigo[200]}`,borderRadius:8,padding:"0 4px",fontSize:15,fontWeight:700,textAlign:"center",boxSizing:"border-box"}}/>
                  <button type="button" data-pt="pos-plus" onClick={()=>updateRow(r.rowId,"qty",String((r.qty||0)+1))} style={{width:34,height:36,borderRadius:8,border:`1px solid ${C.slate[200]}`,background:"#fff",fontSize:18,fontWeight:700,cursor:"pointer",color:"var(--as-text-2)"}}>+</button>
                </div>
                <div style={{textAlign:"right",fontSize:15,fontWeight:700,fontVariantNumeric:"tabular-nums",color:"var(--as-text)"}}>{fmtAmt(r.amount)}</div>
                <button type="button" data-pt="pos-del" onClick={()=>setCart(cart.filter(c=>c.rowId!==r.rowId))} style={{width:30,height:30,borderRadius:8,border:"none",background:"#fef2f2",color:C.red[500],cursor:"pointer",fontSize:15}}>✕</button>
              </div>))}
            {cart.length>0&&<div style={{display:"flex",justifyContent:"space-between",padding:"6px 14px",fontSize:12.5,color:"var(--as-text-2)",background:C.slate[50]}}>
              <span>Items: {cart.length}</span><span>Total pcs: {cart.reduce((s,r)=>s+(r.qty||0),0)}</span></div>}
          </div>
          {/* quick tiles */}
          {opts.posTiles!==false&&(
            <div style={card}>
              <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,flexWrap:"wrap",marginBottom:8}}>
                <div style={lbl}>{posCat?posCat:"Top sellers"}</div>
                <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
                  <button type="button" data-pt="pos-cat-all" onClick={()=>setPosCat("")} style={{...chip(!posCat),height:28,padding:"0 10px",fontSize:12.5}}>All</button>
                  {catList.slice(0,12).map(c=><button key={c} type="button" data-pt="pos-cat" onClick={()=>setPosCat(c)} style={{...chip(posCat===c),height:28,padding:"0 10px",fontSize:12.5}}>{c}</button>)}
                </div>
              </div>
              {tiles.length===0?<div style={{fontSize:13,color:"var(--as-text-3)"}}>No items yet.</div>:(
                <div className="pos-tiles">
                  {tiles.map(i=>{ const out=(i.stock||0)<=0; return (
                    <button key={i.id} type="button" data-pt="pos-tile" data-id={i.id} onClick={()=>addCore(i,true)}
                      style={{textAlign:"left",padding:"9px 10px",borderRadius:10,border:`1px solid ${C.slate[200]}`,background:out?C.slate[50]:"#fff",cursor:"pointer",opacity:out?0.55:1,minHeight:64,display:"flex",flexDirection:"column",justifyContent:"space-between",gap:4}}>
                      <span style={{fontSize:13,fontWeight:600,color:"var(--as-text)",lineHeight:1.25,overflow:"hidden",display:"-webkit-box",WebkitLineClamp:2,WebkitBoxOrient:"vertical"}}>{i.name}</span>
                      <span style={{fontSize:13,fontWeight:700,color:"#1769e0",fontVariantNumeric:"tabular-nums"}}>{money(priceFor(i))}</span>
                    </button>); })}
                </div>)}
            </div>)}
        </div>
        {/* right: customer, totals, payment, save */}
        <div className="pos-right">
          <div style={card}>
            <div style={lbl}>Customer <span style={{fontWeight:500,textTransform:"none",letterSpacing:0,color:"var(--as-text-3)"}}>(F2)</span></div>
            <div style={{position:"relative"}}>
              <input data-pt="pos-cust" ref={posCustRef} value={custSearch} onChange={e=>handleCustInput(e.target.value)} onBlur={()=>setCustDropOpen(false)} maxLength={60}
                placeholder="Walk-in customer" autoComplete="off"
                style={{width:"100%",height:38,border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"0 12px",fontSize:14,boxSizing:"border-box",color:isNewCust?"#dc2626":C.slate[800],fontWeight:isNewCust?600:400}}/>
              {custDropOpen&&filteredCusts.length>0&&custSearch.length>0&&(
                <div onMouseDown={e=>e.preventDefault()} style={{position:"absolute",top:42,left:0,right:0,background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,zIndex:500,maxHeight:200,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,0.12)"}}>
                  {filteredCusts.slice(0,30).map(c=>(
                    <div key={c.id} data-pt="pos-cust-hit" onClick={()=>pickCust(c)} style={{padding:"8px 12px",cursor:"pointer",fontSize:13.5,borderBottom:`1px solid ${C.slate[50]}`}}
                      onMouseEnter={e=>e.currentTarget.style.background=C.indigo[50]} onMouseLeave={e=>e.currentTarget.style.background=""}>
                      <div style={{fontWeight:600}}><PName p={c}/></div><div style={{fontSize:12,color:"var(--as-text-3)"}}>{c.phone}</div></div>))}
                </div>)}
            </div>
            {isNewCust&&<div style={{marginTop:6}}>
              <div style={{fontSize:12,color:"#dc2626",marginBottom:3}}>⚠ New customer — will be created on save</div>
              <input key={"pph"+fk} defaultValue={custPhoneRef.current} placeholder="Phone" onKeyDown={phoneOnly} maxLength={15}
                onChange={e=>{const v=sanitizePhone(e.target.value); custPhoneRef.current=v; if(e.target.value!==v)e.target.value=v;}}
                style={{width:"100%",height:34,border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"0 10px",fontSize:13.5,boxSizing:"border-box"}}/></div>}
            {!selCust&&!isNewCust&&<div style={{fontSize:12,color:"var(--as-text-3)",marginTop:5}}>No customer = walk-in sale (must be paid in full)</div>}
            {stats&&<div style={{display:"flex",justifyContent:"space-between",fontSize:12.5,marginTop:6,color:"var(--as-text-2)"}}><span>Old balance</span>
              <b style={{color:stats.oldOutstanding<0?C.red[600]:"var(--as-text)"}}>{stats.oldOutstanding<0?"-":""}{money(Math.abs(stats.oldOutstanding))}</b></div>}
          </div>
          <div style={card}>
            <div style={{display:"flex",justifyContent:"space-between",fontSize:13.5,color:"var(--as-text-2)"}}><span>Sub total</span><span style={{fontVariantNumeric:"tabular-nums"}}>{money(subTotal)}</span></div>
            <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,margin:"6px 0"}}>
              <span style={{fontSize:13.5,color:"var(--as-text-2)"}}>Discount <span style={{color:"var(--as-text-3)",fontSize:12}}>(F4)</span></span>
              <div style={{display:"flex",alignItems:"center",gap:4}}>
                {[["pct","%"],["rs","Rs"]].map(([v,l])=><button key={v} type="button" onClick={()=>setDiscType(v)} style={{height:28,padding:"0 9px",borderRadius:6,border:`1px solid ${discType===v?"#1769e0":C.slate[200]}`,background:discType===v?"#1769e0":"#fff",color:discType===v?"#fff":C.slate[500],fontSize:12.5,fontWeight:700,cursor:"pointer"}}>{l}</button>)}
                <input data-pt="pos-disc" ref={posDiscRef} value={discVal} type="number" min={0} onKeyDown={numOnly} onChange={e=>setDiscVal(e.target.value)}
                  style={{width:70,height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 6px",fontSize:14,textAlign:"right",boxSizing:"border-box"}}/>
              </div>
            </div>
            {opts.extraCharges&&<div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,marginBottom:6}}>
              <span style={{fontSize:13.5,color:"var(--as-text-2)"}}>Delivery / Extra</span>
              <input value={extraAmt} type="number" min={0} placeholder="0" onKeyDown={numOnly} onChange={e=>setExtraAmt(e.target.value)}
                style={{width:90,height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 6px",fontSize:14,textAlign:"right",boxSizing:"border-box"}}/></div>}
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",paddingTop:8,borderTop:`1px solid ${C.slate[100]}`}}>
              <span style={{fontSize:15,fontWeight:700,color:"var(--as-text)"}}>TOTAL</span>
              <span data-pt="pos-total" style={{fontSize:30,fontWeight:800,color:"#1769e0",fontVariantNumeric:"tabular-nums"}}>{money(netTotal)}</span>
            </div>
          </div>
          <div style={card}>
            <div style={lbl}>Payment</div>
            <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:8}}>
              <button type="button" data-pt="pos-mode-cash" onClick={()=>setMode("cash")} style={chip(mode==="cash","#16a34a")}>Cash</button>
              <button type="button" data-pt="pos-mode-bank" disabled={activeBanks.length===0} onClick={()=>setMode("bank")} style={{...chip(mode==="bank"),opacity:activeBanks.length?1:0.45}}>Bank</button>
              <button type="button" data-pt="pos-mode-split" onClick={()=>setMode("split")} style={chip(mode==="split","#7c3aed")}>Split</button>
              <button type="button" data-pt="pos-mode-credit" onClick={()=>setMode("credit")} style={chip(mode==="credit","#d97706")}>Credit</button>
            </div>
            {mode==="cash"&&<div>
              <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8}}>
                <span style={{fontSize:13.5,color:"var(--as-text-2)"}}>Cash received</span>
                <input data-pt="pos-recv" value={recv} type="number" min={0} placeholder={fmtAmt(netTotal)} onKeyDown={numOnly} onChange={e=>setRecv(e.target.value)}
                  style={{width:150,height:38,border:`1.5px solid ${C.green[600]}`,borderRadius:8,padding:"0 10px",fontSize:17,fontWeight:700,textAlign:"right",background:"#f0fdf4",color:C.green[700],boxSizing:"border-box"}}/>
              </div>
              <div style={{display:"flex",gap:5,flexWrap:"wrap",margin:"7px 0"}}>
                <button type="button" data-pt="pos-exact" onClick={()=>setRecv("")} style={{...chip(recv==="","#16a34a"),height:28,padding:"0 10px",fontSize:12.5}}>Exact</button>
                {[100,500,1000,5000].map(v=><button key={v} type="button" data-pt={"pos-q"+v} onClick={()=>setRecv(String(v))} style={{...chip(false),height:28,padding:"0 10px",fontSize:12.5}}>{v}</button>)}
              </div>
              <div data-pt="pos-change" style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",padding:"6px 0 2px"}}>
                <span style={{fontSize:13.5,fontWeight:600,color:shortBy>0?C.red[600]:"var(--as-text-2)"}}>{shortBy>0?"Balance Due (credit)":"Change to give"}</span>
                <span style={{fontSize:24,fontWeight:800,fontVariantNumeric:"tabular-nums",color:shortBy>0?C.red[600]:C.green[600]}}>{money(shortBy>0?shortBy:changeDue)}</span>
              </div>
            </div>}
            {mode==="bank"&&<div style={{display:"flex",alignItems:"center",gap:8}}>
              <span style={{fontSize:13.5,color:"var(--as-text-2)"}}>Bank</span>
              <select data-pt="pos-bank" value={bankSel} onChange={e=>setBankSplits([{bankId:e.target.value,amount:netTotal>0?String(r2(netTotal)):""}])}
                style={{flex:1,height:36,border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"0 8px",fontSize:14}}>
                {activeBanks.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></div>}
            {mode==="split"&&<PayFields cashAmt={cashAmt} setCashAmt={setCashAmt} onPaid={handlePaid} splits={bankSplits} setSplits={setBankSplits} banks={allBanks} netTotal={netTotal} cur={cur} kind="in" h={34}/>}
            {mode==="credit"&&<div style={{fontSize:13,color:"var(--as-text-2)"}}>Full amount goes to the customer's account. Select a customer.{opts.dueDate&&netTotal>0&&<div style={{marginTop:6}}><DueDateBox value={dueDate} onChange={setDueDate}/></div>}</div>}
            {mode==="split"&&remaining>0&&opts.dueDate&&<div style={{marginTop:6}}><DueDateBox value={dueDate} onChange={setDueDate}/></div>}
            <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",marginTop:10,paddingTop:8,borderTop:`1px solid ${C.slate[100]}`}}>
              <Printer size={15} strokeWidth={1.8} color={C.slate[500]}/>
              {[["none","No print"],["80","80mm"],["58","58mm"],["a4","A4"]].map(([v,l])=><button key={v} type="button" data-pt={"pos-print-"+v} onClick={()=>setPrintSize(v)} style={{...chip(printSize===v,"#475569"),height:28,padding:"0 10px",fontSize:12.5}}>{l}</button>)}
            </div>
          </div>
          <button type="button" data-pt="pos-save" onClick={submitBill} disabled={cart.length===0}
            style={{height:56,borderRadius:12,border:"none",background:cart.length===0?C.slate[300]:"#16a34a",color:"#fff",fontSize:17,fontWeight:800,letterSpacing:"0.5px",cursor:cart.length===0?"not-allowed":"pointer"}}>
            {saving?"Saving...":printSize!=="none"?"SAVE & PRINT":"SAVE BILL"} <span style={{fontWeight:600,fontSize:13,opacity:.85}}>(F8)</span>
          </button>
          <div style={{display:"flex",gap:6}}>
            <button type="button" data-pt="pos-hold" disabled={cart.length===0} onClick={holdNow} style={{...chip(false),flex:1,opacity:cart.length?1:0.5}}>Hold (F9)</button>
            <button type="button" data-pt="pos-held" onClick={()=>setHeldOpen(true)} style={{...chip(false),flex:1}}>Held ({heldBillsList("sale").length}) (F10)</button>
            <button type="button" data-pt="pos-clear" disabled={cart.length===0&&!custSearch} onClick={()=>{ if(!posClr){ setPosClr(true); setTimeout(()=>setPosClr(false),2500); } else { setPosClr(false); resetForm(); } }}
              style={{...chip(posClr,"#dc2626"),flex:1,opacity:(cart.length||custSearch)?1:0.5}}>{posClr?"Sure?":"Clear"}</button>
          </div>
          <div style={{fontSize:11.5,color:"var(--as-text-3)",textAlign:"center"}}>F2 customer · F3 or / search · F4 discount · F8 save · F9 hold · F10 held bills</div>
        </div>
      </div>
    );
  })();
  const modern=opts.billLayout!=="classic";
  const itemWrap=(
            <div style={{position:"relative",marginBottom:modern?0:8}}>
              <input ref={itemSearchRef} value={itemSearch}
                onChange={e=>{setItemSearch(e.target.value);setItemDropOpen(true);setSelItem(null);setHi(0);}}
                onBlur={()=>setItemDropOpen(false)}
                onKeyDown={e=>{
                  if(opts.keyboardFlow && filteredItems.length>0 && (e.key==="ArrowDown"||e.key==="ArrowUp")){
                    e.preventDefault(); setItemDropOpen(true);
                    setHi(h=>Math.max(0,Math.min(filteredItems.length-1,h+(e.key==="ArrowDown"?1:-1)))); return;
                  }
                  if(e.key!=="Enter") return;
                  const t=itemSearch.trim(); if(!t) return;
                  e.preventDefault();
                  const hit=findItemByCode(getItems(),t);
                  if(hit){ addCore(hit,true); setItemDropOpen(false); }
                  else if(filteredItems.length===0){ setErrMsg(`No item found with code ${t}.`); setItemSearch(""); }
                  else if(opts.keyboardFlow){ pickItem(filteredItems[Math.min(hi,filteredItems.length-1)]); }
                }}
                placeholder="Search item…" style={inp({width:"100%"})}/>
              {itemDropOpen&&filteredItems.length>0&&(
                <div onMouseDown={e=>e.preventDefault()} style={{position:"absolute",top:34,left:0,right:0,background:"#fff",
                  border:`1px solid ${C.slate[200]}`,borderRadius:6,zIndex:500,
                  maxHeight:180,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,0.12)"}}>
                  {filteredItems.map((i,ix)=>(
                    <div key={i.id} onClick={()=>pickItem(i)}
                      style={{padding:"7px 10px",cursor:"pointer",fontSize:13,borderBottom:`1px solid ${C.slate[50]}`,
                        background:(opts.keyboardFlow&&ix===hi)?C.indigo[50]:undefined}}
                      onMouseEnter={e=>e.currentTarget.style.background=C.indigo[50]}
                      onMouseLeave={e=>e.currentTarget.style.background=""}>
                      <div style={{fontWeight:500,color:"var(--as-text)"}}>{i.name}</div>
                      <div style={{fontSize:12.5,color:"var(--as-text-3)"}}>Stock: {i.stock||0} {i.unit||""} · {cur}{fmtAmt(i.salePrice||0)}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
  );
  const qtyField=<input ref={qtyInputRef} defaultValue="" placeholder="0" type="number" min={1}
                  onKeyDown={e=>{ if(e.key==="Enter"&&opts.keyboardFlow){ e.preventDefault(); rateInputRef.current?.focus(); rateInputRef.current?.select(); return; } numOnly(e); }}
                  style={inp({width:"100%",textAlign:"right",border:`1px solid ${C.indigo[300]}`})}/>;
  const rateField=<input ref={rateInputRef} defaultValue="" placeholder="" type="number" min={0}
                  onKeyDown={e=>{ if(e.key==="Enter"&&opts.keyboardFlow){ e.preventDefault(); addToCart(); return; } numOnly(e); }}
                  onChange={()=>{if(priceErr)setPriceErr(false);}}
                  style={inp({width:"100%",textAlign:"right",
                    border:priceErr?`1.5px solid ${C.red[500]}`:`1px solid ${C.indigo[300]}`})}/>;
  const searchBlock=(
          <div style={{background:"#fff",border:"1px solid var(--as-border)",borderRadius:12,padding:12,boxShadow:"0 1px 2px rgba(16,24,40,.05)"}}>
            <div style={{fontSize:12.5,fontWeight:700,color:"#1769e0",marginBottom:8,
              textTransform:"uppercase",letterSpacing:"0.6px"}}>Search Stock</div>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Item</div>
            {itemWrap}
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:6,marginBottom:6}}>
              <div><div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Category</div>
                <input readOnly value={selItem?.category||""} style={ro({width:"100%"})}/></div>
              <div><div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>In Stock</div>
                <input readOnly value={selItem?(sellDmg?(selItem.dmgStock||0):selItem.stock):""} style={ro({width:"100%",textAlign:"right"})}/></div>
            </div>
            {selItem&&(selItem.dmgStock||0)>0&&(
              <label style={{display:"flex",alignItems:"center",gap:6,fontSize:13,color:"var(--as-text)",marginBottom:6,cursor:"pointer"}}>
                <input type="checkbox" checked={sellDmg} onChange={e=>setSellDmg(e.target.checked)}/>
                Damaged stock ({selItem.dmgStock})
              </label>
            )}
            <div style={{marginBottom:6}}>
              <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>{lvlLabel} Price</div>
              <input readOnly value={selItem?fmtAmt(priceFor(selItem)):""} style={ro({width:"100%",textAlign:"right"})}/>
            </div>
            {lastSold&&(
              <button type="button" title="Use this rate"
                onClick={()=>{ if(rateInputRef.current) rateInputRef.current.value=lastSold.rate; }}
                style={{width:"100%",marginBottom:6,padding:"5px 8px",borderRadius:6,border:`1px dashed ${C.indigo[300]}`,background:C.indigo[50],
                  color:C.indigo[700],fontSize:12.5,fontWeight:600,cursor:"pointer",textAlign:"left"}}>
                Last sold to this customer: {cur} {fmtAmt(lastSold.rate)}{lastSold.disc?` (-${lastSold.disc}%)`:""} · {lastSold.date} — use
              </button>)}
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:6,marginBottom:8}}>
              <div><div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Qty</div>
                {qtyField}</div>
              <div><div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Rate</div>
                {rateField}</div>
            </div>
            <button onClick={addToCart}
              style={{width:"100%",height:32,background:"#1769e0",color:"#fff",
                border:"none",borderRadius:6,fontSize:13,fontWeight:700,cursor:"pointer"}}>
              🛒 ADD TO CART
            </button>
          </div>
  );
  const custInfoBlock=(
          <div style={{background:"#fff",border:"1px solid var(--as-border)",borderRadius:12,padding:"8px 10px",boxShadow:"0 1px 2px rgba(16,24,40,.05)",flex:1}}>
            <div style={{fontSize:12.5,fontWeight:700,color:"#1769e0",marginBottom:modern?2:4,
              textTransform:"uppercase",letterSpacing:"0.6px"}}>Customer Info</div>
            {(
              <div style={{fontSize:modern?11.5:12.5}}>
                {[["First Visit",stats?stats.firstVisit:"—"],["Last Visit",stats?stats.lastVisit:"—"],
                  ["Total Invoices",stats?stats.totalInvoices:"—"],
                  ["Total Sales",stats?`${cur} ${fmtAmt(stats.totalSales)}`:"—"],
                  ["Credit Limit",stats&&stats.creditLimit>0?`${cur} ${fmtAmt(stats.creditLimit)}`:"—"],
                  ["Previous Balance",!stats?"—":stats.oldOutstanding<0
                    ?<span style={{color:C.red[600]}}>-{cur} {fmtAmt(Math.abs(stats.oldOutstanding))}</span>
                    :`${cur} ${fmtAmt(stats.oldOutstanding)}`],
                ].map(([k,v])=>(
                  <div key={k} style={{display:"flex",justifyContent:"space-between",
                    padding:modern?"1px 0":"2px 0",borderBottom:`1px solid ${C.slate[50]}`}}>
                    <span style={{color:"var(--as-text-2)"}}>{k}</span>
                    <span style={{fontWeight:500,color:"var(--as-text)",fontVariantNumeric:"tabular-nums"}}>{v}</span>
                  </div>
                ))}
                <div style={{display:"flex",justifyContent:"space-between",padding:modern?"2px 0 0":"3px 0",marginTop:1}}>
                  <span style={{fontWeight:600,color:"var(--as-text)"}}>New Balance</span>
                  <span style={{fontWeight:700,fontVariantNumeric:"tabular-nums",
                    color:!stats?C.slate[400]:stats.finalOutstanding<0?C.red[600]:stats.finalOutstanding===0?C.green[600]:C.slate[800]}}>
                    {!stats?"—":stats.finalOutstanding<0?`-${cur} ${fmtAmt(Math.abs(stats.finalOutstanding))}`:`${cur} ${fmtAmt(stats.finalOutstanding)}`}
                  </span>
                </div>
                {opts.creditLimitMode!=="off" && limitHit && (
                  <div style={{marginTop:3,padding:"4px 8px",borderRadius:6,fontSize:12,fontWeight:600,
                    background:opts.creditLimitMode==="block"?"#fef2f2":"#fffbeb",
                    border:`1px solid ${opts.creditLimitMode==="block"?"#fecaca":"#fde68a"}`,
                    color:opts.creditLimitMode==="block"?C.red[600]:C.amber[700]}}>
                    {opts.creditLimitMode==="block"?"Credit limit exceeded — this bill cannot be saved.":"Over credit limit by "+cur+" "+fmtAmt(stats.finalOutstanding-stats.creditLimit)+"."}
                  </div>)}
              </div>
            )}
          </div>
  );
  const custDetailsBlock=(
          <div style={{background:"#fff",border:"1px solid var(--as-border)",borderRadius:12,padding:"8px 12px",boxShadow:"0 1px 2px rgba(16,24,40,.05)"}}>
            <div style={{fontSize:12.5,fontWeight:700,color:"#1769e0",marginBottom:5,
              textTransform:"uppercase",letterSpacing:"0.6px"}}>Customer Details</div>
            <div style={{display:"grid",gridTemplateColumns:"2fr 1fr 2fr 1fr",gap:8}}>
              <div style={{position:"relative"}}>
                <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Customer Name</div>
                <input value={custSearch} onChange={e=>handleCustInput(e.target.value)}
                  onBlur={()=>setCustDropOpen(false)} maxLength={60}
                  style={inp({width:"100%",color:isNewCust?"#dc2626":C.slate[800],fontWeight:isNewCust?600:400})}/>
                {custDropOpen&&filteredCusts.length>0&&custSearch.length>0&&(
                  <div onMouseDown={e=>e.preventDefault()} style={{position:"absolute",top:52,left:0,right:0,background:"#fff",
                    border:`1px solid ${C.slate[200]}`,borderRadius:6,zIndex:500,
                    maxHeight:160,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,0.12)"}}>
                    {filteredCusts.map(c=>(
                      <div key={c.id} onClick={()=>pickCust(c)}
                        style={{padding:"7px 10px",cursor:"pointer",fontSize:13,borderBottom:`1px solid ${C.slate[50]}`}}
                        onMouseEnter={e=>e.currentTarget.style.background=C.indigo[50]}
                        onMouseLeave={e=>e.currentTarget.style.background=""}>
                        <div style={{fontWeight:500,color:"var(--as-text)"}}><PName p={c}/></div>
                        <div style={{fontSize:12.5,color:"var(--as-text-3)"}}>{c.phone}</div>
                      </div>
                    ))}
                  </div>
                )}
                {isNewCust&&<div style={{fontSize:12,color:"#dc2626",marginTop:2}}>⚠ New — will be created on submit</div>}
              </div>
              <div>
                <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Phone</div>
                <input key={"cph"+fk} defaultValue={custPhoneRef.current}
                  onChange={e=>{const v=sanitizePhone(e.target.value); custPhoneRef.current=v; if(e.target.value!==v)e.target.value=v;}}
                  onKeyDown={phoneOnly} maxLength={15}
                  style={inp({width:"100%"})}/>
              </div>
              <div>
                <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Address</div>
                <input key={"cad"+fk} defaultValue={custAddressRef.current}
                  onChange={e=>custAddressRef.current=e.target.value}
                  maxLength={80} style={inp({width:"100%",overflow:"hidden",textOverflow:"ellipsis"})}/>
              </div>
              <div>
                <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Area</div>
                <select value={custArea} onChange={e=>setCustArea(e.target.value)} style={inp({width:"100%"})}>
                  <option value="">—</option>
                  {areas.map(a=><option key={a.id} value={a.area}>{a.area}</option>)}
                </select>
              </div>
            </div>
          </div>
  );
  const cartBlock=(
          <div style={{background:"#fff",border:"1px solid var(--as-border)",borderRadius:12,overflow:"hidden",boxShadow:"0 1px 2px rgba(16,24,40,.05)"}}>
            <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
              <thead>
                <tr style={{background:"#F4F7FD"}}>
                  {[["#",false,false],["Item Name",false,false],["Stock",true,false],
                    ["CP",true,true],["Disc %",true,false],["Rate",true,false],
                    ["Qty",true,false],["Amount",true,false],["",false,false]].map(([h,right,red],i)=>(
                    <th key={i} style={{padding:"7px 10px",textAlign:right?"right":"left",
                      fontWeight:600,color:red?"#94a3b8":"#475569",fontSize:12.5,
                      borderBottom:"1px solid var(--as-border)",
                      textTransform:"uppercase",letterSpacing:"0.3px",whiteSpace:"nowrap"}}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {cart.length===0?(
                  <tr><td colSpan={9} style={{padding:"20px",textAlign:"center",color:"var(--as-text-3)",fontSize:13}}>
                    Search and add items from the left panel
                  </td></tr>
                ):cart.map((r,i)=>(
                  <tr key={r.rowId} style={{borderBottom:`1px solid ${C.slate[50]}`,background:i%2?"#FAFBFE":"#fff"}}>
                    <td style={{padding:"5px 10px",color:"var(--as-text-3)",fontSize:13}}>{i+1}</td>
                    <td style={{padding:"5px 10px",fontWeight:500,color:"var(--as-text)",
                      maxWidth:130,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{r.name}{r.dmg&&<span style={{marginLeft:6,fontSize:11.5,fontWeight:700,color:C.red[600]}}>DMG</span>}</td>
                    <td style={{padding:"5px 10px",textAlign:"right",color:"var(--as-text-2)"}}>{r.stock}</td>
                    <td style={{padding:"5px 10px",textAlign:"right",cursor:"pointer",userSelect:"none"}}
                      onMouseDown={()=>setCpVisible(p=>({...p,[r.rowId]:true}))}
                      onMouseUp={()=>setCpVisible(p=>({...p,[r.rowId]:false}))}
                      onMouseLeave={()=>setCpVisible(p=>({...p,[r.rowId]:false}))}>
                      {cpVisible[r.rowId]
                        ?<span style={{color:C.red[600],fontWeight:600}}>{cur} {fmtAmt(r.cp)}</span>
                        :<span style={{color:"var(--as-text-3)",letterSpacing:"3px"}}>••••••</span>}
                    </td>
                    <td style={{padding:"3px 5px",textAlign:"right"}}>
                      <input value={r.disc} type="number" min={0} max={100} onKeyDown={numOnly}
                        onChange={e=>updateRow(r.rowId,"disc",e.target.value)}
                        style={{width:46,height:24,border:`1px solid ${C.slate[200]}`,
                          borderRadius:6,padding:"0 4px",fontSize:13,textAlign:"right"}}/>
                    </td>
                    <td style={{padding:"3px 5px",textAlign:"right"}}>
                      <input value={r.rate} type="number" min={0} onKeyDown={numOnly}
                        onChange={e=>updateRow(r.rowId,"rate",e.target.value)}
                        title={(r.rate && r.rate>=1 && r.rate<r.cp) ? `Selling below cost price (${fmtAmt(r.cp)}) — this item is at a loss` : undefined}
                        style={{width:65,height:24,
                          border:(!r.rate||r.rate<1)?`1.5px solid ${C.red[500]}`:`1px solid ${C.indigo[200]}`,
                          background:(r.rate && r.rate>=1 && r.rate<r.cp) ? "#FEE2E2" : "#fff",
                          borderRadius:6,padding:"0 4px",fontSize:13,textAlign:"right"}}/>
                    </td>
                    <td style={{padding:"3px 5px",textAlign:"right"}}>
                      <input value={r.qty} type="number" min={1} max={r.stock} onKeyDown={numOnly}
                        onChange={e=>updateRow(r.rowId,"qty",e.target.value)}
                        style={{width:50,height:24,border:`1px solid ${C.indigo[200]}`,
                          borderRadius:6,padding:"0 4px",fontSize:13,textAlign:"right"}}/>
                    </td>
                    <td style={{padding:"5px 10px",textAlign:"right",fontWeight:600,
                      color:"var(--as-text)",fontVariantNumeric:"tabular-nums"}}>{fmtAmt(r.amount)}</td>
                    <td style={{padding:"5px 8px"}}>
                      <button onClick={()=>setCart(cart.filter(c=>c.rowId!==r.rowId))}
                        style={{width:20,height:20,borderRadius:4,border:"none",
                          background:"#fef2f2",color:C.red[500],cursor:"pointer",fontSize:13}}>✕</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {/* Comments */}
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
                  Total Pcs: {cart.reduce((s,r)=>s+(r.qty||0),0)}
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
  const summaryBlock=(
          <div style={{background:"#fff",border:"1px solid var(--as-border)",borderRadius:12,padding:modern?"8px 12px":"12px 14px",boxShadow:"0 1px 2px rgba(16,24,40,.05)"}}>
            <div style={{fontSize:12.5,fontWeight:700,color:"#1769e0",marginBottom:modern?3:10,
              textTransform:"uppercase",letterSpacing:"0.6px"}}>Bill & Payment Summary</div>
            <div style={{display:"grid",gridTemplateColumns:modern?"minmax(0,1fr)":"1fr 1fr 1fr",gap:modern?3:14}}>

              {/* LEFT */}
              <div>
                <div style={{display:"flex",justifyContent:"space-between",marginBottom:modern?2:5}}>
                  <span style={{fontSize:13,color:"var(--as-text-2)"}}>Sub Total:</span>
                  <span style={{fontSize:13,fontWeight:600,fontVariantNumeric:"tabular-nums"}}>{cur} {fmtAmt(subTotal)}</span>
                </div>
                <div style={{display:"flex",alignItems:"center",gap:6,marginBottom:modern?4:8}}>
                  <span style={{fontSize:13,color:"var(--as-text-2)"}}>Disc:</span>
                  <div style={{display:"flex",border:`1px solid ${C.slate[200]}`,borderRadius:6,overflow:"hidden"}}>
                    {[["pct","%"],["rs","Rs"]].map(([v,l])=>(
                      <button key={v} onClick={()=>setDiscType(v)}
                        style={{height:22,padding:"0 7px",border:"none",cursor:"pointer",
                          fontSize:12.5,fontWeight:600,
                          background:discType===v?"#1769e0":"#fff",
                          color:discType===v?"#fff":C.slate[500]}}>{l}</button>
                    ))}
                  </div>
                  <input value={discVal} type="number" min={0} onKeyDown={numOnly}
                    onChange={e=>setDiscVal(e.target.value)}
                    style={{width:50,height:24,border:`1px solid ${C.slate[200]}`,
                      borderRadius:6,padding:"0 5px",fontSize:13,textAlign:"right"}}/>
                </div>
                {opts.extraCharges&&(
                  <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:6,marginBottom:modern?4:8}}>
                    <span style={{fontSize:13,color:"var(--as-text-2)"}}>Delivery / Extra:</span>
                    <input value={extraAmt} type="number" min={0} placeholder="0" onKeyDown={numOnly} onChange={e=>setExtraAmt(e.target.value)}
                      style={{width:90,height:24,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 5px",fontSize:13,textAlign:"right"}}/>
                  </div>)}
                <div style={{display:"flex",justifyContent:"space-between",
                  padding:modern?"3px 0 2px":"6px 0",borderTop:`1px solid ${C.slate[100]}`}}>
                  <span style={{fontSize:modern?16:15,fontWeight:700,color:"var(--as-text)"}}>Net Total:</span>
                  <span style={{fontSize:modern?19:15,fontWeight:800,color:"#1769e0",fontVariantNumeric:"tabular-nums"}}>
                    {cur} {fmtAmt(netTotal)}
                  </span>
                </div>
              </div>

              {/* MIDDLE */}
              <PayFields cashAmt={cashAmt} setCashAmt={setCashAmt} onPaid={handlePaid} splits={bankSplits} setSplits={setBankSplits}
                banks={allBanks} netTotal={netTotal} cur={cur} kind="in" h={modern?25:30} tight={modern}/>

              {/* RIGHT — Net Paid auto + Remaining */}
              <div>
                <div style={{marginBottom:modern?4:8}}>
                  <div style={{fontSize:12,color:"var(--as-text-2)",marginBottom:2}}>Net Paid Amount</div>
                  <input readOnly value={fmtAmt(netPaid)}
                    style={{width:"100%",height:modern?26:30,border:`1px solid ${C.slate[200]}`,
                      borderRadius:6,padding:"0 8px",fontSize:14,textAlign:"right",
                      fontWeight:700,background:C.slate[50],color:"var(--as-text)"}}/>
                </div>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:modern?2:6,gap:8}}>
                  <span style={{fontSize:13,fontWeight:600,color:"var(--as-text-2)"}}>Balance Due:</span>
                  <span style={{fontSize:14,fontWeight:700,fontVariantNumeric:"tabular-nums",
                    color:remaining>0?C.red[600]:remaining<0?"#7c3aed":C.green[600]}}>
                    {remaining<0?`-${cur} ${fmtAmt(Math.abs(remaining))}`:`${cur} ${fmtAmt(Math.abs(remaining))}`}
                  </span>
                </div>
                {remaining<0&&(
                  <label style={{display:"flex",alignItems:"center",gap:5,fontSize:13,
                    cursor:"pointer",color:"var(--as-text-2)"}}>
                    <input type="checkbox" checked={returnCash}
                      onChange={e=>setReturnCash(e.target.checked)}
                      style={{width:12,height:12}}/>
                    Return Cash · {cur} {fmtAmt(Math.abs(remaining))}
                  </label>
                )}
                {opts.dueDate && remaining>0 && <DueDateBox value={dueDate} onChange={setDueDate}/>}
              </div>
            </div>

            <PrintToggle on={printSize==="a4"} onToggle={()=>setPrintSize(printSize==="a4"?"none":"a4")} accent="#1769e0" modern={modern} extra={<SoaDate value={soaDate} onChange={setSoaDate}/>}/>
          </div>
  );
  const submitBlock=(
          <button onClick={submitBill} disabled={cart.length===0}
            style={{width:"100%",height:modern?42:40,
              background:cart.length===0?C.slate[300]:"#1769e0",
              color:"#fff",border:"none",borderRadius:8,fontSize:14,fontWeight:700,
              cursor:cart.length===0?"not-allowed":"pointer",letterSpacing:"0.5px",
              boxShadow:"none"}}>
            {saving?"Saving...":"SUBMIT BILL"}
          </button>
  );
  const inputRO={width:"100%",height:30,border:"1px solid var(--as-border)",borderRadius:6,padding:"0 8px",fontSize:13,textAlign:"right",background:C.slate[50],color:"var(--as-text)"};
  const mLbl={fontSize:12,color:"var(--as-text-2)",marginBottom:2};
  const modernSearch=(
    <div style={{background:"#fff",border:"1px solid var(--as-border)",borderRadius:12,padding:"8px 10px",boxShadow:"0 1px 2px rgba(16,24,40,.05)"}}>
      <div style={{display:"grid",gridTemplateColumns:"minmax(180px,3fr) 76px 100px 80px 100px auto",gap:8,alignItems:"end"}}>
        <div><div style={mLbl}>Search item (name / code / barcode)</div>{itemWrap}</div>
        <div><div style={mLbl}>In Stock</div><input readOnly value={selItem?(sellDmg?(selItem.dmgStock||0):selItem.stock):""} style={inputRO}/></div>
        <div><div style={mLbl}>{lvlLabel} Price</div><input readOnly value={selItem?fmtAmt(priceFor(selItem)):""} style={inputRO}/></div>
        <div><div style={mLbl}>Qty</div>{qtyField}</div>
        <div><div style={mLbl}>Rate</div>{rateField}</div>
        <button onClick={addToCart} style={{height:32,padding:"0 16px",background:"#1769e0",color:"#fff",border:"none",borderRadius:6,fontSize:13,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap"}}>+ Add</button>
      </div>
            {selItem&&(selItem.dmgStock||0)>0&&(
              <label style={{display:"flex",alignItems:"center",gap:6,fontSize:13,color:"var(--as-text)",marginBottom:6,cursor:"pointer"}}>
                <input type="checkbox" checked={sellDmg} onChange={e=>setSellDmg(e.target.checked)}/>
                Damaged stock ({selItem.dmgStock})
              </label>
            )}
            {lastSold&&(
              <button type="button" title="Use this rate"
                onClick={()=>{ if(rateInputRef.current) rateInputRef.current.value=lastSold.rate; }}
                style={{width:"100%",marginBottom:6,padding:"5px 8px",borderRadius:6,border:`1px dashed ${C.indigo[300]}`,background:C.indigo[50],
                  color:C.indigo[700],fontSize:12.5,fontWeight:600,cursor:"pointer",textAlign:"left"}}>
                Last sold to this customer: {cur} {fmtAmt(lastSold.rate)}{lastSold.disc?` (-${lastSold.disc}%)`:""} · {lastSold.date} — use
              </button>)}
    </div>
  );
  return(
    <div className="mod" style={{overflow:"auto"}}>
      {/* Header */}
      <div style={{position:"relative",textAlign:"center",marginBottom:10,padding:"7px 14px",borderRadius:8,
        background:"#1769e0",color:"#fff",fontSize:14,fontWeight:700,letterSpacing:"1.5px"}}>
        {isPos?"QUICK POS · SALE":"SALE BILL"}
        {opts.holdDraft&&(
          <div style={{position:"absolute",right:8,top:"50%",transform:"translateY(-50%)",display:"flex",gap:6,alignItems:"center",letterSpacing:0}}>
            {<>
            <button type="button" disabled={cart.length===0} onClick={holdNow} style={hbStyle(cart.length===0)}>Hold Bill</button>
            <button type="button" onClick={()=>setHeldOpen(true)} style={hbStyle(false)}>Held Bills ({heldBillsList("sale").length})</button></>}
          </div>)}
      </div>

      {/* Error banner */}
      <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>
      <Msg text={okMsg} k={okTick} type="success" onClear={()=>setOkMsg("")}/>
      {recov&&(
        <div style={{background:"#fffbeb",border:"1px solid #fde68a",borderRadius:6,padding:"8px 12px",marginBottom:10,display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}>
          <span style={{fontSize:13,color:C.amber[700],fontWeight:500,flex:1}}>
            An unsaved bill was found ({(recov.state.cart||[]).length} item{(recov.state.cart||[]).length!==1?"s":""}, {new Date(recov.savedAt).toLocaleString()}).
          </span>
          <Btn size="xs" onClick={()=>{ const r=applySale(recov.state); setRecov(null); setOkMsg(loadNote("Unsaved bill restored.",r)); }}>Restore</Btn>
          <Btn size="xs" variant="ghost" onClick={()=>{ autoDraftClear("sale"); setRecov(null); }}>Discard</Btn>
        </div>)}
      {heldOpen&&<HeldBillsModal kind="sale" onResume={resumeHeld} onClose={()=>setHeldOpen(false)} onChanged={()=>setHeldTick(t=>t+1)}/>}

      {isPos?posBody:modern?(
        <div style={{display:"grid",gridTemplateColumns:"minmax(0,7fr) minmax(0,3fr)",gap:"8px 10px",alignItems:"start",maxWidth:1500,margin:"0 auto"}}>
          <div style={{gridColumn:1,gridRow:1,minWidth:0}}>{custDetailsBlock}</div>
          <div style={{gridColumn:1,gridRow:2,minWidth:0}}>{modernSearch}</div>
          <div style={{gridColumn:2,gridRow:"1 / span 2",display:"flex",alignSelf:"stretch",minWidth:0}}>{custInfoBlock}</div>
          <div style={{gridColumn:1,gridRow:3,display:"flex",flexDirection:"column",gap:8,minWidth:0}}>
            {cartBlock}
            {submitBlock}
          </div>
          <div style={{gridColumn:2,gridRow:3,position:"sticky",top:6,minWidth:0}}>{summaryBlock}</div>
        </div>
      ):(
      <div style={{display:"grid",gridTemplateColumns:"230px 1fr",gap:10}}>
        <div style={{display:"flex",flexDirection:"column",gap:8}}>
          {searchBlock}
          {custInfoBlock}
        </div>
        <div style={{display:"flex",flexDirection:"column",gap:8}}>
          {custDetailsBlock}
          {cartBlock}
          {summaryBlock}
          {submitBlock}
        </div>
      </div>
      )}
    </div>
  );
}
