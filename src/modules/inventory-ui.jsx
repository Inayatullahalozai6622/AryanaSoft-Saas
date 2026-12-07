// AryanaSoft: module "inventory-ui" (auto-split from the original single file; code unchanged)

import { ChevronDown } from "lucide-react";
import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { BillDetailPage } from "./customer-soa.jsx";
import { navPreset, rangeFromFor, setNavPreset } from "./dashboard.jsx";
import { genId, isoToLocalDate, todayS } from "./dates-entries.jsx";
import { ColsMenu, DB, dbBatch, dbTxn, hidePos, useColSet } from "./db.jsx";
import { DateTimeCell, fmtAmt, fmtDate, fmtDateTime } from "./format-utils.jsx";
import { AUDIT_REASONS, ITEM_LISTS, ListSelect, canEditOpening, fifoAllocCost, fifoItemWorth, fifoNum, fifoPlan, fifoState, invMeta, itemHistory, masterAdd, masterNames, normItemName, recomputeItemCost, stockMovement } from "./inventory-core.jsx";
import { C } from "./layout.jsx";
import { CUR_ID, actionLevel, costHidden } from "./permissions.jsx";
import { buildReportHTML, hiddenIdx, openPrintWindow, rpMoney } from "./print.jsx";
import { billOpts } from "./print-options.jsx";
import { DateChips, ErrBox, PremKpi, RowActionsMenu, useBackState } from "./shell-widgets.jsx";
import { playConfirmSound } from "./sounds-discounts.jsx";
import { Msg, useMsg } from "./toast.jsx";
import { Btn, Empty, Inp, Label, Modal, PrintBtn, Sel, TD, TR, Tbl } from "./ui-kit.jsx";

// Manage the Category and Brand lists (add, rename, delete when unused)
function ListManagerModal({onClose,onChanged}){
  const [kind,setKind]=useState("category");
  const [tick,setTick]=useState(0);
  const [txt,setTxt]=useState(""); const [msg,setMsg]=useState("");
  const [edit,setEdit]=useState(null);              // {id,name}
  const [delId,setDelId]=useState(null);
  const L=ITEM_LISTS[kind];
  const rows=(()=>{ masterNames(kind); const items=DB.get("inventory")||[];
    return (DB.get(L.key)||[]).map(x=>({...x,count:items.filter(i=>normItemName(i[L.field])===normItemName(x.name)).length}))
      .sort((a,b)=>a.name.localeCompare(b.name)); })();
  const done=()=>{ setTick(t=>t+1); onChanged&&onChanged(); };
  const add=()=>{ const r=masterAdd(kind,txt); if(r.ok){ setTxt(""); setMsg(""); done(); } else setMsg(r.error); };
  // all-or-nothing: the list and the items that use the old name are renamed together or not at all
  const rename=()=>{ try{ dbTxn(()=>renameRaw()); }catch(err){ setMsg("Could not save — nothing was changed. "+(err&&err.message||err)); } };
  const renameRaw=()=>{
    const v=String(edit.name||"").trim().replace(/\s+/g," "); if(!v){ setMsg("Name cannot be empty."); return; }
    const list=DB.get(L.key)||[];
    if(list.some(x=>x.id!==edit.id&&normItemName(x.name)===normItemName(v))){ setMsg(`"${v}" already exists.`); return; }
    const old=list.find(x=>x.id===edit.id); if(!old){ setEdit(null); return; }
    const oldN=old.name; old.name=v; DB.set(L.key,list);
    const inv=DB.get("inventory")||[]; inv.forEach(i=>{ if(normItemName(i[L.field])===normItemName(oldN)) i[L.field]=v; }); DB.set("inventory",inv);
    setEdit(null); setMsg(""); done();
  };
  const del=row=>{ DB.set(L.key,(DB.get(L.key)||[]).filter(x=>x.id!==row.id)); setDelId(null); done(); };
  return (
    <Modal title="Categories & Brands" onClose={onClose} width={560}>
      <div key={tick}>
        <div style={{display:"flex",border:`1px solid ${C.slate[200]}`,borderRadius:6,overflow:"hidden",marginBottom:12,width:"fit-content"}}>
          {[["category","Categories"],["brand","Brands"]].map(([k,l])=>(
            <button key={k} onClick={()=>{setKind(k);setMsg("");setEdit(null);setDelId(null);}}
              style={{height:30,padding:"0 16px",border:"none",cursor:"pointer",fontSize:13,fontWeight:kind===k?600:400,
                background:kind===k?C.indigo[600]:"#fff",color:kind===k?"#fff":C.slate[600]}}>{l}</button>))}
        </div>
        <div style={{display:"flex",gap:8,marginBottom:6}}>
          <input value={txt} onChange={e=>{setTxt(e.target.value);setMsg("");}} onKeyDown={e=>{ if(e.key==="Enter") add(); }}
            placeholder={`Add a new ${L.label.toLowerCase()}`} style={{flex:1,height:32,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:13}}/>
          <Btn onClick={add}>+ Add</Btn>
        </div>
        {msg && <div style={{fontSize:13,color:C.red[600],marginBottom:8}}>{msg}</div>}
        <div style={{border:`1px solid ${C.slate[200]}`,borderRadius:8,overflow:"hidden",maxHeight:340,overflowY:"auto",marginTop:8}}>
          {rows.length===0 ? <div style={{padding:18,textAlign:"center",color:"var(--as-text-3)",fontSize:13}}>No {L.label.toLowerCase()} yet.</div> :
            rows.map((r,i)=>(
              <div key={r.id} style={{display:"flex",alignItems:"center",gap:8,padding:"7px 12px",borderTop:i?`1px solid ${C.slate[100]}`:"none",background:i%2?"#F9FAFB":"#fff"}}>
                {edit&&edit.id===r.id ? (<>
                  <input autoFocus value={edit.name} onChange={e=>setEdit({...edit,name:e.target.value})} onKeyDown={e=>{ if(e.key==="Enter") rename(); if(e.key==="Escape") setEdit(null); }}
                    style={{flex:1,height:28,border:`1px solid ${C.indigo[300]}`,borderRadius:6,padding:"0 8px",fontSize:13}}/>
                  <Btn size="xs" onClick={rename}>Save</Btn><Btn size="xs" variant="ghost" onClick={()=>{setEdit(null);setMsg("");}}>Cancel</Btn>
                </>) : (<>
                  <span style={{flex:1,fontSize:13,color:"var(--as-text)",fontWeight:500}}>{r.name}</span>
                  <span style={{fontSize:12.5,color:"var(--as-text-3)"}}>{r.count} item{r.count===1?"":"s"}</span>
                  <Btn size="xs" variant="ghost" onClick={()=>{setEdit({id:r.id,name:r.name});setMsg("");setDelId(null);}}>Rename</Btn>
                  {delId===r.id
                    ? <Btn size="xs" variant="danger" onClick={()=>del(r)}>Confirm</Btn>
                    : ((!CUR_ID||actionLevel("Delete")===true) && <Btn size="xs" variant="ghost" disabled={r.count>0} onClick={()=>setDelId(r.id)}>Delete</Btn>)}
                </>)}
              </div>))}
        </div>
        <div style={{fontSize:12.5,color:"var(--as-text-3)",marginTop:8}}>Renaming updates every item that uses the name. A name used by items cannot be deleted.</div>
      </div>
    </Modal>);
}


// Delete an item only when it has no history; otherwise offer Inactive (history and stock value stay)
function ItemDeleteModal({item,onClose,onDone}){
  const h=itemHistory(item.id);
  const makeInactive=()=>{ const inv=DB.get("inventory")||[]; const i=inv.findIndex(x=>x.id===item.id); if(i!==-1){ inv[i]={...inv[i],status:"inactive"}; DB.set("inventory",inv); } onDone(); };
  const doDelete=()=>{
    const fresh=itemHistory(item.id); if(fresh.total>0){ onDone(); return; }
    DB.set("inventory",(DB.get("inventory")||[]).filter(x=>x.id!==item.id));
    DB.set("stock_movements",(DB.get("stock_movements")||[]).filter(m=>m.itemId!==item.id));
    onDone();
  };
  return (
    <Modal title={h.total>0?"Item has history":"Delete item"} onClose={onClose} width={460}>
      {h.total>0 ? (<>
        <div style={{fontSize:13,color:"var(--as-text)",lineHeight:1.6,marginBottom:10}}>
          <strong>{item.name}</strong> cannot be deleted because it is used in:
        </div>
        <ul style={{margin:"0 0 12px 18px",padding:0,fontSize:13,color:"var(--as-text-2)",lineHeight:1.7}}>
          {h.parts.map(p=><li key={p.label}>{p.label}: <strong>{p.n}</strong></li>)}
        </ul>
        <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:16}}>You can mark it Inactive instead. It disappears from bills and pickers, while its history and stock value stay in the reports.</div>
        <div style={{display:"flex",justifyContent:"flex-end",gap:8}}>
          <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
          {item.status!=="inactive" && <Btn variant="amber" onClick={makeInactive}>Make Inactive</Btn>}
        </div>
      </>) : (<>
        <div style={{fontSize:13,color:"var(--as-text)",lineHeight:1.6,marginBottom:10}}>
          Delete <strong>{item.name}</strong>? It has no transactions{(item.openingStock||0)>0?`, only an opening stock of ${item.openingStock}, which will be removed with it`:""}. This cannot be undone.
        </div>
        <div style={{display:"flex",justifyContent:"flex-end",gap:8}}>
          <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
          <Btn variant="danger" onClick={doDelete}>Delete Item</Btn>
        </div>
      </>)}
    </Modal>);
}


// ── INVENTORY MODULE ──────────────────────────────────────────
// ── LIST SORTING, PAGING & SCAN HELPERS ───────────────────────
// Empty values always sink to the bottom, whichever way the column is sorted.
export function sortRows(rows,key,dir,getVal){
  if(!key) return rows;
  const m=dir==="desc"?-1:1;
  const empty=v=>v===null||v===undefined||v===""||(typeof v==="number"&&isNaN(v));
  return [...rows].sort((a,b)=>{
    const x=getVal(a,key), y=getVal(b,key), xe=empty(x), ye=empty(y);
    if(xe&&ye) return 0; if(xe) return 1; if(ye) return -1;
    if(typeof x==="number"&&typeof y==="number") return (x-y)*m;
    return String(x).localeCompare(String(y),undefined,{numeric:true,sensitivity:"base"})*m;
  });
}

// Next click cycle for a column header: ascending → descending → original order
export function nextSort(by,dir,key){
  if(by!==key) return {by:key,dir:"asc"};
  if(dir==="asc") return {by:key,dir:"desc"};
  return {by:null,dir:"asc"};
}

// Modern style = first 100 rows + "Load more"; Classic style = page numbers + rows per page (Settings > Display & Alerts)
export function usePaging(total,resetKey){
  const style=useMemo(()=>DB.getObj("company").listStyle==="classic"?"classic":"modern",[]);
  const [shown,setShown]=useState(100);
  const [page,setPage]=useState(1);
  const [size,setSizeS]=useState(()=>{ try{ const v=parseInt(localStorage.getItem("aryana_page_size"),10); if([25,50,100].includes(v)) return v; }catch(e){} return 50; });
  useEffect(()=>{ setShown(100); setPage(1); },[resetKey]);
  const setSize=n=>{ setSizeS(n); setPage(1); try{ localStorage.setItem("aryana_page_size",String(n)); }catch(e){} };
  const pages=Math.max(1,Math.ceil(total/size));
  const pg=Math.min(page,pages);
  const from=style==="classic"?(pg-1)*size:0;
  const to=style==="classic"?Math.min(total,pg*size):Math.min(total,shown);
  return {style,total,from,to,page:pg,pages,size,setSize,setPage,more:()=>setShown(x=>x+100)};
}

