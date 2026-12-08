// AryanaSoft: cloud login screens (Owner login, Staff login, naya account, forgot / new password).
// Purani dark login screen ka hi look (lg-* classes) istemal hota hai.
import { Eye, EyeOff, KeyRound, LockKeyhole, Mail, Store, UserRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { codeAvailable, lastCompanyCode, loginOwner, loginStaff, niceError, rememberCompanyCode, sendReset, setNewPassword, signUpCompany } from "../lib/cloud.js";
import { passwordIssue } from "./auth-crypto.jsx";
import { AuthBrandPanel } from "./auth-screens.jsx";

const ico = { size: 18, color: "#38bdf8", strokeWidth: 1.9, style: { position: "absolute", left: 15, top: 14 } };
const noAuto = { autoCapitalize: "none", autoCorrect: "off", spellCheck: false };

function Field({ label, icon, children, hint }) {
  return (
    <>
      <div className="lg-lbl">{label}</div>
      <div style={{ position: "relative", marginBottom: hint ? 4 : 16 }}>{icon}{children}</div>
      {hint && <div style={{ fontSize: 11.5, color: "#64748b", marginBottom: 14 }}>{hint}</div>}
    </>
  );
}
const Msg = ({ kind, children }) => children ? (
  <div data-pt={"cloud-" + kind} style={{ marginBottom: 14, padding: "9px 12px", borderRadius: 8, fontSize: 13,
    background: kind === "err" ? "rgba(239,68,68,0.12)" : "rgba(34,197,94,0.12)",
    border: "1px solid " + (kind === "err" ? "rgba(239,68,68,0.35)" : "rgba(34,197,94,0.35)"),
    color: kind === "err" ? "#fca5a5" : "#86efac" }}>{children}</div>) : null;

function Shell({ title, sub, children }) {
  return (
    <div className="lg-wrap">
      <AuthBrandPanel />
      <div className="lg-right">
        <div className="lg-inner">
          <div className="lg-logo">
            <div style={{ width: 120, height: 120, borderRadius: 10, display: "flex", alignItems: "center", justifyContent: "center",
              border: "1px dashed #0ea5e9", background: "rgba(14,165,233,0.06)" }}><Store size={52} color="#38bdf8" strokeWidth={1.8} /></div>
          </div>
          <div className="lg-title lg-shop" style={{ color: "#fff" }}>{title}</div>
          <div className="lg-sub"><div style={{ minHeight: 22, display: "flex", alignItems: "center", fontSize: 12.5, color: "#64748b", textAlign: "center" }}>{sub}</div></div>
          <div className="lg-col">{children}</div>
        </div>
      </div>
    </div>
  );
}

const tabBtn = on => ({ flex: 1, height: 38, borderRadius: 8, border: "1px solid " + (on ? "#0ea5e9" : "#2a3750"), cursor: "pointer",
  background: on ? "rgba(14,165,233,0.15)" : "transparent", color: on ? "#38bdf8" : "#94a3b8", fontWeight: 600, fontSize: 13.5 });

export function CloudAuth({ onLogin, startMode }) {
  const [mode, setMode] = useState(startMode || "owner");        // owner | staff | signup | forgot
  const [err, setErr] = useState(""); const [ok, setOk] = useState(""); const [busy, setBusy] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const [f, setF] = useState({ email: "", password: "", code: lastCompanyCode(), username: "", name: "", owner: "", confirm: "" });
  const [avail, setAvail] = useState(null);                       // null | true | false (Company Code)
  const timer = useRef(null);
  const set = (k, v) => { setF(p => ({ ...p, [k]: v })); setErr(""); setOk(""); };
  const go = m => { setMode(m); setErr(""); setOk(""); setShowPw(false); };

  useEffect(() => {
    if (mode !== "signup") return; setAvail(null);
    const c = f.code.trim().toLowerCase(); if (!/^[a-z0-9][a-z0-9-]{2,29}$/.test(c)) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { codeAvailable(c).then(setAvail).catch(() => setAvail(null)); }, 400);
    return () => clearTimeout(timer.current);
  }, [f.code, mode]);

  async function run(fn) {
    if (busy) return; setBusy(true); setErr(""); setOk("");
    try { await fn(); } catch (e) { setErr(niceError(e)); } finally { setBusy(false); }
  }
  const submit = () => run(async () => {
    if (mode === "owner") {
      if (!f.email.trim() || !f.password) throw new Error("VALIDATION: Email aur password likhein");
      await loginOwner(f.email, f.password); onLogin();
    } else if (mode === "staff") {
      if (!f.code.trim() || !f.username.trim() || !f.password) throw new Error("VALIDATION: Company Code, username aur password likhein");
      await loginStaff(f.code, f.username, f.password); rememberCompanyCode(f.code); onLogin();
    } else if (mode === "signup") {
      if (!f.name.trim()) throw new Error("VALIDATION: Dukaan / company ka naam likhein");
      if (!/^[a-z0-9][a-z0-9-]{2,29}$/.test(f.code.trim().toLowerCase())) throw new Error("VALIDATION: Company Code 3 se 30 harf (a-z, 0-9, -) ka ho");
      if (!/^\S+@\S+\.\S+$/.test(f.email.trim())) throw new Error("VALIDATION: Sahi email likhein");
      const pi = passwordIssue(f.password, f.email); if (pi) throw new Error("VALIDATION: " + pi);
      if (f.password !== f.confirm) throw new Error("VALIDATION: Dono password ek jaise nahi hain");
      await signUpCompany({ email: f.email, password: f.password, code: f.code, name: f.name.trim(), ownerName: f.owner.trim() || "Owner",
        settings: { currency: "Rs.", fyStartMonth: 1, email: f.email.trim().toLowerCase() } });
      rememberCompanyCode(f.code); onLogin();
    } else {
      if (!/^\S+@\S+\.\S+$/.test(f.email.trim())) throw new Error("VALIDATION: Apni email likhein");
      await sendReset(f.email); setOk("Agar ye email maujood hai to password badalne ka link bhej diya gaya hai. Email check karein.");
    }
  });
  const eye = <button type="button" tabIndex={-1} onClick={() => setShowPw(s => !s)} aria-label="show password"
    style={{ position: "absolute", right: 10, top: 9, width: 30, height: 30, border: "none", background: "transparent", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}>
    {showPw ? <EyeOff size={18} color="#64748b" /> : <Eye size={18} color="#64748b" />}</button>;
  const pw = (label, key, ph, auto) => (
    <Field label={label} icon={<LockKeyhole {...ico} />}>
      <input className="lg-in" data-pt={"cloud-" + key} type={showPw ? "text" : "password"} value={f[key]} onChange={e => set(key, e.target.value)} placeholder={ph} autoComplete={auto} {...noAuto} />{eye}
    </Field>);
  const email = <Field label="Email" icon={<Mail {...ico} />}>
    <input className="lg-in" data-pt="cloud-email" type="email" value={f.email} onChange={e => set("email", e.target.value)} placeholder="aap@example.com" autoComplete="email" {...noAuto} /></Field>;
  const code = (hint) => <Field label="Company Code" icon={<KeyRound {...ico} />} hint={hint}>
    <input className="lg-in" data-pt="cloud-code" value={f.code} onChange={e => set("code", e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))} placeholder="jaise: aryana-store" maxLength={30} {...noAuto} /></Field>;
  const main = (txt, busyTxt) => <button className="lg-btn" data-pt="cloud-submit" onClick={submit} disabled={busy} style={busy ? { opacity: 0.7, cursor: "wait" } : undefined}>{busy ? busyTxt : txt}</button>;
  const link = (txt, m) => <span data-pt={"cloud-to-" + m} onClick={() => go(m)} style={{ fontSize: 13, color: "#38bdf8", cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}>{txt}</span>;
  const enter = e => { if (e.key === "Enter") submit(); };

  if (mode === "signup") return (
    <Shell title="Nayi Company Banayein" sub="14 din ka free trial. Aap Owner banenge.">
      <div onKeyDown={enter}>
        <Field label="Dukaan / Company ka naam" icon={<Store {...ico} />}><input className="lg-in" data-pt="cloud-name" value={f.name} onChange={e => set("name", e.target.value)} placeholder="Shop name" autoFocus /></Field>
        {code(avail === true ? "✔ Ye code khali hai" : avail === false ? "✖ Ye code pehle se le liya gaya hai" : "Staff login ke waqt ye code chahiye hoga (3-30 harf, a-z 0-9 -)")}
        <Field label="Aap ka naam" icon={<UserRound {...ico} />}><input className="lg-in" data-pt="cloud-owner" value={f.owner} onChange={e => set("owner", e.target.value)} placeholder="Owner name" /></Field>
        {email}
        {pw("Password", "password", "Password", "new-password")}
        {pw("Password dobara", "confirm", "Re-enter password", "new-password")}
        <Msg kind="err">{err}</Msg>
        {main("Company Banayein", "Ban rahi hai…")}
        <div style={{ textAlign: "center", marginTop: 14 }}>{link("← Wapas login", "owner")}</div>
      </div>
    </Shell>);

  if (mode === "forgot") return (
    <Shell title="Password Bhool Gaye?" sub="Owner ki email likhein, hum link bhejenge">
      <div onKeyDown={enter}>
        {email}<Msg kind="err">{err}</Msg><Msg kind="ok">{ok}</Msg>
        {main("Link Bhejein", "Bhej rahe hain…")}
        <div style={{ textAlign: "center", marginTop: 14 }}>{link("← Wapas login", "owner")}</div>
        <div style={{ textAlign: "center", marginTop: 10, fontSize: 12, color: "#64748b" }}>Staff apna password bhool jaye to Owner se kahe ke Staff screen se naya password bana de.</div>
      </div>
    </Shell>);

  return (
    <Shell title="AryanaSoft" sub="Apne software me login karein">
      <div onKeyDown={enter}>
        <div style={{ display: "flex", gap: 8, marginBottom: 18 }}>
          <button type="button" data-pt="cloud-tab-owner" style={tabBtn(mode === "owner")} onClick={() => go("owner")}>Owner Login</button>
          <button type="button" data-pt="cloud-tab-staff" style={tabBtn(mode === "staff")} onClick={() => go("staff")}>Staff Login</button>
        </div>
        {mode === "owner" ? email : <>
          {code()}
          <Field label="Username" icon={<UserRound {...ico} />}><input className="lg-in" data-pt="cloud-username" value={f.username} onChange={e => set("username", e.target.value.toLowerCase())} placeholder="Enter username" autoComplete="username" {...noAuto} /></Field></>}
        {pw("Password", "password", "Enter password", "current-password")}
        <Msg kind="err">{err}</Msg>
        {main("Sign In to Software", "Signing in…")}
        <div style={{ textAlign: "center", marginTop: 14, display: "flex", justifyContent: "center", gap: 22, flexWrap: "wrap" }}>
          {mode === "owner" && link("Password bhool gaye?", "forgot")}
          {link("Nayi company banayein", "signup")}
        </div>
      </div>
    </Shell>);
}

// Email ke link se wapas aane par: naya password
export function NewPasswordScreen({ onDone }) {
  const [p, setP] = useState(""); const [c, setC] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const save = async () => {
    if (busy) return; const pi = passwordIssue(p, ""); if (pi) { setErr(pi); return; } if (p !== c) { setErr("Dono password ek jaise nahi hain"); return; }
    setBusy(true); try { await setNewPassword(p); onDone(); } catch (e) { setErr(niceError(e)); } finally { setBusy(false); }
  };
  return (
    <Shell title="Naya Password" sub="Apna naya password likhein">
      <div onKeyDown={e => { if (e.key === "Enter") save(); }}>
        <Field label="Naya password" icon={<LockKeyhole {...ico} />}><input className="lg-in" data-pt="cloud-newpw" type="password" value={p} onChange={e => { setP(e.target.value); setErr(""); }} autoComplete="new-password" autoFocus /></Field>
        <Field label="Dobara likhein" icon={<LockKeyhole {...ico} />}><input className="lg-in" data-pt="cloud-newpw2" type="password" value={c} onChange={e => { setC(e.target.value); setErr(""); }} autoComplete="new-password" /></Field>
        <Msg kind="err">{err}</Msg>
        <button className="lg-btn" data-pt="cloud-savepw" onClick={save} disabled={busy}>{busy ? "Save ho raha hai…" : "Password Save Karein"}</button>
      </div>
    </Shell>);
}

export function CloudBoot() {
  return <div className="lg-wrap"><div style={{ margin: "auto", color: "#94a3b8", fontSize: 14 }}>Load ho raha hai…</div></div>;
}
