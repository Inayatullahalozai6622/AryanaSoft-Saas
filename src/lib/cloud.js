// Cloud login / company layer. Sirf tab chalta hai jab Supabase ki keys maujood hon (CLOUD = true).
// Server hi asal malik hai: login, company, staff list sab yahin se aati hai; browser sirf cache rakhta hai.
import { supabase } from "./supabase.js";
import { dbLoad, dbSave, dbUseCompany } from "../modules/db.jsx";
import { makeAuth } from "../modules/locks.jsx";
import { setCurrentUser } from "../modules/permissions.jsx";

export const CLOUD = !!supabase;
export let CTX = null;                      // my_context() ka latest jawab

const staffEmail = (code, user) => `${String(user).trim().toLowerCase()}@${String(code).trim().toLowerCase()}.aryanasoft.app`;

// Server ke angrezi/Roman error ko aasan paigham me badalna
export function niceError(e) {
  const m = String((e && (e.message || e.error_description)) || e || "");
  if (/Invalid login credentials/i.test(m)) return "Email/username ya password galat hai";
  if (/already registered|already been registered|User already/i.test(m)) return "Ye email pehle se istemal me hai. Login karein";
  if (/Password should be|weak_password/i.test(m)) return "Password kam az kam 6 harf ka ho";
  if (/rate limit|too many/i.test(m)) return "Bohat zyada koshishein. Thori der baad dobara try karein";
  const t = m.match(/(?:VALIDATION|EXISTS|LIMIT|NOT_ALLOWED|DISABLED|SUSPENDED)\s*:\s*(.*)$/s);
  if (t) return t[1].trim();
  if (/Failed to fetch|NetworkError|network/i.test(m)) return "Internet ya server se rabta nahi ho raha";
  return m || "Kuch masla aa gaya, dobara try karein";
}

export async function codeAvailable(code) {
  const { data, error } = await supabase.rpc("company_code_available", { p_code: String(code || "").trim().toLowerCase() });
  if (error) throw error; return !!data;
}

async function loadContext() {
  const { data, error } = await supabase.rpc("my_context");
  if (error) throw error; return data;
}

// Server ke jawab se local cache bharna taake purani screens waise hi chalein
// pw: abhi login me likha password. Is ka sirf hash is computer par rakhte hain taake "Screen lock / approval / settings" ke
// password-check bina server gaye chal sakein. (Asal login hamesha server karta hai.)
export function hydrate(ctx, pw) {
  CTX = ctx;
  const c = ctx.company, me = ctx.me;
  dbUseCompany(c.id);
  const d = dbLoad();
  const prevAuth = d.auth && d.auth.cloud && d.auth.hash ? d.auth : null;
  const prevH = {}; (d.staff_users || []).forEach(u => { if (u.hash) prevH[u.id] = { v: u.v, salt: u.salt, hash: u.hash }; });
  d.company = { ...(c.settings || {}), name: c.name, currency: c.currency || (c.settings && c.settings.currency) || "Rs.", fyStartMonth: c.fy_start_month || 1, code: c.code, cloud: true };
  d.auth = (me.role === "owner" && pw) ? { ...makeAuth("cloud", pw), cloud: true } : (prevAuth || { v: 2, userKey: "cloud", cloud: true });
  d.staff_users = (ctx.staff || []).filter(s => s.role !== "owner").map(s => ({
    id: s.id, name: s.name, username: s.username, userKey: s.username, role: s.role, perms: s.perms || {}, status: s.status, cloud: true,
    ...(prevH[s.id] || {}), ...((s.id === me.id && pw) ? (({ v, salt, hash }) => ({ v, salt, hash }))(makeAuth(s.username, pw)) : {}) }));
  dbSave();
  setCurrentUser(me.role === "owner" ? null : me.id);
}

async function finishLogin(pw) {
  const ctx = await loadContext();
  if (!ctx.has_company) { await supabase.auth.signOut(); throw new Error("VALIDATION: Is login ke saath koi company nahi mili"); }
  if (!ctx.company.active) { await supabase.auth.signOut(); throw new Error("SUSPENDED: Ye company abhi band hai (trial khatam ya suspend). Support se rabta karein"); }
  hydrate(ctx, pw); return ctx;
}

// Boot par purana session wapas lana. null = login dikhao
export async function restoreSession() {
  const { data } = await supabase.auth.getSession();
  if (!data || !data.session) return null;
  try { return await finishLogin(); } catch { return null; }
}

export async function loginOwner(email, password) {
  const { error } = await supabase.auth.signInWithPassword({ email: String(email).trim().toLowerCase(), password });
  if (error) throw error; return finishLogin(password);
}
export async function loginStaff(code, username, password) {
  const { error } = await supabase.auth.signInWithPassword({ email: staffEmail(code, username), password });
  if (error) throw error; return finishLogin(password);
}

// Naya owner + nayi company (trial)
export async function signUpCompany({ email, password, code, name, ownerName, settings }) {
  const em = String(email).trim().toLowerCase();
  if (!(await codeAvailable(code))) throw new Error("EXISTS: Ye Company Code pehle se kisi ne le liya hai");
  const { data, error } = await supabase.auth.signUp({ email: em, password });
  if (error) throw error;
  if (!data.session) throw new Error("VALIDATION: Email confirmation on hai. Supabase me band karein ya email se confirm karein");
  const { error: e2 } = await supabase.rpc("create_company", {
    p_code: String(code).trim().toLowerCase(), p_name: name, p_username: "owner", p_display_name: ownerName || "Owner", p_settings: settings || {} });
  if (e2) throw e2;
  return finishLogin(password);
}

export async function sendReset(email) {
  const { error } = await supabase.auth.resetPasswordForEmail(String(email).trim().toLowerCase(), { redirectTo: window.location.origin });
  if (error) throw error;
}
export async function setNewPassword(password) {
  const { error } = await supabase.auth.updateUser({ password });
  if (error) throw error;
}
export function onRecovery(cb) {
  const { data } = supabase.auth.onAuthStateChange((ev) => { if (ev === "PASSWORD_RECOVERY") cb(); });
  return () => data.subscription.unsubscribe();
}

export async function cloudLogout() {
  try { await supabase.auth.signOut(); } catch { /* ignore */ }
  CTX = null; setCurrentUser(null); dbUseCompany(null);
}
export const lastCompanyCode = () => { try { return localStorage.getItem("as_last_code") || ""; } catch { return ""; } };
export const rememberCompanyCode = c => { try { localStorage.setItem("as_last_code", String(c).trim().toLowerCase()); } catch { /* ignore */ } };
