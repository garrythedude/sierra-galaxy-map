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
   direction. A port of even_borders.py, the old Python build step this replaced; the numbers come out the same, to 0.1.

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
  // from p to the nearest edge of any ring
  function distToRings(p, rings) {
    let d = Infinity;
    for (const r of rings) for (let i = 0; i < r.length; i++) d = Math.min(d, pointSegDist(p, r[i], r[(i + 1) % r.length]));
    return d;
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
      const r = p => [roundTo(p[0]), roundTo(p[1])];
      out[(k - 1 + n) % n] = r(first);
      out[(k + 1) % n] = r(last);
      repl.set(k, mid.map(r));
    }
    const res = [];
    out.forEach((p, k) => { if (repl.has(k)) res.push(...repl.get(k)); else res.push(p); });
    return res;
  }

  return {
    roundTo, isVertex, isFollow, labelOf, signedArea2, lineX, pointSegDist, segmentsMeet, segSegDist,
    pointInRing, pointInShape, selfCrossings, ringDistance, distToRings, frontierLines, expandRing, FrontierError,
  };
});