export function PagerBar({p}){
  if(!p||p.total===0) return null;
  const bar={display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,marginTop:10,flexWrap:"wrap",fontSize:13,color:"var(--as-text-2)"};
  const btn=(on,dis)=>({height:30,minWidth:30,padding:"0 9px",borderRadius:6,cursor:dis?"default":"pointer",fontSize:13,fontWeight:600,
    border:`1px solid ${on?C.indigo[600]:C.slate[200]}`,background:on?C.indigo[600]:"#fff",color:on?"#fff":(dis?C.slate[300]:C.slate[700])});
  if(p.style==="modern"){
    if(p.total<=100) return null;
    const left=p.total-p.to;
    return (
      <div style={{...bar,justifyContent:"center"}}>
        <span>Showing {p.to} of {p.total}</span>
        {left>0 && <button type="button" data-testid="load-more" onClick={p.more} style={{...btn(false,false),padding:"0 14px"}}>Load {Math.min(100,left)} more</button>}
      </div>
    );
  }
  const nums=[]; const add=n=>{ if(n>=1&&n<=p.pages&&!nums.includes(n)) nums.push(n); };
  add(1); add(p.page-1); add(p.page); add(p.page+1); add(p.pages);
  nums.sort((a,b)=>a-b);
  return (
    <div style={bar}>
      <span>Showing {p.from+1}–{p.to} of {p.total}</span>
      <div style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
        <span style={{marginRight:2}}>Rows per page</span>
        <select value={p.size} onChange={e=>p.setSize(parseInt(e.target.value,10))}
          style={{height:30,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 6px",fontSize:13,background:"#fff",color:"var(--as-text)"}}>
          {[25,50,100].map(n=><option key={n} value={n}>{n}</option>)}
        </select>
        <button type="button" disabled={p.page<=1} onClick={()=>p.setPage(p.page-1)} style={{...btn(false,p.page<=1),marginLeft:8}}>Prev</button>
        {nums.map((n,k)=>(
          <Fragment key={n}>
            {k>0&&n-nums[k-1]>1&&<span>…</span>}
            <button type="button" onClick={()=>p.setPage(n)} style={btn(n===p.page,false)}>{n}</button>
          </Fragment>
        ))}
        <button type="button" disabled={p.page>=p.pages} onClick={()=>p.setPage(p.page+1)} style={btn(false,p.page>=p.pages)}>Next</button>
      </div>
    </div>
  );
}

// Barcode scanners type the code and press Enter: an exact code match (ignoring case/outer spaces) picks the item
export const findItemByCode=(list,term)=>{
  const t=String(term||"").trim().toLowerCase();
  if(!t) return null;
  return (list||[]).find(i=>String(i.code||"").trim().toLowerCase()===t)||null;
};

// Reorder suggestion = Max Level − stock on hand (only when a Max Level is set)
const invReorderQty=i=>(i.maxLevel||0)>0?Math.max(0,(i.maxLevel||0)-(i.stock||0)):null;

function invSortVal(i,k,meta){
  const x=meta[i.id]||{};
  switch(k){
    case "name": return i.name; case "code": return i.code; case "category": return i.category;
    case "brand": return i.brand; case "location": return i.location; case "unit": return i.unit||"Pcs";
    case "cost": return i.purchasePrice||0; case "lastPurchase": return x.pRate>0?x.pRate:null;
    case "sale": return i.salePrice||0;
    case "margin": return (i.salePrice>0&&i.purchasePrice>0)?(i.salePrice-i.purchasePrice)/i.salePrice:null;
    case "stock": return i.stock||0; case "dmg": return i.dmgStock||0; case "reorder": return i.lowAlert||0;
    case "lastSale": return x.sDate||null; case "expiry": return x.exp||null;
    case "reorderQty": return invReorderQty(i);
    default: return null;
  }
}


export function InventoryModule({navigate}) {
  const [items,    setItems]    = useState(() => DB.get("inventory"));
  const [search,   setSearch]   = useState("");
  const [catFilter,setCatFilter]= useBackState("all");
  const [lowOnly,  setLowOnly]  = useBackState(()=>!!navPreset()?.low);
  const [view,     setView]     = useBackState("list"); // list | report | history
  const [histItem, setHistItem] = useState(null);
  const [showForm, setShowForm] = useBackState(false);
  const [editItem, setEditItem] = useState(null);
  const [showAudit,setShowAudit]= useState(false);
  const [auditItem,setAuditItem]= useState(null);
  const [billModal,setBillModal]= useState(null); // for viewing bill
  const [showPrint,setShowPrint]= useState(false);   // print-options popup
  const [deadOnly, setDeadOnly] = useBackState(false);
  const [delItem,  setDelItem]  = useState(null);
  const [showLists,setShowLists]= useState(false);
  const [colMenu,  setColMenu]  = useState(false);
  const OPT_COLS=[["category","Category"],["unit","Unit"],["sale","Sale Price"],["dmg","Damaged Qty"],["reorder","Reorder Level"],["brand","Brand"],["location","Location"],["lastPurchase","Last Purchase"],["margin","Margin %"],["lastSale","Last Sale"]];
  const [optCols, setOptCols]   = useState(()=>{
    try{ const v=JSON.parse(localStorage.getItem("aryana_inv_cols2")||"null"); if(Array.isArray(v)) return v; }catch(e){}
    return ["category","unit","sale","dmg","reorder","lastPurchase","margin"];
  });
  const toggleCol = k => setOptCols(c=>{ const n=c.includes(k)?c.filter(x=>x!==k):[...c,k]; try{ localStorage.setItem("aryana_inv_cols2",JSON.stringify(n)); }catch(e){} return n; });

  const cur = DB.getObj("company").currency ?? "Rs.";

  const reload = () => setItems([...DB.get("inventory")]);
  const meta = useMemo(()=>invMeta(),[items,view,billModal]);
  const dSearch = useDeferredValue(search);
  const [sortBy,  setSortBy]  = useState(null);
  const [sortDir, setSortDir] = useState("asc");
  const onSort = k => { const n=nextSort(sortBy,sortDir,k); setSortBy(n.by); setSortDir(n.dir); };
  const hasExpiry = items.some(i=>i.trackExpiry);
  const on = k => optCols.includes(k);
  const invDefs = [["#"],["Item Name",0,"name"],["SKU / Barcode",0,"code"],...(on("category")?[["Category",0,"category"]]:[]),
    ...(on("brand")?[["Brand",0,"brand"]]:[]), ...(on("location")?[["Location",0,"location"]]:[]), ...(on("unit")?[["Unit",0,"unit"]]:[]),
    ["Avg Cost",1,"cost"], ...(on("lastPurchase")?[["Last Purchase",1,"lastPurchase"]]:[]), ...(on("sale")?[["Sale Price",1,"sale"]]:[]),
    ...(on("margin")?[["Margin %",1,"margin"]]:[]), ["Qty on Hand",1,"stock"],...(on("dmg")?[["Damaged Qty",1,"dmg"]]:[]),...(on("reorder")?[["Reorder Level",1,"reorder"]]:[]),
    ...(on("lastSale")?[["Last Sale",0,"lastSale"]]:[]), ...(hasExpiry?[["Nearest Expiry",0,"expiry"]]:[]),
    ...(lowOnly?[["Reorder Qty",1,"reorderQty"]]:[]), ["Actions"]];
  const invHeaders = invDefs.map(d=>d[0]);
  const invRight = invDefs.map((d,i)=>d[1]?i:-1).filter(i=>i>=0);
  const invSortKeys = invDefs.map(d=>d[2]||null);
  // Days since the last sale (or, if never sold, since the item was bought / created)
  const daysSinceMove = i => {
    const x=meta[i.id]||{};
    const ref=x.sDate||x.pDate||isoToLocalDate(i.createdAt)||todayS();
    return Math.round((new Date(todayS()+"T00:00:00")-new Date(ref+"T00:00:00"))/86400000);
  };

  // All categories from items
  const categories = useMemo(()=>["all", ...new Set(items.map(i => i.category).filter(Boolean))],[items]);

  // Filtered + sorted items (search is deferred so typing never waits for the table)
  const filtered = useMemo(()=>{
    const q = dSearch.trim().toLowerCase();
    const list = items.filter(i => {
      const matchSearch = !q || i.name?.toLowerCase().includes(q) || i.code?.toLowerCase().includes(q);
      const matchCat = catFilter === "all" || i.category === catFilter;
      const matchLow = !lowOnly || ((i.lowAlert||0)>0 && (i.stock||0)<=(i.lowAlert||0));
      const matchDead = !deadOnly || ((i.stock||0)>0 && daysSinceMove(i)>90);
      return matchSearch && matchCat && matchLow && matchDead;
    });
    return sortRows(list,sortBy,sortDir,(i,k)=>invSortVal(i,k,meta));
  },[items,dSearch,catFilter,lowOnly,deadOnly,meta,sortBy,sortDir]);
  const pg = usePaging(filtered.length, `${dSearch}|${catFilter}|${lowOnly}|${deadOnly}|${sortBy}|${sortDir}`);
  const pageRows = useMemo(()=>filtered.slice(pg.from,pg.to),[filtered,pg.from,pg.to]);

  // Low stock items + totals (only recomputed when the items change)
  const lowStock = useMemo(()=>items.filter(i => (i.lowAlert || 0) > 0 && (i.stock || 0) <= (i.lowAlert || 0)),[items]);
  const totalWorth = useMemo(()=>items.reduce((s, i) => s + fifoItemWorth(i), 0),[items]);
  const totalValue = useMemo(()=>items.reduce((s, i) => s + ((i.stock || 0) * (i.salePrice || 0)), 0),[items]);

  // Reorder Report: low-stock items with the quantity needed to reach Max Level
  const printReorder = () => {
    const rate = i => { const m=meta[i.id]||{}; return m.pRate>0?m.pRate:(i.purchasePrice||0); };
    const rows = filtered.map((i,ix)=>{
      const sq=invReorderQty(i), r=rate(i);
      return [ix+1, i.name||"—", i.code||"—", i.stock||0, i.lowAlert||"—", (i.maxLevel||0)>0?i.maxLevel:"—",
        sq===null?"—":sq, r>0?`${cur} ${fmtAmt(r)}`:"—", meta[i.id]?.pSup||"—", (sq>0&&r>0)?rpMoney(sq*r,cur):"—"];
    });
    const totQty = filtered.reduce((t,i)=>t+(invReorderQty(i)||0),0);
    const totEst = filtered.reduce((t,i)=>t+((invReorderQty(i)||0)*rate(i)),0);
    const subLines = ["Suggested Qty = Max Level − Qty on Hand (items without a Max Level show —)"];
    if (catFilter!=="all") subLines.push(`Category: ${catFilter}`);
    if (search) subLines.push(`Search: "${search}"`);
    openPrintWindow(buildReportHTML({
      title:"Reorder Report", subLines, asOn:true,
      columns:[{label:"#"},{label:"Item"},{label:"SKU / Barcode"},{label:"Qty on Hand",align:"right"},{label:"Reorder Level",align:"right"},
        {label:"Max Level",align:"right"},{label:"Suggested Qty",align:"right"},{label:"Last Rate",align:"right"},{label:"Last Supplier"},{label:"Est. Total",align:"right"}],
      rows,
      totalRow:["",{t:`Total (${filtered.length} items)`,b:true},"","","","",{t:totQty,b:true},"","",{t:rpMoney(totEst,cur),b:true}],
    }),"a4l");
  };

  if (view === "history" && histItem) {
    if (billModal) return (
      <BillDetailPage bill={billModal} cur={cur} type={billModal.type} onBack={()=>setBillModal(null)}/>
    );
    return (
      <StockLedger item={histItem} cur={cur}
        onBack={() => { setView("list"); setHistItem(null); }}
        onViewBill={b => setBillModal(b)}/>
    );
  }

  return (
    <div className="mod">

      {/* Header */}
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:14}}>
        <div>
          <div style={{fontSize:14,fontWeight:600,color:"var(--as-text)"}}>Inventory</div>
          <div style={{fontSize:13,color:"var(--as-text-3)",marginTop:1}}>
            {items.length} items
            {lowStock.length > 0 && (
              <span style={{marginLeft:8,color:C.red[600],fontWeight:600}}>
                · {lowStock.length} low stock
              </span>
            )}
          </div>
        </div>
        <div style={{display:"flex",gap:8,alignItems:"center"}}>
          {/* View tabs */}
          <div style={{display:"flex",border:`1px solid ${C.slate[200]}`,borderRadius:6,overflow:"hidden"}}>
            {[["list","List"],["report","Report"],["damaged","Damaged"],["count","Stock Count"]].map(([v,lbl])=>(
              <button key={v} onClick={()=>setView(v)}
                style={{height:30,padding:"0 12px",border:"none",cursor:"pointer",fontSize:13,
                  fontWeight:view===v?600:400,
                  background:view===v?C.indigo[600]:"#fff",
                  color:view===v?"#fff":C.slate[600]}}>
                {lbl}
              </button>
            ))}
          </div>
          <Btn variant="ghost" onClick={()=>setShowLists(true)}>Categories & Brands</Btn>
          <Btn onClick={()=>{setEditItem(null);setShowForm(true);}}>+ Add Item</Btn>
        </div>
      </div>

      {/* KPI Cards */}
      <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:10,marginBottom:16}}>
        <PremKpi label="Total Items" value={items.length}/>
        <PremKpi label="Low Stock Items" value={lowStock.length}
          valueColor={lowStock.length>0?"#E05252":"#1F2937"}
          sub={lowStock.length>0?"Needs reorder":"All healthy"}/>
        <PremKpi label="Stock Value (Cost)" value={`${cur} ${fmtAmt(totalWorth)}`}
          sub="At average cost"/>
        <PremKpi label="Retail Value" value={`${cur} ${fmtAmt(totalValue)}`}
          valueColor="#00A09D" sub="At sale price"/>
      </div>

      {/* Low stock banner */}
      {lowStock.length > 0 && (
        <div style={{background:"#fef2f2",border:"1px solid #fecaca",borderRadius:6,
          padding:"8px 14px",marginBottom:14,
          display:"flex",alignItems:"center",gap:10}}>
          <span style={{fontSize:14}}>⚠</span>
          <div style={{flex:1}}>
            <span style={{fontSize:13,fontWeight:600,color:C.red[600]}}>Low Stock Alert: </span>
            <span style={{fontSize:13,color:C.red[600]}}>
              {lowStock.map(i=>i.name).join(", ")}
            </span>
          </div>
        </div>
      )}

      {view === "count" ? (
        <StockCountModule items={items} cur={cur} onChanged={reload}/>
      ) : view === "damaged" ? (
        <DamagedStock items={items} cur={cur} onChanged={reload} navigate={navigate}/>
      ) : view === "report" ? (
        <StockReport items={items} cur={cur} totalWorth={totalWorth} totalValue={totalValue}
          onViewHistory={item=>{setHistItem(item);setView("history");}}/>
      ) : (
        <>
          {/* Search + Filter */}
          <div style={{display:"flex",gap:8,marginBottom:14}}>
            <div style={{flex:1,position:"relative"}}>
              <input value={search} onChange={e=>setSearch(e.target.value)}
                placeholder="Search by item name or code…"
                style={{width:"100%",height:32,border:`1px solid ${C.slate[200]}`,borderRadius:6,
                  padding:"0 9px 0 30px",fontSize:13,color:"var(--as-text)",background:"#fff"}}
                onFocus={e=>e.target.style.borderColor=C.indigo[600]}
                onBlur={e=>e.target.style.borderColor=C.slate[200]}/>
              <span style={{position:"absolute",left:9,top:"50%",transform:"translateY(-50%)",
                fontSize:14,color:"var(--as-text-3)"}}>⊕</span>
            </div>
            <select value={catFilter} onChange={e=>setCatFilter(e.target.value)}
              style={{height:32,border:`1px solid ${C.slate[200]}`,borderRadius:6,
                padding:"0 10px",fontSize:13,color:"var(--as-text)",background:"#fff",minWidth:140}}>
              {categories.map(c=>(
                <option key={c} value={c}>{c==="all"?"All Categories":c}</option>
              ))}
            </select>
            <button type="button" onClick={()=>setLowOnly(v=>!v)}
              style={{height:32,padding:"0 12px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,whiteSpace:"nowrap",
                border:`1px solid ${lowOnly?C.red[600]:C.slate[200]}`,background:lowOnly?C.red[600]:"#fff",color:lowOnly?"#fff":C.slate[700]}}>
              Low stock only
            </button>
            <button type="button" onClick={()=>setDeadOnly(v=>!v)} title="Items with stock but no sale for 90+ days"
              style={{height:32,padding:"0 12px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,whiteSpace:"nowrap",
                border:`1px solid ${deadOnly?C.amber[600]:C.slate[200]}`,background:deadOnly?C.amber[600]:"#fff",color:deadOnly?"#fff":C.slate[700]}}>
              Dead stock
            </button>
            <div style={{position:"relative"}}>
              <button type="button" onClick={()=>setColMenu(v=>!v)}
                style={{height:32,padding:"0 12px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,whiteSpace:"nowrap",
                  border:`1px solid ${C.slate[200]}`,background:"#fff",color:"var(--as-text)"}}>
                Columns ▾
              </button>
              {colMenu && (<>
                <div onClick={()=>setColMenu(false)} style={{position:"fixed",inset:0,zIndex:40}}/>
                <div style={{position:"absolute",right:0,top:36,zIndex:41,background:"#fff",border:`1px solid ${C.slate[200]}`,
                  borderRadius:8,boxShadow:"0 8px 24px rgba(0,0,0,0.12)",padding:"8px 12px",minWidth:170}}>
                  {OPT_COLS.map(([k,l])=>(
                    <label key={k} style={{display:"flex",alignItems:"center",gap:8,padding:"5px 0",fontSize:13,color:"var(--as-text)",cursor:"pointer"}}>
                      <input type="checkbox" checked={optCols.includes(k)} onChange={()=>toggleCol(k)}/>{l}
                    </label>))}
                </div>
              </>)}
            </div>
            <PrintBtn onClick={()=>setShowPrint(true)}/>
            {lowOnly && billOpts().reorderToBill && <button type="button" disabled={!filtered.some(i=>(invReorderQty(i)||0)>0)}
              onClick={()=>{ DB.setObj("purchase_prefill",{items:filtered.filter(i=>(invReorderQty(i)||0)>0).map(i=>({itemId:i.id,qty:invReorderQty(i)}))}); navigate&&navigate("sup_bill","supplier"); }}
              style={{height:32,padding:"0 12px",borderRadius:6,cursor:filtered.some(i=>(invReorderQty(i)||0)>0)?"pointer":"default",fontSize:13,fontWeight:600,whiteSpace:"nowrap",
                border:`1px solid ${C.green[600]}`,background:"#fff",color:C.green[600],opacity:filtered.some(i=>(invReorderQty(i)||0)>0)?1:0.5}}>
              Create Purchase Bill
            </button>}
            {lowOnly && <button type="button" onClick={printReorder} disabled={filtered.length===0}
              style={{height:32,padding:"0 12px",borderRadius:6,cursor:filtered.length?"pointer":"default",fontSize:13,fontWeight:600,whiteSpace:"nowrap",
                border:`1px solid ${C.indigo[600]}`,background:"#fff",color:C.indigo[600],opacity:filtered.length?1:0.5}}>
              Reorder Report
            </button>}
          </div>

          {/* Items Table */}
          {filtered.length === 0 ? (
            <Empty icon="📦" msg={items.length===0
              ?"No items yet. Add your first inventory item."
              :"No items match your search."}/>
          ) : (
            <>
            <Tbl
              headers={invHeaders}
              colRight={invRight}
              sort={{keys:invSortKeys,by:sortBy,dir:sortDir,onSort}}>
              {pageRows.map((item,ix)=>{
                const i=pg.from+ix;
                const isLow = (item.lowAlert||0)>0 && (item.stock||0)<=(item.lowAlert||0);
                const isInactive = item.status==="inactive";
                return (
                  <TR key={item.id} style={{background:isInactive?"#fff7ed":(i%2===0?"#fff":"#F9FAFB")}}>
                    <TD muted>{i+1}</TD>

                    {/* Item name — clickable link for history */}
                    <TD>
                      <span onClick={()=>{setHistItem(item);setView("history");}}
                        style={{color:C.indigo[600],fontWeight:600,cursor:"pointer",
                          textDecoration:"underline",textDecorationStyle:"dotted",
                          textUnderlineOffset:3,fontSize:13}}>
                        {item.name}
                      </span>
                      {isInactive && (
                        <span style={{marginLeft:6,fontSize:12,fontWeight:600,color:"#c2410c",
                          background:"#ffedd5",borderRadius:4,padding:"1px 6px"}}>Inactive</span>
                      )}
                    </TD>

                    <TD muted>{item.code||"—"}</TD>
                    {on("category") && <TD>
                      {item.category ? (
                        <span style={{background:C.slate[100],color:"var(--as-text-2)",
                          borderRadius:4,padding:"2px 7px",fontSize:13,fontWeight:500}}>
                          {item.category}
                        </span>
                      ) : "—"}
                    </TD>}
                    {on("brand") && <TD muted>{item.brand||"—"}</TD>}
                    {on("location") && <TD muted>{item.location||"—"}</TD>}
                    {on("unit") && <TD muted>{item.unit||"Pcs"}</TD>}
                    <TD right>{costHidden()?"—":`${cur} ${fmtAmt(item.purchasePrice||0)}`}</TD>
                    {on("lastPurchase") && <TD right muted>{(!costHidden()&&meta[item.id]?.pRate>0)?`${cur} ${fmtAmt(meta[item.id].pRate)}`:"—"}</TD>}
                    {on("sale") && <TD right>{cur} {fmtAmt(item.salePrice||0)}</TD>}
                    {on("margin") && <TD right>{(!costHidden()&&item.salePrice>0&&item.purchasePrice>0)
                      ? (()=>{ const mg=(item.salePrice-item.purchasePrice)/item.salePrice*100; return <span style={{fontWeight:600,color:mg<0?C.red[600]:C.slate[700]}}>{mg.toFixed(1)}%</span>; })()
                      : <span style={{color:C.slate[300]}}>—</span>}</TD>}

                    {/* Stock — red if low */}
                    <TD right>
                      <span style={{
                        fontWeight:600,
                        color: isLow ? C.red[600] : C.slate[800],
                        background: isLow ? "#fef2f2" : "transparent",
                        padding: isLow ? "2px 7px" : "2px 0",
                        borderRadius: isLow ? 4 : 0,
                        fontSize:13,
                      }}>
                        {item.stock||0}
                        {isLow && <span style={{fontSize:12,marginLeft:3}}>⚠</span>}
                      </span>
                    </TD>

                    {on("dmg") && <TD right>{(item.dmgStock||0)>0?<span style={{fontWeight:600,color:C.red[600]}}>{item.dmgStock}</span>:<span style={{color:C.slate[300]}}>—</span>}</TD>}
                    {on("reorder") && <TD right muted>{item.lowAlert||"—"}</TD>}
                    {on("lastSale") && <TD muted>{meta[item.id]?.sDate?fmtDate(meta[item.id].sDate):"—"}</TD>}
                    {hasExpiry && <TD>{(()=>{ const e=meta[item.id]?.exp; if(!e) return <span style={{color:C.slate[300]}}>—</span>;
                      const dd=Math.round((new Date(e+"T00:00:00")-new Date(todayS()+"T00:00:00"))/86400000);
                      return <span style={{fontWeight:600,color:dd<0?C.red[600]:(dd<=30?C.amber[600]:C.slate[700])}}>{fmtDate(e)}{dd<0?" (expired)":""}</span>; })()}</TD>}

                    {lowOnly && <TD right>{(()=>{ const q=invReorderQty(item);
                      return q===null?<span style={{color:C.slate[300]}} title="Set a Max Level in the item to get a suggestion">—</span>
                        :<span style={{fontWeight:700,color:q>0?C.indigo[600]:C.slate[400]}}>{q}</span>; })()}</TD>}

                    <TD>
                      <RowActionsMenu actions={[
                        {label:"Edit", onClick:()=>{setEditItem(item);setShowForm(true);}, bg:C.indigo[50], color:C.indigo[600], guard:false},
                        {label:"Audit", onClick:()=>{setAuditItem(item);setShowAudit(true);}, bg:C.amber[50], color:C.amber[600], guard:false},
                        {label:"Delete", onClick:()=>setDelItem(item), bg:"#fef2f2", color:C.red[600], guard:false},
                      ]}/>
                    </TD>
                  </TR>
                );
              })}
            </Tbl>
            <PagerBar p={pg}/>
            </>
          )}
        </>
      )}

      {/* Print options popup */}
      {showPrint && (
        <InventoryPrintModal items={filtered} cur={cur} search={search} catFilter={catFilter}
          onClose={()=>setShowPrint(false)}/>
      )}

      {/* Add/Edit Modal */}
      {showForm && (
        <ItemFormModal
          editItem={editItem}
          cur={cur}
          onClose={()=>{setShowForm(false);setEditItem(null);}}
          onSaved={reload}/>
      )}

      {delItem && <ItemDeleteModal item={delItem} onClose={()=>setDelItem(null)} onDone={()=>{ setDelItem(null); reload(); }}/>}
      {showLists && <ListManagerModal onClose={()=>setShowLists(false)} onChanged={reload}/>}

      {/* Audit Modal */}
      {showAudit && auditItem && (
        <AuditModal
          item={auditItem}
          cur={cur}
          onClose={()=>{setShowAudit(false);setAuditItem(null);}}
          onSaved={reload}/>
      )}
    </div>
  );
}


