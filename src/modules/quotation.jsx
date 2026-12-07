// AryanaSoft: module "quotation" (auto-split from the original single file; code unchanged)

import { useRef, useState } from "react";
import { rangeFromFor } from "./dashboard.jsx";
import { genId, todayS } from "./dates-entries.jsx";
import { DB } from "./db.jsx";
import { PName, fmtAmt, fmtDate, fmtDateTime } from "./format-utils.jsx";
import { findItemByCode } from "./inventory-ui.jsx";
import { C } from "./layout.jsx";
import { nextQuotationNo } from "./sale-bill.jsx";
import { DateChips, RowActionsMenu, useBackState } from "./shell-widgets.jsx";
import { Msg, useMsg } from "./toast.jsx";
import { Empty, Modal } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// QUOTATION MODULE
// ══════════════════════════════════════════════════════════════
export function QuotationModule({navigate}) {
  const [tab, setTab] = useBackState("history"); // default = history
  const [editQuo, setEditQuo] = useState(null);

  const tabSt = active => ({
    padding:"8px 20px", border:"none", cursor:"pointer",
    fontSize:14, fontWeight:600, borderRadius:"8px 8px 0 0",
    background: active ? "#0d9488" : "transparent",
    color: active ? "#fff" : C.slate[500],
    transition:"all 0.2s",
  });

  return(
    <div className="mod">
      <div style={{display:"flex",gap:4,borderBottom:`2px solid ${C.slate[200]}`,marginBottom:16}}>
        <button style={tabSt(tab==="history")} onClick={()=>{setTab("history");setEditQuo(null);}}>Quotation History</button>
        <button style={tabSt(tab==="new")}     onClick={()=>{setTab("new");setEditQuo(null);}}>New Quotation</button>
      </div>
      {tab==="new"
        ? <QuotationForm navigate={navigate} prefillQuo={editQuo}
            onSaved={()=>{setEditQuo(null);setTab("history");}}/>
        : <QuotationHistory navigate={navigate}
            onEdit={(q)=>{setEditQuo(q);setTab("new");}}/>
      }
    </div>
  );
}


