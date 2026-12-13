/* Galactic map of SierraBay12 — vector, interactive. No dependencies. */
(() => {
  'use strict';

  const D = window.MAP_DATA;
  const NS = 'http://www.w3.org/2000/svg';
  const W = D.size[0], H = D.size[1];
  const app = document.getElementById('app');
  // Layers, bottom to top; each is its own GPU layer, so animation in one does not repaint the others:
  //   #map-bg    plate, glows, grid, axes, distance rings, corner letters, mottos (static)
  //   #map-deco  faction flags, territory tints and borders
  //   #map-gw    the hovered faction's tint, gateways
  //   #map       system markers, scale labels, invisible territory hit shapes (interactive)
  //   #labels    system names (HTML, see label())
  // Shared state (focus, toggled layers, zoom detail) is set on #view.
  const view$ = document.getElementById('view');
  const svg = document.getElementById('map');
  const bg = document.getElementById('map-bg');
  const deco = document.getElementById('map-deco');
  const gwSvg = document.getElementById('map-gw');
  const lblLayer = document.getElementById('labels');
  // during a zoom the light layers are redrawn, the heavy ones are scaled as a picture (see the view section)
  const LIGHT = [gwSvg, svg, lblLayer], HEAVY = [bg, deco];
  const tip = document.getElementById('tip');
  const peek = document.getElementById('peek'); // a second card: other systems hovered while one is pinned
  const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  let idle = false; // no input for a while: decorative motion is stopped (see the idle section)
  // ?fps in the address enables the performance meter
  const perf = new URLSearchParams(location.search).has('fps') ? { hits: [[], [], []], at: [NaN, NaN], drag: null } : null;
  const FAC = Object.fromEntries(D.factions.map(f => [f.id, f]));
  const NODE = new Map(D.nodes.map(n => [n.id, n]));

  const TYPE_RU = {
    populated: 'заселённая', empty: 'пустая', known: 'известная', dead: 'мёртвая',
    capital: 'столица', blackhole: 'чёрная дыра', gestalt: 'гештальт', 'unknown-capital': 'столица (местоположение неизвестно)',
    dyson: 'сфера Дайсона',
  };
  const MULT_RU = { 2: 'двойная', 3: 'тройная' };
  const TYPE_COLOR = {
    populated: '#c040ff', empty: '#54ff65', known: '#ffffff', dead: '#ff6a00',
    capital: '#c040ff', blackhole: '#ff3b3b', gestalt: '#ff2a2a', 'unknown-capital': '#c3c3c3', dyson: '#ff3b3b',
  };

  // ---------- helpers ----------
  function el(tag, attrs, parent) {
    const e = document.createElementNS(NS, tag);
    if (attrs) for (const k in attrs) if (attrs[k] != null) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function h(tag, cls, text, parent) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const facColor = id => (FAC[id] ? FAC[id].color : '#fff');

  function wikiUrl(title) {
    if (!title) return null;
    const [page, frag] = title.split('#');
    let u = D.wikiBase + encodeURIComponent(page.replace(/ /g, '_')).replace(/%2F/gi, '/');
    if (frag) u += '#' + encodeURIComponent(frag.replace(/ /g, '_'));
    return u;
  }
  const wikiTitle = t => (t ? t.replace(/_/g, ' ').replace('#', ' → ') : '');
  const ringD = pts => 'M' + pts.map(p => (p[0] + 0.5) + ' ' + (p[1] + 0.5)).join('L') + 'Z';
  // a closed polygon through computed points, rounded to 0.1 (the emblems)
  const polyPath = pts => 'M' + pts.map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('L') + 'Z';
  // a territory's outline plus its holes (evenodd): neutral zones such as Kharybdis are cut out as holes
  const polyD = t => [t.points, ...(t.holes || [])].map(ringD).join('');

  // ---------- static layers ----------
  const defs = el('defs', null, bg);
  function radial(id, stops, attrs) {
    const g = el('radialGradient', Object.assign({ id }, attrs || {}), defs);
    stops.forEach(([o, c, a]) => el('stop', { offset: o, 'stop-color': c, 'stop-opacity': a }, g));
  }
  radial('g-sun', [[0, '#ffb020', 0.55], [0.7, '#ff8a00', 0.35], [1, '#ff6a00', 0]]);
  radial('g-fa-blue', [[0, '#4aa8d0', 0.42], [0.3, '#3c8bac', 0.3], [0.55, '#3c8bac', 0.16], [0.8, '#3c8bac', 0.05], [1, '#3c8bac', 0]], { gradientUnits: 'userSpaceOnUse', cx: 232, cy: 545, r: 100 });
  radial('g-fa-dark', [[0, '#05070a', 0.45], [0.3, '#05070a', 0.32], [0.55, '#05070a', 0.16], [0.8, '#05070a', 0.05], [1, '#05070a', 0]], { gradientUnits: 'userSpaceOnUse', cx: 232, cy: 545, r: 100 });
  radial('g-dion', [[0, '#6fbf5a', 0.45], [1, '#6fbf5a', 0]]);

  // Invisible text drawn first and kept in view (commitHeavy() centres it): without it Chrome splits the corner
  // letters and mottos into composited layers of their own on low-DPI displays (as with #labels::before in map.css).
  // No layer toggle hides it
  const bgDot = el('text', { fill: 'transparent', 'font-size': 10 }, bg);
  bgDot.textContent = '.';

  const base = el('g', { id: 'base' }, bg);
  const decoBase = el('g', { id: 'deco' }, deco);
  const world = el('g', { id: 'world' }, svg);
  el('rect', { class: 'plate', x: 0, y: 0, width: W, height: H, fill: 'none', stroke: '#1b2233', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke' }, base);

  // nebulae: six soft glows baked once into a small bitmap, much cheaper to redraw than SVG gradients
  const neb = el('g', { class: 'nebulae' }, base);
  const NEB = [[790, 640, 260, '255,16,48', 0.16], [600, 600, 330, '255,122,0', 0.11], [220, 560, 230, '42,163,201', 0.10],
    [1000, 230, 300, '212,208,0', 0.07], [910, 470, 120, '122,60,255', 0.10], [430, 800, 120, '255,122,0', 0.11]];
  {
    const S = 4; // map units per pixel
    // the union of the glows (they reach past the map) plus one transparent pixel all round
    const x0 = Math.floor(Math.min(...NEB.map(n => n[0] - n[2])) / S) * S - S;
    const y0 = Math.floor(Math.min(...NEB.map(n => n[1] - n[2])) / S) * S - S;
    const cw = Math.ceil((Math.max(...NEB.map(n => n[0] + n[2])) - x0) / S) + 1;
    const ch = Math.ceil((Math.max(...NEB.map(n => n[1] + n[2])) - y0) / S) + 1;
    const cv = document.createElement('canvas');
    cv.width = cw; cv.height = ch;
    const nc = cv.getContext('2d');
    nc.setTransform(1 / S, 0, 0, 1 / S, -x0 / S, -y0 / S);
    NEB.forEach(([cx, cy, r, rgb, a]) => {
      const g = nc.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, `rgba(${rgb},${a})`);
      g.addColorStop(1, `rgba(${rgb},0)`);
      nc.fillStyle = g;
      nc.beginPath(); nc.arc(cx, cy, r, 0, 2 * Math.PI); nc.fill();
    });
    el('image', { href: cv.toDataURL(), x: x0, y: y0, width: cw * S, height: ch * S, preserveAspectRatio: 'none' }, neb);
  }

  // grid
  let minor = '', major = '';
  for (let v = 10; v < W; v += 10) {
    if (v % 100 === 0) { if (v !== 600) major += `M${v} 0V${H}M0 ${v}H${W}`; }
    else minor += `M${v} 0V${H}M0 ${v}H${W}`;
  }
  el('path', { class: 'grid-minor', d: minor }, base);
  el('path', { class: 'grid-major', d: major }, base);
  el('path', { class: 'axis', d: `M600 0V${H}M0 600H${W}` }, base);

  // distance rings + scale
  const rings = el('g', { class: 'rings' }, base);
  [100, 300, 500].forEach(r => el('circle', { class: 'ring', cx: 600, cy: 600, r }, rings));
  el('path', { class: 'ring', d: 'M600 600H1100', style: 'opacity:.3' }, rings);
  // 1 parsec (~3.26 ly) on the scale line: three grid squares east of Sol, under its '1 ps' label
  el('path', { class: 'scale-tick', d: 'M630 596.5V603.5' }, rings);
  const ringLabels = [[622, 'start', '1 ps'], [694, 'end', '10 ly'], [904, 'start', '10 ps'], [1095, 'end', '50 ly']]; // drawn later, above borders
  // Corner letters and mottos go at the end of #map-bg, not in #map-deco: there they split that layer into extra
  // composited layers up close
  const corners = el('g', { class: 'corners' }, base);
  [[6, 22, 'α', 'start'], [1194, 22, 'β', 'end'], [6, 1194, 'γ', 'start'], [1194, 1194, 'δ', 'end']].forEach(([x, y, t, a]) => {
    const tx = el('text', { class: 'corner', x, y, 'text-anchor': a }, corners); tx.textContent = t;
  });

  // territories
  // #map holds only invisible hit shapes; tints and borders are drawn in #map-deco. The hover highlight is a
  // second tint per faction at the bottom of the light #map-gw, so its fade does not repaint the heavy layer
  const terrLayer = el('g', { id: 'territories' }, world);
  const terrFillLayer = el('g', { id: 'terr-fills' }, decoBase);
  const terrLineLayer = el('g', { id: 'terr-lines' }, decoBase);
  const hlBase = el('g', { class: 'hl-g' }, gwSvg); // first in #map-gw: under the gateways (see below)
  const hlGroups = {};
  const terrEls = [];
  D.territories.forEach(t => {
    const color = facColor(t.faction);
    const hg = hlGroups[t.faction] || (hlGroups[t.faction] = el('g', { class: 'hl-f', 'data-f': t.faction, style: 'display:none' }, hlBase));
    const g = el('g', { class: 'terr', 'data-f': t.faction, 'data-tid': t.id }, terrLayer);
    const url = wikiUrl(t.wiki);
    const holder = url ? el('a', { href: url, target: '_blank', rel: 'noopener', class: 'terr-link', 'aria-label': t.name }, g) : g;
    const d = polyD(t);
    const fg = el('g', { class: 'terr-f', 'data-f': t.faction }, terrFillLayer);
    el('path', { class: 'terr-fill', d, fill: color }, fg);
    el('path', { class: 'terr-hit', d }, holder);
    const lg = el('g', { class: 'terr-v' + (t.dashed ? ' dashed' : ''), 'data-f': t.faction }, terrLineLayer);
    el('path', { class: 'terr-line', d, stroke: color }, lg);
    el('path', { class: 'terr-gap', d }, lg);
    const hp = el('path', { class: 'hl-t', d, fill: color, 'data-f': t.faction }, hg);
    g._t = t; g._url = url; g._fill = fg; g._line = lg; g._hl = hp;
    terrEls.push(g);
  });
  const TERR = new Map(terrEls.map(g => [g._t.id, g])); // by id, for deep links and the layer toggle
  // Territories that run off the map (Skrell, Rezomi, the Forbidden area) fade out towards its edge. The fade
  // is a gradient paint rather than a mask, which would cost extra offscreen passes on every redraw
  (function edgeFade() {
    // band widths; the right one is narrower so Rezomi (~140 wide) keeps most of its border
    const FT = 110, FR = 75, FL = 75, FB = 75, BG = '#05060a'; // BG: var(--bg), the colour of .terr-gap
    const fd = el('defs', null, deco);
    // per edge: [band width, 1 for a horizontal edge, the edge's coordinate]
    const E = { t: [FT, 1, 0], b: [FB, 1, H], l: [FL, 0, 0], r: [FR, 0, W] };
    const inBand = (e, [x, y]) => { const [F, hz, at] = E[e]; return Math.abs((hz ? y : x) - at) < F; };
    const onEdge = (e, [x, y]) => ({ t: y <= 1, b: y >= H - 2, l: x <= 1, r: x >= W - 2 })[e];
    // smoothstep from transparent at the map edge to full colour past the band (inverted for the mask).
    // #map-gw's highlights use these defs too
    const grads = {};
    const paint = (e, color, inv) => {
      const key = e + color + (inv ? 'i' : ''), id = 'fade-' + Object.keys(grads).length;
      if (!grads[key]) {
        const [F, hz, at] = E[e], to = at ? at - F : F;
        const g = el('linearGradient', { id, gradientUnits: 'userSpaceOnUse', x1: hz ? 0 : at, y1: hz ? at : 0, x2: hz ? 0 : to, y2: hz ? to : 0 }, fd);
        for (let i = 0; i <= 8; i++) {
          const t = i / 8, s = t * t * (3 - 2 * t);
          el('stop', { offset: t, 'stop-color': color, 'stop-opacity': (inv ? 1 - s : s).toFixed(3) }, g);
        }
        grads[key] = 'url(#' + id + ')';
      }
      return grads[key];
    };
    // fallback mask for shapes a gradient can't fade (holes, more than one corner): none in the current data
    let mask;
    const masked = g => {
      if (!mask) {
        mask = el('mask', { id: 'edge-fade', maskUnits: 'objectBoundingBox', x: -0.25, y: -0.25, width: 1.5, height: 1.5 }, fd);
        el('rect', { x: -20, y: -20, width: W + 40, height: H + 40, fill: '#fff' }, mask);
        for (const e in E) {
          const [F, hz, at] = E[e], a = at ? at - F : -20;
          el('rect', hz ? { x: -20, y: a, width: W + 40, height: F + 20 } : { x: a, y: -20, width: F + 20, height: H + 40 }, mask).setAttribute('fill', paint(e, '#000', 1));
        }
      }
      [g._line, g._fill, g._hl].forEach(x => x.setAttribute('mask', 'url(#edge-fade)'));
    };
    const D2 = pts => 'M' + pts.map(p => +p[0].toFixed(2) + ' ' + +p[1].toFixed(2)).join('L');
    // A ring opened at its one run of segments along the map edge: the points from the end of the run round to its
    // start (shifted as ringD draws them), with k the index of the run's last segment; null unless there is
    // exactly one such run
    const openRing = (p, edgeSeg) => {
      const n = p.length, ends = p.map((q, i) => i).filter(i => edgeSeg(i) && !edgeSeg((i + 1) % n));
      if (ends.length !== 1) return null;
      const k = ends[0], r = p.slice(k + 1).concat(p.slice(0, k + 1)); // starts right after the run, ends with p[k]
      while (r.length > 2 && edgeSeg((k + r.length - 1) % n)) r.pop(); // drop the rest of the run from the tail
      return { k, r: r.map(q => [q[0] + 0.5, q[1] + 0.5]) };
    };
    terrEls.forEach(g => {
      const t = g._t, p = t.points, color = facColor(t.faction);
      if (!p.some(q => Object.keys(E).some(e => onEdge(e, q)))) return;
      const es = Object.keys(E).filter(e => p.some(q => inBand(e, q)));
      const n = p.length, seg = i => [p[i], p[(i + 1) % n]], edgeSeg = i => es.some(e => seg(i).every(q => onEdge(e, q)));
      if (es.length === 1) { // one gradient across the band, on every part
        const f = paint(es[0], color);
        g._fill.firstChild.setAttribute('fill', f); g._hl.setAttribute('fill', f);
        g._line.firstChild.setAttribute('stroke', f);
        g._line.lastChild.style.stroke = paint(es[0], BG); // .terr-gap's CSS stroke beats an attribute
        // the border leaves out the stretch along the map edge rather than rely on the fade there: Safari misplaces
        // the gradient on non-scaling strokes and a bright line showed along the edge
        const o = !t.holes && openRing(p, edgeSeg);
        if (o) [g._line.firstChild, g._line.lastChild].forEach(x => x.setAttribute('d', D2(o.r)));
        return;
      }
      // Two edges meeting in a corner (Skrell): one linear gradient can't be the product of two fades, so the shape
      // is cut in two, each half faded towards its own edge
      const [eh, ev] = [es.find(e => E[e][1]), es.find(e => !E[e][1])];
      if (t.holes || es.length !== 2 || !eh || !ev) return masked(g);
      // the border: the stretch along the map edge is dropped, the rest cut in two in a straight run outside both bands
      const o = openRing(p, edgeSeg);
      if (!o) return masked(g);
      const { k, r } = o;
      const e0 = es.find(e => onEdge(e, p[(k + 1) % n])), e1 = es.find(e => e !== e0);
      const a = r.reduce((m, q, i) => (inBand(e0, q) ? i : m), -1), b = r.findIndex(q => inBand(e1, q));
      if (!onEdge(e1, [r[r.length - 1][0] - 0.5, r[r.length - 1][1] - 0.5]) || b - a < 3) return masked(g);
      const i = (a + b + 1) >> 1, mid = [(r[i - 1][0] + r[i][0]) / 2, (r[i - 1][1] + r[i][1]) / 2];
      const halves = [[r.slice(0, i).concat([mid]), e0], [[mid].concat(r.slice(i)), e1]];
      g._line.textContent = ''; // lines first, then the gap over both
      halves.forEach(([q, e]) => el('path', { class: 'terr-line', d: D2(q), stroke: paint(e, color) }, g._line));
      halves.forEach(([q, e]) => el('path', { class: 'terr-gap', d: D2(q), style: 'stroke:' + paint(e, BG) }, g._line));
      // the tints: cut along the line from the map corner through the inner corner of the two bands
      const cx = E[ev][2], cy = E[eh][2], dx = (cx ? -1 : 1) * E[ev][0], dy = (cy ? -1 : 1) * E[eh][0];
      const side = ([x, y]) => dx * (y - cy) - dy * (x - cx), sgn = Math.sign(side([cx + dx * 2, cy])); // + : eh's side
      const clip = (pts, f) => pts.reduce((o, c, j) => {
        const d = pts[(j + 1) % pts.length], fc = f(c), fd2 = f(d);
        if (fc >= 0) o.push(c);
        if ((fc >= 0) !== (fd2 >= 0)) { const s = fc / (fc - fd2); o.push([c[0] + s * (d[0] - c[0]), c[1] + s * (d[1] - c[1])]); }
        return o;
      }, []);
      const pp = p.map(q => [q[0] + 0.5, q[1] + 0.5]);
      const tint = [[clip(pp, q => sgn * side(q)), eh], [clip(pp, q => -sgn * side(q)), ev]];
      g._fill.textContent = '';
      tint.forEach(([q, e]) => el('path', { class: 'terr-fill', d: D2(q) + 'Z', fill: paint(e, color) }, g._fill));
      // the highlight becomes a group of the two halves
      const hg = el('g', { class: 'hl-t', 'data-f': t.faction });
      tint.forEach(([q, e]) => el('path', { d: D2(q) + 'Z', fill: paint(e, color) }, hg));
      g._hl.replaceWith(hg); g._hl = hg;
    });
  })();

  // emblems: flags in #map-deco under the tints and borders, mottos at the end of #map-bg
  const emb = el('g', { class: 'mottos' }, base); // FORBIDDEN AREA, the Dionaea motto
  // Faction flags, each clipped to its territory; they fade out as the map is zoomed in (see commitHeavy())
  const flagLayer = el('g', { class: 'flags' }, decoBase);
  const clipOf = {};
  D.territories.forEach(t => {
    if (t.faction === 'independent') return;
    if (!clipOf[t.faction]) clipOf[t.faction] = el('clipPath', { id: 'clip-' + t.faction }, defs);
    el('path', { d: polyD(t), 'clip-rule': 'evenodd' }, clipOf[t.faction]);
  });
  // The fade is an opacity on each flag (.flag-fo), not on the whole layer: a group opacity over clipped flags
  // made Chrome split them into a dozen composited layers
  const flagFades = [];
  function flag(fid, attrs) {
    const outer = el('g', { class: 'flag-wrap', 'data-f': fid, 'clip-path': clipOf[fid] ? `url(#clip-${fid})` : null }, flagLayer);
    const fo = el('g', { class: 'flag-fo' }, outer);
    flagFades.push(fo);
    return el('g', Object.assign({ class: 'flag' }, attrs || {}), fo);
  }
  // left branch of the SCG laurel wreath, traced leaf by leaf from the SCG flag (sun centred on 600 600)
  const LAUREL_L = 'M554.1 549L554.7 549L554.7 549.6L554.1 550.2L553.5 555L550.5 561.6L546.9 565.2L543.3 567L540.9 567L539.7 567.6L539.7 562.2L540.3 561.6L540.3 560.4L541.5 558L546.3 553.2L548.1 552.6L549.3 551.4ZM532.5 553.8L534.3 556.8L534.3 558L536.1 561.6L536.1 563.4L536.7 564L536.7 570L536.1 570.6L536.1 571.8L534.9 574.2L531.9 577.2L530.1 575.4L528.3 571.8L528.3 570L527.7 569.4L527.7 565.2L528.3 564.6L528.3 562.8L528.9 562.2L529.5 559.2L530.7 557.4L530.7 556.2ZM549.9 567.6L551.7 567.6L551.1 568.2L550.5 571.2L548.7 574.2L548.7 575.4L547.5 576.6L546.3 579L542.1 582.6L540.9 582.6L538.5 583.8L534.9 583.8L534.9 580.2L535.5 579.6L535.5 578.4L536.7 576L540.9 571.8L541.5 571.8L542.7 570.6L545.1 569.4L546.3 569.4L548.1 568.2L549.3 568.2ZM522.3 573L522.9 573L522.9 573.6L524.7 575.4L524.7 576L527.1 579L528.3 581.4L528.3 582.6L529.5 584.4L529.5 591L527.1 595.8L525.9 595.8L522.9 592.8L522.9 592.2L521.7 591L521.7 589.8L520.5 587.4L520.5 579.6L521.1 579L521.1 576.6L521.7 576L521.7 574.2ZM541.5 585L542.1 585L542.1 589.2L541.5 589.8L541.5 593.4L540.9 594L539.7 598.8L536.1 603L535.5 603L533.1 604.8L530.1 605.4L529.5 604.2L529.5 599.4L530.1 598.8L530.1 597L531.3 594.6L532.5 593.4L532.5 592.8L537.3 588L537.9 588ZM515.1 594L516.9 594.6L518.1 595.8L520.5 597L525.9 602.4L527.7 606L527.7 608.4L528.3 609L528.3 610.2L527.7 610.8L527.7 613.8L525.9 613.8L522.3 612L518.7 608.4L516.9 604.8L516.9 603.6L516.3 603L516.3 601.2L515.7 600.6L515.7 597.6L515.1 597ZM540.9 601.8L541.5 601.8L541.5 603.6L542.1 604.2L542.1 607.8L542.7 608.4L542.1 615.6L541.5 616.2L541.5 617.4L540.3 619.8L537.3 622.8L536.7 622.8L535.5 624L534.3 624L533.1 622.2L533.1 620.4L532.5 619.8L532.5 615L533.1 614.4L533.7 611.4L534.9 610.2L535.5 608.4ZM513.3 613.8L520.5 615L527.7 618.6L528.9 619.8L531.3 624L531.9 627.6L530.7 628.2L528.3 628.2L527.7 627.6L525.3 627.6L521.7 625.8L515.7 619.2ZM544.5 619.2L545.1 619.2L545.7 620.4L545.7 622.2L546.3 622.8L546.3 624.6L546.9 625.2L546.9 628.8L547.5 629.4L547.5 631.8L546.9 632.4L546.9 634.8L545.1 638.4L541.5 642L540.3 642L539.1 640.2L539.1 639L537.9 636.6L537.9 631.8L538.5 631.2L539.1 628.2L541.5 623.4L544.5 619.8ZM516.3 629.4L524.7 630L525.3 630.6L526.5 630.6L527.1 631.2L528.3 631.2L530.7 632.4L533.7 634.8L536.7 640.8L536.1 641.4L531.3 642L530.7 641.4L528.3 641.4L524.7 639.6L518.7 633.6L518.7 633L516.9 631.2ZM552.3 630L552.9 630L555.9 636L556.5 639.6L557.1 640.2L557.1 646.8L556.5 647.4L555.9 649.8L552.9 653.4L551.7 652.8L551.7 652.2L549.3 649.2L549.3 648L548.7 647.4L548.7 644.4L548.1 643.8L548.7 642.6L548.7 639L549.3 638.4L550.5 633.6ZM561.3 639.6L566.7 645L566.7 645.6L567.9 646.8L570.3 651L570.3 652.8L570.9 653.4L570.9 657L570.3 657.6L570.3 659.4L569.1 661.8L566.7 661.2L563.1 657.6L561.3 654L561.3 651.6L560.7 651L560.7 642L561.3 641.4ZM530.7 644.4L535.5 644.4L536.1 645L539.1 645L539.7 645.6L540.9 645.6L543.3 647.4L543.9 647.4L545.7 649.2L547.5 652.8L545.7 654L543.9 654L543.3 654.6L539.1 654.6L538.5 654L536.7 654L531.3 651L525.3 645.6L525.9 645L530.1 645ZM573.3 652.2L577.5 652.8L578.1 653.4L581.1 654L585.9 656.4L589.5 660L590.7 662.4L590.7 663.6L591.3 664.2L591.3 667.2L585.9 667.2L582.3 665.4L578.1 661.2L578.1 660.6L575.7 657.6L574.5 655.2L574.5 654ZM547.5 656.4L552.3 656.4L552.9 657L554.7 657L558.9 659.4L561.3 662.4L560.1 663.6L557.7 664.8L556.5 664.8L555.9 665.4L549.9 665.4L549.3 664.8L547.5 664.8L544.5 663L543.3 663L542.1 661.8L540.3 661.2L538.5 659.4L537.9 659.4L538.5 658.8L539.7 658.8L542.1 657.6L546.9 657ZM564.3 665.4L571.5 665.4L572.1 666L574.5 666.6L576.9 668.4L573.3 672L569.7 673.8L567.3 673.8L566.7 674.4L559.5 673.8L558.9 673.2L557.1 673.2L556.5 672.6L553.5 672L553.5 671.4L554.1 671.4L557.7 668.4ZM585.3 670.8L591.3 672L593.7 673.8L590.1 678L586.5 679.8L585.3 679.8L584.7 680.4L576.3 680.4L575.7 679.8L570.9 679.2L570.9 678.6L572.7 676.8L573.3 676.8L576.9 673.8L580.5 672L581.7 672L582.3 671.4L584.7 671.4Z';
  (function drawEmblems() {
    // SCG, traced from the SCG flag: gold sun disk inside a white laurel wreath of separate leaves, with a
    // small dot where the branches meet. LAUREL_L is the left branch; the right one is its mirror image
    const scg = flag('scg');
    el('circle', { cx: 600, cy: 600, r: 52.8, fill: 'url(#g-sun)' }, scg);
    el('circle', { cx: 600, cy: 600, r: 40, fill: '#ffc000', opacity: 0.2 }, scg);
    const wreath = el('g', { fill: '#e8eef8', opacity: 0.3 }, scg);
    el('path', { d: LAUREL_L }, wreath);
    el('path', { d: LAUREL_L, transform: 'translate(1200 0) scale(-1 1)' }, wreath);
    el('circle', { cx: 600, cy: 671.4, r: 3 }, wreath);
    // GCC, traced from the GCC flag: a red diamond cut into four quarters along its diagonals; each quarter
    // has a notch at the centre, and together the cuts leave a black eight-pointed star with sharp tips
    el('path', { d: gccFlag(785, 620, 60 / 88), fill: '#ff1040' }, flag('gcc', { opacity: 0.4 }));
    // PU: isometric cube of three faces (teal top, blue left, rust right) with a pale hexagonal core
    const cube = el('g', { opacity: 0.5, stroke: '#06070c', 'stroke-width': 2.5, 'stroke-linejoin': 'round' }, flag('pu'));
    const hex = (cx, cy, r) => [0, 1, 2, 3, 4, 5].map(i => {
      const a = (i * 60 - 90) * Math.PI / 180;
      return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    });
    const [cT, cUR, cLR, cB, cLL, cUL] = hex(567, 272, 38), cC = [567, 272];
    el('path', { d: polyPath([cT, cUR, cC, cUL]), fill: '#2f8a8c' }, cube);
    el('path', { d: polyPath([cUL, cC, cB, cLL]), fill: '#34509a' }, cube);
    el('path', { d: polyPath([cUR, cLR, cB, cC]), fill: '#b4563a' }, cube);
    el('path', { d: polyPath(hex(567, 272, 15)), fill: '#cfc8ec', 'stroke-width': 3.5 }, cube);
    // Frontier Alliance, after its flag: a disc, cut through the centre by a line rising 29 degrees
    // from right to left, blue above it and black below, with a thin white eight-pointed star in the middle
    // (long points on the axes, short ones on the diagonals, a small round core). The flag's 66 px radius is
    // drawn at 92 map units
    const fa = flag('alliance');
    const fk = 92 / 66, fx = 232, fy = 545;
    // styled like the SCG sun: halves are soft radial glows that fade out at the rim, the star is a pale
    // translucent mark like the SCG wreath. The star's silhouette is cut out of the halves with a mask, so
    // the blue/black dividing line does not show through the translucent star
    const faStar = star8(fx, fy, [52 * fk, 32 * fk], 7.5 * fk);
    const faMask = el('mask', { id: 'mask-fa-star', maskUnits: 'userSpaceOnUse', x: fx - 110, y: fy - 110, width: 220, height: 220 }, defs);
    el('rect', { x: fx - 110, y: fy - 110, width: 220, height: 220, fill: '#fff' }, faMask);
    el('path', { d: faStar, fill: '#000' }, faMask);
    el('circle', { cx: fx, cy: fy, r: 8 * fk, fill: '#000' }, faMask);
    const halves = el('g', { mask: 'url(#mask-fa-star)' }, fa);
    el('path', { d: arcSector(fx, fy, 100, 29.3, 209.3), fill: 'url(#g-fa-dark)' }, halves);
    el('path', { d: arcSector(fx, fy, 100, 209.3, 389.3), fill: 'url(#g-fa-blue)' }, halves);
    const fs = el('g', { fill: '#e8eef8', opacity: 0.35 }, fa);
    el('path', { d: faStar }, fs);
    el('circle', { cx: fx, cy: fy, r: 8 * fk }, fs);
    // Skrell: symmetric serif "U" (equal stems, round bottom centred on x 1000) wrapped by a tilted green orbit ring;
    // the ring's far half is drawn behind the letter, its near half in front
    const sk = flag('skrell');
    const ring = { fill: 'none', stroke: '#6a9a2a', 'stroke-width': 4.5, opacity: 0.22 };
    el('path', Object.assign({ d: 'M926.7 213.7A74 20 8 0 1 1073.3 234.3' }, ring), sk);
    const letter = el('g', { fill: '#3fc2c8', opacity: 0.3 }, sk);
    el('path', { d: 'M964 154V240A36 36 0 0 0 1036 240V154H1029V240A29 29 0 0 1 971 240V154Z' }, letter);
    el('path', { d: 'M957.5 152H977.5L974.5 157H960.5Z' }, letter);
    el('path', { d: 'M1022.5 152H1042.5L1039.5 157H1025.5Z' }, letter);
    el('path', Object.assign({ d: 'M926.7 213.7A74 20 8 0 0 1073.3 234.3' }, ring), sk);
    // Dionaea, after Baymap.png: a faint walking-plant figure with a grey cloth down its left side
    const dn = flag('dionaea');
    el('circle', { cx: 941, cy: 76, r: 36, fill: 'url(#g-dion)' }, dn);
    const dg = el('g', { opacity: 0.42 }, dn);
    el('path', { d: 'M931 52C930 45 927 40 922.5 36.5M949 51C950.5 44 950 38 946.5 33', fill: 'none', stroke: '#4f8f3a', 'stroke-width': 1.1, 'stroke-linecap': 'round', opacity: 0.8 }, dg);
    el('path', { d: 'M922.5 36.5Q921 38.5 923.5 39M946.5 33Q944.5 34.5 946.8 35.8', fill: 'none', stroke: '#6fbf5a', 'stroke-width': 0.8, 'stroke-linecap': 'round', opacity: 0.8 }, dg);
    el('path', { d: 'M929.5 101Q927.5 82 929 64Q930 51 940 50Q950 51 951 64Q951.5 81 955 88Q962 92 969 97Q965 101.5 958 101.5Z', fill: '#1f4d1b' }, dg);
    el('path', { d: 'M940 50.5Q931 55 930.5 66Q936 61 940 62Q944 61 949.5 66Q949 55 940 50.5Z', fill: '#2c6a25' }, dg);
    el('path', { d: 'M940 51V61.5M951.5 82Q958 88 967 96', fill: 'none', stroke: '#3f8a34', 'stroke-width': 0.6 }, dg);
    el('path', { d: 'M932.5 61.5Q936.5 59.5 940 63.5Q943.5 59.5 948.5 61.5L947.5 66.5Q941 64.5 934 66.5Z', fill: '#46e046' }, dg);
    el('path', { d: 'M928.5 71L915 94L921 100.5L931 101.5Z', fill: '#c4c6c4', opacity: 0.85 }, dg);
    el('path', { d: 'M928 76L920.5 97M929 84L925.5 100M923 85L918 95', fill: 'none', stroke: '#7d807d', 'stroke-width': 0.7 }, dg);
    el('path', { d: 'M929 100Q945 109 963 102L956 97.5Q944 104 929 100Z', fill: '#c4c6c4', opacity: 0.85 }, dg);
    // Rezomi (Holy Sirisaian Empire), after Baymap.png: violet diamond, a thin magenta X with a red dotted
    // core, a golden crosshair whose arms stop at the head, and a grey avian head in profile, beak to the right
    const rz = el('g', { opacity: 0.62 }, flag('rezomi'));
    el('path', { d: 'M1160 373L1188.5 401.5L1160 430L1131.5 401.5Z', fill: '#7e3486', opacity: 0.6 }, rz);
    el('path', { d: 'M1135 376.5L1185 426.5M1185 376.5L1135 426.5', stroke: '#c43ccc', 'stroke-width': 0.9, fill: 'none', opacity: 0.75 }, rz);
    el('path', { d: 'M1145 386.5L1175 416.5M1175 386.5L1145 416.5', stroke: '#ff2a3a', 'stroke-width': 1.2, 'stroke-dasharray': '1.6 1.4', fill: 'none' }, rz);
    // four identical thin gold pillars, as on Baymap.png: a hairline rod with thin crossbars a third of the
    // way in, stopping short of the head at a small dark tick. 38 long: the east one ends inside the map edge
    [0, 90, 180, 270].forEach(rot => {
      const arm = el('g', { transform: `translate(1160 401.5) rotate(${rot})`, fill: 'none' }, rz);
      el('path', { d: 'M0 -38V-16.5', stroke: '#cdb63a', 'stroke-width': 1.3 }, arm);
      el('path', { d: 'M0 -37.5V-17', stroke: '#6e6018', 'stroke-width': 0.35 }, arm);
      el('path', { d: 'M-2.4 -30.5H2.4M-2.4 -28.5H2.4M-2.4 -26.5H2.4', stroke: '#cdb63a', 'stroke-width': 0.7 }, arm);
      el('path', { d: 'M-1.8 -16.3H1.8', stroke: '#06070c', 'stroke-width': 1 }, arm);
    });
    el('path', { d: 'M1151 399Q1151 392.5 1157 392.5H1188L1184 395L1176 397.5L1171 401L1169 405L1166 409L1162 413.5L1160 410L1156 406Q1151 404.5 1151 399Z', fill: '#b9b9c0' }, rz);
    el('path', { d: 'M1154 402V396.5Q1154 394 1157 394Q1160 394 1160 396.5V402Z', fill: '#06070c' }, rz);
    el('path', { d: 'M1157 396V401.5', stroke: '#8a8a92', 'stroke-width': 0.9 }, rz);
    // Vox: two right triangles (upper one with its right angle top-left, lower one bottom-right, the shape
    // turned half a circle about the centre), a slanted line parallel to their long sides between them,
    // and a heavy vertical bar through the middle. Drawn in a 185x274 box, then scaled onto Parslevist
    const vx = el('g', {
      transform: 'translate(430 816) scale(.33) translate(-140 -184)',
      fill: 'none', stroke: '#d8402c', opacity: 0.4, 'stroke-linejoin': 'miter',
    }, flag('vox'));
    el('path', { d: 'M47 47H233L47 185Z M233 321H47L233 183Z', 'stroke-width': 7 }, vx);
    el('path', { d: 'M70 237L210 131', 'stroke-width': 7, 'stroke-linecap': 'round' }, vx);
    el('path', { d: 'M140 118V250', 'stroke-width': 14 }, vx);

    const decoText = (x, y, txt, color, size, extra) => {
      const t = el('text', Object.assign({ x, y, fill: color, 'font-size': size, 'text-anchor': 'middle', class: 'deco-fixed' }, extra || {}), emb);
      t.textContent = txt;
      return t;
    };
    decoText(940, 24, 'Born into darkness to wander amongst the dark void between the light of stars without end', '#7fae6a', 7.2,
      { textLength: 474, lengthAdjust: 'spacingAndGlyphs', 'letter-spacing': '.04em' });
    decoText(541, 28, 'FORBIDDEN', '#a3262f', 13, { 'font-weight': 700 });
    decoText(541, 44, 'AREA', '#a3262f', 13, { 'font-weight': 700 });
    decoText(541, 62, '!', '#a3262f', 15, { 'font-weight': 700 });
  })();

  // Each flag is baked into a bitmap (through a canvas: an SVG in <image> is still drawn as vectors), so redraws of
  // #map-deco skip its clips, masks and opacities. A flag stays vector until baked, or for good if baking fails
  (async function bakeFlags() {
    await new Promise(r => setTimeout(r)); // after boot: the first picture does not wait on it
    const urlRefs = s => [...(s || '').matchAll(/url\(#([^)]+)\)/g)].map(m => m[1]);
    // the defs a subtree uses (clip-path, mask, fill...), and the ones those use in turn
    function refsOf(root, out = new Set()) {
      for (const e of [root, ...root.querySelectorAll('*')]) {
        for (const a of e.attributes) {
          const ids = a.name === 'href' || a.name === 'xlink:href' ? (a.value[0] === '#' ? [a.value.slice(1)] : []) : urlRefs(a.value);
          for (const id of ids) {
            const d = document.getElementById(id);
            if (d && !out.has(d)) { out.add(d); refsOf(d, out); }
          }
        }
      }
      return out;
    }
    // device px per map unit: ~2 are needed where the flags are opaque, 3 leaves room for bigger windows
    const S = Math.min(3, 2 * (devicePixelRatio || 1));
    const M = 6; // map units around the shapes for their strokes (getBBox leaves them out): Vox's 14 x .33 with miters
    for (const wrap of flagLayer.querySelectorAll('.flag-wrap')) {
      try {
        const fid = wrap.dataset.f, fo = wrap.querySelector('.flag-fo'), b = fo.getBBox();
        if (!b.width || !b.height) continue; // not rendered (hidden at boot): stays vector
        let [x0, y0, x1, y1] = [b.x - M, b.y - M, b.x + b.width + M, b.y + b.height + M];
        const terr = D.territories.filter(t => t.faction === fid).flatMap(t => t.points);
        if (terr.length && wrap.hasAttribute('clip-path')) { // no wider than the territory it is clipped to (+1: ringD's half-unit offset)
          x0 = Math.max(x0, Math.min(...terr.map(p => p[0]))); x1 = Math.min(x1, Math.max(...terr.map(p => p[0])) + 1);
          y0 = Math.max(y0, Math.min(...terr.map(p => p[1]))); y1 = Math.min(y1, Math.max(...terr.map(p => p[1])) + 1);
        }
        // out to whole pixels, so the image maps onto the map exactly
        x0 = Math.floor(x0 * S) / S; y0 = Math.floor(y0 * S) / S;
        const cw = Math.ceil((x1 - x0) * S), ch = Math.ceil((y1 - y0) * S), bw = cw / S, bh = ch / S;
        const doc = el('svg', { width: cw, height: ch, viewBox: `${x0} ${y0} ${bw} ${bh}` });
        const dd = el('defs', null, doc);
        refsOf(wrap).forEach(d => dd.appendChild(d.cloneNode(true)));
        const copy = wrap.cloneNode(true);
        copy.querySelector('.flag-fo').removeAttribute('style'); // baked at full strength: the fade stays on .flag-fo
        doc.appendChild(copy);
        const src = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(doc)], { type: 'image/svg+xml' }));
        const img = new Image();
        img.src = src;
        try { await img.decode(); } finally { URL.revokeObjectURL(src); }
        const cv = document.createElement('canvas');
        cv.width = cw; cv.height = ch;
        cv.getContext('2d').drawImage(img, 0, 0, cw, ch);
        const bmp = await new Promise((ok, no) => cv.toBlob(bl => (bl ? ok(URL.createObjectURL(bl)) : no()), 'image/png'));
        // swapped in once loaded, hidden till then, so the flag never blinks out or shows twice
        const im = el('image', { href: bmp, x: x0, y: y0, width: bw, height: bh, preserveAspectRatio: 'none', visibility: 'hidden' }, fo);
        im.onload = () => {
          [...fo.childNodes].forEach(n => n !== im && n.remove());
          im.removeAttribute('visibility');
          wrap.removeAttribute('clip-path');
        };
      } catch (e) { /* this flag stays vector */ }
    }
  })();

  function arcSector(cx, cy, r, a0, a1) {
    const p = a => [cx + r * Math.cos(a * Math.PI / 180), cy + r * Math.sin(a * Math.PI / 180)];
    const [x0, y0] = p(a0), [x1, y1] = p(a1);
    return `M${cx} ${cy}L${x0.toFixed(1)} ${y0.toFixed(1)}A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}Z`;
  }
  // eight-pointed star: long points on the axes, short ones on the diagonals, inner corners at radius r
  function star8(cx, cy, [long, short], r) {
    const pts = [];
    for (let i = 0; i < 16; i++) {
      const a = (i * 22.5 - 90) * Math.PI / 180;
      const rr = i % 2 ? r : (i % 4 === 0 ? long : short);
      pts.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]);
    }
    return polyPath(pts);
  }
  // the GCC flag in its own pixel units (half-diagonal 88), scaled by k about (cx, cy): the top quarter is
  // outlined once and turned a quarter-circle at a time for the other three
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

  decoBase.append(terrFillLayer, terrLineLayer); // territory tints and borders over the flags

  // gateways
  const gwLayer = el('g', { class: 'gw-g' }, gwSvg);
  D.gateways.forEach(g => {
    const a = NODE.get(g.a), b = NODE.get(g.b);
    el('line', { class: 'gw gw-' + g.kind, x1: a.x + 0.5, y1: a.y + 0.5, x2: b.x + 0.5, y2: b.y + 0.5 }, gwLayer);
  });
  (D.stubs || []).forEach(s => {
    const a = NODE.get(s.a);
    el('line', { class: 'gw gw-stub gw-' + s.kind, x1: a.x + 0.5, y1: a.y + 0.5, x2: s.to[0], y2: s.to[1] }, gwLayer);
    if (s.note) {
      // the far end is lost in interference: a few static marks around it, shown only up close (see .near)
      const noise = el('g', { class: 'gw-noise' }, gwLayer);
      [[4, -5], [13, 4], [5, 14]].forEach(([dx, dy]) => {
        const t = el('text', { class: 'gw-note', x: s.to[0] + dx, y: s.to[1] + dy }, noise);
        t.textContent = s.note;
      });
    }
  });

  const scaleLayer = el('g', { class: 'scale-labels' }, world);
  ringLabels.forEach(([x, a, t]) => {
    // parsecs above the scale line, light years below it: '1 ps' and '10 ly' are only 72 units apart,
    // which is narrower than the two labels at overview zoom
    const ly = t.endsWith('ly');
    const tx = el('text', { class: 'ring-label' + (ly ? ' below' : ''), x, y: ly ? 603 : 595, 'text-anchor': a }, scaleLayer);
    tx.textContent = t;
  });

  // ---------- nodes ----------
  const nodeLayer = el('g', { id: 'nodes' }, world);
  const order = { independent: 0, special: 2, capital: 3 };
  const sorted = D.nodes.slice().sort((a, b) => (order[a.kind] || 1) - (order[b.kind] || 1));
  const nodeEls = new Map();

  function plus(parent, x, y, color) {
    el('path', { d: `M${x - 2.6} ${y}H${x + 2.6}M${x} ${y - 2.6}V${y + 2.6}`, stroke: color, 'stroke-width': 1.7, 'stroke-linecap': 'square' }, parent);
  }
  // Animated marker parts (pulse, spinner, swirl, throb...) are drawn in a small SVG inside an HTML box in a
  // <foreignObject>, and CSS animates the box: Chrome runs that on the GPU alone, while an animated SVG shape
  // repaints on every frame. The foreignObject's clip keeps the rest of #map in one layer, so within a marker the
  // static parts are drawn before the moving ones. Chromium only (navigator.userAgentData): WebKit misplaces
  // composited content inside a foreignObject, so there, and in the legend (live false), the parts stay SVG groups
  // MOVE: the box's half-size, room for the pulse at its widest
  const MOVE = 20, BOXES = 'userAgentData' in navigator;
  // `delay`: the animation's delay (a CSS time); `oy`: how far below the marker's centre the part turns and scales
  // about, as an HTML box (an SVG group does it about the middle of its own box, transform-box: fill-box)
  function moving(mk, cls, live, delay, oy) {
    if (!live || !BOXES) {
      const g = el('g', { class: cls }, mk);
      if (delay) g.style.animationDelay = delay;
      return g;
    }
    const fo = el('foreignObject', { x: -MOVE, y: -MOVE, width: 2 * MOVE, height: 2 * MOVE }, mk);
    const box = h('div', 'mv ' + cls, null, fo);
    box.style.cssText = `width:${2 * MOVE}px;height:${2 * MOVE}px` + (delay ? `;animation-delay:${delay}` : '') +
      (oy ? `;transform-origin:${MOVE}px ${MOVE + oy}px` : '');
    return el('svg', { width: 2 * MOVE, height: 2 * MOVE, viewBox: `${-MOVE} ${-MOVE} ${2 * MOVE} ${2 * MOVE}` }, box);
  }
  // The Dyson sphere's shell (see marker()): the six sides of a hexagon 3.9 across from its centre, a vertex up,
  // each cut short by 13% at either end, the shell's panels (the article's «статиты»)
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
  function marker(parent, n, live) {
    // a system with a Dyson sphere around its star (Procyon) is drawn as the sphere, whatever its type
    const type = n.dyson ? 'dyson' : n.type;
    const color = TYPE_COLOR[type] || '#fff';
    const mk = el('g', { class: 'mk', style: `color:${color}` }, parent);
    if (type === 'capital') {
      el('circle', { r: 2.6, fill: color }, mk);
      el('circle', { r: 5, stroke: color }, moving(mk, 'pulse', live, (Math.random() * 3).toFixed(2) + 's'));
      const sp = moving(mk, 'spin', live);
      let d = '';
      for (let i = 0; i < 8; i++) {
        const a = i * Math.PI / 4, r1 = 2.6, r2 = i % 2 ? 5.4 : 7.2;
        d += `M${(r1 * Math.cos(a)).toFixed(2)} ${(r1 * Math.sin(a)).toFixed(2)}L${(r2 * Math.cos(a)).toFixed(2)} ${(r2 * Math.sin(a)).toFixed(2)}`;
      }
      el('path', { d, stroke: color, 'stroke-width': 1.8, 'stroke-linecap': 'round' }, sp);
    } else if (type === 'blackhole') {
      el('circle', { r: 6.5, fill: '#000', stroke: color, 'stroke-width': 1.2 }, mk);
      // the swirl's box spans -5..2.5 vertically: it turns about 1.25 above the centre
      const sp = moving(mk, 'spin-fast', live, null, -1.25);
      el('path', { d: 'M-5 0A5 5 0 0 1 5 0M5 0A2.5 2.5 0 0 1 0 0M-5 0A2.5 2.5 0 0 0 0 0', fill: 'none', stroke: color, 'stroke-width': 1.3 }, sp);
    } else if (type === 'gestalt') {
      el('path', { d: 'M0 -4.6L4.6 0L0 4.6L-4.6 0Z', fill: 'none', stroke: color, 'stroke-width': 0.9 }, mk);
      el('path', { d: 'M0 -3L3 0L0 3L-3 0Z', fill: color }, moving(mk, 'throb', live));
    } else if (type === 'dyson') {
      // a dark disc, the shell's panels turning on it and a throbbing star inside. Kept small: the underline of
      // Luyten's Star's label runs 4.6 px below its centre
      el('circle', { r: 4.2, fill: '#000' }, mk);
      el('path', { d: DYSON_SHELL, fill: 'none', stroke: color, 'stroke-width': 1.1 }, moving(mk, 'spin', live));
      el('path', { d: 'M0 -2.1L.59 -.59L2.1 0L.59 .59L0 2.1L-.59 .59L-2.1 0L-.59 -.59Z', fill: color }, moving(mk, 'throb', live));
    } else if (type === 'unknown-capital') {
      // smaller than the other capitals and shrinks with the labels when zoomed out (see .mk-z)
      const z = el('g', { class: 'mk-z' }, mk);
      const q = el('text', { 'text-anchor': 'middle', y: 2.6, fill: color, 'font-size': 7.5, 'font-weight': 700 }, z);
      q.textContent = '?';
      el('circle', { r: 5, fill: 'none', stroke: color, 'stroke-width': 1, 'stroke-dasharray': '1.6 2' }, moving(z, 'spin', live));
    } else {
      const pos = n.mult === 3 ? [[-2.9, 1.8], [2.9, 1.8], [0, -2.6]] : n.mult === 2 ? [[-2.9, 0], [2.9, 0]] : [[0, 0]];
      // ordinary systems stay still
      pos.forEach(([x, y]) => plus(mk, x, y, color));
    }
    el('circle', { class: 'ring-hover', r: n.kind === 'system' || n.type === 'gestalt' ? 7.5 : 10 }, parent);
  }
  function rankOf(n) {
    if (n.kind !== 'system') return 0;
    return n.desc ? 1 : 2;
  }
  // System names are HTML in #labels, placed in screen pixels by commit() with a CSS transform: unlike SVG text
  // they are not laid out again on every zoom frame. A label links to the wiki and stands for its system to the
  // pointer (see nodeOf()), but is aria-hidden and unfocusable: the <a class="node"> serves assistive technology
  const labels = []; // { el, x, y: the system's map point, in: last placed in or near the layer's box }
  function label(n, a, row) {
    const below = n.label === 'b';
    const big = n.kind !== 'system';
    const lb = h('a', `lb rank-${rankOf(n)}${big ? ' big' : ''}${below ? ' below' : ''}${row ? ' row' : ''}`, null, lblLayer);
    lb.dataset.id = n.id;
    lb.style.color = n.faction === 'independent' ? '#ffffff' : facColor(n.faction);
    if (a._url) { lb.href = a._url; lb.target = '_blank'; lb.rel = 'noopener'; }
    lb.tabIndex = -1;
    lb.draggable = false; // a drag that starts on a label pans the map, it must not drag the link away
    // a line of text with its baseline at y (pixels at label scale 1, the marker at 0 0)
    const line = (cls, text, y) => {
      const s = h('span', cls, null, lb);
      s.style.top = y + 'px';
      h('span', null, text, s);
    };
    const off = big ? 10 : 6;
    const tY = below ? off + 10 : -off - 4;
    line('lt', n.name, tY);
    if (n.aff) {
      // faction caption, one line per entry, under the marker (above the name with affAbove)
      const aff = n.aff;
      const up = n.affAbove && !below;
      aff.forEach((s, i) => line('la', s, up ? tY - 12 - (aff.length - 1 - i) * 10.5 : off + 11 + i * 11));
    }
    h('i', 'tk', null, lb); // the tick from the underline to the marker
    lb._a = a; a._lb = lb;
    labels.push({ el: lb, x: n.x + 0.5, y: n.y + 0.5, in: true });
    return lb;
  }

  // Systems a few units apart in a row (Luyten's Star and Procyon: 7 units; Qo'lao and Xi'krro: 4). While their spacing is under `gap` px
  // the row is spread evenly from its `fixed` member, which keeps its gateways; labels follow (see layoutRows())
  const ROWS = [
    { ids: ['luytens-star', 'procyon'], fixed: 'procyon', gap: 14 },
    { ids: ['qolao', 'xikrro'], fixed: 'xikrro', gap: 14 }, // 4 units apart
  ];
  const rows = ROWS.map(r => {
    const ns = r.ids.map(id => NODE.get(id)).sort((a, b) => a.x - b.x);
    const mid = ns.findIndex(n => n.id === r.fixed);
    return { gap: r.gap, mid, c: ns[mid].x, members: ns.map(n => ({ n })) };
  });
  const rowOf = new Map();
  rows.forEach(r => r.members.forEach(m => { m.row = r; rowOf.set(m.n.id, m); }));

  const animNodes = []; // nodes with animated markers: paused while out of view (see apply())
  sorted.forEach(n => {
    const url = wikiUrl(n.wiki);
    const a = el('a', {
      class: `node rank-${rankOf(n)}`,
      'data-id': n.id, 'data-f': n.faction, tabindex: 0,
      'aria-label': n.name + (n.ru ? ' (' + n.ru + ')' : ''),
    }, nodeLayer);
    if (url) { a.setAttribute('href', url); a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener'); }
    const g = el('g', { transform: `translate(${n.x + 0.5} ${n.y + 0.5})` }, a);
    const s = el('g', { class: 's' }, g);
    // a row member's marker sits in a group of its own, shifted along the row
    const rm = rowOf.get(n.id);
    const ms = rm ? (rm.ms = el('g', null, s)) : s;
    const r = n.kind === 'system' || n.type === 'gestalt' ? 9 : 12;
    // hit circles no wider than the spacing: the neighbours' would cover one another
    el('circle', { class: 'hit', r: rm ? Math.min(r, rm.row.gap / 2) : r }, ms);
    marker(ms, n, true);
    a._n = n; a._url = url;
    if (!n.nolabel) {
      const lb = label(n, a, !!rm);
      if (rm) rm.lb = lb;
    }
    if (rm) rm.a = a;
    nodeEls.set(n.id, a);
    if (n.dyson || (n.type !== 'populated' && n.type !== 'empty' && n.type !== 'known' && n.type !== 'dead')) animNodes.push(a);
  });
  // scaled for the zoom in commit(): systems keep their size on screen, the unknown-capital mark follows the
  // label scale. Map only: the legend icons keep their size
  const invEls = [...nodeLayer.querySelectorAll('.node > g > .s')];
  const scaleEls = [...nodeLayer.querySelectorAll('.mk-z')];

  // place the rows' markers and labels for the zoom (see ROWS). Inside a system's `.s` group the units are
  // screen pixels; inside a label, pixels at label scale 1 (`labelScale`)
  function layoutRows(k, labelScale) {
    for (const r of rows) for (let i = 0; i < r.members.length; i++) {
      const m = r.members[i], d = m.n.x - r.c, g = (i - r.mid) * r.gap / k;
      // whichever is further from the middle: the even spread or the real place
      const sx = (Math.abs(g) > Math.abs(d) ? g : d) - d; // map units from its real place
      m.a._dx = sx; // where the card hangs (anchorOf)
      const ox = sx * k;
      m.ms.setAttribute('transform', `translate(${ox.toFixed(2)} 0)`);
      // the label goes with the marker (.row in map.css)
      if (m.lb) m.lb.style.setProperty('--ox', (ox / labelScale).toFixed(2) + 'px');
    }
  }

  // ---------- view (pan / zoom) ----------
  // `view` is the current view; `shown` / `shownH` are what the light / heavy layers were last drawn for.
  // A pan moves the layers with a CSS transform over their pre-drawn margin (`pad` / `padH`) and redraws them past it.
  // A zoom redraws the light layers about 60 times a second (LIGHT_COMMIT_MS), so markers, labels and lines keep
  // their size on screen; in between, the last drawing is scaled as a picture. The heavy layers are scaled as a
  // picture for the whole zoom and redrawn once it stops, or sooner if the picture would blur or stop covering the window
  const view = { x: W / 2, y: H / 2, k: 1 };
  const shown = { x: NaN, y: NaN, k: NaN }; // the light layers
  const shownH = { x: NaN, y: NaN, k: NaN }; // the heavy layers
  const HEAVY_MAX_SCALE = 1.25, HEAVY_SETTLE_MS = 150;
  let heavyTimer = 0;
  // between drawings the light layers may be scaled by up to LIGHT_MAX_SCALE before they are redrawn early
  const LIGHT_COMMIT_MS = 1000 / 60, LIGHT_MAX_SCALE = 1.1;
  let lightAt = -Infinity;  // frame time of the light layers' last drawing
  let lightScaled = false;  // they show a scaled picture of `shown`: a drawing for the view is due
  let lightWill = false;    // they have will-change: from the first scaled frame of a zoom until it stops
  let lightRaf = 0;         // lightTick() waiting for its frame
  let frameAt = 0, frameDt = 0; // frame time of the last placeLight() and how long after the frame before it
  let fitK = 1;
  let rect = app.getBoundingClientRect(); // not the SVGs' own: their box moves with the transform
  // how far the light / heavy layers reach beyond the window on every side (see svg.layer in map.css)
  let pad = 0, padH = 0;
  // device pixels one heavy layer may have, margin included (see computeFit())
  const HEAVY_BUDGET = 10e6;

  function computeFit() {
    rect = app.getBoundingClientRect();
    fitK = Math.min(rect.width / W, rect.height / H) * 0.97;
    // kept small: every layer is rasterized whole, margin included, and a zoom redraws the light ones as it goes
    pad = Math.round(Math.min(Math.max(rect.width, rect.height) * 0.12, 240));
    // the heavy layers get ~2.8x that (fewer redraws while panning, seldom on the same frame as the light ones),
    // capped so that (w + 2 padH)(h + 2 padH) dpr² <= HEAVY_BUDGET, and never below `pad`
    const w = rect.width, h = rect.height, dpr = devicePixelRatio || 1;
    const cap = (Math.sqrt((w - h) ** 2 + 4 * HEAVY_BUDGET / (dpr * dpr)) - (w + h)) / 4;
    padH = Math.max(pad, Math.floor(Math.min(Math.max(2.8 * pad, 200), cap)));
    view$.style.setProperty('--pad', pad + 'px');
    view$.style.setProperty('--pad-h', padH + 'px');
  }
  function clampView() {
    view.k = clamp(view.k, fitK * 0.8, 12);
    view.x = clamp(view.x, 0, W);
    view.y = clamp(view.y, 0, H);
  }
  let lastDetail = null;
  // write a style value only when it really changes: every write invalidates styles of the whole map,
  // and while panning (k fixed) none of these change
  const styleCache = new WeakMap();
  function setVar(target, name, value) {
    let c = styleCache.get(target);
    if (!c) styleCache.set(target, c = {});
    if (c[name] === value) return;
    c[name] = value;
    target.style.setProperty(name, value);
  }
  let lastK = null;
  function apply(force) {
    clampView();
    requestStars();
    if (pinned || hovered) positionTipAtNode(pinned || hovered);
    if (peekNode) placePeek();
    // animated markers out of view are paused
    const vw = rect.width / view.k, vh = rect.height / view.k;
    const x0 = view.x - vw / 2, y0 = view.y - vh / 2, m = 20 / view.k;
    for (const a of animNodes) {
      const n = a._n;
      const off = n.x < x0 - m || n.x > x0 + vw + m || n.y < y0 - m || n.y > y0 + vh + m;
      if (a._off !== off) { a._off = off; a.classList.toggle('off', off); }
    }
    placeLight(force);
    placeHeavy(force);
  }
  // whole device pixels, as a layer shifted by a fraction of a pixel is resampled and goes soft
  function slide(layers, dx, dy) {
    const dpr = devicePixelRatio || 1, px = v => Math.round(v * dpr) / dpr;
    const t = `translate(${px(dx)}px, ${px(dy)}px) translateZ(0)`;
    for (const l of layers) l.style.transform = t;
  }
  // the time of the frame being drawn (in a rAF callback the same as its timestamp), or of the last one
  const frameTime = () => document.timeline.currentTime ?? performance.now();
  function placeLight(force) {
    const now = frameTime();
    if (now > frameAt) { frameDt = now - frameAt; frameAt = now; }
    if (force || !(shown.k > 0)) { setLightWill(false); commit(); return; } // NaN (first call) commits too
    if (view.k === shown.k && !lightScaled) {
      // a pure pan: the layers slide over their margin; past it they are drawn anew
      setLightWill(false);
      const dx = (shown.x - view.x) * view.k, dy = (shown.y - view.y) * view.k;
      if (Math.abs(dx) > pad || Math.abs(dy) > pad) { commit(); return; }
      slide(LIGHT, dx, dy);
      return;
    }
    // a zoom: drawn anew when a drawing is due, else the last one is scaled onto the view as a picture
    const t = pictureOf(shown, LIGHT_MAX_SCALE, pad);
    if (!t || lightDue(now)) commit(); // '': back at the zoom drawn, only moved
    else {
      setLightWill(true);
      for (const l of LIGHT) l.style.transform = t;
      lightScaled = true;
    }
    if (lightWill && !lightRaf) lightRaf = requestAnimationFrame(lightTick);
  }
  // will-change on the light layers for the whole zoom (toggling it on every drawing forces extra rasters);
  // removed when the zoom stops, so the final drawing is sharp (see lightTick())
  function setLightWill(on) {
    if (lightWill === on) return;
    lightWill = on;
    for (const l of LIGHT) l.style.willChange = on ? 'transform' : '';
  }
  // a drawing is due on the frame nearest to LIGHT_COMMIT_MS after the last one
  function lightDue(now) {
    return now - lightAt >= LIGHT_COMMIT_MS - Math.min(frameDt, LIGHT_COMMIT_MS) / 2;
  }
  // runs every frame while the light layers have will-change: once the zoom stops, drops will-change and
  // redraws them for the exact view
  function lightTick(now) {
    lightRaf = 0;
    if (!lightWill) return;
    if (anim || applyQueued || lightScaled && !lightDue(now)) { lightRaf = requestAnimationFrame(lightTick); return; }
    setLightWill(false); // first: the drawing below is then rasterized at its true scale
    if (lightScaled) commit();
  }
  // the transform that puts a layer drawn for `from` onto the current view, or null when it would scale by
  // more than `max` or leave part of the window uncovered (the layer reaches `m` beyond it): then it is redrawn
  function pictureOf(from, max, m) {
    const s = view.k / from.k;
    const tx = (from.x - view.x) * view.k, ty = (from.y - view.y) * view.k;
    const hw = rect.width / 2, hh = rect.height / 2;
    const covers = tx - s * (hw + m) <= -hw && tx + s * (hw + m) >= hw &&
                   ty - s * (hh + m) <= -hh && ty + s * (hh + m) >= hh;
    if (!covers || s > max || s < 1 / max) return null;
    if (s === 1) return ''; // a pan (see slide())
    return `translate(${tx.toFixed(2)}px, ${ty.toFixed(2)}px) scale(${s.toFixed(5)}) translateZ(0)`;
  }
  // the heavy layers, drawn for `shownH`, are moved and scaled onto the current view (see pictureOf())
  function placeHeavy(force) {
    clearTimeout(heavyTimer); heavyTimer = 0;
    if (force || !(shownH.k > 0)) { commitHeavy(); return; }
    const t = pictureOf(shownH, HEAVY_MAX_SCALE, padH);
    if (t === null) { commitHeavy(); return; }
    // a pan within `padH`: as sharp as drawn, nothing to redraw later
    if (t === '') { slide(HEAVY, (shownH.x - view.x) * view.k, (shownH.y - view.y) * view.k); return; }
    // will-change while scaled, so Chrome stretches the existing tiles instead of rastering them again
    for (const l of HEAVY) { l.style.willChange = 'transform'; l.style.transform = t; }
    // drawn anew for the view once the zoom has stopped (no new frame for a moment)
    heavyTimer = setTimeout(() => { heavyTimer = 0; commitHeavy(); }, HEAVY_SETTLE_MS);
  }
  // the layers' box is the window plus `m` on every side; #labels has no viewBox (commit() places the labels)
  function setViewBox(layers, into, m) {
    into.x = view.x; into.y = view.y; into.k = view.k;
    const vw = (rect.width + 2 * m) / view.k, vh = (rect.height + 2 * m) / view.k;
    const vb = `${(view.x - vw / 2).toFixed(2)} ${(view.y - vh / 2).toFixed(2)} ${vw.toFixed(2)} ${vh.toFixed(2)}`;
    for (const l of layers) {
      l.style.transform = ''; // back to translateZ(0)
      if (l !== lblLayer) l.setAttribute('viewBox', vb);
    }
  }
  // flags, distance rings and their scale labels are overview furniture: they dissolve while zooming in
  const overviewOpacity = k => clamp(1 - (k / fitK - 1.4) / 2.2, 0, 1);
  function fade(g, fo) {
    setVar(g, 'opacity', fo.toFixed(3));
    setVar(g, 'visibility', fo > 0 ? 'visible' : 'hidden');
  }
  // render the heavy layers for the current view, with what in them depends on the zoom
  let lastHK = null;
  function commitHeavy() {
    if (perf) perfHit(0);
    for (const l of HEAVY) l.style.willChange = '';
    setViewBox(HEAVY, shownH, padH);
    // the invisible dot at the middle of the new view, where it is never clipped away (see bgDot)
    bgDot.setAttribute('x', view.x.toFixed(1));
    bgDot.setAttribute('y', view.y.toFixed(1));
    const k = view.k;
    if (k === lastHK) return;
    lastHK = k;
    setVar(corners, '--fs', (clamp(9 * k, 8, 12) / k).toFixed(3) + 'px');
    // flags dissolve while zooming in, and the rings with them (opacity per flag, see flag())
    const fo = overviewOpacity(k);
    fade(rings, fo);
    setVar(flagLayer, 'visibility', fo > 0 ? 'visible' : 'hidden');
    for (const g of flagFades) setVar(g, 'opacity', fo.toFixed(3));
  }
  // the label scale: the labels (and the unknown-capital mark) grow a little with the zoom. In steps of 1/50, so
  // that a zoom changes it only now and then: text drawn at a new size has its glyphs rasterized anew
  let lsv = 1;
  // render the light layers for the current view; the only place where the labels are moved
  function commit() {
    if (perf) perfHit(1);
    lightScaled = false;
    lightAt = frameTime();
    setViewBox(LIGHT, shown, pad);
    const k = view.k;
    if (k !== lastK) { // what depends on the zoom (a pan past the margin changes none of it)
      // the first zoom ends the intro fade-in
      if (lastK !== null && view$.classList.contains('intro')) view$.classList.remove('intro');
      lastK = k;
      // a transform attribute per group: an inherited CSS variable would restyle every element of the systems
      const inv = `scale(${(1 / k).toFixed(5)})`;
      for (const e of invEls) e.setAttribute('transform', inv);
      const ls = Math.round(clamp(0.5 + 0.42 * k, 0.78, 1.2) * 50) / 50;
      if (ls !== lsv) { lsv = ls; for (const e of scaleEls) e.setAttribute('transform', `scale(${ls})`); }
      layoutRows(k, lsv);
      // each variable is set on the smallest layer that uses it: a change restyles that layer's subtree only
      const fs = (clamp(9 * k, 8, 12) / k).toFixed(3) + 'px';
      [scaleLayer, gwLayer].forEach(g => setVar(g, '--fs', fs));
      // the rings' scale labels dissolve with the rings (see commitHeavy())
      fade(scaleLayer, overviewOpacity(k));
      const near = k / fitK > 2.2;
      if (view$.classList.contains('near') !== near) view$.classList.toggle('near', near); // close-up only details
      const detail = k < 0.5 ? 0 : k < 0.78 ? 1 : 2;
      if (detail !== lastDetail) { view$.dataset.detail = detail; lastDetail = detail; }
    }
    placeLabels(k);
  }
  // labels farther than this outside the layer's box cannot slide into view before the next commit: not moved
  const LABEL_REACH = 160;
  let lblBox = '';
  // each label at its system, in pixels from the label layer's corner, scaled by the label scale
  function placeLabels(k) {
    const w = rect.width + 2 * pad, ht = rect.height + 2 * pad, R = LABEL_REACH;
    const x0 = w / 2 - view.x * k, y0 = ht / 2 - view.y * k;
    // a new box (the window resized): a label last placed out of reach of the old one may be inside this one
    const box = w + ' ' + ht, all = box !== lblBox;
    lblBox = box;
    const sc = `px) scale(${lsv})`;
    for (const L of labels) {
      const x = x0 + L.x * k, y = y0 + L.y * k;
      const inside = x > -R && x < w + R && y > -R && y < ht + R;
      if (!inside && !L.in && !all) continue; // where it was last placed it is out of reach still
      L.in = inside;
      L.el.style.transform = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}${sc}`;
    }
  }
  // pointer and wheel events can arrive many times per frame (high polling-rate mice):
  // only remember the target view there and redraw once per frame
  let applyQueued = 0;
  function scheduleApply() {
    if (applyQueued) return;
    applyQueued = requestAnimationFrame(() => { applyQueued = 0; apply(); });
  }
  function screenToMap(sx, sy) {
    return { x: view.x + (sx - rect.left - rect.width / 2) / view.k, y: view.y + (sy - rect.top - rect.height / 2) / view.k };
  }
  function mapToScreen(x, y) {
    return { x: rect.left + rect.width / 2 + (x - view.x) * view.k, y: rect.top + rect.height / 2 + (y - view.y) * view.k };
  }
  // zoom by `factor` about a screen point, which stays where it is. A wheel notch or a double click eases
  // into its new zoom over a few frames instead of jumping; notches that come in meanwhile add to the target
  let wz = null; // { k: target zoom, sx, sy: screen anchor, p: map point under it, t: last frame time }
  function zoomAt(sx, sy, factor) {
    const k = clamp((wz ? wz.k : view.k) * factor, fitK * 0.8, 12);
    const p = screenToMap(sx, sy);
    if (!motion) {
      view.k = k;
      view.x = p.x - (sx - rect.left - rect.width / 2) / k;
      view.y = p.y - (sy - rect.top - rect.height / 2) / k;
      scheduleApply();
      return;
    }
    // a fly-to gives way; an eased zoom in progress takes the new notch on board
    if (!wz) { stopMotion(); wz = { t: performance.now() }; anim = requestAnimationFrame(zoomStep); }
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
    if (done) { wz = null; anim = 0; } else anim = requestAnimationFrame(zoomStep);
  }

  let anim = 0; // the next frame of a fly-to or eased zoom, 0 when none is under way (see lightTick())
  // stop any running fly-to or eased zoom, e.g. when the map is grabbed
  function stopMotion() { cancelAnimationFrame(anim); anim = 0; wz = null; }
  function flyTo(x, y, k, ms = 750, done) {
    stopMotion();
    const s = { x: view.x, y: view.y, k: view.k };
    if (!motion) { Object.assign(view, { x, y, k }); apply(true); done && done(); return; }
    const t0 = performance.now();
    const ease = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    const step = now => {
      const t = Math.min(1, (now - t0) / ms), e = ease(t);
      view.x = s.x + (x - s.x) * e;
      view.y = s.y + (y - s.y) * e;
      view.k = Math.exp(Math.log(s.k) + (Math.log(k) - Math.log(s.k)) * e);
      apply();
      if (t < 1) anim = requestAnimationFrame(step); else { anim = 0; done && done(); }
    };
    anim = requestAnimationFrame(step);
  }
  const resetView = () => flyTo(W / 2, H / 2, fitK);

  // map input is taken on #view, which never moves (a pan shifts #map's box)
  // wheel
  view$.addEventListener('wheel', e => {
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    zoomAt(e.clientX, e.clientY, Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0016)));
  }, { passive: false });

  // drag + pinch
  const ptrs = new Map();
  // `moved`: the current gesture has moved the map; `releasedAt`: when such a gesture ended (its click is swallowed)
  let drag = null, moved = false, pinch = null, releasedAt = -Infinity;
  // until two fingers are this far apart a pinch only pans: there is no spread to scale by
  const PINCH_MIN = 16;
  // both start from the current pointers and view, so restarting mid-gesture does not jump
  const startDrag = (id, p) => { drag = { x: p.x, y: p.y, vx: view.x, vy: view.y, id }; };
  const startPinch = () => {
    const [a, b] = [...ptrs.values()];
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), k: view.k, mid: screenToMap((a.x + b.x) / 2, (a.y + b.y) / 2) };
  };
  view$.addEventListener('pointerdown', e => {
    releasedAt = -Infinity; // a new press: the click that may follow is its own
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    stopMotion();
    // a primary pointer starts a new gesture: drop stale pointers whose release never reached us
    if (e.isPrimary) { ptrs.clear(); pinch = null; }
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size === 1) {
      startDrag(e.pointerId, ptrs.get(e.pointerId));
      moved = false;
    } else if (ptrs.size === 2) {
      startPinch();
      moved = true;
      drag = null;
    }
  });
  view$.addEventListener('pointermove', e => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && ptrs.size >= 2) {
      const [a, b] = [...ptrs.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch.d < PINCH_MIN) pinch.d = d; // not apart yet: the scale will count from here
      const nk = pinch.d < PINCH_MIN ? pinch.k : clamp(pinch.k * d / pinch.d, fitK * 0.8, 12);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      view.k = nk;
      view.x = pinch.mid.x - (mx - rect.left - rect.width / 2) / nk;
      view.y = pinch.mid.y - (my - rect.top - rect.height / 2) / nk;
      scheduleApply();
      return;
    }
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!moved && Math.hypot(dx, dy) > 5) {
      moved = true;
      view$.classList.add('dragging');
      try { view$.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      hideTip();
    }
    if (moved) {
      view.x = drag.vx - dx / view.k;
      view.y = drag.vy - dy / view.k;
      // at the map edge the view stops: move the grab anchor with it, so turning back
      // starts moving the map at once instead of after the overshoot is undone
      const cx = clamp(view.x, 0, W), cy = clamp(view.y, 0, H);
      if (cx !== view.x) { drag.x += (view.x - cx) * view.k; view.x = cx; }
      if (cy !== view.y) { drag.y += (view.y - cy) * view.k; view.y = cy; }
      scheduleApply();
    }
  });
  const endPtr = e => {
    if (!ptrs.delete(e.pointerId)) return; // not one of this gesture's (pressed elsewhere, or dropped as stale)
    if (ptrs.size === 0) {
      if (moved && e.type === 'pointerup') releasedAt = e.timeStamp; // a cancelled pointer brings no click
      drag = null; pinch = null; moved = false; view$.classList.remove('dragging');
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
  const resetPtrs = () => { ptrs.clear(); pinch = null; drag = null; moved = false; view$.classList.remove('dragging'); };
  addEventListener('blur', resetPtrs);
  document.addEventListener('visibilitychange', () => { if (document.hidden) resetPtrs(); });
  // the click brought by a drag's release is swallowed (told by its time stamp; never a keyboard or script click)
  view$.addEventListener('click', e => {
    const own = e.isTrusted && e.detail > 0 && e.timeStamp - releasedAt < 500;
    releasedAt = -Infinity;
    if (own) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  view$.addEventListener('dblclick', e => {
    if (e.target.closest('.node, .lb, .terr')) return;
    e.preventDefault();
    zoomAt(e.clientX, e.clientY, 2);
  });

  document.getElementById('zoom-in').onclick = () => flyTo(view.x, view.y, view.k * 1.6, 300);
  document.getElementById('zoom-out').onclick = () => flyTo(view.x, view.y, view.k / 1.6, 300);
  document.getElementById('zoom-reset').onclick = () => { deselect(); resetView(); };

  // ---------- tooltip ----------
  let pinned = null; // node element whose tip is pinned (touch / search)
  let hovered = null;

  const ICON_COPY = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>';
  const ICON_OK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const ICON_CLOSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>';
  const COPY_TITLE = 'Скопировать ссылку';
  const CLOSE_TITLE = 'Закрыть карточку';
  const linkTo = id => location.href.split('#')[0] + '#' + id;

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* fall back below */ }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { /* ignore */ }
    ta.remove();
    return ok;
  }
  function copyButton(id, box) {
    const b = h('button', 't-copy', null, box);
    b.type = 'button';
    b.title = COPY_TITLE;
    b.setAttribute('aria-label', COPY_TITLE);
    b.innerHTML = ICON_COPY;
    b.addEventListener('click', async () => {
      const ok = await copyText(linkTo(id));
      b.classList.toggle('ok', ok);
      b.classList.toggle('fail', !ok);
      b.innerHTML = ok ? ICON_OK : ICON_COPY;
      b.title = ok ? 'Ссылка скопирована' : 'Не удалось скопировать';
      clearTimeout(b._t);
      b._t = setTimeout(() => { b.classList.remove('ok', 'fail'); b.innerHTML = ICON_COPY; b.title = COPY_TITLE; }, 1600);
    });
  }

  // the cross in a pinned card's corner, right of the copy button: closes the card, like a click on empty space
  function closeButton(box) {
    const b = h('button', 't-copy t-close', null, box);
    b.type = 'button';
    b.title = CLOSE_TITLE;
    b.setAttribute('aria-label', CLOSE_TITLE);
    b.innerHTML = ICON_CLOSE;
    b.addEventListener('click', () => deselect());
  }

  // `isPinned`: the card is pinned — it gets the copy-link and close buttons; its title links to the wiki
  function fillTip(kind, obj, url, isPinned, box = tip) {
    box.textContent = '';
    const f = FAC[obj.faction] || FAC.independent;
    box.style.setProperty('--tc', kind === 'node' && obj.faction === 'independent' ? '#cfd6e4' : f.color);
    if (isPinned) { copyButton(obj.id, box); closeButton(box); }
    let head;
    if (isPinned && url) {
      head = h('div', 't-name', null, box);
      const a = h('a', 't-name-link', obj.name, head);
      a.href = url; a.target = '_blank'; a.rel = 'noopener';
    } else {
      head = h('div', 't-name', obj.name, box);
    }
    if (kind === 'node' && obj.ru && obj.ru.toLowerCase() !== obj.name.toLowerCase()) h('span', 't-ru', obj.ru, head);
    const meta = h('div', 't-meta', null, box);
    if (kind === 'node') {
      h('span', 't-tag t-fac', f.id === 'independent' ? 'Независимая' : f.name, meta);
      let ty = TYPE_RU[obj.type] || obj.type;
      if (MULT_RU[obj.mult]) ty += ' · ' + MULT_RU[obj.mult];
      h('span', 't-tag', ty, meta);
      if (obj.dyson) h('span', 't-tag', TYPE_RU.dyson, meta);
    } else {
      h('span', 't-tag t-fac', 'Территория', meta);
      if (f.id !== 'independent' && f.name !== obj.name) h('span', 't-tag', f.name, meta);
    }
    let desc = obj.desc;
    if (kind === 'terr') desc = f.desc;
    if (!desc && kind === 'node') {
      desc = obj.faction === 'independent' ? 'Независимая система вне территорий крупных фракций.'
        : `Система: ${f.full}.`;
    }
    if (desc) h('p', 't-desc', desc, box);
    const foot = h('div', 't-foot', null, box);
    // the wiki link is there on a hover card too (it becomes clickable once the card is pinned)
    if (url) {
      const a = h('a', 't-wiki', 'Открыть на вики ↗', foot);
      a.href = url; a.target = '_blank'; a.rel = 'noopener';
      if (!isPinned) a.tabIndex = -1;
      const src = h('div', null, wikiTitle(obj.wiki), foot);
      src.style.opacity = '.75';
    } else {
      h('div', null, 'Отдельной статьи в вики пока нет', foot);
    }
    return foot;
  }
  // Tooltip behaviour, following common practice (hover intent, warm-up, quick fade):
  // - first tooltip appears after a short pause so sweeping the mouse across the map stays quiet;
  // - once one is open (or was closed a moment ago) the next one appears at once, with no animation;
  // - it fades/scales in a few pixels from the corner nearest the pointer and fades out quickly;
  // - it is placed beside the pointer and flipped to stay inside the window.
  const SHOW_DELAY = 220, WARM_MS = 450, OUT_MS = 110;
  let tipOn = false, showTimer = 0, hideTimer = 0, lastHidden = -1e9;
  const tipAt = { x: 0, y: 0 };

  // Where a card tw x th goes beside its anchor (x, y): below right of it, flipped to the other side where it
  // would leave the window, then kept at least 8 px inside the top and left edges. ox/oy name the card's
  // corner nearest the anchor; dx/dy is how far that last clamp moved it
  const TIP_GAP = 14;
  function besideAnchor(x, y, tw, th) {
    let left = x + TIP_GAP, top = y + TIP_GAP, ox = 'left', oy = 'top';
    if (left + tw > innerWidth - 8) { left = x - tw - TIP_GAP; ox = 'right'; }
    if (top + th > innerHeight - 8) { top = y - th - TIP_GAP; oy = 'bottom'; }
    const cl = Math.max(8, left), ct = Math.max(8, top);
    return { left: cl, top: ct, ox, oy, dx: cl - left, dy: ct - top };
  }
  // A pinned card picks its side once, when it is pinned, and then keeps it: while the map is panned it
  // moves rigidly with its anchor and may slide off the screen edge instead of jumping to the other side.
  let lockedPlace = null;
  function placeTip(x, y) {
    tipAt.x = x; tipAt.y = y;
    if (!tipOn) return;
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let left, top, ox, oy;
    if (pinned && lockedPlace) {
      ({ ox, oy } = lockedPlace);
      left = (ox === 'left' ? x + TIP_GAP : x - tw - TIP_GAP) + lockedPlace.dx;
      top = (oy === 'top' ? y + TIP_GAP : y - th - TIP_GAP) + lockedPlace.dy;
    } else {
      const b = besideAnchor(x, y, tw, th);
      ({ left, top, ox, oy } = b);
      if (pinned) lockedPlace = { ox, oy, dx: b.dx, dy: b.dy };
    }
    tip.style.translate = `${Math.round(left)}px ${Math.round(top)}px`;
    tip.style.transformOrigin = `${ox} ${oy}`;
  }
  function revealTip(animate) {
    clearTimeout(showTimer); showTimer = 0;
    clearTimeout(hideTimer);
    tip.classList.remove('out');
    tip.classList.toggle('still', !animate);
    tipOn = true;
    tip.hidden = false; // un-hiding restarts the CSS entry animation
    placeTip(tipAt.x, tipAt.y);
  }
  function showTip(x, y, immediate) {
    tipAt.x = x; tipAt.y = y;
    if (tipOn) { clearTimeout(hideTimer); tip.classList.remove('out'); placeTip(x, y); return; }
    const warm = performance.now() - lastHidden < WARM_MS;
    if (immediate || warm || !tip.hidden) { revealTip(!warm && tip.hidden); return; }
    if (!showTimer) showTimer = setTimeout(() => revealTip(true), SHOW_DELAY);
  }
  function closeTip() {
    clearTimeout(showTimer); showTimer = 0;
    releaseHighlight();
    if (!tipOn) return;
    tipOn = false;
    lastHidden = performance.now();
    tip.classList.add('out');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { tip.hidden = true; tip.classList.remove('out', 'pinned'); }, OUT_MS);
  }
  function hideTip() {
    if (pinned) return;
    closeTip();
  }
  // While a card is pinned, hovering another system shows its card too, in a second box that follows the
  // usual hover rules (it goes when the pointer leaves) and leaves the pinned card where it is
  let peekNode = null, peekTimer = 0;
  function placePeek() {
    const { left, top } = besideAnchor(...anchorOf(peekNode), peek.offsetWidth, peek.offsetHeight);
    peek.style.translate = `${Math.round(left)}px ${Math.round(top)}px`;
  }
  function showPeek(a) {
    clearTimeout(peekTimer);
    const again = !peek.hidden; // moving from one system to the next: no entry animation
    peekNode = a;
    fillTip('node', a._n, a._url, false, peek);
    peek.classList.remove('out');
    peek.classList.toggle('still', again);
    peek.hidden = false;
    placePeek();
  }
  function hidePeek() {
    if (!peekNode) return;
    peekNode = null;
    peek.classList.add('out');
    clearTimeout(peekTimer);
    peekTimer = setTimeout(() => { peek.hidden = true; peek.classList.remove('out'); }, OUT_MS);
  }
  // a pinned territory is drawn by its fill and border in #map-deco, a pinned system's name by its label in
  // #labels: they take .active with it, so a legend filter leaves what the card shows lit (see map.css)
  function setActive(elm, on) { [elm, elm._fill, elm._line, elm._hl, elm._lb].forEach(x => x && x.classList.toggle('active', on)); }
  function unpin() {
    hidePeek();
    if (pinned) setActive(pinned, false);
    pinned = null;
    lockedPlace = null;
    tip.classList.remove('pinned');
    closeTip();
  }
  let hlTimer = 0, hlFid = null; // hlFid: the faction lit now
  let hlShown = null, hlHideTimer = 0; // the faction group drawn in .hl-g (it stays while that fades out)
  function showHlGroup(fid) {
    if (hlShown === fid) return;
    if (hlShown && hlGroups[hlShown]) hlGroups[hlShown].style.display = 'none';
    hlShown = fid;
    if (fid && hlGroups[fid]) hlGroups[fid].style.display = '';
  }
  function highlight(fid) {
    clearTimeout(hlTimer); hlTimer = 0;
    clearTimeout(hlHideTimer); hlHideTimer = 0;
    hlFid = fid;
    // straight from one faction to another the tint changes place at once, with the layer still shown
    showHlGroup(fid);
    hlBase.classList.toggle('on', !!fid && !!hlGroups[fid]);
  }
  // hover intent: a pointer only passing over a system or territory (e.g. a lone system
  // on the way from one faction to another) must not flash its whole faction, so the highlight waits for the pointer to settle
  const HL_DELAY = 120;
  const HL_FADE_MS = 250; // .hl-g's opacity transition in map.css
  function hoverHighlight(fid) {
    clearTimeout(hlTimer); hlTimer = 0;
    // already lit: the pointer went from a territory onto one of its own systems, or back. It stays lit,
    // instead of fading out on leaving one and in again on the other
    if (fid === hlFid) return;
    hlTimer = setTimeout(() => highlight(fid), HL_DELAY);
  }
  function clearHighlight() {
    clearTimeout(hlTimer); hlTimer = 0;
    hlFid = null;
    hlBase.classList.remove('on');
    // once faded out the group is taken away, so a zoom does not redraw an invisible tint
    clearTimeout(hlHideTimer);
    hlHideTimer = setTimeout(() => { hlHideTimer = 0; if (!hlFid) showHlGroup(null); }, HL_FADE_MS + 50);
  }
  // the pointer left a territory or system: the highlight goes a moment later, so the pointerover of whatever
  // it moved onto (sent right after the pointerout) can keep it (see hoverHighlight)
  function releaseHighlight() {
    clearTimeout(hlTimer);
    hlTimer = setTimeout(clearHighlight, 40);
  }

  // a card hangs on a map point: the system itself, or where its territory was clicked (a pinned
  // territory's `_at`). Returns that point on screen, [x, y]
  function anchorOf(elm) {
    const at = elm._n || elm._at;
    const p = mapToScreen(at.x + (elm._dx || 0), at.y);
    return [p.x + 6, p.y + 6];
  }
  function positionTipAtNode(a) { placeTip(...anchorOf(a)); }
  function showTipAtNode(a, immediate) { showTip(...anchorOf(a), immediate); }
  // pin the card of a system (kind 'node', obj its data) or of a territory (kind 'terr', obj its data,
  // `at` the map point where it was clicked)
  function pin(elm, kind, obj, at) {
    hidePeek();
    if (pinned && pinned !== elm) setActive(pinned, false);
    pinned = elm;
    lockedPlace = null;
    if (at) elm._at = at;
    setActive(elm, true);
    selectHash(obj.id);
    fillTip(kind, obj, elm._url, true);
    tip.classList.add('pinned');
    highlight(obj.faction);
    showTipAtNode(elm, true);
  }
  function pinNode(a) { pin(a, 'node', a._n); }
  function pinTerr(g, at) { pin(g, 'terr', g._t, at); }

  const isTouch = e => e.pointerType === 'touch' || e.pointerType === 'pen';
  // a click on a system or territory pins its card and puts its anchor into the address; the wiki is opened
  // from the card
  function pinOnClick(layer, sel, pinIt) {
    layer.addEventListener('click', e => {
      const t = e.target.closest(sel);
      if (!t) return;
      if (e.ctrlKey || e.metaKey || e.shiftKey) return; // modifier click still opens the wiki as a plain link
      e.preventDefault();
      if (e.detail > 1) return;
      pinIt(t, e);
    });
  }

  // A system is its <a class="node"> plus its label: nodeOf() maps either to the node. The label mirrors the
  // node's :hover and :focus-visible through .hover and .kbd
  const nodeOf = t => {
    const e = t instanceof Element ? t.closest('.node, .lb') : null;
    return e && (e._a || e);
  };
  function setHovered(a) {
    if (hovered === a) return;
    for (const x of [hovered, a]) if (x) {
      x.classList.toggle('hover', x === a);
      if (x._lb) x._lb.classList.toggle('hover', x === a);
    }
    hovered = a;
  }
  for (const layer of [nodeLayer, lblLayer]) {
    layer.addEventListener('pointerover', e => {
      const a = nodeOf(e.target);
      // no card while a drag or pinch moves the map (`moved` lasts only until it ends); the same for territories
      if (!a || moved || isTouch(e)) return;
      setHovered(a);
      if (pinned) { if (a !== pinned) showPeek(a); return; } // the pinned card stays; this one comes beside it
      fillTip('node', a._n, a._url);
      hoverHighlight(a._n.faction);
      showTipAtNode(a); // anchored to the system, not to the cursor: it stays put while reading
    });
    layer.addEventListener('pointerout', e => {
      const a = nodeOf(e.target);
      if (a && nodeOf(e.relatedTarget) !== a) { setHovered(null); hidePeek(); hideTip(); }
    });
    pinOnClick(layer, '.node, .lb', t => pinNode(t._a || t));
  }
  // a press on a label focuses its node, without :focus-visible (which would pin the card);
  // `pressed` covers browsers that ignore focusVisible
  let pressed = null;
  lblLayer.addEventListener('mousedown', e => {
    const a = e.button === 0 && nodeOf(e.target);
    if (!a) return;
    e.preventDefault();
    pressed = a;
    a.focus({ preventScroll: true, focusVisible: false });
    pressed = null;
  });
  nodeLayer.addEventListener('focusin', e => {
    const a = e.target.closest('.node');
    if (!a || a === pressed || !a.matches(':focus-visible')) return;
    if (a._lb) a._lb.classList.add('kbd');
    pinNode(a);
  });
  nodeLayer.addEventListener('focusout', e => {
    const a = e.target.closest('.node');
    if (a && a._lb) a._lb.classList.remove('kbd');
  });

  terrLayer.addEventListener('pointerover', e => {
    const g = e.target.closest('.terr');
    if (!g || moved || isTouch(e)) return;
    if (pinned) return;
    fillTip('terr', g._t, g._url);
    hoverHighlight(g._t.faction);
    showTip(e.clientX, e.clientY);
  });
  terrLayer.addEventListener('pointermove', e => {
    if (!pinned && !isTouch(e) && !hovered) placeTip(e.clientX, e.clientY);
  });
  terrLayer.addEventListener('pointerout', e => {
    const g = e.target.closest('.terr');
    if (g && !g.contains(e.relatedTarget)) hideTip();
  });
  // a territory's card hangs where it was clicked; a keyboard click has no position and opens it as its #link does
  pinOnClick(terrLayer, '.terr', (g, e) => {
    if (e.detail === 0) focusTerr(g);
    else pinTerr(g, screenToMap(e.clientX, e.clientY));
  });
  // click on empty space closes cards and drops the anchor from the address
  view$.addEventListener('click', e => {
    if (!e.target.closest('.node, .lb, .terr')) deselect();
  });

  // ---------- legend ----------
  const lgF = document.getElementById('lg-factions');
  D.factions.forEach(f => {
    const li = h('li', null, null, lgF);
    const b = h('button', null, null, li);
    b.type = 'button';
    b.setAttribute('aria-pressed', 'false');
    b.title = f.full + ' — показать только эту фракцию';
    const chip = h('span', 'chip', null, b);
    chip.style.color = f.color;
    b.append(f.name);
    b.onclick = () => setFocus(view$.dataset.focus === f.id ? null : f.id);
    b._fid = f.id;
  });
  // Two filters from the legend, one faction and one kind of system: a system stays lit only if it
  // passes both. The faction filter also lights its territories and flag; the kind filter only systems.
  let typeFilter = null; // key into TYPE_FILTERS
  function applyFilters() {
    const fid = view$.dataset.focus || null, test = typeFilter && TYPE_FILTERS[typeFilter];
    if (typeFilter) view$.dataset.tfocus = typeFilter; else delete view$.dataset.tfocus;
    nodeEls.forEach(a => {
      const on = (!fid || a.dataset.f === fid) && (!test || test(a._n));
      a.classList.toggle('focus', on);
      if (a._lb) a._lb.classList.toggle('focus', on); // its label steps back with it
    });
  }
  function setFocus(fid) {
    if (fid) view$.dataset.focus = fid; else delete view$.dataset.focus;
    terrEls.forEach(t => { const on = t.dataset.f === fid; [t._line, t._fill, t._hl].forEach(x => x.classList.toggle('focus', on)); });
    deco.querySelectorAll('.flag-wrap').forEach(g => g.classList.toggle('focus', g.dataset.f === fid));
    lgF.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b._fid === fid)));
    applyFilters();
  }
  function setTypeFilter(key) {
    typeFilter = key;
    lgT.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b._key === key)));
    applyFilters();
  }
  // One table drives the legend rows and the kind filter: [key, marker type, mult, text, predicate].
  // The text comes from TYPE_RU / MULT_RU so the tooltip and the legend never disagree.
  const TYPE_ROWS = [
    ['populated', 'populated', 1, TYPE_RU.populated, n => n.type === 'populated'],
    ['empty', 'empty', 1, TYPE_RU.empty, n => n.type === 'empty'],
    ['known', 'known', 1, TYPE_RU.known, n => n.type === 'known'],
    ['dead', 'dead', 1, TYPE_RU.dead, n => n.type === 'dead'],
    ['double', 'known', 2, MULT_RU[2], n => n.mult === 2],
    ['triple', 'known', 3, MULT_RU[3], n => n.mult === 3],
    // «столица» covers the unlocated capital too, but keeps the short text
    ['capital', 'capital', 1, TYPE_RU.capital, n => n.type === 'capital' || n.type === 'unknown-capital'],
    ['gestalt', 'gestalt', 1, TYPE_RU.gestalt, n => n.type === 'gestalt'],
    ['dyson', 'dyson', 1, TYPE_RU.dyson, n => !!n.dyson],
    ['blackhole', 'blackhole', 1, TYPE_RU.blackhole, n => n.type === 'blackhole'],
  ];
  const TYPE_FILTERS = Object.fromEntries(TYPE_ROWS.map(r => [r[0], r[4]]));
  const lgT = document.getElementById('lg-types');
  TYPE_ROWS
    .forEach(([key, type, mult, text]) => {
      const li = h('li', null, null, lgT);
      const b = h('button', null, null, li);
      b.type = 'button';
      b.setAttribute('aria-pressed', 'false');
      b.title = `${text} — показать только такие системы`;
      const s = el('svg', { viewBox: '-9 -7 18 14' }, b);
      marker(s, { type, mult, kind: type === 'capital' || type === 'gestalt' || type === 'blackhole' ? 'special' : 'system' });
      b.append(text);
      b.onclick = () => setTypeFilter(typeFilter === key ? null : key);
      b._key = key;
    });
  document.querySelectorAll('.toggles input').forEach(inp => {
    inp.addEventListener('change', () => {
      view$.classList.toggle('no-' + inp.dataset.layer, !inp.checked);
      // «границы» off closes a territory's card, pinned or still flying in from a link
      if (inp.dataset.layer === 'territories' && !inp.checked && (pinned ? pinned.matches('.terr') : TERR.has(location.hash.slice(1)))) deselect();
    });
  });
  const lgBtn = document.getElementById('legend-toggle');
  const lgBody = document.getElementById('legend-body');
  function setLegend(open) {
    lgBtn.setAttribute('aria-expanded', String(open));
    lgBody.hidden = !open;
  }
  lgBtn.onclick = () => setLegend(lgBody.hidden);
  if (innerWidth < 1100 || innerHeight < 760) setLegend(false);

  // ---------- search & deep links ----------
  const dl = document.getElementById('sys-list');
  const norm = s => (s || '').toLowerCase().replace(/[’'`.\s-]/g, '').replace(/ё/g, 'е');
  // findNode walks this order too: a tie goes to the option listed first, whatever the order of the data file
  const byName = D.nodes.slice().sort((a, b) => a.name.localeCompare(b.name));
  byName.forEach(n => {
    const o = document.createElement('option');
    o.value = n.ru && norm(n.ru) !== norm(n.name) ? `${n.name} — ${n.ru}` : n.name;
    dl.appendChild(o);
  });
  // normalised once, not on every search: the input handler looks a query up on every keystroke
  const searchKeys = byName.map(n => [norm(n.name), norm(n.ru), n.id.replace(/-/g, '')]);
  const optionValues = new Set([...dl.options].map(o => o.value));
  // An exact key wins at once; else the shortest key that starts with the query (the closest to a whole name,
  // in either script); only if none does, the shortest that contains it. Equal lengths go to the option listed first
  function findNode(q) {
    const s = norm(q.split(' — ')[0]);
    const s2 = norm(q);
    if (!s) return null;
    let best = null, bestL = Infinity;
    for (let i = 0; i < byName.length; i++) {
      for (const k of searchKeys[i]) {
        if (k === s || k === s2) return byName[i];
        if (k.length < bestL && k.startsWith(s)) { bestL = k.length; best = byName[i]; }
      }
    }
    if (best) return best;
    for (let i = 0; i < byName.length; i++) {
      for (const k of searchKeys[i]) if (k.length < bestL && k.includes(s)) { bestL = k.length; best = byName[i]; }
    }
    return best;
  }
  function focusNode(n, k) {
    const a = nodeEls.get(n.id);
    unpin();
    // pin() writes the anchor on landing; a flight cut short must not leave the previous card's in the address
    if (location.hash !== '#' + n.id) clearHash();
    flyTo(n.x, n.y, Math.max(view.k, k || 3), 800, () => pinNode(a));
  }
  function selectHash(id) {
    try { history.replaceState(null, '', '#' + id); } catch (e) { /* file:// may refuse */ }
  }
  function clearHash() {
    if (!location.hash) return;
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* ignore */ }
  }
  // also cancels a fly-to still on its way: its landing would pin the card again
  function deselect() { stopMotion(); unpin(); clearHash(); }
  const qi = document.getElementById('q');
  document.getElementById('search').addEventListener('submit', e => {
    e.preventDefault();
    const n = findNode(qi.value);
    qi.classList.toggle('nf', !n);
    if (n) { focusNode(n); qi.blur(); }
  });
  qi.addEventListener('input', () => {
    qi.classList.remove('nf');
    const exact = optionValues.has(qi.value);
    if (exact) { const n = findNode(qi.value); if (n) focusNode(n); }
  });

  // about
  const about = document.getElementById('about');
  document.getElementById('about-btn').onclick = () => (about.showModal ? about.showModal() : about.setAttribute('open', ''));

  // keyboard
  addEventListener('keydown', e => {
    // Keys stay out of the map while About is open (its Esc closes only the dialog) and when Ctrl/Cmd/Alt is
    // held (page zoom, back/forward). Shift is allowed: `+` is Shift+= on many layouts. Autofill can send a
    // keydown without a key
    if (about.hasAttribute('open') || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || typeof e.key !== 'string') return;
    if (e.target === qi) { if (e.key === 'Escape') qi.blur(); return; }
    if (e.key === '/') { e.preventDefault(); qi.focus(); }
    else if (e.key === '+' || e.key === '=') flyTo(view.x, view.y, view.k * 1.5, 250);
    else if (e.key === '-' || e.key === '_') flyTo(view.x, view.y, view.k / 1.5, 250);
    else if (e.key === '0') resetView();
    else if (e.key === 'Escape') { deselect(); setTypeFilter(null); setFocus(null); }
    // arrows pan wherever focus is, a focused system included
    else if (e.key.startsWith('Arrow')) {
      const step = 80 / view.k;
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      flyTo(view.x + d[0], view.y + d[1], view.k, 200);
    }
  });

  // ---------- starfield ----------
  const canvas = document.getElementById('stars');
  const ctx = canvas.getContext('2d');
  // kept by depth: all stars of one depth move and scale alike, so that maths is done once per depth a frame
  const stars = { depth: [[], [], []], raf: 0, timer: 0 };
  const STAR_D = [0.08, 0.18, 0.35], STAR_C = ['#ffffff', '#ffd9a8', '#a8c8ff'];
  // stars are filled grouped by colour and alpha (rounded to 1/64) to limit fill style changes;
  // each keeps its own fill: one path per group came out dimmer and slower
  const STAR_A = 64;
  const starBins = STAR_C.map(() => Array.from({ length: STAR_A + 1 }, () => [])); // x, y, r of each copy drawn
  // drawn on demand (pan / zoom) plus a slow twinkle, instead of a loop that runs for as long as the tab is open
  function requestStars() {
    if (!stars.raf) stars.raf = requestAnimationFrame(drawStars);
  }
  function seedStars() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(innerWidth * dpr);
    canvas.height = Math.round(innerHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    let seed = 1337;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const n = Math.round(innerWidth * innerHeight / 2600);
    stars.depth = [[], [], []];
    for (let i = 0; i < n; i++) {
      const depth = STAR_D[i % 3];
      const s = { x: rnd() * 4096, y: rnd() * 4096, d: depth, r: 0.35 + rnd() * (depth * 3), a: 0.25 + rnd() * 0.6, p: rnd() * 6.28, s: 0.4 + rnd() * 1.6,
        c: rnd() < 0.12 ? '#ffd9a8' : rnd() < 0.2 ? '#a8c8ff' : '#ffffff' };
      s.ci = STAR_C.indexOf(s.c);
      stars.depth[i % 3].push(s);
    }
  }
  function drawStars(t) {
    if (perf) perfHit(2);
    stars.raf = 0;
    clearTimeout(stars.timer);
    // the map plate is transparent: the stars show through the whole map, so they are always drawn
    const w = innerWidth, hgt = innerHeight;
    ctx.clearRect(0, 0, w, hgt);
    // parallax: each depth slides by a fraction of the pan and spreads from the centre on zoom;
    // the field repeats every window size, so zoomed out its copies fill the edges
    const rel = view.k / fitK, hw = w / 2, hh = hgt / 2;
    const wrap = (v, m) => ((v % m) + m) % m;
    const ts = t * 0.001;
    for (let di = 0; di < 3; di++) {
      const d = STAR_D[di], z = Math.pow(rel, d * 1.3), rz = Math.min(Math.sqrt(z), 2.2);
      const sx = view.x * fitK * d * 2.5, sy = view.y * fitK * d * 2.5;
      for (const s of stars.depth[di]) {
        const u = wrap(s.x - sx, w) - hw, v = wrap(s.y - sy, hgt) - hh;
        const r = s.r * rz;
        const tw = motion ? 0.65 + 0.35 * Math.sin(ts * s.s + s.p) : 1;
        const bin = starBins[s.ci][Math.round(s.a * tw * STAR_A)];
        for (let i = -1; i <= 1; i++) {
          const x = hw + (u + i * w) * z;
          if (x < -r || x > w + r) continue;
          for (let j = -1; j <= 1; j++) {
            const y = hh + (v + j * hgt) * z;
            if (y < -r || y > hgt + r) continue;
            bin.push(x, y, r);
          }
        }
      }
    }
    for (let c = 0; c < STAR_C.length; c++) {
      ctx.fillStyle = STAR_C[c];
      for (let q = 0; q <= STAR_A; q++) {
        const bin = starBins[c][q];
        if (!bin.length) continue;
        ctx.globalAlpha = q / STAR_A;
        for (let i = 0; i < bin.length; i += 3) {
          ctx.beginPath();
          ctx.arc(bin[i], bin[i + 1], bin[i + 2], 0, 6.2832);
          ctx.fill();
        }
        bin.length = 0;
      }
    }
    ctx.globalAlpha = 1;
    // the slow twinkle needs only ~10 frames a second, and none once the visitor has left the map alone
    if (motion && !idle) stars.timer = setTimeout(requestStars, 100);
  }

  // ---------- idle ----------
  // With nobody touching the map (or the window in the background) the decorative motion stops: the
  // capitals' pulses, spinners and star twinkle. A static page costs the GPU
  // nothing; any mouse move, touch, wheel or key brings it all back at once.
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
    app.classList.add('idle');
  }
  function wake() {
    lastInput = performance.now();
    if (!idle) return;
    idle = false;
    app.classList.remove('idle');
    idleTimer = setTimeout(checkIdle, IDLE_MS);
    requestStars();
  }
  ['pointermove', 'pointerdown', 'wheel', 'keydown', 'focus'].forEach(type =>
    addEventListener(type, wake, { passive: true, capture: true }));
  addEventListener('blur', goIdle);
  document.addEventListener('visibilitychange', () => { if (document.hidden) goIdle(); });

  // ---------- performance meter (?fps) ----------
  // frame times, how often each set of layers and the stars are drawn, and stats of the last three drags
  function perfHit(kind) { // 0 the heavy layers, 1 the light ones, 2 the stars
    perf.hits[kind].push(performance.now());
    if (kind === 2) return;
    const f = frameTime(), d = perf.drag;
    perf.at[kind] = f;
    if (!d) return;
    if (kind) d.l++; else d.h++;
    if (perf.at[0] === perf.at[1] && d.bothAt !== f) { d.bothAt = f; d.both++; }
  }
  function perfStart() {
    const box = h('div', null, null, app), txt = document.createTextNode('');
    box.id = 'perf';
    box.setAttribute('aria-hidden', 'true');
    box.appendChild(txt);
    const ft = [], fd = []; // the last 2 s of frames: their times, and how long after the frame before each came
    const drags = []; // summary lines, newest first
    let raf = 0, last = 0, shownAt = -Infinity, dirty = true, stat = '';
    const col = (vals, w) => vals.map((v, i) => String(v).padStart(w[i])).join('');
    const W_DRAG = [5, 4, 4, 4, 4, 4, 4, 4, 5, 6];
    const HEAD = col(['dur', 'fps', 'p90', 'max', '>33', '>50', 'H', 'L', 'H+L', 'zoom'], W_DRAG);
    function place() {
      const dpr = devicePixelRatio || 1;
      stat = `${innerWidth}×${innerHeight} dpr ${+dpr.toFixed(2)} pad ${pad} padH ${padH}`;
      // under the title bar and the search field, whatever their height (they wrap on a narrow window)
      box.style.top = Math.round(document.querySelector('header.top').getBoundingClientRect().bottom + 4) + 'px';
      dirty = true;
    }
    function show(now) {
      let i = 0;
      while (i < ft.length && ft[i] <= now - 2000) i++;
      ft.splice(0, i); fd.splice(0, i);
      let n = 0, worst = 0;
      for (let j = 0; j < ft.length; j++) {
        if (ft[j] > now - 1000) n++;
        if (fd[j] > worst) worst = fd[j];
      }
      const t1 = performance.now() - 1000;
      const per = perf.hits.map(a => {
        let k = 0;
        while (k < a.length && a[k] <= t1) k++;
        a.splice(0, k);
        return a.length;
      });
      // the slowest and the fastest of the last 10 frames
      const last10 = fd.slice(-10);
      const lo = last10.length ? Math.max(...last10) : 0, hi = last10.length ? Math.min(...last10) : 0;
      const rate = dt => (dt > 0 ? Math.round(1000 / dt) : 0);
      const l10 = `10 fr  min ${rate(lo)} fps (${Math.round(lo)} ms)  max ${rate(hi)} fps (${Math.round(hi)} ms)\n`;
      txt.data = `${n} fps  max ${Math.round(worst)} ms  ×${(view.k / fitK).toFixed(1)}\n` + l10 +
        `/s  heavy ${per[0]}  light ${per[1]}  stars ${per[2]}\n${stat}` +
        (drags.length ? '\n\ndrags, newest on top (p90, max: ms)\n' + HEAD + '\n' + drags.join('\n') : '');
    }
    function tick(t) {
      raf = requestAnimationFrame(tick);
      if (last) {
        const dt = t - last;
        ft.push(t); fd.push(dt);
        if (perf.drag && t > perf.drag.t0) perf.drag.dts.push(dt);
      }
      last = t;
      if (dirty || t - shownAt >= 250) { shownAt = t; dirty = false; show(t); }
    }
    view$.addEventListener('pointerdown', e => {
      if (!e.isPrimary || e.button !== 0 && e.pointerType === 'mouse') return;
      perf.drag = { id: e.pointerId, t0: e.timeStamp, x: e.clientX, y: e.clientY, far: 0,
        k: view.k / fitK, dts: [], h: 0, l: 0, both: 0, bothAt: NaN };
    });
    addEventListener('pointermove', e => {
      const d = perf.drag;
      if (d && e.pointerId === d.id) d.far = Math.max(d.far, Math.hypot(e.clientX - d.x, e.clientY - d.y));
    }, { passive: true });
    const end = e => {
      const d = perf.drag;
      if (!d || e.pointerId !== d.id) return;
      perf.drag = null;
      if (d.far <= 5 || !d.dts.length) return; // a click
      const s = d.dts.slice().sort((a, b) => a - b), sum = s.reduce((a, b) => a + b, 0);
      drags.unshift(col([((e.timeStamp - d.t0) / 1000).toFixed(1) + 's', Math.round(s.length * 1000 / sum),
        Math.round(s[Math.ceil(s.length * 0.9) - 1]), Math.round(s[s.length - 1]),
        s.filter(v => v > 33).length, s.filter(v => v > 50).length, d.h, d.l, d.both, '×' + d.k.toFixed(1)], W_DRAG));
      drags.length = Math.min(drags.length, 3);
      dirty = true;
    };
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
    addEventListener('resize', place);
    // a hidden tab gets no frames: the loop stops, and the gap is not taken for one long frame on return
    document.addEventListener('visibilitychange', () => {
      cancelAnimationFrame(raf); raf = 0; last = 0; perf.drag = null;
      if (!document.hidden) raf = requestAnimationFrame(tick);
    });
    place();
    raf = requestAnimationFrame(tick);
  }

  // ---------- boot ----------
  function onResize() {
    const wasFit = Math.abs(view.k - fitK) < 1e-3;
    computeFit();
    if (wasFit) view.k = fitK;
    lastK = null; // fitK changed: zoom-relative styles must be recomputed
    seedStars();
    apply(true);
  }
  // `resize` already fires at most once a frame
  addEventListener('resize', onResize);
  computeFit();
  view.k = fitK;
  seedStars();
  apply(true);
  if (perf) perfStart(); // after onResize is listened to: its resize listener reads the new `pad` and `padH`
  idleTimer = setTimeout(checkIdle, IDLE_MS);
  if (motion) {
    view$.classList.add('anim', 'intro');
    setTimeout(() => view$.classList.remove('intro'), 2600);
  }

  // a territory link shows the whole territory and pins its card at a point inside it
  function focusTerr(g) {
    const xs = g._t.points.map(p => p[0]), ys = g._t.points.map(p => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    // the middle of the bounding box can fall outside a concave territory: take the nearest point inside
    const fill = g.querySelector('.terr-hit');
    const inside = (x, y) => { try { return fill.isPointInFill(new DOMPoint(x, y)); } catch (e) { return true; } };
    let at = { x: cx, y: cy };
    if (!inside(cx, cy)) {
      let best = Infinity;
      const step = Math.max(2, Math.min(x1 - x0, y1 - y0) / 40);
      for (let x = x0; x <= x1; x += step) for (let y = y0; y <= y1; y += step) {
        const d = (x - cx) ** 2 + (y - cy) ** 2;
        if (d < best && inside(x, y)) { best = d; at = { x, y }; }
      }
    }
    const k = Math.max(fitK, Math.min(rect.width / (x1 - x0 + 1), rect.height / (y1 - y0 + 1)) * 0.8);
    unpin();
    if (location.hash !== '#' + g._t.id) clearHash(); // as in focusNode
    flyTo(cx, cy, k, 800, () => pinTerr(g, at));
  }

  const idFromHash = () => {
    let raw = (location.hash || '').slice(1);
    // a malformed escape throws: keep the raw text, which names no id
    try { raw = decodeURIComponent(raw); } catch (e) { /* keep the raw text */ }
    return raw.toLowerCase();
  };
  // returns whether the id opened a card
  function openFromHash(id) {
    if (NODE.has(id)) focusNode(NODE.get(id));
    // with «границы» off a territory link is ignored
    else if (TERR.has(id) && !view$.classList.contains('no-territories')) focusTerr(TERR.get(id));
    else return false;
    return true;
  }
  const fromHash = idFromHash();
  // open the link unless the address changed meanwhile; a link naming nothing is removed from the address
  if (fromHash) setTimeout(() => { if (idFromHash() === fromHash && !openFromHash(fromHash)) clearHash(); }, motion ? 600 : 0);
  // a hash naming nothing closes the card (deselect's replaceState fires no hashchange)
  addEventListener('hashchange', () => { if (!openFromHash(idFromHash())) deselect(); });
})();
