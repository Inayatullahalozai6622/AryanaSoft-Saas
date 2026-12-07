// AryanaSoft: module "suppliers" (auto-split from the original single file; code unchanged)

import { useRef, useState } from "react";
import { PartyListPage, normPartyName, partyOpts } from "./customers.jsx";
import { genId } from "./dates-entries.jsx";
import { DB } from "./db.jsx";
import { C } from "./layout.jsx";
import { ErrBox } from "./shell-widgets.jsx";
import { playConfirmSound } from "./sounds-discounts.jsx";
import { Btn, Modal } from "./ui-kit.jsx";

// ══════════════════════════════════════════════════════════════
// SUPPLIERS MODULE
// ══════════════════════════════════════════════════════════════
export function SuppliersModule({ navigate }) { return <PartyListPage kind="supplier" navigate={navigate}/>; }


export function SupplierFormModal({editItem,cur,onClose,onSaved}){
  const isEdit=!!editItem;
  const areas=DB.get("areas");
  const nameRef   =useRef(editItem?.name    ||"");
  const phoneRef  =useRef(editItem?.phone   ||"");
  const addressRef=useRef(editItem?.address ||"");
  const emailRef  =useRef(editItem?.email   ||"");
  const waRef     =useRef(editItem?.whatsapp||"");
  const notesRef  =useRef(editItem?.notes   ||"");
  const debitRef  =useRef("");
  const creditRef =useRef("");
  const [obHas,setObHas]  = useState({d:false,c:false}); // opening balance: only one side may be filled
  const [area,setArea]               =useState(editItem?.area       ||"");
  const [status,setStatus]           =useState(editItem?.status     ||"active");
  const [profileType,setProfileType] =useState(editItem?.profileType||"supplier");
  const [err,setErr]                 =useState("");

  const save=()=>{
    const name   =nameRef.current.trim();
    const phone  =phoneRef.current.trim();
    const address=addressRef.current.trim();
    const email  =emailRef.current.trim();
    const xtra   =partyOpts().extra?{whatsapp:waRef.current.trim(),notes:notesRef.current.trim()}:{};
    const debitAmt =parseFloat(debitRef.current) ||0;
    const creditAmt=parseFloat(creditRef.current)||0;
    if(!name){setErr("Supplier name is required");return;}
    const suppliers=DB.get("suppliers");
    const dupName=suppliers.find(s=>normPartyName(s.name)===normPartyName(name)&&s.id!==editItem?.id);
    if(dupName){setErr(`This name is already taken by an existing supplier: ${dupName.name}`);return;}
    if(phone){const dup=suppliers.find(s=>s.phone===phone&&s.id!==editItem?.id);if(dup){setErr(`Phone already used by: ${dup.name}`);return;}}
    // Cross-side check — skip when the deliberate "Both" link is being used
    if(profileType!=="both"){
      const customers=DB.get("customers")||[];
      const crossDup=customers.find(c=>
        normPartyName(c.name)===normPartyName(name) &&
        !(editItem && c.linkedSupplierId===editItem.id)
      );
      if(crossDup){setErr(`This name already exists in the Customer profile: ${crossDup.name}`);return;}
    }

    let supId = editItem?.id;
    let linkedCustomerId = editItem?.linkedCustomerId || "";

    if(isEdit){
      const idx=suppliers.findIndex(s=>s.id===editItem.id);
      if(idx!==-1)suppliers[idx]={...suppliers[idx],name,phone,address,email,area,status,profileType,...xtra};
      DB.set("suppliers",suppliers);
    }else{
      // Supplier balance: credit = they owe us (positive/green) · debit = we owe them (negative/red)
      const balanceAmt=creditAmt>0?creditAmt:(debitAmt>0?-debitAmt:0);
      supId = genId();
      suppliers.push({id:supId,name,phone,address,email,area,status,profileType,...xtra,openingBalance:balanceAmt,createdAt:new Date().toISOString()});
      DB.set("suppliers",suppliers);
    }

    // "Customer" (pure shift) or "Both" — ensure a linked Customer record exists.
    // Each side keeps its own separate record & balance, never merged — Purchase Bills
    // only ever touch this Supplier record, Sale Bills only ever touch the linked Customer
    // record below. profileType is kept in sync on both linked records so console-list
    // visibility (filtered by profileType) stays consistent from either side. Old history
    // on this Supplier record is never deleted, even when shifted to Customer-only — the
    // linked Customer's SOA pulls it in automatically via the existing combined-ledger view.
    if(profileType==="customer" || profileType==="both"){
      const customers=DB.get("customers")||[];
      if(!linkedCustomerId || !customers.find(c=>c.id===linkedCustomerId)){
        const existingByName=customers.find(c=>c.name?.trim().toLowerCase()===name.toLowerCase() && !c.linkedSupplierId);
        if(existingByName){
          linkedCustomerId=existingByName.id;
          existingByName.linkedSupplierId=supId;
          existingByName.profileType=profileType;
        }else{
          linkedCustomerId=genId();
          customers.push({
            id:linkedCustomerId, name, phone, address, email,
            area, creditLimit:0, status, profileType, linkedSupplierId:supId,
            openingBalance:0, createdAt:new Date().toISOString(),
          });
        }
        DB.set("customers",customers);
        const sp2=DB.get("suppliers");
        const i2=sp2.findIndex(s=>s.id===supId);
        if(i2!==-1){ sp2[i2].linkedCustomerId=linkedCustomerId; DB.set("suppliers",sp2); }
      } else {
        // Already linked — keep the counterpart in step: profile type AND the shared details (name, phone, address, email, status)
        const cIdx = customers.findIndex(c=>c.id===linkedCustomerId);
        if (cIdx!==-1) {
          const cu = customers[cIdx];
          if (cu.profileType!==profileType || cu.name!==name || cu.phone!==phone || cu.address!==address || cu.email!==email || cu.status!==status) {
            customers[cIdx] = {...cu, profileType, name, phone, address, email, status};
            DB.set("customers", customers);
          }
        }
      }
    } else if (linkedCustomerId) {
      // Switched back to pure "Supplier" — sync the linked Customer's profileType too
      // (hides it from the Customer console list; the record itself is never deleted).
      const customers=DB.get("customers")||[];
      const cIdx = customers.findIndex(c=>c.id===linkedCustomerId);
      if (cIdx!==-1 && customers[cIdx].profileType!==profileType) {
        customers[cIdx].profileType = profileType;
        DB.set("customers", customers);
      }
    }

    playConfirmSound();
    onSaved();onClose();
  };

  const fld = {
    width:"100%", height:36,
    border:`1px solid ${C.slate[200]}`, borderRadius:8,
    padding:"0 12px", fontSize:13,
    color:"var(--as-text)", background:"#F9FAFB",
    transition:"border-color 0.15s, box-shadow 0.15s, background 0.15s",
  };
  const onFoc = e=>{ e.target.style.borderColor=C.indigo[500]; e.target.style.boxShadow="0 0 0 3px rgba(99,102,241,0.12)"; e.target.style.background="#fff"; };
  const onBlr = e=>{ e.target.style.borderColor=C.slate[200];  e.target.style.boxShadow="none"; e.target.style.background="#F9FAFB"; };
  const lbl   = { fontSize:13, fontWeight:600, color:"var(--as-text)", marginBottom:6, display:"block" };
  const field = { marginBottom:16 };
  const sectionLbl = (label) => (
    <div style={{fontSize:13,fontWeight:700,color:C.indigo[600],
      textTransform:"uppercase",letterSpacing:"0.5px",
      paddingBottom:8,marginBottom:16,borderBottom:`1px solid ${C.slate[100]}`}}>
      {label}
    </div>
  );

  return(
    <Modal
      title={
        <span style={{display:"flex",alignItems:"center",gap:9}}>
          <span style={{width:8,height:8,borderRadius:"50%",background:C.indigo[600],flexShrink:0}}/>
          <span style={{fontSize:13,fontWeight:700,letterSpacing:"0.4px",textTransform:"uppercase",color:"var(--as-text)"}}>
            {isEdit?"Edit Supplier":"Add New Supplier"}
          </span>
        </span>
      }
      onClose={onClose} width={920}>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"0 32px"}}>

        {/* ── LEFT COLUMN — Basic Details ── */}
        <div>
          {sectionLbl("Basic Details")}

          <div style={field}>
            <label style={lbl}>Supplier Name <span style={{color:C.red[500]}}>*</span></label>
            <input defaultValue={nameRef.current} onChange={e=>nameRef.current=e.target.value}
              placeholder="e.g. ABC Traders" style={fld} onFocus={onFoc} onBlur={onBlr}/>
          </div>

          <div style={field}>
            <label style={lbl}>Phone Number</label>
            <input defaultValue={phoneRef.current} onChange={e=>phoneRef.current=e.target.value}
              placeholder="0300-1234567" style={fld} onFocus={onFoc} onBlur={onBlr}/>
          </div>

          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:14}}>
            <div style={field}>
              <label style={lbl}>Area / City</label>
              <select value={area} onChange={e=>setArea(e.target.value)} style={fld}>
                <option value="">Select Area</option>
                {areas.map(a=><option key={a.id} value={a.area}>{a.region} — {a.area}</option>)}
              </select>
            </div>
            <div style={field}>
              <label style={lbl}>Email <span style={{color:"var(--as-text-3)",fontWeight:400}}>(optional)</span></label>
              <input defaultValue={emailRef.current} onChange={e=>emailRef.current=e.target.value}
                placeholder="email@example.com" type="email" style={fld} onFocus={onFoc} onBlur={onBlr}/>
            </div>
          </div>

          <div style={field}>
            <label style={lbl}>Address</label>
            <input defaultValue={addressRef.current} onChange={e=>addressRef.current=e.target.value}
              placeholder="Street / Shop No." style={fld} onFocus={onFoc} onBlur={onBlr}/>
          </div>
          {partyOpts().extra&&(<>
            <div style={field}>
              <label style={lbl}>WhatsApp Number <span style={{color:"var(--as-text-3)",fontWeight:400}}>(if different from phone)</span></label>
              <input defaultValue={waRef.current} onChange={e=>waRef.current=e.target.value}
                placeholder="03XX-XXXXXXX" style={fld} onFocus={onFoc} onBlur={onBlr}/>
            </div>
            <div style={field}>
              <label style={lbl}>Notes <span style={{color:"var(--as-text-3)",fontWeight:400}}>(optional)</span></label>
              <input defaultValue={notesRef.current} onChange={e=>notesRef.current=e.target.value}
                placeholder="Any remark about this party" style={fld} onFocus={onFoc} onBlur={onBlr}/>
            </div>
          </>)}
        </div>

        {/* ── RIGHT COLUMN — Account Settings ── */}
        <div>
          {sectionLbl("Account Settings")}

          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:14}}>
            <div style={field}>
              <label style={lbl}>Profile Type</label>
              <select value={profileType} onChange={e=>setProfileType(e.target.value)} style={fld}>
                <option value="customer">Customer</option>
                <option value="supplier">Supplier</option>
                <option value="both">Both</option>
              </select>
            </div>
            <div style={field}>
              <label style={lbl}>Status</label>
              <select value={status} onChange={e=>setStatus(e.target.value)}
                style={{...fld,color:status==="active"?C.green[600]:"#c2410c",fontWeight:600,
                  background:status==="active"?"#f0fdf4":"#fff7ed"}}>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </div>
          </div>

          {!isEdit&&(
            <div style={{background:C.slate[50],border:`1px solid ${C.slate[150]||C.slate[200]}`,
              borderRadius:8,padding:16,marginTop:4}}>
              <div style={{fontSize:13,fontWeight:700,color:"var(--as-text-2)",
                textTransform:"uppercase",letterSpacing:"0.5px",marginBottom:14}}>
                Opening Balance
              </div>

              <div style={{marginBottom:12}}>
                <label style={{...lbl,color:C.green[700]}}>Credit Amount (We Owe Them)</label>
                <input onChange={e=>{creditRef.current=e.target.value;setObHas(o=>({...o,c:parseFloat(e.target.value)>0}));}}
                  disabled={obHas.d}
                  placeholder="0.00" type="number"
                  style={{...fld,opacity:obHas.d?0.45:1,cursor:obHas.d?"not-allowed":"text",border:`1.5px solid ${C.green[300]||"#86efac"}`,background:"#fff"}}
                  onFocus={e=>{e.target.style.borderColor=C.green[500];e.target.style.boxShadow="0 0 0 3px rgba(34,197,94,0.12)";}}
                  onBlur={e=>{e.target.style.borderColor=C.green[300]||"#86efac";e.target.style.boxShadow="none";}}/>
              </div>

              <div style={{marginBottom:8}}>
                <label style={{...lbl,color:C.red[600]}}>Debit Amount (They Owe Us)</label>
                <input onChange={e=>{debitRef.current=e.target.value;setObHas(o=>({...o,d:parseFloat(e.target.value)>0}));}}
                  disabled={obHas.c}
                  placeholder="0.00" type="number"
                  style={{...fld,opacity:obHas.c?0.45:1,cursor:obHas.c?"not-allowed":"text",border:`1.5px solid ${C.red[300]||"#fca5a5"}`,background:"#fff"}}
                  onFocus={e=>{e.target.style.borderColor=C.red[500];e.target.style.boxShadow="0 0 0 3px rgba(239,68,68,0.12)";}}
                  onBlur={e=>{e.target.style.borderColor=C.red[300]||"#fca5a5";e.target.style.boxShadow="none";}}/>
              </div>
            </div>
          )}
        </div>
      </div>
      <ErrBox msg={err}/>
      <div style={{display:"flex",gap:8,justifyContent:"flex-end",marginTop:20,
        paddingTop:16,borderTop:`1px solid ${C.slate[100]}`}}>
        <Btn onClick={onClose} variant="ghost">Cancel</Btn>
        <Btn onClick={save}>{isEdit?"Save Changes":"Save Supplier"}</Btn>
      </div>
    </Modal>
  );
}
