/* Weekly route builder: re-assigns calls to days/runs and orders each run.
   Input: calls [{id, loc, day (0-6 current), pattern:[days], freq, route, seq}], matrix dur[i][j] (seconds), loc 0 = yard.
   Output: runs [{day, stops:[callIds in order], driveSec, distM}] */
(function (root) {
  const WEEKDAYS = [1, 2, 3, 4, 5];

  function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

  // Group calls into "units": same location + same pattern + same freq -> moved together.
  function buildUnits(calls, opts) {
    const map = new Map();
    for (const c of calls) {
      const key = c.loc + "|" + c.pattern.join(",") + "|" + c.freq + "|" + (opts.keepCustomerTogether ? c.customer : "") + (c.keepDays ? "|keep" : "");
      if (!map.has(key)) map.set(key, { key, loc: c.loc, pattern: c.pattern.slice(), freq: c.freq, keepDays: !!c.keepDays, visits: {} });
      const u = map.get(key);
      (u.visits[c.day] = u.visits[c.day] || []).push(c.id);
    }
    const units = [...map.values()];
    for (const u of units) {
      u.size = Math.max(...Object.values(u.visits).map(v => v.length));
      u.options = u.keepDays ? [u.pattern.slice()] : dayOptions(u.pattern, u.freq, opts); // major accounts keep their days
    }
    return units;
  }
  function dayOptions(pattern, freq, opts) {
    const fixed = [pattern.slice()];
    if (opts.lockDays) return fixed;
    if (freq !== "W" && !opts.otherFreqMove) return fixed; // bi-weekly, monthly, on-call, every-x: keep day unless allowed to move
    if (pattern.some(d => d === 6 || d === 0)) return fixed; // weekend patterns stay
    if (pattern.length === 2 && opts.twoXKeep && opts.twoXKeep.some(k => k.join() === pattern.join())) return fixed; // e.g. Tue/Thu stays
    if (pattern.length === 2 && opts.twoXPairs && opts.twoXPairs.length) { // 2x a week: any allowed pair
      const ps = opts.twoXPairs.map(p => p.slice().sort());
      if (!opts.twoXForce && !ps.some(p => p.join() === pattern.slice().sort().join())) ps.push(pattern.slice());
      return ps; }
    const out = [];
    const min = Math.min(...pattern), max = Math.max(...pattern);
    for (let k = 1 - min; k <= 5 - max; k++) out.push(pattern.map(d => d + k));
    if (pattern.length === 1 && opts.satOpen) out.push([6]); // once-a-week calls may also go on Saturday
    return out.length ? out : fixed;
  }

  function routeCost(M, locs) {
    let c = 0, p = 0;
    for (const l of locs) { c += M[p][l]; p = l; }
    return c + M[p][0];
  }

  function solve(calls, M, opts) {
    opts = Object.assign({ minCalls: 40, maxCalls: 60, serviceSec: 360, maxShiftSec: 10 * 3600, iterations: 4000, seed: 7,
      runsPerDay: null, satMinExempt: true, lockDays: false, dayChangeSec: 0, compact: 0, sameDaySec: 0, sameDayKm: 1.5 }, opts || {});
    const dayPen = (u, opt) => opts.dayChangeSec ? opts.dayChangeSec * u.size * opt.filter(d => !u.pattern.includes(d)).length : 0;
    const rnd = mulberry32(opts.seed);
    const callById = new Map(calls.map(c => [c.id, c]));
    const units = buildUnits(calls, opts);
    // out-of-town calls follow calls that can't move: a weekly call near a fixed call (monthly, major account, weekend...) goes on that call's day
    const farKm = opts.farKm || 15, isFar = u => opts.coords && dkm(opts.coords[0], opts.coords[u.loc]) > farKm;
    if (opts.coords) { const fixedFar = units.filter(u => u.options.length === 1 && isFar(u));
      for (const u of units) { if (u.options.length < 2 || !isFar(u)) continue;
        const r = Math.max(opts.sameDayKm, 0.15 * dkm(opts.coords[0], opts.coords[u.loc]));
        const anc = fixedFar.filter(a => dkm(opts.coords[a.loc], opts.coords[u.loc]) < r); if (!anc.length) continue;
        const days = new Set(anc.flatMap(a => a.options[0])), ok = u.options.filter(o => o.every(d => days.has(d)));
        if (ok.length) u.options = ok; } }
    const unitLoc = u => u.loc;
    // decide runs per day
    const dayLoad = {};
    for (const u of units) for (const d of u.pattern) dayLoad[d] = (dayLoad[d] || 0) + u.size;
    let runsPerDay = opts.runsPerDay;
    if (!runsPerDay) {
      runsPerDay = {};
      const pinned = {}; let flexTotal = 0;
      for (const u of units) { if (u.options.length > 1) flexTotal += u.size * u.pattern.length; else for (const d of u.pattern) pinned[d] = (pinned[d] || 0) + u.size; }
      const wkTotal = WEEKDAYS.reduce((s, d) => s + (dayLoad[d] || 0), 0);
      const target = (opts.minCalls + opts.maxCalls) / 2 + 3;
      let R = Math.max(WEEKDAYS.length, Math.round(wkTotal / target));
      if (opts.totalRuns) R = Math.max(WEEKDAYS.length, opts.totalRuns - [0, 6].filter(d => dayLoad[d]).reduce((s, d) => s + Math.max(1, Math.ceil(dayLoad[d] / opts.maxCalls)), 0));
      for (const d of WEEKDAYS) runsPerDay[d] = Math.max(1, Math.ceil((pinned[d] || 0) / opts.maxCalls));
      let used = WEEKDAYS.reduce((s, d) => s + runsPerDay[d], 0);
      while (used < R) { // give an extra run to the day with highest current load per run
        let bd = 1, bv = -1;
        for (const d of WEEKDAYS) { const v = (dayLoad[d] || 0) / runsPerDay[d]; if (v > bv) { bv = v; bd = d; } }
        runsPerDay[bd]++; used++;
      }
      for (const d of [0, 6]) if (dayLoad[d]) runsPerDay[d] = Math.max(1, Math.ceil(dayLoad[d] / opts.maxCalls));
    }
    // runs
    const runs = [];
    for (const d of Object.keys(runsPerDay).map(Number)) for (let k = 0; k < runsPerDay[d]; k++) runs.push({ day: d, items: [] }); // items: {unit, n}
    const runsOfDay = d => runs.filter(r => r.day === d);

    let balT = 0; // target day length (drive + service) for weekday runs, set once a first plan exists
    const setBalT = () => { const wd = runs.filter(r => r.day !== 6 && r.day !== 0 && r.items.length); balT = wd.length ? wd.reduce((s, r) => s + drive(r) + calls_(r) * opts.serviceSec, 0) / wd.length : 0; };
    function calls_(r) { let s = 0; for (const it of r.items) s += it.n; return s; }
    function drive(r) { return routeCost(M, r.items.map(it => it.unit.loc)); }
    function penalty(r, nCalls, driveSec) {
      let p = 0;
      const minC = (r.day === 6 || r.day === 0) ? (opts.satMinCalls != null ? opts.satMinCalls : opts.satMinExempt ? 0 : opts.minCalls) : opts.minCalls;
      if (nCalls > opts.maxCalls) p += (nCalls - opts.maxCalls) * 3600;
      if (nCalls < minC) p += (minC - nCalls) * 900;
      const shift = driveSec + nCalls * opts.serviceSec;
      if (shift > opts.maxShiftSec) p += (shift - opts.maxShiftSec) * 3;
      if (balT && opts.balance && r.day !== 6 && r.day !== 0) p += opts.balance * Math.abs(shift - balT); // even out day lengths
      return p;
    }
    // area tightness: seconds of "cost" for each call's straight-line distance from its run's centre
    const CP = opts.coords, kmS = 1000 / 11; // ~40 km/h
    function centre(r) { let a = 0, b = 0, n = 0; for (const it of r.items) { const p = CP[it.unit.loc]; a += p[0] * it.n; b += p[1] * it.n; n += it.n; } return n ? [a / n, b / n] : null; }
    function dkm(p, c) { const dy = (p[0] - c[0]) * 111.2, dx = (p[1] - c[1]) * 111.2 * Math.cos(c[0] * Math.PI / 180); return Math.sqrt(dx * dx + dy * dy); }
    function spreadCost(r) { if (!opts.compact || !CP) return 0; const c = centre(r); if (!c) return 0; let s = 0; for (const it of r.items) s += it.n * dkm(CP[it.unit.loc], c); return opts.compact * s * kmS; }
    function runCost(r) { const n = calls_(r), dr = drive(r); return dr + penalty(r, n, dr) + spreadCost(r); }
    // best insertion of a unit-visit into a run
    function bestInsert(r, unit, n) {
      const locs = r.items.map(it => it.unit.loc);
      const nC = calls_(r) + n;
      let best = { delta: Infinity, pos: 0 };
      const base = routeCost(M, locs);
      for (let i = 0; i <= locs.length; i++) {
        const prev = i === 0 ? 0 : locs[i - 1], next = i === locs.length ? 0 : locs[i];
        const add = M[prev][unit.loc] + M[unit.loc][next] - M[prev][next];
        if (add < best.delta) best = { delta: add, pos: i };
      }
      const oldCost = base + penalty(r, nC - n, base);
      const newDrive = base + best.delta;
      best.delta = newDrive + penalty(r, nC, newDrive) - oldCost;
      if (opts.compact && CP) { const c = centre(r); if (c) best.delta += opts.compact * n * dkm(CP[unit.loc], c) * kmS; }
      return best;
    }
    const placement = new Map(); // unit -> {option, slots:[{run,item}]}
    // neighbourhood day consistency: one-day calls near each other should share a day
    const near = new Map();
    // radius grows with distance from the yard: 1.5 km in town, ~6 km out at Bragg Creek or Cochrane
    const nearKm = u => Math.max(opts.sameDayKm, 0.15 * dkm(opts.coords[0], opts.coords[u.loc]));
    if (opts.sameDaySec && opts.coords) { units.forEach(u => { u.far = isFar(u); }); const wk = units.filter(u => u.pattern.length <= 2); // incl. monthly / on-call calls, which act as anchors
      for (const a of wk) { if (a.options.length < 2 && a.freq !== "W") continue; // nothing to decide for a fixed non-weekly call
        near.set(a, wk.filter(b => b !== a && b.loc !== a.loc && dkm(opts.coords[a.loc], opts.coords[b.loc]) < Math.max(nearKm(a), nearKm(b)))); } }
    const optOfU = u => { const p = placement.get(u); return p ? p.option : null; };
    const dayOfU = u => { const o = optOfU(u); return o ? o.join() : null; };
    function clash(opt, ob) { return opt.length === ob.length ? opt.join() !== ob.join() : !opt.some(d => ob.includes(d)); }
    function splitCost(u, opt) { const nb = near.get(u); if (!nb) return 0; let c = 0; for (const b of nb) { const ob = optOfU(b); if (ob && clash(opt, ob)) c += (near.has(b) ? 1 : 2) * (u.far ? 4 : 1); } return c * opts.sameDaySec; } // out of town: a split day costs 4x (a second truck drives all the way out) // fixed anchors count double (only one side can move)
    function removeUnit(u) {
      const pl = placement.get(u); if (!pl) return;
      for (const s of pl.slots) { const i = s.run.items.indexOf(s.item); if (i >= 0) s.run.items.splice(i, 1); }
      placement.delete(u);
    }
    function insertUnit(u, forceOption) {
      let best = null;
      const opts_ = forceOption ? [forceOption] : u.options;
      for (const opt of opts_) {
        let total = 0; const choice = [];
        for (const d of opt) {
          let bd = null;
          for (const r of runsOfDay(d)) { const b = bestInsert(r, u, u.size); if (!bd || b.delta < bd.delta) bd = Object.assign({ run: r }, b); }
          if (!bd) { total = Infinity; break; }
          total += bd.delta; choice.push(bd);
        }
        total += dayPen(u, opt); if (opts.sameDaySec) total += splitCost(u, opt);
        if (!best || total < best.total) best = { total, opt, choice };
      }
      const slots = [];
      for (const ch of best.choice) {
        const item = { unit: u, n: u.size };
        // recompute position (another visit on the same run cannot happen: one visit per day)
        const b = bestInsert(ch.run, u, u.size);
        ch.run.items.splice(b.pos, 0, item);
        slots.push({ run: ch.run, item });
      }
      placement.set(u, { option: best.opt, slots });
    }
    function totalCost() { let c = runs.reduce((s, r) => s + runCost(r), 0); if (opts.dayChangeSec) for (const [u, p] of placement) c += dayPen(u, p.option); if (opts.sameDaySec) for (const [u, p] of placement) c += splitCost(u, p.option) / 2; return c; }
    function twoOpt(r) {
      if (r.items.length < 3) return;
      const idx = [0, ...r.items.map(it => it.unit.loc)];
      // build local matrix order with solveTSP-like improvement using indices into items
      const n = r.items.length;
      const L = [0, ...r.items.map(it => it.unit.loc)];
      const Ml = L.map(a => L.map(b => M[a][b]));
      const order = root.RouteCore ? root.RouteCore.solveTSP(Ml, { starts: 3, initial: Array.from({ length: n }, (_, i) => i + 1) }) : null;
      if (order) r.items = order.map(k => r.items[k - 1]);
    }

    const ang = u => { const p = opts.coords[u.loc], y = opts.coords[0]; return Math.atan2(p[0] - y[0], (p[1] - y[1]) * 0.63); };
    const sorted = units.slice().sort((a, b) => ang(a) - ang(b));
    if (opts.fresh && CP) freshStart(); else
    // initial: keep current days; within a day assign by sweep angle around the yard
    for (const u of sorted) {
      const opt = u.options.find(o => o.join() === u.pattern.join()) || u.options[0];
      insertUnit(u, opt);
    }
    // Fresh start: ignore today's days for calls that may move. Calls that can't move go in first; the movable
    // once-a-week calls are split into one area per run, and each area is given the day whose fixed calls it shares most.
    function freshStart() {
      const flex = sorted.filter(u => u.pattern.length === 1 && u.options.length > 1);
      const flexSet = new Set(flex);
      for (const u of sorted) if (!flexSet.has(u) && u.options.length === 1) insertUnit(u, u.options[0]);
      for (const u of sorted) if (!flexSet.has(u) && u.options.length > 1) insertUnit(u); // 2x/3x a week: best allowed pattern
      if (opts.freshMode === "greedy") { for (const u of flex) insertUnit(u); return; }
      if (opts.freshMode === "anchor") { // each movable call joins the day of the fixed calls around it, within each day's room
        const fixed = units.filter(u => !flexSet.has(u)), room = {};
        for (const r of runs) room[r.day] = (room[r.day] || 0) + (opts.minCalls + opts.maxCalls) / 2;
        for (const f of fixed) for (const d of placement.get(f).option) room[d] -= f.size;
        const vote = u => { const v = {}; for (const f of fixed) { const dd = dkm(CP[u.loc], CP[f.loc]); if (dd > 8) continue; for (const d of placement.get(f).option) v[d] = (v[d] || 0) + f.size / (0.3 + dd); } return v; };
        const order = flex.map(u => ({ u, v: vote(u), j: rnd() })).sort((a, b) => Math.max(0, ...Object.values(b.v)) - Math.max(0, ...Object.values(a.v)) || a.j - b.j);
        for (const { u, v } of order) { const ds = u.options.map(o => o[0]).filter(d => (room[d] || 0) >= u.size).sort((a, b) => (v[b] || 0) - (v[a] || 0));
          if (ds.length && v[ds[0]]) { insertUnit(u, [ds[0]]); room[ds[0]] -= u.size; } else { insertUnit(u); room[placement.get(u).option[0]] -= u.size; } }
        return; }
      const slots = []; // one entry per run that movable calls may use
      const allowed = new Set(flex.flatMap(u => u.options.map(o => o[0])));
      for (const r of runs) if (allowed.has(r.day)) slots.push(r.day);
      const k = slots.length; if (!k || !flex.length) { flex.forEach(u => insertUnit(u)); return; }
      const P = u => CP[u.loc];
      // k-means++ seeding, then a few rounds of size-capped k-means
      const cen = [P(flex[Math.floor(rnd() * flex.length)]).slice()];
      while (cen.length < k) { const d2 = flex.map(u => Math.min(...cen.map(c => dkm(P(u), c))) ** 2), tot = d2.reduce((a, b) => a + b, 0);
        let x = rnd() * tot, i = 0; while (i < flex.length - 1 && (x -= d2[i]) > 0) i++; cen.push(P(flex[i]).slice()); }
      const totCalls = flex.reduce((s, u) => s + u.size, 0), cap = Math.ceil(totCalls / k * 1.25);
      let zone = new Map();
      for (let round = 0; round < 12; round++) {
        zone = new Map(); const load = new Array(k).fill(0);
        const order = flex.map(u => { const ds = cen.map((c, z) => [dkm(P(u), c), z]).sort((a, b) => a[0] - b[0]); return { u, ds, regret: ds[1] ? ds[1][0] - ds[0][0] : 0 }; }).sort((a, b) => b.regret - a.regret);
        for (const o of order) { const z = (o.ds.find(([, z]) => load[z] + o.u.size <= cap) || o.ds[0])[1]; zone.set(o.u, z); load[z] += o.u.size; }
        for (let z = 0; z < k; z++) { const m = flex.filter(u => zone.get(u) === z); if (m.length) cen[z] = [m.reduce((s, u) => s + P(u)[0], 0) / m.length, m.reduce((s, u) => s + P(u)[1], 0) / m.length]; }
      }
      // affinity of each area to each day: fixed calls of that day lying close to the area's calls
      const fixedByDay = {}; for (const u of units) if (!flexSet.has(u)) for (const d of placement.get(u).option) (fixedByDay[d] = fixedByDay[d] || []).push(u);
      const aff = (z, d) => { let a = 0; const m = flex.filter(u => zone.get(u) === z); for (const f of fixedByDay[d] || []) for (const u of m) if (dkm(P(u), P(f)) < Math.max(2, 0.15 * dkm(CP[0], P(u)))) a += f.size; return a; };
      const pairs = []; for (let z = 0; z < k; z++) for (const d of new Set(slots)) pairs.push([aff(z, d) + rnd() * 0.5, z, d]);
      pairs.sort((a, b) => b[0] - a[0]);
      const left = {}; slots.forEach(d => { left[d] = (left[d] || 0) + 1; }); const zDay = {};
      for (const [, z, d] of pairs) if (zDay[z] == null && left[d] > 0) { zDay[z] = d; left[d]--; }
      for (const u of flex) { const d = zDay[zone.get(u)]; insertUnit(u, u.options.some(o => o[0] === d) ? [d] : undefined); }
    }
    runs.forEach(twoOpt);
    if (opts.balance) setBalT();
    let cur = totalCost(), best = cur, bestSnap = snapshot();
    function snapshot() { return { runs: runs.map(r => r.items.slice()), place: new Map([...placement].map(([u, p]) => [u, { option: p.option, slots: p.slots.slice() }])) }; }
    function restore(s) { runs.forEach((r, i) => { r.items = s.runs[i].slice(); }); placement.clear(); for (const [u, p] of s.place) placement.set(u, { option: p.option, slots: p.slots.slice() }); }

    const flexUnits = units.filter(u => u.pattern.length === 1 && u.options.length > 1);
    // LNS
    let T = 600;
    for (let it = 0; it < opts.iterations; it++) {
      if (opts.balance && (it === Math.floor(opts.iterations / 3) || it === Math.floor(opts.iterations * 2 / 3))) { // driving has shrunk: re-aim the target
        restore(bestSnap); setBalT(); cur = best = totalCost(); bestSnap = snapshot(); }
      const snap = snapshot();
      const seedU = units[Math.floor(rnd() * units.length)];
      const k = 4 + Math.floor(rnd() * 12);
      let removed;
      if (rnd() < 0.7) { // related removal: nearest units
        removed = units.slice().sort((a, b) => M[seedU.loc][a.loc] - M[seedU.loc][b.loc]).slice(0, k);
      } else { // a slice of a random run
        const r = runs[Math.floor(rnd() * runs.length)];
        const start = Math.floor(rnd() * Math.max(1, r.items.length));
        removed = [...new Set(r.items.slice(start, start + k).map(i => i.unit))];
      }
      if (flexUnits.length && rnd() < 0.3) { // group move: shift a whole neighbourhood of one-day calls to the same day
        const sd = flexUnits[Math.floor(rnd() * flexUnits.length)];
        const g = flexUnits.slice().sort((a, b) => M[sd.loc][a.loc] - M[sd.loc][b.loc]).slice(0, 3 + Math.floor(rnd() * 18));
        const days = [...new Set(g.flatMap(u => u.options.map(o => o[0])))];
        const td = days[Math.floor(rnd() * days.length)];
        g.forEach(removeUnit);
        g.sort(() => rnd() - 0.5).forEach(u => insertUnit(u, u.options.some(o => o[0] === td) ? [td] : undefined));
        removed = g;
      } else {
      removed.forEach(removeUnit);
      removed.sort(() => rnd() - 0.5).forEach(u => insertUnit(u));
      }
      const touched = new Set(); removed.forEach(u => placement.get(u).slots.forEach(s => touched.add(s.run)));
      if (it % 25 === 0) runs.forEach(twoOpt); else touched.forEach(twoOpt);
      const c = totalCost();
      if (c < cur || rnd() < Math.exp((cur - c) / T)) { cur = c; if (c < best) { best = c; bestSnap = snapshot(); } }
      else restore(snap);
      T *= 0.999;
    }
    restore(bestSnap);
    runs.forEach(twoOpt);
    api.lastScore = totalCost();
    return runs.map(r => {
      const dr = drive(r);
      return { day: r.day, calls: calls_(r), driveSec: dr, stops: r.items.flatMap(it => it.unit.visits[it.unit.pattern[placement.get(it.unit).option.indexOf(r.day)]] || []),
        units: r.items.map(it => ({ loc: it.unit.loc, oldDay: it.unit.pattern[placement.get(it.unit).option.indexOf(r.day)], option: placement.get(it.unit).option, ids: it.unit.visits[it.unit.pattern[placement.get(it.unit).option.indexOf(r.day)]] })) };
    });
  }

  const api = { solve, routeCost, dayOptions };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.RouteOpt = api;
})(typeof window !== "undefined" ? window : this);
