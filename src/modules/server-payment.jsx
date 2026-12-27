// Customer / supplier payment form and the Cheques module. Everything is saved by the server (migration 0040).
import { useEffect, useRef, useState } from "react";
import { cancelPayment, chequeList, createPayment, openBills, paymentVersion, settleCheque, updatePayment } from "../lib/paymentApi.ts";
import { PayPrintRow, buildPaymentReceiptHTML, payOpts } from "./customer-payment.jsx";
import { navPreset } from "./dashboard.jsx";
import { SoaDate, soaDateAllowed, todayS } from "./dates-entries.jsx";
import { DB } from "./db.jsx";
import { fmtAmt, fmtDate } from "./format-utils.jsx";
import { C } from "./layout.jsx";
import { calcCustomerDisplayBalance, calcSupplierDisplayBalance } from "./ledger.jsx";
import { openPrintWindow } from "./print.jsx";
import { playConfirmSound } from "./sounds-discounts.jsx";
import { Btn, Modal, TD, TR, Tbl } from "./ui-kit.jsx";

const num = v => Math.round((parseFloat(v) || 0) * 100) / 100;
const box = { width: "100%", height: 34, border: `1px solid ${C.slate[200]}`, borderRadius: 6, padding: "0 10px", fontSize: 13, color: "var(--as-text)", background: "#fff" };
const Field = ({ label, children }) => (<label style={{ display: "block", fontSize: 12.5, color: "var(--as-text-2)" }}><div style={{ marginBottom: 3 }}>{label}</div>{children}</label>);
const grid = { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(190px,1fr))", gap: 10 };
const card = { background: "#fff", border: `1px solid ${C.slate[200]}`, borderRadius: 10, padding: 14, marginTop: 12 };

