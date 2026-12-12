// AryanaSoft: module "area" (auto-split from the original single file; code unchanged)

import { useState } from "react";
import { genId } from "./dates-entries.jsx";
import { DB } from "./db.jsx";
import { runCommand } from "../lib/serverCommands.ts";
import { DateTimeCell } from "./format-utils.jsx";
import { C } from "./layout.jsx";
import { ErrBox, RowActionsMenu, useBackState } from "./shell-widgets.jsx";
import { Btn, Empty, Inp, Label, Modal, TD, TR, Tbl } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// AREA LIST
// ══════════════════════════════════════════════════════════════
export function AreaListModule() {
  const [areas,setAreas]       = useState(()=>DB.get("areas"));
  const [showForm,setShowForm] = useBackState(false);
  const [editItem,setEditItem] = useState(null);
  const [region,setRegion]     = useState("");
  const [area,setArea]         = useState("");
  const [err,setErr]           = useState("");
  const [search,setSearch]     = useState("");
  const [deleteId,setDeleteId] = useState(null);

  const reload = ()=>setAreas([...DB.get("areas")]);
  const closeForm = ()=>{setShowForm(false);setEditItem(null);setRegion("");setArea("");setErr("");};

  // The server checks (region and area required, no duplicate Region + Area, staff permission) and saves; renaming an area renames it on every customer / supplier that uses it.
  const [saving,setSaving] = useState(false);
  const save = async ()=>{
    if(saving) return;
    setSaving(true); setErr("");
    const r = await runCommand("area_save",{p_area:{...(editItem?{id:editItem.id}:{}),region:region.trim(),area:area.trim()}});
    setSaving(false);
    if(!r.ok){ setErr(r.error); return; }
    reload(); closeForm();
  };

  const startEdit = it=>{setEditItem(it);setRegion(it.region);setArea(it.area);setErr("");setShowForm(true);};
  const doDelete  = async id=>{ const r=await runCommand("area_delete",{p_id:id}); if(!r.ok){ setErr(r.error); setDeleteId(null); return; } reload(); setDeleteId(null); };

  const filtered = areas.filter(a=>
    a.region.toLowerCase().includes(search.toLowerCase())||
    a.area.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="mod">
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:16}}>
        <div>
          <div style={{fontSize:14,fontWeight:600,color:"var(--as-text)"}}>Area List</div>
          <div style={{fontSize:13,color:"var(--as-text-3)",marginTop:1}}>
            {areas.length} areas · {[...new Set(areas.map(a=>a.region))].length} regions
          </div>
        </div>
        <div style={{display:"flex",gap:8}}>
          <Inp value={search} onChange={setSearch} placeholder="Search…" style={{width:180,height:30}}/>
          <Btn onClick={()=>setShowForm(true)}>+ Add Area</Btn>
        </div>
      </div>

      {filtered.length===0
        ? <Empty icon="📍" msg={areas.length===0?"No areas yet. Add your first region & area.":"No results found."}/>
        : <Tbl headers={["#","Region","Area","Date Added","Actions"]} colRight={[]}>
            {filtered.map((item,i)=>(
              <TR key={item.id}>
                <TD muted>{i+1}</TD>
                <TD>
                  <span style={{background:"#eef2ff",color:"#4338ca",borderRadius:6,
                    padding:"2px 8px",fontSize:13,fontWeight:600}}>{item.region}</span>
                </TD>
                <TD bold>{item.area}</TD>
                <TD muted>{<DateTimeCell date={item.createdAt} createdAt={item.createdAt}/>}</TD>
                <TD>
                  <RowActionsMenu actions={[
                    {label:"Edit", onClick:()=>startEdit(item), bg:C.indigo[50], color:C.indigo[600], guard:false},
                    {label:"Delete", onClick:()=>setDeleteId(item.id), bg:"#fef2f2", color:C.red[600], guard:false},
                  ]}/>
                </TD>
              </TR>
            ))}
          </Tbl>
      }

      {showForm&&(
        <Modal title={editItem?"Edit Area":"Add New Area"} onClose={closeForm} width={400}>
          <div style={{marginBottom:12}}><Label>Region *</Label><Inp value={region} onChange={setRegion} placeholder="e.g. Punjab"/></div>
          <div style={{marginBottom:16}}><Label>Area Name *</Label><Inp value={area} onChange={setArea} placeholder="e.g. Lahore"/></div>
          <ErrBox msg={err}/>
          <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}>
            <Btn onClick={closeForm} variant="ghost">Cancel</Btn>
            <Btn onClick={save}>{saving?"Saving...":(editItem?"Save Changes":"Add Area")}</Btn>
          </div>
        </Modal>
      )}

      {deleteId&&(
        <Modal title="Confirm Delete" onClose={()=>setDeleteId(null)} width={340}>
          <div style={{fontSize:13,color:"var(--as-text-2)",marginBottom:20,lineHeight:1.6}}>
            Delete this area? This cannot be undone.
          </div>
          <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}>
            <Btn onClick={()=>setDeleteId(null)} variant="ghost">Cancel</Btn>
            <Btn onClick={()=>doDelete(deleteId)} variant="danger">Delete</Btn>
          </div>
        </Modal>
      )}
    </div>
  );
}
