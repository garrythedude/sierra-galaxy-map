/* Galactic map of SierraBay12 — the WebGL2 map core. No dependencies.
   The map itself: drawing, camera, zoom and what is under the pointer. It knows nothing of the page around it (no
   elements of its own, no address, no panels, no links): that is the shell's part (js/site-shell.js), which in turn
   never touches WebGL.

   MapCore.create(canvas, data, options) -> map, or null when WebGL2 is missing or fails to start
     canvas    the <canvas> to draw into; its buffer follows its CSS box × devicePixelRatio
     data      the map data (window.MAP_DATA: MapData.assemble() of data/*.json, js/data.js)
     options   antialias  multisampling on top of the shaders' own edge antialiasing (default true); never used when
                          WebGL2 runs in software
               input      the element that takes wheel, pointer and click input (default canvas.parentElement); it gets
                          the class `dragging` during a drag and data-hit="system" | "territory" under the pointer
               motion     decorative motion and eased camera moves (default: unless prefers-reduced-motion)
               font       CSS font-family of the map's text (default 'monospace'); must be loaded before create()
               inset      what of the canvas is covered at its sides, as setInset() takes it (default: nothing)
               pulse      which systems pulse, as setPulse() takes it (default null: the capitals)
               decorFps   at most so many frames a second while nothing but the markers' animation asks for them
                          (default: no limit; in software never more than 10); input, camera moves and fades are drawn
                          at the screen's full rate
   MapCore.drawMarker(ctx, node, font)     a marker's still look on a Canvas2D context, CSS px about its origin
   MapCore.frameDue(now, last, fps)        decorFps's pacing: whether to draw the frame at `now` when the last one drawn
                                           was at `last` (ms)
   MapCore.quality(renderer, options)      -> { antialias, decorFps, maxFps } as create() uses them with WebGL2 of this name
                                           (UNMASKED_RENDERER_WEBGL); 0: no limit

   commands
     zoomIn(), zoomOut(), reset()
     flyTo(x, y, k, ms = 750, done)        to a map point and zoom; done() on landing. The point lands in the middle of
                                           the part in sight (setInset())
     flyTo(id, k = 3, ms = 800, done)      to a system, zoomed in to at least k; false if there is none
     stop()                                stops a fly-to or eased zoom; its done() is not called
     setLayers({ labels, gateways, territories, markup })   a key left out stays; a hidden layer takes no pointer
     highlight({ systems, faction })       systems drawn lit (ids); the faction whose territories get the second
                                           tint (null: none). A key left out stays
     focus({ faction, systems })           the legend filters: what is left out steps back; null: no filter
     select({ system, territory })         the one whose card is open: drawn lit, kept through a focus
     setPulse(systems)                     which systems pulse: { id: true | '#rrggbb' }, true for the marker's own
                                           colour; {}: none; null: the capitals (the default). A capital left out keeps
                                           its emblem and its turning spokes. Unknown ids are ignored. Kept through
                                           setData(). Idle, or without `motion`, the listed systems wear a still ring
                                           instead, wider than the white one of a lit system; the default capitals none
     setInset({ left, right })             how much of the canvas is under the page's panels, CSS px. The view stays where
                                           it is; the commands that move it and view() go by the part in sight
     hitAt(clientX, clientY)               -> { kind: 'system' | 'territory' | null, id }
     inTerritory(id, x, y)                 whether a map point is inside a territory (evenodd)
     mapToScreen(x, y)                     -> { x, y } in client px
     screenOf(id)                          -> a system's marker in client px, or null
     view()                                -> { x, y, k }: the map point in the middle of the part in
                                           sight (setInset()), CSS px per map unit
     fitK()                                -> k of the whole-map view, reset()
     ready()                               -> a promise: the factions' flags, which come after the first frame, are in the
                                           next one drawn
     toMap(clientX, clientY)               -> { x, y }: the map point under a point on screen
     on(name, fn), off(name, fn)

   changing the data (the editor)
     setData(data)                         draws new map data (as `data` in create()); the view, the lit, focused and
                                           selected objects (by id) and the layers stay. Rebuilds every layer's data:
                                           tens of milliseconds, so not for every frame of a drag
     moveSystem(id, x, y)                  the cheap path for a drag: moves one system's marker, label and gateways
                                           (map units, as in the data) without rebuilding the rest. It moves the node
                                           in the data given to create() / setData() too
     setTerritoryRings({ id: rings })      the cheap path for a border drag: new rings for some territories (outline
                                           first, then holes; plain [x, y], frontiers expanded, as `points` and
                                           `holes` of the data). Rebuilds the tints and double borders only (about a
                                           millisecond); the flags keep the shapes they were baked with until the
                                           next setData(). It changes the territories in the data given too
     limits                                { territories }: the most territories the map can draw
     setPress(fn)                          fn(e) is asked on every primary press (left button, a finger, a pen) on the
                                           map, e: { kind, id, clientX, clientY, pointerId, pointerType, shiftKey,
                                           altKey, ctrlKey, metaKey }; when it returns true the press is the caller's
                                           (the map neither pans nor pinches with that pointer). null: none

   events
     'view'   { x, y, k }   the view or the canvas size changed; at most once per drawn frame, after drawing
     'hover'  { kind, id, clientX, clientY, pointerType }   what is under the pointer changed (nothing while a drag
              or pinch moves the map; a touch or pen is told on press and leaves on release)
     'click'  { kind, id, x, y, clientX, clientY, detail, ctrlKey, metaKey, shiftKey, altKey }   a click on the map,
              except the one a drag ends with
     'frame'  { t, dt, drawn }   each frame of the loop
   A double click zooms ×2 about the pointer, except on a system, label or territory. */
