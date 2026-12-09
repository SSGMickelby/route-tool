/* Browser-side geocoding + road distances (OpenStreetMap Nominatim/Photon, OSRM). Needs core.js. */
(function (root) {
  const C = root.RouteCore;
  // search area follows the branch picked in the app (Calgary or Edmonton)
  const BG = () => root.BRANCH_GEO || { viewbox: "-115.3,51.85,-112.8,50.35", center: [51.0, -114.0] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  let lastNomi = 0, lastPhoton = 0;
  async function getJSON(url, kind) {
    const gap = kind === "nomi" ? 1100 : 350;
    const last = kind === "nomi" ? lastNomi : lastPhoton;
    const wait = last + gap - Date.now();
    if (wait > 0) await sleep(wait);
    if (kind === "nomi") lastNomi = Date.now(); else lastPhoton = Date.now();
    for (let attempt = 0; attempt < 3; attempt++) {
      try { const r = await fetch(url); if (r.ok) return await r.json(); } catch (e) {}
      await sleep(2000 * (attempt + 1));
    }
    return null;
  }
  const photon = q => getJSON("https://photon.komoot.io/api/?limit=6&lat=" + BG().center[0] + "&lon=" + BG().center[1] + "&bbox=" + BG().viewbox.split(",").map(Number).filter((_, i) => true).join(",").replace(/^(.+?),(.+?),(.+?),(.+)$/, (m, a, b, c, d) => [a, d, c, b].join(",")) + "&q=" + encodeURIComponent(q), "photon");
  const nomi = params => getJSON("https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=ca&addressdetails=1&viewbox=" + BG().viewbox + "&bounded=1&" + params, "nomi");

  const num = s => (String(s || "").match(/^\d+/) || [""])[0];
  const firstWord = s => (String(s || "").toLowerCase().match(/[a-z]{3,}|\d+/) || [""])[0];
  const inArea = (lat, lon) => C.hav(BG().center, [lat, lon]) < 140000;

  function streetSimilar(a, b) {
    const wa = String(a || "").toLowerCase().replace(/\b(street|avenue|road|drive|boulevard|trail|way|place|court|crescent|close|common)\b/g, "").replace(/\s+/g, " ").trim();
    const wb = String(b || "").toLowerCase().replace(/\b(street|avenue|road|drive|boulevard|trail|way|place|court|crescent|close|common)\b/g, "").replace(/\s+/g, " ").trim();
    return wa.split(" ")[0] === wb.split(" ")[0];
  }

  async function lines(name, city) {
    const out = [];
    for (const q of [name + ", " + city + ", Alberta", name + ", Alberta"]) {
      const res = await nomi("polygon_geojson=1&limit=25&q=" + encodeURIComponent(q));
      for (const r of res || []) {
        if (r.category !== "highway" || !r.geojson) continue;
        const g = r.geojson;
        const ls = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
        for (const l of ls) out.push(l.map(p => [p[1], p[0]]));
      }
      if (out.length) break;
    }
    return out;
  }
  async function intersection(a, b, city) {
    const la = await lines(a, city), lb = await lines(b, city);
    if (!la.length || !lb.length) return { ok: false, why: (!la.length ? a : b) + " not found" };
    const best = C.closestPair(la, lb);
    return { ok: best.d < 120, lat: best.p[0], lon: best.p[1], gap: Math.round(best.d) };
  }

  function photonHit(f) {
    const p = f.properties;
    return { lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], postcode: p.postcode || "",
      housenumber: p.housenumber || "", street: p.street || (p.type === "street" ? p.name : ""), city: p.city || p.county || "",
      type: p.type, name: p.name || "" };
  }

  async function geocode(c) {
    const R = { conf: "Failed", how: "", lat: null, lon: null, postcode: "", matched: "" };
    const cap = (r) => {
      if (c.force) { const order = ["Good", "Approx", "Check", "Failed"]; const f = { low: "Check", medium: "Approx" }[c.force] || "Good";
        if (order.indexOf(r.conf) < order.indexOf(f)) r.conf = f; }
      if (r.lat != null && !inArea(r.lat, r.lon)) { r.conf = "Check"; r.how += " (outside service area?)"; }
      return r;
    };
    if (c.kind === "street") {
      const full = c.q + ", " + (c.city || root.BRANCH_CITY || "Calgary") + ", Alberta";
      const ph = await photon(full);
      for (const f of (ph && ph.features) || []) {
        const h = photonHit(f);
        if (num(h.housenumber) === c.number && streetSimilar(h.street, c.street) && inArea(h.lat, h.lon))
          return cap(Object.assign(R, h, { conf: "Good", how: "house number match", matched: h.housenumber + " " + h.street + ", " + h.city }));
      }
      const nr = await nomi("q=" + encodeURIComponent(full) + "&limit=5");
      for (const r of nr || []) {
        const a = r.address || {};
        if (num(a.house_number) === c.number && streetSimilar(a.road, c.street))
          return cap(Object.assign(R, { lat: +r.lat, lon: +r.lon, postcode: a.postcode || "", conf: "Good", how: "house number match", matched: r.display_name }));
      }
      const g = C.gridCross(c);
      if (g) {
        const x = await intersection(g[0], g[1], "Calgary");
        if (x.ok) return cap(Object.assign(R, { lat: x.lat, lon: x.lon, conf: "Approx", how: "block location from Calgary grid (" + g.join(" & ") + ")" }));
      }
      for (const q of [c.street + ", " + (c.city || root.BRANCH_CITY || "Calgary") + ", Alberta", c.street + ", Alberta"]) {
        const ps = await photon(q);
        for (const f of (ps && ps.features) || []) {
          const h = photonHit(f);
          if ((h.type === "street" || h.street) && streetSimilar(h.name || h.street, c.street) && inArea(h.lat, h.lon))
            return cap(Object.assign(R, h, { conf: c.ruralNamed ? "Approx" : "Check", how: "street found, house number not on map", matched: (h.name || h.street) + ", " + h.city }));
        }
      }
      return cap(R);
    }
    if (c.kind === "x") {
      const x = await intersection(c.roads[0], c.roads[1], c.city || root.BRANCH_CITY || "Calgary");
      if (x.ok) return cap(Object.assign(R, { lat: x.lat, lon: x.lon, conf: c.rural ? "Approx" : "Good", how: (c.rural ? "rural road corner " : "intersection ") + c.roads.join(" & ") }));
      const ps = await photon(c.roads[0] + ", " + c.city + ", Alberta");
      const f = ps && ps.features && ps.features[0];
      if (f) { const h = photonHit(f); return cap(Object.assign(R, h, { conf: "Check", how: "only found " + c.roads[0] + " (" + (x.why || "roads " + x.gap + " m apart") + ")", matched: h.name + ", " + h.city })); }
      return cap(Object.assign(R, { how: x.why || "intersection not found" }));
    }
    // place / landmark
    for (const q of [c.q, c.fallback].filter(Boolean)) {
      const ps = await photon(q);
      const f = ps && ps.features && ps.features.find(f => inArea(f.geometry.coordinates[1], f.geometry.coordinates[0]));
      if (f) { const h = photonHit(f); return cap(Object.assign(R, h, { conf: "Approx", how: "landmark search: " + q, matched: [h.name, h.street, h.city].filter(Boolean).join(", ") })); }
    }
    return cap(Object.assign(R, { how: "landmark not found" }));
  }

  /* OSRM table: returns {dur, dist} matrices (seconds, metres) for [[lat,lon],...] */
  async function osrmTable(pts) {
    const coords = pts.map(p => p[1].toFixed(5) + "," + p[0].toFixed(5)).join(";");
    const url = "https://router.project-osrm.org/table/v1/driving/" + coords + "?annotations=duration,distance";
    for (let i = 0; i < 4; i++) {
      try { const r = await fetch(url); if (r.ok) { const j = await r.json(); if (j.code === "Ok") return { dur: j.durations, dist: j.distances }; } } catch (e) {}
      await sleep(1500 * (i + 1));
    }
    return null;
  }

  root.RouteGeo = { geocode, intersection, osrmTable, photon, nomi };
})(window);