// One box: type a name or phone number, pick from the list (arrow keys + Enter work too)
function PartySearch({ parties, value, onPick, placeholder }) {
  const [text, setText] = useState(null);          // null = not typing, show the selected name
  const [at, setAt] = useState(0);
  const picked = parties.find(p => p.id === value);
  const words = (text || "").toLowerCase().split(/\s+/).filter(Boolean);
  const digits = (text || "").replace(/\D/g, "");
  const hits = !(text || "").trim() ? [] : parties.filter(p => {
    const name = (p.name || "").toLowerCase(), phone = String(p.phone || "").replace(/\D/g, "");
    return words.every(w => name.includes(w)) || (digits.length >= 3 && phone.includes(digits));
  }).slice(0, 30);
  const choose = p => { onPick(p.id); setText(null); };
  const key = e => {
    if (e.key === "ArrowDown") { e.preventDefault(); setAt(a => Math.min(a + 1, hits.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setAt(a => Math.max(a - 1, 0)); }
    else if (e.key === "Enter" && hits[at]) { e.preventDefault(); choose(hits[at]); }
    else if (e.key === "Escape") setText(null);
  };
  return (
    <div style={{ position: "relative" }}>
      <input style={box} value={text === null ? (picked?.name || "") : text} placeholder={placeholder} autoComplete="off"
        onFocus={e => { setText(""); setAt(0); e.target.select(); }} onBlur={() => setText(null)} onKeyDown={key}
        onChange={e => { setText(e.target.value); setAt(0); }} />
      {!!(text || "").trim() && (
        <div style={{ position: "absolute", zIndex: 30, left: 0, right: 0, top: 36, maxHeight: 260, overflowY: "auto", background: "#fff", border: `1px solid ${C.slate[200]}`, borderRadius: 6, boxShadow: "0 8px 24px rgba(0,0,0,.12)" }}>
          {hits.length === 0 ? <div style={{ padding: 10, fontSize: 12.5, color: "var(--as-text-3)" }}>No match found.</div>
            : hits.map((p, i) => (
              <div key={p.id} onMouseDown={e => { e.preventDefault(); choose(p); }} onMouseEnter={() => setAt(i)}
                style={{ padding: "7px 10px", cursor: "pointer", fontSize: 13, background: i === at ? C.slate[100] : "transparent", display: "flex", justifyContent: "space-between", gap: 8 }}>
                <span style={{ color: "var(--as-text)" }}>{p.name}</span><span style={{ color: "var(--as-text-3)" }}>{p.phone || ""}</span>
              </div>))}
        </div>)}
    </div>);
}

// Cash in hand and every bank, as they are now
function MoneyNow({ cur }) {
  const cash = (DB.get("cashbook") || []).reduce((s, e) => s + (e.type === "in" ? 1 : -1) * (Number(e.amount) || 0), 0);
  const items = [["Cash", cash], ...(DB.get("banks") || []).filter(b => b.status !== "inactive").map(b => [b.name, Number(b.balance) || 0])];
  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
      {items.map(([name, v], i) => (
        <div key={i} style={{ background: "#fff", border: `1px solid ${C.slate[200]}`, borderRadius: 8, padding: "6px 12px", minWidth: 120 }}>
          <div style={{ fontSize: 11.5, color: "var(--as-text-3)" }}>{name}</div>
          <div style={{ fontSize: 14, fontWeight: 700, color: v < 0 ? C.red[600] : "var(--as-text)" }}>{v < 0 ? "-" : ""}{cur} {fmtAmt(Math.abs(v))}</div>
        </div>))}
    </div>);
}

const Info = ({ label, value, strong }) => (
  <div style={{ display: "flex", justifyContent: "space-between", gap: 10, padding: "6px 0", borderTop: `1px solid ${C.slate[100]}`, fontSize: 13 }}>
    <span style={{ color: "var(--as-text-3)" }}>{label}</span>
    <span style={{ textAlign: "right", color: "var(--as-text)", fontWeight: strong ? 700 : 500, fontSize: strong ? 15 : 13, overflowWrap: "anywhere" }}>{value || "—"}</span>
  </div>);

export function ServerPaymentForm({ kind, edit, onDone }) {
  const isC = kind === "customer", cur = DB.getObj("company").currency ?? "Rs.", po = payOpts();
  const parties = (DB.get(isC ? "customers" : "suppliers") || []).filter(p => p.status !== "inactive" || p.id === (isC ? edit?.customerId : edit?.supplierId));
  const banks = DB.get("banks") || [];
  const preset = edit ? (isC ? edit.customerId : edit.supplierId) : navPreset()?.[isC ? "payCustId" : "paySupId"];
  const [partyId, setPartyId] = useState(preset || "");
  const [mode, setMode] = useState(edit?.mode || (isC ? "receive" : "send"));
  const [cash, setCash] = useState(edit?.cashAmt ? String(edit.cashAmt) : "");
  const [bank, setBank] = useState(edit?.bankAmt ? String(edit.bankAmt) : "");
  const [bankId, setBankId] = useState(edit?.bankId || "");
  const [bankRef, setBankRef] = useState(edit?.chequeNo || "");
  const [cheques, setCheques] = useState(edit?.cheques || []);
  const [discount, setDiscount] = useState(edit?.deduction ? String(edit.deduction) : "");
  const [viaOn, setViaOn] = useState(edit?.method === "customer");
  const [viaId, setViaId] = useState(edit?.method === "customer" ? edit.customerId : "");
  const [viaAmt, setViaAmt] = useState(edit?.method === "customer" ? String(edit.amount) : "");
  const [auto, setAuto] = useState(!edit?.bills?.length);
  const [bills, setBills] = useState([]);
  const [pick, setPick] = useState(() => Object.fromEntries((edit?.bills || []).map(b => [b.billId, String(b.amount)])));
  const [note, setNote] = useState(edit ? (edit.method === "customer" ? (edit.note || "").split(" | ")[1] || "" : edit.note || "") : "");
  const [soaDate, setSoaDate] = useState(edit?.soaDate || "");
  const [printSize, setPrintSize] = useState(po.printDefault || "none");
  const [reason, setReason] = useState("");
  const [version, setVersion] = useState(null);
  const [msg, setMsg] = useState({ type: "", text: "" });
  const [busy, setBusy] = useState(false);
  const req = useRef(null), sending = useRef(false);

  const party = parties.find(p => p.id === partyId);
  const settles = isC ? mode === "receive" : mode === "send";
  const balance = party ? (isC ? calcCustomerDisplayBalance(party.id) : calcSupplierDisplayBalance(party.id)) : 0;
  const chequeTotal = cheques.reduce((s, c) => s + num(c.amount), 0);
  const total = viaOn ? num(viaAmt) : num(cash) + num(bank) + chequeTotal;
  const disc = settles ? num(discount) : 0;
  // the screen shows the money of THIS payment on top of today's balance (an edit has the old one already inside)
  const before = edit && party ? balance + (settles ? (edit.amount || 0) + (edit.deduction || 0) : -(edit.amount || 0)) : balance;
  const after = settles ? before - total - disc : before + total;
  const money = v => `${v < 0 ? "-" : ""}${cur} ${fmtAmt(Math.abs(v))}`;

  useEffect(() => { if (edit) paymentVersion(edit.id).then(r => { if (r.ok) setVersion(r.data); }); }, [edit?.id]);
  useEffect(() => {
    let on = true; setBills([]);
    if (partyId && settles) openBills(kind, partyId, edit?.id || null).then(r => { if (on && r.ok) setBills(r.data || []); });
    return () => { on = false; };
  }, [partyId, settles]);

  const setCheque = (i, k, v) => setCheques(cheques.map((c, j) => j === i ? { ...c, [k]: v } : c));
  const reset = () => { setCash(""); setBank(""); setBankRef(""); setCheques([]); setDiscount(""); setViaAmt(""); setPick({}); setNote(""); setSoaDate(""); setPartyId(""); setViaId(""); };

  const save = async () => {
    if (sending.current) return;
    const fail = text => setMsg({ type: "err", text });
    if (!partyId) return fail(`Select the ${kind}.`);
    if (total <= 0) return fail("Enter the amount.");
    if (!viaOn && num(bank) > 0 && !bankId) return fail("Select the bank.");
    if (viaOn && !viaId) return fail("Select the customer.");
    if (edit && reason.trim().length < 3) return fail("Write the reason for this change.");
    if (edit && !version) return fail("The server has not answered yet. Please try again.");
    const data = {
      partyKind: kind, mode, partyId, note: note.trim(), discount: disc,
      ...(viaOn ? { viaAmount: num(viaAmt), viaCustomerId: viaId }
        : { cash: num(cash), bank: num(bank), bankId: num(bank) > 0 ? bankId : null, bankRef: bankRef.trim(),
            cheques: cheques.map(c => ({ no: (c.no || "").trim(), amount: num(c.amount), date: c.date, drawerBank: c.drawerBank || "", bankId: c.bankId || null })) }),
      ...(!settles ? {} : auto ? { autoBills: true } : { bills: Object.entries(pick).filter(([, v]) => num(v) > 0).map(([billId, v]) => ({ billId, amount: num(v) })) }),
      ...(soaDate && soaDateAllowed() ? { soaDate } : {}),
    };
    sending.current = true; setBusy(true); setMsg({ type: "", text: "" });
    try {
      const key = JSON.stringify(data);
      if (!req.current || req.current.key !== key) req.current = { key, id: crypto.randomUUID() };
      const r = edit ? await updatePayment(edit.id, { ...data, version, editReason: reason.trim() }) : await createPayment({ ...data, requestId: req.current.id });
      if (!r.ok) return fail(r.error);
      req.current = null; playConfirmSound();
      if (printSize !== "none" && r.data.payment) openPrintWindow(buildPaymentReceiptHTML(r.data.payment, kind, printSize), printSize);
      if (edit) { onDone && onDone(); return; }
      reset();
      setMsg({ type: "ok", text: `${r.data.no} saved.${r.data.warning ? " Note: " + r.data.warning : ""}` });
    } finally { sending.current = false; setBusy(false); }
  };

  const last = !party ? null : (DB.get(`${kind}_payments`) || []).filter(x => (isC ? x.customerId : x.supplierId) === party.id && x.id !== edit?.id)
    .sort((x, y) => String(y.createdAt || "").localeCompare(String(x.createdAt || "")))[0];
  const head = { fontSize: 11.5, fontWeight: 700, letterSpacing: ".05em", textTransform: "uppercase", color: "var(--as-text-3)", margin: "16px 0 8px" };
  const seg = on => ({ padding: "7px 18px", border: "none", cursor: "pointer", fontSize: 13, fontWeight: 700, borderRadius: 6, background: on ? C.indigo[600] : "transparent", color: on ? "#fff" : "var(--as-text-2)" });
  const balTile = (label, v, show, color) => (
    <div style={{ background: "#fff", border: `1px solid ${C.slate[200]}`, borderRadius: 8, padding: "8px 10px" }}>
      <div style={{ fontSize: 11.5, color: "var(--as-text-3)" }}>{label}</div>
      <div style={{ fontSize: 17, fontWeight: 800, color: color || "var(--as-text)" }}>{show ? money(v) : "—"}</div>
    </div>);
  return (
    <div>
      {edit && <div style={{ display: "flex", justifyContent: "space-between", marginTop: 10 }}><b>Edit {edit.refNo}</b><Btn variant="ghost" onClick={onDone}>Back</Btn></div>}
      <MoneyNow cur={cur} />
      <div style={{ ...card, padding: 0 }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "flex-end", padding: 16, borderBottom: `1px solid ${C.slate[100]}` }}>
          <div style={{ flex: "1 1 280px" }}>
            <Field label={isC ? "Customer" : "Supplier"}>
              <PartySearch parties={parties} value={partyId} onPick={id => { setPartyId(id); setPick({}); }} placeholder="Type a name or phone…" />
            </Field>
          </div>
          <div style={{ display: "inline-flex", gap: 2, padding: 3, background: C.slate[100], borderRadius: 8 }}>
            <button type="button" style={seg(mode === "receive")} onClick={() => setMode("receive")}>Receive</button>
            <button type="button" style={seg(mode === "send")} onClick={() => setMode("send")}>Send</button>
          </div>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap" }}>
          <div style={{ flex: "1 1 460px", minWidth: 0, padding: "0 16px 16px" }}>
            <div style={head}>Money</div>
            {!isC && <label style={{ fontSize: 13, display: "block", marginBottom: 8 }}><input type="checkbox" checked={viaOn} onChange={e => setViaOn(e.target.checked)} /> Through a customer</label>}
            {viaOn ? (
              <div style={grid}>
                <Field label="Customer"><PartySearch parties={DB.get("customers") || []} value={viaId} onPick={setViaId} placeholder="Type a name or phone…" />
                  {viaId && <div style={{ fontSize: 11.5, marginTop: 3, color: "var(--as-text-3)" }}>Balance {money(calcCustomerDisplayBalance(viaId))}</div>}</Field>
                <Field label="Amount"><input type="number" min="0" style={box} value={viaAmt} onChange={e => setViaAmt(e.target.value)} /></Field>
              </div>
            ) : (<>
              <div style={grid}>
                <Field label="Cash"><input type="number" min="0" style={box} value={cash} onChange={e => setCash(e.target.value)} /></Field>
                <Field label="Bank amount"><input type="number" min="0" style={box} value={bank} onChange={e => setBank(e.target.value)} /></Field>
                {num(bank) > 0 && <Field label="Bank"><select style={box} value={bankId} onChange={e => setBankId(e.target.value)}><option value="">Select…</option>
                  {banks.map(b => <option key={b.id} value={b.id}>{b.name} ({money(b.balance || 0)})</option>)}</select></Field>}
                {num(bank) > 0 && <Field label="Bank Ref No."><input style={box} value={bankRef} onChange={e => setBankRef(e.target.value)} /></Field>}
              </div>
              {cheques.map((c, i) => (
                <div key={i} style={{ ...grid, marginTop: 8, padding: 10, background: C.slate[50], borderRadius: 8 }}>
                  <Field label="Cheque No."><input style={box} value={c.no || ""} onChange={e => setCheque(i, "no", e.target.value)} /></Field>
                  <Field label="Amount"><input type="number" min="0" style={box} value={c.amount || ""} onChange={e => setCheque(i, "amount", e.target.value)} /></Field>
                  <Field label="Cheque date"><input type="date" style={box} value={c.date || ""} onChange={e => setCheque(i, "date", e.target.value)} /></Field>
                  {mode === "send"
                    ? <Field label="From our bank"><select style={box} value={c.bankId || ""} onChange={e => setCheque(i, "bankId", e.target.value)}><option value="">Select…</option>{banks.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
                    : <Field label="Party's bank"><input style={box} value={c.drawerBank || ""} onChange={e => setCheque(i, "drawerBank", e.target.value)} /></Field>}
                  <div style={{ alignSelf: "end" }}><Btn variant="ghost" onClick={() => setCheques(cheques.filter((_, j) => j !== i))}>Remove</Btn></div>
                </div>))}
              <div style={{ marginTop: 8 }}><Btn variant="ghost" onClick={() => setCheques([...cheques, { date: todayS() }])}>+ Add cheque</Btn></div>
            </>)}
            <div style={head}>Details</div>
            <div style={grid}>
              {settles && <Field label={isC ? "Discount given" : "Discount received"}><input type="number" min="0" style={box} value={discount} onChange={e => setDiscount(e.target.value)} /></Field>}
              <Field label="Note"><input style={box} value={note} maxLength={200} onChange={e => setNote(e.target.value)} /></Field>
              {soaDateAllowed() && <Field label="SOA date"><SoaDate value={soaDate} onChange={setSoaDate} /></Field>}
              {edit && <Field label="Reason for this change (required)"><input style={box} value={reason} onChange={e => setReason(e.target.value)} /></Field>}
            </div>
            {settles && party && (<>
              <div style={head}>Bills</div>
              <label style={{ fontSize: 13 }}><input type="checkbox" checked={auto} onChange={e => setAuto(e.target.checked)} /> Settle the oldest bills automatically</label>
              {bills.length === 0 ? <div style={{ fontSize: 12.5, color: "var(--as-text-3)", marginTop: 6 }}>No unpaid bills. The money stays on the account.</div> : (
                <div style={{ overflowX: "auto", marginTop: 8 }}>
                  <Tbl headers={["Bill", "Date", "Total", "Unpaid", "Pay"]} colRight={[2, 3, 4]}>
                    {bills.map(b => (<TR key={b.billId}><TD bold>{b.no}</TD><TD>{fmtDate(b.date)}</TD><TD right>{fmtAmt(b.total)}</TD><TD right>{fmtAmt(b.open)}</TD>
                      <TD right>{auto ? "auto" : <input type="number" min="0" style={{ ...box, width: 100, height: 28, textAlign: "right" }} value={pick[b.billId] || ""} onChange={e => setPick({ ...pick, [b.billId]: e.target.value })} />}</TD></TR>))}
                  </Tbl>
                </div>)}
            </>)}
          </div>
          <div style={{ flex: "1 0 270px", maxWidth: "100%", padding: 16, background: C.slate[50], borderLeft: `1px solid ${C.slate[100]}` }}>
            {!party ? <div style={{ fontSize: 13, color: "var(--as-text-3)" }}>Search a {kind} to see the details here.</div> : (<>
              <div style={{ fontSize: 16, fontWeight: 800, color: "var(--as-text)", overflowWrap: "anywhere" }}>{party.name}</div>
              <div style={{ marginTop: 8 }}>
                <Info label="Phone" value={party.phone} />
                <Info label="Area" value={party.area} />
                <Info label="Address" value={party.address} />
                <Info label="Last payment" value={last ? `${money(last.amount || 0)} · ${fmtDate(last.date)}` : ""} />
              </div>
            </>)}
            <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
              {balTile("Old balance", before, !!party)}
              {balTile("New balance", after, !!party && total > 0, C.indigo[600])}
            </div>
          </div>
        </div>
        <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", padding: "12px 16px", borderTop: `1px solid ${C.slate[200]}` }}>
          <div style={{ fontSize: 16, fontWeight: 800 }}>Total: {money(total)}{disc > 0 ? <span style={{ fontSize: 13, fontWeight: 500 }}> + discount {money(disc)}</span> : null}</div>
          <div style={{ flex: 1 }} />
          {msg.text && <span style={{ fontSize: 13, color: msg.type === "ok" ? C.green[700] : C.red[600] }}>{msg.text}</span>}
          <PayPrintRow value={printSize} onChange={setPrintSize} />
          <Btn variant="primary" size="md" disabled={busy} onClick={save}>{busy ? "Saving…" : edit ? "Save changes" : "Save payment"}</Btn>
        </div>
      </div>
    </div>);
}

export function ServerCancelPayment({ pay, cur, onClose, onDone }) {
  const [reason, setReason] = useState(""); const [err, setErr] = useState(""); const [version, setVersion] = useState(null); const sending = useRef(false);
  useEffect(() => { paymentVersion(pay.id).then(r => { if (r.ok) setVersion(r.data); else setErr(r.error); }); }, [pay.id]);
  const go = async () => {
    if (sending.current) return;
    if (!version) { setErr("The server has not answered yet. Please try again."); return; }
    sending.current = true; const r = await cancelPayment(pay.id, version, reason); sending.current = false;
    if (!r.ok) { setErr(r.error); return; }
    playConfirmSound(); onDone();
  };
  return (
    <Modal title={`Cancel Payment ${pay.refNo || ""}`} onClose={onClose} width={480}>
      <div style={{ fontSize: 13, marginBottom: 8 }}>The payment of <b>{cur} {fmtAmt(pay.amount)}</b> is reversed and stays in the history as Cancelled.</div>
      <textarea rows={3} value={reason} onChange={e => { setReason(e.target.value); setErr(""); }} placeholder="Reason (required)" style={{ ...box, height: "auto", padding: 8 }} />
      {err && <div style={{ color: C.red[600], fontSize: 13, marginTop: 6 }}>{err}</div>}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}><Btn variant="ghost" onClick={onClose}>Keep Payment</Btn><Btn variant="danger" onClick={go}>Cancel Payment</Btn></div>
    </Modal>);
}

