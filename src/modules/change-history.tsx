// Change history (Settings, Owner only). The database writes it; this card only reads, 50 at a time.
import { useEffect, useState, type CSSProperties } from "react";
import { supabase } from "../lib/supabase.js";
import { syncCompanyId } from "../lib/sync.ts";

interface HistoryRow {
  id: number; at: string; kind: string; action: "changed" | "removed"; fields: string[]; by: string; ref: string;
  oldAmount: string | null; newAmount: string | null; oldDate: string | null; newDate: string | null;
}

const KIND: Record<string, string> = { bills: "Bill", sale_returns: "Sale return", purchase_returns: "Purchase return", customer_payments: "Customer payment",
  supplier_payments: "Supplier payment", expenses: "Expense", investments: "Investment", withdrawals: "Withdrawal", assets: "Asset" };
const button: CSSProperties = { padding: "8px 14px", border: "1px solid var(--as-border, #CBD5E1)", borderRadius: 8, fontSize: 13, fontWeight: 600, background: "transparent", color: "inherit", cursor: "pointer" };

export function ChangeHistoryCard({ card, ttl }: { card: CSSProperties; ttl: CSSProperties }) {
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const company = syncCompanyId();

  const load = async (before?: number) => {
    setBusy(true);
    const { data, error } = await supabase!.rpc("doc_history_list", { p_company: company, p_before: before || null });
    setBusy(false);
    if (error) return;                              // not the Owner (or offline): the card stays as it is
    const list = data as HistoryRow[];
    setRows((old) => (before ? [...(old || []), ...list] : list));
    setMore(list.length === 50);
  };
  useEffect(() => { if (supabase && company) load(); }, [company]);
  if (!rows) return null;

  return (
    <div style={card} data-pt="change-history">
      <div style={ttl}>Change History</div>
      {!rows.length && <div style={{ fontSize: 13, opacity: 0.75 }}>Nothing has been changed or cancelled yet.</div>}
      <div style={{ maxHeight: 360, overflowY: "auto" }}>
        {rows.map((r) => (
          <div key={r.id} style={{ padding: "8px 0", borderTop: "1px solid var(--as-border, #E2E8F0)", fontSize: 13 }}>
            <b>{KIND[r.kind] || r.kind} {r.ref}</b> · {r.action === "removed" ? "cancelled" : "changed"} by {r.by}
            <div style={{ opacity: 0.75 }}>
              {new Date(r.at).toLocaleString()}
              {r.oldAmount != null && (r.action === "removed" ? ` · amount ${r.oldAmount}` : r.oldAmount !== r.newAmount ? ` · amount ${r.oldAmount} → ${r.newAmount}` : "")}
              {r.newDate && r.oldDate !== r.newDate ? ` · date ${r.oldDate} → ${r.newDate}` : ""}
              {r.action === "changed" && r.fields.length ? ` · ${r.fields.join(", ")}` : ""}
            </div>
          </div>
        ))}
      </div>
      {more && <button type="button" style={{ ...button, marginTop: 8 }} disabled={busy} onClick={() => load(rows[rows.length - 1].id)}>Show older</button>}
    </div>
  );
}
