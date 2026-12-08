// admin-users: lets an active admin create username-only accounts and reset passwords.
// Accounts get a hidden internal email (<username>@routes.supersave.ca); no mail is ever sent.
import { createClient } from "jsr:@supabase/supabase-js@2";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const DOMAIN = "routes.supersave.ca";
const ORIGINS = ["https://ssgmickelby.github.io"];

function cors(req: Request) {
  const o = req.headers.get("origin") || "";
  return {
    "Access-Control-Allow-Origin": ORIGINS.includes(o) ? o : ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}
function json(req: Request, body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors(req), "Content-Type": "application/json" } });
}
const USER_RE = /^[a-z][a-z0-9._-]{2,31}$/;
function pwOk(p: unknown) {
  return typeof p === "string" && p.length >= 12 && p.length <= 72 && /[A-Za-z]/.test(p) && /[0-9]/.test(p);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  if (req.method !== "POST") return json(req, { error: "POST only" }, 405);
  const auth = req.headers.get("Authorization") || "";
  const asCaller = createClient(URL_, ANON, { global: { headers: { Authorization: auth } } });
  const { data: who } = await asCaller.auth.getUser();
  if (!who?.user) return json(req, { error: "Not signed in" }, 401);
  const admin = createClient(URL_, SERVICE, { auth: { persistSession: false } });
  const { data: me } = await admin.from("profiles").select("role,active").eq("id", who.user.id).single();
  if (!me || me.role !== "admin" || !me.active) return json(req, { error: "Admins only" }, 403);

  let body: any;
  try { body = await req.json(); } catch { return json(req, { error: "Bad request" }, 400); }

  if (body.action === "create") {
    const people = Array.isArray(body.people) ? body.people.slice(0, 50) : [];
    if (!pwOk(body.password)) return json(req, { error: "Starting password must be 12+ characters with letters and numbers" }, 400);
    const results = [];
    for (const p of people) {
      const username = String(p.username || "").trim().toLowerCase();
      const full_name = String(p.full_name || "").trim().slice(0, 80);
      const role = ["driver", "dispatcher", "admin"].includes(p.role) ? p.role : "driver";
      if (!USER_RE.test(username) || !full_name) { results.push({ username, ok: false, error: "Bad name or username" }); continue; }
      const { data: taken } = await admin.from("profiles").select("id").ilike("username", username).maybeSingle();
      if (taken) { results.push({ username, ok: false, error: "Username already used" }); continue; }
      const { data: cu, error } = await admin.auth.admin.createUser({
        email: `${username}@${DOMAIN}`, password: body.password, email_confirm: true,
        user_metadata: { full_name, username },
      });
      if (error || !cu?.user) { results.push({ username, ok: false, error: error?.message || "Create failed" }); continue; }
      const { error: pe } = await admin.from("profiles")
        .update({ full_name, username, role, active: true, must_change_password: true }).eq("id", cu.user.id);
      results.push({ username, ok: !pe, error: pe?.message });
    }
    return json(req, { results });
  }

  if (body.action === "reset") {
    if (!pwOk(body.password)) return json(req, { error: "Password must be 12+ characters with letters and numbers" }, 400);
    const id = String(body.user_id || "");
    const { error } = await admin.auth.admin.updateUserById(id, { password: body.password });
    if (error) return json(req, { error: error.message }, 400);
    await admin.from("profiles").update({ must_change_password: true }).eq("id", id);
    return json(req, { ok: true });
  }

  return json(req, { error: "Unknown action" }, 400);
});
