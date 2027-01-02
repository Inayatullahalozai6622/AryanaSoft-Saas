// Books from the journal: Trial Balance, Profit & Loss, Balance Sheet and year closing. The server does all the adding up.
import { useEffect, useState, type CSSProperties } from "react";
import { supabase } from "../lib/supabase.js";
import { syncCompanyId } from "../lib/sync.ts";

interface Account { code: string; name: string; type: "asset" | "liability" | "equity" | "income" | "expense"; opening: number; debit: number; credit: number; activity: number }
interface Report { from: string; to: string; accounts: Account[]; closes: { yearEnd: string; profit: number }[] }
type Tab = "trial" | "pl" | "bs";

const box: CSSProperties = { border: "1px solid var(--as-border, #CBD5E1)", borderRadius: 12, padding: 14, marginBottom: 14 };
const btn: CSSProperties = { padding: "7px 12px", border: "1px solid var(--as-border, #CBD5E1)", borderRadius: 8, fontSize: 13, fontWeight: 600, background: "transparent", color: "inherit", cursor: "pointer" };
const field: CSSProperties = { ...btn, fontWeight: 400 };
const row: CSSProperties = { display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginTop: 10 };
const cell: CSSProperties = { padding: "5px 8px", borderTop: "1px solid var(--as-border, #E2E8F0)", textAlign: "right", whiteSpace: "nowrap" };
const first: CSSProperties = { ...cell, textAlign: "left", whiteSpace: "normal" };