// ── INVENTORY PRINT OPTIONS POPUP ─────────────────────────────
// Opens when Print is clicked on the Inventory page. Lists every column the
// Inventory module can show (List view + Report view) with a tick box each, so
// the user sees exactly what will appear on the printout before it is created.
const INV_PRINT_COLS = [
  {key:"sno",           label:"#",               hint:"Serial number",                 on:true},
  {key:"name",          label:"Item Name",          hint:"Name of the item",              on:true},
  {key:"code",          label:"SKU / Barcode",      hint:"Item code / barcode",           on:true},
  {key:"category",      label:"Category",           hint:"Item category",                 on:true},
  {key:"brand",         label:"Brand",              hint:"Brand / make",                  on:false},
  {key:"location",      label:"Location",           hint:"Shelf / rack",                  on:false},
  {key:"unit",          label:"Unit",               hint:"Pcs, Kg, Box …",                on:true},
  {key:"purchasePrice", label:"Avg Cost",           hint:"Average cost of stock on hand",            on:true,  align:"right"},
  {key:"lastPurchase",  label:"Last Purchase",      hint:"Rate on the latest Purchase Bill", on:false, align:"right"},
  {key:"salePrice",     label:"Sale Price",         hint:"Selling price",                 on:true,  align:"right"},
  {key:"margin",        label:"Margin %",           hint:"(Sale − Avg Cost) ÷ Sale",      on:false, align:"right"},
  {key:"stock",         label:"Qty on Hand",        hint:"Quantity in hand",              on:true,  align:"right"},
  {key:"alert",         label:"Reorder Level",      hint:"Low-stock alert level",         on:true,  align:"right"},
  {key:"worth",         label:"Stock Value (Cost)", hint:"Stock × purchase price",        on:false, align:"right"},
  {key:"value",         label:"Retail Value",        hint:"Stock × sale price",            on:false, align:"right"},
  {key:"lastSale",      label:"Last Sale",          hint:"Date of the latest sale",       on:false},
  {key:"expiry",        label:"Nearest Expiry",     hint:"Soonest expiry with stock",     on:false},
  {key:"status",        label:"Status",             hint:"OK / Low stock / Inactive",     on:false},
];


function InventoryPrintModal({ items, cur, search, catFilter, onClose }) {
  const storeKey = "aryana_inv_print_cols";
  const [sel, setSel] = useState(()=>{
    try{
      const saved = JSON.parse(localStorage.getItem(storeKey)||"null");
      if (Array.isArray(saved)) {
        const ok = saved.filter(k=>INV_PRINT_COLS.some(c=>c.key===k));
        if (ok.length) return ok;
      }
    }catch(e){}
    return INV_PRINT_COLS.filter(c=>c.on).map(c=>c.key);
  });
  const toggle = k => setSel(s=>s.includes(k) ? s.filter(x=>x!==k) : [...s,k]);
  const chosen = INV_PRINT_COLS.filter(c=>sel.includes(c.key)); // always printed in the canonical column order

  const doPrint = () => {
    if (!chosen.length) return;
    try{ localStorage.setItem(storeKey, JSON.stringify(sel)); }catch(e){}

    const stockOf = i => i.stock||0;
    const meta = invMeta();
    const isLowItem = i => stockOf(i)<0 || ((i.lowAlert||0)>0 && stockOf(i)<=(i.lowAlert||0));
    const cellFor = (key, i, idx) => {
      switch(key){
        case "sno":           return idx+1;
        case "name":          return i.name||"—";
        case "code":          return i.code||"—";
        case "category":      return i.category||"—";
        case "brand":         return i.brand||"—";
        case "location":      return i.location||"—";
        case "lastPurchase":  return meta[i.id]?.pRate>0 ? `${cur} ${fmtAmt(meta[i.id].pRate)}` : "—";
        case "margin":        return (i.salePrice>0&&i.purchasePrice>0) ? `${(((i.salePrice-i.purchasePrice)/i.salePrice)*100).toFixed(1)}%` : "—";
        case "lastSale":      return meta[i.id]?.sDate ? fmtDate(meta[i.id].sDate) : "—";
        case "expiry":        return meta[i.id]?.exp ? fmtDate(meta[i.id].exp) : "—";
        case "unit":          return i.unit||"Pcs";
        case "purchasePrice": return `${cur} ${fmtAmt(i.purchasePrice||0)}`;
        case "salePrice":     return `${cur} ${fmtAmt(i.salePrice||0)}`;
        case "stock":         return stockOf(i);
        case "alert":         return i.lowAlert||"—";
        case "worth":         return rpMoney(fifoItemWorth(i), cur);
        case "value":         return rpMoney(stockOf(i)*(i.salePrice||0), cur);
        case "status":        return i.status==="inactive" ? "Inactive" : (isLowItem(i) ? "Low Stock" : "OK");
        default:              return "";
      }
    };
    const rows = items.map((i,idx)=>chosen.map(c=>cellFor(c.key,i,idx)));

    const totStock = items.reduce((s,i)=>s+stockOf(i),0);
    const totWorth = items.reduce((s,i)=>s+fifoItemWorth(i),0);
    const totValue = items.reduce((s,i)=>s+stockOf(i)*(i.salePrice||0),0);
    const totalRow = chosen.map(c=>{
      if (c.key==="name")  return {t:`Total (${items.length} items)`,b:true};
      if (c.key==="stock") return {t:totStock,b:true};
      if (c.key==="worth") return {t:rpMoney(totWorth,cur),b:true};
      if (c.key==="value") return {t:rpMoney(totValue,cur),b:true};
      return "";
    });
    if (!chosen.some(c=>c.key==="name")) totalRow[0] = {t:`Total (${items.length} items)`,b:true};

    const subLines = [];
    if (catFilter && catFilter!=="all") subLines.push(`Category: ${catFilter}`);
    if (search) subLines.push(`Search: "${search}"`);

    openPrintWindow(buildReportHTML({
      title:"Inventory List",
      subLines,
      asOn:true,
      columns:chosen.map(c=>({label:c.label, align:c.align})),
      rows,
      totalRow,
    }), chosen.length>9 ? "a4l" : "a4");
    onClose();
  };

  return (
    <Modal title="Print Inventory — Choose What To Print" onClose={onClose} width={560}>
      <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:12,lineHeight:1.5}}>
        Tick the columns you want on the printed Inventory List. Everything the Inventory module shows is listed here.
      </div>

      <div style={{display:"flex",alignItems:"center",gap:14,marginBottom:10}}>
        <span style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{chosen.length} of {INV_PRINT_COLS.length} selected</span>
        <span onClick={()=>setSel(INV_PRINT_COLS.map(c=>c.key))}
          style={{fontSize:13,color:"#2563eb",cursor:"pointer",fontWeight:600}}>Select All</span>
        <span onClick={()=>setSel([])}
          style={{fontSize:13,color:"var(--as-text-2)",cursor:"pointer",fontWeight:600}}>Clear</span>
      </div>

      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8,marginBottom:14}}>
        {INV_PRINT_COLS.map(c=>{
          const on = sel.includes(c.key);
          return (
            <label key={c.key}
              style={{display:"flex",alignItems:"center",gap:10,padding:"8px 10px",borderRadius:8,cursor:"pointer",
                border:`1px solid ${on?"#93c5fd":C.slate[200]}`,background:on?"#eff6ff":"#fff"}}>
              <input type="checkbox" checked={on} onChange={()=>toggle(c.key)}
                style={{width:16,height:16,accentColor:"#2563eb",cursor:"pointer",flexShrink:0}}/>
              <span style={{minWidth:0}}>
                <span style={{display:"block",fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{c.label}</span>
                <span style={{display:"block",fontSize:12,color:"var(--as-text-3)"}}>{c.hint}</span>
              </span>
            </label>
          );
        })}
      </div>

      <div style={{background:C.slate[50],border:`1px solid ${C.slate[200]}`,borderRadius:8,
        padding:"8px 12px",fontSize:13,color:"var(--as-text-2)",marginBottom:16,lineHeight:1.5}}>
        <b>{items.length}</b> item{items.length!==1?"s":""} will be printed
        {catFilter && catFilter!=="all" ? <> · Category: <b>{catFilter}</b></> : null}
        {search ? <> · Search: <b>"{search}"</b></> : null}
        {chosen.length>9 ? <> · Printed in landscape (many columns)</> : null}
      </div>

      <div style={{display:"flex",justifyContent:"flex-end",gap:10,alignItems:"center"}}>
        <Btn onClick={onClose} variant="ghost" size="md">Cancel</Btn>
        <PrintBtn onClick={doPrint} disabled={!chosen.length || !items.length}/>
      </div>
    </Modal>
  );
}


