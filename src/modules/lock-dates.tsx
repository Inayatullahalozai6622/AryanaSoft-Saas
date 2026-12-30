// Lock dates (Settings, Owner only): the server decides everything, this card only shows and asks.
import { useEffect, useState, type CSSProperties } from "react";
import { supabase } from "../lib/supabase.js";
import { syncCompanyId } from "../lib/sync.ts";

type Scope = "sales" | "purchase" | "all" | "hard";
type Dates = Partial<Record<Scope, string | null>>;
interface LockStatus {
  today: string;
  locks: Dates;
  staff: { userId: string; name: string }[];
  exceptions: { id: string; name: string; scope: Scope; until: string; reason: string }[];
}

const KINDS: [Scope, string, string][] = [
  ["sales", "Sales", "Sale bills and sale returns"],
  ["purchase", "Purchases", "Purchase bills and purchase returns"],
  ["all", "All entries", "Everything, including payments and expenses"],
  ["hard", "Hard lock", "Everything. Can never be moved back"],
];
const field: CSSProperties = { padding: "8px 10px", border: "1px solid var(--as-border, #CBD5E1)", borderRadius: 8, fontSize: 13, background: "transparent", color: "inherit", maxWidth: "100%" };
const button: CSSProperties = { ...field, cursor: "pointer", fontWeight: 600 };
const row: CSSProperties = { display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginTop: 8 };

export function LockDatesCard({ card, ttl }: { card: CSSProperties; ttl: CSSProperties }) {
  const [data, setData] = useState<LockStatus | null>(null);
  const [dates, setDates] = useState<Dates>({});
  const [reason, setReason] = useState("");
  const [ex, setEx] = useState({ user: "", scope: "sales", minutes: "30", confirmHard: "" });
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const company = syncCompanyId();

  const load = async () => {
    const { data: d, error } = await supabase!.rpc("lock_status", { p_company: company });
    if (error) return setData(null);               // not the Owner (or offline): the card stays hidden
    const status = d as LockStatus;
    setData(status); setDates(status.locks || {});
  };
  useEffect(() => { if (supabase && company) load(); }, [company]);
  if (!data) return null;

  const call = async (fn: string, args: Record<string, unknown>, done: string) => {
    setBusy(true); setMsg("");
    const { error } = await supabase!.rpc(fn, { p_company: company, ...args });
    setBusy(false);
    if (error) return setMsg(String(error.message).replace(/^[A-Z_]+: /, ""));
    setMsg(done); setReason(""); load();
  };
  const save = (kind: Scope, label: string) => {
    const value = dates[kind] || null;
    if (kind === "hard" && value && ex.confirmHard !== value) {
      setEx({ ...ex, confirmHard: value });
      return setMsg(`Hard lock up to ${value} can never be undone. Press Save again to confirm.`);
    }
    call("lock_set", { p_scope: kind, p_through: value, p_reason: reason || null }, `${label} lock saved.`);
  };

  return (
    <div style={card} data-pt="lock-dates">
      <div style={ttl}>Lock Dates</div>
      <div style={{ fontSize: 13, opacity: 0.75 }}>Nothing dated on or before a lock date can be added, changed or cancelled.</div>
      {KINDS.map(([kind, label, help]) => (
        <div key={kind} style={row}>
          <div style={{ flex: "1 1 160px" }}><b style={{ fontSize: 13 }}>{label}</b><div style={{ fontSize: 12, opacity: 0.7 }}>{help}</div></div>
          <input type="date" style={field} max={data.today} value={dates[kind] || ""} onChange={(e) => setDates({ ...dates, [kind]: e.target.value })} />
          <button type="button" style={button} disabled={busy || (dates[kind] || "") === (data.locks?.[kind] || "")} onClick={() => save(kind, label)}>Save</button>
        </div>
      ))}
      <div style={row}>
        <input style={{ ...field, flex: 1 }} placeholder="Reason (required to reopen or to allow someone)" value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <div style={{ ...row, marginTop: 16 }}><b style={{ fontSize: 13 }}>Allow one person for a short time</b></div>
      <div style={row}>
        <select style={field} value={ex.user} onChange={(e) => setEx({ ...ex, user: e.target.value })}>
          <option value="">Select user</option>
          {data.staff.map((s) => <option key={s.userId} value={s.userId}>{s.name}</option>)}
        </select>
        <select style={field} value={ex.scope} onChange={(e) => setEx({ ...ex, scope: e.target.value })}>
          {KINDS.slice(0, 3).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select style={field} value={ex.minutes} onChange={(e) => setEx({ ...ex, minutes: e.target.value })}>
          <option value="30">30 minutes</option><option value="120">2 hours</option><option value="1440">1 day</option>
        </select>
        <button type="button" style={button} disabled={busy || !ex.user} onClick={() => call("lock_exception_grant", { p_user: ex.user, p_scope: ex.scope, p_minutes: Number(ex.minutes), p_reason: reason }, "Permission given.")}>Allow</button>
      </div>
      {data.exceptions.map((x) => (
        <div key={x.id} style={row}>
          <span style={{ flex: 1, fontSize: 13 }}>{x.name} · {x.scope} · until {new Date(x.until).toLocaleString()} · {x.reason}</span>
          <button type="button" style={button} disabled={busy} onClick={() => call("lock_exception_revoke", { p_id: x.id }, "Permission ended.")}>End now</button>
        </div>
      ))}
      {msg && <div role="status" style={{ fontSize: 13, fontWeight: 600, marginTop: 12 }}>{msg}</div>}
    </div>
  );
}
