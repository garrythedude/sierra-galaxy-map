/* Galactic map of SierraBay12 — vector, interactive. No dependencies. */
(() => {
  'use strict';

  const D = window.MAP_DATA;
  const NS = 'http://www.w3.org/2000/svg';
  const W = D.size[0], H = D.size[1];
  const svg = document.getElementById('map');
  const tip = document.getElementById('tip');
  const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const FAC = Object.fromEntries(D.factions.map(f => [f.id, f]));
  const NODE = new Map(D.nodes.map(n => [n.id, n]));

  const TYPE_RU = {
    populated: 'заселённая', empty: 'пустая', known: 'известная', dead: 'мёртвая',
    capital: 'столица', blackhole: 'чёрная дыра', gestalt: 'гештальт', 'unknown-capital': 'столица (местоположение неизвестно)',
  };
  const MULT_RU = { 2: 'двойная', 3: 'тройная' };
  const TYPE_COLOR = {
    populated: '#c040ff', empty: '#54ff65', known: '#ffffff', dead: '#ff6a00',
    capital: '#c040ff', blackhole: '#ff3b3b', gestalt: '#ff2a2a', 'unknown-capital': '#c3c3c3',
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
  const polyD = pts => 'M' + pts.map(p => (p[0] + 0.5) + ' ' + (p[1] + 0.5)).join('L') + 'Z';

  // ---------- static layers ----------
  const defs = el('defs', null, svg);
  function radial(id, stops) {
    const g = el('radialGradient', { id }, defs);
    stops.forEach(([o, c, a]) => el('stop', { offset: o, 'stop-color': c, 'stop-opacity': a }, g));
  }
  radial('g-sun', [[0, '#ffb020', 0.55], [0.7, '#ff8a00', 0.35], [1, '#ff6a00', 0]]);
  radial('g-neb-red', [[0, '#ff1030', 0.16], [1, '#ff1030', 0]]);
  radial('g-neb-org', [[0, '#ff7a00', 0.11], [1, '#ff7a00', 0]]);
  radial('g-neb-teal', [[0, '#2aa3c9', 0.10], [1, '#2aa3c9', 0]]);
  radial('g-neb-yel', [[0, '#d4d000', 0.07], [1, '#d4d000', 0]]);
  radial('g-neb-pur', [[0, '#7a3cff', 0.10], [1, '#7a3cff', 0]]);
  radial('g-dion', [[0, '#6fbf5a', 0.45], [1, '#6fbf5a', 0]]);

  const world = el('g', { id: 'world' }, svg);
  el('rect', { x: 0, y: 0, width: W, height: H, fill: '#06070c', stroke: '#1b2233', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke' }, world);

  // nebulae
  const neb = el('g', { class: 'emblem nebulae' }, world);
  [[790, 640, 260, 'g-neb-red'], [600, 600, 330, 'g-neb-org'], [220, 560, 230, 'g-neb-teal'], [1000, 230, 300, 'g-neb-yel'],
   [910, 470, 120, 'g-neb-pur'], [430, 800, 120, 'g-neb-org']]
    .forEach(([cx, cy, r, f]) => el('circle', { cx, cy, r, fill: `url(#${f})` }, neb));

  // grid
  let minor = '', major = '';
  for (let v = 10; v < W; v += 10) {
    if (v % 100 === 0) { if (v !== 600) major += `M${v} 0V${H}M0 ${v}H${W}`; }
    else minor += `M${v} 0V${H}M0 ${v}H${W}`;
  }
  el('path', { class: 'grid-minor', d: minor }, world);
  el('path', { class: 'grid-major', d: major }, world);
  el('path', { class: 'axis', d: `M600 0V${H}M0 600H${W}` }, world);

  // distance rings + scale
  const rings = el('g', null, world);
  [100, 300, 500].forEach(r => el('circle', { class: 'ring', cx: 600, cy: 600, r }, rings));
  el('path', { class: 'ring', d: 'M600 600H1100', style: 'opacity:.75' }, rings);
  const ringLabels = []; // drawn later, above borders
  [[622, 'start', '1 ps'], [694, 'end', '10 ly'], [904, 'start', '10 ps'], [1095, 'end', '50 ly']].forEach(([x, a, t]) => ringLabels.push([x, a, t]));
  [[6, 22, 'α', 'start'], [1194, 22, 'β', 'end'], [6, 1194, 'γ', 'start'], [1194, 1194, 'δ', 'end']].forEach(([x, y, t, a]) => {
    const tx = el('text', { class: 'corner', x, y, 'text-anchor': a }, world); tx.textContent = t;
  });

  // territories
  const terrLayer = el('g', { id: 'territories' }, world);
  const terrEls = [];
  D.territories.forEach(t => {
    const color = facColor(t.faction);
    const g = el('g', {
      class: 'terr' + (t.dashed ? ' dashed' : '') + (t.zone ? ' zone' : ''),
      'data-f': t.faction, 'data-tid': t.id,
    }, terrLayer);
    const url = wikiUrl(t.wiki);
    const holder = url ? el('a', { href: url, target: '_blank', rel: 'noopener', class: 'terr-link', 'aria-label': t.name }, g) : g;
    const d = polyD(t.points);
    el('path', { class: 'terr-fill', d, fill: color }, holder);
    el('path', { class: 'terr-line', d, stroke: color }, holder);
    el('path', { class: 'terr-gap', d }, holder);
    g._t = t; g._url = url;
    terrEls.push(g);
  });

  // emblems (decoration)
  const emb = el('g', { class: 'emblem' }, world);
  // Faction flags: each one is clipped to its faction's territory so it never crosses a border,
  // and the whole layer shrinks a little and fades out as the map is zoomed in (see apply()).
  const flagLayer = el('g', { class: 'emblem flags' }, world);
  const clipOf = {};
  D.territories.forEach(t => {
    if (t.zone || t.faction === 'independent') return;
    if (!clipOf[t.faction]) clipOf[t.faction] = el('clipPath', { id: 'clip-' + t.faction }, defs);
    el('path', { d: polyD(t.points) }, clipOf[t.faction]);
  });
  function flag(fid, attrs) {
    const outer = el('g', { class: 'flag-wrap', 'data-f': fid, 'clip-path': clipOf[fid] ? `url(#clip-${fid})` : null }, flagLayer);
    return el('g', Object.assign({ class: 'flag' }, attrs || {}), outer);
  }
  (function drawEmblems() {
    // SCG: gold sun disk inside a white laurel wreath (the SCG flag)
    const scg = flag('scg');
    el('circle', { cx: 600, cy: 600, r: 56, fill: 'url(#g-sun)' }, scg);
    el('circle', { cx: 600, cy: 600, r: 42, fill: '#ffc000', opacity: 0.2 }, scg);
    el('path', { d: laurel(600, 600, 62), fill: '#e8eef8', opacity: 0.3 }, scg);
    el('circle', { cx: 600, cy: 666, r: 2.4, fill: '#e8eef8', opacity: 0.3 }, scg);
    // GCC: red diamond split in four, black 8-point star cut out of the middle (the GCC flag)
    const gcc = flag('gcc', { opacity: 0.4 });
    const m = el('mask', { id: 'm-gcc', maskUnits: 'userSpaceOnUse', x: 700, y: 530, width: 170, height: 180 }, defs);
    el('rect', { x: 700, y: 530, width: 170, height: 180, fill: '#fff' }, m);
    el('path', { d: star(785, 620, 8, 30, 13, -90), fill: '#000', stroke: '#000', 'stroke-width': 5, 'stroke-linejoin': 'round' }, m);
    el('path', { d: gccDiamond(785, 620, 58, 3.5), fill: '#ff1040', mask: 'url(#m-gcc)' }, gcc);
    // PU: isometric cube of three faces (teal top, blue left, rust right) with a pale hexagonal core
    const cube = el('g', { opacity: 0.5, stroke: '#06070c', 'stroke-width': 2.5, 'stroke-linejoin': 'round' }, flag('pu'));
    const hex = (cx, cy, r) => [0, 1, 2, 3, 4, 5].map(i => {
      const a = (i * 60 - 90) * Math.PI / 180;
      return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    });
    const pd = pts => 'M' + pts.map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('L') + 'Z';
    const [cT, cUR, cLR, cB, cLL, cUL] = hex(568, 262, 38), cC = [568, 262];
    el('path', { d: pd([cT, cUR, cC, cUL]), fill: '#2f8a8c' }, cube);
    el('path', { d: pd([cUL, cC, cB, cLL]), fill: '#34509a' }, cube);
    el('path', { d: pd([cUR, cLR, cB, cC]), fill: '#b4563a' }, cube);
    el('path', { d: pd(hex(568, 262, 15)), fill: '#cfc8ec', 'stroke-width': 3.5 }, cube);
    // Frontier Alliance: blue sector + 8-point star
    const fa = flag('alliance');
    el('path', { d: arcSector(210, 524, 92, 200, 395), fill: '#56b6e6', opacity: 0.32 }, fa);
    el('path', { d: star8(210, 525, [138, 60], [0, 45]), fill: '#9b8b8b', opacity: 0.6 }, fa);
    // Skrell: serif "U" (heavy left stroke, hairline right) wrapped by a tilted green orbit ring;
    // the ring's far half is drawn behind the letter, its near half in front
    const sk = flag('skrell');
    const ring = { fill: 'none', stroke: '#6a9a2a', 'stroke-width': 4.5, opacity: 0.22 };
    el('path', Object.assign({ d: 'M926.7 213.7A74 20 8 0 1 1073.3 234.3' }, ring), sk);
    const letter = el('g', { fill: '#3fc2c8', opacity: 0.3 }, sk);
    el('path', { d: 'M964 154V232C964 263 980 284 1000 284C1020 284 1035 264 1035 236V154H1030.5V236C1030.5 261 1016 276.5 1000 276.5C984 276.5 972 260 972 232V154Z' }, letter);
    el('path', { d: 'M958 152H978L975 157H961Z' }, letter);
    el('path', { d: 'M1022.5 152H1041.5L1038.5 157H1025.5Z' }, letter);
    el('path', Object.assign({ d: 'M926.7 213.7A74 20 8 0 0 1073.3 234.3' }, ring), sk);
    // Dionaea, after Baymap.png and kept as faint as there: a walking-plant figure. Two thin tendrils rise
    // from a head folded from two leaves, with a bright slit between them; the body flares out to the right
    // like a leaf blade, and a grey cloth falls in folds down its left side into a shallow bowl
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
    // Vox
    el('path', { d: 'M412 810H448L414 844H450', fill: 'none', stroke: '#ff7a1a', 'stroke-width': 6, opacity: 0.25 }, flag('vox'));

    const deco = (x, y, txt, color, size, extra) => {
      const t = el('text', Object.assign({ x, y, fill: color, 'font-size': size, 'text-anchor': 'middle', class: 'deco-fixed' }, extra || {}), emb);
      t.textContent = txt;
      return t;
    };
    deco(940, 24, 'Born into darkness to wander amongst the dark void between the light of stars without end', '#7fae6a', 7.2,
      { textLength: 474, lengthAdjust: 'spacingAndGlyphs', 'letter-spacing': '.04em' });
    deco(534, 28, 'FORBIDDEN', '#a3262f', 13, { 'font-weight': 700 });
    deco(534, 44, 'AREA', '#a3262f', 13, { 'font-weight': 700 });
    deco(534, 62, '!', '#a3262f', 15, { 'font-weight': 700 });
  })();

  function arcSector(cx, cy, r, a0, a1) {
    const p = a => [cx + r * Math.cos(a * Math.PI / 180), cy + r * Math.sin(a * Math.PI / 180)];
    const [x0, y0] = p(a0), [x1, y1] = p(a1);
    return `M${cx} ${cy}L${x0.toFixed(1)} ${y0.toFixed(1)}A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}Z`;
  }
  function star8(cx, cy, [long, short], [rot0, rot1]) {
    const pts = [];
    for (let i = 0; i < 16; i++) {
      const a = (i * 22.5 - 90) * Math.PI / 180;
      const r = i % 2 ? 9 : (i % 4 === 0 ? long : short);
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    return 'M' + pts.map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('L') + 'Z';
  }
  function f1(v) { return v.toFixed(1); }
  function star(cx, cy, n, R, r, rot) {
    const pts = [];
    for (let i = 0; i < 2 * n; i++) {
      const a = (rot + i * 180 / n) * Math.PI / 180, rr = i % 2 ? r : R;
      pts.push(f1(cx + rr * Math.cos(a)) + ' ' + f1(cy + rr * Math.sin(a)));
    }
    return 'M' + pts.join('L') + 'Z';
  }
  // diamond of half-diagonal R split into four smaller diamonds separated by `gap`
  function gccDiamond(cx, cy, R, gap) {
    const s = R * Math.SQRT2 / 2, g = gap / 2;
    const P = (u, v) => f1(cx + (u - v) / Math.SQRT2) + ' ' + f1(cy + (u + v) / Math.SQRT2);
    let d = '';
    [[g, s], [-s, -g]].forEach(([u0, u1]) => [[g, s], [-s, -g]].forEach(([v0, v1]) => {
      d += `M${P(u0, v0)}L${P(u1, v0)}L${P(u1, v1)}L${P(u0, v1)}Z`;
    }));
    return d;
  }
  // two laurel branches rising from the bottom of a circle of radius R, open at the top
  function laurel(cx, cy, R) {
    const n = 12, a0 = 84, a1 = -56;
    let d = '';
    const leaf = (bx, by, ax, ay, L) => {
      const px = -ay, py = ax, w = L * 0.5, mx = bx + ax * L / 2, my = by + ay * L / 2;
      return `M${f1(bx)} ${f1(by)}Q${f1(mx + px * w)} ${f1(my + py * w)} ${f1(bx + ax * L)} ${f1(by + ay * L)}` +
        `Q${f1(mx - px * w)} ${f1(my - py * w)} ${f1(bx)} ${f1(by)}Z`;
    };
    [1, -1].forEach(side => {
      const X = x => cx + side * (x - cx); // mirror for the left branch
      const at = (deg, out, L) => {
        const a = deg * Math.PI / 180;
        const bx = cx + R * Math.cos(a), by = cy + R * Math.sin(a);
        const tx = Math.sin(a), ty = -Math.cos(a); // growth direction (towards the top)
        const nx = Math.cos(a), ny = Math.sin(a); // outward normal
        const k = out * 0.5;
        let ax = tx + nx * k, ay = ty + ny * k;
        const l = Math.hypot(ax, ay); ax /= l; ay /= l;
        const bx2 = X(bx), ax2 = side * ax;
        d += leaf(bx2, by, ax2, ay, L);
      };
      for (let i = 0; i < n; i++) {
        const t = i / (n - 1), L = R * 0.27 * (1 - 0.3 * t);
        const deg = a0 + (a1 - a0) * t;
        at(deg, 1, L);
        at(deg - (a0 - a1) / (n - 1) / 2, -1, L * 0.92);
      }
      at(a1 - 6, 0, R * 0.2);
    });
    return d;
  }

  // gateways
  const gwLayer = el('g', { class: 'gw-g' }, world);
  D.gateways.forEach(g => {
    const a = NODE.get(g.a), b = NODE.get(g.b);
    el('line', { class: 'gw gw-' + g.kind, x1: a.x + 0.5, y1: a.y + 0.5, x2: b.x + 0.5, y2: b.y + 0.5 }, gwLayer);
  });
  (D.stubs || []).forEach(s => {
    const a = NODE.get(s.a);
    el('line', { class: 'gw gw-stub gw-' + s.kind, x1: a.x + 0.5, y1: a.y + 0.5, x2: s.to[0], y2: s.to[1] }, gwLayer);
    if (s.note) {
      // the far end is lost in interference: a few marks around it, shown only up close (see .near),
      // fade in and out slowly and out of step with each other
      const noise = el('g', { class: 'gw-noise' }, gwLayer);
      [[4, -5, 11, 0], [13, 4, 14, 4.5], [5, 14, 17, 9]].forEach(([dx, dy, dur, delay]) => {
        const t = el('text', {
          class: 'gw-note', x: s.to[0] + dx, y: s.to[1] + dy,
          style: `animation-duration:${dur}s;animation-delay:-${delay}s`,
        }, noise);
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
  const toMeasure = [];

  function plus(parent, x, y, color) {
    el('path', { d: `M${x - 2.6} ${y}H${x + 2.6}M${x} ${y - 2.6}V${y + 2.6}`, stroke: color, 'stroke-width': 1.7, 'stroke-linecap': 'square' }, parent);
  }
  function marker(parent, n) {
    const color = TYPE_COLOR[n.type] || '#fff';
    const mk = el('g', { class: 'mk', style: `color:${color}` }, parent);
    if (n.type === 'capital') {
      el('circle', { class: 'pulse', r: 5, stroke: color, style: `animation-delay:${(Math.random() * 3).toFixed(2)}s` }, mk);
      const sp = el('g', { class: 'spin' }, mk);
      let d = '';
      for (let i = 0; i < 8; i++) {
        const a = i * Math.PI / 4, r1 = 2.6, r2 = i % 2 ? 5.4 : 7.2;
        d += `M${(r1 * Math.cos(a)).toFixed(2)} ${(r1 * Math.sin(a)).toFixed(2)}L${(r2 * Math.cos(a)).toFixed(2)} ${(r2 * Math.sin(a)).toFixed(2)}`;
      }
      el('path', { d, stroke: color, 'stroke-width': 1.8, 'stroke-linecap': 'round' }, sp);
      el('circle', { r: 2.6, fill: color }, mk);
    } else if (n.type === 'blackhole') {
      // seen from just above the disk, as in the well-known renders: the far side of the accretion disk is
      // bent by lensing into an arch over the shadow that flows into the disk's ends, a fainter arc hugs the
      // shadow from below, and the near side of the disk cuts across the lower half of the shadow
      el('circle', { r: 10, fill: color, opacity: 0.1 }, mk);
      // lensed arch and disk are filled crescents that taper to points at the disk's ends
      el('path', { d: 'M-15 0.8C-11 0.4 -9.2 -0.5 -8.9 -3C-8.4 -6.8 -5 -8.9 0 -8.9C5 -8.9 8.4 -6.8 8.9 -3C9.2 -0.5 11 0.4 15 0.8C11 0.7 8.6 0.3 7.7 -2.4C6.9 -5.4 4.4 -7.3 0 -7.3C-4.4 -7.3 -6.9 -5.4 -7.7 -2.4C-8.6 0.3 -11 0.7 -15 0.8Z', fill: color }, mk);
      el('path', { d: 'M-15 0.8C-7 -1.4 7 -1.4 15 0.8C7 -0.6 -7 -0.6 -15 0.8Z', fill: color, opacity: 0.5 }, mk);
      el('circle', { r: 5.6, fill: '#000' }, mk);
      el('circle', { r: 6.3, fill: 'none', stroke: color, 'stroke-width': 0.8, opacity: 0.85 }, mk); // photon ring
      el('path', { d: 'M-5.6 4.6A7.3 7.3 0 0 0 5.6 4.6', fill: 'none', stroke: color, 'stroke-width': 0.9, opacity: 0.6 }, mk);
      el('path', { d: 'M-15 0.8C-7 4.6 7 4.6 15 0.8C7 2.6 -7 2.6 -15 0.8Z', fill: color }, mk);
      el('path', { class: 'swirl', d: 'M-11 2.1C-5 3.8 5 3.8 11 2.1', fill: 'none', stroke: '#ffd6c4', 'stroke-width': 0.7, 'stroke-dasharray': '1.5 3', opacity: 0.8 }, mk);
    } else if (n.type === 'gestalt') {
      el('path', { class: 'throb', d: 'M0 -5L5 0L0 5L-5 0Z', fill: color }, mk);
      el('path', { d: 'M0 -7.5L7.5 0L0 7.5L-7.5 0Z', fill: 'none', stroke: color, 'stroke-width': 1 }, mk);
    } else if (n.type === 'unknown-capital') {
      el('circle', { class: 'spin', r: 7, fill: 'none', stroke: color, 'stroke-width': 1.2, 'stroke-dasharray': '2 2.5' }, mk);
      const q = el('text', { 'text-anchor': 'middle', y: 3.5, fill: color, 'font-size': 10, 'font-weight': 700 }, mk);
      q.textContent = '?';
    } else {
      const pos = n.mult === 3 ? [[-2.9, 1.8], [2.9, 1.8], [0, -2.6]] : n.mult === 2 ? [[-2.9, 0], [2.9, 0]] : [[0, 0]];
      const tw = el('g', { class: 'twinkle', style: `animation-delay:${(Math.random() * 4).toFixed(2)}s` }, mk);
      pos.forEach(([x, y]) => plus(tw, x, y, color));
    }
    el('circle', { class: 'ring-hover', r: n.kind === 'system' ? 7.5 : 10 }, parent);
  }
  function label(parent, n) {
    const color = n.faction === 'independent' ? '#ffffff' : facColor(n.faction);
    const lb = el('g', { class: 'lb' }, parent);
    const below = n.label === 'b';
    const big = n.kind !== 'system';
    const off = big ? 10 : 6;
    const tY = below ? off + 10 : -off - 4;
    const lY = below ? off : -off - 1.5;
    const t = el('text', { class: 'lbl', x: 0, y: tY, 'text-anchor': 'middle', fill: color, 'font-size': big ? 11 : 10, 'font-weight': big ? 700 : 400 }, lb);
    t.textContent = n.name;
    const ul = el('path', { class: 'uline', stroke: color, opacity: 0.85 }, lb);
    toMeasure.push([t, ul, lY, below]);
    if (n.aff || n.id === 'aneech' || n.id === 'parslevist') {
      const aff = n.id === 'aneech' ? ['UNKNOWN', 'HOLY SIRISAIAN', 'EMPIRE'] : n.id === 'parslevist' ? ['VOX OCCUPIED'] : [n.aff];
      aff.forEach((s, i) => {
        const a = el('text', { class: 'lbl aff', x: 0, y: off + 11 + i * 11, 'text-anchor': 'middle', fill: n.id === 'parslevist' ? '#ff7a1a' : color, 'font-size': 9.5 }, lb);
        a.textContent = s;
      });
    }
  }
  function rankOf(n) {
    if (n.kind !== 'system') return 0;
    return n.desc ? 1 : 2;
  }

  sorted.forEach(n => {
    const url = wikiUrl(n.wiki);
    const a = el('a', {
      class: `node rank-${rankOf(n)} k-${n.kind}`,
      'data-id': n.id, 'data-f': n.faction, tabindex: 0,
      'aria-label': n.name + (n.ru ? ' (' + n.ru + ')' : ''),
    }, nodeLayer);
    if (url) { a.setAttribute('href', url); a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener'); }
    const g = el('g', { transform: `translate(${n.x + 0.5} ${n.y + 0.5})` }, a);
    const s = el('g', { class: 's' }, g);
    el('circle', { class: 'hit', r: n.kind === 'system' ? 9 : 12 }, s);
    marker(s, n);
    if (!n.nolabel) label(s, n);
    a._n = n; a._url = url;
    nodeEls.set(n.id, a);
  });

  // underline widths need real text metrics
  function measureLabels() {
    toMeasure.forEach(([t, ul, y, below]) => {
      let w = 30;
      try { w = t.getComputedTextLength(); } catch (e) { /* not rendered */ }
      const half = w / 2 + 1.5;
      const tick = below ? `M0 ${y}V${y - 3}` : `M0 ${y}V${y + 3}`;
      ul.setAttribute('d', `M${-half.toFixed(1)} ${y}H${half.toFixed(1)}${tick}`);
    });
  }

  // ---------- view (pan / zoom via viewBox) ----------
  const view = { x: W / 2, y: H / 2, k: 1 };
  let fitK = 1;
  let rect = svg.getBoundingClientRect();

  function computeFit() {
    rect = svg.getBoundingClientRect();
    fitK = Math.min(rect.width / W, rect.height / H) * 0.97;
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
  function apply() {
    clampView();
    const vw = rect.width / view.k, vh = rect.height / view.k;
    svg.setAttribute('viewBox', `${(view.x - vw / 2).toFixed(2)} ${(view.y - vh / 2).toFixed(2)} ${vw.toFixed(2)} ${vh.toFixed(2)}`);
    stars.dirty = true;
    if (pinned || hovered) positionTipAtNode(pinned || hovered);
    const k = view.k;
    if (k === lastK) return; // pure pan: nothing zoom-dependent to update
    lastK = k;
    const ls = clamp(0.5 + 0.42 * k, 0.78, 1.2);
    setVar(svg, '--inv', (1 / k).toFixed(5));
    setVar(svg, '--fs', (clamp(9 * k, 8, 12) / k).toFixed(3) + 'px');
    setVar(document.documentElement, '--ls', ls.toFixed(3));
    // flags: full size at overview, then shrink slightly and dissolve while zooming in
    const rel = k / fitK;
    const fo = clamp(1 - (rel - 1.4) / 2.2, 0, 1);
    // distance rings and their scale labels are overview furniture too: they dissolve on the same curve,
    // otherwise the 10 ly ring lingers around Sol like a leftover of the SCG flag
    [flagLayer, rings, scaleLayer].forEach(g => {
      setVar(g, 'opacity', fo.toFixed(3));
      setVar(g, 'visibility', fo > 0 ? 'visible' : 'hidden');
    });
    const near = rel > 2.2;
    if (svg.classList.contains('near') !== near) svg.classList.toggle('near', near); // close-up only details
    setVar(svg, '--flag-s', clamp(1 - (rel - 1) * 0.1, 0.75, 1).toFixed(3));
    const detail = k < 0.5 ? 0 : k < 0.78 ? 1 : 2;
    if (detail !== lastDetail) { svg.dataset.detail = detail; lastDetail = detail; }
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
  function zoomAt(sx, sy, factor) {
    const p = screenToMap(sx, sy);
    const nk = clamp(view.k * factor, fitK * 0.8, 12);
    view.x = p.x - (sx - rect.left - rect.width / 2) / nk;
    view.y = p.y - (sy - rect.top - rect.height / 2) / nk;
    view.k = nk;
    clampView();
    scheduleApply();
  }

  let anim = null;
  function flyTo(x, y, k, ms = 750, done) {
    cancelAnimationFrame(anim);
    const s = { x: view.x, y: view.y, k: view.k };
    if (!motion) { Object.assign(view, { x, y, k }); apply(); done && done(); return; }
    const t0 = performance.now();
    const ease = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    const step = now => {
      const t = Math.min(1, (now - t0) / ms), e = ease(t);
      view.x = s.x + (x - s.x) * e;
      view.y = s.y + (y - s.y) * e;
      view.k = Math.exp(Math.log(s.k) + (Math.log(k) - Math.log(s.k)) * e);
      apply();
      if (t < 1) anim = requestAnimationFrame(step); else done && done();
    };
    anim = requestAnimationFrame(step);
  }
  const resetView = () => flyTo(W / 2, H / 2, fitK);

  // wheel
  svg.addEventListener('wheel', e => {
    e.preventDefault();
    cancelAnimationFrame(anim);
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    zoomAt(e.clientX, e.clientY, Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0016)));
  }, { passive: false });

  // drag + pinch
  const ptrs = new Map();
  let drag = null, moved = false, pinch = null;
  svg.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    cancelAnimationFrame(anim);
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size === 1) {
      drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, id: e.pointerId };
      moved = false;
    } else if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), k: view.k, mid: screenToMap((a.x + b.x) / 2, (a.y + b.y) / 2) };
      moved = true;
      drag = null;
    }
  });
  svg.addEventListener('pointermove', e => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && ptrs.size >= 2) {
      const [a, b] = [...ptrs.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const nk = clamp(pinch.k * d / pinch.d, fitK * 0.8, 12);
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
      svg.classList.add('dragging');
      try { svg.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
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
    ptrs.delete(e.pointerId);
    if (ptrs.size < 2) pinch = null;
    if (ptrs.size === 0) { drag = null; svg.classList.remove('dragging'); }
  };
  svg.addEventListener('pointerup', endPtr);
  svg.addEventListener('pointercancel', endPtr);
  // a drag must not open a link
  svg.addEventListener('click', e => { if (moved) { e.preventDefault(); e.stopPropagation(); moved = false; } }, true);
  svg.addEventListener('dblclick', e => {
    if (e.target.closest('.node') || e.target.closest('.terr')) return;
    e.preventDefault();
    zoomAt(e.clientX, e.clientY, 2);
  });

  document.getElementById('zoom-in').onclick = () => flyTo(view.x, view.y, view.k * 1.6, 300);
  document.getElementById('zoom-out').onclick = () => flyTo(view.x, view.y, view.k / 1.6, 300);
  document.getElementById('zoom-reset').onclick = () => { unpin(); resetView(); };

  // ---------- tooltip ----------
  let pinned = null; // node element whose tip is pinned (touch / search)
  let hovered = null;

  function fillTip(kind, obj, url) {
    tip.textContent = '';
    const f = FAC[obj.faction] || FAC.independent;
    tip.style.setProperty('--tc', kind === 'node' && obj.faction === 'independent' ? '#cfd6e4' : f.color);
    const head = h('div', 't-name', kind === 'node' ? obj.name : obj.name, tip);
    if (kind === 'node' && obj.ru && obj.ru.toLowerCase() !== obj.name.toLowerCase()) h('span', 't-ru', obj.ru, head);
    const meta = h('div', 't-meta', null, tip);
    if (kind === 'node') {
      h('span', 't-tag t-fac', f.id === 'independent' ? 'Независимая' : f.name, meta);
      let ty = TYPE_RU[obj.type] || obj.type;
      if (MULT_RU[obj.mult]) ty += ' · ' + MULT_RU[obj.mult];
      h('span', 't-tag', ty, meta);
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
    if (desc) h('p', 't-desc', desc, tip);
    const foot = h('div', 't-foot', null, tip);
    if (url) {
      foot.append('Клик — ');
      h('b', null, 'открыть в вики ↗', foot);
      const src = h('div', null, wikiTitle(kind === 'node' ? obj.wiki : obj.wiki), foot);
      src.style.opacity = '.75';
    } else {
      foot.textContent = 'Отдельной статьи в вики пока нет';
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

  function placeTip(x, y) {
    tipAt.x = x; tipAt.y = y;
    if (!tipOn) return;
    const pad = 14;
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let left = x + pad, top = y + pad, ox = 'left', oy = 'top';
    if (left + tw > innerWidth - 8) { left = x - tw - pad; ox = 'right'; }
    if (top + th > innerHeight - 8) { top = y - th - pad; oy = 'bottom'; }
    tip.style.translate = `${Math.round(Math.max(8, left))}px ${Math.round(Math.max(8, top))}px`;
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
    clearHighlight();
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
  function unpin() {
    if (pinned) pinned.classList.remove('active');
    pinned = null;
    tip.classList.remove('pinned');
    closeTip();
  }
  function highlight(fid) {
    terrEls.forEach(t => t.classList.toggle('hl', t.dataset.f === fid));
  }
  function clearHighlight() { terrEls.forEach(t => t.classList.remove('hl')); }

  function positionTipAtNode(a) {
    const n = a._n;
    const p = mapToScreen(n.x, n.y);
    placeTip(p.x + 6, p.y + 6);
  }
  function showTipAtNode(a, immediate) {
    const p = mapToScreen(a._n.x, a._n.y);
    showTip(p.x + 6, p.y + 6, immediate);
  }
  function pinNode(a) {
    if (pinned && pinned !== a) pinned.classList.remove('active');
    pinned = a;
    a.classList.add('active');
    const foot = fillTip('node', a._n, a._url);
    if (a._url) {
      const btn = h('a', 't-open', 'Открыть в вики ↗', foot);
      btn.href = a._url; btn.target = '_blank'; btn.rel = 'noopener';
    }
    tip.classList.add('pinned');
    highlight(a._n.faction);
    showTipAtNode(a, true);
  }

  const isTouch = e => e.pointerType === 'touch' || e.pointerType === 'pen';
  let lastPointerType = 'mouse';
  svg.addEventListener('pointerdown', e => { lastPointerType = e.pointerType; }, true);

  nodeLayer.addEventListener('pointerover', e => {
    const a = e.target.closest('.node');
    if (!a || drag && moved || isTouch(e)) return;
    hovered = a;
    if (pinned && pinned !== a) unpin();
    fillTip('node', a._n, a._url);
    highlight(a._n.faction);
    showTipAtNode(a); // anchored to the system, not to the cursor: it stays put while reading
  });
  nodeLayer.addEventListener('pointerout', e => {
    const a = e.target.closest('.node');
    if (a && !a.contains(e.relatedTarget)) { hovered = null; hideTip(); }
  });
  nodeLayer.addEventListener('click', e => {
    const a = e.target.closest('.node');
    if (!a) return;
    if (e.detail > 1) { e.preventDefault(); return; } // no second tab on double click
    selectHash(a._n.id);
    if (lastPointerType !== 'mouse') {
      // touch: first tap shows the card, second tap on the same node follows the link
      if (pinned !== a) { e.preventDefault(); pinNode(a); }
      return;
    }
    if (!a._url) e.preventDefault();
  });
  nodeLayer.addEventListener('focusin', e => {
    const a = e.target.closest('.node');
    if (a && a.matches(':focus-visible')) pinNode(a);
  });

  terrLayer.addEventListener('pointerover', e => {
    const g = e.target.closest('.terr');
    if (!g || moved || isTouch(e)) return;
    if (pinned) return;
    fillTip('terr', g._t, g._url);
    highlight(g._t.faction);
    showTip(e.clientX, e.clientY);
  });
  terrLayer.addEventListener('pointermove', e => {
    if (!pinned && !isTouch(e) && !hovered) placeTip(e.clientX, e.clientY);
  });
  terrLayer.addEventListener('pointerout', e => {
    const g = e.target.closest('.terr');
    if (g && !g.contains(e.relatedTarget)) hideTip();
  });
  let pinnedTerr = null;
  terrLayer.addEventListener('click', e => {
    const g = e.target.closest('.terr');
    if (!g) return;
    if (e.detail > 1) { e.preventDefault(); return; }
    if (lastPointerType !== 'mouse') {
      if (pinnedTerr !== g) {
        e.preventDefault();
        unpin();
        pinnedTerr = g;
        const foot = fillTip('terr', g._t, g._url);
        if (g._url) { const b = h('a', 't-open', 'Открыть в вики ↗', foot); b.href = g._url; b.target = '_blank'; b.rel = 'noopener'; }
        tip.classList.add('pinned');
        showTip(e.clientX, e.clientY, true);
        highlight(g._t.faction);
        return;
      }
      pinnedTerr = null;
    }
    if (!g._url) e.preventDefault();
  });
  // tap on empty space closes cards
  svg.addEventListener('click', e => {
    if (!e.target.closest('.node') && !e.target.closest('.terr')) { pinnedTerr = null; unpin(); }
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
    b.onclick = () => setFocus(svg.dataset.focus === f.id ? null : f.id);
    b._fid = f.id;
  });
  function setFocus(fid) {
    if (fid) svg.dataset.focus = fid; else delete svg.dataset.focus;
    terrEls.forEach(t => t.classList.toggle('focus', t.dataset.f === fid));
    svg.querySelectorAll('.flag-wrap').forEach(g => g.classList.toggle('focus', g.dataset.f === fid));
    nodeEls.forEach(a => a.classList.toggle('focus', a.dataset.f === fid));
    lgF.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b._fid === fid)));
  }
  const lgT = document.getElementById('lg-types');
  [['populated', 1, 'заселённая'], ['empty', 1, 'пустая'], ['known', 1, 'известная'], ['dead', 1, 'мёртвая'],
   ['known', 2, 'двойная'], ['known', 3, 'тройная'], ['capital', 1, 'столица'], ['gestalt', 1, 'гештальт'], ['blackhole', 1, 'чёрная дыра']]
    .forEach(([type, mult, text]) => {
      const li = h('li', null, null, lgT);
      const s = el('svg', { viewBox: '-9 -7 18 14' }, li);
      marker(s, { type, mult, kind: type === 'capital' || type === 'gestalt' || type === 'blackhole' ? 'special' : 'system' });
      li.append(text);
    });
  document.querySelectorAll('.toggles input').forEach(inp => {
    inp.addEventListener('change', () => svg.classList.toggle('no-' + inp.dataset.layer, !inp.checked));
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
  D.nodes.slice().sort((a, b) => a.name.localeCompare(b.name)).forEach(n => {
    const o = document.createElement('option');
    o.value = n.ru && norm(n.ru) !== norm(n.name) ? `${n.name} — ${n.ru}` : n.name;
    dl.appendChild(o);
  });
  function findNode(q) {
    const s = norm(q.split(' — ')[0]);
    const s2 = norm(q);
    if (!s) return null;
    let best = null;
    for (const n of D.nodes) {
      const keys = [norm(n.name), norm(n.ru), n.id.replace(/-/g, '')];
      if (keys.includes(s) || keys.includes(s2)) return n;
      if (!best && keys.some(k => k && (k.startsWith(s) || k.includes(s)))) best = n;
    }
    return best;
  }
  function focusNode(n, k) {
    const a = nodeEls.get(n.id);
    unpin();
    flyTo(n.x, n.y, Math.max(view.k, k || 3), 800, () => pinNode(a));
  }
  function selectHash(id) {
    try { history.replaceState(null, '', '#' + id); } catch (e) { /* file:// may refuse */ }
  }
  const qi = document.getElementById('q');
  document.getElementById('search').addEventListener('submit', e => {
    e.preventDefault();
    const n = findNode(qi.value);
    qi.classList.toggle('nf', !n);
    if (n) { focusNode(n); selectHash(n.id); qi.blur(); }
  });
  qi.addEventListener('input', () => {
    qi.classList.remove('nf');
    const exact = [...dl.options].some(o => o.value === qi.value);
    if (exact) { const n = findNode(qi.value); if (n) { focusNode(n); selectHash(n.id); } }
  });

  // keyboard
  addEventListener('keydown', e => {
    if (e.target === qi) { if (e.key === 'Escape') qi.blur(); return; }
    if (e.key === '/') { e.preventDefault(); qi.focus(); }
    else if (e.key === '+' || e.key === '=') flyTo(view.x, view.y, view.k * 1.5, 250);
    else if (e.key === '-' || e.key === '_') flyTo(view.x, view.y, view.k / 1.5, 250);
    else if (e.key === '0') resetView();
    else if (e.key === 'Escape') { unpin(); setFocus(null); }
    else if (e.key.startsWith('Arrow') && !e.target.closest('.node')) {
      const step = 80 / view.k;
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      flyTo(view.x + d[0], view.y + d[1], view.k, 200);
    }
  });

  // about
  const about = document.getElementById('about');
  document.getElementById('about-btn').onclick = () => (about.showModal ? about.showModal() : about.setAttribute('open', ''));

  // ---------- starfield ----------
  const canvas = document.getElementById('stars');
  const ctx = canvas.getContext('2d');
  const stars = { dirty: true, list: [] };
  function seedStars() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(innerWidth * dpr);
    canvas.height = Math.round(innerHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    let seed = 1337;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const n = Math.round(innerWidth * innerHeight / 2600);
    stars.list = [];
    for (let i = 0; i < n; i++) {
      const depth = [0.08, 0.18, 0.35][i % 3];
      stars.list.push({ x: rnd() * 4096, y: rnd() * 4096, d: depth, r: 0.35 + rnd() * (depth * 3), a: 0.25 + rnd() * 0.6, p: rnd() * 6.28, s: 0.4 + rnd() * 1.6,
        c: rnd() < 0.12 ? '#ffd9a8' : rnd() < 0.2 ? '#a8c8ff' : '#ffffff' });
    }
    stars.dirty = true;
  }
  function drawStars(t) {
    const w = innerWidth, hgt = innerHeight;
    ctx.clearRect(0, 0, w, hgt);
    for (const s of stars.list) {
      const ox = (s.x - view.x * view.k * s.d) % w, oy = (s.y - view.y * view.k * s.d) % hgt;
      const x = ox < 0 ? ox + w : ox, y = oy < 0 ? oy + hgt : oy;
      const tw = motion ? 0.65 + 0.35 * Math.sin(t * 0.001 * s.s + s.p) : 1;
      ctx.globalAlpha = s.a * tw;
      ctx.fillStyle = s.c;
      ctx.beginPath();
      ctx.arc(x, y, s.r, 0, 6.2832);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  let lastFrame = 0;
  function loop(t) {
    if (motion ? t - lastFrame > 33 : stars.dirty) {
      drawStars(t);
      stars.dirty = false;
      lastFrame = t;
    }
    requestAnimationFrame(loop);
  }

  // ---------- boot ----------
  function onResize() {
    const wasFit = Math.abs(view.k - fitK) < 1e-3;
    computeFit();
    if (wasFit) view.k = fitK;
    lastK = null; // fitK changed: zoom-relative styles must be recomputed
    seedStars();
    apply();
  }
  addEventListener('resize', onResize);
  computeFit();
  view.k = fitK;
  seedStars();
  apply();
  measureLabels();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(measureLabels);
  if (motion) {
    svg.classList.add('anim', 'intro');
    setTimeout(() => svg.classList.remove('intro'), 2600);
  }
  requestAnimationFrame(loop);

  const idFromHash = () => decodeURIComponent((location.hash || '').slice(1)).toLowerCase();
  const fromHash = idFromHash();
  if (fromHash && NODE.has(fromHash)) setTimeout(() => focusNode(NODE.get(fromHash)), motion ? 600 : 0);
  addEventListener('hashchange', () => {
    const id = idFromHash();
    if (NODE.has(id)) focusNode(NODE.get(id));
  });
})();
