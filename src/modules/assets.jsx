// AryanaSoft: module "assets" (auto-split from the original single file; code unchanged)

import { useEffect, useRef, useState } from "react";
import { cancelDayMsg, payBlockMsg } from "./customer-payment.jsx";
import { bankEntry, cashbookEntry, genId, todayS } from "./dates-entries.jsx";
import { DB, cancelExpenseCore, dbTxn } from "./db.jsx";
import { CancelEntryModal, ExpAssetPanel, expCheck, expExtraRow, expLogAdd, expOpts, nextExpNo } from "./expenses.jsx";
import { DateTimeCell, fmtAmt, fmtDateTime, wrapText } from "./format-utils.jsx";
import { C } from "./layout.jsx";
import { CUR_ID, actionLevel } from "./permissions.jsx";
import { RowActionsMenu, useBackState } from "./shell-widgets.jsx";
import { Msg, useMsg } from "./toast.jsx";
import { AmountInWords, Empty } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// ASSETS MODULE
// ══════════════════════════════════════════════════════════════
export function AssetsModule() {
  const [tab, setTab] = useBackState("assets"); // "assets" | "list" | "categories"
  const [editReq,setEditReq]=useState(null);
  const [saleReq,setSaleReq]=useState(null);

  const tabSt = active => ({
    padding:"8px 20px", border:"none", cursor:"pointer",
    fontSize:14, fontWeight:600, borderRadius:"8px 8px 0 0",
    background: active ? "#b45309" : "transparent",
    color: active ? "#fff" : C.slate[500],
    transition:"all 0.2s",
  });

  return(
    <div className="mod">
      <div style={{display:"flex",gap:4,borderBottom:`2px solid ${C.slate[200]}`,marginBottom:16}}>
        <button style={tabSt(tab==="assets")}     onClick={()=>setTab("assets")}>Assets</button>
        <button style={tabSt(tab==="list")}       onClick={()=>setTab("list")}>Assets History</button>
        <button style={tabSt(tab==="categories")} onClick={()=>setTab("categories")}>Assets Categories</button>
      </div>

      {tab==="assets"     && <AssetsTab editReq={editReq} onEditDone={()=>setEditReq(null)} saleReq={saleReq} onSaleDone={()=>setSaleReq(null)}/>}
      {tab==="list"       && <ExpAssetPanel kind="asset" cur={DB.getObj("company").currency ?? "Rs."} accent="#b45309" onEdit={r=>{setEditReq(r);setTab("assets");}} onSaleOut={r=>{setSaleReq(r);setTab("assets");}}/>}
      {tab==="categories" && <AssetsCategoriesTab/>}
    </div>
  );
}


