/* Super Save route tool core: parse trr111 reports, clean addresses, geocode, optimize.
   Works in a browser (window.RouteCore) and in Node (module.exports). */
(function (root) {
  const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const FIELDS = ["route", "seq", "customer", "loc_no", "name", "description", "address", "postal",
    "owns", "serial", "toilet_type", "freq", "freq_days", "start", "next_service"];
  const P_FIELDS = ["route", "seq", "customer", "loc_no", "name", "description", "address", "serial", "freq", "freq_days", "start", "next_service"];
  // front end bins (dir111): bin type (Std / Crd), bin size in yards and a price code in place of a toilet type
  const FE_FIELDS = ["route", "seq", "customer", "loc_no", "name", "description", "address", "postal",
    "owns", "serial", "bin_type", "bin_size", "freq", "freq_days", "price_code", "start", "next_service"];
  const YARD = { label: "Yard - 6025 90 Ave SE", lat: 50.9705, lon: -113.9600 }; // refined by geocoder

  /* ---------------- parsing ---------------- */
  function parseReport(text, fileName) {
    const lines = text.replace(/\r/g, "").split("\n");
    let spans = null, addrCol = 0, cur = null, fields = FIELDS;
    const stops = [];
    for (const ln of lines) {
      if (/^-{4,6} -{4} -{6,}/.test(ln)) {
        spans = []; const re = /-+/g; let m;
        while ((m = re.exec(ln))) spans.push([m.index, m.index + m[0].length]);
        addrCol = spans[6][0];
        // toilets (trr111) have 15 data columns; propane (psr401) has 12: no postal, owns or toilet type; front end (dir111) has 17
        const nCols = spans.length - 7;
        fields = nCols === P_FIELDS.length ? P_FIELDS : nCols === FE_FIELDS.length ? FE_FIELDS : FIELDS;
        continue;
      }
      if (!spans) continue;
      if (/^\d[A-Z]{2}[A-Z0-9]\s/.test(ln)) {
        const rec = {};
        fields.forEach((k, i) => { rec[k] = (ln.slice(spans[i][0], spans[i][1]) || "").trim(); });
        if (fields === P_FIELDS) { rec.postal = rec.postal || ""; rec.toilet_type = ""; rec.owns = ""; rec.division = "propane"; }
        if (fields === FE_FIELDS) { rec.toilet_type = ""; rec.bin_size = parseFloat(rec.bin_size) || null; rec.division = "frontend"; }
        rec.days = [];
        const d0 = spans.length - 7;
        for (let d = 0; d < 7; d++) {
          const c = ln.charAt(spans[d0 + d][0]);
          if (c.toLowerCase() === "x") rec.days.push(DAY_NAMES[d]);
        }
        rec.seq = parseInt(rec.seq, 10);
        rec.notes = [];
        rec.file = fileName || "";
        rec.route_day = DAY_NAMES[parseInt(rec.route[0], 10) % 7];
        rec.area = rec.route.slice(1);
        stops.push(rec); cur = rec;
      } else if (cur && ln.trim() && ln.slice(0, addrCol).trim() === "") {
        cur.notes.push(ln.trim().replace(/\s{2,}/g, "  "));
      } else if (/^\s+Locations/.test(ln)) {
        cur = null;
      }
    }
    stops.forEach(s => { s.notes = s.notes.join(" | "); });
    return stops;
  }

  /* ---------------- address cleaning ---------------- */
  const CITY_TABLE = [
    ["CALGARY", "Calgary"], ["CHESTERMERE", "Chestermere"], ["COCHRANE", "Cochrane"],
    ["AIRDRIE", "Airdrie"], ["AIDRIE", "Airdrie"], ["OKOTOKS", "Okotoks"], ["HIGH RIVER", "High River"],
    ["STRATHMORE", "Strathmore"], ["CROSSFIELD", "Crossfield"], ["BRAGG CREEK", "Bragg Creek"],
    ["REDWOOD MEADOWS", "Redwood Meadows"], ["LANGDON", "Langdon"], ["DEWINTON", "De Winton"],
    ["DALEMEAD", "Dalemead"], ["SPRINGBANK", "Springbank"], ["FOOTHILLS", "Foothills County"],
    ["WHEATLAND COUNTY", "Wheatland County"], ["ROCKY VIEW COUNTY", "Rocky View County"],
    ["ROCKYVIEW COUNTY", "Rocky View County"], ["ROCKYVIEW NO.44", "Rocky View County"],
    ["ROCKYVIEW", "Rocky View County"], ["ROCKY VIEW", "Rocky View County"], ["ROCK VIEW", "Rocky View County"],
    ["STONEY NAKODA", "Stoney Nakoda"], ["STONEY DAKOTA", "Stoney Nakoda"],
    ["EDMONTON", "Edmonton"], ["ST ALBERT", "St. Albert"], ["ST. ALBERT", "St. Albert"], ["SHERWOOD PARK", "Sherwood Park"], ["SPRUCE GROVE", "Spruce Grove"],
    ["STONY PLAIN", "Stony Plain"], ["LEDUC", "Leduc"], ["NISKU", "Nisku"], ["BEAUMONT", "Beaumont"], ["FORT SASKATCHEWAN", "Fort Saskatchewan"], ["FT SASKATCHEWAN", "Fort Saskatchewan"],
    ["ACHESON", "Acheson"], ["PARKLAND COUNTY", "Parkland County"], ["STRATHCONA COUNTY", "Strathcona County"], ["DEVON", "Devon"], ["MORINVILLE", "Morinville"]
  ];
  function matchCity(raw) {
    const c = raw.trim().toUpperCase().replace(/\.$/, "");
    if (!c) return null;
    for (const [k, v] of CITY_TABLE) if (k === c || (c.length >= 2 && k.startsWith(c)) || c.startsWith(k)) return v;
    return null;
  }

  const TYPOS = { HEPEWELL: "HOPEWELL", RPAD: "ROAD", MOUTAIN: "MOUNTAIN", HOGH: "HIGH", STREE: "STREET",
    BRITTANNIA: "BRITANNIA", QUENSNEY: "QUESNAY", MONSERRATT: "MONSERRAT", NOSEHILL: "NOSE HILL",
    BOWRIVER: "BOW RIVER", RICHARDO: "RICARDO", AIDRIE: "AIRDRIE", TOIELT: "TOILET", "52N": "52", DST: "ST",
    UFFLEMANN: "UFFELMANN" };
  const ABBR = { ST: "Street", STREET: "Street", AVE: "Avenue", AV: "Avenue", AVENUE: "Avenue", AVENU: "Avenue",
    RD: "Road", ROAD: "Road", DR: "Drive", DRIVE: "Drive", BLVD: "Boulevard", BV: "Boulevard", BOULEVARD: "Boulevard",
    TR: "Trail", TRL: "Trail", TRAIL: "Trail", WY: "Way", WAY: "Way", CRES: "Crescent", CR: "Crescent", CRESCENT: "Crescent",
    PL: "Place", PLACE: "Place", CT: "Court", CRT: "Court", COURT: "Court", CMN: "Common", GRN: "Green", CIR: "Circle",
    LN: "Lane", HWY: "Highway", TWP: "Township", RR: "Range Road", PK: "Park", PRK: "Park" };
  const TYPE_RE = "(?:STREET|ST|AVENUE|AVENU|AVE|AV|ROAD|RD|DRIVE|DR|BOULEVARD|BLVD|BV|TRAIL|TRL|TR|WAY|WY|CRESCENT|CRES|CR|PLACE|PL|COURT|CRT|CT|CIRCLE|CIR|LANE|LINK|MEWS|GATE|HEIGHTS|PARK|RISE|SQUARE|VIEW|CLOSE|BAY|COVE|GREEN|GRN|HILL|POINT|PARADE|TERRACE|COMMON|CMN|MANOR|RIDGE|GLEN|PATHWAY)";
  const QUAD = { NE: "NE", NW: "NW", SE: "SE", SW: "SW", NORTHEAST: "NE", NORTHWEST: "NW", SOUTHEAST: "SE", SOUTHWEST: "SW" };

  function titleCase(s) {
    return s.toLowerCase().replace(/\b([a-z])/g, c => c.toUpperCase())
      .replace(/\b(Ne|Nw|Se|Sw)\b/g, m => m.toUpperCase())
      .replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (m, n, t) => n + t.toLowerCase());
  }
  function normStreet(s) {
    // s: "38TH ST NE" -> "38 Street NE"
    s = s.replace(/\bSOUTH EAST\b/g, "SE").replace(/\bNORTH EAST\b/g, "NE").replace(/\bNORTH WEST\b/g, "NW").replace(/\bSOUTH WEST\b/g, "SW");
    s = s.replace(/\b(\d+)(ST|ND|RD|TH)\b/g, "$1");
    s = s.replace(/\b(\d+)(ST|AVE|AV)\b/g, "$1 $2");
    const out = s.split(/\s+/).filter(Boolean).map((w, i, a) => {
      if (QUAD[w]) return QUAD[w];
      if (ABBR[w] && i > 0) return ABBR[w];
      return titleCase(w);
    });
    return out.join(" ");
  }

  // Manual rules for landmark/intersection descriptions (keyed by a regex on the raw address).
  const SPECIAL = [
    [/^2ND ST E & DUNBOW/, { kind: "x", roads: ["2 Street East", "Dunbow Road"], city: "Foothills County" }],
    [/^BLACKFOOT TRAIL & 92 AVE/, { kind: "x", roads: ["Blackfoot Trail SE", "90 Avenue SE"], city: "Calgary", note: "92 Ave does not meet Blackfoot; used 90 Ave SE" }],
    [/^BLACKFOOT TRAIL & AVE MEDIAN/, { kind: "x", roads: ["Blackfoot Trail SE", "90 Avenue SE"], city: "Calgary", force: "low", note: "Avenue number missing; assumed same median as 92 Ave stop" }],
    [/^MH12 TRANS CANADA HWY WB/, { kind: "x", roads: ["Trans-Canada Highway", "Old Banff Coach Road SW"], city: "Calgary", force: "low", note: "Highway marker; approximate" }],
    [/^EAST BOUND TRANS CANADA HIGHWAY & BOWFORT/, { kind: "x", roads: ["16 Avenue NW", "Bowfort Road NW"], city: "Calgary" }],
    [/^OFFRAMP FROM 16TH TO SARCEE/, { kind: "x", roads: ["16 Avenue NW", "Sarcee Trail NW"], city: "Calgary" }],
    [/^TRANS CANADA EXIT 176 WB VALLEY RIDGE/, { kind: "x", roads: ["Valley Ridge Boulevard NW", "16 Avenue NW"], city: "Calgary" }],
    [/^WB ONRAMP TRANS-CANADA AND VALLEY RIDGE/, { kind: "x", roads: ["Valley Ridge Boulevard NW", "16 Avenue NW"], city: "Calgary" }],
    [/^SOUTH OF SARCEE TRL NW OVERPASS/, { kind: "x", roads: ["Sarcee Trail NW", "Bowness Road NW"], city: "Calgary", force: "low", note: "Under Sarcee Tr bridge at Bow River; approximate" }],
    [/^77 ST & 73 ST NW NEAR SARCEE/, { kind: "x", roads: ["73 Street NW", "Silver Springs Gate NW"], city: "Calgary", force: "low", note: "Description is vague (S1)" }],
    [/^SHAGANAPPI PUMP STATION/, { kind: "place", q: "Shaganappi Pump Station, Calgary", fallback: "Shaganappi Trail NW & Bow Trail", force: "low" }],
    [/^NOSE HILL PARK-BERKLEY GATE/, { kind: "x", roads: ["14 Street NW", "Berkley Gate NW"], city: "Calgary" }],
    [/^7803 14 ST NW \(BERKLEY GATE\)/, { kind: "x", roads: ["14 Street NW", "Berkley Gate NW"], city: "Calgary" }],
    [/^NOSE HILL PARK-BRISBOIS/, { kind: "x", roads: ["John Laurie Boulevard NW", "Brisebois Drive NW"], city: "Calgary" }],
    [/^NOSE HILL PARK-WINTER CLUB/, { kind: "street", q: "4611 14 Street NW", city: "Calgary" }],
    [/NORTH GLENMORE PARK - WEA|^NORTH GLENMORE PARK - WEASELHEAD/, { kind: "x", roads: ["37 Street SW", "66 Avenue SW"], city: "Calgary", force: "medium", note: "Weaselhead lot, park-level location" }],
    [/^7305 24TH STREE?T? SW NORTH GLENMORE|^NORTH GLENMORE PARK/, { kind: "x", roads: ["Crowchild Trail SW", "66 Avenue SW"], city: "Calgary", force: "medium", note: "North Glenmore Park lot, park-level location" }],
    [/^SOUTH GLENMORE PK/, { kind: "x", roads: ["24 Street SW", "90 Avenue SW"], city: "Calgary" }],
    [/^JIM UFF?LEMANN PARK- ?WEST END/, { kind: "street", q: "720 River Avenue", city: "Cochrane" }],
    [/^JIM UFF?LEMANN PARK-EAST END/, { kind: "street", q: "181 Bow Bend Way", city: "Cochrane", force: "medium" }],
    [/^LEARNING GARAGE - 92 FIRESIDE/, { kind: "street", q: "92 Fireside Common", city: "Cochrane" }],
    [/^DENE RD & BLACK BEAR/, { kind: "x", roads: ["Dene Road", "Black Bear Crossing"], city: "Rocky View County" }],
    [/^HIGHWAY 1A & MORLEY RD/, { kind: "x", roads: ["Highway 1A", "Morley Road"], city: "Stoney Nakoda" }],
    [/^80 1A HIGHWAY - COCHRANE RANCHE/, { kind: "place", q: "Cochrane Ranche Historic Site, Cochrane" }],
    [/^90 ELBOW RISE ROAD/, { kind: "place", q: "Bragg Creek Transfer Site", fallback: "Elbow Rise Road, Bragg Creek", force: "medium" }],
    [/^2281 WATERBURY RPAD/, { kind: "street", q: "2281 Waterbury Road", city: "Chestermere", note: "Unit is ~100 m east of address" }],
    [/^4320 BOW RIVER PATHWAY/, { kind: "place", q: "Bow River Pathway, Calgary", force: "low" }],
    [/^7419 30TH STREET EAST, CALGARY/, { kind: "street", q: "7419 30 Street SE", city: "Calgary", note: "Written as '30th Street East'; assumed SE" }],
    [/^48087 295 AVE EAST/, { kind: "x", roads: ["48 Street East", "295 Avenue East"], city: "Foothills County", note: "Rural address" }],
    [/^274086 224 STREET EAST/, { kind: "x", roads: ["224 Street East", "274 Avenue East"], city: "Foothills County", note: "Rural address" }],
    [/^8017 274 AVE ST, DEWINTON/, { kind: "x", roads: ["80 Street East", "274 Avenue East"], city: "Foothills County", force: "low", note: "Address unclear ('274 AVE ST')" }],
    [/^BAYVIEW PARK & BAYVIEW/, { kind: "place", q: "Bayview, Airdrie", force: "medium" }],
    [/^115 5029 NOSEHILL/, { kind: "street", q: "5029 Nose Hill Drive NW", city: "Calgary" }],
    [/^4804 6TH SW/, { kind: "street", q: "4804 6 Street SW", city: "Calgary" }],
    [/^CALGARY YARD/, { kind: "street", q: "6025 90 Avenue SE", city: "Calgary" }]
  ];

  function cleanAddress(rawIn) {
    const raw = (rawIn || "").toUpperCase().trim();
    for (const [re, spec] of SPECIAL) if (re.test(raw)) {
      const o = Object.assign({ raw, rule: "manual" }, spec);
      const m = o.kind === "street" && o.q && o.q.match(/^(\d+)\s+(.+)$/);
      if (m) { o.number = m[1]; o.street = m[2]; }
      return o;
    }

    let s = raw, city = null, cityMissing = false;
    const lastComma = s.lastIndexOf(",");
    if (lastComma >= 0) {
      const tail = s.slice(lastComma + 1);
      const c = matchCity(tail);
      if (c) { city = c; s = s.slice(0, lastComma); }
      else if (tail.trim().length <= 3 || /^\s*(CA|C|CAL)/.test(tail)) { s = s.slice(0, lastComma); cityMissing = true; }
    } else cityMissing = true;
    // strip noise
    let hint = [];
    s = s.replace(/\*+[^*]*\*+/g, m => { hint.push(m.replace(/\*/g, "").trim()); return " "; });
    s = s.replace(/\([^)]*\)?/g, m => { hint.push(m.replace(/[()]/g, "").trim()); return " "; });
    s = s.replace(/\bPO[#:].*$/, " ").replace(/\bPROJ#.*$/, " ").replace(/\bMH\d+\b/g, " ")
      .replace(/^S\d\s+/, " ").replace(/^BLDG \w+\s+/, " ").replace(/^DOOR \d+\s+/, " ").replace(/^#\d+\s+/, " ")
      .replace(/\s#\d+\b/g, " ").replace(/\bUNIT \d+\w*\b/g, " ").replace(/-\s*LINE \d+/g, " ");
    s = s.replace(/[A-Z']+/g, w => TYPOS[w] || w).replace(/\b52N\b/g, "52").replace(/\bE HILLS\b/g, "EAST HILLS");
    s = s.replace(/\s+/g, " ").trim();
    // city hidden inside parentheses / hints
    for (const h of hint) { const c = matchCity(h); if (c && !city) { city = c; cityMissing = false; } }

    // rural numbered addresses: 234214 RANGE ROAD 284 / 290189 TOWNSHIP RD 261 / 32190 TWP RD 245
    const rm = s.match(/(\d{5,6})\s+(RANGE|TOWNSHIP|TWP)\s+(?:ROAD|RD)\s+(\d+)/);
    if (rm) {
      const lead = rm[1].slice(0, rm[1].length - 3), dist = rm[1].slice(-3);
      const isRange = rm[2] === "RANGE";
      const roads = isRange ? ["Range Road " + rm[3], "Township Road " + lead] : ["Range Road " + lead, "Township Road " + rm[3]];
      return { raw, kind: "x", roads, city: city || "Rocky View County", rural: true,
        note: "Rural address: placed at nearest road corner (up to ~1.5 km off)", hint: hint.join("; ") };
    }
    const tm = s.match(/^TOWNSHIP RD (\d+) & RANGE RD (\d+)/);
    if (tm) return { raw, kind: "x", roads: ["Township Road " + tm[1], "Range Road " + tm[2]], city: city || "Rocky View County" };

    // intersection?
    const xm = s.match(/^(.+?)\s+(?:&|AND)\s+(.+?)(?:\s+(?:MEDIAN|CORNER))?$/);
    if (xm && !/^\d+\s+\d{3,}/.test(s)) {
      const a = normStreet(xm[1]), b = normStreet(xm[2].replace(/\b(MEDIAN|CORNER)\b/g, "").trim());
      return { raw, kind: "x", roads: [a, b], city: city || guessCity(s), hint: hint.join("; ") };
    }
    // landmark name followed by an address: "SUE HIGGINS PARK 9750 15TH STREET SE"
    const em = s.match(/^[A-Z][A-Z' ]+?(?:\s*-\s*|\s)(\d{2,6}\s+(?:\d+[A-Z]*\s+)?[A-Z].*)$/);
    if (em && !/^\d/.test(s)) { hint.push(s.slice(0, s.length - em[1].length).replace(/[-\s]+$/, "")); s = em[1]; }
    // dash-separated landmark text after an address
    const dm = s.match(/^(\d[\dA-Z\-\/ ]*?\s.+?)\s*-\s+.+$|^(\d.+?)\s+-\s*.+$/);
    if (dm) s = (dm[1] || dm[2]).trim();
    s = s.replace(/^(.*?\b(?:NE|NW|SE|SW))(?:\s*-|\s).*$/, "$1"); // cut after quadrant
    s = s.replace(/^CALGARY YARD\s+/, "");
    // number ranges / pairs
    s = s.replace(/^(\d+)\s*[-\/]\s*(\d+)\s+(?=\d+\s|[A-Z])/, (m, a, b) => (b.length >= 3 && a.length >= 3 ? a + " " : m));
    s = s.replace(/^(\d{3,5})\s+(\d{3,5})\s+(?=\d)/, "$1 "); // 6804 6818 30 STREET
    s = s.replace(/^(\d{3,5})-(\d+)/, "$1 $2"); // 2002-46 AVE
    s = s.replace(/^(\d+)[A-Z]\b/, "$1");
    s = s.replace(/\s+/g, " ").trim();
    const nm = s.match(/^(\d+)\s+(.+)$/);
    if (!city) city = guessCity(s);
    if (nm) {
      let street = normStreet(nm[2]).replace(/^(\d+[A-Za-z]?) (NE|NW|SE|SW)$/, "$1 Street $2");
      const ruralNamed = /^\d{5,6}$/.test(nm[1]) && !gridCross({ kind: "street", city: "Calgary", number: nm[1], street });
      if (ruralNamed && city === "Calgary" && !/\b(NE|NW|SE|SW)\b/.test(street)) city = "Rocky View County";
      if (/ East$/.test(street) && city === "Calgary") street = street.replace(/ East$/, " SE");
      return { raw, kind: "street", number: nm[1], street, q: nm[1] + " " + street, city, cityMissing, ruralNamed, hint: hint.join("; ") };
    }
    return { raw, kind: "place", q: normStreet(s) + ", " + city, city, hint: hint.join("; ") };
  }
  function guessCity(s) { return (typeof window !== "undefined" && window.BRANCH_CITY) || "Calgary"; }

  /* Calgary grid helper: "2765 48 Avenue NE" -> cross street "27 Street NE" */
  function gridCross(c) {
    if (c.kind !== "street" || c.city !== "Calgary" || !c.street || !c.number) return null;
    const m = c.street.match(/^(\d+)A? (Avenue|Street) (NE|NW|SE|SW)$/);
    if (!m) return null;
    const block = Math.floor(parseInt(c.number, 10) / 100);
    if (block < 1) return null;
    const other = m[2] === "Avenue" ? "Street" : "Avenue";
    return [m[1] + " " + m[2] + " " + m[3], block + " " + other + " " + m[3]];
  }

  /* ---------------- geometry ---------------- */
  function hav(a, b) {
    const R = 6371000, toR = Math.PI / 180;
    const dLat = (b[0] - a[0]) * toR, dLon = (b[1] - a[1]) * toR;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * toR) * Math.cos(b[0] * toR) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
  }
  function closestPair(linesA, linesB) {
    // densify-free: vertex-to-segment distances both ways (equirectangular projection)
    let best = { d: Infinity, p: null };
    const kx = 111320 * Math.cos(51 * Math.PI / 180), ky = 110540;
    const P = p => [p[1] * kx, p[0] * ky];
    function segPt(a, b, p) {
      const A = P(a), B = P(b), Q = P(p);
      const dx = B[0] - A[0], dy = B[1] - A[1];
      let t = ((Q[0] - A[0]) * dx + (Q[1] - A[1]) * dy) / (dx * dx + dy * dy || 1);
      t = Math.max(0, Math.min(1, t));
      const X = A[0] + t * dx, Y = A[1] + t * dy;
      return { d: Math.hypot(Q[0] - X, Q[1] - Y), p: [Y / ky, X / kx] };
    }
    for (const [L1, L2] of [[linesA, linesB], [linesB, linesA]])
      for (const la of L1) for (const p of la) for (const lb of L2)
        for (let i = 0; i + 1 < lb.length; i++) {
          const r = segPt(lb[i], lb[i + 1], p);
          if (r.d < best.d) best = r;
        }
    return best;
  }

  /* ---------------- solver ---------------- */
  // matrix: n x n travel costs; node 0 = yard (start & end). Returns order of node indices (excluding 0).
  function tourCost(M, order) {
    let c = 0, prev = 0;
    for (const k of order) { c += M[prev][k]; prev = k; }
    return c + M[prev][0];
  }
  function solveTSP(M, opts) {
    opts = opts || {};
    const n = M.length;
    if (n <= 2) return Array.from({ length: n - 1 }, (_, i) => i + 1);
    let bestOrder = null, bestCost = Infinity;
    const starts = opts.starts || Math.min(n - 1, 12);
    const seeds = [];
    // seed 1: nearest neighbour from yard; others: nearest neighbour after forcing a different first stop
    const firsts = Array.from({ length: n - 1 }, (_, i) => i + 1).sort((a, b) => M[0][a] - M[0][b]);
    for (let s = 0; s < starts; s++) seeds.push(nn(M, firsts[Math.floor(s * (n - 1) / starts)]));
    if (opts.initial) seeds.push(opts.initial.slice());
    for (const seed of seeds) {
      const o = improve(M, seed);
      const c = tourCost(M, o);
      if (c < bestCost - 1e-9) { bestCost = c; bestOrder = o; }
    }
    return bestOrder;
  }
  function nn(M, first) {
    const n = M.length, used = new Array(n).fill(false);
    used[0] = true; used[first] = true;
    const order = [first]; let cur = first;
    for (let k = 2; k < n; k++) {
      let b = -1, bd = Infinity;
      for (let j = 1; j < n; j++) if (!used[j] && M[cur][j] < bd) { bd = M[cur][j]; b = j; }
      used[b] = true; order.push(b); cur = b;
    }
    return order;
  }
  function improve(M, order) {
    // 2-opt (asymmetric-safe via full recompute of reversed segment) + Or-opt moves of length 1..3
    let tour = [0, ...order, 0];
    const cost = t => { let c = 0; for (let i = 0; i + 1 < t.length; i++) c += M[t[i]][t[i + 1]]; return c; };
    let cur = cost(tour), improved = true, guard = 0;
    while (improved && guard++ < 200) {
      improved = false;
      for (let i = 1; i < tour.length - 2; i++) {
        for (let j = i + 1; j < tour.length - 1; j++) {
          const t2 = tour.slice(0, i).concat(tour.slice(i, j + 1).reverse(), tour.slice(j + 1));
          const c2 = cost(t2);
          if (c2 < cur - 1e-6) { tour = t2; cur = c2; improved = true; }
        }
      }
      for (let len = 1; len <= 3; len++) {
        for (let i = 1; i + len < tour.length; i++) {
          const seg = tour.slice(i, i + len);
          const rest = tour.slice(0, i).concat(tour.slice(i + len));
          for (let k = 1; k < rest.length; k++) {
            if (k === i) continue;
            for (const sg of [seg, seg.slice().reverse()]) {
              const t2 = rest.slice(0, k).concat(sg, rest.slice(k));
              const c2 = cost(t2);
              if (c2 < cur - 1e-6) { tour = t2; cur = c2; improved = true; break; }
            }
            if (improved) break;
          }
          if (improved) break;
        }
        if (improved) break;
      }
    }
    return tour.slice(1, -1);
  }

  const api = { DAY_NAMES, YARD, parseReport, cleanAddress, gridCross, normStreet, hav, closestPair, solveTSP, tourCost };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.RouteCore = api;
})(typeof window !== "undefined" ? window : this);
