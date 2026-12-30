// Cloud login / company layer. Sirf tab chalta hai jab Supabase ki keys maujood hon (CLOUD = true).
// Server hi asal malik hai: login, company, staff list sab yahin se aati hai; browser sirf cache rakhta hai.
import { supabase } from "./supabase.js";
import { startSync, stopSync } from "./sync.ts";
import { initCompanySettings } from "./companySettings.ts";
import { dbLoad, dbSave, dbUseCompany } from "../modules/db.jsx";
import { makeAuth } from "../modules/locks.jsx";
import { setCurrentUser } from "../modules/permissions.jsx";

export const CLOUD = !!supabase;
export let CTX = null;                      // my_context() ka latest jawab

// Staff Login ID looks like  sara@aryana-store  (username@company). Behind the scenes it is stored as sara@aryana-store.aryanasoft.app
const staffEmail = id => `${String(id).trim().toLowerCase()}.aryanasoft.app`;

// Server errors -> plain English messages for the screen
const SERVER_TEXT = [
  [/CODE_TAKEN/, "This company code is already taken."],
  [/ALREADY/, "This account already has a company."],
  [/COMPANY_SUSPENDED|SUSPENDED/, "This company is currently suspended or its trial has ended. Please contact support."],
  [/DISABLED/, "Your account has been disabled. Please contact your owner."],
  [/EXISTS/, "This username is already used in your company. Please choose another one."],
  [/LIMIT: user/, "The user limit for your plan has been reached. Please upgrade your plan."],
  [/NOT_ALLOWED: .*login/, "Please sign in first."],
  [/NOT_ALLOWED: .*owner/, "Only the owner can do this."],
  [/NOT_ALLOWED: .*super admin/, "Only a super admin can do this."],
  [/NOT_ALLOWED/, "You do not have permission to do this."],
  [/VALIDATION: .*username/, "Username must be 3 to 30 characters: letters, numbers, dot, dash or underscore."],
  [/VALIDATION: .*company code/, "Company code is not valid."],
  [/VALIDATION: .*company ka naam/, "Company name is required."],
  [/VALIDATION: .*role/, "The selected role is not valid."],
  [/VALIDATION: .*staff nahi/, "Employee not found."],
  [/VALIDATION: .*password/, "Password must be 6 to 72 characters."],
];
/** @returns {string} */
export function niceError(e) {
  const m = String((e && (e.message || e.error_description)) || e || "");
  if (/Invalid login credentials/i.test(m)) return "Incorrect email, username or password.";
  if (/already registered|already been registered|User already/i.test(m)) return "This email is already registered. Please sign in instead.";
  if (/Password should be|weak_password/i.test(m)) return "Password must be at least 6 characters.";
  if (/rate limit|too many/i.test(m)) return "Too many attempts. Please try again in a few minutes.";
  if (/Failed to fetch|NetworkError|network|FunctionsFetchError/i.test(m)) return "Cannot reach the server. Check your internet connection.";
  if (/Function not found|FunctionsRelayError|404/i.test(m)) return "The staff service is not set up on the server yet.";
  if (/^EN: /.test(m)) return m.slice(4);
  for (const [re, txt] of SERVER_TEXT) if (re.test(m)) return txt;
  return /^[\x20-\x7E]+$/.test(m) && m.length < 160 && !/[a-z]+ (nahi|hai|ka|ke|ki|karein|zaroori)\b/i.test(m) ? m : "Something went wrong. Please try again.";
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
  const prevH = {}; (d.staff_users || []).forEach(u => { prevH[u.id] = u; });   // purane local khane (phone, salary, PIN...) bhi bache rahein
  // the server wins; options this device already had and the server never saw are kept, then sent once by the owner (see companySettings.ts)
  d.company = { ...(d.company && typeof d.company === "object" ? d.company : {}), ...(c.settings || {}), name: c.name, currency: c.currency || (c.settings && c.settings.currency) || "Rs.", fyStartMonth: c.fy_start_month || 1, code: c.code, features: c.features || {}, cloud: true };
  d.auth = (me.role === "owner" && pw) ? { ...makeAuth("cloud", pw), cloud: true } : (prevAuth || { v: 2, userKey: "cloud", cloud: true });
  d.staff_users = (ctx.staff || []).filter(s => s.role !== "owner").map(s => ({
    ...(prevH[s.id] || {}), id: s.id, name: s.name, username: s.username, userKey: s.username, role: s.role, perms: s.perms || {}, status: s.status, cloud: true, ...((s.id === me.id && pw) ? (({ v, salt, hash }) => ({ v, salt, hash }))(makeAuth(s.username, pw)) : {}) }));
  dbSave();
  setCurrentUser(me.role === "owner" ? null : me.id);
  initCompanySettings(c.id, me.role === "owner", { settings: c.settings || {}, name: c.name, currency: d.company.currency, fy_start_month: d.company.fyStartMonth });
}