const money = (n: number) => (Math.round(n * 100) / 100 || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sum = (list: number[]) => list.reduce((s, n) => s + Math.round(n * 100), 0) / 100;
const closing = (a: Account) => sum([a.opening, a.debit, -a.credit]);

function download(name: string, head: string[], rows: (string | number)[][]) {
  // a text that starts like a formula is quoted so that a spreadsheet does not run it
  const cellText = (v: string | number) => typeof v === "number" ? v.toFixed(2) : `"${(/^[=+\-@]/.test(v) ? "'" : "") + v.replace(/"/g, '""')}"`;
  const csv = [head, ...rows].map((r) => r.map(cellText).join(",")).join("\r\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }));
  link.download = name + ".csv";
  link.click();
  URL.revokeObjectURL(link.href);
}

function Lines({ name, head, rows }: { name: string; head: string[]; rows: (string | number)[][] }) {
  return (
    <div style={{ overflowX: "auto", marginTop: 10 }}>
      <button type="button" style={{ ...btn, marginBottom: 8 }} onClick={() => download(name, head, rows)}>Download (Excel / CSV)</button>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
        <thead><tr>{head.map((h, i) => <th key={i} style={i ? cell : first}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, n) => <tr key={n}>{r.map((v, i) => <td key={i} style={i ? cell : first}>{typeof v === "number" ? money(v) : v}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export function BooksPanel({ start = "trial" }: { start?: Tab }) {
  const today = new Date().toLocaleDateString("en-CA");
  const [from, setFrom] = useState(today.slice(0, 4) + "-01-01");
  const [to, setTo] = useState(today);
  const [tab, setTab] = useState<Tab>(start);
  const [data, setData] = useState<Report | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmClose, setConfirmClose] = useState("");
  const [reason, setReason] = useState("");
  const company = syncCompanyId();
  const load = async () => {
    setBusy(true); setMsg("");
    const { data: d, error } = await supabase!.rpc("acc_report", { p_company: company, p_from: from, p_to: to });
    setBusy(false);
    if (error) { setData(null); return setMsg(error.message.replace(/^[A-Z_]+: /, "")); }
    setData(d as Report);
  };
  useEffect(() => { if (supabase && company) load(); }, [company]);
  if (!supabase || !company) return <div style={box}>Connect to the server to see the books.</div>;

  const act = async (fn: "year_close" | "year_reopen", args: Record<string, string>, done: string) => {
    setBusy(true); setMsg("");
    const { error } = await supabase!.rpc(fn, { p_company: company, ...args });
    setBusy(false); setConfirmClose("");
    if (error) return setMsg(error.message.replace(/^[A-Z_]+: /, ""));
    setReason(""); await load(); setMsg(done);
  };

  const acc = data?.accounts || [];
  const of = (type: Account["type"]) => acc.filter((a) => a.type === type);
  const income = of("income").map((a) => [a.name, -a.activity] as [string, number]);
  const expense = of("expense").map((a) => [a.name, a.activity] as [string, number]);
  const totalIncome = sum(income.map((r) => r[1])), totalExpense = sum(expense.map((r) => r[1]));
  const assets = of("asset").map((a) => [a.name, closing(a)] as [string, number]);
  const owed = of("liability").map((a) => [a.name, -closing(a)] as [string, number]);
  const equity = of("equity").map((a) => [a.name, -closing(a)] as [string, number]);
  const notClosed = -sum([...of("income"), ...of("expense")].map(closing));
  const latest = data?.closes[0]?.yearEnd;

  return (
    <div style={box} data-pt="books">
      <div style={{ ...row, marginTop: 0, justifyContent: "space-between" }}>
        <b>Books from the journal</b>
      </div>
      <div style={row}>
        <label>From <input type="date" style={field} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>To <input type="date" style={field} value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <button type="button" style={btn} disabled={busy} onClick={load}>Show</button>
      </div>
      <div style={row}>
        {([["trial", "Trial Balance"], ["pl", "Profit & Loss"], ["bs", "Balance Sheet"]] as [Tab, string][]).map(([id, label]) =>
          <button type="button" key={id} style={{ ...btn, borderColor: tab === id ? "#1769e0" : "var(--as-border, #CBD5E1)" }} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>)}
      </div>
      {msg && <div role="status" style={{ ...row, fontSize: 13, fontWeight: 600 }}>{msg}</div>}

      {data && tab === "trial" && <Lines name={`trial-balance-${data.to}`} head={["Account", "Opening", "Debit", "Credit", "Closing"]}
        rows={[...acc.map((a) => [`${a.code} ${a.name}`, a.opening, a.debit, a.credit, closing(a)]),
          ["Total", sum(acc.map((a) => a.opening)), sum(acc.map((a) => a.debit)), sum(acc.map((a) => a.credit)), sum(acc.map(closing))]]} />}
      {data && tab === "pl" && <Lines name={`profit-and-loss-${data.from}-${data.to}`} head={[`${data.from} to ${data.to}`, "Amount"]}
        rows={[...income, ["Total income", totalIncome], ...expense, ["Total costs and expenses", totalExpense], [totalIncome >= totalExpense ? "Net profit" : "Net loss", sum([totalIncome, -totalExpense])]]} />}
      {data && tab === "bs" && <Lines name={`balance-sheet-${data.to}`} head={[`As on ${data.to}`, "Amount"]}
        rows={[...assets, ["Total assets", sum(assets.map((r) => r[1]))], ...owed, ...equity, ["Profit not yet closed", notClosed],
          ["Total liabilities and equity", sum([...owed.map((r) => r[1]), ...equity.map((r) => r[1]), notClosed])]]} />}

      {data && <div style={{ marginTop: 16 }}>
        <b style={{ fontSize: 13 }}>Year closing (Owner)</b>
        <div style={{ fontSize: 12.5, opacity: 0.75 }}>Moves the profit up to the "To" date into Retained Earnings and locks the books up to that date.</div>
        <div style={row}>
          <button type="button" style={btn} disabled={busy || data.to >= today || data.to !== to} onClick={() => {
            if (confirmClose !== data.to) { setConfirmClose(data.to); return setMsg(`Press again to close the year ending ${data.to}.`); }
            act("year_close", { p_year_end: data.to }, "The year is closed.");
          }}>{confirmClose === data.to ? "Confirm closing" : `Close year ending ${data.to}`}</button>
        </div>
        {latest && <div style={row}>
          <span style={{ fontSize: 13 }}>Last closed: {latest} · profit {money(data.closes[0].profit)}</span>
          <input style={field} placeholder="Reason to reopen" value={reason} onChange={(e) => setReason(e.target.value)} />
          <button type="button" style={btn} disabled={busy || reason.trim().length < 3} onClick={() => act("year_reopen", { p_year_end: latest, p_reason: reason }, "The year is open again.")}>Reopen</button>
        </div>}
      </div>}
    </div>
  );
}