(() => {
  'use strict';

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  // '#rrggbb' -> [r, g, b] in 0..1
  const rgb = hex => { const n = parseInt(hex.slice(1), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };

  // ---------- style ----------
  // widths and dashes in CSS px on screen (constant at any zoom), positions in map units
  const BG = '#05060a'; // var(--bg)
  const MARKUP = { // [colour, width, opacity]
    plate: ['#1b2233', 1, 1],
    gridMinor: ['#2a1a08', 1, 0.55],
    gridMajor: ['#0f5a1a', 1, 0.7],
    axis: ['#1d8f2c', 1, 0.38],
    ring: ['#ffc400', 1, 0.3],
    scaleTick: ['#ffd800', 1.5, 0.75],
  };
  // territories: the tint, the border's line and the gap over it, and the dotted variant
  const TERR = {
    fillOpacity: 0.09,
    line: { width: 4.2, opacity: 0.95, join: 'round', dash: null },
    gap: { width: 1.6, join: 'round' },
    dashedLine: { width: 4.6, opacity: 1, join: 'miter', dash: [2.4, 2.4] },
    dashedGap: { width: 1.4, join: 'round' },
  };
  // the six background glows: [cx, cy, r, 'r,g,b', alpha]
  const NEB = [[790, 640, 260, '255,16,48', 0.16], [600, 600, 330, '255,122,0', 0.11], [220, 560, 230, '42,163,201', 0.10],
    [1000, 230, 300, '212,208,0', 0.07], [910, 470, 120, '122,60,255', 0.10], [430, 800, 120, '255,122,0', 0.11]];
  // the starfield: depths and colours
  const STAR_D = [0.08, 0.18, 0.35], STAR_C = ['#ffffff', '#ffd9a8', '#a8c8ff'];
  // gateways: the width in CSS px, and per kind [colour, dash and gap in CSS px, opacity];
  // a stub keeps its kind's colour and dashes at an opacity of its own
  const GW = { width: 1.4, stubOpacity: 0.28,
    working: ['#6a3cff', [2, 3], 1], closed: ['#ff2f3a', [2, 3], 0.9], unstable: ['#ffa502', [2, 4], 0.5] };
  // system markers' colours
  const TYPE_COLOR = {
    populated: '#c040ff', empty: '#54ff65', known: '#ffffff', dead: '#ff6a00',
    blackhole: '#ff3b3b', gestalt: '#ff2a2a', unknown: '#c3c3c3', dyson: '#ff3b3b',
  };
  // a lit marker's glow: two Gaussian blurs (sigma, CSS px), as CSS drop-shadow(0 0 3px) drop-shadow(0 0 6px)
  const GLOW_SIGMA = [3, 6];
  const GLOW_REACH = 3 * (GLOW_SIGMA[0] + GLOW_SIGMA[1]); // how far the glow reaches past the marker, CSS px
  // the white ring of a lit system: radius by kind, stroke width, opacity
  const RING_HOVER = { small: 7.5, big: 10, width: 1, opacity: 0.8 };
  // fades of a system's opacity and of its ring, ms; a dimmed system's opacity
  const DIM_MS = 300, RING_MS = 200, DIM_OPACITY = 0.25;
  // the highlighted faction's second tint (.121 over the .09 tint: .2 together) and its fade, ms
  const HL_OPACITY = 0.121, HL_MS = 250;
  // what a legend focus leaves out steps back to: the highlight tint (×), the gateways, the nebulae, other flags
  const FOCUS = { hl: 0.25, gateways: 0.35, nebulae: 0.35, flags: 0.1 };
  // hit radii of systems, CSS px (ordinary systems and gestalts, the rest), and the width of a territory border's band
  const HIT_R = { small: 9, big: 12 }, TERR_HIT_W = 4.2;
  // close pairs, spread apart on screen while closer than `gap` px: Luyten's Star and Procyon (7 units), Qo'lao and Xi'krro (4)
  const ROWS = [
    { ids: ['luytens-star', 'procyon'], fixed: 'procyon', gap: 14 },
    { ids: ['qolao', 'xikrro'], fixed: 'xikrro', gap: 14 },
  ];
  // CSS `ease` timing (the intro fade and tr())
  const ease = (() => {
    const x1 = 0.25, y1 = 0.1, x2 = 0.25, y2 = 1;
    const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
    const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    const X = t => ((ax * t + bx) * t + cx) * t, Y = t => ((ay * t + by) * t + cy) * t;
    return x => {
      if (x <= 0) return 0;
      if (x >= 1) return 1;
      let lo = 0, hi = 1, t = x;
      for (let i = 0; i < 24; i++) { // bisection: plenty for an opacity
        if (X(t) < x) lo = t; else hi = t;
        t = (lo + hi) / 2;
      }
      return Y(t);
    };
  })();

  // ---------- geometry (built once, on the CPU) ----------
  // territory points are pixel indices of the source image: drawn at their centres, +0.5
  const shift = r => r.map(([x, y]) => [x + 0.5, y + 0.5]);
  const same = (a, b) => a[0] === b[0] && a[1] === b[1];
  const area2 = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const signedArea = r => r.reduce((s, p, i) => { const q = r[(i + 1) % r.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;

  // Territories are filled from triangles made once by ear clipping, holes bridged into the outline (the polygons
  // are tiny, so O(n^3) costs well under a millisecond; a stencil even-odd fill would cost two passes every frame)
  function crosses(a, b, c, d) { // segments ab and cd cross inside both (touching at an end does not count)
    const d1 = area2(a, b, c), d2 = area2(a, b, d), d3 = area2(c, d, a), d4 = area2(c, d, b);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
  }
  function onSeg(p, a, b) { // p on segment ab, strictly between its ends
    if (same(p, a) || same(p, b) || Math.abs(area2(a, b, p)) > 1e-9) return false;
    return Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);
  }
  // a hole joined to the outline by the shortest segment between them that crosses no edge and passes through no vertex
  function bridge(poly, hole, others) {
    const rings = [poly, hole, ...others];
    let best = null, bestD = Infinity;
    for (let i = 0; i < poly.length; i++) for (let j = 0; j < hole.length; j++) {
      const a = poly[i], b = hole[j], d = (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
      if (d >= bestD) continue;
      let ok = true;
      for (const r of rings) {
        for (let k = 0; k < r.length && ok; k++) {
          const c = r[k], e = r[(k + 1) % r.length];
          if (crosses(a, b, c, e) || onSeg(c, a, b)) ok = false;
        }
        if (!ok) break;
      }
      if (ok) { best = [i, j]; bestD = d; }
    }
    if (!best) throw new Error('triangulate: no bridge to a hole');
    const [i, j] = best;
    const hr = hole.slice(j).concat(hole.slice(0, j + 1)); // round the hole from j back to j
    return poly.slice(0, i + 1).concat(hr, poly.slice(i));
  }
  const inTri = (p, a, b, c) => area2(a, b, p) >= 0 && area2(b, c, p) >= 0 && area2(c, a, p) >= 0;
  // an outline with holes (rings of [x, y], either orientation) -> flat [x0, y0, x1, y1, ...] triangle corners
  function triangulate(outer, holes) {
    let poly = signedArea(outer) > 0 ? outer.slice() : outer.slice().reverse();
    const hs = holes.map(r => (signedArea(r) < 0 ? r.slice() : r.slice().reverse()));
    hs.sort((a, b) => Math.max(...b.map(p => p[0])) - Math.max(...a.map(p => p[0])));
    hs.forEach((r, i) => { poly = bridge(poly, r, hs.slice(i + 1)); });
    const out = [], idx = poly.map((p, i) => i);
    let guard = 0;
    while (idx.length > 3 && guard++ < 10000) {
      let clipped = false;
      for (let n = 0; n < idx.length; n++) {
        const ip = idx[(n + idx.length - 1) % idx.length], ic = idx[n], inx = idx[(n + 1) % idx.length];
        const a = poly[ip], b = poly[ic], c = poly[inx], ar = area2(a, b, c);
        if (Math.abs(ar) < 1e-9) { idx.splice(n, 1); clipped = true; break; } // collinear: dropped, no triangle
        if (ar < 0) continue; // reflex
        let empty = true; // no other vertex in or on it; the bridge's duplicated vertices sit exactly on its corners
        for (const iv of idx) {
          if (iv === ip || iv === ic || iv === inx) continue;
          const v = poly[iv];
          if (same(v, a) || same(v, b) || same(v, c)) continue;
          if (inTri(v, a, b, c)) { empty = false; break; }
        }
        if (!empty) continue;
        out.push(a[0], a[1], b[0], b[1], c[0], c[1]);
        idx.splice(n, 1);
        clipped = true;
        break;
      }
      if (!clipped) { // not a simple polygon after all: clip anyway rather than loop forever
        console.warn('triangulate: no ear found, forcing one');
        const [a, b, c] = idx.slice(0, 3).map(i => poly[i]);
        out.push(a[0], a[1], b[0], b[1], c[0], c[1]);
        idx.splice(1, 1);
      }
    }
    if (idx.length === 3) {
      const [a, b, c] = idx.map(i => poly[i]);
      if (Math.abs(area2(a, b, c)) >= 1e-9) out.push(a[0], a[1], b[0], b[1], c[0], c[1]);
    }
    return out;
  }

  // Lines: a polyline becomes triangles whose corners sit on the line and are pushed out sideways in the vertex
  // shader by a width in screen pixels, so it keeps its width on screen at any zoom.
  // Per vertex (STROKE_FLOATS floats):
  //   pos.xy  the point on the line (map units)
  //   ext.xy  direction and length of the push, in units of `e` (half the width plus the antialiasing margin)
  //   side    distance from the centre line in units of e (-1..1): the fragment shader's antialiased edge
  //   dist    distance along the line at pos (map units): dashes, ends
  //   along   extra distance along the line in units of e (the end pieces reach e past the ends)
  //   len     the whole line's length (map units), 0 for a closed ring (no ends)
  //   max     the farthest the vertex may be pushed (map units): an inner miter is held within the shorter
  //           neighbouring segment, so short segments at a low zoom do not fold the strip over itself
  // Each segment is two quads (outer half, inner half) meeting at the centre line; at a corner they share an inner
  // miter point and, outside, a miter point or a fan (round join, or bevel past the miter limit). The pieces do not
  // overlap, so a line with opacity < 1 is not darker at its joins; drawLine() also stencils each line, which
  // catches the overlaps left where segments are shorter than the line is wide
  const STROKE_FLOATS = 9, FAR = 1e9, MITER_LIMIT = 4; // SVG's default stroke-miterlimit
  function stroke(out, ptsIn, closed, join) {
    const pts = [];
    for (const p of ptsIn) if (!pts.length || !same(p, pts[pts.length - 1])) pts.push(p);
    if (closed && pts.length > 2 && same(pts[0], pts[pts.length - 1])) pts.pop();
    const n = pts.length;
    if (n < 2) return 0;
    const m = closed ? n : n - 1, segs = [];
    let total = 0;
    for (let i = 0; i < m; i++) {
      const a = pts[i], b = pts[(i + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
      const d = [dx / L, dy / L];
      segs.push({ a, b, d, nrm: [-d[1], d[0]], L, s0: total });
      total += L;
    }
    const len = closed ? 0 : total, start = out.length;
    const V = (p, ext, side, dist, along, max = FAR) => out.push(p[0], p[1], ext[0], ext[1], side, dist, along, len, max);
    const joints = new Array(n); // the corner pieces at vertex j, for the segment arriving (prev) and leaving (next)
    for (let j = 0; j < n; j++) {
      if (!closed && (j === 0 || j === n - 1)) continue;
      const prev = segs[(j - 1 + m) % m], next = segs[j % m];
      const cross = prev.d[0] * next.d[1] - prev.d[1] * next.d[0];
      const dot = prev.d[0] * next.d[0] + prev.d[1] * next.d[1];
      const J = { p: pts[j], fan: null };
      if (Math.abs(cross) < 1e-9 && dot > 0) { // straight on
        const plus = { ext: next.nrm, side: 1 }, minus = { ext: [-next.nrm[0], -next.nrm[1]], side: -1 };
        J.prev = J.next = { plus, minus };
        joints[j] = J;
        continue;
      }
      let mx = prev.nrm[0] + next.nrm[0], my = prev.nrm[1] + next.nrm[1];
      const ml0 = Math.hypot(mx, my), sIn = cross > 0 ? 1 : -1; // the side the line turns to: +1 is nrm's
      let inner, ml;
      if (ml0 < 1e-6) { inner = { ext: [0, 0], side: 0, max: 0 }; ml = Infinity; } // a U-turn
      else {
        mx /= ml0; my /= ml0;
        ml = 1 / (mx * next.nrm[0] + my * next.nrm[1]); // miter length in half-widths
        inner = { ext: [mx * ml * sIn, my * ml * sIn], side: sIn, max: Math.min(prev.L, next.L) };
      }
      const outerOf = s => ({ ext: [-sIn * s.nrm[0], -sIn * s.nrm[1]], side: -sIn });
      let po, no;
      if (join === 'miter' && ml <= MITER_LIMIT) po = no = { ext: [-sIn * mx * ml, -sIn * my * ml], side: -sIn };
      else {
        po = outerOf(prev); no = outerOf(next);
        // round: a fan of steps of at most 22.5 degrees; a miter past the limit becomes a bevel (one step)
        const a0 = Math.atan2(po.ext[1], po.ext[0]);
        let da = Math.atan2(no.ext[1], no.ext[0]) - a0;
        while (da > Math.PI) da -= 2 * Math.PI;
        while (da < -Math.PI) da += 2 * Math.PI;
        const steps = join === 'round' ? Math.max(1, Math.ceil(Math.abs(da) / (Math.PI / 8))) : 1;
        J.fan = [];
        for (let s = 0; s <= steps; s++) {
          const a = a0 + da * s / steps;
          J.fan.push(s === 0 ? po.ext : s === steps ? no.ext : [Math.cos(a), Math.sin(a)]);
        }
        J.fanSide = -sIn;
      }
      const pick = o => (sIn > 0 ? { plus: inner, minus: o } : { plus: o, minus: inner });
      J.prev = pick(po); J.next = pick(no);
      joints[j] = J;
    }
    for (let i = 0; i < m; i++) {
      const s = segs[i], j0 = i, j1 = (i + 1) % n, d = s.d, nr = s.nrm, d0 = s.s0, d1 = s.s0 + s.L;
      let A, B; // [plus, centre, minus] at both ends: [point, ext, side, dist, along, max]
      if (!closed && j0 === 0) { // the start: reaches e back along the line, cut in the fragment shader
        A = [[s.a, [nr[0] - d[0], nr[1] - d[1]], 1, d0, -1], [s.a, [-d[0], -d[1]], 0, d0, -1], [s.a, [-nr[0] - d[0], -nr[1] - d[1]], -1, d0, -1]];
      } else {
        const c = joints[j0].next;
        A = [[s.a, c.plus.ext, c.plus.side, d0, 0, c.plus.max], [s.a, [0, 0], 0, d0, 0], [s.a, c.minus.ext, c.minus.side, d0, 0, c.minus.max]];
      }
      if (!closed && j1 === n - 1) { // the end
        B = [[s.b, [nr[0] + d[0], nr[1] + d[1]], 1, d1, 1], [s.b, d, 0, d1, 1], [s.b, [-nr[0] + d[0], -nr[1] + d[1]], -1, d1, 1]];
      } else {
        const c = joints[j1].prev;
        B = [[s.b, c.plus.ext, c.plus.side, d1, 0, c.plus.max], [s.b, [0, 0], 0, d1, 0], [s.b, c.minus.ext, c.minus.side, d1, 0, c.minus.max]];
      }
      const v = c => V(c[0], c[1], c[2], c[3], c[4], c[5]);
      v(A[0]); v(A[1]); v(B[0]); v(A[1]); v(B[1]); v(B[0]); // plus half
      v(A[1]); v(A[2]); v(B[1]); v(A[2]); v(B[2]); v(B[1]); // minus half
    }
    for (let j = 0; j < n; j++) { // the fans on the outer side of the corners, at the corner's distance
      const J = joints[j];
      if (!J || !J.fan) continue;
      const dist = j === 0 ? 0 : segs[j - 1].s0 + segs[j - 1].L; // j 0 only on a ring, where it starts
      for (let s = 0; s + 1 < J.fan.length; s++) {
        V(J.p, [0, 0], 0, dist, 0);
        V(J.p, J.fan[s], J.fanSide, dist, 0);
        V(J.p, J.fan[s + 1], J.fanSide, dist, 0);
      }
    }
    return (out.length - start) / STROKE_FLOATS;
  }
  // a circle as a closed polyline, round to < 0.1 px at the closest zoom (k 12)
  function circle(cx, cy, r) {
    const n = Math.max(64, Math.ceil(Math.PI * Math.sqrt(r * 12 / 0.2))), pts = [];
    for (let i = 0; i < n; i++) { const a = i / n * 2 * Math.PI; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
    return pts;
  }

  // ----- system markers: path data, painted once with Canvas2D into a texture atlas (buildMarkers() in create())
  const plusD = (x, y) => `M${x - 2.6} ${y}H${x + 2.6}M${x} ${y - 2.6}V${y + 2.6}`;
  const SPOKES = (() => { // the capital's eight spokes, long and short in turn
    let d = '';
    for (let i = 0; i < 8; i++) {
      const a = i * Math.PI / 4, r1 = 2.6, r2 = i % 2 ? 5.4 : 7.2;
      d += `M${(r1 * Math.cos(a)).toFixed(2)} ${(r1 * Math.sin(a)).toFixed(2)}L${(r2 * Math.cos(a)).toFixed(2)} ${(r2 * Math.sin(a)).toFixed(2)}`;
    }
    return d;
  })();
  const SWIRL = 'M-5 0A5 5 0 0 1 5 0M5 0A2.5 2.5 0 0 1 0 0M-5 0A2.5 2.5 0 0 0 0 0';
  const GESTALT_OUT = 'M0 -4.6L4.6 0L0 4.6L-4.6 0Z', GESTALT_IN = 'M0 -3L3 0L0 3L-3 0Z';
  // the Dyson sphere's shell: the six sides of a hexagon 3.9 across from its centre, a vertex up, each cut short by
  // 13% at either end
  const DYSON_SHELL = (() => {
    let d = '';
    for (let i = 0; i < 6; i++) {
      const a = (i * 60 - 90) * Math.PI / 180, b = a + Math.PI / 3;
      const p = [Math.cos(a), Math.sin(a)].map(v => v * 3.9), q = [Math.cos(b), Math.sin(b)].map(v => v * 3.9);
      const at = t => (p[0] + (q[0] - p[0]) * t).toFixed(2) + ' ' + (p[1] + (q[1] - p[1]) * t).toFixed(2);
      d += `M${at(0.13)}L${at(0.87)}`;
    }
    return d;
  })();
  const DYSON_STAR = 'M0 -2.1L.59 -.59L2.1 0L.59 .59L0 2.1L-.59 .59L-2.1 0L-.59 -.59Z';
  // Canvas2D painters in CSS px about the marker's centre: butt caps and miter joins limited to 4 unless given
  const strokeD = (d, color, width, cap = 'butt') => ctx => {
    ctx.lineWidth = width; ctx.lineCap = cap; ctx.lineJoin = 'miter'; ctx.miterLimit = 4;
    ctx.strokeStyle = color; ctx.stroke(new Path2D(d));
  };
  const fillD = (d, color) => ctx => { ctx.fillStyle = color; ctx.fill(new Path2D(d)); };
  // centred text, its baseline at y
  const textD = (s, font, y, color) => ctx => {
    ctx.font = font; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = color; ctx.fillText(s, 0, y);
  };
  // a circle, filled then stroked; its outline starts at 3 o'clock and runs clockwise (where a dash pattern starts)
  const circleDraw = (r, fill, stroke, width, dash) => ctx => {
    const p = new Path2D();
    p.arc(0, 0, r, 0, 2 * Math.PI);
    p.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(p); }
    if (stroke) { ctx.lineWidth = width; ctx.lineCap = 'butt'; ctx.setLineDash(dash || []); ctx.strokeStyle = stroke; ctx.stroke(p); ctx.setLineDash([]); }
  };
  // The parts of a system's marker, bottom to top:
  //   key     the sprite it is drawn from: parts that look alike share one
  //   draw    paints it (Canvas2D, CSS px about the marker's centre)
  //   r       how far it reaches from the centre, strokes and caps included, CSS px
  //   anim    'spin', 'spin-fast', 'pulse', 'throb' or 'beacon' (a pulse with a still ring at rest), or none; delay:
  //           the pulse's, s
  //   pivot   the point it turns and scales about, if not the centre
  //   ring    [radius, width]: drawn by the shader instead of from the atlas (the pulse, which grows to 3.2x: a
  //           sprite would blur or break up); `draw` then serves its glow
  //   color   its colour, if not the marker's (the pulse)
  //   ls      scaled with the labels instead of keeping its size (the unlocated system)
  // `font`: the font family of the map's text (create()'s option). `beat`: whether it pulses (setPulse()): true, a
  // colour or false; undefined: by the default rule, a capital does, except the unlocated one.
  // The look is the type's, or a Dyson sphere's (n.dyson). A capital (n.capital, a trait) of one of the four plus
  // types becomes the capital's emblem in its colour (a disc and turning spokes, as Sol). The pulse goes under a
  // marker's own parts, but over the emblem's disc
  const PLUS_TYPES = ['populated', 'empty', 'known', 'dead'];
  function markerParts(n, font, beat) {
    const type = n.dyson ? 'dyson' : n.type; // a system with a Dyson sphere is drawn as the sphere (Procyon)
    const color = TYPE_COLOR[type] || '#fff';
    const asked = beat !== undefined;
    if (!asked) beat = !!n.capital && type !== 'unknown';
    // the pulse's delay is random-looking per system, from its id, so it keeps its beat when the data is redrawn
    let h = 0;
    for (const ch of String(n.id)) h = (h * 31 + ch.charCodeAt(0)) % 301;
    const pc = typeof beat === 'string' ? beat : color;
    const pulse = !beat ? [] : [
      { key: 'pulse-' + pc, color: pc, draw: circleDraw(5, null, pc, 1.2), r: 5.6, ring: [5, 1.2],
        anim: asked ? 'beacon' : 'pulse', delay: h / 100 },
    ];
    const withPulse = parts => ({ color, parts: [...pulse, ...parts] });
    if (n.capital && PLUS_TYPES.includes(type)) {
      return { color, parts: [
        { key: 'capital-disc-' + color, draw: circleDraw(2.6, color), r: 2.6 },
        ...pulse,
        { key: 'capital-spokes-' + color, draw: strokeD(SPOKES, color, 1.8, 'round'), r: 8.1, anim: 'spin' },
      ] };
    }
    if (type === 'blackhole') {
      return withPulse([
        { key: 'blackhole-disc', draw: circleDraw(6.5, '#000', color, 1.2), r: 7.1 },
        // the swirl's box spans -5..2.5 vertically: it turns about 1.25 above the centre
        { key: 'blackhole-swirl', draw: strokeD(SWIRL, color, 1.3), r: 5.7, anim: 'spin-fast', pivot: [0, -1.25] },
      ]);
    }
    if (type === 'gestalt') {
      return withPulse([
        { key: 'gestalt-out', draw: strokeD(GESTALT_OUT, color, 0.9), r: 5.3 },
        { key: 'gestalt-in', draw: fillD(GESTALT_IN, color), r: 3, anim: 'throb' },
      ]);
    }
    if (type === 'dyson') {
      return withPulse([
        { key: 'dyson-disc', draw: circleDraw(4.2, '#000'), r: 4.2 },
        { key: 'dyson-shell', draw: strokeD(DYSON_SHELL, color, 1.1), r: 4.5, anim: 'spin' },
        { key: 'dyson-star', draw: fillD(DYSON_STAR, color), r: 2.1, anim: 'throb' },
      ]);
    }
    if (type === 'unknown') {
      // its '?' is painted into the atlas like the ring, once per label scale; both reach as far (lsStep)
      return withPulse([
        { key: 'unknown-q', draw: textD('?', `700 7.5px ${font}`, 2.6, color), r: 5.5, ls: true },
        { key: 'unknown-ring', draw: circleDraw(5, null, color, 1, [1.6, 2]), r: 5.5, anim: 'spin', ls: true },
      ]);
    }
    // ordinary systems: one, two or three still pluses
    const pos = n.mult === 3 ? [[-2.9, 1.8], [2.9, 1.8], [0, -2.6]] : n.mult === 2 ? [[-2.9, 0], [2.9, 0]] : [[0, 0]];
    const mult = pos.length;
    return withPulse([
      { key: `plus-${type}-${mult}`, draw: ctx => pos.forEach(([x, y]) => strokeD(plusD(x, y), color, 1.7, 'square')(ctx)), r: mult > 1 ? 6.35 : 3.45 },
    ]);
  }

  // ----- text. Sizes and offsets of the system labels are label px (CSS px at label scale 1, the system at 0 0, y down)
  const LABEL = {
    size: 10, bigSize: 11, affSize: 9.5, // a name, a capital's or special object's name (bold), a faction caption
    // letter-spacing .02em of 10 px, the same at every size
    spacing: 0.2,
    // a dark halo under the fill, reaching 1.25 px past the outline
    halo: [0, 0, 0, 0.85], haloWidth: 1.25,
    pad: 1.5,          // the name's padding, which its underline spans too
    lineAlpha: 0.85,   // the underline and the tick
  };
  // the scale labels: x, anchor, text. Parsecs stand on y 595, light years hang from y 603
  const RING_LABELS = [[622, 'start', '1 ps'], [694, 'end', '10 ly'], [904, 'start', '10 ps'], [1095, 'end', '50 ly']];
  const CORNERS = [[6, 22, 'α', 'start'], [1194, 22, 'β', 'end'], [6, 1194, 'γ', 'start'], [1194, 1194, 'δ', 'end']];
  // the mottos (uppercase): x, y, text, colour, size and letter-spacing (em) in map units, weight, length to stretch to
  const MOTTOS = [
    [940, 24, 'Born into darkness to wander amongst the dark void between the light of stars without end', '#7fae6a', 7.2, 0.04, 400, 474],
    [541, 28, 'FORBIDDEN', '#a3262f', 13, 0, 700], [541, 44, 'AREA', '#a3262f', 13, 0, 700], [541, 62, '!', '#a3262f', 15, 0, 700],
  ];
  // a stub's «?» note, three times about its far end (map units), and its style
  const NOTE_AT = [[4, -5], [13, 4], [5, 14]], NOTE = { color: '#ffa502', size: 1.2, opacity: 0.55 };
  // a system's rank: its label is hidden below a zoom (DETAIL): 0 never, 1 under k .5, 2 under k .78; a rank-2 label
  // fades in and out over .2 s, the others come and go at once
  const rankOf = n => (n.kind !== 'system' ? 0 : n.desc ? 1 : 2);
  const DETAIL = [0.5, 0.78], RANK2_MS = 200;
  const NEAR = 2.2, NEAR_MS = 600; // the stub notes show past k/fitK 2.2, fading over .6 s

  // ----- SDF glyphs. Each glyph is painted once with Canvas2D (Skia, in the page's font: the outlines the browser
  // draws) and turned into a signed distance field by TinySDF's method: the coverage of each texel, fractional ones
  // included, starts the squared distances to the edge inside and outside, Felzenszwalb & Huttenlocher's linear-time
  // Euclidean distance transform spreads them, and the difference of their roots is stored in one byte. Distances
  // are kept in em: from SDF_IN inside the outline to SDF_OUT outside, enough for the widest halo (the scale labels',
  // .167 em) plus antialiasing at the smallest sizes drawn
  const SDF_IN = 0.08, SDF_OUT = 0.22;
  // Atlas em sizes, texels. 64 serves every screen-sized text: labels are drawn at 15 to 27 device px (at dpr 2), the
  // corner letters at up to 53, so the field is minified up to 4x, where one bilinear sample of a distance field still
  // gives the exact edge (stems stay over a device pixel wide). The mottos scale with the map, to 360 device px at the
  // closest zoom: their glyphs are drawn at 128, which keeps corners sharp
  const SDF_EM = 64, SDF_EM_BIG = 128;
  // the mottos have no halo: their cells keep only the field the antialiasing needs, in em (SDF_OUT for the rest)
  const SDF_BIG_OUT = 0.12;
  // The weight: the bare field draws small text ~5-14% lighter than the browser does, so the fill's outline is moved
  // out by TEXT_BOLD / em device px (em: the font size in device px), next to nothing on large text; under BOLD_PEAK
  // device px it tapers off again, as the browser draws tiny text faint
  const TEXT_BOLD = 2.4, BOLD_PEAK = 15;
  // text under this em (device px) is drawn from 16 samples a pixel (see TEXT_FS)
  const SS_EM = 12;
  const INF = 1e20;
  // the 1D transform of `len` squared distances of `g` from `off`, `step` apart, in place; f, v, z: scratch
  function edt1(g, off, step, len, f, v, z) {
    v[0] = 0; z[0] = -INF; z[1] = INF; f[0] = g[off];
    for (let q = 1, k = 0; q < len; q++) {
      f[q] = g[off + q * step];
      let s;
      do { const r = v[k]; s = (f[q] - f[r] + q * q - r * r) / (q - r) / 2; } while (s <= z[k] && --k > -1);
      k++; v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    for (let q = 0, k = 0; q < len; q++) {
      while (z[k + 1] < q) k++;
      const d = q - v[k];
      g[off + q * step] = f[v[k]] + d * d;
    }
  }
  // the 2D transform of the w x h part at x0 y0 of a grid `stride` wide: columns, then rows
  function edt(g, x0, y0, w, h, stride, f, v, z) {
    for (let x = x0; x < x0 + w; x++) edt1(g, y0 * stride + x, stride, h, f, v, z);
    for (let y = y0; y < y0 + h; y++) edt1(g, y * stride + x0, 1, w, f, v, z);
  }

  // ---------- faction flags ----------
  // Each flag is SVG markup, baked once into a texture by the browser (see «flags: baking» in create()): gradients,
  // masks and clips come out as the browser draws them, and a new flag is a change of SVG here.
  // an SVG element as a string: its attributes (null ones left out) and content
  const svgTag = (name, attrs, inner) => {
    let s = '<' + name;
    for (const k in attrs || {}) {
      if (attrs[k] != null) s += ` ${k}="${String(attrs[k]).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')}"`;
    }
    return inner === undefined ? s + '/>' : `${s}>${inner}</${name}>`;
  };
  // a closed polygon through computed points, rounded to 0.1
  const polyPath = pts => 'M' + pts.map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('L') + 'Z';
  // a territory's outline and holes as path data, every point at +0.5
  const terrPathD = t => [t.points, ...(t.holes || [])].map(r => 'M' + r.map(p => (p[0] + 0.5) + ' ' + (p[1] + 0.5)).join('L') + 'Z').join('');
  function arcSector(cx, cy, r, a0, a1) {
    const p = a => [cx + r * Math.cos(a * Math.PI / 180), cy + r * Math.sin(a * Math.PI / 180)];
    const [x0, y0] = p(a0), [x1, y1] = p(a1);
    return `M${cx} ${cy}L${x0.toFixed(1)} ${y0.toFixed(1)}A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}Z`;
  }
  // an eight-pointed star: long points on the axes, short ones on the diagonals, inner corners at radius r
  function star8(cx, cy, [long, short], r) {
    const pts = [];
    for (let i = 0; i < 16; i++) {
      const a = (i * 22.5 - 90) * Math.PI / 180;
      const rr = i % 2 ? r : (i % 4 === 0 ? long : short);
      pts.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]);
    }
    return polyPath(pts);
  }
  // the GCC flag in its own pixel units (half-diagonal 88), scaled by k about (cx, cy): the top quarter is outlined
  // once and turned a quarter-circle at a time for the other three
  function gccFlag(cx, cy, k) {
    const top = [[0, -88], [42.5, -45.5], [15, -18], [15, -46], [0, -31], [-15, -46], [-15, -18], [-42.5, -45.5]];
    let d = '';
    for (let q = 0; q < 4; q++) {
      d += polyPath(top.map(([x, y]) => {
        for (let i = 0; i < q; i++) [x, y] = [-y, x];
        return [cx + x * k, cy + y * k];
      }));
    }
    return d;
  }
  // a radial gradient
  const radialTag = (id, stops, attrs) => svgTag('radialGradient', Object.assign({ id }, attrs || {}),
    stops.map(([o, c, a]) => svgTag('stop', { offset: o, 'stop-color': c, 'stop-opacity': a })).join(''));
  // the left branch of the SCG laurel wreath, traced leaf by leaf from the SCG flag (sun centred on 600 600)
  const LAUREL_L = 'M554.1 549L554.7 549L554.7 549.6L554.1 550.2L553.5 555L550.5 561.6L546.9 565.2L543.3 567L540.9 567L539.7 567.6L539.7 562.2L540.3 561.6L540.3 560.4L541.5 558L546.3 553.2L548.1 552.6L549.3 551.4ZM532.5 553.8L534.3 556.8L534.3 558L536.1 561.6L536.1 563.4L536.7 564L536.7 570L536.1 570.6L536.1 571.8L534.9 574.2L531.9 577.2L530.1 575.4L528.3 571.8L528.3 570L527.7 569.4L527.7 565.2L528.3 564.6L528.3 562.8L528.9 562.2L529.5 559.2L530.7 557.4L530.7 556.2ZM549.9 567.6L551.7 567.6L551.1 568.2L550.5 571.2L548.7 574.2L548.7 575.4L547.5 576.6L546.3 579L542.1 582.6L540.9 582.6L538.5 583.8L534.9 583.8L534.9 580.2L535.5 579.6L535.5 578.4L536.7 576L540.9 571.8L541.5 571.8L542.7 570.6L545.1 569.4L546.3 569.4L548.1 568.2L549.3 568.2ZM522.3 573L522.9 573L522.9 573.6L524.7 575.4L524.7 576L527.1 579L528.3 581.4L528.3 582.6L529.5 584.4L529.5 591L527.1 595.8L525.9 595.8L522.9 592.8L522.9 592.2L521.7 591L521.7 589.8L520.5 587.4L520.5 579.6L521.1 579L521.1 576.6L521.7 576L521.7 574.2ZM541.5 585L542.1 585L542.1 589.2L541.5 589.8L541.5 593.4L540.9 594L539.7 598.8L536.1 603L535.5 603L533.1 604.8L530.1 605.4L529.5 604.2L529.5 599.4L530.1 598.8L530.1 597L531.3 594.6L532.5 593.4L532.5 592.8L537.3 588L537.9 588ZM515.1 594L516.9 594.6L518.1 595.8L520.5 597L525.9 602.4L527.7 606L527.7 608.4L528.3 609L528.3 610.2L527.7 610.8L527.7 613.8L525.9 613.8L522.3 612L518.7 608.4L516.9 604.8L516.9 603.6L516.3 603L516.3 601.2L515.7 600.6L515.7 597.6L515.1 597ZM540.9 601.8L541.5 601.8L541.5 603.6L542.1 604.2L542.1 607.8L542.7 608.4L542.1 615.6L541.5 616.2L541.5 617.4L540.3 619.8L537.3 622.8L536.7 622.8L535.5 624L534.3 624L533.1 622.2L533.1 620.4L532.5 619.8L532.5 615L533.1 614.4L533.7 611.4L534.9 610.2L535.5 608.4ZM513.3 613.8L520.5 615L527.7 618.6L528.9 619.8L531.3 624L531.9 627.6L530.7 628.2L528.3 628.2L527.7 627.6L525.3 627.6L521.7 625.8L515.7 619.2ZM544.5 619.2L545.1 619.2L545.7 620.4L545.7 622.2L546.3 622.8L546.3 624.6L546.9 625.2L546.9 628.8L547.5 629.4L547.5 631.8L546.9 632.4L546.9 634.8L545.1 638.4L541.5 642L540.3 642L539.1 640.2L539.1 639L537.9 636.6L537.9 631.8L538.5 631.2L539.1 628.2L541.5 623.4L544.5 619.8ZM516.3 629.4L524.7 630L525.3 630.6L526.5 630.6L527.1 631.2L528.3 631.2L530.7 632.4L533.7 634.8L536.7 640.8L536.1 641.4L531.3 642L530.7 641.4L528.3 641.4L524.7 639.6L518.7 633.6L518.7 633L516.9 631.2ZM552.3 630L552.9 630L555.9 636L556.5 639.6L557.1 640.2L557.1 646.8L556.5 647.4L555.9 649.8L552.9 653.4L551.7 652.8L551.7 652.2L549.3 649.2L549.3 648L548.7 647.4L548.7 644.4L548.1 643.8L548.7 642.6L548.7 639L549.3 638.4L550.5 633.6ZM561.3 639.6L566.7 645L566.7 645.6L567.9 646.8L570.3 651L570.3 652.8L570.9 653.4L570.9 657L570.3 657.6L570.3 659.4L569.1 661.8L566.7 661.2L563.1 657.6L561.3 654L561.3 651.6L560.7 651L560.7 642L561.3 641.4ZM530.7 644.4L535.5 644.4L536.1 645L539.1 645L539.7 645.6L540.9 645.6L543.3 647.4L543.9 647.4L545.7 649.2L547.5 652.8L545.7 654L543.9 654L543.3 654.6L539.1 654.6L538.5 654L536.7 654L531.3 651L525.3 645.6L525.9 645L530.1 645ZM573.3 652.2L577.5 652.8L578.1 653.4L581.1 654L585.9 656.4L589.5 660L590.7 662.4L590.7 663.6L591.3 664.2L591.3 667.2L585.9 667.2L582.3 665.4L578.1 661.2L578.1 660.6L575.7 657.6L574.5 655.2L574.5 654ZM547.5 656.4L552.3 656.4L552.9 657L554.7 657L558.9 659.4L561.3 662.4L560.1 663.6L557.7 664.8L556.5 664.8L555.9 665.4L549.9 665.4L549.3 664.8L547.5 664.8L544.5 663L543.3 663L542.1 661.8L540.3 661.2L538.5 659.4L537.9 659.4L538.5 658.8L539.7 658.8L542.1 657.6L546.9 657ZM564.3 665.4L571.5 665.4L572.1 666L574.5 666.6L576.9 668.4L573.3 672L569.7 673.8L567.3 673.8L566.7 674.4L559.5 673.8L558.9 673.2L557.1 673.2L556.5 672.6L553.5 672L553.5 671.4L554.1 671.4L557.7 668.4ZM585.3 670.8L591.3 672L593.7 673.8L590.1 678L586.5 679.8L585.3 679.8L584.7 680.4L576.3 680.4L575.7 679.8L570.9 679.2L570.9 678.6L572.7 676.8L573.3 676.8L576.9 673.8L580.5 672L581.7 672L582.3 671.4L584.7 671.4Z';
  // The flags in drawing order. Per flag:
  //   f      its faction: the flag is clipped to that faction's territories, if it has any, and steps back with it
  //   attrs  of its .flag group (an opacity of the whole flag)
  //   defs   the gradients and masks it uses
  //   box    the bounds of its shapes in map units, strokes left out: the bake's box starts from it
  //   body   its shapes
  const FLAGS = (() => {
    const T = svgTag, G = (attrs, inner) => T('g', attrs, inner), P = (attrs) => T('path', attrs);
    // SCG, traced from the SCG flag: gold sun disk inside a white laurel wreath of separate leaves, with a small dot
    // where the branches meet. LAUREL_L is the left branch; the right one is its mirror image
    const scg = T('circle', { cx: 600, cy: 600, r: 52.8, fill: 'url(#g-sun)' }) +
      T('circle', { cx: 600, cy: 600, r: 40, fill: '#ffc000', opacity: 0.2 }) +
      G({ fill: '#e8eef8', opacity: 0.3 }, P({ d: LAUREL_L }) + P({ d: LAUREL_L, transform: 'translate(1200 0) scale(-1 1)' }) +
        T('circle', { cx: 600, cy: 671.4, r: 3 }));
    // GCC, traced from the GCC flag: a red diamond cut into four quarters along its diagonals; each quarter has a notch
    // at the centre, and together the cuts leave a black eight-pointed star with sharp tips
    const gcc = P({ d: gccFlag(785, 620, 60 / 88), fill: '#ff1040' });
    // PU: isometric cube of three faces (teal top, blue left, rust right) with a pale hexagonal core
    const hex = (cx, cy, r) => [0, 1, 2, 3, 4, 5].map(i => {
      const a = (i * 60 - 90) * Math.PI / 180;
      return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    });
    const [cT, cUR, cLR, cB, cLL, cUL] = hex(567, 272, 38), cC = [567, 272];
    const pu = G({ opacity: 0.5, stroke: '#06070c', 'stroke-width': 2.5, 'stroke-linejoin': 'round' },
      P({ d: polyPath([cT, cUR, cC, cUL]), fill: '#2f8a8c' }) + P({ d: polyPath([cUL, cC, cB, cLL]), fill: '#34509a' }) +
      P({ d: polyPath([cUR, cLR, cB, cC]), fill: '#b4563a' }) + P({ d: polyPath(hex(567, 272, 15)), fill: '#cfc8ec', 'stroke-width': 3.5 }));
    // Frontier Alliance, after its flag: a disc, cut through the centre by a line rising 29 degrees from right to left,
    // blue above it and black below, with a thin white eight-pointed star in the middle (long points on the axes, short
    // ones on the diagonals, a small round core). The flag's 66 px radius is drawn at 92 map units. The halves are soft
    // radial glows that fade out at the rim, the star a pale translucent mark; its silhouette is cut out of the halves
    // with a mask, so the dividing line does not show through it
    const fk = 92 / 66, fx = 232, fy = 545;
    const faStar = star8(fx, fy, [52 * fk, 32 * fk], 7.5 * fk);
    const faDefs = T('mask', { id: 'mask-fa-star', maskUnits: 'userSpaceOnUse', x: fx - 110, y: fy - 110, width: 220, height: 220 },
      T('rect', { x: fx - 110, y: fy - 110, width: 220, height: 220, fill: '#fff' }) + P({ d: faStar, fill: '#000' }) +
      T('circle', { cx: fx, cy: fy, r: 8 * fk, fill: '#000' }));
    const faGrad = { gradientUnits: 'userSpaceOnUse', cx: 232, cy: 545, r: 100 };
    const alliance = G({ mask: 'url(#mask-fa-star)' },
      P({ d: arcSector(fx, fy, 100, 29.3, 209.3), fill: 'url(#g-fa-dark)' }) + P({ d: arcSector(fx, fy, 100, 209.3, 389.3), fill: 'url(#g-fa-blue)' })) +
      G({ fill: '#e8eef8', opacity: 0.35 }, P({ d: faStar }) + T('circle', { cx: fx, cy: fy, r: 8 * fk }));
    // Skrell: symmetric serif "U" (equal stems, round bottom centred on x 1000) wrapped by a tilted green orbit ring; the
    // ring's far half is drawn behind the letter, its near half in front
    const ring = { fill: 'none', stroke: '#6a9a2a', 'stroke-width': 4.5, opacity: 0.22 };
    const skrell = P(Object.assign({ d: 'M926.7 213.7A74 20 8 0 1 1073.3 234.3' }, ring)) +
      G({ fill: '#3fc2c8', opacity: 0.3 }, P({ d: 'M964 154V240A36 36 0 0 0 1036 240V154H1029V240A29 29 0 0 1 971 240V154Z' }) +
        P({ d: 'M957.5 152H977.5L974.5 157H960.5Z' }) + P({ d: 'M1022.5 152H1042.5L1039.5 157H1025.5Z' })) +
      P(Object.assign({ d: 'M926.7 213.7A74 20 8 0 0 1073.3 234.3' }, ring));
    // Dionaea, after Baymap.png: a faint walking-plant figure with a grey cloth down its left side
    const dionaea = T('circle', { cx: 941, cy: 76, r: 36, fill: 'url(#g-dion)' }) + G({ opacity: 0.42 },
      P({ d: 'M931 52C930 45 927 40 922.5 36.5M949 51C950.5 44 950 38 946.5 33', fill: 'none', stroke: '#4f8f3a', 'stroke-width': 1.1, 'stroke-linecap': 'round', opacity: 0.8 }) +
      P({ d: 'M922.5 36.5Q921 38.5 923.5 39M946.5 33Q944.5 34.5 946.8 35.8', fill: 'none', stroke: '#6fbf5a', 'stroke-width': 0.8, 'stroke-linecap': 'round', opacity: 0.8 }) +
      P({ d: 'M929.5 101Q927.5 82 929 64Q930 51 940 50Q950 51 951 64Q951.5 81 955 88Q962 92 969 97Q965 101.5 958 101.5Z', fill: '#1f4d1b' }) +
      P({ d: 'M940 50.5Q931 55 930.5 66Q936 61 940 62Q944 61 949.5 66Q949 55 940 50.5Z', fill: '#2c6a25' }) +
      P({ d: 'M940 51V61.5M951.5 82Q958 88 967 96', fill: 'none', stroke: '#3f8a34', 'stroke-width': 0.6 }) +
      P({ d: 'M932.5 61.5Q936.5 59.5 940 63.5Q943.5 59.5 948.5 61.5L947.5 66.5Q941 64.5 934 66.5Z', fill: '#46e046' }) +
      P({ d: 'M928.5 71L915 94L921 100.5L931 101.5Z', fill: '#c4c6c4', opacity: 0.85 }) +
      P({ d: 'M928 76L920.5 97M929 84L925.5 100M923 85L918 95', fill: 'none', stroke: '#7d807d', 'stroke-width': 0.7 }) +
      P({ d: 'M929 100Q945 109 963 102L956 97.5Q944 104 929 100Z', fill: '#c4c6c4', opacity: 0.85 }));
    // Rezomi (Holy Sirisaian Empire), after Baymap.png: violet diamond, a thin magenta X with a red dotted core, a golden
    // crosshair whose arms stop at the head, and a grey avian head in profile, beak to the right. The arms are four
    // identical thin gold pillars, as on Baymap.png: a hairline rod with thin crossbars a third of the way in, stopping
    // short of the head at a small dark tick. 38 long: the east one ends inside the map edge
    const rezomi = G({ opacity: 0.62 },
      P({ d: 'M1160 373L1188.5 401.5L1160 430L1131.5 401.5Z', fill: '#7e3486', opacity: 0.6 }) +
      P({ d: 'M1135 376.5L1185 426.5M1185 376.5L1135 426.5', stroke: '#c43ccc', 'stroke-width': 0.9, fill: 'none', opacity: 0.75 }) +
      P({ d: 'M1145 386.5L1175 416.5M1175 386.5L1145 416.5', stroke: '#ff2a3a', 'stroke-width': 1.2, 'stroke-dasharray': '1.6 1.4', fill: 'none' }) +
      [0, 90, 180, 270].map(rot => G({ transform: `translate(1160 401.5) rotate(${rot})`, fill: 'none' },
        P({ d: 'M0 -38V-16.5', stroke: '#cdb63a', 'stroke-width': 1.3 }) + P({ d: 'M0 -37.5V-17', stroke: '#6e6018', 'stroke-width': 0.35 }) +
        P({ d: 'M-2.4 -30.5H2.4M-2.4 -28.5H2.4M-2.4 -26.5H2.4', stroke: '#cdb63a', 'stroke-width': 0.7 }) +
        P({ d: 'M-1.8 -16.3H1.8', stroke: '#06070c', 'stroke-width': 1 }))).join('') +
      P({ d: 'M1151 399Q1151 392.5 1157 392.5H1188L1184 395L1176 397.5L1171 401L1169 405L1166 409L1162 413.5L1160 410L1156 406Q1151 404.5 1151 399Z', fill: '#b9b9c0' }) +
      P({ d: 'M1154 402V396.5Q1154 394 1157 394Q1160 394 1160 396.5V402Z', fill: '#06070c' }) +
      P({ d: 'M1157 396V401.5', stroke: '#8a8a92', 'stroke-width': 0.9 }));
    // Vox: two right triangles (upper one with its right angle top-left, lower one bottom-right, the shape turned half a
    // circle about the centre), a slanted line parallel to their long sides between them, and a heavy vertical bar
    // through the middle. Drawn in a 185x274 box, then scaled onto Parslevist
    const vox = G({ transform: 'translate(430 816) scale(.33) translate(-140 -184)', fill: 'none', stroke: '#d8402c', opacity: 0.4, 'stroke-linejoin': 'miter' },
      P({ d: 'M47 47H233L47 185Z M233 321H47L233 183Z', 'stroke-width': 7 }) + P({ d: 'M70 237L210 131', 'stroke-width': 7, 'stroke-linecap': 'round' }) +
      P({ d: 'M140 118V250', 'stroke-width': 14 }));
    return [
      { f: 'scg', box: [513.3, 547.2, 686.7, 680.4], body: scg,
        defs: radialTag('g-sun', [[0, '#ffb020', 0.55], [0.7, '#ff8a00', 0.35], [1, '#ff6a00', 0]]) },
      { f: 'gcc', attrs: { opacity: 0.4 }, box: [725, 560, 845, 680], body: gcc },
      { f: 'pu', box: [534.1, 234, 599.9, 310], body: pu },
      { f: 'alliance', box: [133.088, 446.94, 330.912, 643.06], body: alliance,
        defs: radialTag('g-fa-blue', [[0, '#4aa8d0', 0.42], [0.3, '#3c8bac', 0.3], [0.55, '#3c8bac', 0.16], [0.8, '#3c8bac', 0.05], [1, '#3c8bac', 0]], faGrad) +
          radialTag('g-fa-dark', [[0, '#05070a', 0.45], [0.3, '#05070a', 0.32], [0.55, '#05070a', 0.16], [0.8, '#05070a', 0.05], [1, '#05070a', 0]], faGrad) + faDefs },
      { f: 'skrell', box: [926.65, 152, 1073.35, 276], body: skrell },
      { f: 'dionaea', box: [905, 33, 977, 112], body: dionaea, defs: radialTag('g-dion', [[0, '#6fbf5a', 0.45], [1, '#6fbf5a', 0]]) },
      { f: 'rezomi', box: [1122, 363.5, 1198, 439.5], body: rezomi },
      { f: 'vox', box: [399.31, 770.79, 460.69, 861.21], body: vox },
    ];
  })();
  // the bake's density, device px per map unit; FLAG_M map units around the shapes for their strokes (Vox's 14 × .33
  // with miters)
  const FLAG_S = dpr => Math.min(3, 2 * dpr), FLAG_M = 6;

  // ---------- shaders ----------
  // Colour space. On a wide-gamut screen the browser draws the page in Display P3, converting each colour from sRGB
  // before blending; WebGL blends in sRGB and converts afterwards, so translucent colours come out differently. So
  // there the drawing buffer is Display P3 (setOutSpace() in create()) and every fragment shader converts its colour
  // as it hands it to the blending: outColor(), premultiplied in and out
  const OUT_GLSL = `
uniform bool u_p3;      // the drawing buffer is Display P3
vec4 outColor(vec4 c) {
  if (!u_p3 || c.a <= 0.0) return c;
  vec3 s = clamp(c.rgb / c.a, 0.0, 1.0);
  vec3 l = mix(s / 12.92, pow((s + 0.055) / 1.055, vec3(2.4)), step(0.04045, s)); // sRGB -> linear
  l = mat3(0.8224621, 0.0331941, 0.0170827, 0.177538, 0.9668058, 0.0723974, 0.0, 0.0, 0.9105199) * l; // -> P3 (D65)
  vec3 e = mix(l * 12.92, 1.055 * pow(l, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, l)); // P3's transfer = sRGB's
  return vec4(e * c.a, c.a);
}
`;
  // the same for one opaque colour on the CPU (the clear colour), [r, g, b] in 0..1
  function srgbToP3(c) {
    const l = c.map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    const m = [0.8224621 * l[0] + 0.177538 * l[1], 0.0331941 * l[0] + 0.9668058 * l[1], 0.0170827 * l[0] + 0.0723974 * l[1] + 0.9105199 * l[2]];
    return m.map(v => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
  }

  // The edge fade (edgeFadeOf() in create() below) for a map of W × H, per pixel from the map point
  const FADE_GLSL = (W, H) => `
float ramp(float d, float band) { // smoothstep at 9 stops, linear between them
  float t = clamp(d / band, 0.0, 1.0) * 8.0, i = floor(t), j = min(i + 1.0, 8.0);
  float a = i / 8.0, b = j / 8.0;
  return mix(a * a * (3.0 - 2.0 * a), b * b * (3.0 - 2.0 * b), t - i);
}
float edgeFade(vec2 p, vec4 mask, vec4 cut) {
  vec4 f = vec4(ramp(p.y, 110.0), ramp(${H}.0 - p.y, 75.0), ramp(p.x, 75.0), ramp(${W}.0 - p.x, 75.0));
  f = mix(vec4(1.0), f, mask);
  if (cut.z != 0.0 || cut.w != 0.0) return cut.z * (p.y - cut.y) - cut.w * (p.x - cut.x) >= 0.0 ? f.x * f.y : f.z * f.w;
  return f.x * f.y * f.z * f.w;
}`;

  // The camera is three uniforms rather than a matrix: the shaders need the zoom on its own anyway (constant-pixel
  // widths), and map coordinates stay exact in float32.
  //   u_center  the map point at the middle of the canvas (view.x, view.y)
  //   u_k       CSS px per map unit (view.k)
  //   u_size    the canvas in CSS px
  //   u_dpr     device px per CSS px
  const CAMERA_GLSL = `
uniform vec2 u_center;
uniform float u_k;
uniform vec2 u_size;
uniform float u_dpr;
vec4 toClip(vec2 p, vec2 offCss) { // a map point, moved by a screen offset in CSS px (y down), to clip space
  vec2 css = (p - u_center) * u_k + offCss;
  return vec4(css * 2.0 / u_size * vec2(1.0, -1.0), 0.0, 1.0);
}`;

  // ----- lines: pushed out to a constant width in screen pixels in the vertex shader, dashes and ends cut in the
  // fragment shader from the distance along the line, antialiased there by the distance to the edge in device px.
  // With VERTEX_STYLE defined (the gateways) the colour, opacity and dashes come with each vertex instead of
  // uniforms, so lines of every style go in one draw call, in data order
  const LINE_VS = CAMERA_GLSL + `
in vec2 a_pos;
in vec2 a_ext;
in float a_side;
in float a_dist;
in float a_along;
in float a_len;
in float a_max;
#ifdef VERTEX_STYLE
in vec4 a_col;          // rgb, opacity
in vec2 a_dash;         // dash and gap, CSS px; 0 0: solid
flat out vec4 v_col;
flat out vec2 v_dash;   // device px
#endif
uniform float u_e;      // the push: half the width plus an antialiasing margin, CSS px
out vec2 v_map;         // the map point, for the edge fade
out float v_perp;       // device px from the centre line
out float v_along;      // device px along the line from its start
flat out float v_len;   // the line's length in device px, 0 for a ring
void main() {
  vec2 ext = a_ext * u_e;
  float L = length(ext), lim = a_max * u_k, f = L > lim ? lim / L : 1.0;
  ext *= f; // an inner miter no longer than the shorter neighbouring segment, and its distance from the line with it
  v_map = a_pos + ext / u_k;
  v_perp = a_side * u_e * u_dpr * f;
  v_along = (a_dist * u_k + a_along * u_e) * u_dpr;
  v_len = a_len * u_k * u_dpr;
#ifdef VERTEX_STYLE
  v_col = a_col;
  v_dash = a_dash * u_dpr;
#endif
  gl_Position = toClip(a_pos, ext);
}`;
  const LINE_FS = (W, H) => FADE_GLSL(W, H) + `
#ifdef VERTEX_STYLE
uniform float u_alpha;  // the layer's opacity (the intro fade)
flat in vec4 v_col;
flat in vec2 v_dash;
#define COLOR vec4(v_col.rgb, v_col.a * u_alpha)
#define DASH v_dash
#else
uniform vec4 u_color;   // rgb, opacity
uniform vec2 u_dash;    // dash and gap, device px; 0 0: solid
#define COLOR u_color
#define DASH u_dash
#endif
uniform float u_hw;     // half the width, device px
uniform float u_round;  // 1: round caps (on every dash too), 0: butt
uniform vec4 u_fade;    // the edge fade mask (see FADE_GLSL)
#ifndef VERTEX_STYLE
uniform float u_gapHw;  // a territory's border line: the half-width of the gap drawn over it, device px; 0: none
uniform float u_group;  // ... and the opacity of the two as one group
#endif
in vec2 v_map;
in float v_perp;
in float v_along;
flat in float v_len;
out vec4 o;
void main() {
  float perp = abs(v_perp);
  float ends = -1e9; // signed distance along the line to the painted stretch: the line's ends, then the dash
  if (v_len > 0.0) ends = max(-v_along, v_along - v_len);
  float sd = ends;
  vec2 dash = DASH;
  if (dash.x > 0.0) {
    float P = dash.x + dash.y, u = mod(v_along, P);
    sd = max(sd, u <= dash.x ? -min(u, dash.x - u) : min(u - dash.x, P - u));
  }
  float d = u_round > 0.5 ? length(vec2(max(sd, 0.0), perp)) - u_hw : max(sd, perp - u_hw);
  vec4 col = COLOR;
  float fade = edgeFade(v_map, u_fade, vec4(0.0)), a = col.a * clamp(0.5 - d, 0.0, 1.0) * fade;
#ifndef VERTEX_STYLE
  // A border's line and gap fade as one group: the gap hides the line under it before the group's opacity applies,
  // so a faded border is still a double line. Drawn as two passes, the gap's (opacity u_group * g over this)
  // composes to the group's when this line takes (1 - g) / (1 - u_group * g) of its alpha, g the gap's coverage here
  if (u_gapHw > 0.0) {
    float g = clamp(0.5 - max(ends, perp - u_gapHw), 0.0, 1.0) * fade;
    a *= (1.0 - g) / max(1.0 - u_group * g, 1e-3);
  }
#endif
  if (a <= 0.0) discard; // nothing painted must not claim the stencil
  o = outColor(vec4(col.rgb * a, a));
}`;
  const LINE_ATTRS = { a_pos: [2, 0], a_ext: [2, 2], a_side: [1, 4], a_dist: [1, 5], a_along: [1, 6], a_len: [1, 7], a_max: [1, 8] };
  // the gateways' vertices: a line vertex, then its style
  const GW_FLOATS = STROKE_FLOATS + 6;
  const GW_ATTRS = Object.assign({ a_col: [4, STROKE_FLOATS], a_dash: [2, STROKE_FLOATS + 4] }, LINE_ATTRS);
  const NO_FADE = [0, 0, 0, 0];

  // ----- territory tints
  // territories the per-territory opacity array holds: a uniform vector each in the tints' vertex shader, well inside
  // WebGL2's 256 (the editor refuses a territory past it: limits.territories)
  const MAX_T = 64;
  const FILL_FLOATS = 14; // pos 2, colour 3, fade mask 4, cut 4, territory index 1
  const FILL_VS = CAMERA_GLSL + `
in vec2 a_pos;
in vec3 a_col;
in vec4 a_fade;
in vec4 a_cut;
in float a_t;
uniform float u_op[${MAX_T}];
out vec2 v_map;
out vec3 v_col;
flat out vec4 v_fade;
flat out vec4 v_cut;
out float v_op;
void main() {
  v_map = a_pos; v_col = a_col; v_fade = a_fade; v_cut = a_cut;
  v_op = u_op[int(a_t + 0.5)];
  gl_Position = toClip(a_pos, vec2(0.0));
}`;
  const FILL_FS = (W, H) => FADE_GLSL(W, H) + `
uniform float u_alpha;
in vec2 v_map;
in vec3 v_col;
flat in vec4 v_fade;
flat in vec4 v_cut;
in float v_op;
out vec4 o;
void main() {
  float a = u_alpha * v_op * edgeFade(v_map, v_fade, v_cut);
  o = outColor(vec4(v_col * a, a));
}`;

  // ----- faction flags: one quad per flag over its bake's box, sampled trilinearly (mipmaps when shrunk)
  const FLAG_VS = CAMERA_GLSL + `
uniform vec4 u_box;     // the bake's box, map units (x0, y0, x1, y1)
out vec2 v_uv;
void main() {
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  v_uv = c;
  gl_Position = toClip(mix(u_box.xy, u_box.zw, c), vec2(0.0));
}`;
  const FLAG_FS = `
uniform highp sampler2D u_tex; // the baked flag, premultiplied, mipmapped
uniform float u_alpha;
in vec2 v_uv;
out vec4 o;
void main() {
  o = outColor(texture(u_tex, v_uv) * u_alpha);
}`;

  // ----- stars: a seeded field in screen space with parallax; the field repeats every window size,
  // so it is drawn as 3x3 copies (instances), most of which fall off screen. One point sprite per star
  const STAR_VS = `
in vec2 a_xy;
in float a_r;
in float a_a;
in float a_p;
in float a_s;
in float a_d;
in float a_c;
uniform vec2 u_size;     // CSS px
uniform float u_dpr;
uniform vec2 u_view;     // the map point at the centre
uniform float u_fitK;
uniform float u_rel;     // the zoom relative to the fit
uniform float u_t;       // the rAF clock, s
uniform float u_tw;      // 1: twinkle
uniform vec3 u_depth;
uniform vec3 u_col[3];
out vec3 v_col;
out float v_a;
out float v_r;
out float v_size;
void main() {
  float d = a_d < 0.5 ? u_depth.x : a_d < 1.5 ? u_depth.y : u_depth.z;
  float z = pow(u_rel, d * 1.3), rz = min(sqrt(z), 2.2);
  vec2 hw = u_size * 0.5;
  vec2 uv = mod(a_xy - u_view * u_fitK * d * 2.5, u_size) - hw;
  vec2 copy = vec2(float(gl_InstanceID % 3 - 1), float(gl_InstanceID / 3 - 1));
  vec2 pos = hw + (uv + copy * u_size) * z;
  // Canvas fills a small circle with its exact area coverage, pi r^2; the box-filtered sprite edge below covers
  // pi (r^2 + 1/12), and a radius under 0.6 device px is drawn at 0.6: the alpha makes up for both
  float r = a_r * rz * u_dpr, re = max(r, 0.6);
  float tw = u_tw > 0.5 ? 0.65 + 0.35 * sin(u_t * a_s + a_p) : 1.0;
  v_a = a_a * tw * (r * r) / (re * re + 1.0 / 12.0);
  v_r = re;
  v_size = 2.0 * (re + 1.0);
  int ci = int(a_c + 0.5);
  v_col = ci == 0 ? u_col[0] : ci == 1 ? u_col[1] : u_col[2];
  gl_PointSize = v_size;
  gl_Position = vec4((pos / u_size * 2.0 - 1.0) * vec2(1.0, -1.0), 0.0, 1.0);
}`;
  const STAR_FS = `
in vec3 v_col;
in float v_a;
in float v_r;
in float v_size;
out vec4 o;
void main() {
  float d = length(gl_PointCoord - 0.5) * v_size;
  float a = v_a * clamp(v_r + 0.5 - d, 0.0, 1.0);
  if (a <= 0.0) discard;
  o = outColor(vec4(v_col * a, a));
}`;

  // ----- nebulae: six radial glows, linear from their alpha at the centre to 0 at the radius
  const NEB_VS = CAMERA_GLSL + `
in vec3 a_c;     // cx, cy, r
in vec4 a_col;   // rgb, alpha
out vec2 v_q;
out vec4 v_col;
void main() {
  v_q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  v_col = a_col;
  gl_Position = toClip(a_c.xy + v_q * a_c.z, vec2(0.0));
}`;
  const NEB_FS = `
uniform float u_alpha;
in vec2 v_q;
in vec4 v_col;
out vec4 o;
void main() {
  float a = v_col.a * max(0.0, 1.0 - length(v_q)) * u_alpha;
  o = outColor(vec4(v_col.rgb * a, a));
}`;

  // ----- the grid: some 240 lines of 1 px, drawn procedurally in one quad over the plate. The fragment shader
  // measures the distance to the nearest line of each class in device px, so lines keep 1 px at every zoom; where
  // lines of a class cross, their coverage is united rather than painted twice. Minor, then major, then the axes
  const GRID_VS = CAMERA_GLSL + `
uniform vec2 u_extent;
out vec2 v_map;
void main() {
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 off = (c * 2.0 - 1.0) * 2.0; // 2 CSS px beyond the plate for the antialiased ends
  v_map = c * u_extent + off / u_k;
  gl_Position = toClip(c * u_extent, off);
}`;
  const GRID_FS = `
uniform float u_k;
uniform float u_dpr;
uniform vec2 u_extent;
uniform vec4 u_minor;   // rgb, opacity
uniform vec4 u_major;
uniform vec4 u_axis;
in vec2 v_map;
out vec4 o;
// coverage of the nearest lines at multiples of step (vertical lines from x, horizontal ones from y)
vec2 cover(vec2 p, float step, float px, float hw) {
  vec2 n = floor(p / step + 0.5) * step;
  return clamp(hw + 0.5 - abs(p - n) * px, 0.0, 1.0);
}
vec4 paint(vec4 c, float a) { return vec4(c.rgb, 1.0) * c.a * a; }
float unite(vec2 c) { return 1.0 - (1.0 - c.x) * (1.0 - c.y); }
void main() {
  vec2 p = v_map;
  float px = u_k * u_dpr, hw = 0.5 * u_dpr;
  // along a line: 0..extent with butt ends, antialiased (vertical lines: y, horizontal ones: x)
  vec2 ends = clamp(0.5 - max(-p, p - u_extent) * px, 0.0, 1.0);
  vec2 n10 = floor(p / 10.0 + 0.5) * 10.0, n100 = floor(p / 100.0 + 0.5) * 100.0;
  // minor: every 10 units but the hundreds; major: the hundreds but 600; axis: 600. None on the plate's edges
  vec2 minor = cover(p, 10.0, px, hw) * step(1.0, n10) * step(n10, u_extent - 1.0) * step(1.0, abs(n10 - n100));
  vec2 major = cover(p, 100.0, px, hw) * step(1.0, n100) * step(n100, u_extent - 1.0) * step(1.0, abs(n100 - 600.0));
  vec2 axis = clamp(hw + 0.5 - abs(p - 600.0) * px, 0.0, 1.0);
  minor *= ends.yx; major *= ends.yx; axis *= ends.yx;
  vec4 c = paint(u_minor, unite(minor));
  vec4 m = paint(u_major, unite(major));
  c = m + c * (1.0 - m.a);
  vec4 a = paint(u_axis, unite(axis));
  o = outColor(a + c * (1.0 - a.a));
}`;

  // ----- system markers: one instanced quad per marker part, all markers in one draw call (buildMarkers() in
  // create() makes the instances, MARK_FLOATS each). Each part is a sprite painted once with Canvas2D into an atlas
  // at device-pixel density, so its shape and antialiasing are the browser's, and its glow is the same blur as CSS's
  // drop-shadow. A part at rest is drawn texel for device pixel: the marker's centre is put on the device-pixel grid
  // rather than resampling the sprite. The pulse grows to 3.2x, past what one sprite serves sharply, so it is drawn
  // analytically, as is the white ring of a lit system. The animations run from clocks in uniforms
  const MARK_VS = CAMERA_GLSL + `
in vec2 a_pos;      // the system's point, map units
in vec2 a_row;      // a row member (ROWS): its place in the spread row (CSS px from the fixed member) and its
                    // distance from the fixed member (map units); 0 0 for the rest
in vec4 a_box;      // the sprite about the marker's centre (x0, y0, x1, y1), CSS px
in vec4 a_uv;       // its texels in the atlas (x0, y0, x1, y1); a ring: its radius and width, CSS px
in vec2 a_pivot;    // the point the part turns and scales about, CSS px from the centre
in vec4 a_kind;     // the animation (0 none, 1 spin, 2 spin-fast, 3 pulse, 4 throb, 5 beacon); the pulse's delay, s;
                    // the role (0 the part, 1 its glow, 2 the white ring); the shape (0 a sprite, 1 a ring, 2 a
                    // sprite drawn per label scale, 3 a sprite scaled by the label scale)
in float a_node;    // the system's texel in u_state
in vec4 a_col;      // a ring's colour; the part's opacity
uniform highp sampler2D u_state; // per system: opacity, glow on, white ring's opacity
uniform vec2 u_res;      // the drawing buffer, device px
uniform float u_tx;      // atlas texels per CSS px
uniform vec2 u_atlas;    // the atlas, texels
uniform vec2 u_spin;     // the spinners' angles, radians: a turn in 14 s, and in 4 s
uniform float u_beat;    // s since the pulses and throbs started; < 0: at rest (no motion, or idle)
uniform float u_ls;      // the label scale
uniform float u_lsU;     // texels from the first label-scale sprite to the current one
uniform float u_alpha;   // the layer's opacity (the intro fade)
out vec2 v_uv;
out vec2 v_q;            // a ring: device px from its centre
flat out vec2 v_ring;    // a ring: radius and width, device px
flat out vec3 v_col;
flat out float v_a;
flat out float v_shape;
const vec4 EASE_OUT = vec4(0.0, 0.0, 0.58, 1.0), EASE_IN_OUT = vec4(0.42, 0.0, 0.58, 1.0);
const float REST_AT = 0.6;
// CSS cubic-bezier(c) at x (0..1), by bisection as ease() in the JS
float bezier(float x, vec4 c) {
  float cx = 3.0 * c.x, bx = 3.0 * (c.z - c.x) - cx, ax = 1.0 - cx - bx;
  float cy = 3.0 * c.y, by = 3.0 * (c.w - c.y) - cy, ay = 1.0 - cy - by;
  float lo = 0.0, hi = 1.0, t = x;
  for (int i = 0; i < 20; i++) {
    if (((ax * t + bx) * t + cx) * t < x) lo = t; else hi = t;
    t = 0.5 * (lo + hi);
  }
  return ((ay * t + by) * t + cy) * t;
}
void main() {
  vec4 st = texelFetch(u_state, ivec2(int(a_node + 0.5), 0), 0);
  int anim = int(a_kind.x + 0.5), role = int(a_kind.z + 0.5), shape = int(a_kind.w + 0.5);
  float a = st.r * u_alpha * a_col.a * (role == 1 ? st.g : role == 2 ? st.b : 1.0);
  float s = 1.0, rot = 0.0, thin = 1.0; // thin: a ring's width against its scale
  if (anim == 1) rot = u_spin.x;
  else if (anim == 2) rot = u_spin.y;
  else if (anim == 3) { // pulse: 3 s ease-out from scale .4 at opacity .9 to 3.2 at 0, from its delay on; at rest unseen
    float t = u_beat - a_kind.y;
    if (u_beat < 0.0 || t < 0.0) a = 0.0;
    else { float e = bezier(fract(t / 3.0), EASE_OUT); s = 0.4 + 2.8 * e; a *= 0.9 * (1.0 - e); }
  } else if (anim == 4 && u_beat >= 0.0) { // throb: 2.2 s, ease-in-out to scale 1.25 at opacity .7 halfway, and back
    float h = fract(u_beat / 2.2) * 2.0, e = bezier(fract(h), EASE_IN_OUT);
    if (h >= 1.0) e = 1.0 - e;
    s = 1.0 + 0.25 * e;
    a *= 1.0 - 0.3 * e;
  } else if (anim == 5) { // beacon: the pulse; at rest and until its delay is over, a still ring where the pulse is at
    // REST_AT of its beat (scale 2.6), thinner and stronger. The first beat goes on from there, so nothing jumps
    float p = REST_AT + max(u_beat - a_kind.y, 0.0) / 3.0, e = bezier(fract(p), EASE_OUT);
    float still = p < 1.0 ? (1.0 - e) / (1.0 - bezier(REST_AT, EASE_OUT)) : 0.0; // 1 at rest, 0 once that beat is over
    s = 0.4 + 2.8 * e;
    thin = 1.0 - 0.5 * still;
    a *= p < 1.0 ? 0.7 * still : 0.9 * (1.0 - e);
  }
  if (shape == 3) s *= u_ls;
  v_uv = vec2(0.0); v_q = vec2(0.0); v_ring = vec2(0.0);
  v_col = a_col.rgb; v_a = a; v_shape = shape == 1 ? 1.0 : 0.0;
  if (!(a > 0.0)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; } // nothing to draw: no fragments either
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 dp; // device px from the marker's centre
  if (shape == 1) { // a ring about the centre: a box just around it
    float R = a_uv.x * s, w = a_uv.y * s * thin, e = (R + 0.5 * w) * u_dpr + 1.5;
    dp = (c * 2.0 - 1.0) * e;
    v_q = dp;
    v_ring = vec2(R, w) * u_dpr;
  } else {
    vec2 q = mix(a_box.xy, a_box.zw, c), uv = mix(a_uv.xy, a_uv.zw, c);
    if (shape == 2) uv.x += u_lsU;
    v_uv = uv / u_atlas;
    float cs = cos(rot), sn = sin(rot);
    dp = (a_pivot + mat2(cs, sn, -sn, cs) * ((q - a_pivot) * s)) * u_tx; // clockwise on screen, as CSS rotate()
  }
  // the marker's centre, moved along its row, on the device-pixel grid
  float d = a_row.y * u_k, ox = abs(a_row.x) > abs(d) ? a_row.x - d : 0.0;
  vec2 css = (a_pos - u_center) * u_k + vec2(ox, 0.0) + 0.5 * u_size;
  vec2 clip = (floor(css * u_res / u_size + 0.5) + dp) / u_res * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}`;
  const MARK_FS = `
uniform highp sampler2D u_tex; // the atlas, premultiplied
in vec2 v_uv;
in vec2 v_q;
flat in vec2 v_ring;
flat in vec3 v_col;
flat in float v_a;
flat in float v_shape;
out vec4 o;
void main() {
  if (v_shape > 0.5) {
    // a ring: how much of the pixel the band covers across it (a box filter, as Skia's antialiasing)
    float x = length(v_q) - v_ring.x, h = 0.5 * v_ring.y;
    float cov = clamp(min(x + 0.5, h) - max(x - 0.5, -h), 0.0, 1.0);
    if (cov <= 0.0) discard;
    o = outColor(vec4(v_col, 1.0) * (cov * v_a));
  } else o = outColor(texture(u_tex, v_uv) * v_a);
}`;
  const MARK_FLOATS = 23;
  const MARK_ATTRS = { a_pos: [2, 0], a_row: [2, 2], a_box: [4, 4], a_uv: [4, 8], a_pivot: [2, 12], a_kind: [4, 14], a_node: [1, 18], a_col: [4, 19] };
  const ANIM = { spin: 1, 'spin-fast': 2, pulse: 3, throb: 4, beacon: 5 };
  // the label scale at zoom k: the unknown capital's mark follows it. In steps of 1/50 from .78 to 1.2;
  // the atlas holds that mark once per step
  const LS_MIN = 39, LS_MAX = 60; // in 1/50
  const labelScale = k => Math.round(clamp(0.5 + 0.42 * k, LS_MIN / 50, LS_MAX / 50) * 50) / 50;
  // fs, the size unit of the scale labels, corner letters and stub notes: clamp(9k, 8, 12) CSS px
  const fsOf = k => clamp(9 * k, 8, 12);

  // ----- text: instanced quads, one per character cell of a line, and one per box (a label's underline and tick);
  // every text layer is one draw call (buildText() in create() makes the instances, TEXT_FLOATS each). A cell
  // samples the fields of its glyph and of its neighbours and takes their union, so the halo goes under the whole
  // line before its fill and never covers a neighbouring glyph. Positions: a map anchor plus offsets in the text's
  // unit (label px times the label scale, fs, or map units); a line's baseline is put on the device-pixel grid
  const TEXT_VS = CAMERA_GLSL + `
in vec2 a_pos;      // the anchor, map units
in vec2 a_row;      // a row member's place (as MARK_VS's a_row); 0 0 for the rest
in vec4 a_kind;     // the unit (0 label px, 1 fs, 2 map units); the shape (0 a glyph cell, 1 a box); the label (its
                    // system's texel in u_lstate, -1 none); bits: 1 moved along its row, 2 and 4 the line's left and
                    // right end (the cell reaches a device px further there, for the antialiased edge)
in vec4 a_box;      // the cell or box (x0, y0, x1, y1), units from the anchor
in vec4 a_pen;      // the pen x of the glyph, of the one before and of the one after; the baseline y. Units
in vec3 a_glyph;    // those three glyphs in u_glyphs, -1 for none
in vec3 a_font;     // the font size in units; the atlas em of its glyphs, texels; the horizontal stretch (textLength)
in vec4 a_col;      // the fill: rgb, opacity
in vec4 a_halo;     // the halo: rgb, opacity
in float a_hw;      // how far the halo reaches beyond the outline, units
uniform highp sampler2D u_glyphs; // per glyph two texels: its cell in the atlas (x0, y0, x1, y1), its pen origin there
uniform highp sampler2D u_lstate; // per system: its label's opacity, lit
uniform vec2 u_res;      // the drawing buffer, device px
uniform float u_ls;      // the label scale
uniform float u_fs;      // fs, CSS px
uniform float u_alpha;   // the layer's opacity
out vec2 v_t;            // a glyph cell: atlas texels (before each glyph's own offset); a box: device px
flat out vec4 v_c0;      // the three glyphs' cells in the atlas, texels; a box: its edges, device px
flat out vec4 v_c1;
flat out vec4 v_c2;
flat out vec4 v_b01;     // the offsets that take v_t into the first and second glyph
flat out vec2 v_b2;      // ... and the third
flat out vec4 v_fill;
flat out vec4 v_halo;
flat out vec4 v_px;      // the shape; the em and the halo's reach, device px; the atlas's mip level
flat out vec2 v_tpp;     // atlas texels per device px, across and down
flat out float v_a;
// glyph g with its pen at x: its cell, and the offset from v_t to its texels
void glyph(float g, float x, float sx, out vec4 cell, out vec2 b) {
  if (g < 0.0) { cell = vec4(1.0, 1.0, -1.0, -1.0); b = vec2(0.0); return; } // never inside
  int i = int(g + 0.5);
  cell = texelFetch(u_glyphs, ivec2(2 * i, 0), 0);
  b = texelFetch(u_glyphs, ivec2(2 * i + 1, 0), 0).xy - vec2(x * sx, 0.0);
}
void main() {
  int unit = int(a_kind.x + 0.5), shape = int(a_kind.y + 0.5), bits = int(a_kind.w + 0.5);
  float a = u_alpha;
  vec4 fill = a_col;
  if (a_kind.z > -0.5) { // a system's label: its opacity; lit, its text turns white and its lines full colour
    vec4 st = texelFetch(u_lstate, ivec2(int(a_kind.z + 0.5), 0), 0);
    a *= st.r;
    if (st.g > 0.5) { if (shape == 0) fill.rgb = vec3(1.0); else fill.a = 1.0; }
  }
  v_a = a; v_fill = fill; v_halo = a_halo;
  v_t = vec2(0.0); v_c0 = vec4(0.0); v_c1 = vec4(0.0); v_c2 = vec4(0.0); v_b01 = vec4(0.0); v_b2 = vec2(0.0);
  v_px = vec4(0.0); v_tpp = vec2(0.0);
  if (!(a > 0.0)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; } // nothing to draw: no fragments either
  float sc = (unit == 0 ? u_ls : unit == 1 ? u_fs : u_k) * u_dpr; // device px per unit
  float ox = 0.0; // along its row, as its marker (MARK_VS)
  if ((bits & 1) != 0) { float d = a_row.y * u_k; ox = abs(a_row.x) > abs(d) ? a_row.x - d : 0.0; }
  vec2 an = ((a_pos - u_center) * u_k + vec2(ox, 0.0) + 0.5 * u_size) * u_res / u_size; // device px
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1), dev;
  if (shape == 1) { // a box, a device px beyond its edges for their antialiasing
    vec4 r = vec4(an + a_box.xy * sc, an + a_box.zw * sc);
    dev = mix(r.xy - 1.0, r.zw + 1.0, c);
    v_t = dev; v_c0 = r; v_px.x = 1.0;
  } else {
    vec2 o = vec2(an.x, floor(an.y + a_pen.w * sc + 0.5)); // the pen's origin: the anchor's x, the baseline
    vec2 e = vec2(c.x < 0.5 ? ((bits & 2) != 0 ? -1.0 : 0.0) : ((bits & 4) != 0 ? 1.0 : 0.0), c.y * 2.0 - 1.0);
    dev = o + (mix(a_box.xy, a_box.zw, c) - vec2(0.0, a_pen.w)) * sc + e;
    float ty = a_font.y / a_font.x, tx = ty / a_font.z; // atlas texels per unit, down and across
    vec2 q = (dev - o) / sc;
    v_t = vec2(q.x * tx, q.y * ty);
    vec4 c0, c1, c2; vec2 b0, b1, b2;
    glyph(a_glyph.x, a_pen.x, tx, c0, b0);
    glyph(a_glyph.y, a_pen.y, tx, c1, b1);
    glyph(a_glyph.z, a_pen.z, tx, c2, b2);
    v_c0 = c0; v_c1 = c1; v_c2 = c2; v_b01 = vec4(b0, b1); v_b2 = b2;
    float em = a_font.x * sc;
    v_tpp = vec2(tx, ty) / sc;
    // no mip blur until the field is minified past 4x (see SDF_EM), nor for text under SS_EM, whose samples are a
    // quarter pixel apart (see TEXT_FS): a sample's blur stays within its share of the pixel
    v_px = vec4(0.0, em, a_hw * sc, max(0.0, log2(v_tpp.y) - 2.0));
  }
  gl_Position = vec4(dev.x / u_res.x * 2.0 - 1.0, 1.0 - dev.y / u_res.y * 2.0, 0.0, 1.0);
}`;
  // The fill covers a device pixel as far as the outline lies past its centre (a ramp one pixel wide, as a box
  // filter over a straight edge); the halo the same, its edge `hw` further out; both are blended as the browser
  // paints them: the halo, then the fill over it
  const TEXT_FS = `
uniform highp sampler2D u_sdf; // the distance fields, one byte: 1 at SDF_IN inside the outline, 0 at SDF_OUT outside
uniform vec2 u_atlas;          // its size, texels
uniform float u_bold;          // the fill's outline is moved out by u_bold / em device px (see TEXT_BOLD)
in vec2 v_t;
flat in vec4 v_c0;
flat in vec4 v_c1;
flat in vec4 v_c2;
flat in vec4 v_b01;
flat in vec2 v_b2;
flat in vec4 v_fill;
flat in vec4 v_halo;
flat in vec4 v_px;
flat in vec2 v_tpp;
flat in float v_a;
out vec4 o;
float field(vec4 cell, vec2 t) {
  if (t.x < cell.x || t.y < cell.y || t.x > cell.z || t.y > cell.w) return 0.0;
  return textureLod(u_sdf, t / u_atlas, v_px.w).r;
}
// device px inside the outline (< 0 outside) of the line's glyphs, s device px from the pixel's centre
float inside(vec2 s) {
  vec2 t = v_t + s * v_tpp;
  float f = max(field(v_c0, t + v_b01.xy), max(field(v_c1, t + v_b01.zw), field(v_c2, t + v_b2)));
  return (f * ${SDF_IN + SDF_OUT} - ${SDF_OUT}) * v_px.y;
}
void main() {
  if (v_px.x > 0.5) { // a box: how much of the pixel it covers
    vec4 r = v_c0;
    vec2 lo = max(v_t - 0.5, r.xy), hi = min(v_t + 0.5, r.zw);
    float cov = clamp(hi.x - lo.x, 0.0, 1.0) * clamp(hi.y - lo.y, 0.0, 1.0);
    if (cov <= 0.0) discard;
    o = outColor(vec4(v_fill.rgb, 1.0) * (v_fill.a * cov * v_a));
    return;
  }
  float em = v_px.y, hw = v_px.z, cf = 0.0, ch = 0.0;
  // the weight (TEXT_BOLD)
  float bold = u_bold * min(1.0 / em, em / ${BOLD_PEAK * BOLD_PEAK}.0);
  if (em >= ${SS_EM}.0) {
    float d = inside(vec2(0.0));
    cf = clamp(d + 0.5 + bold, 0.0, 1.0);
    ch = clamp(d + 0.5 + hw, 0.0, 1.0);
  } else {
    // Tiny text (the mottos zoomed out): strokes thinner than a pixel, which one sample would draw too heavy and
    // break up as they move. 4 x 4 samples, each covering its quarter of the pixel, add up to the pixel's coverage
    for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) {
      float d = inside((vec2(i, j) - 1.5) * 0.25) * 4.0;
      cf += clamp(d + 0.5 + bold * 4.0, 0.0, 1.0);
      ch += clamp(d + 0.5 + hw * 4.0, 0.0, 1.0);
    }
    cf /= 16.0; ch /= 16.0;
  }
  cf *= v_fill.a; ch *= v_halo.a;
  vec4 c = vec4(v_fill.rgb, 1.0) * cf;
  c += vec4(v_halo.rgb, 1.0) * ch * (1.0 - cf);
  if (c.a <= 0.0) discard;
  o = outColor(c * v_a);
}`;
  const TEXT_FLOATS = 31;
  const TEXT_ATTRS = { a_pos: [2, 0], a_row: [2, 2], a_kind: [4, 4], a_box: [4, 8], a_pen: [4, 12], a_glyph: [3, 16],
    a_font: [3, 19], a_col: [4, 22], a_halo: [4, 26], a_hw: [1, 30] };

  // a CSS-like transition of one number (`ease`), at rest at v; trAt(): its value at `now`; trRuns():
  // whether it is under way at `now`
  const tr = v => ({ from: v, to: v, t0: 0, dur: 0, rs: v, rf: 1 });
  const trRuns = (T, now) => now < T.t0 + T.dur;
  function trAt(T, now) {
    const p = T.dur > 0 ? (now - T.t0) / T.dur : 1;
    return p >= 1 ? T.to : p <= 0 ? T.from : T.from + (T.to - T.from) * ease(p);
  }
  // ... and a new target, as CSS starts a transition: from the current value; a running transition reversed back
  // to where it came from takes only as long as its way back (CSS Transitions, «reversing shortening factor»)
  function trTo(T, to, dur, now) {
    if (to === T.to) return;
    const cur = trAt(T, now);
    if (now < T.t0 + T.dur && to === T.rs) {
      const portion = T.to === T.from ? 1 : (cur - T.from) / (T.to - T.from);
      T.rf = clamp(Math.abs(portion * T.rf + 1 - T.rf), 0, 1);
      T.rs = T.to;
      T.dur = dur * T.rf;
    } else { T.rf = 1; T.rs = cur; T.dur = dur; }
    T.from = cur; T.to = to; T.t0 = now;
  }

  // ---------- one map ----------
  function create(canvas, data, options = {}) {
    let D = data; // setData() puts new data here; the map's size never changes
    const W = D.size[0], H = D.size[1];
    const input = options.input || canvas.parentElement;
    const motion = options.motion !== undefined ? !!options.motion : !matchMedia('(prefers-reduced-motion: reduce)').matches;
    const FONT = options.font || 'monospace';
    let idle = false; // no input for a while: decorative motion is stopped (see the idle section)
    // everything from here to the WebGL section that depends on the data is (re)made by buildScene()
    let FAC = null, nodeById = null;
    const facColor = id => (FAC[id] ? FAC[id].color : '#fff');
    // flags, distance rings and their scale labels are overview furniture: they dissolve while zooming in
    const overviewOpacity = k => clamp(1 - (k / fitK - 1.4) / 2.2, 0, 1);

    // events: on(name, fn) / off(name, fn); a handler that throws is reported and does not stop the map
    const handlers = {};
    const listened = name => handlers[name] && handlers[name].size > 0;
    function emit(name, e) {
      if (!listened(name)) return;
      for (const fn of [...handlers[name]]) {
        try { fn(e); } catch (err) { console.error(err); }
      }
    }

    // ---------- the edge fade ----------
    // Territories that run off the map (Skrell, Rezomi, the Forbidden area) fade out towards its edge: a smoothstep
    // from transparent at the edge to full colour past a band, computed per pixel (FADE_GLSL). Per territory: `mask`,
    // the edges it fades towards [top, bottom, left, right]; `cut`, for two edges meeting in a corner (Skrell), the
    // line the tint is split along (corner x, y and a direction): on each side it fades towards one edge only. The
    // border leaves out its stretch along the map edge (`open`)
    const FADE_E = { t: [110, 1, 0], b: [75, 1, H], l: [75, 0, 0], r: [75, 0, W] }; // [band, horizontal, coordinate]
    function edgeFadeOf(t) {
      const E = FADE_E, p = t.points;
      const inBand = (e, [x, y]) => { const [F, hz, at] = E[e]; return Math.abs((hz ? y : x) - at) < F; };
      const onEdge = (e, [x, y]) => ({ t: y <= 1, b: y >= H - 2, l: x <= 1, r: x >= W - 2 })[e];
      const none = { mask: [0, 0, 0, 0], cut: [0, 0, 0, 0], open: null };
      if (!p.some(q => Object.keys(E).some(e => onEdge(e, q)))) return none;
      const es = Object.keys(E).filter(e => p.some(q => inBand(e, q)));
      const mask = ['t', 'b', 'l', 'r'].map(e => (es.includes(e) ? 1 : 0));
      const n = p.length, seg = i => [p[i], p[(i + 1) % n]], edgeSeg = i => es.some(e => seg(i).every(q => onEdge(e, q)));
      // the ring opened at its one run of segments along the map edge, shifted by +0.5
      let open = null;
      if (!t.holes) {
        const ends = p.map((q, i) => i).filter(i => edgeSeg(i) && !edgeSeg((i + 1) % n));
        if (ends.length === 1) {
          const k = ends[0], r = p.slice(k + 1).concat(p.slice(0, k + 1));
          while (r.length > 2 && edgeSeg((k + r.length - 1) % n)) r.pop();
          open = shift(r);
        }
      }
      let cut = [0, 0, 0, 0];
      if (es.length === 2) {
        const eh = es.find(e => E[e][1]), ev = es.find(e => !E[e][1]);
        if (eh && ev) {
          const cx = E[ev][2], cy = E[eh][2], dx = (cx ? -1 : 1) * E[ev][0], dy = (cy ? -1 : 1) * E[eh][0];
          const sgn = Math.sign(-dx * dy); // the side of [cx + 2 dx, cy], a point on eh's side
          cut = [cx, cy, dx * sgn, dy * sgn];
        }
      }
      if (es.length > 2 || (es.length === 2 && !cut[2])) console.warn('edge fade: unsupported case', t.id);
      return { mask, cut, open };
    }

    // ---------- CPU-side data of every layer ----------
    // Built by buildScene() at boot and by setData(); uploadScene() takes it to the GPU (again after a lost context)
    // colours as the shaders take them, made once rather than every frame
    const BG_RGB = rgb(BG), STAR_RGB = STAR_C.flatMap(rgb);
    const gridCol = ([hex, , op]) => [...rgb(hex), op];
    const GRID_COL = { minor: gridCol(MARKUP.gridMinor), major: gridCol(MARKUP.gridMajor), axis: gridCol(MARKUP.axis) };
    let lineData = []; // all static lines in one buffer: ranges [first, count] of vertices
    const addLine = (pts, closed, join) => { const first = lineData.length / STROKE_FLOATS; return [first, stroke(lineData, pts, closed, join)]; };
    const lineStyle = ([color, width, opacity]) => ({ rgb: rgb(color), width, opacity, dash: null, round: false, fade: null });

    // the plate's outline, the distance rings with the scale line and its 1-parsec tick, the territories
    let plate = null, rings = null, fillData = null, terrs = [], lineBase = 0;
    function buildShapes() {
      lineData = [];
      plate = { range: addLine([[0, 0], [W, 0], [W, H], [0, H]], true, 'miter'), s: lineStyle(MARKUP.plate) };
      rings = [100, 300, 500].map(r => ({ range: addLine(circle(600, 600, r), true, 'miter'), s: lineStyle(MARKUP.ring) }));
      rings.push({ range: addLine([[600, 600], [1100, 600]], false, 'miter'), s: lineStyle(MARKUP.ring) });
      rings.push({ range: addLine([[630, 596.5], [630, 603.5]], false, 'miter'), s: lineStyle(MARKUP.scaleTick) });
      rings.forEach(r => { r.base = r.s.opacity; });
      lineBase = lineData.length; // the territories' lines come after: setTerritoryRings() makes them again
      buildTerritories();
    }

    // territories: tints (one draw for all) and double borders, in data order. A territory keeps its fade state
    // (by id) through setData()
    function buildTerritories() {
      fillData = [];
      lineData.length = lineBase;
      const before = new Map(terrs.map(it => [it.t.id, it]));
      terrs = D.territories.map((t, index) => {
        const color = facColor(t.faction), c = rgb(color), fade = edgeFadeOf(t);
        const rings = [shift(t.points), ...(t.holes || []).map(shift)];
        const old = before.get(t.id);
        // op: its opacity, which a legend focus steps back (focus()); hlBack: its highlight tint stepped back with it.
        // flat and box: its rings as flat [x0, y0, x1, y1, ...] and their bounding box [x0, y0, x1, y1], for hit testing
        const it = { t, index, color, rings, fade, op: old ? old.op : tr(1), hlBack: old ? old.hlBack : false,
          flat: rings.map(r => Float64Array.from(r.flat())), box: [Infinity, Infinity, -Infinity, -Infinity] };
        for (const [x, y] of rings[0]) {
          it.box[0] = Math.min(it.box[0], x); it.box[1] = Math.min(it.box[1], y);
          it.box[2] = Math.max(it.box[2], x); it.box[3] = Math.max(it.box[3], y);
        }
        const tri = triangulate(rings[0], rings.slice(1));
        it.fill = [fillData.length / FILL_FLOATS, tri.length / 2];
        for (let k = 0; k < tri.length; k += 2) fillData.push(tri[k], tri[k + 1], ...c, ...fade.mask, ...fade.cut, index);
        const ls = t.dashed ? TERR.dashedLine : TERR.line, gs = t.dashed ? TERR.dashedGap : TERR.gap;
        const strokeAll = join => {
          const first = lineData.length / STROKE_FLOATS;
          let count = 0;
          if (fade.open) count += stroke(lineData, fade.open, false, join);
          else for (const r of rings) count += stroke(lineData, r, true, join);
          return [first, count];
        };
        it.line = strokeAll(ls.join);
        it.gap = ls.join === gs.join ? it.line : strokeAll(gs.join);
        it.lineS = { rgb: c, width: ls.width, opacity: ls.opacity, dash: ls.dash, round: false, fade: fade.mask };
        it.gapS = { rgb: rgb(BG), width: gs.width, opacity: 1, dash: null, round: false, fade: fade.mask };
        it.base = [ls.opacity, 1];
        return it;
      });
      if (terrs.length > MAX_T) throw new Error('territories: raise MAX_T');
    }
    const terrOps = new Float32Array(MAX_T), hlOps = new Float32Array(MAX_T); // per territory: the tint's, the highlight's

    // gateways: a line from system to system, both at +0.5, then the stubs, whose
    // far end is a plain map point. In data order, each with its kind's style per vertex (GW_FLOATS). Made again
    // when a system moves (moveSystem())
    let gwData = [], gwCount = 0, gwDirty = false;
    function buildGateways() {
      gwData = [];
      const tmp = [];
      const at = id => { const n = nodeById.get(id); return n && [n.x + 0.5, n.y + 0.5]; };
      const addGw = (a, b, kind, opacity) => {
        const s = GW[kind];
        if (!a || !b || !s) return;
        tmp.length = 0;
        const n = stroke(tmp, [a, b], false, 'miter'), c = rgb(s[0]);
        for (let v = 0; v < n; v++) {
          for (let i = 0; i < STROKE_FLOATS; i++) gwData.push(tmp[v * STROKE_FLOATS + i]);
          gwData.push(c[0], c[1], c[2], opacity, s[1][0], s[1][1]);
        }
      };
      for (const g of D.gateways || []) addGw(at(g.a), at(g.b), g.kind, GW[g.kind] && GW[g.kind][2]);
      for (const s of D.stubs || []) addGw(at(s.a), s.to, s.kind, GW.stubOpacity);
      gwCount = gwData.length / GW_FLOATS;
      gwDirty = true;
    }

    // system markers in drawing order: independent systems, the rest, special objects, capitals on top
    const ORDER = { independent: 0, special: 2, capital: 3 };
    let marks = [], markOf = new Map(), animMarks = [];
    // which systems pulse (setPulse()): id -> true or a colour; null: the default rule
    const beatsOf = o => o && new Map(Object.entries(o).filter(e => e[1])
      .map(([id, v]) => [id, /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : true]));
    let beats = beatsOf(options.pulse);
    const partsOf = n => markerParts(n, FONT, beats ? beats.get(n.id) || false : undefined);
    // for the frame loop (animatedInView())
    const findAnimated = () => { animMarks = marks.filter(m => m.parts.some(p => p.anim)); };
    function buildMarks() {
      marks = (D.nodes || []).slice().sort((a, b) => (ORDER[a.kind] || 1) - (ORDER[b.kind] || 1)).map((n, i) => Object.assign({
        n, i, x: n.x + 0.5, y: n.y + 0.5, row: null,
        ringR: n.kind === 'system' || n.type === 'gestalt' ? RING_HOVER.small : RING_HOVER.big,
        hitR: n.kind === 'system' || n.type === 'gestalt' ? HIT_R.small : HIT_R.big,
      }, partsOf(n)));
      markOf = new Map(marks.map(m => [m.n.id, m]));
      findAnimated();
      placeRows();
    }
    // rows (ROWS): each member's place in the spread row from the fixed member (CSS px) and its distance from the fixed
    // member (map units). The member moves, its gateways stay on its real point. Returns the members placed
    function placeRows(only) {
      const placed = [];
      for (const r of ROWS) {
        if (only && !r.ids.includes(only)) continue;
        const ms = r.ids.map(id => markOf.get(id)).filter(Boolean).sort((a, b) => a.n.x - b.n.x);
        const mid = ms.findIndex(m => m.n.id === r.fixed);
        // a member's hit circle is no wider than half the gap, so neighbours do not cover one another, but still
        // reaches its white ring
        if (mid >= 0) ms.forEach((m, i) => {
          m.row = [(i - mid) * r.gap, m.n.x - ms[mid].n.x];
          m.hitR = Math.max(Math.min(m.hitR, r.gap / 2), m.ringR + RING_HOVER.width / 2);
          placed.push(m);
        });
      }
      return placed;
    }
    // a row member's shift on screen at zoom k, CSS px (as in MARK_VS): whichever is further from the fixed member,
    // the even spread or the real place
    const rowShift = (m, k) => {
      if (!m.row) return 0;
      const g = m.row[0], d = m.row[1] * k;
      return Math.abs(g) > Math.abs(d) ? g - d : 0;
    };
    // Per system in `marks` order: its opacity (focus()) and whether it is lit (highlight(), select()); the opacity
    // and the white ring fade, the glow comes and goes at once. u_state carries them to the shader
    let mstate = [], stateBytes = new Uint8Array(4);
    let stateDirty = true, stateRunning = false, stateUpload = true;
    // kept by system id through setData(); prevIds: the systems' ids in the previous `marks` order
    function buildStates(prevIds) {
      const before = new Map(prevIds.map((id, i) => [id, mstate[i]]).filter(e => e[1]));
      mstate = marks.map(m => before.get(m.n.id) || { op: tr(1), ring: tr(0), glow: 0 });
      stateBytes = new Uint8Array(Math.max(1, marks.length) * 4);
      stateDirty = true;
    }
    // the values at `now` into stateBytes; true while a transition runs
    function stepStates(now) {
      if (!stateDirty && !stateRunning) return false;
      stateRunning = false;
      for (let i = 0; i < marks.length; i++) {
        const s = mstate[i];
        if (now < s.op.t0 + s.op.dur || now < s.ring.t0 + s.ring.dur) stateRunning = true;
        stateBytes[i * 4] = Math.round(trAt(s.op, now) * 255);
        stateBytes[i * 4 + 1] = s.glow ? 255 : 0;
        stateBytes[i * 4 + 2] = Math.round(trAt(s.ring, now) * 255);
        stateBytes[i * 4 + 3] = 255;
      }
      stateDirty = false;
      stateUpload = true;
      return stateRunning;
    }
    // the interface's state: lit systems (highlight()), the legend's focus (focus(); null: no filter), the selection
    let litIds = new Set(), focusIds = null, focusFaction = null;
    const sel = { system: null, territory: null };
    // the faction whose highlight tint is drawn (it stays while the tint fades out) and that tint's fade
    let hlFaction = null;
    const hlT = tr(0);
    let hasTerr = new Set();
    // the furniture a focus steps back: the gateways (at once), the nebulae and each faction's flag (kept by faction
    // id through setData())
    let gwOpacity = 1;
    const nebT = tr(1);
    let flagT = {}, flagTs = [];
    function buildFactions() {
      FAC = Object.fromEntries(D.factions.map(f => [f.id, f]));
      hasTerr = new Set(D.territories.map(t => t.faction));
      const before = flagT;
      flagT = Object.fromEntries(D.factions.map(f => [f.id, before[f.id] || tr(1)]));
      flagTs = Object.values(flagT);
    }
    // every system's targets from that state: a lit one glows, shows its white ring and its label lit; one left out
    // of a focus, unless selected, steps back with its label
    function refreshSystems() {
      const now = performance.now();
      for (let i = 0; i < marks.length; i++) {
        const id = marks[i].n.id, s = mstate[i], L = lstate[i];
        const lit = litIds.has(id) || sel.system === id;
        const back = focusIds !== null && !focusIds.has(id) && sel.system !== id;
        s.glow = lit ? 1 : 0;
        trTo(s.ring, lit ? 1 : 0, motion ? RING_MS : 0, now);
        trTo(s.op, back ? DIM_OPACITY : 1, motion ? DIM_MS : 0, now);
        L.lit = lit; L.dim = back;
      }
      stateDirty = true;
      updateLabels(now);
      invalidate();
    }
    // ... and the territories' and the furniture's under a faction focus. Any focus steps the gateways back
    function refreshFocus() {
      const now = performance.now(), ms = motion ? DIM_MS : 0, f = focusFaction;
      for (const it of terrs) {
        const back = f !== null && it.t.faction !== f && sel.territory !== it.t.id;
        trTo(it.op, back ? DIM_OPACITY : 1, ms, now);
        it.hlBack = back;
      }
      trTo(nebT, f !== null ? FOCUS.nebulae : 1, ms, now);
      for (const id in flagT) trTo(flagT[id], f !== null && id !== f ? FOCUS.flags : 1, ms, now);
      gwOpacity = f !== null || focusIds !== null ? FOCUS.gateways : 1;
      invalidate();
    }
    // highlight({ faction }): straight from one faction to another the tint changes place at once, with the layer
    // still shown; null fades it out, the faction's territories drawn until it is gone
    function setHlFaction(fid) {
      const now = performance.now();
      if (fid) hlFaction = fid;
      trTo(hlT, fid && hasTerr.has(fid) ? 1 : 0, motion ? HL_MS : 0, now);
      invalidate();
    }
    // whether any of the furniture's fades is under way at `now`
    function furnitureFading(now) {
      if (trRuns(hlT, now) || trRuns(nebT, now)) return true;
      for (let i = 0; i < terrs.length; i++) if (trRuns(terrs[i].op, now)) return true;
      for (let i = 0; i < flagTs.length; i++) if (trRuns(flagTs[i], now)) return true;
      return false;
    }

    // The labels' state, per system in `marks` order: opacity 0 where its rank is hidden at this zoom (unless lit),
    // .25 where it is dimmed, else 1; a lit label's text is white, its underline and tick full colour. Rank-2 labels
    // fade every change over .2 s; rank-1 ones appear and vanish at once and fade only when dimmed, over .3 s, as
    // rank-0 ones. u_lstate carries them to the shader: opacity, lit
    let lstate = [], lstateBytes = new Uint8Array(4);
    let lDirty = true, lRunning = false, lUpload = true;
    // a label keeps its fade (by system id) through setData(); prevIds as in buildStates()
    function buildLabelStates(prevIds) {
      const before = new Map(prevIds.map((id, i) => [id, lstate[i]]).filter(e => e[1]));
      lstate = marks.map(m => {
        const rank = rankOf(m.n), old = before.get(m.n.id);
        if (old) { old.rank = rank; return old; }
        return { rank, op: tr(rank === 0 ? 1 : 0), shown: rank === 0, lit: false, dim: false };
      });
      lstateBytes = new Uint8Array(Math.max(1, marks.length) * 4);
      lDirty = true;
    }
    let detail = -1; // the zoom's detail level (DETAIL): which ranks show
    function updateLabels(now) {
      for (const L of lstate) {
        const shown = L.rank === 0 || L.lit || (L.rank === 1 ? detail >= 1 : detail >= 2);
        const ms = !motion ? 0 : L.rank === 2 ? RANK2_MS : shown !== L.shown ? 0 : DIM_MS;
        L.shown = shown;
        trTo(L.op, shown ? (L.dim ? DIM_OPACITY : 1) : 0, ms, now);
      }
      lDirty = true;
    }
    // the values at `now` into lstateBytes; true while a transition runs
    function stepLabels(now) {
      if (!lDirty && !lRunning) return false;
      lRunning = false;
      for (let i = 0; i < lstate.length; i++) {
        const L = lstate[i];
        if (now < L.op.t0 + L.op.dur) lRunning = true;
        lstateBytes[i * 4] = Math.round(trAt(L.op, now) * 255);
        lstateBytes[i * 4 + 1] = L.lit ? 255 : 0;
        lstateBytes[i * 4 + 3] = 255;
      }
      lDirty = false;
      lUpload = true;
      return lRunning;
    }
    // the stub notes: their fade in and out as the view comes near (NEAR) and goes
    const nearT = tr(0);
    let near = false;

    // All text, built once: the glyphs of exactly the strings drawn (names, captions, mottos, corner letters, scale
    // labels, notes) in the weights and atlas sizes they need, their distance fields packed into one atlas, and the
    // instances of every text layer (TEXT_FLOATS each) with each layer's range. Nothing in it depends on the screen:
    // the shader scales it. Kept for a lost context. The labels' boxes for hit testing come with it
    function buildText() {
      const cv = document.createElement('canvas'), ctx = cv.getContext('2d', { willReadFrequently: true });
      const fontOf = (weight, S) => `${weight} ${S}px ${FONT}`;
      // the font's ascent and descent (em), from its metrics at a size big enough to be exact
      ctx.font = fontOf(400, 2048);
      const fm = ctx.measureText('M'), ASC = fm.fontBoundingBoxAscent / 2048, DESC = fm.fontBoundingBoxDescent / 2048;
      const glyphs = [], glyphMap = new Map();
      // the glyph of `ch` in a style: its ink box about its pen origin (atlas texels, y down), measured at its em
      function glyphOf(weight, S, ch) {
        const key = weight + '/' + S + '/' + ch;
        if (glyphMap.has(key)) return glyphMap.get(key);
        const m = ctx.measureText(ch); // ctx.font is the run's (see run())
        let g = { i: glyphs.length, ch, weight, S,
          l: Math.floor(-m.actualBoundingBoxLeft), r: Math.ceil(m.actualBoundingBoxRight),
          t: Math.floor(-m.actualBoundingBoxAscent), b: Math.ceil(m.actualBoundingBoxDescent) };
        if (!(g.r > g.l && g.b > g.t)) g = null; // no ink (a space)
        else glyphs.push(g);
        glyphMap.set(key, g);
        return g;
      }
      // a line of text as the browser lays it out: each character's pen position (its advance and the letter-spacing
      // of those before it), and its width, trailing letter-spacing included as Chrome counts it. In units of `size`
      function run(str, weight, S, size, spacing) {
        ctx.font = fontOf(weight, S);
        const k = size / S, cells = [];
        for (let i = 0; i < str.length; i++) {
          const ch = str[i];
          cells.push({ g: /\s/.test(ch) ? null : glyphOf(weight, S, ch), pen: ctx.measureText(str.slice(0, i)).width * k + i * spacing });
        }
        return { cells, k, size, S, width: ctx.measureText(str).width * k + str.length * spacing };
      }

      const data = [], boxes = new Array(marks.length).fill(null);
      const count = () => data.length / TEXT_FLOATS;
      // the cells of a line, o: { at: anchor, row, unit, li: label, moved: along its row, x: the pen's start, base:
      // the baseline (units from the anchor), stretch, col, halo, hw }. A cell spans its character's advance; the
      // line's first and last reach past their ink and halo, and every cell spans the line's ink and halo upright
      function line(R, o) {
        const n = R.cells.length, k = R.k, sx = o.stretch || 1, hw = o.hw || 0, halo = o.halo || [0, 0, 0, 0];
        const row = o.row || [0, 0], pen = j => o.x + R.cells[j].pen * sx;
        const gi = j => (j >= 0 && j < n && R.cells[j].g ? R.cells[j].g.i : -1);
        let top = 0, bot = 0;
        for (const c of R.cells) if (c.g) { top = Math.min(top, c.g.t * k); bot = Math.max(bot, c.g.b * k); }
        for (let i = 0; i < n; i++) {
          if (gi(i) < 0 && gi(i - 1) < 0 && gi(i + 1) < 0) continue; // a space between spaces: nothing to draw
          const g = R.cells[i].g;
          let x0 = pen(i), x1 = i + 1 < n ? pen(i + 1) : o.x + R.width * sx, bits = o.moved ? 1 : 0;
          if (i === 0) { bits |= 2; if (g) x0 = Math.min(x0, pen(i) + g.l * k * sx - hw); }
          if (i === n - 1) { bits |= 4; if (g) x1 = Math.max(x1, pen(i) + g.r * k * sx + hw); }
          data.push(o.at[0], o.at[1], row[0], row[1], o.unit, 0, o.li, bits, x0, o.base + top - hw, x1, o.base + bot + hw,
            pen(i), i > 0 ? pen(i - 1) : 0, i + 1 < n ? pen(i + 1) : 0, o.base, gi(i), gi(i - 1), gi(i + 1),
            R.size, R.S, sx, ...o.col, ...halo, hw);
        }
      }
      // a box (x0, y0, x1, y1 from the anchor) in colour col
      const box = (o, b, col) => data.push(o.at[0], o.at[1], ...(o.row || [0, 0]), o.unit, 1, o.li, o.moved ? 1 : 0, ...b,
        0, 0, 0, 0, -1, -1, -1, 0, 0, 1, ...col, 0, 0, 0, 0, 0);

      // the system labels, in the markers' order: each the name and its underline, the caption lines, the tick. A row
      // member's name, underline and tick move with its marker, its captions do not
      const r0 = count();
      for (const m of marks) {
        const n = m.n;
        if (n.nolabel) continue;
        const below = n.label === 'b', big = n.kind !== 'system';
        const c = rgb(n.faction === 'independent' ? '#ffffff' : facColor(n.faction));
        const o = { at: [m.x, m.y], row: m.row, unit: 0, li: m.i, halo: LABEL.halo, hw: LABEL.haloWidth, col: [...c, 1] };
        // the label's hit targets (label px): x0, y0, x1, y1, bits: 1 moved along the row, 2 a line of text (y0 its
        // baseline, y1 its font size: its box is the font's ascent and descent, which the browser rounds to device px)
        const hit = [];
        const off = big ? 10 : 6, tY = below ? off + 10 : -off - 4;
        // the name: its baseline at tY, the text and its padding centred on the system
        const R = run(n.name.toUpperCase(), big ? 700 : 400, SDF_EM, big ? LABEL.bigSize : LABEL.size, LABEL.spacing);
        const w = R.width + 2 * LABEL.pad, x0 = -w / 2 + LABEL.pad;
        line(R, Object.assign({}, o, { moved: true, x: x0, base: tY }));
        hit.push(x0, tY, x0 + R.width, R.size, 3);
        // the underline: 2 px under the baseline, or 10.5 px above it for a name below its system
        const uy = below ? tY - 20 + 9.5 : tY - 20 + 22, lineCol = [...c, LABEL.lineAlpha];
        box(Object.assign({}, o, { moved: true }), [-w / 2, uy, w / 2, uy + 1], lineCol);
        hit.push(-w / 2, uy, w / 2, uy + 1, 1);
        if (n.aff) {
          // The faction caption. A name above the system: the caption under the system, or above the name with
          // affAbove. A name below: the caption under the name, or above the system (where the name would be) with
          // affAbove. Lines of a caption above end at its lowest line's baseline and go up 10.5 apart
          const last = n.aff.length - 1;
          n.aff.forEach((s, i) => {
            const y = below
              ? (n.affAbove ? -off - 4 - (last - i) * 10.5 : tY + 12 + i * 11)
              : (n.affAbove ? tY - 12 - (last - i) * 10.5 : off + 11 + i * 11);
            const A = run(s.toUpperCase(), 400, SDF_EM, LABEL.affSize, LABEL.spacing);
            line(A, Object.assign({}, o, { x: -A.width / 2, base: y }));
            hit.push(-A.width / 2, y, A.width / 2, A.size, 2);
          });
        }
        // the tick: 1 × 2.5 px between the name and the system, centred on it
        const ty = below ? (big ? 7 : 3) : (big ? -11 : -7);
        box(Object.assign({}, o, { moved: true }), [-0.5, ty, 0.5, ty + 2.5], lineCol);
        hit.push(-0.5, ty, 0.5, ty + 2.5, 1);
        boxes[m.i] = new Float32Array(hit);
      }
      const labels = [r0, count() - r0];
      // the scale labels: 1.05 fs, a dark halo .175 fs past the outline
      const r1 = count();
      for (const [x, anchor, s] of RING_LABELS) {
        const below = s.endsWith('ly'), R = run(s, 400, SDF_EM, 1.05, 0);
        line(R, { at: [x, below ? 603 : 595], unit: 1, li: -1, x: anchor === 'end' ? -R.width : 0, base: below ? ASC * R.size : 0,
          col: [...rgb('#ffd800'), 1], halo: [...rgb(BG), 1], hw: 0.175 });
      }
      const scale = [r1, count() - r1];
      // the corner letters: 2.2 fs at .7
      const r2 = count();
      for (const [x, y, s, anchor] of CORNERS) {
        const R = run(s, 400, SDF_EM, 2.2, 0);
        line(R, { at: [x, y], unit: 1, li: -1, x: anchor === 'end' ? -R.width : 0, base: 0, col: [...rgb('#2bff4a'), 0.7] });
      }
      const corners = [r2, count() - r2];
      // the stub notes
      const r3 = count();
      for (const s of D.stubs || []) {
        if (!s.note) continue;
        for (const [dx, dy] of NOTE_AT) {
          const R = run(s.note, 400, SDF_EM, NOTE.size, 0);
          line(R, { at: [s.to[0] + dx, s.to[1] + dy], unit: 1, li: -1, x: 0, base: 0, col: [...rgb(NOTE.color), NOTE.opacity] });
        }
      }
      const notes = [r3, count() - r3];
      // the mottos, in map units, centred; with textLength the glyphs and spacing stretch to exactly that length
      const r4 = count();
      for (const [x, y, s, color, size, ls, weight, len] of MOTTOS) {
        const R = run(s.toUpperCase(), weight, SDF_EM_BIG, size, ls * size), sx = len ? len / R.width : 1;
        line(R, { at: [x, y], unit: 2, li: -1, x: -R.width * sx / 2, base: 0, stretch: sx, col: [...rgb(color), 1] });
      }
      const mottos = [r4, count() - r4];

      // the atlas: each glyph's cell is its ink box and room for the field outside it, packed in shelves, tallest
      // first; one Canvas2D pass paints every glyph, one read takes their coverage back
      const padOf = S => Math.ceil((S === SDF_EM_BIG ? SDF_BIG_OUT : SDF_OUT) * S) + 2, GAP = 2;
      for (const g of glyphs) { const P = padOf(g.S); g.w = g.r - g.l + 2 * P; g.h = g.b - g.t + 2 * P; }
      const order = glyphs.slice().sort((a, b) => b.h - a.h);
      const aw = 1024;
      let x = 0, y = 0, rowH = 0;
      for (const g of order) {
        if (x + g.w > aw) { x = 0; y += rowH + GAP; rowH = 0; }
        g.x = x; g.y = y;
        x += g.w + GAP;
        rowH = Math.max(rowH, g.h);
      }
      const ah = Math.max(1, y + rowH);
      cv.width = aw; cv.height = ah;
      ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left'; ctx.fillStyle = '#fff';
      for (const g of glyphs) {
        const P = padOf(g.S);
        ctx.font = fontOf(g.weight, g.S);
        g.ox = g.x + P - g.l; g.oy = g.y + P - g.t; // its pen origin, on whole texels as the ink box was measured
        ctx.fillText(g.ch, g.ox, g.oy);
      }
      const px = ctx.getImageData(0, 0, aw, ah).data, atlas = new Uint8Array(aw * ah);
      const big = Math.max(1, ...glyphs.map(g => g.w * g.h)), side = Math.max(1, ...glyphs.map(g => Math.max(g.w, g.h))) + 1;
      const outer = new Float64Array(big), inner = new Float64Array(big);
      const f = new Float64Array(side), v = new Uint16Array(side), z = new Float64Array(side + 1);
      const span = SDF_IN + SDF_OUT;
      for (const g of glyphs) {
        const { w, h } = g, P = padOf(g.S);
        for (let y = 0, j = 0; y < h; y++) {
          for (let x = 0, i = 4 * ((g.y + y) * aw + g.x) + 3; x < w; x++, j++, i += 4) {
            const a = px[i] / 255;
            if (a === 0) { outer[j] = INF; inner[j] = 0; }
            else if (a === 1) { outer[j] = 0; inner[j] = INF; }
            else { const d = 0.5 - a; outer[j] = d > 0 ? d * d : 0; inner[j] = d < 0 ? d * d : 0; }
          }
        }
        // outside distances: the columns through the ink box first (the others hold no ink: they stay as they are
        // until the rows take them), then every row
        for (let x = P - 1; x < w - P + 1; x++) edt1(outer, x, w, h, f, v, z);
        for (let y = 0; y < h; y++) edt1(outer, y * w, 1, w, f, v, z);
        // inside distances only where there is ink: its box and a texel around it, the rest of the cell is outside
        edt(inner, P - 1, P - 1, w - 2 * P + 2, h - 2 * P + 2, w, f, v, z);
        for (let y = 0, j = 0; y < h; y++) {
          for (let x = 0, i = (g.y + y) * aw + g.x; x < w; x++, j++, i++) {
            const d = (Math.sqrt(outer[j]) - Math.sqrt(inner[j])) / g.S; // em, > 0 outside
            atlas[i] = Math.round(clamp((SDF_OUT - d) / span, 0, 1) * 255);
          }
        }
      }
      cv.width = cv.height = 0; // let the canvas go
      // the glyph table (u_glyphs): per glyph its cell (with half a texel kept clear of the bilinear edge) and origin
      const table = new Float32Array(Math.max(1, glyphs.length) * 8);
      glyphs.forEach((g, i) => table.set([g.x + 0.5, g.y + 0.5, g.x + g.w - 0.5, g.y + g.h - 0.5, g.ox, g.oy, 0, 0], i * 8));
      return { atlas, aw, ah, table, data: new Float32Array(data), boxes, ASC, DESC, labels, scale, corners, notes, mottos };
    }
    let TX = null, textDirty = false; // textDirty: moveSystem() changed TX.data

    // The markers' atlas and instances, for the screen's pixel density: built at boot and again when it changes
    // (the instances hold the sprites' boxes, which depend on it). The atlas canvas is kept for a lost context
    let MK = null, mkUploaded = false, mkDataDirty = false;
    const scratch = []; // canvases the glows are made in
    function buildMarkers() {
      const r = devicePixelRatio || 1, GAP = 2; // texels between sprites, so that sampling never bleeds across
      const halfOf = reach => Math.ceil(reach * r) + 2; // half a sprite's side, texels: its reach and a margin
      // the sprites: per part its look and its glow, the unknown capital's ring once per label scale side by side
      const sprites = new Map();
      const want = (key, w, h, half, paint) => { if (!sprites.has(key)) sprites.set(key, { w, h, half, paint }); };
      let lsStep = 0; // texels from one label scale's sprite to the next
      for (const m of marks) for (const p of m.parts) {
        if (p.ls) {
          const half = halfOf(p.r * LS_MAX / 50), n = LS_MAX - LS_MIN + 1;
          lsStep = 2 * half + GAP;
          want(p.key, n * (2 * half + GAP) - GAP, 2 * half, half, (ctx, x, y) => {
            for (let i = 0; i < n; i++) {
              const s = r * (LS_MIN + i) / 50;
              ctx.setTransform(s, 0, 0, s, x + i * (2 * half + GAP) + half, y + half);
              p.draw(ctx);
            }
          });
        } else if (!p.ring) {
          const half = halfOf(p.r);
          want(p.key, 2 * half, 2 * half, half, (ctx, x, y) => { ctx.setTransform(r, 0, 0, r, x + half, y + half); p.draw(ctx); });
        }
        const gh = halfOf(p.r + GLOW_REACH);
        want(p.key + ':glow', 2 * gh, 2 * gh, gh, (ctx, x, y) => paintGlow(ctx, x, y, gh, p, p.color || m.color, r));
      }
      // shelf packing, tallest first
      const list = [...sprites.values()].sort((a, b) => b.h - a.h);
      const aw = Math.max(1024, ...list.map(s => s.w + GAP));
      let x = 0, y = 0, rowH = 0;
      for (const s of list) {
        if (x + s.w > aw) { x = 0; y += rowH + GAP; rowH = 0; }
        s.x = x; s.y = y;
        x += s.w + GAP;
        rowH = Math.max(rowH, s.h);
      }
      const ah = y + rowH;
      const canvas2 = document.createElement('canvas');
      canvas2.width = aw; canvas2.height = Math.max(1, ah);
      const ctx = canvas2.getContext('2d');
      for (const s of list) {
        ctx.save();
        ctx.beginPath(); ctx.rect(s.x, s.y, s.w, s.h); ctx.clip();
        s.paint(ctx, s.x, s.y);
        ctx.restore();
      }
      // the instances: per system the glows of its parts (seen only while it is lit, under all its parts), its parts,
      // and its white ring (no glow)
      const count = marks.reduce((c, m) => c + 2 * m.parts.length + 1, 0), data = new Float32Array(count * MARK_FLOATS);
      let o = 0;
      const put = (m, s, uv, p, role, shape, col, alpha) => {
        const row = m.row || [0, 0], pv = p.pivot || [0, 0], h = s ? s.half / r : 0;
        data.set([m.x, m.y, row[0], row[1], -h, -h, h, h, uv[0], uv[1], uv[2], uv[3], pv[0], pv[1],
          ANIM[p.anim] || 0, p.delay || 0, role, shape, m.i, col[0], col[1], col[2], alpha], o);
        o += MARK_FLOATS;
      };
      const uvOf = s => [s.x, s.y, s.x + 2 * s.half, s.y + 2 * s.half];
      for (const m of marks) {
        const c = rgb(m.color);
        for (const p of m.parts) { const s = sprites.get(p.key + ':glow'); put(m, s, uvOf(s), p, 1, p.ls ? 3 : 0, c, 1); }
        for (const p of m.parts) {
          if (p.ring) put(m, null, [p.ring[0], p.ring[1], 0, 0], p, 0, 1, rgb(p.color), 1);
          else { const s = sprites.get(p.key); put(m, s, uvOf(s), p, 0, p.ls ? 2 : 0, c, 1); }
        }
        put(m, null, [m.ringR, RING_HOVER.width, 0, 0], {}, 2, 1, [1, 1, 1], RING_HOVER.opacity);
      }
      MK = { ratio: r, canvas: canvas2, aw, ah: Math.max(1, ah), data, count, lsStep };
      mkUploaded = false;
    }
    // A lit marker's glow, as CSS draws drop-shadow(0 0 3px) drop-shadow(0 0 6px) under it: the first shadow is the
    // part's alpha blurred in its colour, the second the blur of the part over the first shadow. The atlas takes the
    // glow alone (the first shadow over the second): a lit marker draws the glows of all its parts, then the parts.
    // Each part glows on its own here where CSS blurs the marker as a whole: they differ only where glows overlap
    function paintGlow(dst, x, y, half, p, color, r) {
      const S = 2 * half;
      const c2d = i => {
        const cv = scratch[i] || (scratch[i] = document.createElement('canvas'));
        cv.width = S; cv.height = S; // also clears it and resets its state
        return cv.getContext('2d');
      };
      const tint = ctx => { // the alpha of what is on it, in the glow's colour
        ctx.globalCompositeOperation = 'source-in';
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, S, S);
        ctx.globalCompositeOperation = 'source-over';
      };
      const t = c2d(0);
      t.setTransform(r, 0, 0, r, half, half);
      p.draw(t);
      const m = c2d(1);
      m.drawImage(t.canvas, 0, 0);
      tint(m);
      const s1 = c2d(2);
      blurInto(s1, m.canvas, GLOW_SIGMA[0] * r, color);
      m.clearRect(0, 0, S, S);
      m.drawImage(s1.canvas, 0, 0);
      m.drawImage(t.canvas, 0, 0);
      tint(m);
      const s2 = c2d(3);
      blurInto(s2, m.canvas, GLOW_SIGMA[1] * r, color);
      dst.setTransform(1, 0, 0, 1, 0, 0);
      dst.drawImage(s2.canvas, x, y);
      dst.drawImage(s1.canvas, x, y);
    }
    // a Gaussian blur (sigma in canvas px) of `src` into `dst`. Canvas filters are the CSS ones; without them (older
    // Safari) a shadow does it, cast from a copy drawn off the canvas (shadowBlur is 2 sigma)
    function blurInto(dst, src, sigma, color) {
      if ('filter' in dst) {
        dst.filter = `blur(${sigma}px)`;
        dst.drawImage(src, 0, 0);
        dst.filter = 'none';
        return;
      }
      const off = src.width + 8 * sigma;
      dst.shadowColor = color;
      dst.shadowBlur = 2 * sigma;
      dst.shadowOffsetX = off;
      dst.drawImage(src, -off, 0);
      dst.shadowColor = 'transparent';
    }

    // ---------- flags: baking ----------
    // Each flag's SVG markup, with its defs and its faction's clip, is drawn by the browser through an <img> of an SVG
    // blob into a canvas at flagS device px per map unit, and shown as a mipmapped texture on a quad over the bake's
    // box: the shapes' bounds and FLAG_M, no wider than the clipping territories (+1 for the half-unit shift), out to
    // whole pixels of the bake. The canvas is kept for a lost context
    const flagS = FLAG_S(devicePixelRatio || 1);
    // made again (and baked again) by setData() only when the territories' shapes or factions change
    let flags = [], flagsKey = null, flagGen = 0, baked = null; // baked: the promise of the last bakeFlags()
    function buildFlags() {
      const key = JSON.stringify(D.territories.map(t => [t.faction, t.points, t.holes || null]));
      if (key === flagsKey) { for (const fl of flags) fl.T = flagT[fl.art.f] || tr(1); return false; }
      flagsKey = key;
      for (const fl of flags) if (fl.tex && !lost) gl.deleteTexture(fl.tex);
      flags = FLAGS.map(F => {
        const ts = D.territories.filter(t => t.faction === F.f && t.faction !== 'independent');
        let [x0, y0, x1, y1] = [F.box[0] - FLAG_M, F.box[1] - FLAG_M, F.box[2] + FLAG_M, F.box[3] + FLAG_M];
        if (ts.length) {
          const ps = ts.flatMap(t => t.points), xs = ps.map(p => p[0]), ys = ps.map(p => p[1]);
          x0 = Math.max(x0, Math.min(...xs)); x1 = Math.min(x1, Math.max(...xs) + 1);
          y0 = Math.max(y0, Math.min(...ys)); y1 = Math.min(y1, Math.max(...ys) + 1);
        }
        x0 = Math.floor(x0 * flagS) / flagS; y0 = Math.floor(y0 * flagS) / flagS;
        // none of the faction's territories reaches the flag (a new one drawn elsewhere): nothing of it shows
        const cw = Math.max(0, Math.ceil((x1 - x0) * flagS)), ch = Math.max(0, Math.ceil((y1 - y0) * flagS));
        // T: the faction's step back under a legend focus (refreshFocus())
        return { art: F, ts, T: flagT[F.f] || tr(1), x0, y0, cw, ch,
          box: new Float32Array([x0, y0, x0 + cw / flagS, y0 + ch / flagS]), canvas: null, tex: null };
      });
      return true;
    }

    // Everything above that depends on the data, from D: at boot and in setData(). The markers' atlas and instances
    // (buildMarkers()) depend on the screen too and are made by the caller. Returns whether the flags need a bake
    function buildScene() {
      const prevIds = marks.map(m => m.n.id);
      nodeById = new Map((D.nodes || []).map(n => [n.id, n]));
      buildFactions();
      buildShapes();
      buildGateways();
      buildMarks();
      buildStates(prevIds);
      buildLabelStates(prevIds);
      TX = buildText();
      textDirty = false;
      return buildFlags();
    }
    buildScene();

    // ---------- WebGL ----------
    // no WebGL2 (switched off, or not supported): create() returns null and the shell shows its fallback
    const { antialias, decorFps, maxFps } = quality(rendererName(), options);
    const gl = canvas.getContext('webgl2', { antialias, alpha: false, depth: false, stencil: true, premultipliedAlpha: true });
    if (!gl) return null;

    function compile(type, src) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        throw new Error('shader compile failed: ' + gl.getShaderInfoLog(sh) + '\n' + src.split('\n').map((l, i) => String(i + 1).padStart(3) + ' ' + l).join('\n'));
      }
      return sh;
    }
    // a linked program with its uniform locations in `u` and attribute locations in `a`, by their GLSL names
    function program(vs, fs) {
      const head = '#version 300 es\nprecision highp float;\n', p = gl.createProgram();
      gl.attachShader(p, compile(gl.VERTEX_SHADER, head + vs));
      gl.attachShader(p, compile(gl.FRAGMENT_SHADER, head + OUT_GLSL + fs));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error('link failed: ' + gl.getProgramInfoLog(p));
      const u = {}, a = {};
      for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) {
        const info = gl.getActiveUniform(p, i);
        u[info.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, info.name);
      }
      for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES); i < n; i++) {
        const info = gl.getActiveAttrib(p, i);
        a[info.name] = gl.getAttribLocation(p, info.name);
      }
      return { p, u, a };
    }
    function buffer(data) {
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      return b;
    }
    // a vertex array from an interleaved float buffer: attrs { a_name: [size, offset] } in floats; `first`: the record
    // it starts at (WebGL2 draws instances from the first one only, so a range of instances gets a vertex array of its own)
    function vertexArray(prog, buf, stride, attrs, divisor, first = 0) {
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      for (const name in attrs) {
        const loc = prog.a[name];
        if (loc === undefined || loc < 0) continue; // optimised away
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, attrs[name][0], gl.FLOAT, false, stride * 4, (first * stride + attrs[name][1]) * 4);
        if (divisor) gl.vertexAttribDivisor(loc, divisor);
      }
      gl.bindVertexArray(null);
      return vao;
    }
    function texture(filter) {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    }
    function setCamera(prog, f) {
      gl.uniform2f(prog.u.u_center, f.x, f.y);
      gl.uniform1f(prog.u.u_k, f.k);
      gl.uniform2f(prog.u.u_size, f.w, f.h);
      if (prog.u.u_dpr) gl.uniform1f(prog.u.u_dpr, f.dpr);
    }

    // the starfield (seedStars() below), uploaded with the next frame
    let starData = new Float32Array(0), starCount = 0, starsUploaded = false;

    // GPU objects, made by initGL() at boot and again after a lost context is restored
    let G = null;
    function initGL() {
      const line = program(LINE_VS, LINE_FS(W, H));
      const fill = program(FILL_VS, FILL_FS(W, H));
      const star = program(STAR_VS, STAR_FS), sbuf = gl.createBuffer();
      const neb = program(NEB_VS, NEB_FS);
      const nbuf = buffer(new Float32Array(NEB.flatMap(([cx, cy, r, c, a]) => [cx, cy, r, ...c.split(',').map(v => v / 255), a])));
      const grid = program(GRID_VS, GRID_FS);
      const VS = '#define VERTEX_STYLE\n', gw = program(VS + LINE_VS, VS + LINE_FS(W, H));
      const mark = program(MARK_VS, MARK_FS), mbuf = gl.createBuffer();
      const text = program(TEXT_VS, TEXT_FS);
      G = {
        text, lstate: texture(gl.NEAREST),
        gw,
        // the atlas is sampled bilinearly: parts at rest land texel on pixel, turning and scaling ones are filtered
        mark, mbuf, mvao: vertexArray(mark, mbuf, MARK_FLOATS, MARK_ATTRS, 1), atlas: texture(gl.LINEAR), state: texture(gl.NEAREST),
        line, fill,
        star, sbuf, svao: vertexArray(star, sbuf, 8, { a_xy: [2, 0], a_r: [1, 2], a_a: [1, 3], a_p: [1, 4], a_s: [1, 5], a_d: [1, 6], a_c: [1, 7] }),
        neb, nvao: vertexArray(neb, nbuf, 7, { a_c: [3, 0], a_col: [4, 3] }, 1),
        grid, gvao: gl.createVertexArray(),
        flag: program(FLAG_VS, FLAG_FS), qvao: gl.createVertexArray(),
        scene: null, // uploadScene()
      };
      uploadScene();
      for (const fl of flags) fl.tex = null; // uploaded again with the next frame that draws it
      setOutSpace();
      starsUploaded = false;
      mkUploaded = false;
      stateUpload = true;
      lUpload = true;
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); // premultiplied source-over
    }
    // The data's GPU objects: the lines, the tints, the gateways and the text with its atlas. At boot, after a lost
    // context (initGL()) and after setData(); the previous ones are deleted
    function uploadScene() {
      const S = G.scene;
      if (S) {
        for (const b of S.buffers) gl.deleteBuffer(b);
        for (const v of S.vaos) gl.deleteVertexArray(v);
        for (const t of S.textures) gl.deleteTexture(t);
      }
      const { text, line, fill, gw } = G;
      const lbuf = buffer(new Float32Array(lineData)), fbuf = buffer(new Float32Array(fillData));
      const gwbuf = buffer(new Float32Array(gwData)), tbuf = buffer(TX.data);
      gwDirty = false;
      textDirty = false;
      const tvao = range => vertexArray(text, tbuf, TEXT_FLOATS, TEXT_ATTRS, 1, range[0]);
      // the distance fields, mipmapped for the rare tiny text (see TEXT_VS); the glyph table; the labels' state
      const sdf = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, sdf);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, TX.aw, TX.ah, 0, gl.RED, gl.UNSIGNED_BYTE, TX.atlas);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const glyphs = texture(gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, TX.table.length / 4, 1, 0, gl.RGBA, gl.FLOAT, TX.table);
      Object.assign(G, {
        sdf, glyphs, tbuf, gwbuf,
        tvao: { labels: tvao(TX.labels), scale: tvao(TX.scale), corners: tvao(TX.corners), notes: tvao(TX.notes), mottos: tvao(TX.mottos) },
        gwvao: vertexArray(gw, gwbuf, GW_FLOATS, GW_ATTRS),
        lvao: vertexArray(line, lbuf, STROKE_FLOATS, LINE_ATTRS),
        fvao: vertexArray(fill, fbuf, FILL_FLOATS, { a_pos: [2, 0], a_col: [3, 2], a_fade: [4, 5], a_cut: [4, 9], a_t: [1, 13] }),
      });
      G.lbuf = lbuf; G.fbuf = fbuf;
      G.scene = { buffers: [lbuf, fbuf, gwbuf, tbuf], vaos: [...Object.values(G.tvao), G.gwvao, G.lvao, G.fvao], textures: [sdf, glyphs] };
      stateUpload = true;
      lUpload = true;
    }
    // The drawing buffer's colour space, as the browser's for the rest of the page (see OUT_GLSL): Display P3 on a
    // wide-gamut screen, where the browser supports it, else sRGB. Told to every program (u_p3: a uniform keeps its
    // value in its program) and the clear colour; again when the window goes to another screen
    let p3 = false, bgOut = BG_RGB;
    const wideGamut = matchMedia('(color-gamut: p3)');
    function setOutSpace() {
      p3 = 'drawingBufferColorSpace' in gl && wideGamut.matches;
      const space = p3 ? 'display-p3' : 'srgb';
      if (gl.drawingBufferColorSpace !== space) gl.drawingBufferColorSpace = space; // the buffer is made anew: redrawn
      bgOut = p3 ? srgbToP3(BG_RGB) : BG_RGB;
      for (const k in G) {
        const P = G[k];
        if (P && P.p && P.u.u_p3) { gl.useProgram(P.p); gl.uniform1i(P.u.u_p3, p3 ? 1 : 0); }
      }
    }
    wideGamut.addEventListener('change', () => { if (G && !lost) { setOutSpace(); invalidate(); } });

    // before anything listens: a map that cannot draw is not made at all, and the shell shows its fallback
    try { initGL(); } catch (e) { console.error(e); return null; }

    // the starfield, seeded (Park-Miller): about one star per 2600 px² of the window
    function seedStars() {
      let seed = 1337;
      const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      const n = Math.round(rect.width * rect.height / 2600);
      starData = new Float32Array(n * 8);
      for (let i = 0; i < n; i++) {
        const di = i % 3, depth = STAR_D[di];
        const x = rnd() * 4096, y = rnd() * 4096, r = 0.35 + rnd() * (depth * 3), a = 0.25 + rnd() * 0.6;
        const p = rnd() * 6.28, s = 0.4 + rnd() * 1.6;
        const c = rnd() < 0.12 ? 1 : rnd() < 0.2 ? 2 : 0;
        starData.set([x, y, r, a, p, s, di, c], i * 8);
      }
      starCount = n;
      starsUploaded = false;
    }

    // a fresh stencil reference per stencilled line: a sample takes that line's first fragment and rejects the rest
    let stencilRef = 0;
    function nextStencil() {
      if (++stencilRef > 255) { gl.clear(gl.STENCIL_BUFFER_BIT); stencilRef = 1; }
      return stencilRef;
    }
    // a line range of the shared buffer, with style s: { rgb, width, opacity, dash, round, fade };
    // stencil: each pixel painted once by this call (an opacity < 1 does not darken its own overlaps);
    // gapW, group: a territory's border line, the width (CSS px) of the gap drawn over it next and the opacity of
    // the two as one group (see LINE_FS)
    function drawLine(f, [first, count], s, opacity, stencil, gapW = 0, group = 1) {
      if (!count || !(opacity > 0)) return;
      const P = G.line, u = P.u;
      gl.useProgram(P.p);
      setCamera(P, f);
      gl.uniform4f(u.u_color, s.rgb[0], s.rgb[1], s.rgb[2], opacity);
      const hw = s.width / 2;
      gl.uniform1f(u.u_e, hw + 1.5 / f.dpr); // 1.5 device px of margin for the antialiased edge
      gl.uniform1f(u.u_hw, hw * f.dpr);
      gl.uniform2f(u.u_dash, s.dash ? s.dash[0] * f.dpr : 0, s.dash ? s.dash[1] * f.dpr : 0);
      gl.uniform1f(u.u_round, s.round ? 1 : 0);
      gl.uniform4fv(u.u_fade, s.fade || NO_FADE);
      gl.uniform1f(u.u_gapHw, gapW / 2 * f.dpr);
      gl.uniform1f(u.u_group, group);
      if (stencil) {
        gl.enable(gl.STENCIL_TEST);
        gl.stencilFunc(gl.NOTEQUAL, nextStencil(), 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
      }
      gl.bindVertexArray(G.lvao);
      gl.drawArrays(gl.TRIANGLES, first, count);
      if (stencil) gl.disable(gl.STENCIL_TEST);
    }

    // The flags' bake (see «flags: baking» above), after boot: the first frame does not wait for it, and each flag is
    // drawn from the frame after its own bake. One at a time, in order
    async function bakeFlags() {
      const gen = ++flagGen, list = flags; // a newer bake (setData()) takes over from this one
      await new Promise(r => setTimeout(r));
      for (const fl of list) {
        if (gen !== flagGen) return;
        if (!fl.cw || !fl.ch) continue;
        try {
          const F = fl.art;
          const clip = fl.ts.length ? svgTag('clipPath', { id: 'clip' },
            fl.ts.map(t => svgTag('path', { d: terrPathD(t), 'clip-rule': 'evenodd' })).join('')) : '';
          const doc = svgTag('svg', { xmlns: 'http://www.w3.org/2000/svg', width: fl.cw, height: fl.ch,
            viewBox: `${fl.x0} ${fl.y0} ${fl.cw / flagS} ${fl.ch / flagS}` },
          svgTag('defs', null, (F.defs || '') + clip) + svgTag('g', { 'clip-path': clip ? 'url(#clip)' : null }, svgTag('g', F.attrs, F.body)));
          const src = URL.createObjectURL(new Blob([doc], { type: 'image/svg+xml' }));
          const img = new Image();
          img.src = src;
          try { await img.decode(); } finally { URL.revokeObjectURL(src); }
          const cv = document.createElement('canvas');
          cv.width = fl.cw; cv.height = fl.ch;
          cv.getContext('2d').drawImage(img, 0, 0, fl.cw, fl.ch);
          fl.canvas = cv;
          invalidate();
        } catch (e) { console.warn('flag ' + fl.art.f + ': not baked', e); } // that flag is left out
      }
    }
    // a baked flag's texture (premultiplied, mipmapped: the overview shows it at under half its density), with the next
    // frame that draws it
    function uploadFlag(fl) {
      fl.tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, fl.tex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, fl.canvas);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }

    // the markers' atlas (premultiplied, as everything here is blended) and instances, after buildMarkers() or a
    // lost context
    function uploadMarkers() {
      gl.bindTexture(gl.TEXTURE_2D, G.atlas);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, MK.canvas);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.bindBuffer(gl.ARRAY_BUFFER, G.mbuf);
      gl.bufferData(gl.ARRAY_BUFFER, MK.data, gl.STATIC_DRAW);
      mkUploaded = true;
      mkDataDirty = false;
    }
    function uploadState() {
      gl.bindTexture(gl.TEXTURE_2D, G.state);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, stateBytes.length / 4, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, stateBytes);
      stateUpload = false;
    }
    // a text layer's instances (see TEXT_VS) at the layer's opacity
    function drawText(f, which, range, alpha) {
      if (!range[1] || !(alpha > 0)) return;
      if (textDirty) { // moveSystem(): the labels' instances, in place
        const a = TX.labels[0] * TEXT_FLOATS, b = (TX.labels[0] + TX.labels[1]) * TEXT_FLOATS;
        gl.bindBuffer(gl.ARRAY_BUFFER, G.tbuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, a * 4, TX.data.subarray(a, b));
        textDirty = false;
      }
      if (lUpload) {
        gl.bindTexture(gl.TEXTURE_2D, G.lstate);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, lstateBytes.length / 4, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, lstateBytes);
        lUpload = false;
      }
      const P = G.text, u = P.u;
      gl.useProgram(P.p);
      setCamera(P, f);
      gl.uniform2f(u.u_res, cw, ch);
      gl.uniform1f(u.u_ls, f.ls);
      gl.uniform1f(u.u_fs, f.fs);
      gl.uniform1f(u.u_alpha, alpha);
      gl.uniform2f(u.u_atlas, TX.aw, TX.ah);
      gl.uniform1f(u.u_bold, TEXT_BOLD);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, G.lstate);
      gl.uniform1i(u.u_lstate, 2);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, G.glyphs);
      gl.uniform1i(u.u_glyphs, 1);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, G.sdf);
      gl.uniform1i(u.u_sdf, 0);
      gl.bindVertexArray(G.tvao[which]);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, range[1]);
    }

    // ---------- layers ----------
    // Bottom to top. `group`: the legend toggle that hides it (setLayers()); `intro`: its fade-in, [duration, delay] ms
    const LAYERS = [
      { name: 'stars', draw(f) {
        if (!starCount) return;
        const P = G.star, u = P.u;
        if (!starsUploaded) { gl.bindBuffer(gl.ARRAY_BUFFER, G.sbuf); gl.bufferData(gl.ARRAY_BUFFER, starData, gl.STATIC_DRAW); starsUploaded = true; }
        gl.useProgram(P.p);
        gl.uniform2f(u.u_size, f.w, f.h);
        gl.uniform1f(u.u_dpr, f.dpr);
        gl.uniform2f(u.u_view, f.x, f.y);
        gl.uniform1f(u.u_fitK, fitK);
        gl.uniform1f(u.u_rel, f.k / fitK);
        gl.uniform1f(u.u_t, f.t * 0.001);
        gl.uniform1f(u.u_tw, motion ? 1 : 0);
        gl.uniform3fv(u.u_depth, STAR_D);
        gl.uniform3fv(u.u_col, STAR_RGB);
        gl.bindVertexArray(G.svao);
        gl.drawArraysInstanced(gl.POINTS, 0, starCount, 9);
      } },
      { name: 'plate', group: 'markup', draw(f) { drawLine(f, plate.range, plate.s, plate.s.opacity, true); } },
      // a faction focus steps them back (FOCUS.nebulae)
      { name: 'nebulae', group: 'markup', draw(f) {
          gl.useProgram(G.neb.p);
          setCamera(G.neb, f);
          gl.uniform1f(G.neb.u.u_alpha, trAt(nebT, f.t));
          gl.bindVertexArray(G.nvao);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, NEB.length);
        } },
      { name: 'grid', group: 'markup', draw(f) {
        const P = G.grid;
        gl.useProgram(P.p);
        setCamera(P, f);
        gl.uniform2f(P.u.u_extent, W, H);
        gl.uniform4fv(P.u.u_minor, GRID_COL.minor);
        gl.uniform4fv(P.u.u_major, GRID_COL.major);
        gl.uniform4fv(P.u.u_axis, GRID_COL.axis);
        gl.bindVertexArray(G.gvao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      } },
      // each ring is drawn with its own opacity: where they cross they add up
      { name: 'rings', group: 'markup', draw(f) {
        const fo = overviewOpacity(f.k);
        if (fo > 0) for (const r of rings) drawLine(f, r.range, r.s, r.base * fo, true);
      } },
      // the corner letters α β γ δ, then the mottos (FORBIDDEN AREA, the Dionaea motto), under the territories
      { name: 'corners', group: 'markup', draw(f) { drawText(f, 'corners', TX.corners, 1); } },
      { name: 'mottos', group: 'territories', draw(f) { drawText(f, 'mottos', TX.mottos, 1); } },
      // the faction flags, under the tints and borders: the overview's opacity times its faction's step back
      { name: 'flags', group: 'territories', draw(f) {
        const fo = overviewOpacity(f.k), P = G.flag, u = P.u;
        if (!(fo > 0)) return;
        let set = false;
        for (const fl of flags) {
          const a = fo * trAt(fl.T, f.t);
          if (!fl.canvas || !(a > 0)) continue;
          if (!set) {
            set = true;
            gl.useProgram(P.p);
            setCamera(P, f);
            gl.activeTexture(gl.TEXTURE0);
            gl.uniform1i(u.u_tex, 0);
            gl.bindVertexArray(G.qvao);
          }
          if (!fl.tex) uploadFlag(fl); // binds it
          else gl.bindTexture(gl.TEXTURE_2D, fl.tex);
          gl.uniform4fv(u.u_box, fl.box);
          gl.uniform1f(u.u_alpha, a);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
      } },
      // the tints, each at its territory's opacity (a faction focus steps the other factions' back)
      { name: 'terr-fill', group: 'territories', intro: [1200, 0], draw(f) {
        for (const it of terrs) terrOps[it.index] = trAt(it.op, f.t);
        const P = G.fill;
        gl.useProgram(P.p);
        setCamera(P, f);
        gl.uniform1f(P.u.u_alpha, TERR.fillOpacity * f.intro);
        gl.uniform1fv(P.u.u_op, terrOps);
        gl.bindVertexArray(G.fvao);
        gl.drawArrays(gl.TRIANGLES, 0, fillData.length / FILL_FLOATS);
      } },
      // in data order, each territory's line then its gap: a later border covers the gap of an earlier one where they
      // run together. The two fade as one (see LINE_FS)
      { name: 'terr-line', group: 'territories', intro: [1200, 0], draw(f) {
        for (const it of terrs) {
          const a = trAt(it.op, f.t) * f.intro;
          drawLine(f, it.line, it.lineS, it.base[0] * a, true, it.gapS.width, a);
          drawLine(f, it.gap, it.gapS, it.base[1] * a, true);
        }
      } },
      // the highlighted faction's second tint, from the tints' triangles of its territories; a territory a faction
      // focus steps back has its own stepped back at once
      { name: 'highlight', group: 'territories', draw(f) {
        const a = trAt(hlT, f.t);
        if (!(a > 0) || hlFaction === null) return;
        for (const it of terrs) hlOps[it.index] = HL_OPACITY * (it.hlBack ? FOCUS.hl : 1);
        const P = G.fill;
        gl.useProgram(P.p);
        setCamera(P, f);
        gl.uniform1f(P.u.u_alpha, a);
        gl.uniform1fv(P.u.u_op, hlOps);
        gl.bindVertexArray(G.fvao);
        for (const it of terrs) if (it.t.faction === hlFaction) gl.drawArrays(gl.TRIANGLES, it.fill[0], it.fill[1]);
      } },
      // all gateways in one call, the style per vertex; no stencil, so where lines cross they add up
      { name: 'gateways', group: 'gateways', intro: [1600, 500], draw(f) {
          const a = gwOpacity * f.intro;
          if (gwDirty) { // moveSystem()
            gl.bindBuffer(gl.ARRAY_BUFFER, G.gwbuf);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(gwData), gl.STATIC_DRAW);
            gwDirty = false;
          }
          if (!gwCount || !(a > 0)) return;
          const P = G.gw, u = P.u, hw = GW.width / 2;
          gl.useProgram(P.p);
          setCamera(P, f);
          gl.uniform1f(u.u_e, hw + 1.5 / f.dpr);
          gl.uniform1f(u.u_hw, hw * f.dpr);
          gl.uniform1f(u.u_round, 1);
          gl.uniform4fv(u.u_fade, NO_FADE);
          gl.uniform1f(u.u_alpha, a);
          gl.bindVertexArray(G.gwvao);
          gl.drawArrays(gl.TRIANGLES, 0, gwCount);
        } },
      // the «?» marks about a stub's far end, close up only; they fade with the gateways
      { name: 'gw-notes', group: 'gateways', intro: [1600, 500], draw(f) {
        drawText(f, 'notes', TX.notes, trAt(nearT, f.t) * gwOpacity * f.intro);
      } },
      // the scale labels 1 ps, 10 ly, 10 ps, 50 ly: they dissolve with the rings
      { name: 'scale-labels', group: 'markup', draw(f) { drawText(f, 'scale', TX.scale, overviewOpacity(f.k)); } },
      // system markers (see MARK_VS): one call for all, each system its glows (lit only), its parts and its white ring
      { name: 'markers', intro: [800, 0], draw(f) {
        if (!MK || !MK.count) return;
        if (!mkUploaded) uploadMarkers();
        else if (mkDataDirty) { // moveSystem(): the instances only, the atlas stays
          gl.bindBuffer(gl.ARRAY_BUFFER, G.mbuf);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, MK.data);
          mkDataDirty = false;
        }
        if (stateUpload) uploadState();
        const P = G.mark, u = P.u;
        gl.useProgram(P.p);
        setCamera(P, f);
        gl.uniform2f(u.u_res, cw, ch);
        gl.uniform1f(u.u_tx, MK.ratio);
        gl.uniform2f(u.u_atlas, MK.aw, MK.ah);
        gl.uniform2f(u.u_spin, f.spin, f.spinFast);
        gl.uniform1f(u.u_beat, f.beat);
        gl.uniform1f(u.u_ls, f.ls);
        gl.uniform1f(u.u_lsU, (Math.round(f.ls * 50) - LS_MIN) * MK.lsStep);
        gl.uniform1f(u.u_alpha, f.intro);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, G.state);
        gl.uniform1i(u.u_state, 1);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, G.atlas);
        gl.uniform1i(u.u_tex, 0);
        gl.bindVertexArray(G.mvao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, MK.count);
      } },
      // the system labels, each over the ones before it
      { name: 'labels', group: 'labels', intro: [800, 0], draw(f) { drawText(f, 'labels', TX.labels, f.intro); } },
    ];
    // the legend's «подписи», «гейтвеи», «границы» and «разметка» (setLayers())
    const visibleGroups = { labels: true, gateways: true, markup: true, territories: true };

    // ---------- frames ----------
    // Drawn on demand: a frame is requested when something changed, and the loop runs on only while something moves
    // (a fly-to or an eased zoom, the intro fade, a system fading in or out, an animated marker in view). Without an
    // animated marker in view the stars twinkle at ~10 frames a second
    let raf = 0, inFrame = false, dirty = false, lost = false, twinkleTimer = 0;
    // decorFps: while only the markers' animation wants frames, the loop runs on but draws just those that are due;
    // maxFps: the same for every frame
    let paced = false, drawnAt = -Infinity;
    let anim = null; // the step of a running fly-to or eased zoom, called with the frame time before drawing
    let dpr = 1, cw = 0, ch = 0;
    // the intro fade-in, per layer its `intro`; ended by the first zoom or
    // after 2.6 s
    let introAt = NaN, introOn = motion, lastK = null;
    const INTRO_MS = Math.max(...LAYERS.map(L => (L.intro ? L.intro[0] + L.intro[1] : 0)));
    // The markers' animation clocks. The spinners' time
    // runs while the map is animated and stands still while it is idle, so they stop where they are and go on from
    // there; the pulses and throbs are at rest while idle and start over on waking, as CSS animations taken off and
    // put back. Kept in ms and turned into angles here, so the shader gets small numbers
    let spinMs = 0, spinFrom = NaN, beatAt = NaN;
    // what one frame draws, handed to every layer; one object, filled in each frame
    const F = { x: 0, y: 0, k: 1, w: 0, h: 0, dpr: 1, t: 0, intro: 1, spin: 0, spinFast: 0, beat: -1, ls: 1, fs: 9 };
    // an animated marker on screen, the pulse's reach (18 px) around it included
    function animatedInView() {
      const hw = rect.width / 2 + 24, hh = rect.height / 2 + 24;
      for (const m of animMarks) {
        if (Math.abs((m.x - view.x) * view.k + rowShift(m, view.k)) < hw && Math.abs((m.y - view.y) * view.k) < hh) return true;
      }
      return false;
    }
    // for the 'frame' and 'view' events: the loop's previous frame; the view last told, and the canvas's size then
    let lastFrameAt = 0;
    const shown = { x: NaN, y: NaN, k: NaN, w: NaN, h: NaN };
    function requestFrame() {
      if (!raf && !inFrame && !lost) raf = requestAnimationFrame(frame);
    }
    function invalidate() { dirty = true; requestFrame(); }
    function frame(now) {
      raf = 0;
      inFrame = true;
      let drawn = false;
      try {
        if (anim) anim(now);
        if (paced && frameDue(now, drawnAt, decorFps)) dirty = true;
        if (dirty && !lost && !gl.isContextLost() && (!maxFps || frameDue(now, drawnAt, maxFps))) { dirty = false; render(now); drawn = true; }
      } finally { inFrame = false; }
      // told once the frame is drawn, outside it: a handler may move the camera, which requests the next frame. A new
      // canvas size moves what is on screen too (a pinned card's anchor), whatever the view
      if (drawn && (shown.x !== view.x || shown.y !== view.y || shown.k !== view.k || shown.w !== rect.width || shown.h !== rect.height)) {
        shown.x = view.x; shown.y = view.y; shown.k = view.k; shown.w = rect.width; shown.h = rect.height;
        emit('view', inSight());
      }
      // what is under a pointer at rest may have changed with the frame: the map moved, a label came or went, a layer
      // was toggled (Chrome updates :hover the same way when content moves under the mouse)
      if (drawn) rehover();
      if (anim || dirty || paced) requestFrame();
      if (listened('frame')) emit('frame', { t: now, dt: lastFrameAt ? now - lastFrameAt : 0, drawn });
      lastFrameAt = now;
    }
    function render(now) {
      if (view.k !== lastK) { // the first zoom ends the intro fade-in
        if (lastK !== null) introOn = false;
        lastK = view.k;
      }
      if (isNaN(introAt)) introAt = now;
      const introMs = now - introAt, moving = motion && !idle;
      if (moving) {
        if (isNaN(spinFrom)) spinFrom = now;
        if (isNaN(beatAt)) beatAt = now;
      }
      const spinT = moving ? spinMs + (now - spinFrom) : spinMs;
      const f = F;
      f.x = view.x; f.y = view.y; f.k = view.k; f.w = rect.width; f.h = rect.height; f.dpr = dpr; f.t = now;
      f.spin = spinT % 14000 / 14000 * 2 * Math.PI;
      f.spinFast = spinT % 4000 / 4000 * 2 * Math.PI;
      f.beat = moving ? (now - beatAt) / 1000 : -1;
      f.ls = labelScale(view.k);
      f.fs = fsOf(view.k);
      // what the zoom shows: the labels of which ranks, and the stub notes
      const det = view.k < DETAIL[0] ? 0 : view.k < DETAIL[1] ? 1 : 2;
      if (det !== detail) { detail = det; updateLabels(now); }
      if (near !== view.k / fitK > NEAR) { near = !near; trTo(nearT, near ? 1 : 0, motion ? NEAR_MS : 0, now); }
      const marksFading = stepStates(now), labelsFading = stepLabels(now); // both: each fills its state for the frame
      const fading = marksFading || labelsFading || trRuns(nearT, now) || furnitureFading(now);
      gl.viewport(0, 0, cw, ch);
      gl.clearColor(bgOut[0], bgOut[1], bgOut[2], 1);
      gl.clearStencil(0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
      stencilRef = 0;
      for (const L of LAYERS) {
        if (L.group && !visibleGroups[L.group]) continue;
        f.intro = introOn && L.intro ? ease((introMs - L.intro[1]) / L.intro[0]) : 1;
        L.draw(f);
      }
      gl.bindVertexArray(null);
      // the next frame: the intro fade goes on, a system or label fades, the notes fade, a marker in view moves
      const turning = moving && animatedInView();
      if ((introOn && introMs < INTRO_MS) || fading || (turning && !decorFps)) dirty = true;
      paced = turning && !dirty;
      drawnAt = now;
      // otherwise the slow twinkle needs only ~10 frames a second, and none once the visitor has left the map alone
      clearTimeout(twinkleTimer);
      if (moving && !dirty && !paced) twinkleTimer = setTimeout(invalidate, 100);
    }
    canvas.addEventListener('webglcontextlost', e => {
      e.preventDefault(); // allows a restore
      lost = true;
      cancelAnimationFrame(raf); raf = 0;
      clearTimeout(twinkleTimer);
    });
    canvas.addEventListener('webglcontextrestored', () => {
      lost = false;
      initGL();
      invalidate();
    });

    // ---------- view (pan / zoom) ----------
    const view = { x: W / 2, y: H / 2, k: 1 };
    // fitK: the whole map in the canvas, which the look of the zoom levels goes by; homeK: in the part of the canvas in
    // sight, whose middle is `aside` px right of the canvas's (setInset()); minK: the farthest zoom
    let fitK = 1, homeK = 1, aside = 0, minK = 0;
    const inset = { left: 0, right: 0, ...options.inset };
    let rect = canvas.getBoundingClientRect(); // the canvas on screen, in client px
    function computeFit() {
      rect = canvas.getBoundingClientRect();
      fitK = Math.min(rect.width / W, rect.height / H) * 0.97;
      homeK = Math.min(Math.max(80, rect.width - inset.left - inset.right) / W, rect.height / H) * 0.97;
      aside = (inset.left - inset.right) / 2;
      minK = homeK * 0.8; // homeK is never above fitK
    }
    // the drawing buffer in device pixels; dpr is the exact ratio it ends up with
    function sizeCanvas() {
      const r = devicePixelRatio || 1;
      cw = Math.max(1, Math.round(rect.width * r)); ch = Math.max(1, Math.round(rect.height * r));
      if (canvas.width !== cw || canvas.height !== ch) drawnAt = -Infinity; // a new size clears the canvas: no waiting for maxFps
      if (canvas.width !== cw) canvas.width = cw;
      if (canvas.height !== ch) canvas.height = ch;
      dpr = cw / Math.max(1, rect.width);
    }
    function clampView() {
      view.k = clamp(view.k, minK, 12);
      view.x = clamp(view.x, Math.min(0, -aside / view.k), Math.max(W, W - aside / view.k)); // any point can be in the middle
      view.y = clamp(view.y, 0, H);
    }
    // drawn once per frame, however many pointer and wheel events come
    function apply() {
      clampView();
      invalidate();
    }
    function screenToMap(sx, sy) {
      return { x: view.x + (sx - rect.left - rect.width / 2) / view.k, y: view.y + (sy - rect.top - rect.height / 2) / view.k };
    }
    // zoom by `factor` about a screen point, which stays where it is. A wheel notch or a double click eases
    // into its new zoom over a few frames instead of jumping; notches that come in meanwhile add to the target
    let wz = null; // { k: target zoom, sx, sy: screen anchor, p: map point under it, t: last frame time }
    function zoomAt(sx, sy, factor) {
      const k = clamp((wz ? wz.k : view.k) * factor, minK, 12);
      const p = screenToMap(sx, sy);
      if (!motion) {
        view.k = k;
        view.x = p.x - (sx - rect.left - rect.width / 2) / k;
        view.y = p.y - (sy - rect.top - rect.height / 2) / k;
        apply();
        return;
      }
      // a fly-to gives way; an eased zoom in progress takes the new notch on board
      if (!wz) { stopMotion(); wz = { t: performance.now() }; anim = zoomStep; requestFrame(); }
      Object.assign(wz, { k, sx, sy, p });
    }
    function zoomStep(now) {
      // exponential approach: most of the way in ~100 ms, then a soft landing
      const dt = Math.min(now - wz.t, 50);
      wz.t = now;
      const a = 1 - Math.exp(-dt / 50);
      let k = Math.exp(Math.log(view.k) + (Math.log(wz.k) - Math.log(view.k)) * a);
      const done = Math.abs(Math.log(wz.k / k)) < 0.002;
      if (done) k = wz.k;
      view.k = k;
      view.x = wz.p.x - (wz.sx - rect.left - rect.width / 2) / k;
      view.y = wz.p.y - (wz.sy - rect.top - rect.height / 2) / k;
      apply();
      if (done) { wz = null; anim = null; }
    }
    // stop any running fly-to or eased zoom, e.g. when the map is grabbed
    function stopMotion() { anim = null; wz = null; }
    function flyTo(x, y, k, ms = 750, done) {
      stopMotion();
      k = clamp(k, minK, 12);
      const s = inSight(), off = aside; // x is that of the middle in sight all the way
      if (!motion || !(ms > 0)) { Object.assign(view, { x: x - off / k, y, k }); apply(); done && done(); return; } // ms 0: at once (0 / 0 would never land)
      const t0 = performance.now();
      const ease3 = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
      const step = now => {
        const t = Math.min(1, (now - t0) / ms), e = ease3(t);
        view.k = Math.exp(Math.log(s.k) + (Math.log(k) - Math.log(s.k)) * e);
        view.x = s.x + (x - s.x) * e - off / view.k;
        view.y = s.y + (y - s.y) * e;
        apply();
        if (t >= 1 && anim === step) { anim = null; done && done(); }
      };
      anim = step;
      requestFrame();
    }
    const resetView = () => flyTo(W / 2, H / 2, homeK);
    // the view by the middle of the part in sight
    const inSight = () => ({ x: view.x + aside / view.k, y: view.y, k: view.k });
    // nothing on screen moves with it, nor may the next move of the camera jump: the farthest zoom never comes nearer
    function setInset(o) {
      const far = minK;
      Object.assign(inset, o);
      computeFit();
      minK = Math.min(far, minK);
    }

    // ---------- hit testing ----------
    // What is under a point, on the CPU: labels on top, then the systems' hit circles, then the territories; among
    // each, a later one in drawing order is on top. Gateways, flags and other text never take the pointer. ~140
    // circles, a few hundred label boxes and 9 polygons: a loop costs microseconds, less than GPU picking would

    // the system whose label is under a point (client px), the topmost one, or null. A label's targets are its lines
    // of text, the name's underline and the tick (TX.boxes, label px), scaled about the system's point and moved along
    // its row. A hidden label has none; one fading out keeps them until it is gone
    function labelAt(cx, cy) {
      if (!visibleGroups.labels) return null;
      const now = performance.now(), ls = labelScale(view.k);
      const px = cx - rect.left - rect.width / 2, py = cy - rect.top - rect.height / 2;
      for (let i = marks.length - 1; i >= 0; i--) {
        const B = TX.boxes[i];
        if (!B || !(trAt(lstate[i].op, now) > 0)) continue;
        const m = marks[i], x = (m.x - view.x) * view.k, y = (m.y - view.y) * view.k, ox = rowShift(m, view.k);
        for (let j = 0; j < B.length; j += 5) {
          const bits = B[j + 4], bx = x + (bits & 1 ? ox : 0);
          let y0 = B[j + 1], y1 = B[j + 3];
          if (bits & 2) { // a line of text: baseline y0, font size y1; its ascent and descent rounded to device px
            const sz = y1 * dpr;
            y1 = y0 + Math.round(TX.DESC * sz) / dpr;
            y0 -= Math.round(TX.ASC * sz) / dpr;
          }
          if (px >= bx + B[j] * ls && px <= bx + B[j + 2] * ls && py >= y + y0 * ls && py <= y + y1 * ls) return m.n.id;
        }
      }
      return null;
    }
    // A map point inside a territory's fill: fill-rule evenodd over its outline and holes (a ray crossing count)
    function inFill(it, x, y) {
      const b = it.box;
      if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) return false;
      let inside = false;
      for (let k = 0; k < it.flat.length; k++) {
        const r = it.flat[k];
        for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
          const yi = r[i + 1], yj = r[j + 1];
          if ((yi > y) !== (yj > y) && x < r[j] + (y - yj) / (yi - yj) * (r[i] - r[j])) inside = !inside;
        }
      }
      return inside;
    }
    // ... or within d map units of its outline or a hole's: the border's band (round joins)
    function nearOutline(it, x, y, d) {
      const b = it.box;
      if (x < b[0] - d || x > b[2] + d || y < b[1] - d || y > b[3] + d) return false;
      const d2 = d * d;
      for (let k = 0; k < it.flat.length; k++) {
        const r = it.flat[k];
        for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
          const ax = r[j], ay = r[j + 1], ex = r[i] - ax, ey = r[i + 1] - ay, L = ex * ex + ey * ey;
          const t = L > 0 ? clamp(((x - ax) * ex + (y - ay) * ey) / L, 0, 1) : 0;
          const qx = ax + t * ex - x, qy = ay + t * ey - y;
          if (qx * qx + qy * qy <= d2) return true;
        }
      }
      return false;
    }
    // what is under a point (client px), into `out` ({ kind, id }; kind null for nothing). A system: its label, or its
    // hit circle in CSS px about its marker. A territory, while shown: its fill or its border's band
    function hitAt(cx, cy, out) {
      out.kind = null; out.id = null;
      const lb = labelAt(cx, cy);
      if (lb !== null) { out.kind = 'system'; out.id = lb; return out; }
      const k = view.k, px = cx - rect.left - rect.width / 2, py = cy - rect.top - rect.height / 2;
      for (let i = marks.length - 1; i >= 0; i--) {
        const m = marks[i], dx = px - ((m.x - view.x) * k + rowShift(m, k)), dy = py - (m.y - view.y) * k;
        if (dx * dx + dy * dy <= m.hitR * m.hitR) { out.kind = 'system'; out.id = m.n.id; return out; }
      }
      if (visibleGroups.territories) {
        const x = view.x + px / k, y = view.y + py / k, d = TERR_HIT_W / 2 / k;
        for (let i = terrs.length - 1; i >= 0; i--) {
          const it = terrs[i];
          if (inFill(it, x, y) || nearOutline(it, x, y, d)) { out.kind = 'territory'; out.id = it.t.id; return out; }
        }
      }
      return out;
    }

    // ---------- input ----------
    input.addEventListener('wheel', e => {
      e.preventDefault();
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      zoomAt(e.clientX, e.clientY, Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0016)));
    }, { passive: false });

    // hover: what is under the pointer, told to the shell when it changes ('hover'). `ptr` is the pointer as last
    // seen over the map (client px, its type) and whether it is over it now; `hov` what was last told; `hit` scratch.
    // The pointer is over the map while it moves over the input element itself, until it leaves it
    const ptr = { x: 0, y: 0, type: 'mouse', over: false };
    const hov = { kind: null, id: null }, hit = { kind: null, id: null };
    const onMap = e => e.target === input || e.target === canvas;
    function setHover(kind, id) {
      if (kind === hov.kind && id === hov.id) return;
      hov.kind = kind; hov.id = id;
      if (kind) input.dataset.hit = kind; else delete input.dataset.hit; // the shell's CSS: the pointer cursor
      emit('hover', { kind, id, clientX: ptr.x, clientY: ptr.y, pointerType: ptr.type });
    }
    // tell what is under the pointer now: nothing while it is off the map or moving it
    function rehover() {
      if (!ptr.over || moved) { setHover(null, null); return; }
      hitAt(ptr.x, ptr.y, hit);
      setHover(hit.kind, hit.id);
    }
    const seen = e => { ptr.x = e.clientX; ptr.y = e.clientY; ptr.type = e.pointerType || 'mouse'; ptr.over = onMap(e); };
    input.addEventListener('pointerleave', () => { ptr.over = false; if (!moved) setHover(null, null); });

    // drag + pinch
    const ptrs = new Map();
    // `moved`: the current gesture has moved the map; `releasedAt`: when such a gesture ended (its click is not told)
    let drag = null, moved = false, pinch = null, releasedAt = -Infinity;
    const PINCH_MIN = 16; // until two fingers are this far apart a pinch only pans: there is no spread to scale by
    const startDrag = (id, p) => { drag = { x: p.x, y: p.y, vx: view.x, vy: view.y, id }; };
    const startPinch = () => {
      const [a, b] = [...ptrs.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), k: view.k, mid: screenToMap((a.x + b.x) / 2, (a.y + b.y) / 2) };
    };
    let pressFn = null; // setPress()
    input.addEventListener('pointerdown', e => {
      releasedAt = -Infinity; // a new press: the click that may follow is its own
      if (!moved) { seen(e); rehover(); } // a touch's or pen's first sight of the map
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      stopMotion();
      if (pressFn && e.isPrimary && onMap(e)) {
        hitAt(e.clientX, e.clientY, hit);
        let mine = false;
        try {
          mine = pressFn({ kind: hit.kind, id: hit.id, clientX: e.clientX, clientY: e.clientY, pointerId: e.pointerId,
            pointerType: e.pointerType, shiftKey: e.shiftKey, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey });
        } catch (err) { console.error(err); }
        if (mine) { ptrs.clear(); pinch = null; drag = null; return; }
      }
      if (e.isPrimary) { ptrs.clear(); pinch = null; } // a new gesture: drop stale pointers whose release never came
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.size === 1) { startDrag(e.pointerId, ptrs.get(e.pointerId)); moved = false; }
      else if (ptrs.size === 2) { startPinch(); moved = true; drag = null; setHover(null, null); }
    });
    input.addEventListener('pointermove', e => {
      if (!moved && !(pinch && ptrs.size >= 2)) { seen(e); rehover(); }
      if (!ptrs.has(e.pointerId)) return;
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && ptrs.size >= 2) {
        const [a, b] = [...ptrs.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch.d < PINCH_MIN) pinch.d = d; // not apart yet: the scale will count from here
        const nk = pinch.d < PINCH_MIN ? pinch.k : clamp(pinch.k * d / pinch.d, minK, 12);
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        view.k = nk;
        view.x = pinch.mid.x - (mx - rect.left - rect.width / 2) / nk;
        view.y = pinch.mid.y - (my - rect.top - rect.height / 2) / nk;
        apply();
        return;
      }
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!moved && Math.hypot(dx, dy) > 5) {
        moved = true;
        input.classList.add('dragging');
        try { input.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        setHover(null, null); // nothing is hovered while the map moves
      }
      if (moved) {
        view.x = drag.vx - dx / view.k;
        view.y = drag.vy - dy / view.k;
        // at the map edge the view stops: the grab anchor moves with it, so turning back moves the map at once
        const cx = clamp(view.x, 0, W), cy = clamp(view.y, 0, H);
        if (cx !== view.x) { drag.x += (view.x - cx) * view.k; view.x = cx; }
        if (cy !== view.y) { drag.y += (view.y - cy) * view.k; view.y = cy; }
        apply();
      }
    });
    const endPtr = e => {
      const touch = e.pointerType === 'touch' || e.pointerType === 'pen';
      if (touch) { ptr.over = false; setHover(null, null); } // a touch or pen leaves the map as it lifts
      if (!ptrs.delete(e.pointerId)) return;
      if (ptrs.size === 0) {
        const wasMoved = moved;
        if (moved && e.type === 'pointerup') releasedAt = e.timeStamp; // a cancelled pointer brings no click
        drag = null; pinch = null; moved = false; input.classList.remove('dragging');
        // A mouse that moved the map: its moves came captured, wherever it was. What it is let go over is hovered at
        // once, as Chrome tells the boundary events when the capture ends; over a panel, nothing
        if (wasMoved && !touch) {
          const t = document.elementFromPoint(e.clientX, e.clientY);
          ptr.x = e.clientX; ptr.y = e.clientY; ptr.over = t === input || t === canvas;
          rehover();
        }
        return;
      }
      // a finger lifted from a pinch: two or more left restart the pinch, one left pans. `moved` stays set
      if (!pinch) return;
      if (ptrs.size >= 2) startPinch();
      else { pinch = null; const [[id, p]] = ptrs; startDrag(id, p); }
    };
    // on window, not the map: a button released over a panel must still end the gesture
    addEventListener('pointerup', endPtr);
    addEventListener('pointercancel', endPtr);
    const resetPtrs = () => { ptrs.clear(); pinch = null; drag = null; moved = false; input.classList.remove('dragging'); };
    addEventListener('blur', resetPtrs);
    document.addEventListener('visibilitychange', () => { if (document.hidden) resetPtrs(); });
    // a click on the map is told with what is under it; the one a drag's release brings is not (known by its time
    // stamp; never a keyboard or script click)
    input.addEventListener('click', e => {
      const own = e.isTrusted && e.detail > 0 && e.timeStamp - releasedAt < 500;
      releasedAt = -Infinity;
      if (own || !onMap(e)) return;
      hitAt(e.clientX, e.clientY, hit);
      const p = screenToMap(e.clientX, e.clientY);
      emit('click', { kind: hit.kind, id: hit.id, x: p.x, y: p.y, clientX: e.clientX, clientY: e.clientY, detail: e.detail,
        ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey });
    });
    // a double click zooms in about the pointer, but not on a system, label or territory: there it is two clicks
    input.addEventListener('dblclick', e => {
      if (!onMap(e) || hitAt(e.clientX, e.clientY, hit).kind) return;
      e.preventDefault();
      zoomAt(e.clientX, e.clientY, 2);
    });

    // ---------- idle ----------
    // With nobody touching the map for IDLE_MS (or the window in the background) the decorative motion stops: the
    // star twinkle and the markers' animations. Any input brings it back at once
    const IDLE_MS = 30000;
    let lastInput = performance.now(), idleTimer = 0;
    function checkIdle() {
      const left = IDLE_MS - (performance.now() - lastInput);
      if (left > 0) idleTimer = setTimeout(checkIdle, left + 50); else goIdle();
    }
    function goIdle() {
      if (idle) return;
      idle = true;
      clearTimeout(idleTimer);
      clearTimeout(twinkleTimer);
      // the spinners stop where they are, the pulses and throbs return to rest (see the markers' clocks)
      if (!isNaN(spinFrom)) { spinMs += Math.max(0, performance.now() - spinFrom); spinFrom = NaN; }
      beatAt = NaN;
      invalidate();
    }
    function wake() {
      lastInput = performance.now();
      if (!idle) return;
      idle = false;
      idleTimer = setTimeout(checkIdle, IDLE_MS);
      invalidate();
    }
    ['pointermove', 'pointerdown', 'wheel', 'keydown', 'focus'].forEach(type =>
      addEventListener(type, wake, { passive: true, capture: true }));
    addEventListener('blur', goIdle);
    document.addEventListener('visibilitychange', () => { if (document.hidden) goIdle(); });

    // ---------- boot ----------
    function onResize() {
      const wasFit = Math.abs(view.k - homeK) < 1e-3, { x } = inSight();
      computeFit();
      sizeCanvas();
      if (!MK || MK.ratio !== (devicePixelRatio || 1)) buildMarkers(); // another screen or browser zoom
      if (wasFit) view.k = homeK;
      view.x = x - aside / view.k;
      lastK = null; // fitK changed
      seedStars();
      apply();
    }
    // a move to a screen of another pixel density may fire no resize: watchDpr() catches it
    addEventListener('resize', onResize);
    function watchDpr() {
      matchMedia(`(resolution: ${devicePixelRatio || 1}dppx)`).addEventListener('change', () => { onResize(); watchDpr(); }, { once: true });
    }
    watchDpr();
    computeFit();
    sizeCanvas();
    buildMarkers();
    view.k = homeK;
    view.x -= aside / homeK;
    seedStars();
    apply();
    idleTimer = setTimeout(checkIdle, IDLE_MS);
    if (introOn) setTimeout(() => { introOn = false; invalidate(); }, 2600);
    baked = bakeFlags();

    // ---------- changing the data ----------
    function setData(d) {
      D = d;
      const bake = buildScene();
      buildMarkers();
      if (!lost && !gl.isContextLost()) uploadScene();
      if (bake) baked = bakeFlags();
      refreshSystems();
      refreshFocus();
      invalidate();
    }
    // a marker's and its label's instances follow m.x, m.y and m.row (map units: the anchor; the row's spread)
    function placeMark(m) {
      const row = m.row || [0, 0];
      if (MK) {
        const d = MK.data;
        for (let o = 0; o < d.length; o += MARK_FLOATS) {
          if (d[o + 18] !== m.i) continue;
          d[o] = m.x; d[o + 1] = m.y; d[o + 2] = row[0]; d[o + 3] = row[1];
        }
        mkDataDirty = true;
      }
      const t = TX.data, a = TX.labels[0] * TEXT_FLOATS, b = (TX.labels[0] + TX.labels[1]) * TEXT_FLOATS;
      for (let o = a; o < b; o += TEXT_FLOATS) {
        if (t[o + 6] !== m.i || t[o + 4] !== 0) continue;
        t[o] = m.x; t[o + 1] = m.y; t[o + 2] = row[0]; t[o + 3] = row[1];
      }
      textDirty = true;
    }
    function moveSystem(id, x, y) {
      const n = nodeById.get(id), m = markOf.get(id);
      if (!n || !m) return false;
      n.x = x; n.y = y;
      m.x = x + 0.5; m.y = y + 0.5;
      const moved = placeRows(id);
      if (!moved.includes(m)) moved.push(m);
      moved.forEach(placeMark);
      buildGateways();
      invalidate();
      return true;
    }

    function setTerritoryRings(byId) {
      let n = 0;
      for (const t of D.territories) {
        const r = byId[t.id];
        if (!r) continue;
        t.points = r[0];
        if (r.length > 1) t.holes = r.slice(1); else delete t.holes;
        n++;
      }
      if (!n) return false;
      buildTerritories();
      if (!lost && !gl.isContextLost()) { // the lines and tints in place; their vertex arrays keep the buffers
        gl.bindBuffer(gl.ARRAY_BUFFER, G.lbuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(lineData), gl.STATIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, G.fbuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(fillData), gl.STATIC_DRAW);
      }
      invalidate(); // a territory keeps its fade state by id (buildTerritories())
      return true;
    }

    function setPulse(o) {
      beats = beatsOf(o);
      for (const m of marks) Object.assign(m, partsOf(m.n));
      findAnimated();
      buildMarkers();
      invalidate();
    }

    // ---------- the interface (see the top of the file) ----------
    return {
      zoomIn() { const v = inSight(); flyTo(v.x, v.y, v.k * 1.6, 300); },
      zoomOut() { const v = inSight(); flyTo(v.x, v.y, v.k / 1.6, 300); },
      reset() { resetView(); },
      // flyTo(x, y, k, ms, done), or flyTo(id, k, ms, done) to a system
      flyTo(a, b, c, d, e) {
        if (typeof a !== 'string') { flyTo(a, b, c, d, e); return true; }
        const n = nodeById.get(a);
        if (!n) return false;
        flyTo(n.x, n.y, Math.max(view.k, b || 3), c === undefined ? 800 : c, d);
        return true;
      },
      setLayers(o) {
        for (const g of ['labels', 'gateways', 'territories', 'markup']) if (o && o[g] !== undefined) visibleGroups[g] = !!o[g];
        invalidate();
      },
      stop() { stopMotion(); },
      highlight(o) {
        if (!o) return;
        if (o.systems !== undefined) { litIds = new Set(o.systems || []); refreshSystems(); }
        if (o.faction !== undefined) setHlFaction(o.faction || null);
      },
      focus(o) {
        if (!o) return;
        if (o.faction !== undefined) focusFaction = o.faction || null;
        if (o.systems !== undefined) focusIds = o.systems ? new Set(o.systems) : null;
        refreshSystems();
        refreshFocus();
      },
      select(o) {
        sel.system = (o && o.system) || null;
        sel.territory = (o && o.territory) || null;
        refreshSystems();
        refreshFocus();
      },
      setPulse(o) { setPulse(o); },
      hitAt(cx, cy) { const r = hitAt(cx, cy, { kind: null, id: null }); return { kind: r.kind, id: r.id }; },
      inTerritory(id, x, y) { const it = terrs.find(t => t.t.id === id); return !!it && inFill(it, x, y); },
      mapToScreen(x, y) { return { x: rect.left + rect.width / 2 + (x - view.x) * view.k, y: rect.top + rect.height / 2 + (y - view.y) * view.k }; },
      // where the system's marker is drawn (a row member is moved along its row)
      screenOf(id) {
        const n = nodeById.get(id), m = markOf.get(id);
        if (!n) return null;
        return { x: rect.left + rect.width / 2 + (n.x - view.x) * view.k + (m ? rowShift(m, view.k) : 0), y: rect.top + rect.height / 2 + (n.y - view.y) * view.k };
      },
      view() { return inSight(); },
      setInset(o) { setInset(o || {}); },
      fitK() { return homeK; },
      ready() { return baked; },
      toMap(cx, cy) { const p = screenToMap(cx, cy); return { x: p.x, y: p.y }; },
      setData(d) { setData(d); },
      moveSystem(id, x, y) { return moveSystem(id, x, y); },
      setTerritoryRings(byId) { return setTerritoryRings(byId || {}); },
      limits: { territories: MAX_T },
      setPress(fn) { pressFn = typeof fn === 'function' ? fn : null; },
      on(name, fn) { (handlers[name] || (handlers[name] = new Set())).add(fn); return this; },
      off(name, fn) { if (handlers[name]) handlers[name].delete(fn); return this; },
    };
  }

  // a legend icon: the marker's still look (no pulse), painted with Canvas2D in CSS px about the context's origin
  function drawMarker(ctx, n, font = 'monospace') {
    for (const p of markerParts(n, font).parts) if (p.anim !== 'pulse') p.draw(ctx);
  }

  // decorFps's pacing: a frame is due a whole interval after the last one drawn, less 1 ms for the clock's jitter. The
  // screen's refreshes in between are skipped, so frames come evenly, every 2nd at 60 Hz and every 6th at 170 for 30 fps
  function frameDue(now, last, fps) { return now - last >= 1000 / fps - 1; }

  // What draws WebGL2 here, '' if nothing does. Antialiasing is chosen when a context is made, so a context of its own
  // tells, a few ms and released at once. failIfMajorPerformanceCaveat would not do: Chrome refuses its own fallback to
  // software with it, but not a SwiftShader or WARP chosen by a switch
  function rendererName() {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 1;
    const gl = cv.getContext('webgl2', { antialias: false });
    if (!gl) return '';
    const info = gl.getExtension('WEBGL_debug_renderer_info'), lose = gl.getExtension('WEBGL_lose_context');
    const name = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    if (lose) lose.loseContext();
    return String(name);
  }

  // Without a video card, or with hardware acceleration switched off, the processor draws every pixel (WARP on Windows,
  // SwiftShader, Mesa's llvmpipe and softpipe): the map goes without multisampling, some 30% of a frame's cost, and draws
  // its decorative motion 10 times a second at most. Moving the map would take every core for as many frames as they can
  // make: 30 a second are enough, and leave the rest of the processor to the game
  function quality(renderer, options) {
    const software = /basic render|swiftshader|llvmpipe|softpipe|software/i.test(renderer);
    const fps = options.decorFps > 0 ? +options.decorFps : 0;
    return { antialias: options.antialias !== false && !software, decorFps: software ? Math.min(fps || 10, 10) : fps, maxFps: software ? 30 : 0 };
  }

  window.MapCore = { create, drawMarker, frameDue, quality };
})();