async function finishLogin(pw) {
  const ctx = await loadContext();
  if (!ctx.has_company && ctx.platform_admin) { CTX = ctx; return ctx; }   // super admin has no company of its own
  if (!ctx.has_company) { await supabase.auth.signOut(); throw new Error("EN: No company is linked to this login."); }
  if (!ctx.company.active && ctx.platform_admin) { CTX = ctx; return ctx; }   // a super admin must never be locked out by its own company status
  if (!ctx.company.active) { await supabase.auth.signOut(); throw new Error("SUSPENDED"); }
  hydrate(ctx, pw);
  await startSync(ctx.company.id);   // load this company's business data from the server (or continue from this computer's copy)
  return ctx;
}

// Boot par purana session wapas lana. null = login dikhao
// A super admin lands in the Super Admin Console, even if the same account also owns a company.
// Such an account can open its own company software with the button in the console (remembered for this tab only), or add ?admin=1 to the address to come back.
export const isAdminSession = () => {
  if (!(CTX && CTX.platform_admin)) return false;
  if (!CTX.has_company) return true;
  try {
    if (new URLSearchParams(window.location.search).get("admin") === "1") { sessionStorage.removeItem("as_mode"); return true; }
    return sessionStorage.getItem("as_mode") !== "company";
  } catch { return true; }
};
export const hasOwnCompany = () => !!(CTX && CTX.has_company);
export const openOwnCompany = () => { try { sessionStorage.setItem("as_mode", "company"); } catch { /* ignore */ } window.location.replace(window.location.pathname); };

export async function restoreSession() {
  const { data } = await supabase.auth.getSession();
  if (!data || !data.session) return null;
  try { return await finishLogin(); } catch { return null; }
}

export async function loginOwner(email, password) {
  const { error } = await supabase.auth.signInWithPassword({ email: String(email).trim().toLowerCase(), password });
  if (error) throw error; return finishLogin(password);
}
// One login box. A real email (has a dot after the @) is an owner; "username@company" is a staff Login ID.
export async function loginAny(idText, password) {
  const id = String(idText || "").trim().toLowerCase();
  const isStaffId = /^[^@\s]+@[^@.\s]+$/.test(id);
  const email = isStaffId ? staffEmail(id) : id;
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error; return finishLogin(password);
}

// Naya owner + nayi company (trial)
const slug = n => String(n || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24).replace(/-+$/g, "");
// Short readable company code from the shop name (shop name "Test Shop" -> "test-shop"); a number is added only if it is taken.
async function freeCode(name) {
  const base = slug(name).length >= 3 ? slug(name) : "shop";
  if (await codeAvailable(base)) return base;
  for (let i = 0; i < 12; i++) {
    const c = base + (i < 6 ? String(2 + i) : Math.floor(100 + Math.random() * 900));
    if (await codeAvailable(c)) return c;
  }
  throw new Error("EN: Could not prepare your company. Please try again.");
}
// New owner + new company (free trial). The internal company code is created automatically.
export async function signUpCompany({ email, password, name, ownerName, settings }) {
  const em = String(email).trim().toLowerCase();
  const code = await freeCode(name);
  const { data, error } = await supabase.auth.signUp({ email: em, password });
  if (error) throw error;
  if (!data.session) throw new Error("EN: Email confirmation is switched on in the server. Switch it off or confirm your email first.");
  const { error: e2 } = await supabase.rpc("create_company", {
    p_code: code, p_name: name, p_username: "owner", p_display_name: ownerName || "Owner", p_settings: settings || {} });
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

// Server se taaza list/permissions dobara lana (staff badalne ke baad)
export async function refreshContext() { const ctx = await loadContext(); hydrate(ctx); return ctx; }

export async function cloudLogout() {
  try { await supabase.auth.signOut(); } catch { /* ignore */ }
  stopSync(); CTX = null; setCurrentUser(null); dbUseCompany(null);
}
