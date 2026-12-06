/* City of Calgary open data lookups (Parcel Address 9zvu-p8uz, Street Names hjbp-5p9j). Browser only. */
(function (root) {
  const TYPE = { Street: "ST", Avenue: "AV", Road: "RD", Drive: "DR", Boulevard: "BV", Trail: "TR", Way: "WY", Crescent: "CR",
    Place: "PL", Court: "CO", Close: "CL", Common: "CM", Green: "GR", Gate: "GA", Heights: "HT", Hill: "HL", Link: "LI",
    Mews: "ME", Park: "PA", Parade: "PR", Point: "PT", Rise: "RI", Square: "SQ", Terrace: "TC", View: "VW", Bay: "BA",
    Circle: "CI", Lane: "LN", Manor: "MR", Ridge: "RG", Glen: "GV", Cove: "CV", Pathway: "PY" };
  const API = "https://data.calgary.ca/resource/";
  const get = (id, where, extra) => fetch(API + id + ".json?$limit=" + ((extra && extra.limit) || 50) + (extra && extra.select ? "&$select=" + extra.select : "") + "&$where=" + encodeURIComponent(where)).then(r => r.ok ? r.json() : []).catch(() => []);
  const esc = s => s.replace(/'/g, "''");
  function lev(a, b) {
    const m = a.length, n = b.length, d = Array.from({ length: m + 1 }, (_, i) => [i]);
    for (let j = 1; j <= n; j++) d[0][j] = j;
    for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[m][n];
  }
  function split(street) {
    const w = street.split(" ");
    let quad = null, type = null;
    if (/^(NE|NW|SE|SW)$/.test(w[w.length - 1])) quad = w.pop();
    if (w.length > 1 && TYPE[w[w.length - 1]]) type = TYPE[w.pop()];
    else if (w.length > 1 && /^(East|West)$/.test(w[w.length - 1])) w.pop();
    return { name: w.join(" ").toUpperCase().replace(/^MOUNT /, "MT "), type, quad };
  }
  async function findStreet(p) {
    const qd = p.quad ? " AND street_quad='" + p.quad + "'" : "";
    let rows = await get("hjbp-5p9j", "street_name='" + esc(p.name) + "'" + qd);
    let how = "exact";
    if (!rows.length) {
      rows = await get("hjbp-5p9j", "street_name like '" + esc(p.name.slice(0, 3)) + "%'" + qd, { limit: 400 });
      const flat = s => s.replace(/\s+/g, "");
      rows.forEach(r => { r._d = Math.min(lev(flat(r.street_name), flat(p.name)), lev(r.street_name, p.name)); });
      rows = rows.filter(r => r._d <= Math.max(1, Math.floor(p.name.length / 4))).sort((a, b) => a._d - b._d);
      how = "spelling corrected";
    }
    if (!rows.length) return null;
    const best = rows.filter(r => !p.type || r.street_type === p.type);
    const pick = (best.length ? best : rows).sort((a, b) => (a._d || 0) - (b._d || 0) || (+b.address_count) - (+a.address_count))[0];
    return { name: pick.street_name, type: pick.street_type, quad: pick.street_quad, how: how + (best.length ? "" : ", street type differs") };
  }
  async function parcel(number, street) {
    const p = split(street);
    if (!p.name) return null;
    const s = await findStreet(p);
    if (!s) return null;
    const n = parseInt(number, 10);
    const rows = await get("9zvu-p8uz", "street_name='" + esc(s.name) + "' AND street_type='" + s.type + "' AND street_quad='" + s.quad +
      "' AND house_number::number between " + Math.max(0, n - 800) + " and " + (n + 800), { limit: 1000, select: "house_number,house_alpha,address,latitude,longitude" });
    if (!rows.length) return { street: s, found: false };
    rows.forEach(r => { r._n = parseInt(r.house_number, 10); r._d = Math.abs(r._n - n) + ((r._n % 2) !== (n % 2) ? 0.5 : 0); });
    rows.sort((a, b) => a._d - b._d);
    const r = rows[0];
    return { street: s, found: true, exact: r._n === n, address: r.address, lat: +r.latitude, lon: +r.longitude, nearestNo: r._n };
  }
  root.CalgaryData = { parcel, findStreet, split };
})(window);
