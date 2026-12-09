// Small corner label that tells the user whether the latest changes have reached the server
import { useEffect, useState } from "react";

export function SyncBadge() {
  const [st, setSt] = useState({ state: "ok", pending: false });
  const [show, setShow] = useState(false);
  useEffect(() => {
    let t;
    const on = (e) => { setSt(e.detail); clearTimeout(t); setShow(true); if (e.detail.state === "ok") t = setTimeout(() => setShow(false), 2000); };
    window.addEventListener("as-sync-status", on);
    return () => { window.removeEventListener("as-sync-status", on); clearTimeout(t); };
  }, []);
  if (!show) return null;
  const map = {
    saving: ["Saving...", "#b45309", "#fffbeb"],
    ok: ["All changes saved", "#047857", "#ecfdf5"],
    offline: ["No connection. Your changes are kept and will be sent automatically.", "#b91c1c", "#fef2f2"],
    error: [st.detail ? "Server problem: " + st.detail : "A change was not accepted by the server.", "#b91c1c", "#fef2f2"],
  };
  const [text, fg, bg] = map[st.state] || map.ok;
  return <div className="no-print" style={{ position: "fixed", left: 12, bottom: 12, zIndex: 9000, background: bg, color: fg, border: "1px solid " + fg, borderRadius: 8, padding: "5px 10px", fontSize: 12, fontWeight: 600, boxShadow: "0 2px 8px rgba(0,0,0,.12)", maxWidth: 360 }}>{text}</div>;
}
