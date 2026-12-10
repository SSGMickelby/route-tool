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
  const key = g => g ? [g.lat, g.lon, g.conf, g.gq || ""].join("|") : ""; // gq = date Google last looked at the address; saved even when the pin did not change
  const chunk = (a, n) => { const out = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; };
  const must = r => { if (r.error) throw new Error(r.error.message); return r.data; };

  // ---------- auth ----------
  const LOGIN_DOMAIN = "routes.supersave.ca"; // hidden internal emails for username-only accounts; no mail is sent there
  const loginEmail = v => { v = v.trim(); return v.includes("@") ? v : v.toLowerCase() + "@" + LOGIN_DOMAIN; };
  $("#lgIn").onclick = async () => { const u = $("#lgEmail").value.trim(); if (!u) return msg("Type your username.");
    msg("Signing in…"); const { error } = await sb.auth.signInWithPassword({ email: loginEmail(u), password: $("#lgPass").value });
    if (error) msg(/invalid/i.test(error.message) ? "Wrong username or password." : error.message); };
  $("#lgPass").addEventListener("keydown", e => { if (e.key === "Enter") $("#lgIn").click(); });
  $("#lgReset").onclick = async e => { e.preventDefault(); const email = $("#lgEmail").value.trim();
    if (!email || !email.includes("@")) return msg("Ask the office (your admin) to reset your password.");
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname }); msg(error ? error.message : "Check your email for a reset link."); };
  const pwGood = p => p.length >= 12 && /[A-Za-z]/.test(p) && /[0-9]/.test(p);
  function forcePwChange() {
    return new Promise(done => {
      $("#pwChange").style.display = "flex"; $("#pwNew1").value = $("#pwNew2").value = ""; $("#pwMsg").textContent = "";
      $("#pwSave").onclick = async () => {
        const a = $("#pwNew1").value, b = $("#pwNew2").value, m = t => $("#pwMsg").textContent = t;
        if (!pwGood(a)) return m("Use at least 12 characters, with letters and numbers.");
        if (a !== b) return m("The two passwords don't match.");
        m("Saving…"); $("#pwSave").disabled = true;
        const { error } = await sb.auth.updateUser({ password: a });
        if (error) { $("#pwSave").disabled = false; return m(/different|same/i.test(error.message) ? "Pick a password different from the starting one." : error.message); }
        await sb.rpc("password_changed"); $("#pwSave").disabled = false;
        $("#pwChange").style.display = "none"; done();
      };
    });
  }
  $("#signOut").onclick = () => sb.auth.signOut();
  // supabase-js can hang if the auth callback awaits other Supabase calls, so do the work just after it returns
  sb.auth.onAuthStateChange((ev, session) => { setTimeout(() => onAuth(ev, session), 0); });
  async function onAuth(ev, session) {
    if (ev === "PASSWORD_RECOVERY") { const p = prompt("Set your password (at least 12 characters):"); if (p) { const { error } = await sb.auth.updateUser({ password: p }); alert(error ? error.message : "Password changed."); } }
    if (!session) { me = null; document.body.classList.remove("driver"); $("#login").style.display = "flex"; $("#signOut").style.display = "none"; $("#who").textContent = ""; return; }
    if (me && me.id === session.user.id) return;
    me = session.user; msg("Signed in. Loading…");
    if (INVITED && !sessionStorage.getItem("pwSet")) { let p = ""; while (p !== null && p.length < 12) p = prompt("Welcome! Choose a password (at least 12 characters):");
      if (p) { const { error } = await sb.auth.updateUser({ password: p }); alert(error ? error.message : "Password set. Use it with your email to sign in next time."); sessionStorage.setItem("pwSet", "1"); } }
    await start();
  }

  async function start() {
    const prof = (await sb.from("profiles").select("full_name, role, active, must_change_password, divisions, branches").eq("id", me.id).maybeSingle()).data;
    if (!prof || !prof.active) { msg("Your account is turned off. Ask the office."); $("#login").style.display = "flex"; return; }
    if (prof.must_change_password) { $("#login").style.display = "none"; await forcePwChange(); }
    if (prof.role === "driver") { role = "driver"; return startDriver(prof); }
    role = prof.role; $("#login").style.display = "none"; $("#signOut").style.display = "";
    $("#who").textContent = (prof.full_name || me.email) + " · " + role; $("#usersTab").style.display = role === "admin" ? "" : "none";
    await whenApp(); APP.setAllowed(role === "admin" ? null : prof.divisions); APP.setBranchAllowed(role === "admin" ? null : prof.branches); await pullSites(); listImports().catch(() => {});
  }
  const whenApp = () => window.APP ? Promise.resolve() : new Promise(r => document.addEventListener("app-ready", r, { once: true }));

  // ---------- shared address pins ----------
  async function pullSites() {
    let from = 0; const all = [];
    for (;;) { const d = must(await sb.from("sites").select("id,raw_address,clean_address,lat,lon,confidence,located_by,postal_code,google_checked_at").range(from, from + 999)); all.push(...d); if (d.length < 1000) break; from += 1000; }
    const G = APP.GEO;
    for (const r of all) { siteIds[r.raw_address] = r.id;
      if (r.lat != null) G[r.raw_address] = Object.assign(G[r.raw_address] || {}, { lat: r.lat, lon: r.lon, conf: r.confidence, how: (G[r.raw_address] || {}).how || r.located_by, suggest: r.clean_address || (G[r.raw_address] || {}).suggest, postcode: r.postal_code || (G[r.raw_address] || {}).postcode, gq: r.google_checked_at ? String(r.google_checked_at).slice(0, 10) : (G[r.raw_address] || {}).gq });
      synced[r.raw_address] = key(G[r.raw_address]); }
    try { localStorage.setItem("ssGeoV1", JSON.stringify(G)); } catch (e) {}
    if (APP.inheritFixes) APP.inheritFixes(); APP.renderAddr(); APP.drawAddr();
  }
  function geoChanged() { clearTimeout(syncTimer); syncTimer = setTimeout(pushSites, 1500); }
  async function pushSites(onlyRaw) {
    if (!me) return; const G = APP.GEO; const raws = onlyRaw || [...new Set(APP.STOPS.map(s => s.address))];
    const rows = raws.filter(r => G[r] && G[r].lat != null && synced[r] !== key(G[r]) || !siteIds[r]).map(r => { const g = G[r] || {};
      return { raw_address: r, clean_address: g.suggest || null, lat: g.lat ?? null, lon: g.lon ?? null, confidence: g.conf || null, located_by: (g.how || g.source || (g.conf === "Manual" ? "manual" : "")).slice(0, 200), google_checked_at: g.gq || null, postal_code: g.postcode || null, updated_by: me.id, updated_at: new Date().toISOString() }; });
    for (const part of chunk(rows, 500)) {
      const d = must(await sb.from("sites").upsert(part, { onConflict: "raw_address" }).select("id,raw_address"));
      d.forEach(x => { siteIds[x.raw_address] = x.id; synced[x.raw_address] = key(G[x.raw_address]); });
    }
  }

  // ---------- imports ----------
  async function saveImport(files) {
    if (!me) return; const S = APP.STOPS;
    await pushSites();
    const imp = must(await sb.from("imports").insert({ division: APP.DIV || "toilet", branch: APP.BRANCH, label: new Date().toLocaleString(), file_names: [...files].map(f => f.name), call_count: S.length, created_by: me.id }).select("id").single());
    importId = imp.id; callIds = {};
    const rows = S.map(s => ({ import_id: importId, site_id: siteIds[s.address] || null, orig_route: s.route, orig_seq: +s.seq || null, orig_day: s.route_day, customer_no: s.customer, loc_no: s.loc_no, name: s.name, description: s.description, raw_address: s.address, freq: s.freq, service_days: s.days, notes: s.notes, toilet_type: s.toilet_type, serial: s.serial, next_service: s.next_service, postal: s.postal || null, owns: s.owns || null, freq_days: s.freq_days || null, start_date: s.start || null, bin_type: s.bin_type || null, bin_size: s.bin_size || null, price_code: s.price_code || null, file_name: s.file || null }));
    let k = 0;
    for (const part of chunk(rows, 500)) { const d = must(await sb.from("calls").insert(part).select("id")); d.forEach(x => { S[k]._callId = x.id; callIds[S[k++].id] = x.id; }); }
    listImports().catch(() => {});
  }

  // ---------- earlier uploads ----------
  async function listImports() {
    const box = document.getElementById("recentUploads"); if (!box) return;
    const d = must(await sb.from("imports").select("id,label,call_count,file_names,created_at").eq("division", APP.DIV || "toilet").eq("branch", APP.BRANCH).order("id", { ascending: false }).limit(8));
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
        bin_type: r.bin_type || "", bin_size: r.bin_size != null ? +r.bin_size : null, price_code: r.price_code || "",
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
    if (e.target.closest && e.target.closest('[data-s="plans"]')) loadPlans();
    if (e.target.closest && e.target.closest('[data-s="users"]')) loadUsers();
    if (e.target.closest && e.target.closest('[data-s="dispatch"]')) { DP.fitted = ""; setTimeout(dpRun, 60); }
    if (e.target.closest && e.target.closest('[data-s="assign"]')) loadAssign().catch(er => { $("#asMsg").textContent = er.message; });
  });
  async function savePlan() {
    const R = APP.RESULT, out = t => $("#planMsg").textContent = t;
    if (!R) return out("Build routes first."); if (!importId) return out("This import wasn't saved; reload the route files while signed in.");
    out("Saving…");
    try {
      const sum = (a, k) => a.reduce((s, x) => s + (x[k] || 0), 0);
      const totals = { runs: R.runs.length, calls: sum(R.runs, "calls"), drive_sec: sum(R.runs, "dur"), dist_m: sum(R.runs, "dist"), current: { runs: R.current.length, drive_sec: sum(R.current, "dur"), dist_m: sum(R.current, "dist") }, approx_times: !!R.approx };
      const settings = Object.assign({}, R.P); delete settings.coords;
      const makeActive = $("#planActive").checked && (APP.DIV || "toilet") === "toilet"; // drivers only get toilet plans for now
      if (makeActive) must(await sb.from("plans").update({ live: false }).eq("live", true).eq("division", "toilet").eq("branch", APP.BRANCH));
      const plan = must(await sb.from("plans").insert({ division: APP.DIV || "toilet", branch: APP.BRANCH, import_id: importId, name: $("#planName").value.trim() || "Plan " + new Date().toLocaleDateString(), settings, totals, live: makeActive, created_by: me.id }).select("id").single());
      const runs = must(await sb.from("runs").insert(R.runs.map(r => ({ plan_id: plan.id, code: r.name, day: r.day || 7, drive_sec: Math.round(r.dur), dist_m: Math.round(r.dist) }))).select("id,code"));
      const rid = Object.fromEntries(runs.map(r => [r.code, r.id]));
      const stops = R.runs.flatMap(r => r.stops.map((id, k) => ({ run_id: rid[r.name], seq: (k + 1) * 10, call_id: callIds[id] })));
      if (stops.some(x => !x.call_id)) throw new Error("some calls were not saved with this import");
      for (const part of chunk(stops, 1000)) must(await sb.from("run_stops").insert(part));
      out("Saved."); 
    } catch (err) { out("Could not save: " + err.message); }
  }
  async function loadPlans() {
    const d = must(await sb.from("plans").select("id,name,live,totals,created_at").eq("division", APP.DIV || "toilet").eq("branch", APP.BRANCH).order("created_at", { ascending: false }));
    const h = s => s ? (s / 3600).toFixed(1) : "";
    $("#plansTbl").innerHTML = `<tr><th>Plan</th><th>Saved</th><th>Runs</th><th>Calls</th><th>Drive h/wk</th><th>Km/wk</th><th></th></tr>` + d.map(p => { const t = p.totals || {};
      return `<tr><td>${esc(p.name)} ${p.live ? '<span class="chip Good">active</span>' : ""}</td><td>${new Date(p.created_at).toLocaleDateString()}</td><td class="n">${t.runs ?? ""}</td><td class="n">${t.calls ?? ""}</td><td class="n">${h(t.drive_sec)}</td><td class="n">${t.dist_m ? Math.round(t.dist_m / 1000) : ""}</td>
      <td><button data-act="open" data-id="${p.id}">Open on map</button> <button class="sec" data-act="csv" data-id="${p.id}">Routes CSV</button> <button class="sec" data-act="moved" data-id="${p.id}">Moved calls CSV</button> ${p.live ? "" : `<button class="sec" data-act="activate" data-id="${p.id}">Make active</button>`} ${role === "admin" ? `<button class="sec" data-act="del" data-id="${p.id}">Delete</button>` : ""}</td></tr>`; }).join("");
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
    if (act === "activate") { must(await sb.from("plans").update({ live: false }).eq("live", true).eq("division", "toilet").eq("branch", APP.BRANCH)); must(await sb.from("plans").update({ live: true }).eq("id", id)); return loadPlans(); }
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
    const d = must(await sb.from("profiles").select("id,full_name,username,role,active,must_change_password,divisions,branches,created_at").order("created_at"));
    USERNAMES = new Set(d.map(u => (u.username || "").toLowerCase()).filter(Boolean)); apPreview();
    $("#usersTbl").innerHTML = `<tr><th>Name</th><th>Username</th><th>Role</th><th>Branch</th><th>Divisions</th><th>On</th><th>Password</th><th>Joined</th></tr>` + d.map(u => `<tr><td>${esc(u.full_name)}</td><td>${u.username ? `<b>${esc(u.username)}</b>` : `<span class="mut">email login</span>`}</td>
      <td><select data-uid="${u.id}" data-f="role" ${u.id === me.id ? "disabled" : ""}>${["admin", "dispatcher", "driver"].map(r => `<option ${r === u.role ? "selected" : ""}>${r}</option>`).join("")}</select></td>
      <td style="font-size:12px;white-space:nowrap">${u.role === "admin" ? `<span class="mut">All</span>` : Object.keys(APP.BRANCHES).map(k => `<label style="margin-right:6px"><input type="checkbox" data-brs="${u.id}" value="${k}" ${!u.branches || u.branches.includes(k) ? "checked" : ""}> ${APP.BRANCHES[k].name}</label>`).join("")}</td>
      <td style="font-size:12px;white-space:nowrap">${u.role === "dispatcher" ? Object.keys(APP.DIVS).map(k => `<label title="${APP.DIVS[k]}" style="margin-right:6px"><input type="checkbox" data-divs="${u.id}" value="${k}" ${!u.divisions || u.divisions.includes(k) ? "checked" : ""}> ${APP.DIVS[k].replace(" Routing", "")}</label>`).join("") : `<span class="mut">${u.role === "admin" ? "All" : "Own runs"}</span>`}</td>
      <td><input type="checkbox" data-uid="${u.id}" data-f="active" ${u.active ? "checked" : ""} ${u.id === me.id ? "disabled" : ""}></td>
      <td>${u.must_change_password ? `<span class="mut" style="font-size:12px">not changed yet</span> ` : ""}${u.id === me.id ? "" : `<button class="sec" data-reset="${u.id}" data-name="${esc(u.full_name)}">Reset</button>`}</td>
      <td>${new Date(u.created_at).toLocaleDateString()}</td></tr>`).join("");
    $("#usersTbl").querySelectorAll("[data-f]").forEach(el => el.onchange = async () => {
      const v = el.dataset.f === "active" ? el.checked : el.value;
      const { error } = await sb.from("profiles").update({ [el.dataset.f]: v }).eq("id", el.dataset.uid); if (error) { alert(error.message); loadUsers(); } });
    $("#usersTbl").querySelectorAll("[data-brs]").forEach(el => el.onchange = async () => {
      const id = el.dataset.brs, boxes = [...$("#usersTbl").querySelectorAll(`[data-brs="${id}"]`)], on = boxes.filter(b => b.checked).map(b => b.value);
      if (!on.length) { el.checked = true; return alert("Leave at least one branch on. To block someone, untick On instead."); }
      const { error } = await sb.from("profiles").update({ branches: on.length === boxes.length ? null : on }).eq("id", id); if (error) { alert(error.message); loadUsers(); } });
    $("#usersTbl").querySelectorAll("[data-divs]").forEach(el => el.onchange = async () => {
      const id = el.dataset.divs, boxes = [...$("#usersTbl").querySelectorAll(`[data-divs="${id}"]`)], on = boxes.filter(b => b.checked).map(b => b.value);
      if (!on.length) { el.checked = true; return alert("Leave at least one division on. To block someone, untick On instead."); }
      const { error } = await sb.from("profiles").update({ divisions: on.length === boxes.length ? null : on }).eq("id", id); if (error) { alert(error.message); loadUsers(); } });
    $("#usersTbl").querySelectorAll("[data-reset]").forEach(b => b.onclick = async () => {
      const p = prompt("New starting password for " + b.dataset.name + " (12+ characters, letters and numbers). They will have to change it when they sign in.");
      if (p == null) return; if (!pwGood(p)) return alert("Use at least 12 characters, with letters and numbers.");
      const r = await callAdmin({ action: "reset", user_id: b.dataset.reset, password: p });
      alert(r.error ? "Could not reset: " + r.error : "Done. Give " + b.dataset.name + " the new starting password in person."); loadUsers(); });
  }
  let USERNAMES = new Set();
  async function callAdmin(body) {
    const { data, error } = await sb.functions.invoke("admin-users", { body });
    if (error) { let m = error.message; try { m = (await error.context.json()).error || m; } catch (e) {} return { error: m }; }
    return data || {};
  }
  function parsePeople(text) {
    const used = new Set(USERNAMES), out = [];
    for (let line of text.split(/\n/)) {
      line = line.trim(); if (!line) continue;
      let role = "driver"; const m = line.match(/\s*[-–—]\s*(dispatcher|admin|driver)\s*$/i);
      if (m) { role = m[1].toLowerCase(); line = line.slice(0, m.index).trim(); }
      const name = line.replace(/\s+/g, " "); const parts = name.toLowerCase().normalize("NFD").replace(/[^a-z\s]/g, "").split(" ").filter(Boolean);
      if (!parts.length) continue;
      let base = parts.length > 1 ? parts[0][0] + parts[parts.length - 1] : parts[0]; if (base.length < 3) base = (base + "user").slice(0, 4);
      let u = base, n = 2; while (used.has(u)) u = base + n++; used.add(u);
      out.push({ full_name: name, username: u, role });
    }
    return out;
  }
  function apPreview() {
    const ppl = parsePeople($("#apNames").value);
    $("#apPreview").innerHTML = ppl.length ? `<table class="revtbl"><tr><th>Name</th><th>Username</th><th>Role</th></tr>` + ppl.map(p => `<tr><td>${esc(p.full_name)}</td><td><b>${esc(p.username)}</b></td><td>${p.role}</td></tr>`).join("") + `</table>` : "";
  }
  $("#apNames").addEventListener("input", apPreview);
  $("#apCreate").onclick = async () => {
    const ppl = parsePeople($("#apNames").value), pass = $("#apPass").value, m = t => $("#apMsg").textContent = t;
    if (!ppl.length) return m("Type at least one name.");
    if (!pwGood(pass)) return m("Starting password: at least 12 characters, with letters and numbers.");
    $("#apCreate").disabled = true; m("Creating " + ppl.length + " accounts…");
    const r = await callAdmin({ action: "create", people: ppl, password: pass }); $("#apCreate").disabled = false;
    if (r.error) return m("Could not create: " + r.error);
    const bad = (r.results || []).filter(x => !x.ok), good = (r.results || []).length - bad.length;
    m(good + " created." + (bad.length ? " Not created: " + bad.map(x => x.username + " (" + x.error + ")").join(", ") : ""));
    if (!bad.length) { $("#apNames").value = ""; } $("#apPass").value = ""; loadUsers();
  };

  // ---------- driver assignments (dispatcher) ----------
  const DNAME = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const ymd = d => d.toLocaleDateString("en-CA", { timeZone: "America/Edmonton" });
  const todayYMD = () => ymd(new Date());
  const addDays = (s, n) => { const d = new Date(s + "T12:00:00"); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  const dowOf = s => new Date(s + "T12:00:00").getDay();
  const hm = t => t ? new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
  let AS = null;
  $("#asDate").onchange = () => loadAssign();
  async function loadAssign() {
    if (!$("#asDate").value) $("#asDate").value = todayYMD();
    const date = $("#asDate").value, wd = dowOf(date) || 7; $("#asMsg").textContent = "";
    const plan = (await sb.from("plans").select("id,name").eq("live", true).eq("division", "toilet").eq("branch", APP.BRANCH).maybeSingle()).data;
    if (!plan) { $("#asTbl").innerHTML = `<tr><td style="padding:14px">No active plan yet. Open <b>Saved plans</b> and click <b>Make active</b> on the plan the drivers should run.</td></tr>`; AS = null; return; }
    const runs = must(await sb.from("runs").select("id,code,day").eq("plan_id", plan.id).eq("day", wd).order("code"));
    const people = must(await sb.from("profiles").select("id,full_name,role,active").eq("active", true).order("full_name"));
    const ids = runs.map(r => r.id);
    const asg = ids.length ? must(await sb.from("run_assignments").select("id,run_id,driver_id,started_at,finished_at").eq("service_date", date).in("run_id", ids)) : [];
    const stops = ids.length ? must(await sb.from("run_stops").select("run_id").in("run_id", ids)) : [];
    const ev = asg.length ? must(await sb.from("stop_events").select("assignment_id,call_id,status,created_at").in("assignment_id", asg.map(a => a.id)).order("created_at")) : [];
    const last = {}; ev.forEach(e => { last[e.assignment_id + "|" + e.call_id] = e.status; });
    const doneOf = a => Object.entries(last).filter(([k, v]) => k.startsWith(a.id + "|") && (v === "serviced" || v === "skipped")).length;
    const drivers = people.filter(p => p.role === "driver").concat(people.filter(p => p.role !== "driver"));
    AS = { date, runs, asg };
    $("#asTbl").innerHTML = `<tr><th>Run</th><th>Calls</th><th>Driver</th><th>Progress</th></tr>` + (runs.length ? runs.map(r => {
      const a = asg.find(x => x.run_id === r.id), n = stops.filter(s => s.run_id === r.id).length;
      const prog = !a ? "" : a.finished_at ? `Finished ${hm(a.finished_at)} · ${doneOf(a)} of ${n} done` : a.started_at ? `Started ${hm(a.started_at)} · ${doneOf(a)} of ${n} done` : "Not started";
      return `<tr><td><b>${esc(r.code)}</b></td><td class="n">${n}</td><td><select data-run="${r.id}"><option value="">— nobody —</option>${drivers.map(p => `<option value="${p.id}" ${a && a.driver_id === p.id ? "selected" : ""}>${esc(p.full_name)}${p.role === "driver" ? "" : " (" + p.role + ")"}</option>`).join("")}</select></td><td class="mut">${prog}</td></tr>`;
    }).join("") : `<tr><td colspan="4" style="padding:14px">The active plan (${esc(plan.name)}) has no runs on ${DNAME[dowOf(date)]}.</td></tr>`);
  }
  $("#asSave").onclick = async () => {
    if (!AS) return; const btn = $("#asSave"); btn.disabled = true; $("#asMsg").textContent = "Saving…";
    try {
      const dates = [AS.date].concat($("#asRepeat").checked ? [7, 14, 21].map(n => addDays(AS.date, n)) : []);
      for (const sel of document.querySelectorAll("#asTbl select[data-run]")) {
        const run_id = +sel.dataset.run;
        for (const d of dates) {
          if (sel.value) must(await sb.from("run_assignments").upsert({ run_id, service_date: d, driver_id: sel.value }, { onConflict: "run_id,service_date" }));
          else must(await sb.from("run_assignments").delete().eq("run_id", run_id).eq("service_date", d).is("started_at", null));
        }
      }
      await loadAssign(); $("#asMsg").textContent = "Saved for " + dates.length + (dates.length > 1 ? " days." : " day.");
    } catch (e) { $("#asMsg").textContent = "Couldn't save: " + e.message; }
    btn.disabled = false;
  };


  // ---------- dispatch board (staff): how today's runs are progressing ----------
  const DP_COL = ["#0068b3", "#ce343c", "#1a9850", "#7b3294", "#e08214", "#008b8b", "#b8860b", "#c51b7d", "#4d4d4d", "#2166ac"];
  let DP = { timer: null, open: {}, fitted: "" };
  const mins = ms => { const m = Math.round(ms / 60000); return m < 60 ? m + " min" : Math.floor(m / 60) + " h " + String(m % 60).padStart(2, "0"); };
  async function loadDispatch() {
    if (!$("#dpDate").value) $("#dpDate").value = todayYMD();
    const date = $("#dpDate").value, wd = dowOf(date) || 7, isToday = date === todayYMD();
    const plan = (await sb.from("plans").select("id,name").eq("live", true).eq("division", "toilet").eq("branch", APP.BRANCH).maybeSingle()).data;
    if (!plan) { $("#dpSum").innerHTML = ""; $("#dpCards").innerHTML = `<div class="card">No active plan yet.</div>`; return; }
    const runs = must(await sb.from("runs").select("id,code,day,drive_sec").eq("plan_id", plan.id).eq("day", wd).order("code"));
    const ids = runs.map(r => r.id);
    const asg = ids.length ? must(await sb.from("run_assignments").select("id,run_id,driver_id,started_at,finished_at").eq("service_date", date).in("run_id", ids)) : [];
    const people = must(await sb.from("profiles").select("id,full_name"));
    const nameOf = id => (people.find(p => p.id === id) || {}).full_name || "";
    const stops = ids.length ? must(await sb.from("run_stops").select("run_id,seq,call_id,calls(name,raw_address,sites(lat,lon))").in("run_id", ids).order("seq")) : [];
    const ev = asg.length ? must(await sb.from("stop_events").select("assignment_id,call_id,status,created_at").in("assignment_id", asg.map(a => a.id)).order("created_at")) : [];
    const now = Date.now(), L = window.L, layer = APP.dpLayer; layer.clearLayers(); const pts = [];
    let tToil = 0, tot = 0, tDone = 0, tSkip = 0, onRoad = 0, fin = 0;
    const cards = runs.map((r, ri) => {
      const col = DP_COL[ri % DP_COL.length], a = asg.find(x => x.run_id === r.id);
      // one stop per call; calls at the same site share a stop
      const st = []; const bySite = {};
      stops.filter(x => x.run_id === r.id).forEach(x => { const c = x.calls || {}, si = c.sites || {}, k = (si.lat != null ? si.lat + "," + si.lon : "c" + x.call_id);
        if (!bySite[k]) { bySite[k] = { seq: x.seq, name: c.name, addr: c.raw_address, lat: si.lat, lon: si.lon, calls: [] }; st.push(bySite[k]); } bySite[k].calls.push(x.call_id); });
      const last = {}, at = {}; let lastT = 0;
      if (a) ev.filter(e => e.assignment_id === a.id).forEach(e => { last[e.call_id] = e.status; at[e.call_id] = e.created_at; lastT = Math.max(lastT, +new Date(e.created_at)); });
      st.forEach(x => { const ss = x.calls.map(c => last[c]); x.status = ss.every(v => v === "serviced" || v === "skipped") ? (ss.includes("serviced") ? "serviced" : "skipped") : "pending";
        x.at = x.status !== "pending" ? Math.max(...x.calls.map(c => +new Date(at[c] || 0))) : 0; });
      const n = st.length, done = st.filter(x => x.status === "serviced").length, skip = st.filter(x => x.status === "skipped").length, left = n - done - skip;
      tot += n; tDone += done; tSkip += skip; tToil += st.reduce((k, x) => k + x.calls.length, 0);
      const t0 = a && a.started_at ? +new Date(a.started_at) : 0;
      let badge, info = [];
      if (!a) badge = `<span class="dpst none">No driver</span>`;
      else if (a.finished_at) { fin++; badge = `<span class="dpst fin">Finished ${hm(a.finished_at)}</span>`; if (t0) info.push("Day " + mins(+new Date(a.finished_at) - t0)); }
      else if (t0 || lastT) { onRoad++;
        const quiet = lastT ? now - lastT : now - t0;
        badge = isToday && quiet > 45 * 60000 ? `<span class="dpst warn">No update ${mins(quiet)}</span>` : `<span class="dpst road">On the road</span>`;
        if (t0) info.push("Started " + hm(a.started_at));
        if (lastT) info.push("Last stop " + hm(lastT));
        const did = done + skip, el = now - t0;
        if (t0 && did >= 3 && left > 0 && isToday) { const per = el / did; info.push("Pace " + Math.round(did / (el / 3600000) * 10) / 10 + " stops/h"); info.push("Done about " + new Date(now + per * left).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })); }
        const plannedMs = r.drive_sec ? r.drive_sec * 1000 + st.reduce((k, x) => k + x.calls.length, 0) * 8 * 60000 : 0;
        if (t0 && plannedMs && isToday && left > 0) { const exp = Math.min(n, Math.round(n * el / plannedMs)), diff = did - exp; info.push(diff >= 2 ? `<b style="color:var(--good)">${diff} ahead of plan</b>` : diff <= -3 ? `<b style="color:var(--red)">${-diff} behind plan</b>` : "On plan"); }
      } else badge = `<span class="dpst idle">Not started</span>`;
      // map
      let lastStop = null;
      st.forEach(x => { if (x.lat == null) return; pts.push([x.lat, x.lon]);
        const c = x.status === "serviced" ? "#1a9850" : x.status === "skipped" ? "#ce343c" : "#fff";
        L.circleMarker([x.lat, x.lon], { radius: 6, color: col, weight: 2.5, fillColor: c, fillOpacity: 1 }).bindTooltip(`<b>${esc(r.code)} #${x.seq}</b> ${esc(x.name)}<br>${esc(x.addr)}<br>${x.status === "pending" ? "Not done yet" : x.status + " " + hm(x.at)}`).addTo(layer);
        if (x.status !== "pending" && (!lastStop || x.at > lastStop.at)) lastStop = x; });
      const line = st.filter(x => x.lat != null).map(x => [x.lat, x.lon]); if (line.length > 1) L.polyline(line, { color: col, weight: 2, opacity: .45, dashArray: "4 6" }).addTo(layer);
      if (lastStop && a && !a.finished_at) L.marker([lastStop.lat, lastStop.lon], { zIndexOffset: 1000, icon: L.divIcon({ className: "", html: `<div class="dptruck" style="background:${col}">🚚 ${esc(r.code)}</div>`, iconSize: [70, 22], iconAnchor: [35, 30] }) }).bindTooltip(`${esc(r.code)} · ${esc(nameOf(a.driver_id))}<br>Last stop ${hm(lastStop.at)}`).addTo(layer);
      const pct = v => n ? (v / n * 100).toFixed(1) : 0;
      const list = DP.open[r.id] ? `<div class="dpstops">${st.map(x => `<div><span class="mut">${x.seq}</span><span>${esc(x.name)}${x.calls.length > 1 ? ` <b>(${x.calls.length} toilets)</b>` : ""}<br><span class="mut">${esc(x.addr)}</span></span><span class="s-${x.status}">${x.status === "pending" ? "" : (x.status === "serviced" ? "✓ " : "✕ ") + hm(x.at)}</span></div>`).join("")}</div>` : "";
      return `<div class="dprun" data-dprun="${r.id}" style="--c:${col}"><div class="top"><div><span class="code">${esc(r.code)}</span> <span class="who">${a ? esc(nameOf(a.driver_id)) : ""}</span></div>${badge}</div>
        <div class="bar"><i style="width:${pct(done)}%"></i><u style="width:${pct(skip)}%"></u></div>
        <div class="meta"><span><b>${done}</b> of ${n} stops done</span><span><b>${st.filter(x => x.status === "serviced").reduce((k, x) => k + x.calls.length, 0)}</b> of ${st.reduce((k, x) => k + x.calls.length, 0)} toilets done</span>${skip ? `<span style="color:var(--red)">${skip} skipped</span>` : ""}<span>${left} to go</span>${info.map(x => `<span class="mut">${x}</span>`).join("")}</div>${list}</div>`;
    });
    $("#dpSum").innerHTML = runs.length ? `<div class="dpsum"><div><b>${runs.length}</b><span>runs ${DNAME[dowOf(date)]}</span></div><div><b>${onRoad}</b><span>on the road</span></div><div><b>${fin}</b><span>finished</span></div><div><b>${tot ? Math.round((tDone + tSkip) / tot * 100) : 0}%</b><span>${tDone + tSkip} of ${tot} stops · ${tToil} toilets</span></div></div>` : "";
    $("#dpCards").innerHTML = cards.join("") || `<div class="card">The active plan (${esc(plan.name)}) has no runs on ${DNAME[dowOf(date)]}.</div>`;
    $("#dpCards").querySelectorAll("[data-dprun]").forEach(el => el.onclick = () => { DP.open[el.dataset.dprun] = !DP.open[el.dataset.dprun]; loadDispatch(); });
    $("#dpUpd").textContent = "Updated " + new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
    if (pts.length && DP.fitted !== date) { APP.map.fitBounds(pts, { padding: [30, 30] }); DP.fitted = date; }
  }
  document.addEventListener("branch-changed", () => {
    const st = document.body.dataset.step;
    if (st === "plans") loadPlans(); if (st === "assign") loadAssign().catch(() => {}); if (st === "dispatch") { DP.fitted = ""; dpRun(); }
  });
  const dpOn = () => document.body.dataset.step === "dispatch" && !document.body.classList.contains("home") && !document.hidden;
  const dpRun = () => loadDispatch().catch(e => { $("#dpUpd").textContent = "Couldn't refresh: " + e.message; });
  $("#dpDate").onchange = () => { DP.fitted = ""; dpRun(); };
  $("#dpRefresh").onclick = dpRun;
  setInterval(() => { if (dpOn()) dpRun(); }, 30000);
  document.addEventListener("visibilitychange", () => { if (dpOn()) dpRun(); });

  // ---------- driver screen: only the driver's own assigned runs (enforced by row-level security) ----------
  let D = { prof: null, list: [], cur: null, stops: [], last: {}, map: null, showMap: true };
  // the stop the driver chose to go to (kept per run so it survives switching to Google Maps and back)
  const pickKey = a => "ssPick" + a.id;
  function getPick(a) { try { const v = localStorage.getItem(pickKey(a)); return v ? JSON.parse(v) : null; } catch (e) { return null; } }
  function setPick(a, key) { try { if (key == null) localStorage.removeItem(pickKey(a)); else localStorage.setItem(pickKey(a), JSON.stringify(key)); } catch (e) {} }
  async function startDriver(prof) {
    D.prof = prof; document.body.classList.add("driver"); document.querySelector("header h1").lastChild.textContent = "My runs"; $("#login").style.display = "none"; $("#signOut").style.display = "";
    $("#who").textContent = (prof.full_name || me.email) + " · driver";
    await whenApp().catch(() => {}); await loadDriver();
  }
  async function loadDriver(keep) {
    D.list = must(await sb.from("run_assignments").select("id,run_id,service_date,started_at,finished_at,runs(code,day)").order("service_date"));
    const today = todayYMD();
    if (!keep || !D.list.some(a => a.id === D.cur)) { const t = D.list.find(a => a.service_date === today) || D.list.find(a => a.service_date > today) || D.list[D.list.length - 1]; D.cur = t ? t.id : null; }
    const fmt = s => s === today ? "Today" : s === addDays(today, 1) ? "Tomorrow" : new Date(s + "T12:00:00").toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
    $("#drvTop").innerHTML = D.list.length ? `<div class="dchips">${D.list.map(a => `<button data-a="${a.id}" class="${a.id === D.cur ? "on" : ""}">${fmt(a.service_date)} · ${esc(a.runs ? a.runs.code : "")}</button>`).join("")}</div>` : "";
    $("#drvTop").querySelectorAll("[data-a]").forEach(b => b.onclick = () => { D.cur = +b.dataset.a; D.fitted = false; loadDriver(true); });
    if (!D.cur) { $("#drvBody").innerHTML = `<div class="dstop"><div class="nm">No runs assigned to you</div><p class="mut">When dispatch gives you a run it will show up here.</p><button class="b-skip" style="padding:10px 14px;border-radius:10px;border:0" id="drvRe">Refresh</button></div>`; $("#drvRe").onclick = () => loadDriver(); $("#drvHead").innerHTML = ""; $("#drvMap").style.display = "none"; return; }
    const a = D.list.find(x => x.id === D.cur);
    const rs = must(await sb.from("run_stops").select("seq,call_id,calls(id,customer_no,loc_no,name,description,raw_address,notes,freq,site_id,sites(lat,lon))").eq("run_id", a.run_id).order("seq"));
    const ev = must(await sb.from("stop_events").select("call_id,status,note,created_at").eq("assignment_id", a.id).order("created_at"));
    D.last = {}; ev.forEach(e => { D.last[e.call_id] = e; });
    D.stops = []; rs.forEach(r => { const c = r.calls; if (!c) return; const key = c.site_id || c.raw_address; const p = D.stops[D.stops.length - 1];
      if (p && p.key === key) p.calls.push(c); else D.stops.push({ key, calls: [c], lat: c.sites && c.sites.lat, lon: c.sites && c.sites.lon }); });
    D.stops.forEach(st => { const s = st.calls.map(c => (D.last[c.id] || {}).status); st.state = s.every(x => x === "serviced") ? "done" : s.every(x => x === "serviced" || x === "skipped") ? "skipped" : "todo"; });
    renderDriver(a);
  }
  function navUrl(st) { const c = st.calls[0]; return "https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=" + (st.lat != null ? st.lat + "," + st.lon : encodeURIComponent(c.raw_address || "")); }
  function stopHtml(st, i, isNext) {
    const c = st.calls[0], names = [...new Set(st.calls.map(x => x.name))];
    const notes = [...new Set(st.calls.map(x => [x.description, x.notes].filter(Boolean).join(" · ")).filter(Boolean))];
    const tag = st.state !== "todo" ? ' <span class="chip Good">visited</span>' : "";
    const info = `<div class="nm"><span class="num">${i + 1}</span>${esc(names.join(" / "))}${tag}</div>
      <div class="ad">${esc(c.raw_address)}</div><div class="un">${st.calls.length} unit${st.calls.length > 1 ? "s" : ""}: ${st.calls.map(x => "Loc " + esc(x.loc_no) + (x.freq && x.freq !== "W" ? " (" + esc(x.freq) + ")" : "")).join(", ")} · Cust ${esc(c.customer_no)}</div>
      ${notes.length ? `<div class="nt">${notes.map(esc).join("<br>")}</div>` : ""}`;
    if (isNext && st.state === "todo") // featured stop: details left, big map-pin Navigate button right, Next stop full width below
      return `<div class="dstop next" data-i="${i}"><div class="dgrid"><div class="dinfo">${info}</div>
        <a class="b-navico" href="${navUrl(st)}" target="_blank" rel="noopener" data-go="${i}" aria-label="Navigate with Google Maps">${PIN}<span>Navigate</span></a></div>
        <div class="btns"><button class="b-done" data-done="${i}" style="flex:1 1 100%">Next stop ➜</button></div></div>`;
    return `<div class="dstop ${isNext ? "next" : ""} ${st.state}" data-i="${i}">${info}
      <div class="btns"><a class="b-nav" href="${navUrl(st)}" target="_blank" rel="noopener" data-go="${i}">${isNext || st.state !== "todo" ? "Navigate" : "Navigate here instead"}</a>${st.state === "todo" ? "" : `<button class="b-skip" data-undo="${i}">↩ Bring back</button>`}</div></div>`;
  }
  const PIN = `<svg viewBox="0 0 24 34" width="44" height="62" aria-hidden="true"><path d="M12 0C5.4 0 0 5.3 0 11.9 0 20.6 12 34 12 34s12-13.4 12-22.1C24 5.3 18.6 0 12 0z" fill="#ea4335"/><path d="M12 0C5.4 0 0 5.3 0 11.9c0 2.3.8 4.8 2 7.2L12 6.5V0z" fill="#4285f4"/><path d="M2 19.1C5.3 25.6 12 34 12 34V17.5L2 19.1z" fill="#34a853"/><path d="M22 19.1L12 17.5V34s6.7-8.4 10-14.9z" fill="#fbbc04" opacity=".9"/><circle cx="12" cy="11.9" r="4.6" fill="#fff"/></svg>`;
  function renderDriver(a) {
    const n = D.stops.length, done = D.stops.filter(s => s.state !== "todo").length;
    const pk = getPick(a), pi = pk == null ? -1 : D.stops.findIndex(s => s.key === pk && s.state === "todo");
    const next = pi >= 0 ? pi : D.stops.findIndex(s => s.state === "todo");
    const when = new Date(a.service_date + "T12:00:00").toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
    const units = D.stops.reduce((t, s) => t + s.calls.length, 0);
    let h = `<h2>Run ${esc(a.runs ? a.runs.code : "")}</h2><div class="mut">${when} · ${n} stops · ${units} units</div><div class="bar"><i style="width:${n ? Math.round(done / n * 100) : 0}%"></i></div><div class="mut">${done} of ${n} stops visited${a.started_at ? " · started " + hm(a.started_at) : ""}${a.finished_at ? " · finished " + hm(a.finished_at) : ""}</div>
      <div class="btns" style="display:flex;gap:8px;margin:12px 0">${!a.started_at ? `<button class="act" id="dStart" style="flex:1">Start run</button>` : !a.finished_at && next >= 0 ? `<button class="act" id="dFinish" style="flex:1;background:var(--brand2)">Finish run</button>` : ""}<button class="sec" id="dMapBtn" style="flex:1">${D.showMap ? "Hide map" : "Show map"}</button><button class="sec" id="dRe">Refresh</button></div>`;
    $("#drvHead").innerHTML = h + (D.upd ? `<div class="mut" style="font-size:12px;margin-top:-4px">Updated ${D.upd}</div>` : ""); h = "";
    const ld = D.lastDone != null ? D.stops.findIndex(s => s.key === D.lastDone && s.state !== "todo") : -1;
    if (ld >= 0) h += `<div class="undobar"><span>Stop ${ld + 1} (${esc(D.stops[ld].calls[0].name)}) cleared.</span><button data-undo="${ld}">↩ Undo</button></div>`;
    if (next >= 0) h += `<h3 style="margin:14px 0 8px">${pi >= 0 ? "Your chosen stop" : "Next stop"}</h3>` + stopHtml(D.stops[next], next, true);
    else if (n) h += `<div class="dstop next"><div class="nm">That was the last stop 👍</div><div class="ad">Head back to the yard: 6025 90 Ave SE</div><div class="btns"><a class="b-nav" href="https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=50.9705,-113.96" target="_blank" rel="noopener">Navigate to yard</a>${a.finished_at ? "" : '<button class="b-done" id="dFin2">Finish run</button>'}</div></div>`;
    h += `<p class="mut" style="font-size:13px;margin:10px 2px">Complete each stop in Truck Mentor as usual. This screen is for getting there: tap Navigate, then Next stop when you leave. To go somewhere else first, tap that stop on the map or in the list and choose Navigate here.</p><h3 style="margin:18px 0 8px">All stops</h3>` + D.stops.map((s, i) => i === next ? "" : stopHtml(s, i, false)).join("");
    $("#drvBody").innerHTML = h;
    const B = $("#drvBody");
    if ($("#dStart")) $("#dStart").onclick = () => runState(a, "start");
    if ($("#dFinish")) $("#dFinish").onclick = () => { if (D.stops.some(s => s.state === "todo") && !confirm("Some stops haven't been visited yet. Finish the run anyway?")) return; runState(a, "finish"); };
    if ($("#dFin2")) $("#dFin2").onclick = () => runState(a, "finish");
    $("#dMapBtn").onclick = () => { D.showMap = !D.showMap; renderDriver(a); };
    $("#dRe").onclick = async () => { $("#dRe").textContent = "Refreshing…"; D.upd = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" }); await loadDriver(true); };
    B.querySelectorAll("[data-done]").forEach(b => b.onclick = () => { setPick(a, null); mark(a, D.stops[+b.dataset.done], "serviced"); });
    // tapping Navigate on any unvisited stop (list or map) makes it the current stop; Google Maps still opens
    D.go = i => { const st = D.stops[i]; if (!st || st.state !== "todo") return; setPick(a, st.key); setTimeout(() => { renderDriver(a); window.scrollTo({ top: 0 }); }, 300); };
    B.querySelectorAll("[data-go]").forEach(b => b.addEventListener("click", () => D.go(+b.dataset.go)));
    B.querySelectorAll("[data-undo]").forEach(b => b.onclick = () => mark(a, D.stops[+b.dataset.undo], "arrived", "undo"));
    drawDriverMap(next);
  }
  async function runState(a, act) { try { must(await sb.rpc("driver_run_state", { p_assignment: a.id, p_action: act })); } catch (e) { alert("Couldn't update the run: " + e.message); } loadDriver(true); }
  async function mark(a, st, status, note) {
    try { if (!a.started_at && status === "serviced") must(await sb.rpc("driver_run_state", { p_assignment: a.id, p_action: "start" }));
      must(await sb.from("stop_events").insert(st.calls.map(c => ({ assignment_id: a.id, call_id: c.id, status, note: note || null }))));
      D.lastDone = status === "serviced" ? st.key : null; }
    catch (e) { alert("Couldn't save: " + e.message); }
    await loadDriver(true); window.scrollTo({ top: 0, behavior: "smooth" });
  }
  function drawDriverMap(next) {
    const el = $("#drvMap"); el.style.display = D.showMap ? "block" : "none"; if (!D.showMap || !window.L) return;
    if (!D.map) { D.map = L.map(el); L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(D.map); D.layer = L.layerGroup().addTo(D.map); }
    D.layer.clearLayers(); const pts = [];
    drawRouteLine(next);
    D.stops.forEach((s, i) => { if (s.lat == null) return; pts.push([s.lat, s.lon]);
      const col = s.state === "done" ? "#1f8a4c" : s.state === "skipped" ? "#c27c0e" : i === next ? "#ce343c" : "#004a80";
      L.marker([s.lat, s.lon], { icon: L.divIcon({ className: "", html: `<div style="background:${col};color:#fff;font-weight:800;border:2px solid #fff;border-radius:14px;padding:2px 7px;font-size:13px;box-shadow:0 1px 4px rgba(0,0,0,.4)">${i + 1}</div>`, iconSize: null }) })
        .bindPopup(`<b>${i + 1}. ${esc(s.calls[0].name)}</b><br>${esc(s.calls[0].raw_address)}<br>${s.calls.length} unit${s.calls.length > 1 ? "s" : ""}${s.state !== "todo" ? " · visited" : ""}<br><a class="b-nav" style="display:inline-block;margin-top:8px;padding:8px 12px;border-radius:10px;color:#fff;text-decoration:none" href="${navUrl(s)}" target="_blank" rel="noopener" data-go="${i}">${i === next || s.state !== "todo" ? "Navigate" : "Navigate here"}</a>`).addTo(D.layer); });
    if (!D.mapClick) { D.mapClick = true; D.map.on("popupopen", e => { const pe = e.popup.getElement(); pe && pe.querySelectorAll("[data-go]").forEach(g => g.addEventListener("click", () => D.go && D.go(+g.dataset.go))); }); }
    setTimeout(() => { D.map.invalidateSize(); if (pts.length && !D.fitted) { D.map.fitBounds(pts, { padding: [30, 30] }); D.fitted = true; } }, 60);
  }

  // the day's route in stop order: road path from the yard through every stop and back (free OSRM routing; straight lines if it fails)
  const YARD_LL = [50.9705, -113.96];
  function drawRouteLine(next) {
    if (!D.rlayer) D.rlayer = L.layerGroup().addTo(D.map);
    const wp = [YARD_LL, ...D.stops.map(s => s.lat == null ? null : [s.lat, s.lon]), YARD_LL];
    const key = wp.map(p => p ? p.join() : "x").join(";");
    const paint = legs => {
      D.rlayer.clearLayers();
      L.marker(YARD_LL, { icon: L.divIcon({ className: "", html: '<div style="background:#ce343c;color:#fff;font-weight:800;border:2px solid #fff;border-radius:6px;padding:2px 6px;font-size:12px;box-shadow:0 1px 4px rgba(0,0,0,.4)">YARD</div>', iconSize: null }) }).addTo(D.rlayer);
      legs.forEach((ln, k) => { if (!ln || ln.length < 2) return; // leg k ends at stop k (last leg ends at the yard)
        const st = D.stops[k], done = st && st.state !== "todo", isNext = k === next;
        const style = done ? { color: "#8a94a3", weight: 4, opacity: .7, dashArray: "6 8" } : isNext ? { color: "#ce343c", weight: 7, opacity: .95 } : !st ? { color: "#0068b3", weight: 4, opacity: .6, dashArray: "4 6" } : { color: "#0068b3", weight: 5, opacity: .85 };
        L.polyline(ln, Object.assign({ interactive: false }, style)).addTo(D.rlayer); });
    };
    const straight = () => { const legs = []; let prev = wp[0]; for (let k = 1; k < wp.length; k++) { if (!wp[k]) { legs.push(null); continue; } legs.push([prev, wp[k]]); prev = wp[k]; } return legs; };
    if (D.route && D.route.key === key) return paint(D.route.legs);
    paint(straight());
    const real = wp.filter(Boolean);
    fetch("https://router.project-osrm.org/route/v1/driving/" + real.map(p => p[1].toFixed(5) + "," + p[0].toFixed(5)).join(";") + "?overview=full&geometries=geojson")
      .then(r => r.json()).then(j => {
        if (j.code !== "Ok") return;
        const line = j.routes[0].geometry.coordinates.map(c => [c[1], c[0]]), snap = j.waypoints.map(w => [w.location[1], w.location[0]]);
        const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2; let from = 0; const cut = [0];
        for (let w = 1; w < snap.length; w++) { let best = from, bd = Infinity; for (let i = from; i < line.length; i++) { const d = d2(line[i], snap[w]); if (d < bd) { bd = d; best = i; } if (bd < 1e-10) break; } cut.push(best); from = best; }
        const realLegs = []; for (let w = 1; w < cut.length; w++) realLegs.push(line.slice(cut[w - 1], cut[w] + 1));
        const legs = []; let r = 0; for (let k = 1; k < wp.length; k++) legs.push(wp[k] ? realLegs[r++] : null);
        D.route = { key, legs }; if (D.showMap) paint(legs);
      }).catch(() => {});
  }

  window.Cloud = { sb, geoChanged, saveImport, pushSites, listImports, loadImport, loadPlans };
})();