// ── Assets Tab (main entries + sale out) ──────────────────────
function AssetsTab({editReq,onEditDone,saleReq,onSaleDone}) {
  const cur      = DB.getObj("company").currency ?? "Rs.";
  const allBanks = DB.get("banks")||[];
  const categories = DB.get("asset_categories")||[];
  const [title,    setTitle]    = useState("");
  const [note,     setNote]     = useState("");
  const [method,   setMethod]   = useState("cash");
  const [bankId,   setBankId]   = useState(allBanks[0]?.id||"");
  const [amount,   setAmount]   = useState("");
  const [errMsg,setErrMsg,errTick]=useMsg();
  const [editId,   setEditId]   = useState(null);
  const [list,     setList]     = useState(()=>DB.get("assets")||[]);
  const [vendor,setVendor]=useState("");
  const [refText,setRefText]=useState("");
  const busyRef=useRef(false);
  const po=expOpts();
  const chk=expCheck({kind:"asset",method,bankId,amt:parseFloat(amount)||0,title,vendor,po,editId});
  const [cancelFor,setCancelFor]=useState(null);
  const [saleOutAsset, setSaleOutAsset] = useState(null);

  const reload = ()=>setList([...DB.get("assets")||[]]);

  const resetForm = ()=>{
    setTitle(""); setNote(""); setMethod("cash");
    setBankId(allBanks[0]?.id||""); setAmount(""); setErrMsg(""); setEditId(null); setVendor(""); setRefText("");
  };

  // all-or-nothing: if anything fails half-way, every change made by this save is rolled back
  const addAsset = ()=>{ try{ dbTxn(()=>addAssetRaw()); }catch(err){ setErrMsg("Could not save — nothing was changed. "+(err&&err.message||err)); } };
  const addAssetRaw = ()=>{
    const amt = parseFloat(amount)||0;
    if(!title.trim()){setErrMsg("Please select a category (add one from the Categories tab).");return;}
    if(amt<=0){setErrMsg("Enter a valid amount.");return;}
    if(method==="bank"&&!bankId){setErrMsg("Please select a bank.");return;}
    if(!editId){ const bm=payBlockMsg(chk,po); if(bm){setErrMsg(bm);return;} }
    if(busyRef.current) return;
    busyRef.current=true; setTimeout(()=>{ busyRef.current=false; },700);

    const today = todayS();
    const detail = title.trim();

    if(editId){
      const all = DB.get("assets")||[];
      const idx = all.findIndex(a=>a.id===editId);
      if(idx===-1){setErrMsg("Asset not found.");return;}
      const old = all[idx];
      if(old.status==="sold"){setErrMsg("A sold asset cannot be edited.");return;}

      const ref = `asset-${editId}`;
      const origDate = old.date || today; // preserve the asset's original purchase date — editing must not shift it
      const origCreatedAt = old.createdAt || new Date().toISOString(); // preserve original time too
      const allCash=DB.get("cashbook")||[];
      const cashKept=allCash.filter(e=>e.ref!==ref);
      const allBankTx=DB.get("bank_transactions")||[];
      const oldBankE=allBankTx.filter(e=>e.ref===ref);
      const bankKept=allBankTx.filter(e=>e.ref!==ref);
      const banksDB=DB.get("banks")||[];
      oldBankE.forEach(e=>{
        const bi=banksDB.findIndex(b=>b.id===e.bankId);
        if(bi!==-1) banksDB[bi].balance=(banksDB[bi].balance||0)+e.amount;
      });

      if(method==="cash"){
        cashKept.push({id:genId(),type:"out",amount:amt,ref,date:origDate,
          transaction:"Asset Purchase",detail,note,createdAt:origCreatedAt});
        DB.set("cashbook",cashKept);
        DB.set("bank_transactions",bankKept);
        DB.set("banks",banksDB);
      } else {
        bankKept.push({id:genId(),bankId,type:"out",amount:amt,ref,date:origDate,
          transaction:"Asset Purchase",detail,note,createdAt:origCreatedAt});
        const bi=banksDB.findIndex(b=>b.id===bankId);
        if(bi!==-1) banksDB[bi].balance=(banksDB[bi].balance||0)-amt;
        DB.set("cashbook",cashKept);
        DB.set("bank_transactions",bankKept);
        DB.set("banks",banksDB);
      }

      all[idx]={...old,title:title.trim(),note:note.trim(),method,
        bankId:method==="bank"?bankId:null,
        bankName:method==="bank"?(allBanks.find(b=>b.id===bankId)?.name||""):null,
        amount:amt,vendor:vendor.trim(),refText:refText.trim(),updatedAt:new Date().toISOString(),
        editLog:expLogAdd(old,{title:title.trim(),note:note.trim(),method,amount:amt,vendor:vendor.trim(),refText:refText.trim()})};
      DB.set("assets",all);
    } else {
      const id = genId();
      const ref = `asset-${id}`;
      const record = {
        id, title:title.trim(), note:note.trim(), method,
        bankId: method==="bank"?bankId:null,
        bankName: method==="bank"?(allBanks.find(b=>b.id===bankId)?.name||""):null,
        amount:amt, status:"active",
        date:today, createdAt:new Date().toISOString(),
        no:nextExpNo("asset"), vendor:vendor.trim(), refText:refText.trim(),
      };
      const all=DB.get("assets")||[]; all.push(record); DB.set("assets",all);

      if(method==="cash"){
        cashbookEntry({type:"out",amount:amt,ref,date:today,
          transaction:"Asset Purchase",detail,note});
      } else {
        bankEntry({bankId,type:"out",amount:amt,ref,date:today,
          transaction:"Asset Purchase",detail,note});
      }
    }

    resetForm();
    reload();
  };

  const startEdit = (a)=>{
    setEditId(a.id); setTitle(a.title); setNote(a.note||"");
    setMethod(a.method); setBankId(a.bankId||allBanks[0]?.id||"");
    setAmount(String(a.amount)); setErrMsg(""); setVendor(a.vendor||""); setRefText(a.refText||"");
  };
  useEffect(()=>{ if(editReq){ startEdit(editReq); onEditDone&&onEditDone(); } },[editReq]);
  useEffect(()=>{ if(saleReq){ setSaleOutAsset(saleReq); onSaleDone&&onSaleDone(); } },[saleReq]);

  const activeList = list.filter(a=>a.status!=="sold");
  const sorted = [...activeList].sort((a,b)=>(b.createdAt||b.date).localeCompare(a.createdAt||a.date));
  const total = activeList.reduce((s,a)=>s+(a.amount||0),0);

  const fld=(x={})=>({height:34,border:`1px solid ${C.slate[200]}`,borderRadius:6,
    padding:"0 10px",fontSize:13,color:"var(--as-text)",background:"#fff",...x});

  if(saleOutAsset){
    return <AssetSaleOutForm asset={saleOutAsset} cur={cur} allBanks={allBanks}
      onClose={()=>setSaleOutAsset(null)}
      onSaved={()=>{setSaleOutAsset(null);reload();}}/>;
  }

  return(
    <div>
      {/* Add Form */}
      <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,
        padding:"14px 16px",marginBottom:16}}>
        <div style={{fontSize:14,fontWeight:700,color:"var(--as-text)",marginBottom:12}}>
          {editId?"Edit Asset":"Add Asset"}
        </div>
        <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>
        <div style={{display:"grid",gridTemplateColumns:method==="bank"?"1.5fr 1.5fr 1fr 1fr 1fr auto":"1.5fr 1.5fr 1fr 1fr auto",gap:8,alignItems:"end"}}>
          <div>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Title (Category)</div>
            {categories.length===0 ? (
              <div style={{...fld({width:"100%"}),display:"flex",alignItems:"center",color:C.amber[600],fontSize:13}}>
                No categories — add one first
              </div>
            ) : (
              <select value={title} onChange={e=>setTitle(e.target.value)} style={fld({width:"100%"})}>
                <option value="">— Select Category —</option>
                {categories.map(c=><option key={c.id} value={c.title}>{c.title}</option>)}
              </select>
            )}
          </div>
          <div>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Note</div>
            <input value={note} onChange={e=>setNote(e.target.value)}
              placeholder="Optional note" style={fld({width:"100%"})}/>
          </div>
          <div>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Payment Method</div>
            <select value={method} onChange={e=>setMethod(e.target.value)} style={fld({width:"100%"})}>
              <option value="cash">Cash</option>
              <option value="bank">Bank</option>
            </select>
          </div>
          {method==="bank"&&(
            <div>
              <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Select Bank</div>
              <select value={bankId} onChange={e=>setBankId(e.target.value)} style={fld({width:"100%"})}>
                <option value="">— Select —</option>
                {allBanks.filter(b=>b.status!=="inactive").map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
          )}
          <div>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Amount</div>
            <input type="number" min={0} value={amount} onChange={e=>setAmount(e.target.value)}
              placeholder="0.00" style={fld({width:"100%"})}/>
            <AmountInWords amount={amount} cur={cur}/>
          </div>
          <button onClick={addAsset}
            style={{height:34,padding:"0 18px",background:"#b45309",color:"#fff",
              border:"none",borderRadius:6,fontSize:13,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap"}}>
            {editId?"Update":"+ Add"}
          </button>
        </div>
        {expExtraRow({po,kind:"asset",vendor,setVendor,refText,setRefText,chk,editId,categories,setTitle,fld})}
        {editId&&(
          <div style={{marginTop:8}}>
            <button onClick={resetForm}
              style={{fontSize:13,color:"var(--as-text-2)",background:"transparent",border:"none",
                cursor:"pointer",textDecoration:"underline"}}>Cancel Edit</button>
          </div>
        )}
      </div>

      {cancelFor&&<CancelEntryModal title={`Cancel Asset ${cancelFor.no||""}`} confirmLabel="Cancel Asset"
        desc={<>This reverses the {cancelFor.method==="bank"?"bank":"cash"} entry of <b>{cur} {fmtAmt(cancelFor.amount)}</b>. The asset stays in Assets History as <b>Cancelled</b> with your reason.</>}
        onClose={()=>setCancelFor(null)} onSubmit={rs=>cancelExpenseCore("asset",cancelFor.id,rs)} onDone={()=>{setCancelFor(null);reload();}}/>}

      {/* List */}
      {sorted.length===0
        ? <Empty msg="No active assets. Check Assets History for sold assets too."/>
        : <div style={{border:`1px solid ${C.slate[200]}`,borderRadius:8,overflow:"hidden",
            boxShadow:"0 1px 2px rgba(0,0,0,0.04)"}}>
          <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
            <thead>
              <tr style={{background:C.slate[50]}}>
                {["#","Date & Time","Title","Note","Payment Method","Amount","Status","Action"].map((h,i)=>(
                  <th key={h} style={{padding:"10px 12px",textAlign:i===5?"right":i===7?"right":"left",
                    fontWeight:600,color:"var(--as-text-2)",fontSize:13,
                    borderBottom:`1px solid ${C.slate[200]}`}}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sorted.map((a,i)=>(
                <tr key={a.id} style={{borderBottom:`1px solid ${C.slate[50]}`,
                  background:a.status==="sold"?"#F3F4F6":(i%2===0?"#fff":"#F9FAFB"),opacity:a.status==="sold"?0.7:1}}>
                  <td style={{padding:"10px 12px",color:"var(--as-text-3)",fontSize:13,fontFamily:"'Inter',system-ui,sans-serif"}}>{i+1}</td>
                  <td style={{padding:"10px 12px",color:"var(--as-text-2)",fontFamily:"'Inter',system-ui,sans-serif",whiteSpace:"nowrap"}}>
                    {<DateTimeCell date={a.date} createdAt={a.createdAt}/>}
                  </td>
                  <td style={{padding:"10px 12px",fontWeight:600,color:"var(--as-text)"}}>{a.title}</td>
                  <td style={{padding:"10px 12px",fontSize:13,color:"var(--as-text-2)",fontFamily:"'Inter',system-ui,sans-serif",
                    whiteSpace:"pre-wrap",lineHeight:1.45,maxWidth:300}}>
                    {a.note ? wrapText(a.note,[40,40,40]).join("\n") : "—"}
                  </td>
                  <td style={{padding:"10px 12px",color:"var(--as-text-2)"}}>
                    {a.method==="bank"?(a.bankName||"Bank"):"Cash"}
                  </td>
                  <td style={{padding:"10px 12px",textAlign:"right",fontWeight:700,fontFamily:"'Inter',system-ui,sans-serif",color:"#b45309"}}>
                    {cur} {fmtAmt(a.amount)}
                  </td>
                  <td style={{padding:"10px 12px"}}>
                    {a.status==="sold"
                      ?<span style={{background:"#f0fdf4",color:C.green[600],borderRadius:4,padding:"2px 8px",fontSize:12.5,fontWeight:600}}>Sold</span>
                      :<span style={{background:"#fffbeb",color:"#b45309",borderRadius:4,padding:"2px 8px",fontSize:12.5,fontWeight:600}}>Active</span>}
                  </td>
                  <td style={{padding:"5px 12px",textAlign:"right",position:"relative"}}>
                    {a.status==="sold" ? (
                      <span style={{fontSize:12,color:"var(--as-text-3)",fontStyle:"italic"}}>Sold — locked</span>
                    ) : (
                      <RowActionsMenu entryDate={a.date} actions={[
                        {label:"Edit", onClick:()=>startEdit(a), bg:C.indigo[50], color:C.indigo[600]},
                        {label:"Sale Out", onClick:()=>setSaleOutAsset(a), bg:"#fffbeb", color:"#b45309"},
                        ...((po.cancel&&!cancelDayMsg(a.date))?[{label:"Cancel", onClick:()=>setCancelFor(a), bg:"#fef2f2", color:C.red[600]}]:[]),
                      ]}/>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr style={{background:"#fffbeb",borderTop:`2px solid #fde68a`}}>
                <td colSpan={5} style={{padding:"10px 12px",fontSize:13,fontWeight:700,color:"var(--as-text)"}}>
                  Total Active Assets
                </td>
                <td style={{padding:"10px 12px",textAlign:"right",fontSize:14,fontWeight:700,
                  fontFamily:"'Inter',system-ui,sans-serif",color:"#b45309"}}>
                  {cur} {fmtAmt(total)}
                </td>
                <td colSpan={2}></td>
              </tr>
            </tfoot>
          </table>
        </div>
      }
    </div>
  );
}


// ── Asset Sale Out Form ────────────────────────────────────────
function AssetSaleOutForm({asset, cur, allBanks, onClose, onSaved}) {
  const [salePrice, setSalePrice] = useState("");
  const [method,    setMethod]    = useState("cash");
  const [bankId,    setBankId]    = useState(allBanks[0]?.id||"");
  const [note,      setNote]      = useState("");
  const [buyer,     setBuyer]     = useState("");
  const busyRef=useRef(false);
  const po=expOpts();
  const [errMsg,setErrMsg,errTick]=useMsg();

  const fld=(x={})=>({height:34,border:`1px solid ${C.slate[200]}`,borderRadius:6,
    padding:"0 10px",fontSize:13,color:"var(--as-text)",background:"#fff",width:"100%",...x});

  const submitSale = ()=>{
    const price = parseFloat(salePrice)||0;
    if(price<=0){setErrMsg("Enter a valid sale price.");return;}
    if(method==="bank"&&!bankId){setErrMsg("Please select a bank.");return;}
    if(busyRef.current) return;
    busyRef.current=true; setTimeout(()=>{ busyRef.current=false; },700);

    const today = todayS();
    const ref = `asset-saleout-${asset.id}`;
    const detail = `Sale Out — ${asset.title}`;

    if(method==="cash"){
      cashbookEntry({type:"in",amount:price,ref,date:today,
        transaction:"Asset Sale Out",detail,note:note.trim()});
    } else {
      bankEntry({bankId,type:"in",amount:price,ref,date:today,
        transaction:"Asset Sale Out",detail,note:note.trim()});
    }

    const gainLoss = price - (asset.amount||0);

    const all = DB.get("assets")||[];
    const idx = all.findIndex(a=>a.id===asset.id);
    if(idx!==-1){
      all[idx] = {...all[idx], status:"sold",
        saleOut:{price, method, bankId:method==="bank"?bankId:null,
          bankName:method==="bank"?(allBanks.find(b=>b.id===bankId)?.name||""):null,
          note:note.trim(), gainLoss, date:today,
          ...(buyer.trim()?{buyer:buyer.trim()}:{}), createdAt:new Date().toISOString()}};
      DB.set("assets", all);
    }
    onSaved();
  };

  return(
    <div style={{maxWidth:480,margin:"0 auto"}}>
      <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"16px 18px"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14}}>
          <div style={{fontSize:14,fontWeight:700,color:"var(--as-text)"}}>Sale Out Asset</div>
          <button onClick={onClose} style={{border:"none",background:"transparent",cursor:"pointer",
            fontSize:14,color:"var(--as-text-3)"}}>✕</button>
        </div>

        <div style={{background:C.slate[50],borderRadius:8,padding:"10px 12px",marginBottom:14}}>
          <div style={{fontSize:12,color:"var(--as-text-3)",marginBottom:2}}>Asset</div>
          <div style={{fontSize:14,fontWeight:700,color:"var(--as-text)"}}>{asset.title}</div>
          <div style={{fontSize:13,color:"var(--as-text-2)",marginTop:3}}>
            Purchased for {cur} {fmtAmt(asset.amount)} on {fmtDateTime(asset.date,asset.createdAt)}
          </div>
        </div>

        <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>

        <div style={{marginBottom:10}}>
          <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Sale Price</div>
          <input type="number" min={0} value={salePrice} onChange={e=>setSalePrice(e.target.value)}
            placeholder="0.00" style={fld()}/>
        </div>

        <div style={{marginBottom:10}}>
          <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Payment Method</div>
          <select value={method} onChange={e=>setMethod(e.target.value)} style={fld()}>
            <option value="cash">Cash</option>
            <option value="bank">Bank</option>
          </select>
        </div>

        {method==="bank"&&(
          <div style={{marginBottom:10}}>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Select Bank</div>
            <select value={bankId} onChange={e=>setBankId(e.target.value)} style={fld()}>
              <option value="">— Select —</option>
              {allBanks.filter(b=>b.status!=="inactive").map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </div>
        )}

        {po.vendor&&(
          <div style={{marginBottom:10}}>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Buyer (optional)</div>
            <input data-pt="buyer" value={buyer} onChange={e=>setBuyer(e.target.value)} maxLength={60} placeholder="Name of the buyer" style={fld()}/>
          </div>
        )}

        <div style={{marginBottom:14}}>
          <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>Note</div>
          <input value={note} onChange={e=>setNote(e.target.value)}
            placeholder="Optional note" style={fld()}/>
        </div>

        {salePrice && (
          <div style={{background:(parseFloat(salePrice)-asset.amount)>=0?"#f0fdf4":"#fef2f2",
            borderRadius:6,padding:"8px 12px",marginBottom:14,
            display:"flex",justifyContent:"space-between"}}>
            <span style={{fontSize:13,color:"var(--as-text-2)"}}>
              {(parseFloat(salePrice)-asset.amount)>=0?"Gain":"Loss"}
            </span>
            <span style={{fontSize:14,fontWeight:700,
              color:(parseFloat(salePrice)-asset.amount)>=0?C.green[600]:C.red[600]}}>
              {cur} {fmtAmt(Math.abs(parseFloat(salePrice)-asset.amount))}
            </span>
          </div>
        )}

        <button data-pt="confirm-sale" onClick={submitSale}
          style={{width:"100%",height:38,borderRadius:6,border:"none",cursor:"pointer",
            background:"#b45309",color:"#fff",fontSize:14,fontWeight:700}}>
          Confirm Sale Out
        </button>
      </div>
    </div>
  );
}


// ── Assets List Tab (date + category filter) ─────────────────
// ── Assets Categories Tab ──────────────────────────────────────
function AssetsCategoriesTab() {
  const [title, setTitle] = useState("");
  const [errMsg,setErrMsg,errTick]=useMsg();
  const [cats, setCats] = useState(()=>DB.get("asset_categories")||[]);
  const [confirmId, setConfirmId] = useState(null);

  const reload = ()=>setCats([...DB.get("asset_categories")||[]]);

  const addCategory = ()=>{
    if(!title.trim()){setErrMsg("Enter a category title.");return;}
    const all = DB.get("asset_categories")||[];
    if(all.some(c=>c.title.toLowerCase()===title.trim().toLowerCase())){
      setErrMsg("This category already exists.");return;
    }
    all.push({id:genId(), title:title.trim(), createdAt:new Date().toISOString()});
    DB.set("asset_categories",all);
    setTitle(""); setErrMsg(""); reload();
  };

  // Removes the category from the list only — existing asset records that
  // reference this category are never touched, so past data stays intact.
  const deleteCategory = (c)=>{
    DB.set("asset_categories",(DB.get("asset_categories")||[]).filter(x=>x.id!==c.id));
    setConfirmId(null);
    reload();
  };

  return(
    <div>
      <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,
        padding:"14px 16px",marginBottom:16}}>
        <div style={{fontSize:14,fontWeight:700,color:"var(--as-text)",marginBottom:12}}>Add Category</div>
        <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>
        <div style={{display:"flex",gap:8}}>
          <input value={title} onChange={e=>setTitle(e.target.value)}
            onKeyDown={e=>e.key==="Enter"&&addCategory()}
            placeholder="e.g. Vehicles, Furniture, Equipment"
            style={{flex:1,height:34,border:`1px solid ${C.slate[200]}`,borderRadius:6,
              padding:"0 10px",fontSize:13,color:"var(--as-text)",background:"#fff"}}/>
          <button onClick={addCategory}
            style={{height:34,padding:"0 18px",background:"#b45309",color:"#fff",
              border:"none",borderRadius:6,fontSize:13,fontWeight:700,cursor:"pointer"}}>+ Add</button>
        </div>
      </div>

      {cats.length===0
        ? <Empty msg="No categories yet. Add your first category."/>
        : <div style={{border:`1px solid ${C.slate[200]}`,borderRadius:8,overflow:"hidden",
            boxShadow:"0 1px 2px rgba(0,0,0,0.04)"}}>
          <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
            <thead>
              <tr style={{background:C.slate[50]}}>
                {["#","Title","Action"].map((h,i)=>(
                  <th key={h} style={{padding:"10px 12px",textAlign:i===2?"center":"left",
                    fontWeight:600,color:"var(--as-text-2)",fontSize:12.5,
                    borderBottom:`1px solid ${C.slate[200]}`,
                    textTransform:"uppercase",letterSpacing:"0.4px"}}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {cats.map((c,i)=>(
                <tr key={c.id} style={{borderBottom:`1px solid ${C.slate[50]}`,background:i%2===0?"#fff":"#F9FAFB"}}>
                  <td style={{padding:"10px 12px",color:"var(--as-text-3)",fontSize:13,fontFamily:"'Inter',system-ui,sans-serif"}}>{i+1}</td>
                  <td style={{padding:"10px 12px",fontWeight:600,color:"var(--as-text)"}}>{c.title}</td>
                  <td style={{padding:"6px 12px",textAlign:"center"}}>
                    {confirmId===c.id ? (
                      <div style={{display:"flex",gap:6,justifyContent:"center"}}>
                        <button onClick={()=>deleteCategory(c)}
                          style={{padding:"3px 10px",fontSize:13,borderRadius:6,border:"none",
                            background:C.red[600],color:"#fff",cursor:"pointer",fontWeight:600}}>Confirm</button>
                        <button onClick={()=>setConfirmId(null)}
                          style={{padding:"3px 10px",fontSize:13,borderRadius:6,border:`1px solid ${C.slate[200]}`,
                            background:"#fff",color:"var(--as-text-2)",cursor:"pointer"}}>Cancel</button>
                      </div>
                    ) : (
                      (!CUR_ID||actionLevel("Delete")===true) && <button onClick={()=>setConfirmId(c.id)}
                        style={{padding:"3px 12px",fontSize:13,borderRadius:6,border:`1px solid #fecaca`,
                          background:"#fef2f2",color:C.red[600],cursor:"pointer"}}>Delete</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      }
    </div>
  );
}