// ── ITEM FORM MODAL ───────────────────────────────────────────
function ItemFormModal({ editItem, cur, onClose, onSaved }) {
  const isEdit = !!editItem;

  // useRef — no re-render on type → keyboard NEVER closes
  const nameRef     = useRef(editItem?.name                    || "");
  const codeRef     = useRef(editItem?.code                    || "");
  const [category,setCategory] = useState(editItem?.category || "");
  const [brand,setBrand]       = useState(editItem?.brand    || "");
  const [canOpen] = useState(()=>!isEdit || canEditOpening(editItem));     // opening stock can be corrected until the item has a transaction
  const alertRef    = useRef(editItem ? (editItem.lowAlert?.toString() || "") : (parseFloat(DB.getObj("company").defaultLowAlert)>0 ? String(parseFloat(DB.getObj("company").defaultLowAlert)) : ""));
  const openRef     = useRef(isEdit&&(editItem.openingStock||0)>0 ? String(editItem.openingStock) : "");
  const locRef      = useRef(editItem?.location    || "");
  const descRef     = useRef(editItem?.description || "");
  const maxRef      = useRef(editItem?.maxLevel ? String(editItem.maxLevel) : "");
  const openExpRef  = useRef(editItem?.openingExpiry || "");
  const [trackExp, setTrackExp] = useState(!!editItem?.trackExpiry);

  // Purchase/Sale price kept as light state too (in addition to the ref) so the
  // live margin indicator can update — everything else stays ref-only/uncontrolled.
  const [purPrice, setPurPrice] = useState((isEdit&&canOpen&&(editItem.openingStock||0)>0 ? editItem.openingCost : editItem?.purchasePrice)?.toString() || "");
  const [salPrice, setSalPrice] = useState(editItem?.salePrice?.toString()    || "");
  const [wsPrice, setWsPrice] = useState(editItem?.wholesalePrice>0 ? String(editItem.wholesalePrice) : "");
  const [spPrice, setSpPrice] = useState(editItem?.specialPrice>0 ? String(editItem.specialPrice) : "");

  // useState only for dropdowns (they control UI render)
  const [unit,   setUnit]   = useState(editItem?.unit   || "Pcs");
  const [status, setStatus] = useState(editItem?.status || "active");
  const [err,    setErr]    = useState("");

  const UNITS = ["Pcs","Kg","Box","Liter","Meter","Dozen","Pack","Set","Ton","Gram"];

  const pur = parseFloat(purPrice)||0;
  const sal = parseFloat(salPrice)||0;
  const margin = (pur>0 && sal>0) ? Math.round(((sal-pur)/sal)*100) : null;

  const save = () => {
    const name = nameRef.current.trim();
    const code = codeRef.current.trim();
    if (!name)                                    { setErr("Item name is required");     return; }
    if (!purPrice||isNaN(parseFloat(purPrice)))   { setErr("Purchase price required");   return; }
    if (!salPrice||isNaN(parseFloat(salPrice)))   { setErr("Sale price required");       return; }

    const inv = DB.get("inventory");
    const dupName = inv.find(i=>normItemName(i.name)===normItemName(name) && i.id!==editItem?.id);
    if (dupName) { setErr(`This item name is already taken: ${dupName.name}`); return; }
    if (canOpen && (parseFloat(openRef.current)||0)<0) { setErr("Opening stock cannot be negative"); return; }
    if (canOpen && trackExp && (parseFloat(openRef.current)||0)>0 && !openExpRef.current) { setErr("Enter the expiry date of the opening stock"); return; }
    if (isEdit && canOpen && (parseFloat(openRef.current)||0)>0 && !(pur>0)) { setErr("Enter the opening cost (Purchase Price)"); return; }
    if (code) {
      const dupCode = inv.find(i=>i.code?.trim().toLowerCase()===code.toLowerCase() && i.id!==editItem?.id);
      if (dupCode) { setErr(`This code/barcode is already used by: ${dupCode.name}`); return; }
    }
    if (isEdit) {
      const idx = inv.findIndex(i=>i.id===editItem.id);
      if (idx!==-1) {
        inv[idx] = {
          ...inv[idx],
          name,
          code:          codeRef.current.trim(),
          category:      category.trim(),
          unit, status,
          purchasePrice: editItem.purchasePrice, // locked — only changes via real Purchase Bill transactions
          salePrice:     sal,
          wholesalePrice: Math.max(0,parseFloat(wsPrice)||0),
          specialPrice:   Math.max(0,parseFloat(spPrice)||0),
          lowAlert:      parseFloat(alertRef.current)||0,
          brand:         brand.trim(),
          location:      locRef.current.trim(),
          description:   descRef.current.trim(),
          maxLevel:      parseFloat(maxRef.current)||0,
          trackExpiry:   trackExp,
          ...(canOpen ? {openingStock:Math.max(0,parseFloat(openRef.current)||0), openingCost:pur||0, openingExpiry:trackExp?openExpRef.current:"", purchasePrice:pur||inv[idx].purchasePrice} : {}),
        };
      }
      DB.set("inventory", inv);
      logPriceChange(editItem.id, editItem.salePrice, sal, "Item edit");
      if (canOpen) {
        // Rebuild the opening-stock entry from the corrected quantity, then recompute stock and cost
        const oq=Math.max(0,parseFloat(openRef.current)||0);
        const all=DB.get("stock_movements")||[]; const oldOpen=all.find(m=>m.itemId===editItem.id&&m.source==="opening");
        DB.set("stock_movements",all.filter(m=>!(m.itemId===editItem.id&&m.source==="opening")));
        if (oq>0) stockMovement({itemId:editItem.id,type:"in",qty:oq,source:"opening",sourceNo:"OPEN",note:"Opening Stock",
          date:oldOpen?.date||todayS(),...(oldOpen?.createdAt?{createdAt:oldOpen.createdAt}:{})});
        recomputeItemCost(editItem.id);
      }
    } else {
      const openQty = parseFloat(openRef.current)||0;
      const newItem = {
        id: genId(),
        name,
        code:          codeRef.current.trim(),
        category:      category.trim(),
        unit, status,
        purchasePrice: pur,
        salePrice:     sal,
        wholesalePrice: Math.max(0,parseFloat(wsPrice)||0),
        specialPrice:   Math.max(0,parseFloat(spPrice)||0),
        lowAlert:      parseFloat(alertRef.current)||0,
        brand:         brand.trim(),
        location:      locRef.current.trim(),
        description:   descRef.current.trim(),
        maxLevel:      parseFloat(maxRef.current)||0,
        trackExpiry:   trackExp,
        openingExpiry: trackExp ? openExpRef.current : "",
        stock:         0, // always 0 — stockMovement adds
        openingStock:  parseFloat(openRef.current)||0, // immutable — recomputeItemCost's seed, never touched again
        openingCost:   pur,                             // immutable — recomputeItemCost's seed, never touched again
        createdAt:     new Date().toISOString(),
      };
      inv.push(newItem);
      DB.set("inventory", inv);
      logPriceChange(newItem.id, null, sal, "Item created");
      if (openQty>0) {
        stockMovement({
          itemId:newItem.id, type:"in", qty:openQty,
          source:"opening", sourceNo:"OPEN",
          note:"Opening Stock", date:todayS(),
        });
        recomputeItemCost(newItem.id);
      }
    }
    onSaved(); onClose();
  };

  const fieldStyle = {
    width:"100%", height:36,
    border:`1px solid ${C.slate[200]}`, borderRadius:8,
    padding:"0 12px", fontSize:13,
    color:"var(--as-text)", background:"#F9FAFB",
    transition:"border-color 0.15s, box-shadow 0.15s, background 0.15s",
  };
  const onFocus = e=>{ e.target.style.borderColor=C.indigo[500]; e.target.style.boxShadow="0 0 0 3px rgba(99,102,241,0.12)"; e.target.style.background="#fff"; };
  const onBlur  = e=>{ e.target.style.borderColor=C.slate[200];  e.target.style.boxShadow="none"; e.target.style.background="#F9FAFB"; };

  const field = { marginBottom:16 };
  const lbl   = { fontSize:13, fontWeight:600, color:"var(--as-text)", marginBottom:6, display:"block" };
  const sectionLbl = (label) => (
    <div style={{fontSize:13,fontWeight:700,color:C.indigo[600],
      textTransform:"uppercase",letterSpacing:"0.5px",
      paddingBottom:8,marginBottom:16,borderBottom:`1px solid ${C.slate[100]}`}}>
      {label}
    </div>
  );

  return (
    <Modal
      title={
        <span style={{display:"flex",alignItems:"center",gap:9}}>
          <span style={{width:8,height:8,borderRadius:"50%",background:C.indigo[600],flexShrink:0}}/>
          <span style={{fontSize:13,fontWeight:700,letterSpacing:"0.4px",textTransform:"uppercase",color:"var(--as-text)"}}>
            {isEdit?"Edit Item":"Add New Item / Product"}
          </span>
        </span>
      }
      onClose={onClose} width={860}>

      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"0 32px"}}>

        {/* ── LEFT COLUMN — Item Details ── */}
        <div>
          {sectionLbl("Item Details")}

          <div style={field}>
            <label style={lbl}>Item Name <span style={{color:C.red[500]}}>*</span></label>
            <input defaultValue={nameRef.current} onChange={e=>nameRef.current=e.target.value}
              placeholder="e.g. Sugar 1Kg / Cooking Oil" style={fieldStyle} onFocus={onFocus} onBlur={onBlur}/>
          </div>

          <div style={field}>
            <label style={lbl}>SKU / Barcode</label>
            <input defaultValue={codeRef.current} onChange={e=>codeRef.current=e.target.value}
              placeholder="Scan or enter code" style={fieldStyle} onFocus={onFocus} onBlur={onBlur}/>
          </div>

          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:12}}>
            <div>
              <label style={lbl}>Category</label>
              <ListSelect kind="category" value={category} onChange={setCategory} style={fieldStyle} onFocus={onFocus} onBlur={onBlur}/>
            </div>
            <div>
              <label style={lbl}>Unit</label>
              <select value={unit} onChange={e=>setUnit(e.target.value)} style={fieldStyle}>
                {UNITS.map(u=><option key={u}>{u}</option>)}
              </select>
            </div>
            <div>
              <label style={lbl}>Status</label>
              <select value={status} onChange={e=>setStatus(e.target.value)}
                style={{...fieldStyle, color:status==="active"?C.green[600]:"#c2410c", fontWeight:600,
                  background:status==="active"?"#f0fdf4":"#fff7ed"}}>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </div>
          </div>

          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12,marginTop:16}}>
            <div>
              <label style={lbl}>Brand</label>
              <ListSelect kind="brand" value={brand} onChange={setBrand} style={fieldStyle} onFocus={onFocus} onBlur={onBlur}/>
            </div>
            <div>
              <label style={lbl}>Location</label>
              <input defaultValue={locRef.current} onChange={e=>locRef.current=e.target.value}
                placeholder="Shelf / Rack" style={fieldStyle} onFocus={onFocus} onBlur={onBlur}/>
            </div>
          </div>
          <div style={{marginTop:16}}>
            <label style={lbl}>Description</label>
            <input defaultValue={descRef.current} onChange={e=>descRef.current=e.target.value}
              style={fieldStyle} onFocus={onFocus} onBlur={onBlur}/>
          </div>
        </div>

        {/* ── RIGHT COLUMN — Pricing & Stock ── */}
        <div>
          {sectionLbl("Pricing & Stock")}

          <div style={{display:"grid", gridTemplateColumns:"1fr 1fr", gap:12, marginBottom:16}}>
            <div>
              <label style={{...lbl,display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                <span>{isEdit&&canOpen?"Opening Cost":"Purchase Price"}</span>
                {isEdit && !canOpen && <span style={{fontSize:12,fontWeight:500,color:"var(--as-text-3)"}}>via Purchase Bill</span>}
              </label>
              <input value={purPrice} onChange={e=>{if(canOpen)setPurPrice(e.target.value);}}
                placeholder="0.00" type="number" disabled={!canOpen}
                style={{...fieldStyle, ...(!canOpen?{background:C.slate[100],color:"var(--as-text-2)",cursor:"not-allowed"}:{})}}
                onFocus={!canOpen?undefined:onFocus} onBlur={!canOpen?undefined:onBlur}/>
            </div>
            <div>
              <label style={{...lbl,display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                <span>Sale Price</span>
                {margin!==null && (
                  <span style={{fontSize:12.5,fontWeight:700,color:margin>=0?C.green[600]:C.red[600]}}>
                    Margin: {margin}%
                  </span>
                )}
              </label>
              <input value={salPrice} onChange={e=>{setSalPrice(e.target.value);}}
                placeholder="0.00" type="number" style={fieldStyle} onFocus={onFocus} onBlur={onBlur}/>
            </div>
          </div>

          {billOpts().priceLevels && (
            <div style={{display:"grid", gridTemplateColumns:"1fr 1fr", gap:12}}>
              <div>
                <label style={lbl}>Wholesale Price (optional)</label>
                <input value={wsPrice} onChange={e=>setWsPrice(e.target.value)} placeholder="Same as Sale Price" type="number" min={0} style={fieldStyle} onFocus={onFocus} onBlur={onBlur}/>
              </div>
              <div>
                <label style={lbl}>Special Price (optional)</label>
                <input value={spPrice} onChange={e=>setSpPrice(e.target.value)} placeholder="Same as Sale Price" type="number" min={0} style={fieldStyle} onFocus={onFocus} onBlur={onBlur}/>
              </div>
            </div>)}

          <div style={{display:"grid", gridTemplateColumns:"1fr 1fr", gap:12}}>
            {canOpen ? (
              <div>
                <label style={lbl}>Opening Stock Qty</label>
                <input defaultValue={openRef.current} onChange={e=>openRef.current=e.target.value}
                  placeholder="0" type="number" style={fieldStyle} onFocus={onFocus} onBlur={onBlur}/>
              </div>
            ) : (
              <div>
                <label style={lbl}>Opening Stock</label>
                <div style={{...fieldStyle,display:"flex",alignItems:"center",background:C.slate[100],color:"var(--as-text-2)"}}>{editItem.openingStock||0} (locked)</div>
              </div>
            )}
            <div>
              <label style={lbl}>Reorder Level</label>
              <input defaultValue={alertRef.current} onChange={e=>alertRef.current=e.target.value}
                placeholder="5" type="number" style={fieldStyle} onFocus={onFocus} onBlur={onBlur}/>
            </div>
            <div>
              <label style={lbl}>Max Level</label>
              <input defaultValue={maxRef.current} onChange={e=>maxRef.current=e.target.value}
                placeholder="0" type="number" style={fieldStyle} onFocus={onFocus} onBlur={onBlur}/>
            </div>
          </div>

          <div style={{marginTop:16}}>
            <label style={{display:"flex",alignItems:"center",gap:8,fontSize:13,fontWeight:600,color:"var(--as-text)",cursor:"pointer"}}>
              <input type="checkbox" checked={trackExp} onChange={e=>setTrackExp(e.target.checked)}/>
              Track Expiry
            </label>
            {trackExp && canOpen && (
              <div style={{marginTop:10}}>
                <label style={lbl}>Opening Stock Expiry</label>
                <input type="date" defaultValue={openExpRef.current} onChange={e=>openExpRef.current=e.target.value} style={fieldStyle}/>
              </div>
            )}
            {isEdit && !canOpen && (
              <div style={{fontSize:12.5,color:"var(--as-text-3)",marginTop:8}}>Opening stock is locked because this item already has transactions. Use Audit to correct the count.</div>
            )}
          </div>
        </div>
      </div>

      <ErrBox msg={err}/>
      <div style={{display:"flex", gap:8, justifyContent:"flex-end", marginTop:20,
        paddingTop:16,borderTop:`1px solid ${C.slate[100]}`}}>
        <Btn onClick={onClose} variant="ghost">Cancel</Btn>
        <Btn onClick={save}>{isEdit?"Save Changes":"Save Item"}</Btn>
      </div>
    </Modal>
  );
}


// ── AUDIT MODAL ───────────────────────────────────────────────
// ── PRICE HISTORY ─────────────────────────────────────────────
// Every change of an item's SALE price is logged (Item form, Purchase Bill, Purchase Bill edit). Purchase rates come from the bills themselves.
export function logPriceChange(itemId,oldV,newV,source,sourceNo){
  const o=(oldV===null||oldV===undefined||oldV==="")?null:Number(oldV), n=Number(newV);
  if(!(n>=0)) return;
  if(o!==null && Math.abs(o-n)<0.0001) return;
  const log=DB.get("price_history")||[];
  log.push({id:genId(),itemId,field:"salePrice",old:o,new:n,source:source||"",sourceNo:sourceNo||"",date:todayS(),createdAt:new Date().toISOString()});
  DB.set("price_history",log);
}


function PriceHistoryPanel({item,cur}){
  const [kind,setKind]=useState("all");
  const events=useMemo(()=>{
    const ev=[];
    (DB.get("bills")||[]).filter(b=>b.type==="purchase").forEach(b=>(b.items||[]).forEach(it=>{
      if(it.itemId===item.id) ev.push({kind:"purchase",date:b.date,at:b.createdAt||b.date,ref:`Purchase Bill #${b.no}`,party:b.supplierName||"",qty:it.qty,value:fifoNum(it.rate ?? it.cp),old:null});
    }));
    (DB.get("price_history")||[]).forEach(p=>{
      if(p.itemId===item.id) ev.push({kind:"sale",date:p.date,at:p.createdAt||p.date,ref:p.sourceNo?`${p.source} #${p.sourceNo}`:p.source,party:"",qty:"",value:p.new,old:p.old});
    });
    ev.sort((a,b)=>String(a.at).localeCompare(String(b.at)));
    let last=null; ev.forEach(e=>{ if(e.kind==="purchase"){ e.old=last; last=e.value; } });
    return ev.reverse();
  },[item.id]);
  const shown=useMemo(()=>events.filter(e=>kind==="all"||e.kind===kind),[events,kind]);
  const pg=usePaging(shown.length,kind);
  const rowsP=shown.slice(pg.from,pg.to);
  const pur=events.filter(e=>e.kind==="purchase").map(e=>e.value).filter(v=>v>0);
  const chg=e=>{
    if(e.old===null||e.old===undefined) return <span style={{color:C.slate[300]}}>—</span>;
    const d=e.value-e.old; if(Math.abs(d)<0.0001) return <span style={{color:"var(--as-text-3)"}}>No change</span>;
    const pct=e.old>0?` (${d>0?"+":""}${(d/e.old*100).toFixed(1)}%)`:"";
    const good=e.kind==="sale"?d>0:d<0;
    return <span style={{fontWeight:600,color:good?C.green[600]:C.red[600]}}>{d>0?"+":"−"}{cur} {fmtAmt(Math.abs(d))}{pct}</span>;
  };
  const doPrint=()=>{
    openPrintWindow(buildReportHTML({
      title:"Price History", details:{heading:"Item Details",name:`Name: ${item.name}`,lines:[item.code?`Code: ${item.code}`:""]},
      columns:[{label:"#"},{label:"Date & Time"},{label:"Type"},{label:"Ref No."},{label:"Supplier"},{label:"Qty",align:"right"},{label:"Old",align:"right"},{label:"New / Rate",align:"right"}],
      rows:shown.map((e,i)=>[i+1,fmtDateTime(e.date,e.at),e.kind==="purchase"?"Purchase Rate":"Sale Price",e.ref||"—",e.party||"—",e.qty===""?"—":e.qty,
        e.old===null||e.old===undefined?"—":`${cur} ${fmtAmt(e.old)}`,`${cur} ${fmtAmt(e.value)}`]),
    }),"a4");
  };
  return (
    <div>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10,marginBottom:14}}>
        <PremKpi label="Current Sale Price" value={`${cur} ${fmtAmt(item.salePrice||0)}`} valueColor="#00A09D"/>
        <PremKpi label="Last Purchase Rate" value={pur.length?`${cur} ${fmtAmt(events.find(e=>e.kind==="purchase").value)}`:"—"}/>
        <PremKpi label="Lowest Purchase Rate" value={pur.length?`${cur} ${fmtAmt(Math.min(...pur))}`:"—"}/>
        <PremKpi label="Highest Purchase Rate" value={pur.length?`${cur} ${fmtAmt(Math.max(...pur))}`:"—"}/>
      </div>
      <div style={{display:"flex",gap:8,alignItems:"center",marginBottom:12,flexWrap:"wrap"}}>
        {[["all","All"],["purchase","Purchase Rate"],["sale","Sale Price"]].map(([k,l])=>(
          <button key={k} type="button" onClick={()=>setKind(k)}
            style={{height:30,padding:"0 14px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
              border:`1px solid ${kind===k?C.indigo[600]:C.slate[200]}`,background:kind===k?C.indigo[600]:"#fff",color:kind===k?"#fff":C.slate[700]}}>{l}</button>
        ))}
        <div style={{flex:1}}/>
        <span style={{fontSize:13,color:"var(--as-text-3)"}}>{shown.length} record{shown.length!==1?"s":""}</span>
        <PrintBtn onClick={doPrint} disabled={!shown.length}/>
      </div>
      {shown.length===0 ? <Empty icon="📈" msg="No price records yet. Purchase rates and sale-price changes appear here."/> : (<>
        <Tbl headers={["#","Date & Time","Type","Ref No.","Supplier","Qty","Old","New / Rate","Change"]} colRight={[5,6,7,8]}>
          {rowsP.map((e,ix)=>(
            <TR key={ix} style={{background:ix%2===0?"#fff":"#F9FAFB"}}>
              <TD muted>{pg.from+ix+1}</TD>
              <TD muted>{fmtDateTime(e.date,e.at)}</TD>
              <TD><span style={{fontSize:12.5,fontWeight:600,borderRadius:4,padding:"2px 8px",
                background:e.kind==="purchase"?C.indigo[50]:"#ecfdf5",color:e.kind==="purchase"?C.indigo[600]:C.green[600]}}>{e.kind==="purchase"?"Purchase Rate":"Sale Price"}</span></TD>
              <TD>{e.ref||"—"}</TD>
              <TD muted>{e.party||"—"}</TD>
              <TD right muted>{e.qty===""?"—":e.qty}</TD>
              <TD right muted>{e.old===null||e.old===undefined?"—":`${cur} ${fmtAmt(e.old)}`}</TD>
              <TD right bold>{cur} {fmtAmt(e.value)}</TD>
              <TD right>{chg(e)}</TD>
            </TR>
          ))}
        </Tbl>
        <PagerBar p={pg}/>
      </>)}
    </div>
  );
}


// ── STOCK COUNT (physical stock) ──────────────────────────────
// A count sheet is BLIND: the counter sees only the item and types what is on the shelf, never the system quantity.
// Posting compares with the system stock at that moment and books the difference as audit adjustments ("Count Correction").
const nextCountNo=()=>{ const mx=(DB.get("stock_counts")||[]).reduce((m,c)=>Math.max(m,parseInt(String(c.no||"").replace(/\D/g,""),10)||0),0); return "SC-"+String(mx+1).padStart(3,"0"); };

const itemUnitCost=i=>fifoNum(i.cp)||fifoNum(i.purchasePrice)||0;

const countNorm=l=>{ const v=parseFloat(l.counted); return (l.counted===""||l.counted===null||l.counted===undefined||isNaN(v))?null:Math.max(0,v); };


function countDiffRows(count){
  const inv=DB.get("inventory")||[]; const rows=[]; let uncounted=0, missing=0;
  (count.lines||[]).forEach(l=>{
    const it=inv.find(i=>i.id===l.itemId);
    if(!it){ missing++; return; }
    const c=countNorm(l);
    if(c===null){ uncounted++; return; }
    const sys=it.stock||0, v=Math.round((c-sys)*1e6)/1e6, cost=itemUnitCost(it);
    rows.push({itemId:it.id,name:it.name,code:it.code||"",unit:it.unit||"",system:sys,counted:c,variance:v,cost,value:v*cost});
  });
  return {rows,uncounted,missing};
}


function postStockCount(countId){
  const counts=DB.get("stock_counts")||[]; const cnt=counts.find(c=>c.id===countId);
  if(!cnt) return {ok:false,error:"Count not found."};
  if(cnt.status==="posted") return {ok:false,error:"This count is already posted."};
  const {rows}=countDiffRows(cnt); const diffs=rows.filter(r=>Math.abs(r.variance)>1e-9);
  const at=new Date().toISOString(); const plans={};
  // every removal is checked against the FIFO lots first, so nothing is written unless all of it can be posted
  for(const r of diffs){
    if(r.variance<0){
      const p=fifoPlan({itemId:r.itemId,qty:-r.variance,cutoff:at,oldAlloc:[]});
      if(!p.ok) return {ok:false,error:`${r.name}: only ${p.available} available in stock lots, cannot remove ${-r.variance}. Nothing was posted.`};
      plans[r.itemId]=p;
    }
  }
  const bak={mv:JSON.parse(JSON.stringify(DB.get("stock_movements")||[])),inv:JSON.parse(JSON.stringify(DB.get("inventory")||[]))};
  try{
    dbBatch(()=>diffs.forEach(r=>{
      const extra=r.variance<0?{lots:plans[r.itemId].lots,reasonType:"Count Correction"}:{lotCost:r.cost,reasonType:"Count Correction"};
      stockMovement({itemId:r.itemId,type:r.variance<0?"out":"in",qty:Math.abs(r.variance),source:"audit",sourceId:cnt.id,sourceNo:cnt.no,
        note:`Audit: Count Correction — ${cnt.no}`,date:todayS(),createdAt:at,extra});
      recomputeItemCost(r.itemId);
    }));
  }catch(e){
    DB.set("stock_movements",bak.mv); DB.set("inventory",bak.inv);
    diffs.forEach(r=>{ try{ recomputeItemCost(r.itemId); }catch(e2){} });
    return {ok:false,error:"Posting failed and was rolled back. Nothing was changed."};
  }
  const lines=(cnt.lines||[]).map(l=>{ const r=rows.find(x=>x.itemId===l.itemId); return r?{itemId:l.itemId,name:r.name,code:r.code,unit:r.unit,counted:r.counted,system:r.system,variance:r.variance,cost:r.cost}:{...l,counted:countNorm(l)}; });
  Object.assign(cnt,{status:"posted",postedAt:at,postedDate:todayS(),lines,adjustments:diffs.length});
  DB.set("stock_counts",counts);
  return {ok:true,adjusted:diffs.length};
}


