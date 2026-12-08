// AryanaSoft Super Admin Console. Same look as the software: blue top bar, dark sidebar, white cards.
// The super admin sees only company details (name, plan, users, bill COUNT) - never a company's money, bills or customers.
import { Building2, LogOut, Search, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { adminResetOwner } from "../lib/staffApi.ts";
import { AdminCompany, listCompanies, updateCompany } from "../lib/adminApi.ts";
import { cloudLogout, hasOwnCompany, openOwnCompany } from "../lib/cloud.js";
import { AS_LOGO_ICON, AS_LOGO_WORD, C, PG_BG, SB_BG, SB_BORDER, TB_BG, TB_BORDER } from "./layout.jsx";
import { Btn, Inp, Label, Modal, Sel, TD, TR, Tbl } from "./ui-kit.jsx";

const PLANS = ["trial", "basic", "standard", "pro"];
const todayISO = () => new Date().toISOString().slice(0, 10);
const addDays = (iso: string, n: number) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const fmtDate = (s: string | null) => s ? new Date(s).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "—";
const daysLeft = (iso: string | null) => iso ? Math.ceil((new Date(iso + "T00:00:00Z").getTime() - new Date(todayISO() + "T00:00:00Z").getTime()) / 86400000) : null;

const STATUS: Record<string, { bg: string; fg: string; label: string }> = {
  trial: { bg: C.amber[100], fg: C.amber[700], label: "Trial" },
  active: { bg: C.green[100], fg: C.green[700], label: "Active" },
  suspended: { bg: C.red[100], fg: C.red[700], label: "Suspended" },
};
const Badge = ({ s }: { s: string }) => {
  const t = STATUS[s] || STATUS.trial;
  return <span data-pt={"badge-" + s} style={{ background: t.bg, color: t.fg, fontSize: 12, fontWeight: 600, padding: "2px 9px", borderRadius: 10 }}>{t.label}</span>;
};

function Stat({ label, value, sub, color }: { label: string; value: number | string; sub: string; color?: string }) {
  return (
    <div style={{ flex: 1, minWidth: 150, background: "#fff", border: "1px solid var(--as-border)", borderRadius: 10, padding: "12px 16px" }}>
      <div style={{ fontSize: 13, color: "var(--as-text-2)" }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color: color || "var(--as-text)", margin: "2px 0" }}>{value}</div>
      <div style={{ fontSize: 12.5, color: "var(--as-text-3)" }}>{sub}</div>
    </div>);
}

