// AryanaSoft: module "print" (auto-split from the original single file; code unchanged)

import { todayS } from "./dates-entries.jsx";
import { DB, byStamp } from "./db.jsx";
import { fmtAmt, fmtDate, fmtDateTime } from "./format-utils.jsx";
import { buildCustomerLedger, buildSupplierLedger } from "./ledger.jsx";

export function openPrintWindow(bodyHTML, paperSize){
  const size = paperSize||"a4";
  const isThermal = size==="58"||size==="80";
  const widthMm = size==="58"?58:size==="80"?80:210;
  // A4: the stamp is a page-margin box (bottom of EVERY page, never creates an extra page); thermal keeps it inline.
  const stampText = `Printed on ${fmtDate(todayS())}, ${new Date().toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"})} · Printed by ${String((byStamp()||{}).name||"Owner").replace(/[<>&"\\]/g,"")}`;
  const pageCss = isThermal
    ? `@page{size:${widthMm}mm auto;margin:0} body{width:${widthMm}mm}`
    : size==="a4l"
      ? `@page{size:A4 landscape;margin:12mm 12mm 18mm;@bottom-center{content:"${stampText}";font-size:9px;color:#64748b}} body{max-width:273mm;margin:0 auto}`
      : `@page{size:A4;margin:14mm 14mm 20mm;@bottom-center{content:"${stampText}";font-size:9px;color:#64748b}} body{max-width:190mm;margin:0 auto}`;
  // Every print carries when it was printed and by whom, small and grey at the bottom (repeats on each A4 page).
  const stampHTML = `<div class="p-stamp">Printed on ${fmtDate(todayS())}, ${new Date().toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"})} · Printed by ${String((byStamp()||{}).name||"Owner").replace(/[<>&]/g,"")}</div>`;
  const fullHTML = `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>Print</title>
    <style>
      *{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact;color-adjust:exact}
      html,body{background:#fff !important}
      body{font-family:'Inter',Arial,sans-serif;color:#1e293b;
        font-size:${isThermal?"11px":"12.5px"};padding:${isThermal?"6px 8px":"0"};}
      ${pageCss}
      table{width:100%;border-collapse:collapse}
      .p-hd{display:flex;align-items:center;gap:10px;margin-bottom:10px;
        ${isThermal?"flex-direction:column;text-align:center":""}}
      .p-logo{max-height:${isThermal?"38px":"52px"};max-width:${isThermal?"120px":"170px"};object-fit:contain}
      .p-title{font-size:${isThermal?"13px":"17px"};font-weight:700;color:#1e293b}
      .p-sub{font-size:${isThermal?"9px":"11px"};color:#64748b;line-height:1.5}
      .p-doctype{display:inline-block;margin-top:2px;padding:2px 10px;border-radius:4px;
        background:#fff;border:1px solid #cbd5e1;color:#1e293b;font-size:${isThermal?"9px":"10.5px"};font-weight:700;letter-spacing:.4px}
      .p-meta{display:flex;justify-content:space-between;font-size:${isThermal?"9.5px":"11.5px"};
        color:#334155;margin:6px 0;flex-wrap:wrap;gap:4px}
      .p-divider{border-top:1.5px solid #000;opacity:1;margin:8px 0}
      table.p-items th{background:#fff;
        border-bottom:1px solid #cbd5e1;text-align:left;padding:${isThermal?"3px 2px":"6px 8px"};
        font-size:${isThermal?"9px":"10.5px"};font-weight:700;color:#475569;text-transform:uppercase;letter-spacing:.3px}
      table.p-items td{padding:${isThermal?"3px 2px":"6px 8px"};border-bottom:1px solid #f1f5f9;
        font-size:${isThermal?"10px":"11.5px"}}
      .p-tot{display:flex;justify-content:space-between;font-size:${isThermal?"10px":"12px"};padding:2px 0}
      .p-tot.bold{font-weight:700;font-size:${isThermal?"12px":"14px"};border-top:1px solid #1e293b;
        margin-top:4px;padding-top:6px}
      .p-terms{margin-top:14px;font-size:${isThermal?"8.5px":"10px"};color:#64748b;white-space:pre-wrap;line-height:1.5}
      .p-sign{margin-top:${isThermal?"24px":"46px"};display:flex;justify-content:flex-end}
      .p-sign-row{display:flex;align-items:flex-end;gap:8px;width:${isThermal?"100%":"310px"}}
      .p-sign-label{flex-shrink:0;font-size:${isThermal?"8.5px":"10px"};font-weight:700;color:#334155;white-space:nowrap;padding-bottom:1px}
      .p-sign-line{flex:1;border-bottom:1px solid #94a3b8;text-align:center;min-height:14px;line-height:1.2;
        padding-bottom:2px;font-size:${isThermal?"9.5px":"11px"};color:#000}
      .p-foot{text-align:center;margin-top:16px;padding-top:10px;border-top:1px solid #cbd5e1;
        font-size:${isThermal?"8px":"9.5px"};color:#000}

      /* New bill/SOA layout — 3-col header, 2-col detail/summary panels */
      .p-hd3{display:flex;align-items:${isThermal?"center":"flex-start"};justify-content:space-between;
        gap:10px;margin-bottom:8px;${isThermal?"flex-direction:column;text-align:center":""}}
      .p-hd3-logo{width:${isThermal?"60px":"87px"};height:${isThermal?"60px":"87px"};flex-shrink:0;
        display:flex;align-items:center;justify-content:center;overflow:hidden}
      .p-hd3-logo img{max-width:100%;max-height:100%;object-fit:contain}
      .p-hd3-center{flex:1;text-align:center}
      .p-shopname{font-size:${isThermal?"14px":"19px"};font-weight:700;color:#1e293b;letter-spacing:.2px}
      .p-brand{flex-shrink:0;background:#1769e0;color:#fff;border-radius:6px;
        padding:${isThermal?"4px 8px":"7px 13px"};text-align:center;min-width:${isThermal?"70px":"112px"}}
      .p-brand-name{font-size:${isThermal?"10px":"12.5px"};font-weight:700;line-height:1.2;color:#fff}
      .p-brand-sub{font-size:${isThermal?"6px":"7.5px"};letter-spacing:.5px;opacity:.9;margin-top:1px;color:#fff}
      ${isThermal
        ? `.p-titlebar{margin:6px 0}
      .p-tb-line{border-top:1.5px solid #000;margin:6px 0}
      .p-doc-title{text-align:center;font-size:12px;font-weight:700;color:#000;text-decoration:underline;text-underline-offset:3px;text-transform:uppercase;letter-spacing:.4px}`
        : `.p-titlebar{display:flex;align-items:center;margin:8px 0 14px}
      .p-tb-line{flex:1;border-top:1.5px solid #000}
      .p-doc-title{flex-shrink:0;min-width:230px;text-align:center;padding:6px 26px;border:1.5px solid #000;
        background:#e5e7eb;font-size:15px;font-weight:700;color:#000;text-transform:uppercase;letter-spacing:.5px}`}
      .p-2col{display:flex;justify-content:space-between;gap:20px;margin:12px 0;
        ${isThermal?"flex-direction:column;gap:6px":""}}
      .p-detail-hd{font-size:${isThermal?"8px":"10px"};font-weight:700;color:#475569;
        text-transform:uppercase;letter-spacing:.4px;margin-bottom:4px}
      .p-detail-name{font-size:${isThermal?"10.5px":"12.5px"};font-weight:700;color:#000}
      .p-detail-line{font-size:${isThermal?"9px":"10.5px"};color:#475569;margin-top:1px}
      .p-meta-row{display:flex;${isThermal?"flex-direction:column":"justify-content:space-between;gap:10px"};
        font-size:${isThermal?"9px":"11px"};color:#000;margin-bottom:3px}
      .p-meta-row b{color:#000}
      table.p-items-b th{background:#e5e7eb;border:1px solid #000;text-align:left;
        padding:${isThermal?"3px 2px":"6px 8px"};font-size:${isThermal?"8.5px":"10px"};
        font-weight:700;color:#000;text-transform:uppercase;letter-spacing:.3px}
      table.p-items-b td{padding:${isThermal?"3px 2px":"6px 8px"};border-bottom:1px dashed #cbd5e1;
        font-size:${isThermal?"9.5px":"11px"}}
      table.p-items-boxed td{border-top:1px solid #000;border-bottom:1px solid #000}
      table.p-items-boxed td:first-child{border-left:1px solid #000}
      table.p-items-boxed td:last-child{border-right:1px solid #000}
      .p-box{border:1px solid #cbd5e1;border-radius:6px;padding:${isThermal?"6px 8px":"10px 14px"}}
      .p-box-row{display:flex;justify-content:space-between;font-size:${isThermal?"9.5px":"11px"};
        padding:2px 0;color:#334155}
      .p-box-row.tot{border-top:1.5px solid #1e293b;margin-top:5px;padding-top:6px;
        font-weight:700;font-size:${isThermal?"11.5px":"13px"};color:#000}
      .p-note-hd{font-size:${isThermal?"8px":"10px"};font-weight:700;color:#475569;
        text-transform:uppercase;letter-spacing:.4px;margin-bottom:4px}
      .p-note-body{font-size:${isThermal?"9px":"10.5px"};color:#475569;line-height:1.5;white-space:pre-wrap}
      .p-stamp{font-size:${isThermal?"8px":"9px"};color:#64748b;text-align:center;letter-spacing:.2px}
      ${isThermal?".p-stamp{margin-top:8px}":`.p-stamp{display:none}`}
    </style></head><body>${bodyHTML}${stampHTML}</body></html>`;

  // Print through a same-page iframe (no pop-up, so pop-up blockers and desktop webviews cannot stop it).
  // Hardened: the frame is NOT display:none / visibility:hidden / 0x0 (several browsers print a blank page from such a frame),
  // printing does NOT depend on the iframe "load" event (it can fail to fire after document.write), it waits for images and fonts,
  // and if the browser refuses to print (blocked, sandboxed, or the dialog never opens) a visible Print Preview opens instead.
  const FRAME_ID = "__aryana_print_frame";
  const prevFrame = document.getElementById(FRAME_ID); if (prevFrame) prevFrame.remove();
  const prevHint  = document.getElementById("__aryana_print_hint"); if (prevHint) prevHint.remove();

  const iframe = document.createElement("iframe");
  iframe.id = FRAME_ID; iframe.title = "Print"; iframe.setAttribute("aria-hidden","true");
  Object.assign(iframe.style, {position:"fixed",left:"-10000px",top:"0",width:widthMm+"mm",height:"297mm",border:"0",opacity:"0",pointerEvents:"none"});
  document.body.appendChild(iframe);

  const cleanup = () => setTimeout(()=>{ const f=document.getElementById(FRAME_ID); if(f) f.remove(); }, 1000);

  const waitReady = (w) => new Promise(resolve=>{
    let done=false; const fin=()=>{ if(!done){ done=true; resolve(); } };
    setTimeout(fin, 2500);                                   // never wait longer than this
    const check=()=>{
      try{
        const d=w.document; const imgs=Array.from(d.images||[]);
        if(d.readyState==="complete" && imgs.every(i=>i.complete)){
          (d.fonts&&d.fonts.ready ? d.fonts.ready : Promise.resolve()).then(()=>setTimeout(fin,60)).catch(fin); return;
        }
      }catch(e){ fin(); return; }
      setTimeout(check,50);
    };
    check();
  });

  const doc = iframe.contentDocument || iframe.contentWindow.document;
  doc.open(); doc.write(fullHTML); doc.close();

  let started=false;
  const run = () => {
    if(started) return; started=true;
    waitReady(iframe.contentWindow).then(()=>{
      try{
        const w=iframe.contentWindow; w.focus(); w.onafterprint=cleanup;
        const t0=Date.now(); w.print();
        // print() normally waits until the dialog is closed. If it came straight back, the dialog probably never opened
        // (blocked / sandboxed page): offer the Print Preview instead of leaving the user with a button that did nothing.
        if(Date.now()-t0<250) showPrintHint(fullHTML, widthMm);
      }catch(e){ showPrintPreview(fullHTML, widthMm); cleanup(); }
    });
  };
  run();
}


// Small, unobtrusive hint shown only when the browser did not seem to open the print dialog.
function showPrintHint(fullHTML, widthMm){
  try{
    if(document.getElementById("__aryana_print_hint")) return;
    const el=document.createElement("div"); el.id="__aryana_print_hint";
    el.style.cssText="position:fixed;right:16px;bottom:16px;z-index:10001;background:#1e293b;color:#fff;padding:10px 14px;border-radius:10px;font:13px Arial,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.3);display:flex;gap:12px;align-items:center";
    const msg=document.createElement("span"); msg.textContent="Print dialog not showing?";
    const b=document.createElement("button"); b.type="button"; b.textContent="Open Print Preview"; b.setAttribute("data-pt","print-hint-open");
    b.style.cssText="background:#fff;color:#1e293b;border:0;border-radius:6px;padding:6px 10px;font-weight:700;cursor:pointer";
    b.onclick=()=>{ el.remove(); showPrintPreview(fullHTML,widthMm); };
    const x=document.createElement("button"); x.type="button"; x.textContent="✕"; x.style.cssText="background:transparent;color:#cbd5e1;border:0;cursor:pointer;font-size:14px"; x.onclick=()=>el.remove();
    el.appendChild(msg); el.appendChild(b); el.appendChild(x); document.body.appendChild(el);
    setTimeout(()=>{ if(el.parentNode) el.remove(); }, 12000);
  }catch(e){ /* hint is optional */ }
}


// Visible print preview with its own Print / Download buttons (works even where silent frame printing is refused).
function showPrintPreview(fullHTML, widthMm){
  const old=document.getElementById("__aryana_print_preview"); if(old) old.remove();
  const wrap=document.createElement("div"); wrap.id="__aryana_print_preview";
  wrap.style.cssText="position:fixed;inset:0;z-index:10002;background:rgba(15,23,42,.6);display:flex;align-items:center;justify-content:center;padding:16px";
  const box=document.createElement("div");
  box.style.cssText="background:#fff;border-radius:12px;width:min(100%,"+(Math.max(widthMm,100)*4.2+60)+"px);height:min(94vh,900px);display:flex;flex-direction:column;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.4)";
  const bar=document.createElement("div"); bar.style.cssText="display:flex;gap:8px;align-items:center;padding:10px 14px;border-bottom:1px solid #e2e8f0;font:600 14px Arial,sans-serif;color:#1e293b";
  const title=document.createElement("span"); title.textContent="Print Preview"; title.style.flex="1";
  const mk=(label,pt,fn,primary)=>{ const b=document.createElement("button"); b.type="button"; b.textContent=label; b.setAttribute("data-pt",pt);
    b.style.cssText="border:1px solid "+(primary?"#1e293b":"#cbd5e1")+";background:"+(primary?"#1e293b":"#fff")+";color:"+(primary?"#fff":"#1e293b")+";border-radius:8px;padding:7px 14px;font:600 13px Arial,sans-serif;cursor:pointer"; b.onclick=fn; return b; };
  const frame=document.createElement("iframe"); frame.title="Print preview"; frame.style.cssText="flex:1;border:0;background:#f1f5f9;width:100%";
  frame.srcdoc=fullHTML;
  const doPrint=()=>{ try{ frame.contentWindow.focus(); frame.contentWindow.print(); }catch(e){ /* the Download button remains */ } };
  const doDownload=()=>{ try{ const blob=new Blob([fullHTML],{type:"text/html"}); const a=document.createElement("a"); a.href=URL.createObjectURL(blob); a.download="print-"+todayS()+".html"; document.body.appendChild(a); a.click(); setTimeout(()=>{ URL.revokeObjectURL(a.href); a.remove(); },500); }catch(e){} };
  bar.appendChild(title); bar.appendChild(mk("Print","print-preview-print",doPrint,true)); bar.appendChild(mk("Download","print-preview-download",doDownload,false)); bar.appendChild(mk("Close","print-preview-close",()=>wrap.remove(),false));
  box.appendChild(bar); box.appendChild(frame); wrap.appendChild(box); document.body.appendChild(wrap);
}



// Company header block — shared by every print template
// Company header block — shared by every print template (bill + SOA)
export function printCompanyHeader(withDivider=true){
  const co = DB.getObj("company");
  return `<div class="p-hd3">
    <div class="p-hd3-logo">${co.logo&&co.printShowLogo!==false?`<img src="${co.logo}"/>`:""}</div>
    <div class="p-hd3-center">
      <div class="p-shopname">${co.name||"AryanaSoft"}</div>
      ${co.headerTagline?`<div class="p-sub">${co.headerTagline}</div>`:""}
      ${co.address?`<div class="p-sub">${co.address}</div>`:""}
      ${(co.phone||co.email)?`<div class="p-sub">${[co.phone?`Phone: ${co.phone}`:"",co.email?`Email: ${co.email}`:""].filter(Boolean).join(" | ")}</div>`:""}
      ${co.ntn?`<div class="p-sub">NTN: ${co.ntn}</div>`:""}
    </div>
    <div class="p-brand">
      <div class="p-brand-name">AryanaSoft</div>
      <div class="p-brand-sub">ACCOUNTING SYSTEM</div>
    </div>
  </div>
  ${withDivider ? `<div class="p-divider"></div>` : ""}`;
}


// Title bar — the header line runs into a boxed report name at its right end
// (A4). Used by Bills, SOA and every list report. Thermal receipts get a plain line + centred title.
export function printTitleBar(title){
  return `<div class="p-titlebar"><div class="p-tb-line"></div><div class="p-doc-title">${rpEsc(title)}</div></div>`;
}


// Footer / terms / signature block — shared by every print template.
// kind: "bill" (signature shown, uses Bill T&C) | "soa" (no signature, uses SOA T&C)
export function printFooterBlock(kind){
  const co = DB.getObj("company");
  const terms = kind==="report" ? "" : (kind==="soa" ? co.soaTermsText : co.billTermsText);
  return `
    ${terms?`<div class="p-terms"><b>Terms &amp; Conditions:</b> ${terms.replace(/\n/g,"<br/>")}</div>`:""}
    ${(kind!=="soa" && kind!=="report")?`
    <div class="p-sign"><div class="p-sign-row">
      <div class="p-sign-label">Authorized Signature:</div>
      <div class="p-sign-line">${(co.signatureLabel && co.signatureLabel!=="Authorized Signature") ? rpEsc(co.signatureLabel) : "&nbsp;"}</div>
    </div></div>`:""}
    <div class="p-foot">Printed by AryanaSoft Accounting Software | Dev by Inayatullah Alozai +93748109584</div>
  `;
}


// The party's full live ledger for printing — identical to what its SOA screen
// builds (a "Both"-linked party's other side is merged in, running balance recomputed).
export function printPartyLedger(kind, partyId){
  const own = kind==="sale" ? buildCustomerLedger(partyId) : buildSupplierLedger(partyId);
  const linkedId = kind==="sale"
    ? (DB.get("customers")||[]).find(c=>c.id===partyId)?.linkedSupplierId
    : (DB.get("suppliers")||[]).find(x=>x.id===partyId)?.linkedCustomerId;
  if (!linkedId) return own;
  const other = kind==="sale" ? buildSupplierLedger(linkedId) : buildCustomerLedger(linkedId);
  const merged = [...own, ...other].sort((a,b)=>{
    const d=a.date.localeCompare(b.date);
    return d!==0 ? d : (a.createdAt||"").localeCompare(b.createdAt||"");
  });
  let run = 0;
  return merged.map(e=>{ run += (e.debit - e.credit); return {...e, runBal:run}; });
}


// Bill receipt — used identically by Sale Bill AND Purchase Bill
// kind: "sale" | "purchase"
// Settings → Branding & Print → "Previous Balance on Print".
// key: saleBill | purchaseBill | saleReturn | purchaseReturn. Default ON — only an explicit false hides it.
const printShowsPrevBal = key => DB.getObj("company").printPrevBalance?.[key] !== false;


export function buildBillReceiptHTML(b, kind){
  const cur = DB.getObj("company").currency ?? "Rs.";
  const partyLabel = kind==="sale" ? "Customer" : "Supplier";
  const partyName  = kind==="sale" ? (b.customerName||"Walk In Customer") : (b.supplierName||"—");
  const partyId    = kind==="sale" ? b.customerId : b.supplierId;
  const fmtSigned  = v => v<0 ? `-${cur} ${fmtAmt(Math.abs(v))}` : `${cur} ${fmtAmt(v)}`;

  // Effective paid amount — for a sale bill with "return change as cash" checked,
  // only the actual bill value counts toward the ledger, not the overpaid cash
  // handed back (mirrors buildCustomerLedger()'s own payment-entry logic exactly).
  const paid = b.netPaid || 0;
  const effectivePaid = (kind==="sale" && b.returnCash && paid > (b.netTotal||0))
    ? (b.netTotal||0) : paid;

  // Previous / Invoice / Total Balance — read straight from the party's live SOA
  // ledger (same merged ledger the SOA screens show, "Both"-linked party included),
  // so it always matches the SOA: Previous = the running balance right after the
  // last transaction that sorts before this bill (any earlier payment the same day,
  // edited old entries, etc. are already in it); Invoice Balance = this bill's own
  // ledger effect (bill + its payment); Total = Previous + Invoice.
  // Sign follows the SOA: customer +ve = they owe us; supplier -ve = we owe them.
  const led = partyId ? printPartyLedger(kind, partyId) : [];
  const firstIdx = led.findIndex(e=>e.sourceId===b.id);
  let prevBalance = 0;
  let invoiceBalance = (kind==="sale" ? 1 : -1) * ((b.netTotal||0) - effectivePaid);
  if (firstIdx !== -1) {
    prevBalance = firstIdx>0 ? led[firstIdx-1].runBal : 0;
    invoiceBalance = led.filter(e=>e.sourceId===b.id).reduce((t,e)=>t+(e.debit-e.credit),0);
  }
  const totalBalance = prevBalance + invoiceBalance;
  // The printed invoice number is the bill's own number, so the prefix is the one set in Settings (it used to be a fixed "ARY-").
  const printNo = String(b.no||"");

  const rows = (b.items||[]).map((it,i)=>`
    <tr>
      <td>${i+1}</td>
      <td>${it.name}${it.dmg?' <b style="font-size:.85em">(Damaged)</b>':""}</td>
      <td style="text-align:right">${it.qty}</td>
      <td style="text-align:right">${cur} ${fmtAmt(it.rate)}</td>
      <td style="text-align:right">${cur} ${fmtAmt(it.amount)}</td>
    </tr>`).join("");

  return `
    ${printCompanyHeader(false)}
    ${printTitleBar(kind==="sale"?"Sale Invoice":"Purchase Invoice")}
    <div class="p-2col">
      <div>
        <div class="p-detail-hd">${partyLabel} Details</div>
        <div class="p-detail-name">Name: ${partyName}</div>
        ${b.phone?`<div class="p-detail-line">Cell No: ${b.phone}</div>`:""}
        ${b.address?`<div class="p-detail-line">Address: ${b.address}</div>`:""}
      </div>
      <div style="width:230px">
        <div class="p-meta-row"><span>Invoice No.</span><b>${printNo}</b></div>
        <div class="p-meta-row"><span>Invoice Date.</span><b>${fmtDateTime(b.date, b.createdAt)}</b></div>
        ${(b.dueDate&&(b.remaining||0)>0)?`<div class="p-meta-row"><span>Due Date</span><b>${b.dueDate}</b></div>`:""}
        ${(kind==="purchase"&&b.supplierInvoiceNo)?`<div class="p-meta-row"><span>Supplier Inv.</span><b>${String(b.supplierInvoiceNo).replace(/&/g,"&amp;").replace(/</g,"&lt;")}</b></div>`:""}
      </div>
    </div>

    <table class="p-items-b">
      <thead><tr><th>S.NO</th><th>Item Description</th><th style="text-align:right">Qty</th>
        <th style="text-align:right">Price</th><th style="text-align:right">Amount</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>

    <div class="p-2col" style="align-items:flex-start">
      <div style="flex:1">
        ${b.comments?`<div class="p-note-hd">Comments / Note:</div><div class="p-note-body">${b.comments}</div>`:""}
      </div>
      <div class="p-box" style="min-width:${(b.printOpt||b.printSize)==="58"||(b.printOpt||b.printSize)==="80"?"auto":"260px"}">
        <div class="p-box-row"><span>SubTotal:</span><span>${cur} ${fmtAmt(b.subTotal||0)}</span></div>
        ${(b.discAmt||0)>0?`<div class="p-box-row"><span>Discount:</span><span>${cur} ${fmtAmt(b.discAmt)}</span></div>`:""}
        ${(b.extraCharges||0)>0?`<div class="p-box-row"><span>Delivery / Extra:</span><span>${cur} ${fmtAmt(b.extraCharges)}</span></div>`:""}
        ${(b.taxAmt||0)>0?`<div class="p-box-row"><span>${b.pricesIncludeTax?"Tax (included):":"Tax:"}</span><span>${cur} ${fmtAmt(b.taxAmt)}</span></div>`:""}
        <div class="p-box-row"><span>Net Amount:</span><span>${cur} ${fmtAmt(b.netTotal||0)}</span></div>
        <div class="p-box-row"><span>Paid Amount:</span><span>${cur} ${fmtAmt(effectivePaid)}</span></div>
        <div class="p-box-row"><span>Invoice Balance:</span><span>${fmtSigned(invoiceBalance)}</span></div>
        ${printShowsPrevBal(kind==="sale"?"saleBill":"purchaseBill")?`<div class="p-box-row"><span>Previous Balance:</span><span>${fmtSigned(prevBalance)}</span></div>
        <div class="p-box-row tot"><span>Total Balance:</span><span>${fmtSigned(totalBalance)}</span></div>`:""}
      </div>
    </div>

    ${printFooterBlock("bill")}
  `;
}



// Return receipt — used identically by Sale Return AND Purchase Return
// kind: "sale" | "purchase". Same look as the bill receipt; Previous Balance is read from the
// party's live SOA ledger (the running balance just before this return), so it always matches the SOA.
// Sign follows the SOA: customer +ve = they owe us; supplier -ve = we owe them (printed with a minus).
function buildReturnReceiptHTML(r, kind){
  const cur = DB.getObj("company").currency ?? "Rs.";
  const isSale = kind==="sale";
  const partyLabel = isSale ? "Customer" : "Supplier";
  const partyName  = isSale ? (r.customerName||"Walk In Customer") : (r.supplierName||"—");
  const partyId    = isSale ? r.customerId : r.supplierId;
  const fmtSigned  = v => v<0 ? `-${cur} ${fmtAmt(Math.abs(v))}` : `${cur} ${fmtAmt(v)}`;

  const items    = r.items||[];
  const subTotal = r.subTotal || items.reduce((t,it)=>t+(it.returnPrice||0),0);
  const disc     = r.totalDisc||0;
  const net      = r.netRefundable ?? (subTotal-disc);
  const cashBank = (r.cashRefund||0)+(r.bankRefund||0);

  const led = partyId ? printPartyLedger(kind, partyId) : [];
  const mine = e=>e.sourceId===r.id;
  const firstIdx = led.findIndex(mine);
  let prevBalance = 0;
  let returnBalance = isSale ? (cashBank-net) : (net-cashBank);
  if (firstIdx !== -1) {
    prevBalance = firstIdx>0 ? led[firstIdx-1].runBal : 0;
    returnBalance = led.filter(mine).reduce((t,e)=>t+(e.debit-e.credit),0);
  }
  const totalBalance = prevBalance + returnBalance;

  const origBill = (DB.get("bills")||[]).find(b=>b.id===r.billId);
  const againstNo = r.billNo ? String(r.billNo) : "";

  const rows = items.map((it,i)=>`
    <tr>
      <td>${i+1}</td>
      <td>${rpEsc(it.name)}${(it.dmgLine?it.returnQty:it.dmgQty)>0?` <b style="font-size:.85em">(Damaged${it.dmgLine?"":": "+it.dmgQty})</b>`:""}</td>
      <td style="text-align:right">${it.returnQty||0}</td>
      <td style="text-align:right">${cur} ${fmtAmt(it.rate)}</td>
      <td style="text-align:right">${cur} ${fmtAmt(it.returnPrice ?? ((it.returnQty||0)*(it.rate||0)))}</td>
    </tr>`).join("");

  return `
    ${printCompanyHeader(false)}
    ${printTitleBar(isSale?"Sale Return":"Purchase Return")}
    <div class="p-2col">
      <div>
        <div class="p-detail-hd">${partyLabel} Details</div>
        <div class="p-detail-name">Name: ${rpEsc(partyName)}</div>
        ${origBill?.phone?`<div class="p-detail-line">Cell No: ${rpEsc(origBill.phone)}</div>`:""}
        ${origBill?.address?`<div class="p-detail-line">Address: ${rpEsc(origBill.address)}</div>`:""}
      </div>
      <div style="width:230px">
        <div class="p-meta-row"><span>Return No.</span><b>${rpEsc(r.refNo||"")}</b></div>
        <div class="p-meta-row"><span>Return Date.</span><b>${fmtDateTime(r.date, r.createdAt)}</b></div>
        ${againstNo?`<div class="p-meta-row"><span>Against Invoice</span><b>${rpEsc(againstNo)}</b></div>`:""}
      </div>
    </div>

    <table class="p-items-b">
      <thead><tr><th>S.NO</th><th>Item Description</th><th style="text-align:right">Qty</th>
        <th style="text-align:right">Price</th><th style="text-align:right">Amount</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>

    <div class="p-2col" style="align-items:flex-start">
      <div style="flex:1">
        ${r.reason?`<div class="p-note-hd">Reason:</div><div class="p-note-body">${rpEsc(r.reason)}</div>`:""}
        ${r.note?`<div class="p-note-hd">Comments / Note:</div><div class="p-note-body">${rpEsc(r.note)}</div>`:""}
      </div>
      <div class="p-box" style="min-width:260px">
        <div class="p-box-row"><span>SubTotal:</span><span>${cur} ${fmtAmt(subTotal)}</span></div>
        ${disc>0?`<div class="p-box-row"><span>Discount:</span><span>${cur} ${fmtAmt(disc)}</span></div>`:""}
        <div class="p-box-row"><span>Net Total:</span><span>${cur} ${fmtAmt(net)}</span></div>
        <div class="p-box-row"><span>Refunded Amount:</span><span>${cur} ${fmtAmt(cashBank)}</span></div>
        <div class="p-box-row"><span>Return Balance:</span><span>${fmtSigned(returnBalance)}</span></div>
        ${printShowsPrevBal(isSale?"saleReturn":"purchaseReturn")?`<div class="p-box-row"><span>Previous Balance:</span><span>${fmtSigned(prevBalance)}</span></div>
        <div class="p-box-row tot"><span>Total Balance:</span><span>${fmtSigned(totalBalance)}</span></div>`:""}
      </div>
    </div>

    ${printFooterBlock("bill")}
  `;
}

export const printReturn = (r, kind) => openPrintWindow(buildReturnReceiptHTML(r, kind), "a4");


// SOA statement — used identically by Customer SOA AND Supplier SOA
// kind: "customer" | "supplier"  ·  rows: [{date,type,ref,note,debit,credit,runBal}]
// Sign convention preserved exactly as each module originally used it:
//   customer: negative closing/runBal = red (we owe them)   · positive = green
//   supplier: positive closing/runBal = red (we owe them)   · negative = green
export function buildSOAReceiptHTML(kind, party, rows, closingBal, cur, fromDate, toDate){
  const partyLabel = kind==="customer" ? "Customer" : "Supplier";
  const docTitle = kind==="customer" ? "Customer Account Statement" : "Supplier Account Statement";

  // closingBal arrives from calcSupSOABalance()'s own convention (positive = WE
  // owe the supplier) — the opposite of this table's own row runBal values
  // (from buildSupplierLedger, negative = we owe them) and of the print
  // convention we want everywhere (owe-them = minus). Flip it here, in the
  // print layer only — calcSupSOABalance() itself is never touched.
  if (kind==="supplier") closingBal = -closingBal;

  // Opening Balance — the party's cumulative balance strictly before the first
  // visible row, derived from that row's own already-correct absolute runBal
  // (so this is always accurate, whenever this gets printed). If there are no
  // rows in the selected range, opening = closing (nothing happened between).
  const openingBal = rows.length
    ? rows[0].runBal - (rows[0].debit - rows[0].credit)
    : closingBal;
  const totalDebit  = rows.reduce((s,e)=>s+(e.debit||0),0);
  const totalCredit = rows.reduce((s,e)=>s+(e.credit||0),0);

  // Sign shown as an actual minus (not just color) since this prints in mono.
  // Convention (matches the rest of the app): customer positive = they owe us;
  // supplier positive = we owe them.
  const fmtSigned = v => `${v<0?"-":""}${cur} ${fmtAmt(Math.abs(v))}`;

  const rowsHTML = rows.map(e=>`
    <tr>
      <td>${fmtDate(e.date)}</td>
      <td>${e.type||""}</td>
      <td>${e.ref||"—"}</td>
      <td>${e.note||"—"}</td>
      <td style="text-align:right">${e.debit>0?`${cur} ${fmtAmt(e.debit)}`:"—"}</td>
      <td style="text-align:right">${e.credit>0?`${cur} ${fmtAmt(e.credit)}`:"—"}</td>
      <td style="text-align:right;font-weight:600">${fmtSigned(e.runBal)}</td>
    </tr>`).join("");

  return `
    ${printCompanyHeader(false)}
    ${printTitleBar(docTitle)}
    <div class="p-2col">
      <div>
        <div class="p-detail-hd">${partyLabel} Details</div>
        <div class="p-detail-name">Name: ${party?.name||"—"}</div>
        ${party?.phone?`<div class="p-detail-line">Cell No: ${party.phone}</div>`:""}
        ${party?.address?`<div class="p-detail-line">Address: ${party.address}</div>`:""}
      </div>
      <div style="width:230px">
        <div class="p-meta-row"><span>From Date:</span><b>${fromDate?fmtDate(fromDate):"Beginning"}</b></div>
        <div class="p-meta-row"><span>To Date:</span><b>${toDate?fmtDate(toDate):fmtDate(todayS())}</b></div>
      </div>
    </div>

    <table class="p-items-b p-items-boxed">
      <thead><tr><th>Date</th><th>Type</th><th>Ref No.</th><th>Note / Description</th>
        <th style="text-align:right">Debit</th><th style="text-align:right">Credit</th>
        <th style="text-align:right">Balance</th></tr></thead>
      <tbody>
        <tr style="background:#f8fafc">
          <td>${fromDate?fmtDate(fromDate):"—"}</td>
          <td><b>Opening Bal</b></td><td>—</td><td>Opening Balance Brought Forward</td>
          <td style="text-align:right">—</td><td style="text-align:right">—</td>
          <td style="text-align:right;font-weight:700">${fmtSigned(openingBal)}</td>
        </tr>
        ${rowsHTML}
      </tbody>
    </table>

    <div class="p-box" style="max-width:280px;margin-left:auto;margin-top:10px">
      <div class="p-box-row"><span>Total Debit:</span><span>${cur} ${fmtAmt(totalDebit)}</span></div>
      <div class="p-box-row"><span>Total Credit:</span><span>${cur} ${fmtAmt(totalCredit)}</span></div>
      <div class="p-box-row tot"><span>Closing Balance:</span><span>${fmtSigned(closingBal)}</span></div>
    </div>

    ${printFooterBlock("soa")}
  `;
}


// Generic ledger/list receipt — used by simpler list modules (Expenses, Assets, Investment/Withdrawal, etc.)
// columns: [{key,label,align}]  ·  rows: plain objects  ·  title: doc title shown at top
function buildListReceiptHTML(title, columns, rows, totalLabel, totalValue, cur){
  const rowsHTML = rows.map(r=>`
    <tr>${columns.map(c=>`<td style="${c.align?`text-align:${c.align}`:""}">${r[c.key]??"—"}</td>`).join("")}</tr>
  `).join("");
  return `
    ${printCompanyHeader()}
    <div style="text-align:center;margin:4px 0"><span class="p-doctype">${title}</span></div>
    <div class="p-divider"></div>
    <table class="p-items">
      <thead><tr>${columns.map(c=>`<th style="${c.align?`text-align:${c.align}`:""}">${c.label}</th>`).join("")}</tr></thead>
      <tbody>${rowsHTML}</tbody>
    </table>
    ${totalLabel?`<div class="p-divider"></div><div class="p-tot bold"><span>${totalLabel}</span><span>${cur} ${fmtAmt(totalValue)}</span></div>`:""}
    ${printFooterBlock()}
  `;
}


// ══════════════════════════════════════════════════════════════
// LIST-REPORT PRINT TEMPLATE (v2)
// Used by: Cashbook, Bank History, Inventory, Item (Stock) Ledger, Debit List,
// Credit List, Sale/Purchase Bills Record, Assets History, Expenses List,
// Investment / Withdrawal lists.
// Layout is the SOA layout: shop header (logo + name) · centred report title ·
// two-column panel (LEFT: details block e.g. "BANK DETAILS / Name: …" ·
// RIGHT: From Date / To Date, or "As on Date") · SOA-style table (grey header
// grid, row-by-row boxed data rows) · optional Opening row · Total/Closing row.
// Deliberately has NO Terms & Conditions and NO signature block.
//
// opts: { title, details:{heading,name,lines:[]}, subLines:[filters],
//         fromDate, toDate, asOn:true, columns:[{label,align}],
//         rows:[[cell,...]], openingRow:[cell,...]|null, totalRow:[cell,...]|null }
// A cell is plain text/number (escaped here) or {t, b:bold, c:color, span:colspan, al:align}.
// ══════════════════════════════════════════════════════════════
export const rpEsc = s => String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");

export const rpMoney = (v, cur) => `${v<0?"-":""}${cur} ${fmtAmt(v)}`;


// Column picker -> print/CSV: ids the user un-ticked in "Columns ▾" are left out. map = {colId:[zero-based output index, ...]}
export const hiddenIdx=(cs,map)=>Object.keys(map).filter(k=>!cs.has(k)).reduce((a,k)=>a.concat(map[k]),[]);

export const dropIdx=(arr,hide)=>(hide&&hide.length)?arr.filter((_,i)=>!hide.includes(i)):arr;

export function buildReportHTML(o){
  const hideSet = new Set(o.hide||[]);
  const cols = (o.columns || []).filter((_,i)=>!hideSet.has(i));
  // drop hidden columns from a row; a merged cell shrinks by the number of hidden columns it covered
  const dropCells = cells => { if(!hideSet.size) return cells; let ci=0; const out=[];
    cells.forEach(c=>{ const obj=(c&&typeof c==="object")?c:{t:c}; const sp=obj.span||1; let keep=0;
      for(let k=ci;k<ci+sp;k++) if(!hideSet.has(k)) keep++; ci+=sp; if(!keep) return; out.push(sp===1?c:{...obj,span:keep}); });
    return out; };
  const rowHTML = (cells0, cls="") => {
    const cells = dropCells(cells0);
    let ci = 0;
    const tds = cells.map(c=>{
      const obj = (c && typeof c==="object") ? c : {t:c};
      const span = obj.span || 1;
      const al = obj.al || cols[ci]?.align;
      ci += span;
      const st = [al?`text-align:${al}`:"", al==="right"?"white-space:nowrap":"", obj.b?"font-weight:700":"", obj.c?`color:${obj.c}`:""]
        .filter(Boolean).join(";");
      return `<td${span>1?` colspan="${span}"`:""} style="${st}">${rpEsc(obj.t).replace(/\n/g,"<br/>")}</td>`;
    }).join("");
    return `<tr class="${cls}">${tds}</tr>`;
  };

  // LEFT block — entity details (bank / item …) and/or the active filters
  const lines = [...((o.details && o.details.lines) || []), ...(o.subLines || [])].filter(Boolean);
  const hasLeft = !!(o.details || lines.length);
  const heading = (o.details && o.details.heading) || "Filters";
  const left = hasLeft
    ? `<div>
        <div class="p-detail-hd">${rpEsc(heading)}</div>
        ${o.details && o.details.name ? `<div class="p-detail-name">${rpEsc(o.details.name)}</div>` : ""}
        ${lines.map(l=>`<div class="p-detail-line">${rpEsc(l)}</div>`).join("")}
      </div>`
    : `<div></div>`;

  // RIGHT block — period, same alignment as the SOA (label left, bold value right)
  const metaRows = o.asOn
    ? [["As on Date:", fmtDate(todayS())]]
    : [["From Date:", o.fromDate ? fmtDate(o.fromDate) : "Beginning"],
       ["To Date:",   o.toDate   ? fmtDate(o.toDate)   : fmtDate(todayS())]];
  const right = `<div style="width:230px">${metaRows.map(([l,v])=>
    `<div class="p-meta-row"><span>${l}</span><b>${rpEsc(v)}</b></div>`).join("")}</div>`;

  const body = (o.rows||[]).length
    ? o.rows.map(r=>rowHTML(r)).join("")
    : `<tr><td colspan="${cols.length||1}" style="text-align:center;color:#6b7280">No records found for this selection.</td></tr>`;

  return `
    <style>
      table.rp-t thead{display:table-header-group}
      table.rp-t tr{page-break-inside:avoid}
      table.rp-t th{background:#e5e7eb}
      table.rp-t td{vertical-align:top}
      table.rp-t tr.rp-open td{background:#f8fafc;font-weight:700}
      table.rp-t tr.rp-total td{background:#f1f5f9;font-weight:700}
    </style>
    ${printCompanyHeader(false)}
    ${printTitleBar(o.title)}
    <div class="p-2col">${left}${right}</div>
    <table class="p-items-b p-items-boxed rp-t">
      <thead><tr>${cols.map(c=>`<th style="text-align:${c.align||"left"}">${rpEsc(c.label)}</th>`).join("")}</tr></thead>
      <tbody>
        ${o.openingRow ? rowHTML(o.openingRow,"rp-open") : ""}
        ${body}
        ${o.totalRow ? rowHTML(o.totalRow,"rp-total") : ""}
      </tbody>
    </table>
    ${printFooterBlock("report")}
  `;
}
