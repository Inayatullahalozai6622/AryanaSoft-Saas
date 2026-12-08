// AryanaSoft: cloud sign-in screens (one sign-in form for owner and staff, create company, forgot / new password).
// Uses the same dark look (lg-* classes) as the original login screen.
import { Eye, EyeOff, LockKeyhole, Mail, Store, UserRound } from "lucide-react";
import { useState } from "react";
import { loginAny, niceError, sendReset, setNewPassword, signUpCompany } from "../lib/cloud.js";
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

export function CloudAuth({ onLogin }) {
  const [mode, setMode] = useState("login");                      // login | signup | forgot
  const [err, setErr] = useState(""); const [ok, setOk] = useState(""); const [busy, setBusy] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const [f, setF] = useState({ id: "", email: "", password: "", name: "", owner: "", confirm: "" });
  const set = (k, v) => { setF(p => ({ ...p, [k]: v })); setErr(""); setOk(""); };
  const go = m => { setMode(m); setErr(""); setOk(""); setShowPw(false); };

  async function run(fn) {
    if (busy) return; setBusy(true); setErr(""); setOk("");
    try { await fn(); } catch (e) { setErr(niceError(e)); } finally { setBusy(false); }
  }
  const bad = m => { throw new Error("EN: " + m); };
  const submit = () => run(async () => {
    if (mode === "login") {
      if (!f.id.trim() || !f.password) bad("Enter your email or username and your password.");
      await loginAny(f.id, f.password); onLogin();
    } else if (mode === "signup") {
      if (!f.name.trim()) bad("Enter your shop or company name.");
      if (!/^\S+@\S+\.\S+$/.test(f.email.trim())) bad("Enter a valid email address.");
      const pi = passwordIssue(f.password, f.email); if (pi) bad(pi);
      if (f.password !== f.confirm) bad("The two passwords do not match.");
      await signUpCompany({ email: f.email, password: f.password, name: f.name.trim(), ownerName: f.owner.trim() || "Owner",
        settings: { currency: "Rs.", fyStartMonth: 1, email: f.email.trim().toLowerCase() } });
      onLogin();
    } else {
      if (!/^\S+@\S+\.\S+$/.test(f.email.trim())) bad("Enter the email address of the owner account.");
      await sendReset(f.email); setOk("If this email has an account, a link to set a new password has been sent. Please check your inbox.");
    }
  });
  const eye = <button type="button" tabIndex={-1} onClick={() => setShowPw(s => !s)} aria-label="Show password"
    style={{ position: "absolute", right: 10, top: 9, width: 30, height: 30, border: "none", background: "transparent", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}>
    {showPw ? <EyeOff size={18} color="#64748b" /> : <Eye size={18} color="#64748b" />}</button>;
  const pw = (label, key, ph, auto) => (
    <Field label={label} icon={<LockKeyhole {...ico} />}>
      <input className="lg-in" data-pt={"cloud-" + key} type={showPw ? "text" : "password"} value={f[key]} onChange={e => set(key, e.target.value)} placeholder={ph} autoComplete={auto} {...noAuto} />{eye}
    </Field>);
  const email = <Field label="Email" icon={<Mail {...ico} />}>
    <input className="lg-in" data-pt="cloud-email" type="email" value={f.email} onChange={e => set("email", e.target.value)} placeholder="you@example.com" autoComplete="email" {...noAuto} /></Field>;
  const main = (txt, busyTxt) => <button className="lg-btn" data-pt="cloud-submit" onClick={submit} disabled={busy} style={busy ? { opacity: 0.7, cursor: "wait" } : undefined}>{busy ? busyTxt : txt}</button>;
  const link = (txt, m) => <span data-pt={"cloud-to-" + m} onClick={() => go(m)} style={{ fontSize: 13, color: "#38bdf8", cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 3 }}>{txt}</span>;
  const enter = e => { if (e.key === "Enter") submit(); };

  if (mode === "signup") return (
    <Shell title="Create Your Company" sub="Free 14-day trial. You will be the Owner.">
      <div onKeyDown={enter}>
        <Field label="Shop / Company name" icon={<Store {...ico} />}><input className="lg-in" data-pt="cloud-name" value={f.name} onChange={e => set("name", e.target.value)} placeholder="Shop name" autoFocus /></Field>
        <Field label="Your name" icon={<UserRound {...ico} />}><input className="lg-in" data-pt="cloud-owner" value={f.owner} onChange={e => set("owner", e.target.value)} placeholder="Owner name" /></Field>
        {email}
        {pw("Password", "password", "Password", "new-password")}
        {pw("Confirm password", "confirm", "Re-enter password", "new-password")}
        <Msg kind="err">{err}</Msg>
        {main("Create Company", "Creating…")}
        <div style={{ textAlign: "center", marginTop: 14 }}>{link("← Back to sign in", "login")}</div>
      </div>
    </Shell>);

  if (mode === "forgot") return (
    <Shell title="Forgot Password?" sub="Enter the owner email and we will send a reset link">
      <div onKeyDown={enter}>
        {email}<Msg kind="err">{err}</Msg><Msg kind="ok">{ok}</Msg>
        {main("Send Reset Link", "Sending…")}
        <div style={{ textAlign: "center", marginTop: 14 }}>{link("← Back to sign in", "login")}</div>
        <div style={{ textAlign: "center", marginTop: 10, fontSize: 12, color: "#64748b" }}>Staff: if you forgot your password, ask your owner to set a new one from the Staff page.</div>
      </div>
    </Shell>);

  return (
    <Shell title="AryanaSoft" sub="Sign in to your software">
      <div onKeyDown={enter}>
        <Field label="Email or Login ID" icon={<UserRound {...ico} />}>
          <input className="lg-in" data-pt="cloud-id" value={f.id} onChange={e => set("id", e.target.value)} placeholder="Owner: email   Staff: username@company" autoComplete="username" {...noAuto} autoFocus />
        </Field>
        {pw("Password", "password", "Enter password", "current-password")}
        <Msg kind="err">{err}</Msg>
        {main("Sign In", "Signing in…")}
        <div style={{ textAlign: "center", marginTop: 14, display: "flex", justifyContent: "center", gap: 22, flexWrap: "wrap" }}>
          {link("Forgot password?", "forgot")}
          {link("Create a new company", "signup")}
        </div>
      </div>
    </Shell>);
}

// Shown when the owner comes back from the reset-password email link
export function NewPasswordScreen({ onDone }) {
  const [p, setP] = useState(""); const [c, setC] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const save = async () => {
    if (busy) return; const pi = passwordIssue(p, ""); if (pi) { setErr(pi); return; } if (p !== c) { setErr("The two passwords do not match."); return; }
    setBusy(true); try { await setNewPassword(p); onDone(); } catch (e) { setErr(niceError(e)); } finally { setBusy(false); }
  };
  return (
    <Shell title="New Password" sub="Enter your new password">
      <div onKeyDown={e => { if (e.key === "Enter") save(); }}>
        <Field label="New password" icon={<LockKeyhole {...ico} />}><input className="lg-in" data-pt="cloud-newpw" type="password" value={p} onChange={e => { setP(e.target.value); setErr(""); }} autoComplete="new-password" autoFocus /></Field>
        <Field label="Confirm new password" icon={<LockKeyhole {...ico} />}><input className="lg-in" data-pt="cloud-newpw2" type="password" value={c} onChange={e => { setC(e.target.value); setErr(""); }} autoComplete="new-password" /></Field>
        <Msg kind="err">{err}</Msg>
        <button className="lg-btn" data-pt="cloud-savepw" onClick={save} disabled={busy}>{busy ? "Saving…" : "Save Password"}</button>
      </div>
    </Shell>);
}

export function CloudBoot() {
  return <div className="lg-wrap"><div style={{ margin: "auto", color: "#94a3b8", fontSize: 14 }}>Loading…</div></div>;
}
