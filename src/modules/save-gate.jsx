// Locks the screen while a change is being saved on the server, and tells the user plainly when it could not be saved.
// Nothing is shown as "saved" unless the server confirmed it.
import { useEffect, useState } from "react";
import { currentGate, hasUnsaved, retrySave } from "../lib/sync.ts";

// True while a change is on its way to the server: buttons show "Saving..."
export function useSaving() {
  const [s, setS] = useState(currentGate().state === "saving");
  useEffect(() => {
    const on = (e) => setS(e.detail.state === "saving");
    window.addEventListener("as-save-gate", on);
    return () => window.removeEventListener("as-save-gate", on);
  }, []);
  return s;
}

export function SaveGate() {
  const [g, setG] = useState(currentGate());
  const [showText, setShowText] = useState(false);
  useEffect(() => {
    const on = (e) => setG(e.detail);
    window.addEventListener("as-save-gate", on);
    return () => window.removeEventListener("as-save-gate", on);
  }, []);
  useEffect(() => {
    setShowText(false);
    if (g.state !== "saving") return undefined;
    const t = setTimeout(() => setShowText(true), 400);   // quick saves never flash a message
    return () => clearTimeout(t);
  }, [g.state]);
  if (g.state === "idle") return null;
  const box = { background: "#fff", borderRadius: 12, maxWidth: 440, padding: "20px 22px", fontSize: 14, lineHeight: 1.6, color: "#1e293b", boxShadow: "0 20px 60px rgba(0,0,0,.4)" };
  const btn = (bg, fg) => ({ background: bg, color: fg, border: "1px solid #1e293b", borderRadius: 8, padding: "8px 16px", fontWeight: 600, cursor: "pointer", marginLeft: 8 });
  return (
    <div data-pt="save-gate" className="no-print" style={{ position: "fixed", inset: 0, zIndex: 20000, background: g.state === "saving" ? "rgba(15,23,42,.18)" : "rgba(15,23,42,.93)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
      {g.state === "saving" && showText && <div style={{ ...box, maxWidth: 260, textAlign: "center", fontWeight: 600 }}>Saving...</div>}
      {g.state === "neterr" && (
        <div style={box}>
          <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 8, color: "#b91c1c" }}>Not saved</div>
          {g.msg}
          <div style={{ marginTop: 6, color: "#475569" }}>Nothing is saved until the server confirms it. Check your internet and try again.</div>
          <div style={{ marginTop: 16, textAlign: "right" }}>
            <button type="button" data-pt="save-discard" onClick={() => window.location.reload()} style={btn("#fff", "#1e293b")}>Discard change and reload</button>
            <button type="button" data-pt="save-retry" onClick={() => retrySave()} style={btn("#1e293b", "#fff")}>Try again</button>
          </div>
        </div>
      )}
      {g.state === "rejected" && (
        <div style={box}>
          <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 8, color: "#b91c1c" }}>Not saved</div>
          {g.msg}
          <div style={{ marginTop: 6, color: "#475569" }}>The screen will reload with the latest saved data. The last change you made is not part of it.</div>
          <div style={{ marginTop: 16, textAlign: "right" }}>
            <button type="button" data-pt="save-ok" onClick={() => window.location.reload()} style={btn("#1e293b", "#fff")}>OK, reload</button>
          </div>
        </div>
      )}
    </div>
  );
}
export { hasUnsaved };
