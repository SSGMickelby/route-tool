// Cloud layer: Supabase logins, shared address pins, imports, saved plans, user admin.
(function () {
  const SB_URL = "https://kclrdlgphhmsiedaallv.supabase.co";
  const SB_KEY = "sb_publishable_0GV0cS92fuKJ5qzJRnx09A_gxwvpTLg"; // publishable key: safe in the browser, access is enforced by row-level security
  const INVITED = /type=(invite|signup)/.test(location.hash); // invite link: new user must set a password
  const sb = supabase.createClient(SB_URL, SB_KEY);
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let me = null, role = null, siteIds = {}, synced = {}, importId = null, callIds = {}, syncTimer = null;
  const msg = t => $("#lgMsg").textContent = t;
  const key = g => g ? [g.lat, g.lon, g.conf].join("|") : "";
  const chunk = (a, n) => { const out = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; };
  const must = r => { if (r.error) throw new Error(r.error.message); return r.data; };

  // ---------- auth ----------
  $("#lgIn").onclick = async () => { msg("Signing in…"); const { error } = await sb.auth.signInWithPassword({ email: $("#lgEmail").value.trim(), password: $("#lgPass").value }); if (error) msg(error.message); };
  $("#lgReset").onclick = async e => { e.preventDefault(); const email = $("#lgEmail").value.trim(); if (!email) return msg("Type your email first.");
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname }); msg(error ? error.message : "Check your email for a reset link."); };
  $("#signOut").onclick = () => sb.auth.signOut();
  sb.auth.onAuthStateChange(async (ev, session) => {
    if (ev === "PASSWORD_RECOVERY") { const p = prompt("Set your password (at least 12 characters):"); if (p) { const { error } = await sb.auth.updateUser({ password: p }); alert(error ? error.message : "Password changed."); } }
    if (!session) { me = null; $("#login").style.display = "flex"; $("#signOut").style.display = "none"; $("#who").textContent = ""; return; }
    if (me && me.id === session.user.id) return;
    me = session.user;
    if (INVITED && !sessionStorage.getItem("pwSet")) { let p = ""; while (p !== null && p.length < 12) p = prompt("Welcome! Choose a password (at least 12 characters):");
      if (p) { const { error } = await sb.auth.updateUser({ password: p }); alert(error ? error.message : "Password set. Use it with your email to sign in next time."); sessionStorage.setItem("pwSet", "1"); } }
    await start();
  });

  async function start() {
    const prof = (await sb.from("profiles").select("full_name, role, active").eq("id", me.id).maybeSingle()).data;
    if (!prof || !prof.active || prof.role === "driver") {
      msg(prof && prof.role === "driver" ? "Driver accounts can't use the route builder." : "Your account is waiting for the admin to turn it on.");
      $("#login").style.display = "flex"; return;
    }
    role = prof.role; $("#login").style.display = "none"; $("#signOut").style.display = "";
    $("#who").textContent = (prof.full_name || me.email) + " · " + role; $("#usersTab").style.display = role === "admin" ? "" : "none";
    await whenApp(); await pullSites(); listImports().catch(() => {});
  }
  const whenApp = () => window.APP ? Promise.resolve() : new Promise(r => document.addEventListener("app-ready", r, { once: true }));

  // ---------- shared address pins ----------
  async function pullSites() {
    let from = 0; const all = [];
    for (;;) { const d = must(await sb.from("sites").select("id,raw_address,clean_address,lat,lon,confidence,located_by,postal_code").range(from, from + 999)); all.push(...d); if (d.length < 1000) break; from += 1000; }
    const G = APP.GEO;
    for (const r of all) { siteIds[r.raw_address] = r.id;
      if (r.lat != null) G[r.raw_address] = Object.assign(G[r.raw_address] || {}, { lat: r.lat, lon: r.lon, conf: r.confidence, how: (G[r.raw_address] || {}).how || r.located_by, suggest: r.clean_address || (G[r.raw_address] || {}).suggest, postcode: r.postal_code || (G[r.raw_address] || {}).postcode });
      synced[r.raw_address] = key(G[r.raw_address]); }
    try { localStorage.setItem("ssGeoV2", JSON.stringify(G)); } catch (e) {}
    APP.renderAddr(); APP.drawAddr();
  }
  function geoChanged() { clearTimeout(syncTimer); syncTimer = setTimeout(pushSites, 1500); }
  async function pushSites(onlyRaw) {
    if (!me) return; const G = APP.GEO; const raws = onlyRaw || [...new Set(APP.STOPS.map(s => s.address))];
    const rows = raws.filter(r => G[r] && G[r].lat != null && synced[r] !== key(G[r]) || !siteIds[r]).map(r => { const g = G[r] || {};
      return { raw_address: r, clean_address: g.suggest || null, lat: g.lat ?? null, lon: g.lon ?? null, confidence: g.conf || null, located_by: g.source || (g.conf === "Manual" ? "manual" : (g.how || "").slice(0, 120)), postal_code: g.postcode || null, updated_by: me.id, updated_at: new Date().toISOString() }; });
    for (const part of chunk(rows, 500)) {
      const d = must(await sb.from("sites").upsert(part, { onConflict: "raw_address" }).select("id,raw_address"));
      d.forEach(x => { siteIds[x.raw_address] = x.id; synced[x.raw_address] = key(G[x.raw_address]); });
    }
  }

  // ---------- imports ----------
  async function saveImport(files) {
    if (!me) return; const S = APP.STOPS;
    await pushSites();
    const imp = must(await sb.from("imports").insert({ label: new Date().toLocaleString(), file_names: [...files].map(f => f.name), call_count: S.length, created_by: me.id }).select("id").single());
    importId = imp.id; callIds = {};
    const rows = S.map(s => ({ import_id: importId, site_id: siteIds[s.address] || null, orig_route: s.route, orig_seq: +s.seq || null, orig_day: s.route_day, customer_no: s.customer, loc_no: s.loc_no, name: s.name, description: s.description, raw_address: s.address, freq: s.freq, service_days: s.days, notes: s.notes, toilet_type: s.toilet_type, serial: s.serial, next_service: s.next_service, postal: s.postal || null, owns: s.owns || null, freq_days: s.freq_days || null, start_date: s.start || null, file_name: s.file || null }));
    let k = 0;
    for (const part of chunk(rows, 500)) { const d = must(await sb.from("calls").insert(part).select("id")); d.forEach(x => { S[k]._callId = x.id; callIds[S[k++].id] = x.id; }); }
    listImports().catch(() => {});
  }

  // ---------- earlier uploads ----------
  async function listImports() {
    const box = document.getElementById("recentUploads"); if (!box) return;
    const d = must(await sb.from("imports").select("id,label,call_count,file_names,created_at").order("id", { ascending: false }).limit(8));
    if (!d.length) { box.innerHTML = '<span class="mut">No saved uploads yet.</span>'; return; }
    box.innerHTML = "<b>Saved uploads</b> <span class=\"mut\">(kept 90 days; uploads used by a saved plan are kept with the plan)</span><table style=\"margin-top:6px\">" + d.map((x, i) =>
      `<tr><td>${APP.esc(new Date(x.created_at).toLocaleString())}${i === 0 ? " <b>latest</b>" : ""}</td><td class="n">${x.call_count} calls · ${(x.file_names || []).length} files</td><td><button class="sec" data-imp="${x.id}" style="padding:3px 10px;font-size:13px">Load</button></td></tr>`).join("") + "</table>";
    box.querySelectorAll("button[data-imp]").forEach(b => b.onclick = () => loadImport(+b.dataset.imp, b));
    return d;
  }
  async function loadImport(id, btn) {
    if (btn) { btn.disabled = true; btn.textContent = "Loading…"; }
    try {
      let from = 0; const rows = [];
      for (;;) { const d = must(await sb.from("calls").select("*").eq("import_id", id).order("id").range(from, from + 999)); rows.push(...d); if (d.length < 1000) break; from += 1000; }
      const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      const stops = rows.map(r => ({ route: r.orig_route, seq: r.orig_seq, customer: r.customer_no || "", loc_no: r.loc_no || "", name: r.name || "", description: r.description || "", address: r.raw_address || "", postal: r.postal || "",
        owns: r.owns || "", serial: r.serial || "", toilet_type: r.toilet_type || "", freq: r.freq || "", freq_days: r.freq_days || "", start: r.start_date || "", next_service: r.next_service || "",
        days: r.service_days || [], notes: r.notes || "", file: r.file_name || "", route_day: r.orig_day || DAYS[parseInt(r.orig_route[0], 10) % 7], area: r.orig_route.slice(1) }));
      rows.forEach((r, k) => { stops[k]._callId = r.id; });
      APP.setStops(stops); // drops the yard toilets and renumbers, so map ids from the stops themselves
      importId = id; callIds = {}; APP.STOPS.forEach(s => { callIds[s.id] = s._callId; });
    } catch (e) { alertMsg("Could not load that upload: " + e.message); }
    if (btn) { btn.disabled = false; btn.textContent = "Load"; }
  }
  const alertMsg = t => { const el = document.getElementById("loadSum"); if (el) el.insertAdjacentHTML("beforeend", `<p style="color:#b91c1c">${APP.esc(t)}</p>`); };

  // ---------- plans ----------
  document.addEventListener("click", async e => {
    if (e.target.id === "savePlan") savePlan();
    if (e.target.dataset && e.target.dataset.act) planAction(e.target.dataset.act, +e.target.dataset.id);
    if (e.target.matches && e.target.matches('header .steps button[data-s="plans"]')) loadPlans();
    if (e.target.matches && e.target.matches('header .steps button[data-s="users"]')) loadUsers();
  });
  async function savePlan() {
    const R = APP.RESULT, out = t => $("#planMsg").textContent = t;
    if (!R) return out("Build routes first."); if (!importId) return out("This import wasn't saved; reload the route files while signed in.");
    out("Saving…");
    try {
      const sum = (a, k) => a.reduce((s, x) => s + (x[k] || 0), 0);
      const totals = { runs: R.runs.length, calls: sum(R.runs, "calls"), drive_sec: sum(R.runs, "dur"), dist_m: sum(R.runs, "dist"), current: { runs: R.current.length, drive_sec: sum(R.current, "dur"), dist_m: sum(R.current, "dist") }, approx_times: !!R.approx };
      const settings = Object.assign({}, R.P); delete settings.coords;
      const makeActive = $("#planActive").checked;
      if (makeActive) must(await sb.from("plans").update({ is_active: false }).eq("is_active", true));
      const plan = must(await sb.from("plans").insert({ import_id: importId, name: $("#planName").value.trim() || "Plan " + new Date().toLocaleDateString(), settings, totals, is_active: makeActive, created_by: me.id }).select("id").single());
      const runs = must(await sb.from("runs").insert(R.runs.map(r => ({ plan_id: plan.id, code: r.name, day: r.day || 7, drive_sec: Math.round(r.dur), dist_m: Math.round(r.dist) }))).select("id,code"));
      const rid = Object.fromEntries(runs.map(r => [r.code, r.id]));
      const stops = R.runs.flatMap(r => r.stops.map((id, k) => ({ run_id: rid[r.name], seq: (k + 1) * 10, call_id: callIds[id] })));
      if (stops.some(x => !x.call_id)) throw new Error("some calls were not saved with this import");
      for (const part of chunk(stops, 1000)) must(await sb.from("run_stops").insert(part));
      out("Saved."); 
    } catch (err) { out("Could not save: " + err.message); }
  }
  async function loadPlans() {
    const d = must(await sb.from("plans").select("id,name,is_active,totals,created_at").order("created_at", { ascending: false }));
    const h = s => s ? (s / 3600).toFixed(1) : "";
    $("#plansTbl").innerHTML = `<tr><th>Plan</th><th>Saved</th><th>Runs</th><th>Calls</th><th>Drive h/wk</th><th>Km/wk</th><th></th></tr>` + d.map(p => { const t = p.totals || {};
      return `<tr><td>${esc(p.name)} ${p.is_active ? '<span class="chip Good">active</span>' : ""}</td><td>${new Date(p.created_at).toLocaleDateString()}</td><td class="n">${t.runs ?? ""}</td><td class="n">${t.calls ?? ""}</td><td class="n">${h(t.drive_sec)}</td><td class="n">${t.dist_m ? Math.round(t.dist_m / 1000) : ""}</td>
      <td><button data-act="open" data-id="${p.id}">Open on map</button> <button class="sec" data-act="csv" data-id="${p.id}">Routes CSV</button> <button class="sec" data-act="moved" data-id="${p.id}">Moved calls CSV</button> ${p.is_active ? "" : `<button class="sec" data-act="activate" data-id="${p.id}">Make active</button>`} ${role === "admin" ? `<button class="sec" data-act="del" data-id="${p.id}">Delete</button>` : ""}</td></tr>`; }).join("");
  }
  async function planRows(planId) {
    const runs = must(await sb.from("runs").select("id,code,day").eq("plan_id", planId));
    const rows = [];
    for (const part of chunk(runs.map(r => r.id), 50)) {
      let from = 0; for (;;) { const d = must(await sb.from("run_stops").select("run_id,seq,calls(orig_route,orig_seq,orig_day,customer_no,loc_no,name,raw_address,freq,service_days,notes)").in("run_id", part).order("run_id").order("seq").range(from, from + 999)); rows.push(...d); if (d.length < 1000) break; from += 1000; }
    }
    const R = Object.fromEntries(runs.map(r => [r.id, r]));
    return rows.map(x => ({ run: R[x.run_id], seq: x.seq, c: x.calls })).sort((a, b) => a.run.day - b.run.day || a.run.code.localeCompare(b.run.code) || a.seq - b.seq);
  }
  async function planAction(act, id) {
    if (act === "activate") { must(await sb.from("plans").update({ is_active: false }).eq("is_active", true)); must(await sb.from("plans").update({ is_active: true }).eq("id", id)); return loadPlans(); }
    if (act === "del") { if (!confirm("Delete this saved plan? This can't be undone.")) return; must(await sb.from("plans").delete().eq("id", id)); return loadPlans(); }
    if (act === "open") return openPlan(id);
    const rows = await planRows(id), DN = APP.DN, DIX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    const early = r => { const od = DIX[r.c.orig_day] != null ? DIX[r.c.orig_day] : parseInt(r.c.orig_route, 10) % 7, nd = r.run.day % 7; return nd - od >= 3 ? `First week: also service on ${DN[od]} (old ${r.c.orig_route} seq ${r.c.orig_seq})` : ""; };
    if (act === "csv") APP.download("plan_routes.csv", APP.csv([["New route", "New seq", "Day", "Old route", "Old seq", "Moved", "Customer", "Loc No", "Name", "Address", "Service days (old)", "Freq", "Notes", "FIRST WEEK"],
      ...rows.map(r => [r.run.code, r.seq, DN[r.run.day % 7], r.c.orig_route, r.c.orig_seq, r.c.orig_route !== r.run.code ? "YES" : "", r.c.customer_no, r.c.loc_no, r.c.name, r.c.raw_address, (r.c.service_days || []).join(" "), r.c.freq, r.c.notes, early(r)])]));
    if (act === "moved") APP.download("plan_moved_calls.csv", APP.csv([["Customer", "Loc No", "Name", "Address", "Take off route", "Old seq", "Add to route", "New seq", "New day", "FIRST WEEK"],
      ...rows.filter(r => r.c.orig_route !== r.run.code).sort((a, b) => a.c.orig_route.localeCompare(b.c.orig_route) || a.c.orig_seq - b.c.orig_seq).map(r => [r.c.customer_no, r.c.loc_no, r.c.name, r.c.raw_address, r.c.orig_route, r.c.orig_seq, r.run.code, r.seq, DN[r.run.day % 7], early(r)])]));
  }

  async function openPlan(id) {
    const btn = document.querySelector(`button[data-act="open"][data-id="${id}"]`); if (btn) { btn.disabled = true; btn.textContent = "Opening…"; }
    try {
      const plan = must(await sb.from("plans").select("id,name,import_id,settings,totals").eq("id", id).single());
      if (importId !== plan.import_id || !APP.STOPS.length || !APP.STOPS.every(s => s._callId)) await loadImport(plan.import_id);
      if (importId !== plan.import_id) throw new Error("couldn't load the upload this plan was built from");
      const runs = must(await sb.from("runs").select("id,code,day,drive_sec,dist_m").eq("plan_id", id));
      const stops = [];
      for (const part of chunk(runs.map(r => r.id), 50)) { let from = 0; for (;;) { const d = must(await sb.from("run_stops").select("run_id,seq,call_id").in("run_id", part).order("run_id").order("seq").range(from, from + 999)); stops.push(...d); if (d.length < 1000) break; from += 1000; } }
      const byRun = {}; stops.forEach(x => (byRun[x.run_id] = byRun[x.run_id] || []).push(x));
      const saved = { name: plan.name, P: plan.settings, totals: plan.totals,
        runs: runs.map(r => ({ name: r.code, day: r.day, dur: r.drive_sec, dist: r.dist_m, callIds: (byRun[r.id] || []).sort((a, b) => a.seq - b.seq).map(x => x.call_id) }))
          .sort((a, b) => (a.day % 7) - (b.day % 7) || a.name.localeCompare(b.name)) };
      const missing = APP.openSavedPlan(saved);
      if (missing) alert(missing + " calls in this plan could not be matched to the upload.");
    } catch (e) { alert("Could not open the plan: " + e.message); }
    if (btn) { btn.disabled = false; btn.textContent = "Open on map"; }
  }

  // ---------- users (admin) ----------
  async function loadUsers() {
    const d = must(await sb.from("profiles").select("id,full_name,role,active,created_at").order("created_at"));
    $("#usersTbl").innerHTML = `<tr><th>Name / email</th><th>Role</th><th>On</th><th>Joined</th></tr>` + d.map(u => `<tr><td>${esc(u.full_name)}</td>
      <td><select data-uid="${u.id}" data-f="role" ${u.id === me.id ? "disabled" : ""}>${["admin", "dispatcher", "driver"].map(r => `<option ${r === u.role ? "selected" : ""}>${r}</option>`).join("")}</select></td>
      <td><input type="checkbox" data-uid="${u.id}" data-f="active" ${u.active ? "checked" : ""} ${u.id === me.id ? "disabled" : ""}></td><td>${new Date(u.created_at).toLocaleDateString()}</td></tr>`).join("");
    $("#usersTbl").querySelectorAll("[data-uid]").forEach(el => el.onchange = async () => {
      const v = el.dataset.f === "active" ? el.checked : el.value;
      const { error } = await sb.from("profiles").update({ [el.dataset.f]: v }).eq("id", el.dataset.uid); if (error) { alert(error.message); loadUsers(); } });
  }

  window.Cloud = { sb, geoChanged, saveImport, pushSites, listImports, loadImport };
})();
