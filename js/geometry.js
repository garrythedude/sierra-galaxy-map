/* Galactic map of SierraBay12 — plane geometry shared by the site, the editor, the checks (tools/*.js) and the game:
   distances, polygon tests and the frontiers (double lines between neighbouring states).

   A frontier: where two territories run side by side, the follower's edge is an exact parallel of the master's
   edge, `gap` map units away, so the dark strip between the two coloured lines keeps one width. In data/territories
   .json the master marks the two ends of its side of the frontier with labelled vertices ([x, y, "label"]); the
   follower does not keep its side as points: in its list stands {"follow": master id, "from": label, "to": label}
   instead. The follower walks the frontier the other way round, so the element expands to the corners of the
   parallel, mitred, from the master's `to` end back to its `from` end. The follower's own vertices just before and
   after the element are the ends of the parallel: each slides along the follower's edge it ends (from its other
   neighbour) onto the parallel, so moving the master drags the ends along and the follower's outer edges keep their
   direction. A port of even_borders.py, the old Python build step this replaced. The expanded points are rounded to
   0.01, the data's precision (even_borders.py rounded to 0.1, which left the strip 3.96–4.04 wide in places).

   Works as a classic script (window.MapGeometry) and as a CommonJS module (require). */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MapGeometry = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- numbers and points ----------
  // to `digits` decimals, rounded on the exact binary value, as Python's round(x, 1) did in the old build
  function roundTo(x, digits = 1) {
    const r = Number(x.toFixed(digits));
    return Object.is(r, -0) ? 0 : r;
  }
  const isVertex = p => Array.isArray(p) && p.length >= 2 && typeof p[0] === 'number' && typeof p[1] === 'number';
  const isFollow = p => p != null && typeof p === 'object' && !Array.isArray(p) && typeof p.follow === 'string';
  const labelOf = p => (Array.isArray(p) && typeof p[2] === 'string' ? p[2] : null);
  const xy = p => [p[0], p[1]];

  // twice the signed area (shoelace); > 0: clockwise on screen (y down), counter-clockwise on paper
  function signedArea2(ring) {
    let s = 0;
    for (let i = 0, n = ring.length; i < n; i++) {
      const a = ring[i], b = ring[(i + 1) % n];
      s += a[0] * b[1] - b[0] * a[1];
    }
    return s;
  }

  // intersection of the lines p1 + t*d1 and p2 + s*d2; null when they are parallel
  function lineX(p1, d1, p2, d2) {
    const den = d1[0] * d2[1] - d1[1] * d2[0];
    if (Math.abs(den) < 1e-12) return null;
    const t = ((p2[0] - p1[0]) * d2[1] - (p2[1] - p1[1]) * d2[0]) / den;
    return [p1[0] + t * d1[0], p1[1] + t * d1[1]];
  }

  function pointSegDist(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
    let t = L2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
  }
  const orient = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  // do the closed segments ab and cd cross or touch?
  function segmentsMeet(a, b, c, d) {
    const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b);
    if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) return true;
    const on = (p, q, r) => Math.min(p[0], q[0]) <= r[0] && r[0] <= Math.max(p[0], q[0]) && Math.min(p[1], q[1]) <= r[1] && r[1] <= Math.max(p[1], q[1]);
    return (o1 === 0 && on(a, b, c)) || (o2 === 0 && on(a, b, d)) || (o3 === 0 && on(c, d, a)) || (o4 === 0 && on(c, d, b));
  }
  function segSegDist(a, b, c, d) {
    if (segmentsMeet(a, b, c, d)) return 0;
    return Math.min(pointSegDist(a, c, d), pointSegDist(b, c, d), pointSegDist(c, a, b), pointSegDist(d, a, b));
  }
  // even-odd ray casting
  function pointInRing(p, ring) {
    let c = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > p[1]) !== (yj > p[1]) && p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  }
  // inside the outline and outside every hole
  const pointInShape = (p, rings) => rings.reduce((c, r) => (pointInRing(p, r) ? !c : c), false);

  // pairs of edges of one ring that cross (neighbouring edges share a vertex and are skipped); [[i, j], ...]
  function selfCrossings(ring) {
    const n = ring.length, out = [];
    for (let i = 0; i < n; i++) {
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        if (segmentsMeet(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n])) out.push([i, j]);
      }
    }
    return out;
  }
  // the smallest distance between the edges of two rings, with where it is: { d, a: edge index in r1, b: in r2 }
  function ringDistance(r1, r2) {
    let best = { d: Infinity, a: -1, b: -1 };
    for (let i = 0; i < r1.length; i++) {
      const a0 = r1[i], a1 = r1[(i + 1) % r1.length];
      for (let j = 0; j < r2.length; j++) {
        const d = segSegDist(a0, a1, r2[j], r2[(j + 1) % r2.length]);
        if (d < best.d) best = { d, a: i, b: j };
      }
    }
    return best;
  }
  // whether an edge of one ring meets (crosses or touches) an edge of the other
  function ringsMeet(r1, r2) {
    for (let i = 0; i < r1.length; i++) {
      const a0 = r1[i], a1 = r1[(i + 1) % r1.length];
      for (let j = 0; j < r2.length; j++) if (segmentsMeet(a0, a1, r2[j], r2[(j + 1) % r2.length])) return true;
    }
    return false;
  }
  // from p to the nearest edge of any ring
  function distToRings(p, rings) {
    let d = Infinity;
    for (const r of rings) for (let i = 0; i < r.length; i++) d = Math.min(d, pointSegDist(p, r[i], r[(i + 1) % r.length]));
    return d;
  }
  // Where the edges of rings A run along an edge of rings B, parallel (within 8°) and between lo and hi away: the
  // stretches at least minLen long, [{ len, d (the median distance), at (a point of it) }]. Each edge of A is sampled
  // every 0.5; a sample counts when its nearest point on B lies inside an edge (not at a corner) parallel to its own.
  // A frontier keeps exactly gap, so lo = gap + tolerance finds a double line drawn by hand too wide
  function runsAlong(A, B, lo, hi, minLen) {
    const SIN = Math.sin(8 * Math.PI / 180), STEP = 0.5, out = [];
    const edges = [];
    for (const r of B) for (let i = 0; i < r.length; i++) edges.push([r[i], r[(i + 1) % r.length]]);
    let bx = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [a] of edges) bx = [Math.min(bx[0], a[0]), Math.min(bx[1], a[1]), Math.max(bx[2], a[0]), Math.max(bx[3], a[1])];
    for (const r of A) {
      const runs = [];
      let cur = null, first = true;
      const close = () => { if (cur) runs.push(cur); cur = null; first = false; };
      for (let i = 0; i < r.length; i++) {
        const a = r[i], b = r[(i + 1) % r.length], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
        if (!L || Math.max(a[0], b[0]) < bx[0] - hi || Math.min(a[0], b[0]) > bx[2] + hi || Math.max(a[1], b[1]) < bx[1] - hi || Math.min(a[1], b[1]) > bx[3] + hi) { close(); continue; }
        const N = Math.max(1, Math.ceil(L / STEP));
        for (let s = 0; s < N; s++) {
          const p = [a[0] + dx * (s + 0.5) / N, a[1] + dy * (s + 0.5) / N];
          let best = Infinity, bt = 0, be = null;
          for (const e of edges) {
            const ex = e[1][0] - e[0][0], ey = e[1][1] - e[0][1], L2 = ex * ex + ey * ey;
            const t = L2 ? Math.max(0, Math.min(1, ((p[0] - e[0][0]) * ex + (p[1] - e[0][1]) * ey) / L2)) : 0;
            const d = Math.hypot(p[0] - e[0][0] - t * ex, p[1] - e[0][1] - t * ey);
            if (d < best) { best = d; bt = t; be = [ex, ey, Math.sqrt(L2)]; }
          }
          const along = best > lo && best < hi && bt > 1e-6 && bt < 1 - 1e-6 && Math.abs(dx * be[1] - dy * be[0]) / L / be[2] < SIN;
          if (!along) { close(); continue; }
          if (!cur) cur = { len: 0, ds: [], at: [roundTo(p[0], 2), roundTo(p[1], 2)], head: first };
          cur.len += L / N; cur.ds.push(best);
        }
      }
      // a stretch over the ring's first vertex: its two halves are one
      if (cur && runs.length && runs[0].head) { const h = runs.shift(); cur.len += h.len; cur.ds.push(...h.ds); }
      close();
      for (const c of runs) if (c.len >= minLen - 1e-9) { c.ds.sort((x, y) => x - y); out.push({ len: c.len, d: c.ds[c.ds.length >> 1], at: c.at }); }
    }
    return out;
  }

  // ---------- frontiers ----------
  // a broken frontier reference: message in English (tools, CI), .ru in Russian (the editor)
  class FrontierError extends Error {
    constructor(en, ru) { super(en); this.ru = ru; }
  }

  // indices from vertex i to vertex j, forward, wrapping
  function run(n, i, j) {
    const out = [i];
    while (out[out.length - 1] !== j) out.push((out[out.length - 1] + 1) % n);
    return out;
  }

  // the master's side from label `from` to label `to`, offset by gap outwards: [{ p, d }] lines, one per edge
  function frontierLines(master, from, to, gap) {
    const P = master.points;
    if (P.some(isFollow)) throw new FrontierError(`territory "${master.id}" follows a neighbour itself and cannot lead a frontier`, `территория «${master.id}» сама повторяет соседа и не может вести фронтир`);
    const i = P.findIndex(p => labelOf(p) === from), j = P.findIndex(p => labelOf(p) === to);
    if (i < 0) throw new FrontierError(`territory "${master.id}" has no vertex labelled "${from}"`, `у территории «${master.id}» нет вершины с меткой «${from}»`);
    if (j < 0) throw new FrontierError(`territory "${master.id}" has no vertex labelled "${to}"`, `у территории «${master.id}» нет вершины с меткой «${to}»`);
    if (i === j) throw new FrontierError(`the frontier along "${master.id}" starts and ends at the same vertex "${from}"`, `фронтир по «${master.id}» начинается и кончается в одной вершине «${from}»`);
    const idx = run(P.length, i, j);
    const s = signedArea2(P) > 0 ? -1 : 1; // the outward normal, whichever way round the points go
    const lines = [];
    for (let k = 0; k + 1 < idx.length; k++) {
      const a = P[idx[k]], b = P[idx[k + 1]];
      const d = [b[0] - a[0], b[1] - a[1]], L = Math.hypot(d[0], d[1]);
      if (!L) throw new FrontierError(`territory "${master.id}" has two coinciding vertices on a frontier`, `у территории «${master.id}» две вершины фронтира совпадают`);
      const nx = -d[1] / L * s, ny = d[0] / L * s;
      lines.push({ p: [a[0] + nx * gap, a[1] + ny * gap], d });
    }
    return lines;
  }

  // A territory's list of points with its follow elements expanded, labels dropped: plain [[x, y], ...].
  // byId: territory id -> territory (raw, as in territories.json). Throws FrontierError on a broken reference.
  function expandRing(points, byId, gap, ownerId) {
    const n = points.length;
    const follows = [];
    points.forEach((p, k) => { if (isFollow(p)) follows.push(k); });
    if (!follows.length) return points.map(xy);
    const out = points.map(p => (isFollow(p) ? p : xy(p)));
    const repl = new Map(); // index of a follow element -> its points
    for (const k of follows) {
      const f = points[k];
      const master = byId[f.follow];
      if (!master) throw new FrontierError(`"${ownerId}" follows a territory that does not exist: "${f.follow}"`, `«${ownerId}» повторяет несуществующую территорию «${f.follow}»`);
      if (f.follow === ownerId) throw new FrontierError(`"${ownerId}" cannot follow itself`, `«${ownerId}» не может повторять саму себя`);
      const lines = frontierLines(master, f.from, f.to, gap);
      const at = d => points[(k + d + n) % n];
      const prevEnd = at(-1), prevOut = at(-2), nextEnd = at(1), nextOut = at(2);
      if (![prevEnd, prevOut, nextEnd, nextOut].every(isVertex)) {
        throw new FrontierError(`"${ownerId}" needs at least two plain vertices on each side of a frontier`, `у «${ownerId}» по обе стороны фронтира нужно хотя бы по две обычные вершины`);
      }
      // the follower walks the frontier backwards: its vertex before the element meets the master's last edge
      const slide = (end, outer, line) => {
        const pt = lineX(outer, [end[0] - outer[0], end[1] - outer[1]], line.p, line.d);
        return pt || line.p; // the follower's edge runs along the parallel: nothing to meet, take the master's corner
      };
      const first = slide(prevEnd, prevOut, lines[lines.length - 1]);
      const last = slide(nextEnd, nextOut, lines[0]);
      const mid = [];
      for (let m = lines.length - 1; m > 0; m--) {
        const pt = lineX(lines[m].p, lines[m].d, lines[m - 1].p, lines[m - 1].d);
        if (!pt) throw new FrontierError(`"${f.follow}" has two consecutive frontier edges on one line`, `у «${f.follow}» на фронтире два ребра подряд лежат на одной прямой`);
        mid.push(pt);
      }
      const r = p => [roundTo(p[0], 2), roundTo(p[1], 2)];
      out[(k - 1 + n) % n] = r(first);
      out[(k + 1) % n] = r(last);
      repl.set(k, mid.map(r));
    }
    const res = [];
    out.forEach((p, k) => { if (repl.has(k)) res.push(...repl.get(k)); else res.push(p); });
    return res;
  }

  // A ring's layout: { pts (as expandRing gives them), at (raw index -> index in pts; -1 for a follow element), runs
  // ([{ k, start, count, master }]: a follow element's corners are pts[start .. start + count - 1]) }. Throws as
  // expandRing does
  function ringLayout(points, byId, gap, ownerId) {
    const pts = expandRing(points, byId, gap, ownerId);
    const at = new Array(points.length).fill(-1), runs = [];
    let idx = 0;
    points.forEach((p, k) => {
      if (!isFollow(p)) { at[k] = idx++; return; }
      const count = frontierLines(byId[p.follow], p.from, p.to, gap).length - 1;
      runs.push({ k, start: idx, count, master: p.follow });
      idx += count;
    });
    return { pts, at, runs };
  }

  // ---------- frontiers: made and split (the editor; pure, so tests run them in Node) ----------
  const ringsOfT = t => [t.points, ...(t.holes || [])];
  const followersOfT = (territories, id) => territories.filter(t => t.id !== id && ringsOfT(t).some(r => r.some(p => isFollow(p) && p.follow === id)));
  // how far apart two closed rings are at most (both ways; each edge sampled at quarters)
  function ringShift(r1, r2) {
    const far = (A, B) => {
      let m = 0;
      for (let i = 0; i < A.length; i++) {
        const a = A[i], b = A[(i + 1) % A.length];
        for (let s = 0; s < 4; s++) m = Math.max(m, distToRings([a[0] + (b[0] - a[0]) * s / 4, a[1] + (b[1] - a[1]) * s / 4], [B]));
      }
      return m;
    };
    return Math.max(far(r1, r2), far(r2, r1));
  }
  const slug = s => String(s).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  // A new label for the vertex at p: the nearest system's id (within 80), with the side of the system it lies on
  // («galilei-s») and a number when that is taken too; f1, f2, … with no system near. taken: a Set of labels
  function frontierLabel(p, systems, taken) {
    let best = null, bd = 80;
    for (const s of systems || []) { const d = Math.hypot(s.x - p[0], s.y - p[1]); if (d < bd) { bd = d; best = s; } }
    const base = best ? slug(best.id) : '';
    if (base) {
      if (!taken.has(base)) return base;
      const dirs = ['e', 'se', 's', 'sw', 'w', 'nw', 'n', 'ne']; // y down: south is +y
      const side = base + '-' + dirs[((Math.round(Math.atan2(p[1] - best.y, p[0] - best.x) / (Math.PI / 4)) % 8) + 8) % 8];
      if (!taken.has(side)) return side;
      for (let i = 2; ; i++) if (!taken.has(side + '-' + i)) return side + '-' + i;
    }
    for (let i = 1; ; i++) if (!taken.has('f' + i)) return 'f' + i;
  }

  // Making a frontier («Сделать двойной линией»): territory followerId's outline between its vertices i and j (raw
  // indices of points, either order: of the two sides between them, the one that runs along a neighbour) becomes a
  // follow element of the neighbour found there, gap or so away (up to opts.maxDistance, 3 gap: a double line drawn
  // by hand comes out wider). i and j stay as plain vertices: the frontier's ends. The master's vertices at the ends
  // of its side get labels (theirs, if they have one; new ones by frontierLabel, opts.systems: [{ id, x, y }]).
  // { ok: true, follower, master (the territories as they become), masterId, from, to (labels), added (new labels),
  // shift (how far the follower's border moves, at most), before, after (the follower's side as drawn, now and then),
  // side (the master's side), reversed (the follower's points went the other way round and are reversed) } or
  // { ok: false, en, ru } (why not)
  function frontierMake(territories, followerId, i, j, gap, opts = {}) {
    const byId = {};
    for (const t of territories) byId[t.id] = t;
    const no = (rank, en, ru) => ({ ok: false, rank, en, ru });
    const F = byId[followerId];
    if (!F) return no(0, `no territory "${followerId}"`, `нет территории «${followerId}»`);
    const fname = F.name || F.id, nm = t => t.name || t.id;
    const raw0 = F.points, n = raw0.length;
    if (i === j || !isVertex(raw0[i]) || !isVertex(raw0[j])) return no(0, 'pick two different vertices of the outline', 'выберите две разные вершины контура');
    const leads = followersOfT(territories, F.id);
    if (leads.length) return no(0, `"${F.id}" leads a frontier itself (${leads.map(t => t.id).join(', ')}): a leading border cannot follow`,
      `за границей «${fname}» уже следует ${leads.map(t => `«${nm(t)}»`).join(', ')}: ведущая граница сама соседа не повторяет`);
    let cur;
    try { cur = expandRing(raw0, byId, gap, F.id); } catch (e) { return no(0, e.message, e.ru || e.message); }
    const maxD = opts.maxDistance || 3 * gap, COS = Math.cos(8 * Math.PI / 180);
    const hasFollow = raw0.some(isFollow);
    const area = Math.sign(signedArea2(cur));
    // master edge k that follower edge u -> v runs along, outside it and the other way round: -1 for none
    const edgeMatch = (u, v, P, sg) => {
      const df = [v[0] - u[0], v[1] - u[1]], Lf = Math.hypot(df[0], df[1]);
      if (!Lf) return -2; // two vertices in one place: takes its neighbour's
      let best = -1, bOver = false, bd = Infinity, bo = -Infinity;
      for (let k = 0; k < P.length; k++) {
        const a = P[k], b = P[(k + 1) % P.length], d = [b[0] - a[0], b[1] - a[1]], L = Math.hypot(d[0], d[1]);
        if (!L) continue;
        const t = [d[0] / L, d[1] / L], nr = [-t[1] * sg, t[0] * sg];
        if ((df[0] * t[0] + df[1] * t[1]) / Lf > -COS) continue;
        const du = (u[0] - a[0]) * nr[0] + (u[1] - a[1]) * nr[1], dv = (v[0] - a[0]) * nr[0] + (v[1] - a[1]) * nr[1];
        if (Math.min(du, dv) < gap / 2 || Math.max(du, dv) > maxD) continue;
        const pu = (u[0] - a[0]) * t[0] + (u[1] - a[1]) * t[1], pv = (v[0] - a[0]) * t[0] + (v[1] - a[1]) * t[1];
        const ov = Math.min(Math.max(pu, pv), L) - Math.max(Math.min(pu, pv), 0);
        if (ov < -maxD) continue;
        const dist = (du + dv) / 2, over = ov > 1e-6;
        // overlapping edges before the others, then the nearest; of the others the least far off
        if (over ? (!bOver || dist < bd) : (!bOver && ov > bo)) { best = k; bOver = over; bd = dist; bo = ov; }
      }
      return best;
    };
    let fail = no(0, 'this side does not run along a neighbouring border', `этот участок не идёт вдоль соседней границы (на расстоянии около ${gap})`);
    const better = f => { if (f.rank > fail.rank) fail = f; };
    const oks = [];
    for (const [s0, e0] of [[i, j], [j, i]]) {
      const inner0 = [];
      for (let k = (s0 + 1) % n; k !== e0; k = (k + 1) % n) inner0.push(k);
      if (inner0.some(k => isFollow(raw0[k]))) { better(no(1, 'this side already follows a neighbour', 'на этом участке уже есть двойная линия')); continue; }
      const outside = n - inner0.length - 2;
      if (outside < 1 || !isVertex(raw0[(s0 - 1 + n) % n]) || !isVertex(raw0[(e0 + 1) % n])) {
        better(no(1, 'the follower needs two plain vertices on each side of a frontier', `у «${fname}» по обе стороны участка нужно хотя бы по две обычные вершины`));
        continue;
      }
      for (const M of territories) {
        if (M.id === F.id || !Array.isArray(M.points)) continue;
        let P;
        try { P = expandRing(M.points, byId, gap, M.id); } catch (e) { continue; }
        if (P.length < 3) continue;
        const mArea = Math.sign(signedArea2(P)), rev = mArea !== area;
        // the follower walks the frontier against the master: with the other order of points it is reversed
        const raw = rev ? raw0.slice().reverse() : raw0, r = k => n - 1 - k;
        const s = rev ? r(e0) : s0, e = rev ? r(s0) : e0;
        const inner = [];
        for (let k = (s + 1) % n; k !== e; k = (k + 1) % n) inner.push(k);
        const Q = [s, ...inner, e].map(k => xy(raw[k]));
        const sg = mArea > 0 ? -1 : 1;
        const J = [];
        for (let q = 0; q + 1 < Q.length; q++) J.push(edgeMatch(Q[q], Q[q + 1], P, sg));
        const j0 = J.find(x => x >= 0);
        for (let q = 0; q < J.length; q++) if (J[q] === -2) J[q] = q ? J[q - 1] : j0 === undefined ? -1 : j0;
        const got = J.filter(x => x >= 0).length;
        if (got < J.length) {
          if (got) better(no(2 + got / J.length, `the side runs along "${M.id}" only in part`, `участок идёт вдоль «${nm(M)}» не целиком: часть его дальше ${maxD} от соседа или не параллельна ему`));
          continue;
        }
        if (M.points.some(isFollow)) { better(no(3, `"${M.id}" follows a neighbour itself and cannot lead a frontier`, `«${nm(M)}» сама повторяет соседа: вести двойную линию может только граница, которая ни за кем не следует`)); continue; }
        if (rev && hasFollow) { better(no(3, `"${F.id}" goes round the other way than "${M.id}"`, `вершины «${fname}» идут в другую сторону, чем у «${nm(M)}», а развернуть их нельзя: у «${fname}» уже есть двойная линия`)); continue; }
        // the master's side: edges J[last] .. J[0] forward, each step back along the follower one edge or more
        const m = P.length;
        let span = 0, okOrder = true;
        for (let q = 0; q + 1 < J.length; q++) {
          const st = ((J[q] - J[q + 1]) % m + m) % m;
          if (st > m / 2) okOrder = false;
          span += st;
        }
        if (!okOrder || span + 1 >= m) { better(no(3, `the side does not follow "${M.id}"'s border in order`, `участок не повторяет границу «${nm(M)}» по порядку: его концы должны быть там, где граница подходит к соседу и где отходит от него`)); continue; }
        const mf = J[J.length - 1], mt = (J[0] + 1) % m;
        // labels on the master's ends: its own, or new
        const taken = new Set(ringsOfT(M).flatMap(rr => rr.map(labelOf).filter(Boolean)));
        const added = [];
        const labelAt = k => {
          const l = labelOf(M.points[k]);
          if (l) return l;
          const nl = frontierLabel(M.points[k], opts.systems, taken);
          taken.add(nl); added.push(nl);
          return nl;
        };
        const from = labelAt(mf), to = labelAt(mt);
        const nM = Object.assign({}, M, { points: M.points.map((p, k) => (k === mf ? [p[0], p[1], from] : k === mt ? [p[0], p[1], to] : p)) });
        const f = { follow: M.id, from, to };
        const innerSet = new Set(inner), pts = [];
        raw.forEach((p, k) => {
          if (innerSet.has(k)) { if (k === inner[0]) pts.push(f); return; }
          pts.push(p);
          if (!inner.length && k === s) pts.push(f);
        });
        const nF = Object.assign({}, F, { points: pts });
        const by2 = Object.assign({}, byId, { [M.id]: nM, [F.id]: nF });
        let L;
        try {
          // a frontier's end on the line of its own side: nowhere to slide to
          const lines = frontierLines(nM, from, to, gap);
          const flat = (a, b, line) => {
            const d = [b[0] - a[0], b[1] - a[1]], Ld = Math.hypot(d[0], d[1]), Ll = Math.hypot(line.d[0], line.d[1]);
            return !Ld || Math.abs(d[0] * line.d[1] - d[1] * line.d[0]) / Ld / Ll < 0.05;
          };
          if (flat(raw[(s - 1 + n) % n], raw[s], lines[lines.length - 1]) || flat(raw[(e + 1) % n], raw[e], lines[0])) {
            better(no(4, 'an end of the side lies on the line of the double line: pick the vertex where the border turns away from the neighbour',
              'конец участка лежит на одной прямой с двойной линией: выберите вершину, где граница отходит от соседа'));
            continue;
          }
          L = ringLayout(pts, by2, gap, F.id);
        } catch (err) { better(no(4, err.message, err.ru || err.message)); continue; }
        const shift = ringShift(cur, L.pts);
        if (shift > maxD) { better(no(4, `the border would move by ${shift.toFixed(1)}`, `граница сдвинулась бы на ${shift.toFixed(1)}: участок слишком далеко от соседа`)); continue; }
        const run0 = L.runs.find(x => x.master === M.id && pts[x.k] === f);
        const a = L.at[(run0.k - 1 + pts.length) % pts.length], b = L.at[(run0.k + 1) % pts.length];
        const after = [L.pts[a], ...L.pts.slice(run0.start, run0.start + run0.count), L.pts[b]];
        const side = [];
        for (let k = mf; ; k = (k + 1) % m) { side.push(P[k]); if (k === mt) break; }
        oks.push({ ok: true, follower: nF, master: nM, masterId: M.id, from, to, added, shift, before: Q, after, side, reversed: rev, replaced: inner.length });
      }
    }
    if (!oks.length) { const { rank, ...f } = fail; return f; }
    oks.sort((a, b) => a.shift - b.shift || a.replaced - b.replaced);
    return oks[0];
  }

  // Splitting a frontier («Разделить»): territory followerId's follow element k (raw index in points) becomes the
  // points it expands to, as plain vertices (the ends too: where they slid to); the master's labels no frontier uses
  // any more go. { follower, master, masterId, removed (labels), count (vertices it became) }; throws FrontierError
  function frontierSplit(territories, followerId, k, gap) {
    const byId = {};
    for (const t of territories) byId[t.id] = t;
    const F = byId[followerId], raw = F && F.points, f = raw && raw[k];
    if (!isFollow(f)) throw new FrontierError(`"${followerId}" has no frontier at ${k}`, `у «${followerId}» нет двойной линии в элементе ${k + 1}`);
    const L = ringLayout(raw, byId, gap, F.id), n = raw.length, run0 = L.runs.find(x => x.k === k);
    const r2 = v => roundTo(v, 2);
    const keep = (p, q) => (labelOf(p) ? [r2(q[0]), r2(q[1]), p[2]] : [r2(q[0]), r2(q[1])]);
    const prev = (k - 1 + n) % n, next = (k + 1) % n;
    const pts = [];
    raw.forEach((p, i) => {
      if (i === k) for (let c = 0; c < run0.count; c++) pts.push(keep([], L.pts[run0.start + c]));
      else if (i === prev || i === next) pts.push(keep(p, L.pts[L.at[i]]));
      else pts.push(p);
    });
    const nF = Object.assign({}, F, { points: pts });
    const rest = territories.map(t => (t.id === F.id ? nF : t));
    const used = l => rest.some(t => ringsOfT(t).some(r => r.some(p => isFollow(p) && p.follow === f.follow && (p.from === l || p.to === l))));
    const removed = [f.from, f.to].filter((l, idx, a) => a.indexOf(l) === idx && !used(l));
    const M = byId[f.follow];
    const nM = removed.length ? Object.assign({}, M, { points: M.points.map(p => (removed.includes(labelOf(p)) ? [p[0], p[1]] : p)) }) : M;
    return { follower: nF, master: nM, masterId: M.id, removed, count: run0.count + 2 };
  }

  return {
    roundTo, isVertex, isFollow, labelOf, signedArea2, lineX, pointSegDist, segmentsMeet, segSegDist,
    pointInRing, pointInShape, selfCrossings, ringDistance, ringsMeet, distToRings, runsAlong, frontierLines, expandRing, FrontierError,
    ringLayout, ringShift, frontierLabel, frontierMake, frontierSplit,
  };
});