function StockCountModule({items,cur,onChanged}){
  const [counts,setCounts]=useState(()=>DB.get("stock_counts")||[]);
  const [openId,setOpenId]=useBackState(null);
  const [showNew,setShowNew]=useState(false);
  const [delId,setDelId]=useState(null);
  const [scope,setScope]=useState("all");
  const [note,setNote]=useState("");
  const [err,setErr]=useState("");
  const refresh=()=>setCounts([...(DB.get("stock_counts")||[])]);
  const cats=useMemo(()=>[...new Set(items.map(i=>i.category).filter(Boolean))].sort((a,b)=>a.localeCompare(b)),[items]);
  const open=counts.find(c=>c.id===openId);
  if(open) return <CountSheet key={open.id} count={open} cur={cur}
    onBack={()=>{ refresh(); setOpenId(null); }} onChanged={()=>{ refresh(); onChanged(); }}/>;

  const create=()=>{
    const pool=items.filter(i=>i.status!=="inactive"&&(scope==="all"||i.category===scope)).sort((a,b)=>String(a.name).localeCompare(String(b.name)));
    if(!pool.length){ setErr("There are no active items in this selection."); return; }
    const c={id:genId(),no:nextCountNo(),date:todayS(),createdAt:new Date().toISOString(),status:"draft",
      scope:scope==="all"?"All items":`Category: ${scope}`,note:note.trim(),
      lines:pool.map(i=>({itemId:i.id,name:i.name,code:i.code||"",unit:i.unit||"",counted:null}))};
    const all=DB.get("stock_counts")||[]; all.push(c); DB.set("stock_counts",all);
    setShowNew(false); setScope("all"); setNote(""); setErr(""); refresh(); setOpenId(c.id);
  };
  const doDelete=()=>{
    const all=DB.get("stock_counts")||[]; const c=all.find(x=>x.id===delId);
    if(c&&c.status==="draft") DB.set("stock_counts",all.filter(x=>x.id!==delId));
    setDelId(null); refresh();
  };
  const sorted=[...counts].sort((a,b)=>String(b.no).localeCompare(String(a.no)));
  return (
    <div>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:12,gap:10,flexWrap:"wrap"}}>
        <div style={{fontSize:13,color:"var(--as-text-2)",maxWidth:640,lineHeight:1.5}}>
          Count what is physically on the shelf. The count sheet hides the system quantity, so the counter cannot be influenced. Differences are posted as audit adjustments (Count Correction).
        </div>
        <Btn onClick={()=>{setErr("");setShowNew(true);}}>+ New Stock Count</Btn>
      </div>
      {sorted.length===0 ? <Empty icon="📋" msg="No stock counts yet. Start a new count to compare the shelf with the system."/> : (
        <Tbl headers={["Count No","Date","Scope","Items","Counted","Status","Actions"]} colRight={[3,4]}>
          {sorted.map((c,i)=>(
            <TR key={c.id} style={{background:i%2===0?"#fff":"#F9FAFB"}}>
              <TD><span onClick={()=>setOpenId(c.id)} style={{color:C.indigo[600],fontWeight:700,cursor:"pointer",textDecoration:"underline",textDecorationStyle:"dotted",textUnderlineOffset:3}}>{c.no}</span></TD>
              <TD muted>{fmtDate(c.date)}</TD>
              <TD>{c.scope}{c.note?<span style={{color:"var(--as-text-3)"}}> · {c.note}</span>:null}</TD>
              <TD right>{(c.lines||[]).length}</TD>
              <TD right>{(c.lines||[]).filter(l=>countNorm(l)!==null).length}</TD>
              <TD><span style={{fontSize:12.5,fontWeight:600,borderRadius:4,padding:"2px 8px",
                background:c.status==="posted"?"#ecfdf5":"#fffbeb",color:c.status==="posted"?C.green[600]:C.amber[600]}}>{c.status==="posted"?"Posted":"Draft"}</span></TD>
              <TD>
                <div style={{display:"flex",gap:6}}>
                  <Btn size="xs" variant="ghost" onClick={()=>setOpenId(c.id)}>{c.status==="posted"?"View":"Continue"}</Btn>
                  {c.status==="draft" && <Btn size="xs" variant="danger" onClick={()=>setDelId(c.id)}>Delete</Btn>}
                </div>
              </TD>
            </TR>
          ))}
        </Tbl>
      )}
      {showNew && (
        <Modal title="New Stock Count" onClose={()=>setShowNew(false)} width={440}>
          <div style={{marginBottom:12}}>
            <Label>What do you want to count?</Label>
            <Sel value={scope} onChange={setScope}>
              <option value="all">All active items</option>
              {cats.map(c=><option key={c} value={c}>Category: {c}</option>)}
            </Sel>
          </div>
          <div style={{marginBottom:12}}>
            <Label>Note (optional)</Label>
            <Inp value={note} onChange={setNote} placeholder="e.g. Month-end count, Shelf A"/>
          </div>
          <ErrBox msg={err}/>
          <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}>
            <Btn variant="ghost" onClick={()=>setShowNew(false)}>Cancel</Btn>
            <Btn onClick={create}>Create Count Sheet</Btn>
          </div>
        </Modal>
      )}
      {delId && (
        <Modal title="Delete draft count?" onClose={()=>setDelId(null)} width={400}>
          <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:16,lineHeight:1.5}}>The counted quantities of this draft will be lost. Stock is not affected.</div>
          <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}>
            <Btn variant="ghost" onClick={()=>setDelId(null)}>Cancel</Btn>
            <Btn variant="danger" onClick={doDelete}>Delete Draft</Btn>
          </div>
        </Modal>
      )}
    </div>
  );
}


function CountSheet({count,cur,onBack,onChanged}){
  const [cnt,setCnt]=useState(count);
  const [lines,setLines]=useState(()=>count.lines||[]);
  const [search,setSearch]=useState("");
  const [scan,setScan]=useState("");
  const [msg,setMsg]=useState(null);
  const [review,setReview]=useState(false);
  const [onlyDiff,setOnlyDiff]=useState(true);
  const [err,setErr]=useState("");
  const posted=cnt.status==="posted";
  const persist=ls=>{
    const all=DB.get("stock_counts")||[]; const c=all.find(x=>x.id===cnt.id);
    if(c&&c.status!=="posted"){ c.lines=ls.map(l=>({...l,counted:countNorm(l)})); c.updatedAt=new Date().toISOString(); DB.set("stock_counts",all); }
  };
  const setCounted=(itemId,val)=>setLines(ls=>ls.map(l=>l.itemId===itemId?{...l,counted:val}:l));
  const onScan=e=>{
    if(e.key!=="Enter") return;
    const t=scan.trim(); if(!t) return;
    e.preventDefault(); setScan("");
    const hit=findItemByCode(lines,t);
    if(hit){
      const n=(countNorm(hit)||0)+1;
      const next=lines.map(l=>l.itemId===hit.itemId?{...l,counted:n}:l);
      setLines(next); persist(next); setMsg({ok:true,text:`${hit.name} — counted ${n}`});
    } else {
      const inInv=findItemByCode(DB.get("inventory")||[],t);
      setMsg({ok:false,text:inInv?`"${inInv.name}" is not part of this count.`:`No item found with code ${t}.`});
    }
  };
  const q=search.trim().toLowerCase();
  const filtered=useMemo(()=>lines.filter(l=>!q||String(l.name).toLowerCase().includes(q)||String(l.code).toLowerCase().includes(q)),[lines,q]);
  const pg=usePaging(filtered.length,q);
  const pageRows=filtered.slice(pg.from,pg.to);
  const doneN=lines.filter(l=>countNorm(l)!==null).length;

  const printSheet=()=>{
    openPrintWindow(buildReportHTML({
      title:`Stock Count Sheet — ${cnt.no}`, subLines:[cnt.scope,...(cnt.note?[cnt.note]:[])], asOn:true,
      columns:[{label:"#"},{label:"Item"},{label:"SKU / Barcode"},{label:"Unit"},{label:"Counted"},{label:"Remarks"}],
      rows:lines.map((l,i)=>[i+1,l.name,l.code||"—",l.unit||"—","",""]),
    }),"a4");
  };
  const printVariance=rows=>{
    const gain=rows.reduce((t,r)=>t+(r.value>0?r.value:0),0), loss=rows.reduce((t,r)=>t+(r.value<0?-r.value:0),0);
    openPrintWindow(buildReportHTML({
      title:`Stock Count Variance — ${cnt.no}`, subLines:[cnt.scope,`Posted: ${fmtDate(cnt.postedDate)}`], asOn:true,
      columns:[{label:"#"},{label:"Item"},{label:"SKU / Barcode"},{label:"System Qty",align:"right"},{label:"Counted",align:"right"},{label:"Variance",align:"right"},{label:"Value",align:"right"}],
      rows:rows.map((r,i)=>[i+1,r.name,r.code||"—",r.system,r.counted,r.variance>0?`+${r.variance}`:r.variance,rpMoney(r.value,cur)]),
      totalRow:["",{t:`Gain ${rpMoney(gain,cur)} · Loss ${rpMoney(-loss,cur)}`,b:true},"","","","",{t:rpMoney(gain-loss,cur),b:true}],
    }),"a4");
  };

  // Review (draft): reveals the system quantity only now
  const diff=review?countDiffRows({lines}):null;
  const diffs=diff?diff.rows.filter(r=>Math.abs(r.variance)>1e-9):[];
  const gainV=diffs.reduce((t,r)=>t+(r.value>0?r.value:0),0), lossV=diffs.reduce((t,r)=>t+(r.value<0?-r.value:0),0);
  const doPost=()=>{
    persist(lines);
    const r=postStockCount(cnt.id);
    if(!r.ok){ setErr(r.error); return; }
    const fresh=(DB.get("stock_counts")||[]).find(c=>c.id===cnt.id);
    setCnt(fresh); setLines(fresh.lines); setReview(false); setErr(""); onChanged();
  };
  const postedRows=posted?(cnt.lines||[]).filter(l=>l.counted!==null&&l.counted!==undefined).map(l=>({...l,value:(l.variance||0)*(l.cost||0)})):[];
  const postedDiffs=postedRows.filter(r=>Math.abs(r.variance||0)>1e-9);

  return (
    <div>
      <div style={{display:"flex",alignItems:"center",gap:12,marginBottom:12,flexWrap:"wrap"}}>
        <Btn variant="ghost" onClick={()=>{ if(!posted) persist(lines); onBack(); }}>← Back</Btn>
        <div style={{flex:1,minWidth:200}}>
          <div style={{fontSize:14,fontWeight:600,color:"var(--as-text)"}}>{cnt.no} <span style={{fontSize:12.5,fontWeight:600,borderRadius:4,padding:"2px 8px",marginLeft:6,
            background:posted?"#ecfdf5":"#fffbeb",color:posted?C.green[600]:C.amber[600]}}>{posted?"Posted":"Draft"}</span></div>
          <div style={{fontSize:13,color:"var(--as-text-3)"}}>{cnt.scope} · {fmtDate(cnt.date)}{cnt.note?` · ${cnt.note}`:""}</div>
        </div>
        {!posted && <>
          <PrintBtn onClick={printSheet} label="Print Count Sheet"/>
          <Btn variant="ghost" onClick={()=>{ persist(lines); setMsg({ok:true,text:"Draft saved."}); }}>Save Draft</Btn>
          <Btn onClick={()=>{ persist(lines); setErr(""); setReview(true); }} disabled={doneN===0}>Review & Post</Btn>
        </>}
        {posted && <PrintBtn onClick={()=>printVariance(postedRows)} label="Print Variance"/>}
      </div>

      {!posted && (<>
        <div style={{display:"flex",gap:8,marginBottom:10,flexWrap:"wrap",alignItems:"center"}}>
          <input autoFocus value={scan} onChange={e=>setScan(e.target.value)} onKeyDown={onScan} placeholder="Scan barcode and press Enter…"
            style={{height:34,width:260,border:`1.5px solid ${C.indigo[600]}`,borderRadius:6,padding:"0 10px",fontSize:13,background:"#fff"}}/>
          <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search item or code…"
            style={{height:34,width:240,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:13,background:"#fff"}}/>
          <span style={{fontSize:13,color:"var(--as-text-2)"}}>Counted <b>{doneN}</b> of {lines.length}</span>
          {msg && <span style={{fontSize:13,fontWeight:600,color:msg.ok?C.green[600]:C.red[600]}}>{msg.ok?"✓ ":""}{msg.text}</span>}
        </div>
        {filtered.length===0 ? <Empty icon="🔍" msg="No items match your search."/> : (<>
          <Tbl headers={["#","Item","SKU / Barcode","Unit","Counted"]} colRight={[4]}>
            {pageRows.map((l,ix)=>(
              <TR key={l.itemId} style={{background:countNorm(l)!==null?"#f0fdf4":(ix%2===0?"#fff":"#F9FAFB")}}>
                <TD muted>{pg.from+ix+1}</TD>
                <TD bold>{l.name}</TD>
                <TD muted>{l.code||"—"}</TD>
                <TD muted>{l.unit||"—"}</TD>
                <TD right>
                  <input type="number" min="0" value={l.counted===null||l.counted===undefined?"":l.counted}
                    onChange={e=>setCounted(l.itemId,e.target.value)} onBlur={()=>persist(lines)} placeholder="—"
                    style={{width:90,height:30,textAlign:"right",border:`1px solid ${C.slate[300]}`,borderRadius:6,padding:"0 8px",fontSize:13,background:"#fff"}}/>
                </TD>
              </TR>
            ))}
          </Tbl>
          <PagerBar p={pg}/>
        </>)}
      </>)}

      {posted && (<>
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10,marginBottom:14}}>
          <PremKpi label="Items Counted" value={postedRows.length}/>
          <PremKpi label="Items With Difference" value={postedDiffs.length} valueColor={postedDiffs.length?"#E05252":"#1F2937"}/>
          <PremKpi label="Gain (Found)" value={`${cur} ${fmtAmt(postedDiffs.reduce((t,r)=>t+(r.value>0?r.value:0),0))}`} valueColor="#00A09D"/>
          <PremKpi label="Loss (Missing)" value={`${cur} ${fmtAmt(postedDiffs.reduce((t,r)=>t+(r.value<0?-r.value:0),0))}`} valueColor="#E05252"/>
        </div>
        <div style={{fontSize:13,color:"var(--as-text-3)",marginBottom:8}}>Posted on {fmtDate(cnt.postedDate)} · {cnt.adjustments||0} adjustment{cnt.adjustments===1?"":"s"} booked · {(cnt.lines||[]).length-postedRows.length} item(s) not counted were left unchanged</div>
        <Tbl headers={["#","Item","SKU / Barcode","System Qty","Counted","Variance","Value"]} colRight={[3,4,5,6]}>
          {postedRows.map((r,i)=>(
            <TR key={r.itemId} style={{background:i%2===0?"#fff":"#F9FAFB"}}>
              <TD muted>{i+1}</TD><TD bold>{r.name}</TD><TD muted>{r.code||"—"}</TD>
              <TD right>{r.system}</TD><TD right>{r.counted}</TD>
              <TD right><span style={{fontWeight:700,color:r.variance>0?C.green[600]:(r.variance<0?C.red[600]:C.slate[400])}}>{r.variance>0?`+${r.variance}`:(r.variance===0?"—":r.variance)}</span></TD>
              <TD right>{r.variance===0?"—":rpMoney(r.value,cur)}</TD>
            </TR>
          ))}
        </Tbl>
      </>)}

      {review && diff && (
        <Modal title={`Review & Post — ${cnt.no}`} onClose={()=>setReview(false)} width={760}>
          <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:10,marginBottom:12}}>
            <PremKpi label="Items Counted" value={diff.rows.length}/>
            <PremKpi label="With Difference" value={diffs.length} valueColor={diffs.length?"#E05252":"#1F2937"}/>
            <PremKpi label="Gain (Found)" value={`${cur} ${fmtAmt(gainV)}`} valueColor="#00A09D"/>
            <PremKpi label="Loss (Missing)" value={`${cur} ${fmtAmt(lossV)}`} valueColor="#E05252"/>
          </div>
          <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:8,lineHeight:1.5}}>
            {diff.uncounted>0 && <>{diff.uncounted} item(s) were not counted and will be left unchanged. </>}
            Difference = Counted − system stock at the moment of posting. Posting changes stock immediately and cannot be undone.
          </div>
          <label style={{display:"flex",alignItems:"center",gap:8,fontSize:13,color:"var(--as-text-2)",marginBottom:8,cursor:"pointer"}}>
            <input type="checkbox" checked={onlyDiff} onChange={e=>setOnlyDiff(e.target.checked)}/> Show only items with a difference
          </label>
          <div style={{maxHeight:320,overflowY:"auto",marginBottom:12}}>
            <Tbl headers={["Item","System Qty","Counted","Variance","Value"]} colRight={[1,2,3,4]}>
              {(onlyDiff?diffs:diff.rows).map((r,i)=>(
                <TR key={r.itemId} style={{background:i%2===0?"#fff":"#F9FAFB"}}>
                  <TD bold>{r.name}</TD><TD right>{r.system}</TD><TD right>{r.counted}</TD>
                  <TD right><span style={{fontWeight:700,color:r.variance>0?C.green[600]:(r.variance<0?C.red[600]:C.slate[400])}}>{r.variance>0?`+${r.variance}`:(r.variance===0?"—":r.variance)}</span></TD>
                  <TD right>{r.variance===0?"—":rpMoney(r.value,cur)}</TD>
                </TR>
              ))}
            </Tbl>
            {(onlyDiff?diffs:diff.rows).length===0 && <Empty icon="✅" msg="Everything counted matches the system."/>}
          </div>
          <ErrBox msg={err}/>
          <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}>
            <Btn variant="ghost" onClick={()=>setReview(false)}>Back to Count</Btn>
            <Btn variant="success" onClick={doPost}>{diffs.length?`Post ${diffs.length} Adjustment${diffs.length>1?"s":""}`:"Close Count (no differences)"}</Btn>
          </div>
        </Modal>
      )}
    </div>
  );
}