export function ChequesModule() {
  const cur = DB.getObj("company").currency ?? "Rs.", banks = DB.get("banks") || [];
  const [status, setStatus] = useState("pending"); const [rows, setRows] = useState(null); const [err, setErr] = useState("");
  const [act, setAct] = useState(null); const [to, setTo] = useState("bank"); const [bankId, setBankId] = useState(""); const [reason, setReason] = useState(""); const sending = useRef(false);
  const load = async () => { const r = await chequeList(status); if (r.ok) { setRows(r.data || []); } else setErr(r.error); };
  useEffect(() => { setRows(null); setErr(""); load(); }, [status]);
  const open = (c, action) => { setErr(""); setReason(""); setTo("bank"); setBankId(""); setAct({ c, action }); };
  const run = async () => {
    if (sending.current) return; sending.current = true;
    const out = act.c.direction === "out", toWhere = act.action === "clear" ? (out ? "bank" : to) : null;
    const r = await settleCheque(act.c.id, act.action, toWhere, toWhere === "bank" && !out ? bankId : null, reason);
    sending.current = false;
    if (!r.ok) { setErr(r.error); return; }
    playConfirmSound(); setAct(null); load();
  };
  const today = todayS();
  return (
    <div className="mod">
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
        {["pending", "cleared", "bounced", "all"].map(s => <Btn key={s} variant={status === s ? "primary" : "ghost"} onClick={() => setStatus(s)}>{s[0].toUpperCase() + s.slice(1)}</Btn>)}
      </div>
      {err && !act && <div style={{ color: C.red[600], fontSize: 13 }}>{err}</div>}
      <div style={{ ...card, marginTop: 0, overflowX: "auto" }}>
        <Tbl headers={["Cheque date", "Cheque No.", "Type", "Party", "Payment", "Amount", "Status", ""]} colRight={[5]}>
          {!rows ? <tr><td colSpan={8} style={{ padding: 20, textAlign: "center" }}>Loading…</td></tr>
            : rows.length === 0 ? <tr><td colSpan={8} style={{ padding: 20, textAlign: "center", color: "var(--as-text-3)" }}>No cheques here.</td></tr>
            : rows.map(c => (<TR key={c.id}>
                <TD>{fmtDate(c.date)}{c.status === "pending" && c.date <= today ? <span style={{ color: C.red[600], marginLeft: 6 }}>due</span> : null}</TD>
                <TD bold>{c.chequeNo}</TD><TD>{c.direction === "in" ? "Received" : "Given"}</TD><TD>{c.party}</TD><TD muted>{c.paymentNo}</TD>
                <TD right bold>{cur} {fmtAmt(c.amount)}</TD><TD>{c.status}{c.clearedTo ? ` (${c.clearedTo})` : ""}</TD>
                <TD right>{c.status === "pending" && <span style={{ display: "inline-flex", gap: 6 }}>
                  <Btn size="xs" variant="primary" onClick={() => open(c, "clear")}>Clear</Btn><Btn size="xs" variant="danger" onClick={() => open(c, "bounce")}>Bounce</Btn></span>}</TD>
              </TR>))}
        </Tbl>
      </div>
      {act && (
        <Modal title={`${act.action === "clear" ? "Clear" : "Bounce"} cheque ${act.c.chequeNo}`} onClose={() => setAct(null)} width={440}>
          <div style={{ fontSize: 13, marginBottom: 10 }}>{act.c.party} — <b>{cur} {fmtAmt(act.c.amount)}</b></div>
          {act.action === "clear" && act.c.direction === "in" && (<>
            <Field label="Where did the money go?"><select style={box} value={to} onChange={e => setTo(e.target.value)}><option value="bank">Deposited in our bank</option><option value="cash">Received in cash</option></select></Field>
            {to === "bank" && <div style={{ marginTop: 8 }}><Field label="Bank"><select style={box} value={bankId} onChange={e => setBankId(e.target.value)}><option value="">Select…</option>{banks.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field></div>}
          </>)}
          {act.action === "clear" && act.c.direction === "out" && <div style={{ fontSize: 13 }}>The money leaves {banks.find(b => b.id === act.c.bankId)?.name || "our bank"}.</div>}
          {act.action === "bounce" && <Field label="Why did it bounce? (required)"><input style={box} value={reason} onChange={e => setReason(e.target.value)} /></Field>}
          {err && <div style={{ color: C.red[600], fontSize: 13, marginTop: 8 }}>{err}</div>}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}><Btn variant="ghost" onClick={() => setAct(null)}>Back</Btn><Btn variant="primary" onClick={run}>Confirm</Btn></div>
        </Modal>)}
    </div>);
}