// ── Manage one company ──────────────────────────────────────
function ManageModal({ co, onClose, onSaved }: { co: AdminCompany; onClose: () => void; onSaved: (m: string) => void }) {
  const [status, setStatus] = useState(co.status);
  const [plan, setPlan] = useState(co.plan);
  const [maxUsers, setMaxUsers] = useState(String(co.max_users));
  const [trial, setTrial] = useState(co.trial_ends || "");
  const [reason, setReason] = useState("");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(""); const [link, setLink] = useState("");
  const [tmp, setTmp] = useState("");

  const run = async (fn: () => Promise<void>) => { if (busy) return; setBusy(true); setErr(""); setMsg(""); try { await fn(); } catch (e) { setErr(String((e as Error).message || e)); } finally { setBusy(false); } };
  const save = () => run(async () => {
    const mu = parseInt(maxUsers, 10);
    if (!(mu >= 1 && mu <= 1000)) throw new Error("Max users must be a number from 1 to 1000.");
    if (status === "suspended" && co.status !== "suspended" && !reason.trim()) throw new Error("Please write the reason for suspending this company.");
    const p: Record<string, unknown> = { reason: reason.trim() || undefined };
    if (status !== co.status) p.status = status;
    if (plan !== co.plan) p.plan = plan;
    if (mu !== co.max_users) p.max_users = mu;
    if (trial && trial !== co.trial_ends) p.trial_ends = trial;
    if (Object.keys(p).filter(k => k !== "reason").length === 0) throw new Error("Nothing was changed.");
    await updateCompany(co.id, p);
    onSaved(`${co.name} updated.`);
  });
  const sendLink = () => run(async () => { const r = await adminResetOwner(co.id, "link"); setLink(r.link || ""); setMsg(`Reset link created for ${r.email}. Send it to the owner. It works once.`); });
  const setTemp = () => run(async () => {
    if (tmp.length < 8) throw new Error("Temporary password must be at least 8 characters.");
    const r = await adminResetOwner(co.id, "temp", tmp); setMsg(`Temporary password set for ${r.email}. Tell the owner to change it after signing in.`); setTmp("");
  });
  const left = daysLeft(co.trial_ends);

  return (
    <Modal title={co.name} onClose={onClose} width={620}>
      <div data-pt="manage-modal">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12, alignItems: "center" }}>
          <Badge s={co.status} />
          <span style={{ fontSize: 13, color: "var(--as-text-2)" }}>{co.users} of {co.max_users} users · {co.bills} bills · created {fmtDate(co.created_at)}</span>
          {co.status === "trial" && left !== null && <span style={{ fontSize: 13, color: left < 0 ? C.red[600] : "var(--as-text-2)" }}>· {left < 0 ? `trial ended ${-left} day${-left === 1 ? "" : "s"} ago` : `${left} day${left === 1 ? "" : "s"} of trial left`}</span>}
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 14px" }}>
          <div><Label>Status</Label>
            <Sel value={status} onChange={(v: string) => setStatus(v as AdminCompany["status"])}>
              <option value="trial">Trial</option><option value="active">Active</option><option value="suspended">Suspended</option></Sel></div>
          <div><Label>Plan</Label>
            <Sel value={plan} onChange={setPlan}>{PLANS.map(p => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}</Sel></div>
          <div><Label>Maximum users (owner included)</Label><Inp type="number" value={maxUsers} onChange={setMaxUsers} /></div>
          <div><Label>Trial ends on</Label><Inp type="date" value={trial} onChange={setTrial} /></div>
        </div>
        <div style={{ display: "flex", gap: 8, margin: "8px 0 10px" }}>
          <Btn variant="ghost" size="xs" onClick={() => setTrial(addDays(todayISO(), 14))}>14 days from today</Btn>
          <Btn variant="ghost" size="xs" onClick={() => setTrial(addDays(trial && trial > todayISO() ? trial : todayISO(), 7))}>+ 7 days</Btn>
          <Btn variant="ghost" size="xs" onClick={() => setTrial(addDays(trial && trial > todayISO() ? trial : todayISO(), 30))}>+ 30 days</Btn>
        </div>
        <Label>Reason (saved in the audit log)</Label>
        <Inp value={reason} onChange={setReason} placeholder="e.g. Payment received, trial extended on request" />
        <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
          {co.status !== "suspended"
            ? <Btn variant="danger" size="md" disabled={busy} onClick={() => { setStatus("suspended"); }}>Mark as Suspended</Btn>
            : <Btn variant="success" size="md" disabled={busy} onClick={() => { setStatus("active"); }}>Mark as Active</Btn>}
          <div style={{ flex: 1 }} />
          <Btn variant="ghost" size="md" onClick={onClose}>Cancel</Btn>
          <Btn variant="primary" size="md" disabled={busy} onClick={save}><span data-pt="manage-save">{busy ? "Please wait…" : "Save changes"}</span></Btn>
        </div>

        <div style={{ borderTop: "1px solid var(--as-border)", margin: "16px 0 10px" }} />
        <div style={{ fontSize: 13.5, fontWeight: 700, color: "var(--as-text)", marginBottom: 6 }}>Owner password</div>
        <div style={{ fontSize: 13, color: "var(--as-text-2)", marginBottom: 8 }}>Nobody can see a password. You can only create a reset link, or set a temporary password in an emergency. Both are written to the audit log.</div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <Btn variant="ghost" size="md" disabled={busy} onClick={sendLink}>Create reset link</Btn>
          <div style={{ width: 190 }}><Inp type="password" value={tmp} onChange={setTmp} placeholder="Temporary password" /></div>
          <Btn variant="amber" size="md" disabled={busy || !tmp} onClick={setTemp}>Set temporary password</Btn>
        </div>
        {link && <div data-pt="reset-link" style={{ marginTop: 8, fontSize: 12, wordBreak: "break-all", background: "var(--as-subtle)", border: "1px solid var(--as-border)", borderRadius: 6, padding: 8 }}>{link}</div>}
        {msg && <div data-pt="manage-msg" style={{ marginTop: 8, fontSize: 13, color: C.green[700] }}>{msg}</div>}
        {err && <div data-pt="manage-err" style={{ marginTop: 8, fontSize: 13, color: C.red[600] }}>{err}</div>}
      </div>
    </Modal>);
}

