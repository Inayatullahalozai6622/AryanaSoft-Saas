// Edge Function: staff-admin
// Does what the browser cannot do itself (needs the service_role key):
//   create_staff       - owner creates a staff login
//   update_staff       - owner changes a staff name/role/permissions/status/password
//   admin_reset_owner  - super admin only: reset an owner password (link or temporary)
// The service_role key stays on the server only and never reaches the browser.
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

class Fail extends Error { constructor(public status: number, msg: string) { super(msg); } }

const ROLES = ["manager", "accountant", "cashier", "salesman", "storekeeper"];
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,29}$/;
const need = (c: unknown, status: number, msg: string) => { if (!c) throw new Fail(status, msg); };
const dbMsg = (e: { message?: string } | null) => String(e?.message ?? "Server error");
const checkPw = (p: unknown) => { need(typeof p === "string" && p.length >= 6 && p.length <= 72, 400, "VALIDATION: password must be 6 to 72 characters"); };

// Clients can be injected for testing
// deno-lint-ignore no-explicit-any
export type Clients = { user: any; admin: any };

export async function handle(req: Request, c: Clients): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    need(req.method === "POST", 405, "POST required");
    const body = await req.json().catch(() => null);
    need(body && typeof body.action === "string", 400, "VALIDATION: action is missing");

    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: u, error: ue } = await c.user.auth.getUser(token);
    need(!ue && u?.user, 401, "NOT_ALLOWED: please sign in first");
    const uid: string = u.user.id;

    if (body.action === "admin_reset_owner") return json(await adminResetOwner(c, uid, body));

    // everything below: owner only, own company only
    const { data: ctx, error: ce } = await c.user.rpc("my_context");
    need(!ce, 400, dbMsg(ce));
    need(ctx?.has_company && ctx.me?.role === "owner", 403, "NOT_ALLOWED: only the owner can do this");
    need(ctx.company?.active, 403, "SUSPENDED: company is suspended");
    const company = ctx.company as { id: string; code: string };

    if (body.action === "create_staff") return json(await createStaff(c, company, body));
    if (body.action === "update_staff") return json(await updateStaff(c, company, uid, body));
    throw new Fail(400, "VALIDATION: unknown action");
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: "Server error" }, 500);
  }
}

// deno-lint-ignore no-explicit-any
async function createStaff(c: Clients, company: { id: string; code: string }, b: any) {
  const username = String(b.username ?? "").trim().toLowerCase();
  need(USERNAME_RE.test(username), 400, "VALIDATION: username must be 3 to 30 characters (a-z, 0-9, dot, dash, underscore)");
  need(ROLES.includes(b.role), 400, "VALIDATION: invalid role");
  checkPw(b.password);
  const email = `${username}@staff.aryanasoft.app`;   // one global username, no company code needed at login
  const { data: made, error: me } = await c.admin.auth.admin.createUser({ email, password: b.password, email_confirm: true });
  if (me || !made?.user) {
    const m = dbMsg(me);
    throw new Fail(400, /already|exists|registered/i.test(m) ? "EXISTS: username already taken" : m);
  }
  const { data: id, error: se } = await c.user.rpc("staff_add", {
    p_company: company.id, p_user_id: made.user.id, p_username: username,
    p_name: String(b.name ?? "").trim() || username, p_role: b.role, p_perms: b.perms ?? {},
  });
  if (se) {                                   // roll back: remove the login we just created
    await c.admin.auth.admin.deleteUser(made.user.id);
    throw new Fail(400, dbMsg(se));
  }
  return { id };
}

// deno-lint-ignore no-explicit-any
async function updateStaff(c: Clients, company: { id: string; code: string }, uid: string, b: any) {
  need(typeof b.member === "string", 400, "VALIDATION: staff not found");
  if (b.role != null) need(ROLES.includes(b.role), 400, "VALIDATION: invalid role");
  if (b.password) checkPw(b.password);
  const { error } = await c.user.rpc("staff_update", {
    p_company: company.id, p_member: b.member, p_name: b.name ?? null, p_role: b.role ?? null,
    p_perms: b.perms ?? null, p_status: b.status ?? null,
  });
  need(!error, 400, dbMsg(error));
  if (b.password) {
    const { data: m } = await c.admin.from("memberships").select("user_id, role, username")
      .eq("id", b.member).eq("company_id", company.id).maybeSingle();
    need(m && m.role !== "owner", 400, "VALIDATION: staff not found");
    const { error: pe } = await c.admin.auth.admin.updateUserById(m.user_id, { password: b.password });
    need(!pe, 400, dbMsg(pe));
    await c.admin.from("audit_log").insert({ company_id: company.id, user_id: uid, action: "staff.password_reset",
      entity: "membership", entity_id: b.member, detail: { username: m.username } });
  }
  return { ok: true };
}

// deno-lint-ignore no-explicit-any
async function adminResetOwner(c: Clients, uid: string, b: any) {
  const { data: isAdmin } = await c.user.rpc("is_platform_admin");
  need(isAdmin === true, 403, "NOT_ALLOWED: super admin only");
  need(typeof b.company_id === "string", 400, "VALIDATION: company not found");
  const { data: m } = await c.admin.from("memberships").select("id, user_id")
    .eq("company_id", b.company_id).eq("role", "owner").maybeSingle();
  need(m, 400, "VALIDATION: owner not found");
  const { data: au, error: ge } = await c.admin.auth.admin.getUserById(m.user_id);
  need(!ge && au?.user?.email, 400, "VALIDATION: owner email not found");
  const mode = b.mode === "temp" ? "temp" : "link";
  let link: string | null = null;
  if (mode === "temp") {
    checkPw(b.password);
    const { error } = await c.admin.auth.admin.updateUserById(m.user_id, { password: b.password });
    need(!error, 400, dbMsg(error));
  } else {
    const { data, error } = await c.admin.auth.admin.generateLink({ type: "recovery", email: au.user.email });
    need(!error, 400, dbMsg(error));
    link = data?.properties?.action_link ?? null;
  }
  await c.admin.from("audit_log").insert({ company_id: b.company_id, user_id: uid, action: "admin.owner_password_reset",
    entity: "membership", entity_id: m.id, detail: { mode } });
  return { ok: true, mode, link, email: au.user.email };
}

// Real entry point (Supabase Edge Runtime)
// deno-lint-ignore no-explicit-any
const D = (globalThis as any).Deno;
if (D?.serve) {
  D.serve((req: Request) => {
    const url = D.env.get("SUPABASE_URL")!;
    const user = createClient(url, D.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const admin = createClient(url, D.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
    return handle(req, { user, admin });
  });
}