function AuditModal({ item, cur, onClose, onSaved }) {

  const [adjType, setAdjType] = useState("out"); // in | out
  const [qty,     setQty]     = useState("");
  const [reason,  setReason]  = useState("");
  const [reasonType,setReasonType] = useState("Damaged");
  const [err,     setErr]     = useState("");

  const save = () => {
    const q = parseFloat(qty);
    if (!q || q <= 0) { setErr("Enter a valid quantity"); return; }
    if (!reason.trim()) { setErr("Please add a short note for this audit"); return; }
    if (adjType === "out" && q > (item.stock || 0)) {
      setErr(`Cannot remove more than current stock (${item.stock||0})`); return;
    }
    const auditAt = new Date().toISOString();
    let extra;
    if (adjType === "out") {
      const p = fifoPlan({ itemId:item.id, qty:q, cutoff:auditAt, oldAlloc:[] });
      if (!p.ok) { setErr(`Only ${p.available} available in stock lots.`); return; }
      extra = { lots:p.lots, reasonType, ...(reasonType==="Damaged"?{toDamaged:true}:{}) };
    } else {
      extra = { lotCost: (DB.get("inventory")||[]).find(i=>i.id===item.id)?.cp || 0, reasonType };
    }
    stockMovement({
      itemId: item.id, type: adjType, qty: q,
      source: "audit",
      note: `Audit: ${reasonType} — ${reason.trim()}`,
      date: todayS(), createdAt: auditAt, extra,
    });
    recomputeItemCost(item.id);
    onSaved(); onClose();
  };

  return (
    <Modal title={`Stock Audit — ${item.name}`} onClose={onClose} width={420}>
      {/* Current stock info */}
      <div style={{background:C.slate[50],border:`1px solid ${C.slate[200]}`,
        borderRadius:6,padding:"10px 14px",marginBottom:16,
        display:"flex",gap:16}}>
        <div>
          <div style={{fontSize:12.5,color:"var(--as-text-3)",marginBottom:2}}>Current Stock</div>
          <div style={{fontSize:16,fontWeight:700,color:"var(--as-text)"}}>{item.stock||0} {item.unit}</div>
        </div>
        <div style={{width:1,background:C.slate[200]}}/>
        <div>
          <div style={{fontSize:12.5,color:"var(--as-text-3)",marginBottom:2}}>Item</div>
          <div style={{fontSize:14,fontWeight:600,color:"var(--as-text)"}}>{item.name}</div>
        </div>
      </div>

      <div style={{marginBottom:12}}>
        <Label>Adjustment Type</Label>
        <div style={{display:"flex",gap:8}}>
          {[["out","Stock Out (Remove)","red"],["in","Stock In (Add)","green"]].map(([v,lbl,col])=>(
            <div key={v} onClick={()=>setAdjType(v)}
              style={{flex:1,padding:"8px 12px",borderRadius:6,cursor:"pointer",
                border:`1.5px solid ${adjType===v?(col==="red"?C.red[400]:C.green[600]):C.slate[200]}`,
                background:adjType===v?(col==="red"?"#fef2f2":"#f0fdf4"):"#fff",
                textAlign:"center"}}>
              <div style={{fontSize:13,fontWeight:600,
                color:adjType===v?(col==="red"?C.red[600]:C.green[600]):C.slate[500]}}>{lbl}</div>
            </div>
          ))}
        </div>
      </div>

      <div style={{marginBottom:12}}>
        <Label>Quantity *</Label>
        <Inp value={qty} onChange={setQty} placeholder={`How many ${item.unit} to adjust`} type="number"/>
      </div>
      <div style={{marginBottom:12}}>
        <Label>Reason *</Label>
        <Sel value={reasonType} onChange={setReasonType}>
          {AUDIT_REASONS.map(r=><option key={r} value={r}>{r}</option>)}
        </Sel>
      </div>
      <div style={{marginBottom:12}}>
        <Label>Note *</Label>
        <Inp value={reason} onChange={setReason}
          placeholder="e.g. 2 pieces broken in the shop…"/>
      </div>
      <ErrBox msg={err}/>
      <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}>
        <Btn onClick={onClose} variant="ghost">Cancel</Btn>
        <Btn onClick={save} variant={adjType==="out"?"danger":"success"}>
          {adjType==="out"?(reasonType==="Damaged"?"Move to Damaged":"Remove Stock"):"Add Stock"}
        </Btn>
      </div>
    </Modal>
  );
}


// ── STOCK REPORT ──────────────────────────────────────────────
function StockReport({ items, cur, totalWorth, totalValue, onViewHistory }) {
  return (
    <div className="mod">
      <Tbl
        headers={["#","Item","Code","Category","Unit","Pur. Price","Sale Price","Stock","Worth","Value","Status"]}
        colRight={[5,6,7,8,9]}>
        {items.map((item,i)=>{
          const stockVal = item.stock||0;
          const isLow = stockVal<0 || ((item.lowAlert||0)>0 && stockVal<=(item.lowAlert||0));
          const worth = stockVal*(item.purchasePrice||0);
          const value = stockVal*(item.salePrice||0);
          return (
            <TR key={item.id}>
              <TD muted>{i+1}</TD>
              <TD>
                <span onClick={()=>onViewHistory(item)}
                  style={{color:C.indigo[600],fontWeight:600,cursor:"pointer",
                    textDecoration:"underline",textDecorationStyle:"dotted",
                    textUnderlineOffset:3,fontSize:13}}>
                  {item.name}
                </span>
              </TD>
              <TD muted>{item.code||"—"}</TD>
              <TD muted>{item.category||"—"}</TD>
              <TD muted>{item.unit||"Pcs"}</TD>
              <TD right muted>{cur} {fmtAmt(item.purchasePrice||0)}</TD>
              <TD right muted>{cur} {fmtAmt(item.salePrice||0)}</TD>
              <TD right bold color={isLow?C.red[600]:C.slate[800]}>{stockVal}</TD>
              <TD right color={worth<0?C.red[600]:C.slate[700]}>{worth<0?"-":""}{cur} {fmtAmt(worth)}</TD>
              <TD right color={value<0?C.red[600]:C.green[600]}>{value<0?"-":""}{cur} {fmtAmt(value)}</TD>
              <TD>
                {isLow ? (
                  <span style={{background:"#fef2f2",color:C.red[600],borderRadius:4,
                    padding:"2px 7px",fontSize:12.5,fontWeight:600}}>Low ⚠</span>
                ) : (
                  <span style={{background:"#f0fdf4",color:C.green[600],borderRadius:4,
                    padding:"2px 7px",fontSize:12.5,fontWeight:500}}>OK</span>
                )}
              </TD>
            </TR>
          );
        })}
        {/* Totals */}
        <TR isTotal>
          <TD/><TD bold>Total</TD><TD/><TD/><TD/><TD/><TD/>
          <TD right bold>{items.reduce((s,i)=>s+(i.stock||0),0)}</TD>
          <TD right bold>{cur} {fmtAmt(totalWorth)}</TD>
          <TD right bold color={C.green[600]}>{cur} {fmtAmt(totalValue)}</TD>
          <TD/>
        </TR>
      </Tbl>
    </div>
  );
}


