// AryanaSoft Super Admin Console. Same look as the software: blue top bar, dark sidebar, white cards.
// The super admin sees only company details (name, plan, users, bill COUNT) - never a company's money, bills or customers.
import { Building2, ClipboardList, LogOut, Search, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { adminResetOwner } from "../lib/staffApi.ts";
import { AdminCompany, AuditRow, getFeatures, listAudit, listCompanies, setFeatures, updateCompany } from "../lib/adminApi.ts";
import { cloudLogout, hasOwnCompany, openOwnCompany } from "../lib/cloud.js";
import { AS_LOGO_ICON, AS_LOGO_WORD, C, PG_BG, SB_BG, SB_BORDER, TB_BG, TB_BORDER } from "./layout.jsx";
import { PERM_GROUPS } from "./permissions.jsx";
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

// ── Modules on/off for one company ──────────────────────────
type Group = [string, [string, string, string][]];
function ModulesModal({ co, onClose, onSaved }: { co: AdminCompany; onClose: () => void; onSaved: (m: string) => void }) {
  const [off, setOff] = useState<Record<string, boolean> | null>(null);      // key -> true means the module is OFF
  const [defaults, setDefaults] = useState<Record<string, boolean>>({}); const [plan, setPlan] = useState(co.plan);
  const [reason, setReason] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  useEffect(() => { getFeatures(co.id).then(r => { setOff({ ...r.features }); setDefaults(r.plan_defaults || {}); setPlan(r.plan); }).catch((e: Error) => setErr(e.message)); }, [co.id]);
  const groups = PERM_GROUPS as Group[];
  const toggle = (k: string) => setOff(p => { const n = { ...(p || {}) }; if (n[k]) delete n[k]; else n[k] = true; return n; });
  const setGroup = (g: Group, v: boolean) => setOff(p => { const n = { ...(p || {}) }; g[1].forEach(f => { if (v) n[f[0]] = true; else delete n[f[0]]; }); return n; });
  const count = off ? Object.keys(off).length : 0;
  const save = async () => {
    if (busy || !off) return; setBusy(true); setErr("");
    try {
      const payload: Record<string, boolean> = {}; Object.keys(off).forEach(k => { payload[k] = false; });
      await setFeatures(co.id, payload, reason.trim() || undefined); onSaved(`Modules updated for ${co.name}.`);
    } catch (e) { setErr(String((e as Error).message || e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Modules: ${co.name}`} onClose={onClose} width={760}>
      <div data-pt="modules-modal">
        <div style={{ fontSize: 13, color: "var(--as-text-2)", marginBottom: 10 }}>
          Switch a module <b>off</b> and this company will not see it in the menu, and the server will refuse its work too. The owner then gives each employee permissions inside the modules that are on.
          {" "}<span data-pt="modules-count" style={{ fontWeight: 700, color: count ? C.amber[700] : C.green[700] }}>{off ? (count ? `${count} module${count === 1 ? "" : "s"} switched off` : "All modules are on") : "Loading…"}</span>
        </div>
        {off && (
          <div style={{ maxHeight: 360, overflowY: "auto", border: "1px solid var(--as-border)", borderRadius: 8 }}>
            {groups.map(g => (
              <div key={g[0]} style={{ borderBottom: "1px solid var(--as-border)" }}>
                <div style={{ display: "flex", alignItems: "center", background: "var(--as-subtle)", padding: "6px 12px" }}>
                  <div style={{ fontWeight: 700, fontSize: 13, flex: 1 }}>{g[0]}</div>
                  <Btn variant="ghost" size="xs" onClick={() => setGroup(g, false)}>All on</Btn><span style={{ width: 6 }} />
                  <Btn variant="ghost" size="xs" onClick={() => setGroup(g, true)}>All off</Btn>
                </div>
                {g[1].map(f => {
                  const on = !off[f[0]];
                  return (
                    <label key={f[0]} data-pt={"mod-" + f[0]} style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 14px", cursor: "pointer", fontSize: 13.5 }}>
                      <input type="checkbox" checked={on} onChange={() => toggle(f[0])} style={{ width: 16, height: 16 }} />
                      <span style={{ flex: 1, color: on ? "var(--as-text)" : "var(--as-text-3)", textDecoration: on ? "none" : "line-through" }}>{f[1]}</span>
                      <span style={{ fontSize: 12, fontWeight: 600, color: on ? C.green[700] : C.red[600] }}>{on ? "On" : "Off"}</span>
                    </label>);
                })}
              </div>))}
          </div>)}
        <div style={{ display: "flex", gap: 8, alignItems: "center", margin: "10px 0" }}>
          <Btn variant="ghost" size="md" onClick={() => setOff({ ...defaults })}>Use {plan[0].toUpperCase() + plan.slice(1)} plan defaults</Btn>
          <Btn variant="ghost" size="md" onClick={() => setOff({})}>Turn everything on</Btn>
        </div>
        <Label>Reason (saved in the audit log)</Label>
        <Inp value={reason} onChange={setReason} placeholder="e.g. Basic plan: Quotation and Assets not included" />
        {err && <div data-pt="modules-err" style={{ marginTop: 8, fontSize: 13, color: C.red[600] }}>{err}</div>}
        <div style={{ display: "flex", gap: 8, marginTop: 12, justifyContent: "flex-end" }}>
          <Btn variant="ghost" size="md" onClick={onClose}>Cancel</Btn>
          <Btn variant="primary" size="md" disabled={busy || !off} onClick={save}><span data-pt="modules-save">{busy ? "Please wait…" : "Save modules"}</span></Btn>
        </div>
      </div>
    </Modal>);
}

// ── Audit log page ──────────────────────────────────────────
const ACTION_LABEL: Record<string, string> = {
  "admin.update_company": "Company updated", "admin.set_features": "Modules changed", "admin.owner_password_reset": "Owner password reset",
  "staff.add": "Employee added", "staff.update": "Employee changed", "staff.password_reset": "Employee password reset", "company.create": "Company created",
};
function describe(r: AuditRow): string {
  const d = (r.detail || {}) as Record<string, unknown>; const out: string[] = [];
  if (r.action === "admin.update_company") {
    (["status", "plan", "trial_ends", "max_users"] as const).forEach(k => { if (d[k] != null) out.push(`${k.replace("_", " ")}: ${d[k]}`); });
  } else if (r.action === "admin.set_features") {
    const after = Object.keys((d.after || {}) as object); out.push(after.length ? `Off: ${after.join(", ")}` : "All modules on");
  } else if (r.action === "admin.owner_password_reset") out.push(`Method: ${d.mode === "temp" ? "temporary password" : "reset link"}`);
  else if (r.action.startsWith("staff.")) { if (d.username) out.push(String(d.username)); if (d.role) out.push(String(d.role)); if (d.status) out.push(String(d.status)); }
  else if (r.action === "company.create" && d.code) out.push(`code: ${d.code}`);
  if (d.reason) out.push(`Reason: ${d.reason}`);
  return out.join(" · ") || "—";
}
const PAGE = 25;
function AuditPage() {
  const [rows, setRows] = useState<AuditRow[] | null>(null); const [err, setErr] = useState("");
  const [q, setQ] = useState(""); const [applied, setApplied] = useState(""); const [page, setPage] = useState(0);
  useEffect(() => { setRows(null); listAudit(PAGE, page * PAGE, applied).then(r => { setRows(r); setErr(""); }).catch((e: Error) => setErr(e.message)); }, [page, applied]);
  const total = rows && rows.length ? Number(rows[0].total) : 0;
  const when = (s: string) => new Date(s).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  return (
    <div data-pt="admin-audit" style={{ padding: "14px 18px" }}>
      <div style={{ background: "#fff", border: "1px solid var(--as-border)", borderRadius: 10, padding: 14 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: "var(--as-text)", flex: 1 }}>Audit Log <span style={{ fontSize: 12.5, fontWeight: 400, color: "var(--as-text-3)" }}>(platform actions only, never a company's bills or money)</span></div>
          <div style={{ position: "relative", width: 260 }}>
            <Search size={15} color="#94a3b8" style={{ position: "absolute", left: 10, top: 10 }} />
            <input data-pt="audit-search" value={q} onChange={(e: { target: { value: string } }) => setQ(e.target.value)}
              onKeyDown={(e: { key: string }) => { if (e.key === "Enter") { setPage(0); setApplied(q.trim()); } }} placeholder="Search company, email or action"
              style={{ width: "100%", height: 34, border: "1px solid var(--as-border)", borderRadius: 6, padding: "0 10px 0 32px", fontSize: 13 }} />
          </div>
          <Btn variant="ghost" size="md" onClick={() => { setPage(0); setApplied(q.trim()); }}>Search</Btn>
        </div>
        {err && <div style={{ color: C.red[700], fontSize: 13, marginBottom: 8 }}>{err}</div>}
        <Tbl headers={["When", "Company", "Done by", "What happened", "Details"]}>
          {rows === null && !err && <tr><td colSpan={5} style={{ textAlign: "center", padding: 28, color: "var(--as-text-3)" }}>Loading…</td></tr>}
          {rows !== null && rows.length === 0 && <tr><td colSpan={5} style={{ textAlign: "center", padding: 28, color: "var(--as-text-3)" }}>Nothing recorded yet.</td></tr>}
          {(rows || []).map(r => (
            <TR key={r.id}><TD muted>{when(r.at)}</TD><TD bold>{r.company_name || "—"}</TD><TD>{r.actor_email || "—"}</TD>
              <TD>{ACTION_LABEL[r.action] || r.action}</TD><TD>{describe(r)}</TD></TR>))}
        </Tbl>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, justifyContent: "flex-end", fontSize: 13, color: "var(--as-text-2)" }}>
          <span>{total ? `${page * PAGE + 1}–${Math.min(total, (page + 1) * PAGE)} of ${total}` : ""}</span>
          <Btn variant="ghost" size="xs" disabled={page === 0} onClick={() => setPage(p => p - 1)}>Previous</Btn>
          <Btn variant="ghost" size="xs" disabled={(page + 1) * PAGE >= total} onClick={() => setPage(p => p + 1)}>Next</Btn>
        </div>
      </div>
    </div>);
}

// ── Companies page ──────────────────────────────────────────
function CompaniesPage() {
  const [rows, setRows] = useState<AdminCompany[] | null>(null);
  const [err, setErr] = useState(""); const [q, setQ] = useState(""); const [tab, setTab] = useState("all");
  const [open, setOpen] = useState<AdminCompany | null>(null); const [mods, setMods] = useState<AdminCompany | null>(null); const [toast, setToast] = useState("");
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
              <TD><Btn variant="ghost" size="xs" onClick={(e: { stopPropagation: () => void }) => { e.stopPropagation(); setOpen(c); }}>Manage</Btn>{" "}<Btn variant="ghost" size="xs" onClick={(e: { stopPropagation: () => void }) => { e.stopPropagation(); setMods(c); }}>Modules</Btn></TD>
            </TR>))}
        </Tbl>
      </div>
      {mods && <ModulesModal co={mods} onClose={() => setMods(null)} onSaved={m => { setMods(null); setToast(m); setTimeout(() => setToast(""), 5000); }} />}
      {open && <ManageModal co={open} onClose={() => setOpen(null)} onSaved={m => { setOpen(null); setToast(m); load(); setTimeout(() => setToast(""), 5000); }} />}
    </div>);
}

// ── Frame (top bar, sidebar, footer) ────────────────────────
export function SuperAdminApp() {
  const [hover, setHover] = useState(false); const [page, setPage] = useState<"companies" | "audit">("companies");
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
            {([["companies", "Companies", Building2], ["audit", "Audit Log", ClipboardList]] as const).map(([k, label, Ico]) => (
              <div key={k} data-pt={"nav-" + k} onClick={() => setPage(k)} title={label}
                style={{ display: "flex", alignItems: "center", height: 50, padding: "0 14px", gap: 14, cursor: "pointer", whiteSpace: "nowrap", color: "#fff",
                  background: page === k ? "#1f7ab8" : "transparent", boxShadow: page === k ? "inset 0 0 0 1px #5db3e8" : "none" }}>
                <Ico size={24} style={{ flexShrink: 0 }} /><span style={{ fontSize: 13, fontWeight: 600, opacity: hover ? 1 : 0, transition: "opacity .12s" }}>{label}</span>
              </div>))}
          </div>
        </div>
        <div style={{ marginLeft: 52, height: "100%", overflowY: "auto" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "10px 18px 0", fontSize: 13.5, color: "var(--as-text-2)" }}>
            <ShieldCheck size={16} /> Super Admin <span>›</span> <span style={{ color: "var(--as-text)" }}>{page === "audit" ? "Audit Log" : "Companies"}</span></div>
          {page === "audit" ? <AuditPage /> : <CompaniesPage />}
        </div>
      </div>
      <div style={{ height: 34, borderTop: "1px solid var(--as-border)", background: "#F1F3F7", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12.5, color: "var(--as-text-3)", flexShrink: 0 }}>
        AryanaSoft Pvt. Ltd · Super Admin · You see company details only, never a company's money or customers</div>
    </div>);
}