// ── New / Edit Quotation Form ──────────────────────────────────
function QuotationForm({navigate, prefillQuo, onSaved}) {
  const cur = DB.getObj("company").currency ?? "Rs.";
  const getItems = ()=>(DB.get("inventory")||[]).filter(i=>i.status!=="inactive");
  const getCusts = ()=>(DB.get("customers")||[]).filter(c=>c.status!=="inactive" && c.profileType!=="supplier");

  const [itemSearch, setItemSearch] = useState("");
  const [itemDrop,   setItemDrop]   = useState(false);
  const [selItem,    setSelItem]    = useState(null);
  const qtyRef  = useRef("1");
  const rateRef = useRef("");

  const [cart, setCart] = useState(prefillQuo?.items?.map(it=>({...it,rowId:genId()}))||[]);

  const [custSearch, setCustSearch] = useState(prefillQuo?.customerName||"");
  const [custDrop,   setCustDrop]   = useState(false);
  const [selCust,    setSelCust]    = useState(null);
  const [isNewCust,  setIsNewCust]  = useState(false);
  const custPhoneRef = useRef(prefillQuo?.phone||"");

  const [validTill, setValidTill] = useState(prefillQuo?.validTill||"");
  const [errMsg,setErrMsg,errTick]=useMsg();
  const [successMsg, setSuccessMsg] = useState(false);

  const filteredItems = !itemSearch ? getItems()
    : getItems().filter(i=>i.name?.toLowerCase().includes(itemSearch.toLowerCase())||i.code?.toLowerCase().includes(itemSearch.toLowerCase()));
  const filteredCusts = !custSearch ? []
    : getCusts().filter(c=>c.name?.toLowerCase().includes(custSearch.toLowerCase())||c.phone?.includes(custSearch));

  const pickItem = item=>{
    setSelItem(item); setItemSearch(item.name); setItemDrop(false);
    rateRef.current = String(item.salePrice||item.rate||0);
    qtyRef.current = "1";
  };

  const addToCart = ()=>addCore(selItem,false);
  // scan=true: barcode scan adds 1 piece at the sale price
  const addCore = (it,scan)=>{
    if(!it){setErrMsg("Please select an item.");return;}
    const q = scan?1:(parseFloat(qtyRef.current)||1);
    const r = scan?(it.salePrice||it.rate||0):(parseFloat(rateRef.current)||it.salePrice||0);
    if(q<=0){setErrMsg("Quantity must be greater than 0.");return;}
    setErrMsg("");

    const existing = cart.findIndex(c=>c.itemId===it.id);
    if(existing!==-1){
      setCart(prev=>{
        const u=[...prev]; u[existing]={...u[existing],qty:u[existing].qty+q,amount:(u[existing].qty+q)*u[existing].rate};
        return u;
      });
    } else {
      setCart(p=>[...p,{rowId:genId(),itemId:it.id,name:it.name,code:it.code||"",
        stock:it.stock||0, retailPrice:it.salePrice||it.rate||0,
        rate:r, qty:q, amount:q*r}]);
    }
    setSelItem(null); setItemSearch(""); setItemDrop(false);
  };

  const updateRow = (rowId, field, val)=>{
    setCart(prev=>prev.map(r=>{
      if(r.rowId!==rowId) return r;
      const u = {...r, [field]: field==="qty"||field==="rate" ? (parseFloat(val)||0) : val};
      u.amount = (u.qty||0)*(u.rate||0);
      return u;
    }));
  };

  const pickCust = c=>{
    setSelCust(c); setCustSearch(c.name); custPhoneRef.current=c.phone||"";
    setIsNewCust(false); setCustDrop(false);
  };
  const handleCustInput = val=>{
    setCustSearch(val); setCustDrop(true);
    const m=getCusts().find(c=>c.name.toLowerCase()===val.toLowerCase());
    if(m) pickCust(m);
    else { setSelCust(null); setIsNewCust(val.trim().length>0); }
  };

  const subTotal = cart.reduce((s,r)=>s+r.amount,0);

  const resetForm = ()=>{
    setCart([]); setCustSearch(""); setSelCust(null); setIsNewCust(false);
    custPhoneRef.current=""; setValidTill(""); setErrMsg(""); setSuccessMsg(false);
    setItemSearch(""); setSelItem(null);
  };

  const submitQuotation = ()=>{
    setErrMsg("");
    if(cart.length===0){setErrMsg("Add at least one item.");return;}
    if(!custSearch.trim()){setErrMsg("Enter customer name.");return;}

    const today = todayS();
    const id = prefillQuo?.id || genId();
    const refNo = prefillQuo?.refNo || nextQuotationNo();

    const record = {
      id, refNo,
      customerId: selCust?.id||null,
      customerName: custSearch.trim(),
      phone: custPhoneRef.current,
      items: cart.map(r=>({itemId:r.itemId,name:r.name,code:r.code,stock:r.stock,
        retailPrice:r.retailPrice,rate:r.rate,qty:r.qty,amount:r.amount})),
      subTotal,
      validTill,
      status: prefillQuo?.status || "open", // open | converted
      date: prefillQuo?.date || today,
      createdAt: prefillQuo?.createdAt || new Date().toISOString(),
      updatedAt: prefillQuo ? new Date().toISOString() : undefined,
    };

    const all = DB.get("quotations")||[];
    if(prefillQuo){
      const idx = all.findIndex(q=>q.id===prefillQuo.id);
      if(idx!==-1) all[idx]=record; else all.push(record);
    } else {
      all.push(record);
    }
    DB.set("quotations", all);

    setSuccessMsg(true);
    setTimeout(()=>{ resetForm(); onSaved&&onSaved(); }, 1000);
  };

  const inp=(x={})=>({height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,
    padding:"0 8px",fontSize:13,color:"var(--as-text)",background:"#fff",...x});

  return(
    <div style={{display:"flex",flexDirection:"column",gap:12}}>
      {/* Header */}
      <div style={{textAlign:"center",padding:"7px 14px",borderRadius:8,
        background:"#0d9488",color:"#fff",fontSize:14,fontWeight:700,letterSpacing:"0.5px"}}>
        {prefillQuo?"EDIT QUOTATION":"NEW QUOTATION"}
      </div>

      <Msg text={errMsg} k={errTick} type="error" onClear={()=>setErrMsg("")}/>
      <Msg text={successMsg?"Quotation saved!":""} type="success" onClear={()=>setSuccessMsg(false)}/>

      {/* Item Search — horizontal top panel */}
      <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:12}}>
        <div style={{fontSize:13,fontWeight:700,color:"#0d9488",marginBottom:8,
          textTransform:"uppercase",letterSpacing:"0.5px"}}>Search Item</div>
        <div style={{display:"grid",gridTemplateColumns:"2fr 1fr 1fr 1fr 1fr 1fr auto",gap:8,alignItems:"end"}}>
          <div style={{position:"relative"}}>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Search Item / Code</div>
            <input value={itemSearch}
              onChange={e=>{setItemSearch(e.target.value);setItemDrop(true);setSelItem(null);}}
              onBlur={()=>setItemDrop(false)}
              onKeyDown={e=>{
                if(e.key!=="Enter") return;
                const t=itemSearch.trim(); if(!t) return;
                e.preventDefault();
                const hit=findItemByCode(getItems(),t);
                if(hit){ addCore(hit,true); }
                else if(filteredItems.length===0){ setErrMsg(`No item found with code ${t}.`); setItemSearch(""); }
              }}
              placeholder="Item name or code…" style={inp({width:"100%"})}/>
            {itemDrop&&filteredItems.length>0&&(
              <div onMouseDown={e=>e.preventDefault()} style={{position:"absolute",top:50,left:0,right:0,background:"#fff",
                border:`1px solid ${C.slate[200]}`,borderRadius:6,zIndex:500,
                maxHeight:170,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,0.12)"}}>
                {filteredItems.map(i=>(
                  <div key={i.id} onClick={()=>pickItem(i)}
                    style={{padding:"7px 10px",cursor:"pointer",fontSize:13,borderBottom:`1px solid ${C.slate[100]}`}}
                    onMouseEnter={e=>e.currentTarget.style.background="#f0fdfa"}
                    onMouseLeave={e=>e.currentTarget.style.background="#fff"}>
                    <div style={{fontWeight:500,color:"var(--as-text)"}}>{i.name} {i.code?`(${i.code})`:""}</div>
                    <div style={{fontSize:12.5,color:"var(--as-text-3)"}}>Stock: {i.stock||0} · Retail: {cur}{fmtAmt(i.salePrice||i.rate||0)}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>In Stock</div>
            <div style={{...inp(),background:C.slate[50],display:"flex",alignItems:"center",color:"var(--as-text-2)"}}>
              {selItem?(selItem.stock||0):"—"}
            </div>
          </div>
          <div>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Retail Price</div>
            <div style={{...inp(),background:C.slate[50],display:"flex",alignItems:"center",color:"var(--as-text-2)"}}>
              {selItem?`${cur} ${fmtAmt(selItem.salePrice||selItem.rate||0)}`:"—"}
            </div>
          </div>
          <div>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Qty</div>
            <input type="number" min={1} defaultValue="1"
              onChange={e=>qtyRef.current=e.target.value}
              key={itemSearch+"qty"}
              style={inp({width:"100%",textAlign:"right"})}/>
          </div>
          <div>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Rate</div>
            <input type="number" min={0}
              defaultValue={selItem?(selItem.salePrice||selItem.rate||0):""}
              onChange={e=>rateRef.current=e.target.value}
              key={itemSearch+"rate"}
              style={inp({width:"100%",textAlign:"right",border:`1px solid ${C.indigo[300]}`})}/>
          </div>
          <button onClick={addToCart}
            style={{height:30,padding:"0 16px",background:C.green[600],color:"#fff",
              border:"none",borderRadius:6,fontSize:13,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap"}}>
            + Add
          </button>
        </div>
      </div>

      {/* Customer panel */}
      <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:12}}>
        <div style={{fontSize:13,fontWeight:700,color:"#0d9488",marginBottom:8,
          textTransform:"uppercase",letterSpacing:"0.5px"}}>Customer Details</div>
        <div style={{display:"grid",gridTemplateColumns:"2fr 1fr 1fr",gap:8}}>
          <div style={{position:"relative"}}>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Customer Name</div>
            <input value={custSearch}
              onChange={e=>handleCustInput(e.target.value)}
              onBlur={()=>setCustDrop(false)}
              placeholder="Search or type new…"
              style={inp({width:"100%",color:isNewCust?C.red[600]:C.slate[800],fontWeight:isNewCust?600:400})}/>
            {custDrop&&filteredCusts.length>0&&(
              <div onMouseDown={e=>e.preventDefault()} style={{position:"absolute",top:50,left:0,right:0,background:"#fff",
                border:`1px solid ${C.slate[200]}`,borderRadius:6,zIndex:500,
                maxHeight:160,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,0.12)"}}>
                {filteredCusts.map(c=>(
                  <div key={c.id} onClick={()=>pickCust(c)}
                    style={{padding:"7px 10px",cursor:"pointer",fontSize:13,borderBottom:`1px solid ${C.slate[100]}`}}
                    onMouseEnter={e=>e.currentTarget.style.background=C.indigo[50]}
                    onMouseLeave={e=>e.currentTarget.style.background="#fff"}>
                    <div style={{fontWeight:500,color:"var(--as-text)"}}><PName p={c}/></div>
                    <div style={{fontSize:12.5,color:"var(--as-text-3)"}}>{c.phone}</div>
                  </div>
                ))}
              </div>
            )}
            {isNewCust&&<div style={{fontSize:12,color:C.red[500],marginTop:2}}>New customer — for this quotation only</div>}
          </div>
          <div>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Phone</div>
            <input defaultValue={custPhoneRef.current}
              onChange={e=>custPhoneRef.current=e.target.value}
              placeholder="Phone number" style={inp({width:"100%"})}/>
          </div>
          <div>
            <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:2}}>Quotation Valid Up To</div>
            <input type="date" value={validTill} onChange={e=>setValidTill(e.target.value)}
              style={inp({width:"100%"})}/>
          </div>
        </div>
      </div>

      {/* Cart Table */}
      <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,overflow:"hidden"}}>
        <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
          <thead>
            <tr style={{background:"#f0fdfa"}}>
              {["Item","Code","In Stock","Retail Price","Qty","Rate","Amount",""].map((h,i)=>(
                <th key={h} style={{padding:"7px 10px",textAlign:i>=2&&i<7?"right":"left",
                  fontWeight:600,color:"#0d9488",fontSize:12.5,textTransform:"uppercase",
                  letterSpacing:.3,borderBottom:`1px solid #99f6e4`}}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cart.length===0?(
              <tr><td colSpan={8} style={{padding:30,textAlign:"center",color:"var(--as-text-3)",fontSize:13}}>
                Item search panel se items add karein
              </td></tr>
            ):cart.map(r=>(
              <tr key={r.rowId} style={{borderBottom:`1px solid ${C.slate[100]}`}}>
                <td style={{padding:"6px 10px",fontWeight:500,color:"var(--as-text)"}}>{r.name}</td>
                <td style={{padding:"6px 10px",color:"var(--as-text-2)"}}>{r.code||"—"}</td>
                <td style={{padding:"6px 10px",textAlign:"right",color:"var(--as-text-2)"}}>{r.stock}</td>
                <td style={{padding:"6px 10px",textAlign:"right",color:"var(--as-text-2)"}}>{cur} {fmtAmt(r.retailPrice)}</td>
                <td style={{padding:"4px 6px",textAlign:"right"}}>
                  <input type="number" min={1} value={r.qty}
                    onChange={e=>updateRow(r.rowId,"qty",e.target.value)}
                    style={{width:55,height:24,border:`1px solid ${C.indigo[200]}`,borderRadius:6,
                      padding:"0 4px",fontSize:13,textAlign:"right"}}/>
                </td>
                <td style={{padding:"4px 6px",textAlign:"right"}}>
                  <input type="number" min={0} value={r.rate}
                    onChange={e=>updateRow(r.rowId,"rate",e.target.value)}
                    style={{width:65,height:24,border:`1px solid ${C.indigo[200]}`,borderRadius:6,
                      padding:"0 4px",fontSize:13,textAlign:"right"}}/>
                </td>
                <td style={{padding:"6px 10px",textAlign:"right",fontWeight:600,color:"var(--as-text)"}}>
                  {cur} {fmtAmt(r.amount)}
                </td>
                <td style={{padding:"4px 8px"}}>
                  <button onClick={()=>setCart(cart.filter(c=>c.rowId!==r.rowId))}
                    style={{width:20,height:20,borderRadius:4,border:"none",
                      background:"#fef2f2",color:C.red[500],cursor:"pointer",fontSize:13}}>Remove</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Summary + Submit */}
      <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"12px 16px",
        display:"flex",alignItems:"center",justifyContent:"space-between"}}>
        <div>
          <div style={{fontSize:12,color:"var(--as-text-3)"}}>Sub Total</div>
          <div style={{fontSize:18,fontWeight:700,color:"#0d9488"}}>{cur} {fmtAmt(subTotal)}</div>
        </div>
        <button onClick={submitQuotation}
          style={{height:40,padding:"0 28px",borderRadius:8,border:"none",cursor:"pointer",
            background:"#0d9488",color:"#fff",fontSize:14,fontWeight:700,letterSpacing:.5}}>
          {prefillQuo?"UPDATE QUOTATION":"SUBMIT QUOTATION"}
        </button>
      </div>
    </div>
  );
}


// ── Quotation History ──────────────────────────────────────────
function QuotationHistory({navigate, onEdit}) {
  const cur = DB.getObj("company").currency ?? "Rs.";
  const [search, setSearch] = useState("");
  const [viewQuo, setViewQuo] = useBackState(null);
  const [qFrom, setQFrom] = useState(()=>rangeFromFor("month"));
  const [qTo,   setQTo]   = useState(todayS());

  const all = (DB.get("quotations")||[]).filter(q=>{
    if(qFrom && (q.date||"")<qFrom) return false;
    if(qTo   && (q.date||"")>qTo)   return false;
    if(!search) return true;
    const s = search.toLowerCase();
    return q.customerName?.toLowerCase().includes(s)||q.refNo?.toLowerCase().includes(s)||q.phone?.includes(s);
  }).sort((a,b)=>(b.createdAt||b.date).localeCompare(a.createdAt||a.date));

  const convertToSaleBill = (q)=>{
    // Stash quotation data for NewBillModule to pick up via DB, then navigate
    DB.set("quotation_to_convert", q);
    navigate("cust_bill");
  };

  return(
    <div>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14}}>
        <div style={{fontSize:14,fontWeight:600,color:"var(--as-text)"}}>{all.length} Quotations</div>
        <input value={search} onChange={e=>setSearch(e.target.value)}
          placeholder="Search customer, ref, phone…"
          style={{height:32,width:260,border:`1px solid ${C.slate[200]}`,borderRadius:6,
            padding:"0 10px",fontSize:13,color:"var(--as-text)",background:"#fff"}}/>
      </div>

      <div style={{display:"flex",gap:8,marginBottom:14,alignItems:"flex-end",flexWrap:"wrap",
        background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,padding:"10px 14px"}}>
        <div style={{flex:1,minWidth:120}}>
          <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>From</div>
          <input type="date" value={qFrom} onChange={e=>setQFrom(e.target.value)}
            style={{width:"100%",height:32,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:13,color:"var(--as-text)"}}/>
        </div>
        <div style={{flex:1,minWidth:120}}>
          <div style={{fontSize:12.5,color:"var(--as-text-2)",marginBottom:3}}>To</div>
          <input type="date" value={qTo} onChange={e=>setQTo(e.target.value)}
            style={{width:"100%",height:32,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:13,color:"var(--as-text)"}}/>
        </div>
        <DateChips from={qFrom} to={qTo} color={C.indigo[600]} onPick={(f,t)=>{setQFrom(f);setQTo(t);}}/>
      </div>

      {all.length===0
        ? <Empty msg={(DB.get("quotations")||[]).length ? "No quotations found for this period." : "No quotations yet. Create your first quotation."}/>
        : <div style={{border:`1px solid ${C.slate[200]}`,borderRadius:8,overflow:"hidden",
            boxShadow:"0 1px 2px rgba(0,0,0,0.04)"}}>
          <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
            <thead>
              <tr style={{background:C.slate[50]}}>
                {["#","Date & Time","Customer Name","Phone","Status","Action","View"].map((h,i)=>(
                  <th key={h} style={{padding:"10px 12px",textAlign:i===5||i===6?"center":"left",
                    fontWeight:600,color:"var(--as-text-2)",fontSize:12.5,
                    borderBottom:`1px solid ${C.slate[200]}`,
                    textTransform:"uppercase",letterSpacing:"0.4px"}}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {all.map((q,i)=>(
                <tr key={q.id} style={{borderBottom:`1px solid ${C.slate[50]}`,
                  background:q.status==="converted"?C.slate[50]:"#fff",opacity:q.status==="converted"?0.7:1}}>
                  <td style={{padding:"10px 12px",color:"var(--as-text-3)",fontSize:13,fontFamily:"'Inter',system-ui,sans-serif"}}>{i+1}</td>
                  <td style={{padding:"10px 12px",color:"var(--as-text-2)",fontFamily:"'Inter',system-ui,sans-serif",whiteSpace:"nowrap"}}>
                    {fmtDateTime(q.date,q.createdAt)}
                  </td>
                  <td style={{padding:"10px 12px",fontWeight:600,color:"var(--as-text)"}}>{q.customerName}</td>
                  <td style={{padding:"10px 12px",color:"var(--as-text-2)"}}>{q.phone||"—"}</td>
                  <td style={{padding:"10px 12px"}}>
                    {q.status==="converted"
                      ?<span style={{background:"#f0fdf4",color:C.green[600],borderRadius:4,padding:"2px 8px",fontSize:12.5,fontWeight:600}}>Converted</span>
                      :<span style={{background:"#fffbeb",color:"#b45309",borderRadius:4,padding:"2px 8px",fontSize:12.5,fontWeight:600}}>Open</span>}
                  </td>
                  <td style={{padding:"6px 12px",textAlign:"center"}}>
                    {q.status==="converted" ? (
                      <span style={{fontSize:12,color:"var(--as-text-3)",fontStyle:"italic"}}>—</span>
                    ) : (
                      <div style={{display:"flex",gap:5,justifyContent:"center"}}>
                        <RowActionsMenu actions={[{label:"Edit", onClick:()=>onEdit(q), bg:C.indigo[50], color:C.indigo[600], guard:false}]}/>
                        <button onClick={()=>convertToSaleBill(q)}
                          style={{padding:"3px 9px",fontSize:13,borderRadius:6,border:`1px solid #99f6e4`,
                            background:"#f0fdfa",color:"#0d9488",cursor:"pointer"}}>Convert</button>
                      </div>
                    )}
                  </td>
                  <td style={{padding:"6px 12px",textAlign:"center"}}>
                    <button onClick={()=>setViewQuo(q)}
                      style={{padding:"3px 9px",fontSize:13,borderRadius:6,border:`1px solid ${C.slate[300]}`,
                        background:"#fff",color:"var(--as-text-2)",cursor:"pointer"}}>View</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      }

      {/* View Modal */}
      {viewQuo&&(
        <Modal title={`Quotation — ${viewQuo.refNo}`} onClose={()=>setViewQuo(null)} width={600}>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:8,marginBottom:14}}>
            {[["Ref No.",viewQuo.refNo],["Customer",viewQuo.customerName],
              ["Phone",viewQuo.phone||"—"],["Date",fmtDateTime(viewQuo.date,viewQuo.createdAt)],
              ["Valid Till",viewQuo.validTill?fmtDate(viewQuo.validTill):"—"],
              ["Status",viewQuo.status==="converted"?"Converted":"Open"]
            ].map(([l,v])=>(
              <div key={l} style={{background:C.slate[50],borderRadius:6,padding:"8px 12px"}}>
                <div style={{fontSize:12,color:"var(--as-text-3)",marginBottom:2}}>{l}</div>
                <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{v}</div>
              </div>
            ))}
          </div>
          <table style={{width:"100%",borderCollapse:"collapse",fontSize:13}}>
            <thead><tr style={{background:C.slate[50]}}>
              {["Item","Qty","Rate","Amount"].map(h=>(
                <th key={h} style={{padding:"6px 10px",textAlign:h==="Item"?"left":"right",
                  fontWeight:500,color:"var(--as-text-2)",fontSize:12.5,borderBottom:`1px solid ${C.slate[200]}`}}>{h}</th>
              ))}
            </tr></thead>
            <tbody>
              {(viewQuo.items||[]).map((it,i)=>(
                <tr key={i} style={{borderBottom:`1px solid ${C.slate[100]}`}}>
                  <td style={{padding:"6px 10px",color:"var(--as-text)",fontWeight:500}}>{it.name}</td>
                  <td style={{padding:"6px 10px",textAlign:"right"}}>{it.qty}</td>
                  <td style={{padding:"6px 10px",textAlign:"right",color:"var(--as-text-2)"}}>{cur} {fmtAmt(it.rate)}</td>
                  <td style={{padding:"6px 10px",textAlign:"right",fontWeight:600,color:"#0d9488"}}>{cur} {fmtAmt(it.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{marginTop:10,textAlign:"right",fontSize:14,fontWeight:700,color:"#0d9488"}}>
            Total: {cur} {fmtAmt(viewQuo.subTotal||0)}
          </div>
        </Modal>
      )}
    </div>
  );
}