// ── STOCK LEDGER (per item history) ───────────────────────────
// ── FIFO LOTS PANEL (Item Ledger) ───────────────────────────────
// Collapsible table of every lot of the item, oldest first. Click a lot to see which documents took stock from it.
function FifoLotsPanel({ st, item, cur, onViewBill }) {
  const [open, setOpen]       = useState(false);
  const [openLot, setOpenLot] = useState(null);
  const openLots = st.lots.filter(l=>l.remaining>1e-7);
  const nextId   = openLots[0]?.id;
  const lotName  = l => l.kind==="purchase" ? `Purchase #${l.srcNo}` : l.kind==="opening" ? "Opening Stock"
                      : l.kind==="dasti" ? `Dasti Received #${l.srcNo}` : "Stock Audit (In)";
  const usesOf = l => {
    const u=[];
    (DB.get("bills")||[]).forEach(b=>{ if(b.type!=="sale") return;
      (b.items||[]).forEach(it=>{ if(it.itemId!==item.id) return;
        (it.lots||[]).forEach(a=>{ if(a.lotId===l.id) u.push({label:`Sale #${b.no}`,party:b.customerName,qty:a.qty,date:b.date,createdAt:b.createdAt,bill:b}); }); }); });
    (DB.get("dasti")||[]).forEach(d=>{ if(d.kind==="stock"&&d.itemId===item.id&&d.direction==="out")
      (d.lots||[]).forEach(a=>{ if(a.lotId===l.id) u.push({label:`Dasti Given #${d.refNo}`,party:d.party,qty:a.qty,date:d.date,createdAt:d.createdAt}); }); });
    (DB.get("stock_movements")||[]).forEach(m=>{ if(m.itemId===item.id&&m.source==="audit"&&m.type==="out")
      (m.lots||[]).forEach(a=>{ if(a.lotId===l.id) u.push({label:"Stock Audit (Out)",party:"—",qty:a.qty,date:m.date,createdAt:m.createdAt}); }); });
    (DB.get("purchase_returns")||[]).forEach(r=>{ if("P|"+r.billId===l.id)
      (r.items||[]).forEach(it=>{ if(it.itemId===item.id) u.push({label:`Purchase Return #${r.refNo}`,party:r.supplierName,qty:it.returnQty,date:r.date,createdAt:r.createdAt}); }); });
    return u.sort((a,b)=>((a.date||"")+(a.createdAt||"")).localeCompare((b.date||"")+(b.createdAt||"")));
  };
  const th = {padding:"8px 12px",fontSize:12.5,fontWeight:600,color:"var(--as-text-3)",textTransform:"uppercase",letterSpacing:.4,
    borderBottom:`1px solid ${C.slate[200]}`,whiteSpace:"nowrap"};
  const td = {padding:"8px 12px",fontSize:13,color:"var(--as-text)",fontVariantNumeric:"tabular-nums",whiteSpace:"nowrap"};
  return (
    <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,overflow:"hidden",marginBottom:14}}>
      <div onClick={()=>setOpen(o=>!o)} role="button" aria-expanded={open}
        style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,padding:"12px 16px",cursor:"pointer",userSelect:"none"}}>
        <span style={{display:"flex",alignItems:"center",gap:8,fontSize:13,fontWeight:600,color:"var(--as-text)"}}>
          <ChevronDown size={16} color="#9CA3AF" style={{transition:"transform .2s",transform:open?"rotate(0deg)":"rotate(-90deg)"}}/>
          Stock Batches (FIFO)
          <span style={{fontSize:12.5,fontWeight:500,color:"var(--as-text-3)"}}>
            {openLots.length} open · {st.lots.length} total
          </span>
        </span>
        <span style={{fontSize:13,color:"var(--as-text-3)"}}>{openLots.length>0 ? "Details" : "No stock on hand"}</span>
      </div>
      <div style={{display:"grid",gridTemplateRows:open?"1fr":"0fr",transition:"grid-template-rows .25s ease"}}>
        <div style={{overflow:"hidden",minHeight:0}}>
          <div style={{overflowX:"auto",borderTop:`1px solid ${C.slate[100]}`}}>
            {st.lots.length===0 ? (
              <div style={{padding:"16px",fontSize:13,color:"var(--as-text-3)"}}>No purchase lots yet for this item.</div>
            ) : (
              <table style={{width:"100%",borderCollapse:"collapse"}}>
                <thead><tr style={{background:"#fff"}}>
                  <th style={{...th,textAlign:"left"}}>#</th>
                  <th style={{...th,textAlign:"left"}}>Lot</th>
                  <th style={{...th,textAlign:"center"}}>Date &amp; Time</th>
                  <th style={{...th,textAlign:"right"}}>Received</th>
                  <th style={{...th,textAlign:"right"}}>Returned to Supplier</th>
                  <th style={{...th,textAlign:"right"}}>Sold / Given</th>
                  <th style={{...th,textAlign:"right"}}>Remaining</th>
                  <th style={{...th,textAlign:"right"}}>Damaged</th>
                  <th style={{...th,textAlign:"right"}}>Unit Cost</th>
                  <th style={{...th,textAlign:"right"}}>Value</th>
                  {st.lots.some(l=>l.expiry)&&<th style={{...th,textAlign:"left"}}>Expiry</th>}
                  <th style={{...th,textAlign:"left"}}>Status</th>
                </tr></thead>
                <tbody>
                  {st.lots.map((l,i)=>{
                    const isOpen = l.remaining>1e-7, expanded = openLot===l.id;
                    const bill = l.kind==="purchase" ? (DB.get("bills")||[]).find(b=>b.id===l.srcId) : null;
                    return (<Fragment key={l.id}>
                      <tr onClick={()=>setOpenLot(expanded?null:l.id)}
                        style={{borderTop:`1px solid ${C.slate[100]}`,cursor:"pointer",background:l.id===nextId?"#EFF6FF":(i%2===0?"#fff":"#F9FAFB")}}>
                        <td style={{...td,color:"var(--as-text-3)"}}>{i+1}</td>
                        <td style={{...td,fontWeight:600}}>
                          {bill ? <span onClick={e=>{e.stopPropagation();onViewBill(bill);}}
                            style={{color:C.indigo[600],textDecoration:"underline",textDecorationStyle:"dotted",textUnderlineOffset:3}}>{lotName(l)}</span> : lotName(l)}
                          {l.id===nextId && <span style={{marginLeft:8,fontSize:11.5,fontWeight:700,color:"#1D4ED8",background:"#DBEAFE",borderRadius:4,padding:"1px 6px"}}>NEXT TO SELL</span>}
                        </td>
                        <td style={{...td,textAlign:"center"}}><DateTimeCell date={l.date} createdAt={l.createdAt||undefined}/></td>
                        <td style={{...td,textAlign:"right"}}>{l.qty}</td>
                        <td style={{...td,textAlign:"right",color:l.purRet>0?"#9333ea":C.slate[300]}}>{l.purRet>0?l.purRet:"—"}</td>
                        <td style={{...td,textAlign:"right",color:(l.sold+l.other+l.sDmg+l.scrap)>0?C.red[600]:C.slate[300]}}>{(l.sold+l.other+l.sDmg+l.scrap)>0?(Math.round((l.sold+l.other+l.sDmg+l.scrap)*1e6)/1e6):"—"}</td>
                        <td style={{...td,textAlign:"right",fontWeight:700,color:l.remaining<0?C.red[600]:C.slate[800]}}>{l.remaining}</td>
                        <td style={{...td,textAlign:"right",color:l.dmgHeld>1e-7?C.red[600]:C.slate[300]}}>{l.dmgHeld>1e-7?Math.round(l.dmgHeld*1e6)/1e6:"—"}</td>
                        <td style={{...td,textAlign:"right"}}>{cur} {fmtAmt(l.cost)}</td>
                        <td style={{...td,textAlign:"right"}}>{cur} {fmtAmt(Math.max(0,l.remaining)*l.cost)}</td>
                        {st.lots.some(x=>x.expiry)&&<td style={td}>{l.expiry?fmtDate(l.expiry):"—"}</td>}
                        <td style={td}><span style={{fontSize:12.5,fontWeight:600,borderRadius:4,padding:"2px 8px",
                          color:isOpen?C.green[600]:C.slate[500],background:isOpen?"#F0FDF4":C.slate[100]}}>{isOpen?"Open":"Finished"}</span></td>
                      </tr>
                      {expanded && (
                        <tr><td colSpan={12} style={{padding:"8px 16px 12px 44px",background:"#FAFAFA",borderTop:`1px solid ${C.slate[100]}`}}>
                          {(()=>{ const u=usesOf(l); return u.length===0
                            ? <div style={{fontSize:13,color:"var(--as-text-3)"}}>Nothing has been taken from this lot yet.</div>
                            : <div style={{display:"grid",gap:4}}>{u.map((x,k)=>(
                                <div key={k} style={{display:"flex",gap:12,alignItems:"center",fontSize:13,color:"var(--as-text-2)"}}>
                                  <span style={{minWidth:190,fontWeight:600,color:x.bill?C.indigo[600]:C.slate[700],cursor:x.bill?"pointer":"default"}}
                                    onClick={()=>x.bill&&onViewBill(x.bill)}>{x.label}</span>
                                  <span style={{flex:1,minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{x.party||"—"}</span>
                                  <span style={{fontVariantNumeric:"tabular-nums",fontWeight:600}}>{x.qty} pcs</span>
                                </div>))}</div>; })()}
                        </td></tr>
                      )}
                    </Fragment>);
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}


// Damaged stock: units held at lot cost until they are returned to the supplier, sold, or scrapped
function damagedLedger(itemId){
  const st=fifoState(itemId), ev=[];
  const lotVal=(lots)=>(lots||[]).reduce((t,a)=>t+fifoNum(a.qty)*(st.byId[a.lotId]?.cost ?? fifoNum(a.cost)),0);
  (DB.get("sale_returns")||[]).forEach(r=>(r.items||[]).forEach(it=>{
    const q=fifoNum(it.returnQty), d=Math.min(q,fifoNum(it.dmgQty));
    if(it.itemId!==itemId||d<=0) return;
    ev.push({id:r.id,date:r.date,createdAt:r.createdAt||r.date,type:"Sale Return",ref:r.refNo,party:r.customerName,qty:d,
      value:(st.saleReturnCost[r.id]||0)/q*d});
  }));
  (DB.get("stock_movements")||[]).filter(m=>m.itemId===itemId&&m.source==="audit"&&m.toDamaged&&m.type==="out").forEach(m=>
    ev.push({id:m.id,date:m.date,createdAt:m.createdAt||m.date,type:"Stock Audit",ref:"Audit",party:m.reasonType||"",qty:fifoNum(m.qty),
      value:st.evUnit?.["audD|"+m.id]!==undefined?fifoNum(m.qty)*st.evUnit["audD|"+m.id]:lotVal(m.lots)}));
  (DB.get("purchase_returns")||[]).forEach(r=>(r.items||[]).forEach(it=>{
    const d=Math.min(fifoNum(it.returnQty),fifoNum(it.dmgQty));
    if(it.itemId!==itemId||d<=0) return;
    const c=st.evUnit?.["pr|"+r.id] ?? (st.byId["P|"+r.billId]?.cost||0), dd=Math.min(d,fifoNum(it.dmgDirect));
    if(dd>0) ev.push({id:r.id+"|in",date:r.date,createdAt:r.createdAt||r.date,type:"Supplier Return",ref:r.refNo,party:r.supplierName,qty:dd,value:dd*c});
    ev.push({id:r.id,date:r.date,createdAt:r.createdAt||r.date,type:"Returned to Supplier",ref:r.refNo,party:r.supplierName,qty:-d,value:-d*c});
  }));
  (DB.get("bills")||[]).filter(b=>b.type==="sale").forEach(b=>(b.items||[]).forEach(it=>{
    if(it.itemId!==itemId||!it.dmg) return;
    ev.push({id:b.id,date:b.date,createdAt:b.createdAt||b.date,type:"Sold",ref:`Sale #${b.no}`,party:b.customerName,qty:-fifoNum(it.qty),value:-(st.evUnit?.["sale|"+b.id+"|d"]!==undefined?fifoNum(it.qty)*st.evUnit["sale|"+b.id+"|d"]:lotVal(it.lots))});
  }));
  (DB.get("damaged_scraps")||[]).filter(x=>x.itemId===itemId).forEach(x=>
    ev.push({id:x.id,scrap:true,date:x.date,createdAt:x.createdAt||x.date,type:"Scrapped",ref:"Scrap",party:x.note||"",qty:-fifoNum(x.qty),value:-(st.scrapCost?.[x.id]!==undefined?st.scrapCost[x.id]:lotVal(x.lots))}));
  ev.sort((a,b)=>((a.date||"")+(a.createdAt||"")).localeCompare((b.date||"")+(b.createdAt||"")));
  let bal=0; ev.forEach(e=>{ bal+=e.qty; e.balance=Math.round(bal*1e6)/1e6; });
  return ev;
}


function DamagedStock({ items, cur, onChanged, navigate }) {
  const [tab, setTab]       = useState("stock");
  const [scrap, setScrap]   = useState(null);     // {item, lot}
  const [qty, setQty]       = useState("");
  const [note, setNote]     = useState("");
  const [err,setErr,errTick]=useMsg();
  const [ledItem, setLedItem] = useState("");
  const [tick, setTick]     = useState(0);
  const rows = [];
  items.forEach(i=>{ if((i.dmgStock||0)<=0) return;
    const st=fifoState(i.id);
    st.lots.filter(l=>l.dmgHeld>1e-7).forEach(l=>rows.push({item:i,lot:l,unit:st.costMethod==='avg'?st.avgCost:l.cost}));
  });
  const total = rows.reduce((s,r)=>s+r.lot.dmgHeld*r.unit,0);
  const lotName = l => l.kind==="purchase" ? `Purchase #${l.srcNo}` : l.kind==="opening" ? "Opening Stock"
                      : l.kind==="dasti" ? `Dasti Received #${l.srcNo}` : "Stock Audit (In)";
  const th = {padding:"8px 12px",fontSize:12.5,fontWeight:600,color:"var(--as-text-3)",textTransform:"uppercase",letterSpacing:.4,borderBottom:`1px solid ${C.slate[200]}`,whiteSpace:"nowrap"};
  const td = {padding:"8px 12px",fontSize:13,color:"var(--as-text)",fontVariantNumeric:"tabular-nums",whiteSpace:"nowrap"};
  const returnToSupplier = r => {
    setNavPreset({tab:"new",prBill:r.lot.srcNo,prItem:r.item.id,prDmg:r.lot.dmgHeld});
    navigate("purchase_return","supplier");
  };
  const doScrap = () => {
    const q=parseFloat(qty)||0, lot=scrap.lot;
    if(q<=0){ setErr("Enter a quantity."); return; }
    if(q>lot.dmgHeld+1e-9){ setErr(`Only ${lot.dmgHeld} damaged in this lot.`); return; }
    const list=DB.get("damaged_scraps")||[];
    list.push({id:genId(),itemId:scrap.item.id,qty:q,lots:[{lotId:lot.id,qty:q}],note:note.trim(),date:todayS(),createdAt:new Date().toISOString()});
    DB.set("damaged_scraps",list);
    recomputeItemCost(scrap.item.id);
    playConfirmSound();
    setScrap(null); setQty(""); setNote(""); setErr(""); onChanged();
  };
  const delScrap = e => {
    DB.set("damaged_scraps",(DB.get("damaged_scraps")||[]).filter(x=>x.id!==e.id));
    recomputeItemCost(ledItem); setTick(t=>t+1); onChanged();
  };
  const dmgItems = DB.get("inventory").filter(i=>(i.dmgStock||0)>0 || damagedLedger(i.id).length>0);
  const sel = ledItem || dmgItems[0]?.id || "";
  const led = sel ? damagedLedger(sel) : [];
  const tabBtn=(k,l)=>(<button key={k} onClick={()=>setTab(k)} style={{height:30,padding:"0 14px",border:"none",cursor:"pointer",fontSize:13,
    fontWeight:tab===k?600:400,background:tab===k?C.indigo[600]:"#fff",color:tab===k?"#fff":C.slate[600]}}>{l}</button>);
  return (
    <div>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:12}}>
        <div style={{display:"flex",border:`1px solid ${C.slate[200]}`,borderRadius:6,overflow:"hidden"}}>
          {tabBtn("stock","Damaged Stock")}{tabBtn("ledger","Damaged Ledger")}
        </div>
        {tab==="stock"&&<div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>Value (at cost): {cur} {fmtAmt(total)}</div>}
        {tab==="ledger"&&(
          <select value={sel} onChange={e=>setLedItem(e.target.value)}
            style={{height:32,border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"0 10px",fontSize:13,minWidth:220,background:"#fff"}}>
            {dmgItems.map(i=><option key={i.id} value={i.id}>{i.name}</option>)}
          </select>)}
      </div>
      {tab==="stock"&&(rows.length===0 ? <Empty icon="📦" msg="No damaged stock."/> : (
        <div style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,overflowX:"auto"}}>
          <table style={{width:"100%",borderCollapse:"collapse"}}>
            <thead><tr>
              <th style={{...th,textAlign:"left"}}>Item</th><th style={{...th,textAlign:"left"}}>Lot</th>
              <th style={{...th,textAlign:"right"}}>Damaged Qty</th><th style={{...th,textAlign:"right"}}>Unit Cost</th>
              <th style={{...th,textAlign:"right"}}>Value</th><th style={{...th,textAlign:"right"}}>Actions</th>
            </tr></thead>
            <tbody>{rows.map((r,i)=>(
              <tr key={r.item.id+r.lot.id} style={{borderTop:`1px solid ${C.slate[100]}`,background:i%2?"#F9FAFB":"#fff"}}>
                <td style={{...td,fontWeight:600}}>{r.item.name}</td>
                <td style={td}>{lotName(r.lot)}</td>
                <td style={{...td,textAlign:"right",fontWeight:700,color:C.red[600]}}>{r.lot.dmgHeld}</td>
                <td style={{...td,textAlign:"right"}}>{cur} {fmtAmt(r.unit)}</td>
                <td style={{...td,textAlign:"right"}}>{cur} {fmtAmt(r.lot.dmgHeld*r.unit)}</td>
                <td style={{...td,textAlign:"right"}}>
                  <div style={{display:"inline-flex",gap:6}}>
                    {r.lot.kind==="purchase"&&<Btn size="xs" variant="ghost" onClick={()=>returnToSupplier(r)}>Return to Supplier</Btn>}
                    <Btn size="xs" variant="danger" onClick={()=>{setScrap(r);setQty(String(r.lot.dmgHeld));setNote("");setErr("");}}>Scrap</Btn>
                  </div>
                </td>
              </tr>))}
            </tbody>
          </table>
        </div>))}
      {tab==="ledger"&&(led.length===0 ? <Empty icon="📒" msg="No damaged stock entries."/> : (
        <div key={tick} style={{background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:8,overflowX:"auto"}}>
          <table style={{width:"100%",borderCollapse:"collapse"}}>
            <thead><tr>
              <th style={{...th,textAlign:"center"}}>Date &amp; Time</th><th style={{...th,textAlign:"left"}}>Type</th>
              <th style={{...th,textAlign:"left"}}>Ref No.</th><th style={{...th,textAlign:"left"}}>Party / Note</th>
              <th style={{...th,textAlign:"right"}}>In</th><th style={{...th,textAlign:"right"}}>Out</th>
              <th style={{...th,textAlign:"right"}}>Balance</th><th style={{...th,textAlign:"right"}}>Value</th><th style={th}></th>
            </tr></thead>
            <tbody>{led.map((e,i)=>(
              <tr key={e.type+e.id} style={{borderTop:`1px solid ${C.slate[100]}`,background:i%2?"#F9FAFB":"#fff"}}>
                <td style={{...td,textAlign:"center"}}><DateTimeCell date={e.date} createdAt={e.createdAt||undefined}/></td>
                <td style={{...td,fontWeight:600}}>{e.type}</td>
                <td style={td}>{e.ref||"—"}</td>
                <td style={{...td,maxWidth:220,overflow:"hidden",textOverflow:"ellipsis"}}>{e.party||"—"}</td>
                <td style={{...td,textAlign:"right",color:C.green[600]}}>{e.qty>0?e.qty:"—"}</td>
                <td style={{...td,textAlign:"right",color:C.red[600]}}>{e.qty<0?-e.qty:"—"}</td>
                <td style={{...td,textAlign:"right",fontWeight:700}}>{e.balance}</td>
                <td style={{...td,textAlign:"right"}}>{cur} {fmtAmt(Math.abs(e.value))}</td>
                <td style={td}>{e.scrap&&<RowActionsMenu entryDate={e.date} actions={[
                  {label:"Delete",onClick:()=>delScrap(e),bg:C.red[50],color:C.red[600]}]}/>}</td>
              </tr>))}
            </tbody>
          </table>
        </div>))}
      {scrap&&(
        <Modal title={`Scrap — ${scrap.item.name}`} onClose={()=>setScrap(null)} width={420}>
          <div style={{padding:20,display:"grid",gap:12}}>
            <div><Label>Quantity (max {scrap.lot.dmgHeld})</Label><Inp type="number" value={qty} onChange={setQty}/></div>
            <div><Label>Note</Label><Inp value={note} onChange={setNote}/></div>
            <Msg text={err} k={errTick} type="error" onClear={()=>setErr("")}/>
            <div style={{display:"flex",justifyContent:"flex-end",gap:8}}>
              <Btn variant="ghost" onClick={()=>setScrap(null)}>Cancel</Btn>
              <Btn variant="danger" onClick={doScrap}>Scrap</Btn>
            </div>
          </div>
        </Modal>)}
    </div>
  );
}


const LED_COLS=[["lot","Lot"],["unit","Unit Cost"],["avg","Avg Cost"],["value","Stock Value"]];

function StockLedger({ item, cur, onBack, onViewBill }) {
  const ledCs=useColSet("itemledger2",["lot","unit","avg","value"],["lot","unit","avg","value"]);
  const st = fifoState(item.id);   // live FIFO lots of this item
  const [from, setFrom] = useState(()=>rangeFromFor("month"));
  const [to,   setTo]   = useState(todayS());
  const [ledTab, setLedTab] = useBackState("moves");
  const [viewSaleReturn, setViewSaleReturn] = useBackState(null);
  const [viewPurReturn,  setViewPurReturn]  = useBackState(null);

  const allMov = DB.get("stock_movements")
    .filter(m => m.itemId === item.id)
    .sort((a,b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));

  const filtered = allMov.filter(m => {
    if (from && m.date < from) return false;
    if (to   && m.date > to)   return false;
    return true;
  });

  // Live running stock — recomputed fresh from the full chronological list rather than
  // trusting each movement's stored newStock snapshot, which goes stale whenever an
  // earlier movement is later edited/deleted/reordered (e.g. a return being reversed).
  const runningStockById = {};
  let __running = 0;
  allMov.forEach(m => {
    __running += (m.type==="in" ? (m.qty||0) : -(m.qty||0));
    runningStockById[m.id] = __running;
  });

  const sourceLabel = {
    purchase: "Purchase",
    sale:     "Sale",
    audit:    "Audit",
    opening:  "Opening Stock",
    return:   "Sale Return",
    sale_return: "Sale Return",
    purchase_return: "Purchase Return",
    dasti:    "Dasti",
    dasti_return: "Dasti Return",
  };

  const sourceColor = {
    purchase: C.indigo[600],
    sale:     C.green[600],
    audit:    C.amber[600],
    opening:  C.slate[500],
    return:   C.red[600],
    sale_return: C.red[600],
    purchase_return: "#9333ea",
    dasti: "#7c3aed",
    dasti_return: "#7c3aed",
  };

  // Pull account name (party) + rate used for this item, based on the movement's source
  function getEntryDetail(m) {
    if (m.source === "sale") {
      const bill = (DB.get("bills")||[]).find(b=>b.id===m.sourceId) || (DB.get("bills")||[]).find(b=>b.no===m.sourceNo);
      const it = bill?.items?.find(i=>i.itemId===item.id);
      return { account: bill?.customerName||"—", rate: it?.rate||0, clickable: !!bill,
        onClick: ()=>bill&&onViewBill(bill), label:"Sold in", displayNo: bill?.no||m.sourceNo };
    }
    if (m.source === "purchase") {
      const bill = (DB.get("bills")||[]).find(b=>b.id===m.sourceId) || (DB.get("bills")||[]).find(b=>b.no===m.sourceNo);
      const it = bill?.items?.find(i=>i.itemId===item.id);
      // Net rate = what this lot really cost after the bill discount; the invoice rate stays visible underneath
      const netRate = st.byId["P|"+bill?.id]?.cost;
      const billRate = it?.rate||it?.cp||0;
      return { account: bill?.supplierName||"—", rate: billRate, netRate, billRate, clickable: !!bill,
        onClick: ()=>bill&&onViewBill(bill), label:"Purchased in", displayNo: bill?.no||m.sourceNo };
    }
    if (m.source === "sale_return" || m.source === "return") {
      const ret = (DB.get("sale_returns")||[]).find(r=>r.id===m.sourceId) || (DB.get("sale_returns")||[]).find(r=>r.refNo===m.sourceNo);
      // Display shows the SELLING price (what the customer was charged/refunded
      // at) — this is what the user wants shown here. The actual cost-basis used
      // for blending this stock back into inventory (recomputeItemCost()) is
      // computed separately and correctly, from the original bill's own cp —
      // this display field is independent of that internal calculation.
      const it = ret?.items?.find(i=>i.itemId===item.id);
      // Entry column shows the ORIGINAL sale bill's number (ret.billNo, captured
      // at return-creation time), not the return's own refNo — that's what the
      // user wants clicking/reading here to point back to.
      return { account: ret?.customerName||"—", rate: it?.rate||0, clickable: !!ret,
        onClick: ()=>ret&&setViewSaleReturn(ret), label:"Return item in", displayNo: ret?.billNo||m.sourceNo };
    }
    if (m.source === "purchase_return") {
      const ret = (DB.get("purchase_returns")||[]).find(r=>r.id===m.sourceId) || (DB.get("purchase_returns")||[]).find(r=>r.refNo===m.sourceNo);
      const it = ret?.items?.find(i=>i.itemId===item.id);
      // Same as sale_return above — show the ORIGINAL purchase bill's number.
      return { account: ret?.supplierName||"—", rate: it?.rate||0, clickable: !!ret,
        onClick: ()=>ret&&setViewPurReturn(ret), label:"Return item in", displayNo: ret?.billNo||m.sourceNo };
    }
    if (m.source === "dasti" || m.source === "dasti_return") {
      const d = (DB.get("dasti")||[]).find(x=>x.id===m.sourceId) || (DB.get("dasti")||[]).find(x=>x.refNo===m.sourceNo);
      const label = m.source==="dasti_return" ? "Dasti Return in" : (m.type==="out"?"Dasti Given in":"Dasti Received in");
      return { account: d?.party||"—", rate: 0, clickable:false, onClick:null, label, displayNo:m.sourceNo };
    }
    if (m.source === "opening") return { account:"—", rate:item.purchasePrice||0, clickable:false, onClick:null };
    if (m.source === "audit")   return { account:"—", rate:0, clickable:false, onClick:null };
    return { account:"—", rate:0, clickable:false, onClick:null };
  }

  // Per movement: unit cost (what the unit came in at / left at), lot, reason, running stock value + average
  const mvx = (()=>{
    const bills=DB.get("bills")||[], invAll=DB.get("inventory")||[], dl=DB.get("dasti")||[];
    const it0=invAll.find(i=>i.id===item.id)||item;
    const lotNos=lots=>[...new Set((lots||[]).map(a=>st.byId[a.lotId]?.srcNo||"").filter(Boolean))].join(", ");
    const out={}; let Q=0, V=0;
    allMov.forEach(m=>{
      let unit=0, lot="", note="", cond="";
      const q=fifoNum(m.qty);
      if(m.source==="sale"){
        const b=bills.find(x=>x.id===m.sourceId)||bills.find(x=>x.no===m.sourceNo);
        const lines=(b?.items||[]).filter(i=>i.itemId===item.id&&!i.dmg);
        unit=st.unitByKey?.[b?.id] ?? fifoAllocCost(lines.flatMap(l=>l.lots||[]),st);
        if(!(unit>0)) unit=fifoNum(lines[0]?.cp);
        lot=lotNos(lines.flatMap(l=>l.lots||[]));
      } else if(m.source==="sale_return"||m.source==="return"){
        const r=(DB.get("sale_returns")||[]).find(x=>x.id===m.sourceId)||(DB.get("sale_returns")||[]).find(x=>x.refNo===m.sourceNo);
        const its=(r?.items||[]).filter(i=>i.itemId===item.id);
        const rq=its.reduce((t,i)=>t+fifoNum(i.returnQty),0), dq=its.reduce((t,i)=>t+fifoNum(i.dmgQty),0);
        unit=rq>0&&st.saleReturnCost?.[r?.id]!==undefined ? st.saleReturnCost[r.id]/rq : 0;
        const b=bills.find(x=>x.id===r?.billId);
        lot=lotNos((b?.items||[]).filter(i=>i.itemId===item.id&&!i.dmg).flatMap(l=>l.lots||[]));
        note=r?.reason||""; if(dq>0) cond=`${dq} damaged`;
      } else if(m.source==="purchase"){
        const L=st.byId["P|"+m.sourceId];
        unit=fifoNum(L?.origCost ?? L?.cost); lot=L?.srcNo||m.sourceNo||"";
      } else if(m.source==="purchase_return"){
        const r=(DB.get("purchase_returns")||[]).find(x=>x.id===m.sourceId)||(DB.get("purchase_returns")||[]).find(x=>x.refNo===m.sourceNo);
        const L=st.byId["P|"+r?.billId];
        unit=st.evUnit?.["pr|"+r?.id] ?? fifoNum(L?.origCost ?? L?.cost); lot=L?.srcNo||r?.billNo||"";
        note=r?.reason||"";
        const dq=(r?.items||[]).filter(i=>i.itemId===item.id).reduce((t,i)=>t+fifoNum(i.dmgQty),0); if(dq>0) cond=`${dq} damaged`;
      } else if(m.source==="audit"){
        if(m.type==="out"){
          unit=st.auditCost?.[m.id]!==undefined&&q>0 ? st.auditCost[m.id]/q : fifoAllocCost(m.lots||[],st);
          lot=lotNos(m.lots);
        } else { unit=fifoNum(st.byId["A|"+m.id]?.cost ?? m.lotCost); lot="Audit"; }
        note=m.reasonType||""; if(m.toDamaged) cond="to Damaged";
      } else if(m.source==="dasti"||m.source==="dasti_return"){
        const d=dl.find(x=>x.id===m.sourceId)||dl.find(x=>x.refNo===m.sourceNo);
        if(m.source==="dasti"&&m.type==="out"){ unit=fifoAllocCost(d?.lots||[],st); lot=lotNos(d?.lots); }
        else if(m.source==="dasti"){ unit=fifoNum(d?.lotCost); lot=d?.refNo||""; }
        else { unit=fifoNum(it0.cp); }
      } else if(m.source==="opening"){
        unit=fifoNum(it0.openingCost ?? it0.purchasePrice); lot="Opening";
      }
      const sgn=m.type==="in"?1:-1;
      Q+=sgn*q; V+=sgn*q*unit; if(Math.abs(Q)<1e-6){ Q=0; V=0; }
      out[m.id]={unit,lot,note,cond,avg:Q>1e-6?V/Q:null,value:V};
    });
    return out;
  })();

  const handlePrintReport = () => {
    const rows = filtered.map((m,i)=>{
      const d = getEntryDetail(m);
      const entry = (d.displayNo||m.sourceNo)
        ? `${d.label?d.label+" ":""}#${d.displayNo||m.sourceNo}`
        : (sourceLabel[m.source]||m.source);
      const x=mvx[m.id]||{};
      return [
        i+1,
        fmtDateTime(m.date,m.createdAt),
        entry+(x.note?` (${x.note})`:"")+(x.cond?` [${x.cond}]`:""),
        d.account,
        x.lot||"—",
        m.type==="in"  ? m.qty : "—",
        m.type==="out" ? m.qty : "—",
        runningStockById[m.id],
        d.rate>0 ? `${cur} ${fmtAmt(d.rate)}` : "—",
        x.unit>0 ? `${cur} ${fmtAmt(x.unit)}` : "—",
        x.avg!==null&&x.avg!==undefined ? `${cur} ${fmtAmt(x.avg)}` : "—",
        `${cur} ${fmtAmt(x.value||0)}`,
      ];
    });
    // Opening stock = stock in hand just before the first printed day (0 when printing from the beginning)
    const openingQty = from
      ? allMov.filter(m=>m.date < from).reduce((s,m)=>s+(m.type==="in" ? (m.qty||0) : -(m.qty||0)),0)
      : 0;
    const tQtyIn  = filtered.reduce((s,m)=>s+(m.type==="in"  ? (m.qty||0) : 0),0);
    const tQtyOut = filtered.reduce((s,m)=>s+(m.type==="out" ? (m.qty||0) : 0),0);
    const endStock = filtered.length ? runningStockById[filtered[filtered.length-1].id] : (item.stock||0);
    openPrintWindow(buildReportHTML({
      title:"Item Stock Ledger",
      details:{heading:"Item Details", name:`Name: ${item.name}`,
               lines:[item.code?`Code: ${item.code}`:"", item.unit?`Unit: ${item.unit}`:""]},
      fromDate:from, toDate:to, hide:hiddenIdx(ledCs,{lot:[4],unit:[9],avg:[10],value:[11]}),
      columns:[{label:"#"},{label:"Date & Time"},{label:"Transaction"},{label:"Party"},{label:"Lot"},{label:"In Qty",align:"right"},{label:"Out Qty",align:"right"},
               {label:"Balance Qty",align:"right"},{label:"Rate",align:"right"},{label:"Unit Cost",align:"right"},{label:"Avg Cost",align:"right"},{label:"Stock Value",align:"right"}],
      openingRow:["",from?fmtDate(from):"—",{t:"Opening Stock",b:true},"Balance Brought Forward","—","—","—",{t:openingQty,b:true},"—","—","—","—"],
      rows,
      totalRow:["",{t:"Total",b:true},"","","",{t:tQtyIn,b:true},{t:tQtyOut,b:true},{t:endStock,b:true},"","","",""],
    }), "a4");
  };

  return (
    <div className="mod">
      {/* Back button + title */}
      <div style={{display:"flex",alignItems:"center",gap:12,marginBottom:16}}>
        <button onClick={onBack}
          style={{height:30,padding:"0 12px",borderRadius:6,border:`1px solid ${C.slate[200]}`,
            background:"#fff",fontSize:13,fontWeight:500,color:"var(--as-text-2)",cursor:"pointer",
            display:"flex",alignItems:"center",gap:5}}>
          ← Back
        </button>
        <div>
          <div style={{fontSize:14,fontWeight:600,color:"var(--as-text)"}}>Stock Ledger — {item.name}</div>
          <div style={{fontSize:13,color:"var(--as-text-3)",marginTop:1}}>
            {item.code && `Code: ${item.code} · `}
            Current Stock: <strong style={{color:st.stock<0?C.red[600]:C.slate[700]}}>{st.stock} {item.unit}</strong>
          </div>
        </div>
      </div>

      {/* Item info card */}
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10,marginBottom:14}}>
        <PremKpi label="Current Stock" value={`${st.stock} ${item.unit||""}`}
          valueColor={st.stock<0||((item.lowAlert||0)>0&&st.stock<=(item.lowAlert||0))?"#E05252":"#1F2937"}/>
        <PremKpi label={st.costMethod==="avg"?"Stock Worth (Average)":"Stock Worth (FIFO)"} value={`${cur} ${fmtAmt(st.value)}`}/>
        <PremKpi label="Average Cost" value={`${cur} ${fmtAmt(st.avgCost)}`}/>
        <PremKpi label="Sale Price" value={`${cur} ${fmtAmt(item.salePrice||0)}`} valueColor="#00A09D"/>
      </div>

      {/* FIFO lots — collapsed by default so the page stays short */}
      {st.costMethod!=="avg" && <FifoLotsPanel st={st} item={item} cur={cur} onViewBill={onViewBill}/>}

      {/* Ledger tabs */}
      <div style={{display:"flex",gap:8,marginBottom:12}}>
        {[["moves","Stock Movements"],["price","Price History"]].map(([k,l])=>(
          <button key={k} type="button" onClick={()=>setLedTab(k)}
            style={{height:32,padding:"0 16px",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,
              border:`1px solid ${ledTab===k?C.indigo[600]:C.slate[200]}`,background:ledTab===k?C.indigo[600]:"#fff",color:ledTab===k?"#fff":C.slate[700]}}>{l}</button>
        ))}
      </div>
      {ledTab==="price" && <PriceHistoryPanel item={item} cur={cur}/>}
      {ledTab==="moves" && (<>
      {/* Date filter */}
      <div style={{display:"flex",gap:10,alignItems:"flex-end",marginBottom:14,
        background:"#fff",border:`1px solid ${C.slate[200]}`,borderRadius:6,padding:"10px 14px"}}>
        <div style={{flex:1}}><Label>From</Label><Inp value={from} onChange={setFrom} type="date"/></div>
        <div style={{flex:1}}><Label>To</Label><Inp value={to} onChange={setTo} type="date"/></div>
        <DateChips from={from} to={to} onPick={(f,t)=>{setFrom(f);setTo(t);}}/>
        <ColsMenu cs={ledCs} all={LED_COLS}/>
        <PrintBtn onClick={handlePrintReport}/>
      </div>

      <div style={{fontSize:13,color:"var(--as-text-3)",marginBottom:10}}>
        {filtered.length} movement{filtered.length!==1?"s":""} found
      </div>

      {/* Movements table */}
      {filtered.length === 0 ? (
        <Empty icon="📋" msg="No stock movements found for this period."/>
      ) : (
        <Tbl
          headers={["#","Date & Time","Transaction","Party","Lot","In Qty","Out Qty","Balance Qty","Rate","Unit Cost","Avg Cost","Stock Value"]}
          colRight={[5,6,7,8,9,10,11]} hide={hidePos(ledCs,{lot:5,unit:10,avg:11,value:12})}>
          {filtered.map((m,i) => {
            const detail = getEntryDetail(m);
            const x = mvx[m.id]||{};
            const rowBg = i%2===0 ? "#fff" : "#F9FAFB";
            const tdn = {padding:"7px 12px",textAlign:"right",fontSize:13,color:"var(--as-text-2)",fontVariantNumeric:"tabular-nums",whiteSpace:"nowrap"};
            return (
              <tr key={m.id}
                style={{background: rowBg, borderBottom:`1px solid ${C.slate[100]}`}}
                onMouseEnter={e=>e.currentTarget.style.background="#eef2ff"}
                onMouseLeave={e=>e.currentTarget.style.background=rowBg}>

                <td style={{padding:"10px 12px",fontSize:13,color:"var(--as-text-3)"}}>{i+1}</td>
                <td style={{padding:"10px 12px",fontSize:13,color:"var(--as-text-3)",whiteSpace:"nowrap"}}>{<DateTimeCell date={m.date} createdAt={m.createdAt}/>}</td>
                <td style={{padding:"10px 12px"}}>
                  {(detail.displayNo||m.sourceNo) ? (
                    detail.clickable ? (
                      <span onClick={detail.onClick}
                        style={{fontSize:13,fontWeight:600,color:sourceColor[m.source]||C.indigo[600],
                          cursor:"pointer",textDecoration:"underline",textDecorationStyle:"dotted",
                          textUnderlineOffset:3}}>
                        {detail.label?`${detail.label} `:""}#{detail.displayNo||m.sourceNo}
                      </span>
                    ) : (
                      <span style={{fontSize:13,fontWeight:500,color:"var(--as-text-2)"}}>
                        {detail.label?`${detail.label} `:""}#{detail.displayNo||m.sourceNo}
                      </span>
                    )
                  ) : (
                    <span style={{
                      background:(sourceColor[m.source]||C.slate[500])+"15",
                      color:sourceColor[m.source]||C.slate[500],
                      borderRadius:4,padding:"2px 8px",fontSize:13,fontWeight:600,
                    }}>
                      {sourceLabel[m.source]||m.source}
                    </span>
                  )}
                  {(x.note||x.cond) && (
                    <div style={{fontSize:12,color:x.cond?C.red[600]:C.slate[400],marginTop:1}}>
                      {[x.note,x.cond].filter(Boolean).join(" · ")}
                    </div>
                  )}
                </td>
                <td style={{padding:"10px 12px",fontSize:13,color:"var(--as-text-2)"}}>{detail.account}</td>
                <td style={{padding:"10px 12px",fontSize:13,color:"var(--as-text-2)"}}>{x.lot||"—"}</td>
                <td style={{padding:"10px 12px",textAlign:"right",fontSize:13,
                  fontWeight:600,color:C.green[600],fontVariantNumeric:"tabular-nums"}}>
                  {m.type==="in" ? m.qty : "—"}
                </td>
                <td style={{padding:"10px 12px",textAlign:"right",fontSize:13,
                  fontWeight:600,color:C.red[600],fontVariantNumeric:"tabular-nums"}}>
                  {m.type==="out" ? m.qty : "—"}
                </td>
                <td style={{padding:"10px 12px",textAlign:"right",fontSize:13,
                  fontWeight:700,color:runningStockById[m.id]<0?C.red[600]:C.slate[800],fontVariantNumeric:"tabular-nums"}}>
                  {runningStockById[m.id]}
                </td>
                <td style={tdn}>{detail.rate>0 ? `${cur} ${fmtAmt(detail.rate)}` : "—"}</td>
                <td style={tdn}>{x.unit>0 ? `${cur} ${fmtAmt(x.unit)}` : "—"}</td>
                <td style={tdn}>{x.avg!==null&&x.avg!==undefined ? `${cur} ${fmtAmt(x.avg)}` : "—"}</td>
                <td style={{...tdn,fontWeight:600,color:"var(--as-text)"}}>{`${cur} ${fmtAmt(x.value||0)}`}</td>
              </tr>
            );
          })}
          {/* Totals row: In / Out of the listed movements, and stock, average and value at the end of the period */}
          <tr style={{background:"#EEF2FF",borderTop:`2px solid ${C.indigo[200]}`}}>
            <td style={{padding:"10px 12px"}}/>
            <td style={{padding:"10px 12px",fontSize:13,fontWeight:700,color:"var(--as-text)"}}>Total</td>
            <td style={{padding:"10px 12px"}}/><td style={{padding:"10px 12px"}}/><td style={{padding:"10px 12px"}}/>
            <td style={{padding:"10px 12px",textAlign:"right",fontSize:13,fontWeight:700,color:C.green[700],fontVariantNumeric:"tabular-nums"}}>
              {filtered.reduce((s,m)=>s+(m.type==="in"?(m.qty||0):0),0)}
            </td>
            <td style={{padding:"10px 12px",textAlign:"right",fontSize:13,fontWeight:700,color:C.red[700],fontVariantNumeric:"tabular-nums"}}>
              {filtered.reduce((s,m)=>s+(m.type==="out"?(m.qty||0):0),0)}
            </td>
            <td style={{padding:"10px 12px",textAlign:"right",fontSize:13,fontWeight:700,color:C.indigo[600],fontVariantNumeric:"tabular-nums"}}>
              {runningStockById[filtered[filtered.length-1].id]}
            </td>
            <td style={{padding:"10px 12px"}}/><td style={{padding:"10px 12px"}}/>
            <td style={{padding:"10px 12px",textAlign:"right",fontSize:13,fontWeight:700,color:C.indigo[600],fontVariantNumeric:"tabular-nums"}}>
              {(()=>{ const a=mvx[filtered[filtered.length-1].id]?.avg; return a!==null&&a!==undefined?`${cur} ${fmtAmt(a)}`:"—"; })()}
            </td>
            <td style={{padding:"10px 12px",textAlign:"right",fontSize:13,fontWeight:700,color:C.indigo[600],fontVariantNumeric:"tabular-nums"}}>
              {`${cur} ${fmtAmt(mvx[filtered[filtered.length-1].id]?.value||0)}`}
            </td>
          </tr>
        </Tbl>
      )}

      </>)}

      {/* Sale Return view modal */}
      {viewSaleReturn&&(
        <Modal title={`Sale Return — ${viewSaleReturn.refNo}`} onClose={()=>setViewSaleReturn(null)} width={580}>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8,marginBottom:14}}>
            {[["Return Ref",viewSaleReturn.refNo],["Invoice",`#${viewSaleReturn.billNo}`],
              ["Customer",viewSaleReturn.customerName],["Date",fmtDateTime(viewSaleReturn.date,viewSaleReturn.createdAt)],
            ].map(([l,v])=>(
              <div key={l} style={{background:C.slate[50],borderRadius:6,padding:"8px 12px"}}>
                <div style={{fontSize:12,color:"var(--as-text-3)",marginBottom:2}}>{l}</div>
                <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{v}</div>
              </div>
            ))}
          </div>
          <Tbl headers={["Item","Rate","Return Qty","Return Price"]} colRight={[1,2,3]}>
            {(viewSaleReturn.items||[]).map((it,i)=>(
              <TR key={i}>
                <TD>{it.name}</TD>
                <TD right>{cur} {fmtAmt(it.rate)}</TD>
                <TD right>{it.returnQty}</TD>
                <TD right bold>{cur} {fmtAmt(it.returnPrice)}</TD>
              </TR>
            ))}
          </Tbl>
          <div style={{marginTop:10,display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:8}}>
            {[["Cash Refund",viewSaleReturn.cashRefund||0,C.green[600]],
              ["Bank Refund",viewSaleReturn.bankRefund||0,C.blue[600]],
              ["SOA Adjusted",viewSaleReturn.soaAdjust||0,C.indigo[600]]].map(([l,v,col])=>(
              <div key={l} style={{background:"#fff",border:`1px solid ${C.slate[200]}`,
                borderRadius:6,padding:"8px 12px",textAlign:"center"}}>
                <div style={{fontSize:12,color:"var(--as-text-3)",marginBottom:3}}>{l}</div>
                <div style={{fontSize:14,fontWeight:700,color:col}}>{cur} {fmtAmt(v)}</div>
              </div>
            ))}
          </div>
        </Modal>
      )}

      {/* Purchase Return view modal */}
      {viewPurReturn&&(
        <Modal title={`Purchase Return — ${viewPurReturn.refNo}`} onClose={()=>setViewPurReturn(null)} width={580}>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8,marginBottom:14}}>
            {[["Return Ref",viewPurReturn.refNo],["Bill No",`#${viewPurReturn.billNo}`],
              ["Supplier",viewPurReturn.supplierName],["Date",fmtDateTime(viewPurReturn.date,viewPurReturn.createdAt)],
            ].map(([l,v])=>(
              <div key={l} style={{background:C.slate[50],borderRadius:6,padding:"8px 12px"}}>
                <div style={{fontSize:12,color:"var(--as-text-3)",marginBottom:2}}>{l}</div>
                <div style={{fontSize:13,fontWeight:600,color:"var(--as-text)"}}>{v}</div>
              </div>
            ))}
          </div>
          <Tbl headers={["Item","Rate","Return Qty","Return Price"]} colRight={[1,2,3]}>
            {(viewPurReturn.items||[]).map((it,i)=>(
              <TR key={i}>
                <TD>{it.name}</TD>
                <TD right>{cur} {fmtAmt(it.rate)}</TD>
                <TD right>{it.returnQty}</TD>
                <TD right bold>{cur} {fmtAmt(it.returnPrice)}</TD>
              </TR>
            ))}
          </Tbl>
          <div style={{marginTop:10,display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:8}}>
            {[["Cash Received",viewPurReturn.cashRefund||0,C.green[600]],
              ["Bank Received",viewPurReturn.bankRefund||0,C.blue[600]],
              ["SOA Adjusted",viewPurReturn.soaAdjust||0,C.indigo[600]]].map(([l,v,col])=>(
              <div key={l} style={{background:"#fff",border:`1px solid ${C.slate[200]}`,
                borderRadius:6,padding:"8px 12px",textAlign:"center"}}>
                <div style={{fontSize:12,color:"var(--as-text-3)",marginBottom:3}}>{l}</div>
                <div style={{fontSize:14,fontWeight:700,color:col}}>{cur} {fmtAmt(v)}</div>
              </div>
            ))}
          </div>
        </Modal>
      )}
    </div>
  );
}
