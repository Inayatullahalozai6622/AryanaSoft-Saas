// AryanaSoft: module "suppliers" (auto-split from the original single file; code unchanged)

import { useRef, useState } from "react";
import { PartyListPage, normPartyName, partyHistory, partyOpts } from "./customers.jsx";
import { genId } from "./dates-entries.jsx";
import { DB } from "./db.jsx";
import { savePartner, partyNet, netToSides } from "../lib/partnerApi.ts";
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
  const taxOn=!!DB.getObj("company").taxEnabled;   // the tax boxes show only when the company has tax switched on
  const taxNoRef=useRef(editItem?.taxNo||"");
  const [taxExempt,setTaxExempt]=useState(!!editItem?.taxExempt);
  const waRef     =useRef(editItem?.whatsapp||"");
  const notesRef  =useRef(editItem?.notes   ||"");
  // the opening balance can be set when the supplier is added and changed only while the supplier has no transactions (the server enforces it)
  const showOpening=!isEdit||partyHistory(editItem.id).count===0;
  const open0=editItem?partyNet(editItem.id):0;   // ONE net number for the party: debit = they owe us (net > 0), credit = we owe them (net < 0)
  const debitRef  =useRef(netToSides(open0).debit?String(netToSides(open0).debit):"");
  const creditRef =useRef(netToSides(open0).credit?String(netToSides(open0).credit):"");
  const [obHas,setObHas]  = useState({d:open0>0,c:open0<0}); // opening balance: only one side may be filled
  const [saving,setSaving]=useState(false);
  const [area,setArea]               =useState(editItem?.area       ||"");
  const [status,setStatus]           =useState(editItem?.status     ||"active");
  const [profileType,setProfileType] =useState(editItem?.profileType||"supplier");
  const [err,setErr]                 =useState("");

  // Everything is checked and saved by the server (duplicates, opening balance rule, permissions). A party is ONE record.
  const save=async()=>{
    if(saving) return;
    const form={
      ...(isEdit?{id:editItem.id}:{}),
      type:profileType, name:nameRef.current.trim(), phone:phoneRef.current.trim(), address:addressRef.current.trim(), email:emailRef.current.trim(),
      area, status,
      ...(partyOpts().extra?{whatsapp:waRef.current.trim(),notes:notesRef.current.trim()}:{}),
      ...(taxOn?{taxNo:taxNoRef.current.trim(),taxExempt}:{}),
      showOpening, debit:parseFloat(debitRef.current)||0, credit:parseFloat(creditRef.current)||0,
    };
    setSaving(true); setErr("");
    const r=await savePartner(form);
    setSaving(false);
    if(!r.ok){ setErr(r.error); return; }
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
          {taxOn&&(<div style={field}>
            <label style={lbl}>Tax registration no. <span style={{color:"var(--as-text-3)",fontWeight:400}}>(NTN / GST / VAT, optional)</span></label>
            <input defaultValue={taxNoRef.current} onChange={e=>taxNoRef.current=e.target.value}
              placeholder="e.g. 1234567-8" style={fld} onFocus={onFoc} onBlur={onBlr}/>
            <label style={{display:"flex",alignItems:"center",gap:8,marginTop:8,fontSize:13,cursor:"pointer"}}>
              <input type="checkbox" checked={taxExempt} onChange={e=>setTaxExempt(e.target.checked)}/> Tax exempt <span style={{color:"var(--as-text-3)"}}>(no tax is charged to this party)</span>
            </label>
          </div>)}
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

          {showOpening&&(
            <div style={{background:C.slate[50],border:`1px solid ${C.slate[150]||C.slate[200]}`,
              borderRadius:8,padding:16,marginTop:4}}>
              <div style={{fontSize:13,fontWeight:700,color:"var(--as-text-2)",
                textTransform:"uppercase",letterSpacing:"0.5px",marginBottom:14}}>
                Opening Balance
              </div>

              <div style={{marginBottom:12}}>
                <label style={{...lbl,color:C.green[700]}}>Credit Amount (We Owe Them)</label>
                <input defaultValue={creditRef.current} onChange={e=>{creditRef.current=e.target.value;setObHas(o=>({...o,c:parseFloat(e.target.value)>0}));}}
                  disabled={obHas.d}
                  placeholder="0.00" type="number"
                  style={{...fld,opacity:obHas.d?0.45:1,cursor:obHas.d?"not-allowed":"text",border:`1.5px solid ${C.green[300]||"#86efac"}`,background:"#fff"}}
                  onFocus={e=>{e.target.style.borderColor=C.green[500];e.target.style.boxShadow="0 0 0 3px rgba(34,197,94,0.12)";}}
                  onBlur={e=>{e.target.style.borderColor=C.green[300]||"#86efac";e.target.style.boxShadow="none";}}/>
              </div>

              <div style={{marginBottom:8}}>
                <label style={{...lbl,color:C.red[600]}}>Debit Amount (They Owe Us)</label>
                <input defaultValue={debitRef.current} onChange={e=>{debitRef.current=e.target.value;setObHas(o=>({...o,d:parseFloat(e.target.value)>0}));}}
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
        <Btn onClick={save}>{saving?"Saving...":(isEdit?"Save Changes":"Save Supplier")}</Btn>
      </div>
    </Modal>
  );
}