// ── Companies page ──────────────────────────────────────────
function CompaniesPage() {
  const [rows, setRows] = useState<AdminCompany[] | null>(null);
  const [err, setErr] = useState(""); const [q, setQ] = useState(""); const [tab, setTab] = useState("all");
  const [open, setOpen] = useState<AdminCompany | null>(null); const [toast, setToast] = useState("");
  const load = useCallback(() => { listCompanies().then(r => { setRows(r); setErr(""); }).catch((e: Error) => setErr(String(e.message || e))); }, []);
  useEffect(() => { load(); }, [load]);

  const stats = useMemo(() => {
    const r = rows || [];
    return {
      total: r.length, trial: r.filter(x => x.status === "trial").length, active: r.filter(x => x.status === "active").length,
      suspended: r.filter(x => x.status === "suspended").length,
      ending: r.filter(x => x.status === "trial" && (daysLeft(x.trial_ends) ?? 99) <= 7).length,
      users: r.reduce((a, x) => a + Number(x.users), 0),
    };
  }, [rows]);
  const shown = (rows || []).filter(x => (tab === "all" || x.status === tab) && (!q.trim() || x.name.toLowerCase().includes(q.trim().toLowerCase())));
  const pill = (k: string, l: string) => (
    <button key={k} type="button" data-pt={"tab-" + k} onClick={() => setTab(k)}
      style={{ height: 30, padding: "0 14px", borderRadius: 15, border: tab === k ? "none" : "1px solid var(--as-border)", cursor: "pointer", fontSize: 13, fontWeight: 600,
        background: tab === k ? "#2563EB" : "#fff", color: tab === k ? "#fff" : "var(--as-text-2)" }}>{l}</button>);

  return (
    <div data-pt="admin-companies" style={{ padding: "14px 18px" }}>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 14 }}>
        <Stat label="Companies" value={stats.total} sub={`${stats.users} users in total`} />
        <Stat label="Active (paid)" value={stats.active} sub="Running normally" color={C.green[700]} />
        <Stat label="On trial" value={stats.trial} sub={`${stats.ending} ending within 7 days`} color={C.amber[700]} />
        <Stat label="Suspended" value={stats.suspended} sub="Cannot sign in" color={stats.suspended ? C.red[600] : undefined} />
      </div>
      <div style={{ background: "#fff", border: "1px solid var(--as-border)", borderRadius: 10, padding: 14 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: "var(--as-text)", marginRight: 8 }}>Companies</div>
          {pill("all", "All")}{pill("trial", "Trial")}{pill("active", "Active")}{pill("suspended", "Suspended")}
          <div style={{ flex: 1 }} />
          <div style={{ position: "relative", width: 240 }}>
            <Search size={15} color="#94a3b8" style={{ position: "absolute", left: 10, top: 10 }} />
            <input data-pt="admin-search" value={q} onChange={(e: { target: { value: string } }) => setQ(e.target.value)} placeholder="Search company name"
              style={{ width: "100%", height: 34, border: "1px solid var(--as-border)", borderRadius: 6, padding: "0 10px 0 32px", fontSize: 13 }} />
          </div>
          <Btn variant="ghost" size="md" onClick={load}>Refresh</Btn>
        </div>
        {toast && <div data-pt="admin-toast" style={{ background: C.green[50], border: "1px solid #bbf7d0", color: C.green[700], borderRadius: 6, padding: "8px 12px", fontSize: 13, marginBottom: 10 }}>{toast}</div>}
        {err && <div data-pt="admin-err" style={{ background: C.red[50], border: "1px solid #fecaca", color: C.red[700], borderRadius: 6, padding: "8px 12px", fontSize: 13, marginBottom: 10 }}>{err}</div>}
        <Tbl headers={["Company", "Status", "Plan", "Users", "Bills", "Trial ends", "Last bill", "Created", ""]} colRight={[3, 4]}>
          {rows === null && !err && <tr><td colSpan={9} style={{ textAlign: "center", padding: 28, color: "var(--as-text-3)" }}>Loading…</td></tr>}
          {rows !== null && shown.length === 0 && <tr><td colSpan={9} style={{ textAlign: "center", padding: 28, color: "var(--as-text-3)" }}>{rows.length === 0 ? "No companies have signed up yet." : "No company matches this search."}</td></tr>}
          {shown.map(c => (
            <TR key={c.id} onClick={() => setOpen(c)}>
              <TD bold>{c.name}</TD><TD><Badge s={c.status} /></TD>
              <TD>{c.plan[0].toUpperCase() + c.plan.slice(1)}</TD>
              <TD right>{c.users} / {c.max_users}</TD><TD right>{c.bills}</TD>
              <TD>{c.status === "trial" ? fmtDate(c.trial_ends) : "—"}</TD><TD muted>{fmtDate(c.last_bill_at)}</TD><TD muted>{fmtDate(c.created_at)}</TD>
              <TD><Btn variant="ghost" size="xs" onClick={() => setOpen(c)}>Manage</Btn></TD>
            </TR>))}
        </Tbl>
      </div>
      {open && <ManageModal co={open} onClose={() => setOpen(null)} onSaved={m => { setOpen(null); setToast(m); load(); setTimeout(() => setToast(""), 5000); }} />}
    </div>);
}

// ── Frame (top bar, sidebar, footer) ────────────────────────
export function SuperAdminApp() {
  const [hover, setHover] = useState(false);
  const now = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short", year: "numeric" });
  const out = () => { cloudLogout().finally(() => window.location.reload()); };
  return (
    <div data-pt="super-admin" style={{ position: "fixed", inset: 0, background: PG_BG, display: "flex", flexDirection: "column" }}>
      <div style={{ height: 42, background: TB_BG, borderBottom: `1px solid ${TB_BORDER}`, display: "flex", alignItems: "center", padding: "0 16px 0 68px", color: "#fff", flexShrink: 0 }}>
        <div style={{ fontSize: 13, opacity: 0.85, flex: 1 }}>{now}</div>
        <div style={{ fontSize: 13.5, fontWeight: 700, flex: 1, textAlign: "center" }}>Super Admin Console</div>
        <div style={{ flex: 1, display: "flex", justifyContent: "flex-end" }}>
          {hasOwnCompany() && <button type="button" data-pt="admin-open-company" onClick={openOwnCompany}
            style={{ height: 28, padding: "0 12px", marginRight: 8, borderRadius: 6, border: "1px solid rgba(255,255,255,.4)", background: "transparent", color: "#fff", fontSize: 13, cursor: "pointer" }}>
            Open my company software</button>}
          <button type="button" data-pt="admin-signout" onClick={out}
            style={{ display: "flex", alignItems: "center", gap: 6, height: 28, padding: "0 12px", borderRadius: 6, border: "1px solid rgba(255,255,255,.4)", background: "transparent", color: "#fff", fontSize: 13, cursor: "pointer" }}>
            <LogOut size={14} /> Sign Out</button>
        </div>
      </div>
      <div style={{ flex: 1, position: "relative", overflow: "hidden" }}>
        <div onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
          style={{ position: "fixed", top: 0, left: 0, bottom: 0, width: hover ? 220 : 52, background: SB_BG, borderRight: `1px solid ${SB_BORDER}`, transition: "width .2s", overflow: "hidden", zIndex: 50, display: "flex", flexDirection: "column" }}>
          <div style={{ height: 60, display: "flex", alignItems: "center", padding: "0 8px", borderBottom: `1px solid ${SB_BORDER}`, background: "rgba(0,0,0,0.2)", gap: 10 }}>
            <img src={AS_LOGO_ICON} alt="AryanaSoft" style={{ height: 38, width: "auto" }} />
            <img src={AS_LOGO_WORD} alt="" style={{ height: 24, width: "auto", opacity: hover ? 1 : 0, transition: "opacity .15s" }} />
          </div>
          <div style={{ background: "#333", borderTop: "1px solid #1c1c1c" }}>
            <div data-pt="nav-companies" style={{ display: "flex", alignItems: "center", height: 50, padding: "0 14px", gap: 14, background: "#1f7ab8", boxShadow: "inset 0 0 0 1px #5db3e8", color: "#fff", whiteSpace: "nowrap" }}>
              <Building2 size={24} style={{ flexShrink: 0 }} /><span style={{ fontSize: 13, fontWeight: 600, opacity: hover ? 1 : 0, transition: "opacity .12s" }}>Companies</span></div>
          </div>
        </div>
        <div style={{ marginLeft: 52, height: "100%", overflowY: "auto" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "10px 18px 0", fontSize: 13.5, color: "var(--as-text-2)" }}>
            <ShieldCheck size={16} /> Super Admin <span>›</span> <span style={{ color: "var(--as-text)" }}>Companies</span></div>
          <CompaniesPage />
        </div>
      </div>
      <div style={{ height: 34, borderTop: "1px solid var(--as-border)", background: "#F1F3F7", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12.5, color: "var(--as-text-3)", flexShrink: 0 }}>
        AryanaSoft Pvt. Ltd · Super Admin · You see company details only, never a company's money or customers</div>
    </div>);
}
