/* Galactic map of SierraBay12 — vector, interactive. No dependencies. */
(() => {
  'use strict';

  const D = window.MAP_DATA;
  const NS = 'http://www.w3.org/2000/svg';
  const W = D.size[0], H = D.size[1];
  const app = document.getElementById('app');
  // The map is a stack of SVG layers, each its own GPU layer (see index.html). Whatever moves is kept apart
  // from the heavy static art, so a frame of animation redraws only the few shapes that actually move:
  //   #map-bg    plate, glows, grid, axes, distance rings      (static)
  //   #map-deco  corner letters, emblems, flags, territory tints and borders
  //   #map-gw    the hovered faction's extra tint, gateways (static)
  //   #map       systems, scale labels and the invisible territory shapes for the pointer (interactive)
  // Shared state (focus, toggled layers, zoom detail) is set on their common container #view.
  const view$ = document.getElementById('view');
  const svg = document.getElementById('map');
  const bg = document.getElementById('map-bg');
  const deco = document.getElementById('map-deco');
  const gwSvg = document.getElementById('map-gw');
  // drawn for the current view through their viewBox, in two sets (see the view section): the light layers
  // anew on every zoom frame, the heavy ones scaled as a picture while a zoom runs and drawn anew once it stops
  const LIGHT = [gwSvg, svg], HEAVY = [bg, deco];
  const tip = document.getElementById('tip');
  const peek = document.getElementById('peek'); // a second card: other systems hovered while one is pinned
  const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  let idle = false; // no input for a while: decorative motion is stopped (see the idle section)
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
  const ringD = pts => 'M' + pts.map(p => (p[0] + 0.5) + ' ' + (p[1] + 0.5)).join('L') + 'Z';
  // a closed polygon through computed points, rounded to 0.1 (the emblems)
  const polyPath = pts => 'M' + pts.map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('L') + 'Z';
  // a territory's outline plus its holes (drawn with fill-rule / clip-rule evenodd). A neutral zone inside
  // a faction's territory (the space around Kharybdis) is no one's space: the data already has it cut out of
  // the territory around it as a hole (see tools/build.py), so it looks like the empty space outside all
  // states (no tint, no flag, no tooltip) and keeps that faction's border around it
  const polyD = t => [t.points, ...(t.holes || [])].map(ringD).join('');

  // ---------- static layers ----------
  const defs = el('defs', null, bg);
  function radial(id, stops, attrs) {
    const g = el('radialGradient', Object.assign({ id }, attrs || {}), defs);
    stops.forEach(([o, c, a]) => el('stop', { offset: o, 'stop-color': c, 'stop-opacity': a }, g));
  }
  radial('g-sun', [[0, '#ffb020', 0.55], [0.7, '#ff8a00', 0.35], [1, '#ff6a00', 0]]);
  radial('g-neb-red', [[0, '#ff1030', 0.16], [1, '#ff1030', 0]]);
  radial('g-neb-org', [[0, '#ff7a00', 0.11], [1, '#ff7a00', 0]]);
  radial('g-neb-teal', [[0, '#2aa3c9', 0.10], [1, '#2aa3c9', 0]]);
  radial('g-neb-yel', [[0, '#d4d000', 0.07], [1, '#d4d000', 0]]);
  radial('g-neb-pur', [[0, '#7a3cff', 0.10], [1, '#7a3cff', 0]]);
  radial('g-fa-blue', [[0, '#4aa8d0', 0.42], [0.3, '#3c8bac', 0.3], [0.55, '#3c8bac', 0.16], [0.8, '#3c8bac', 0.05], [1, '#3c8bac', 0]], { gradientUnits: 'userSpaceOnUse', cx: 232, cy: 545, r: 100 });
  radial('g-fa-dark', [[0, '#05070a', 0.45], [0.3, '#05070a', 0.32], [0.55, '#05070a', 0.16], [0.8, '#05070a', 0.05], [1, '#05070a', 0]], { gradientUnits: 'userSpaceOnUse', cx: 232, cy: 545, r: 100 });
  radial('g-dion', [[0, '#6fbf5a', 0.45], [1, '#6fbf5a', 0]]);

  const base = el('g', { id: 'base' }, bg);
  const decoBase = el('g', { id: 'deco' }, deco);
  const world = el('g', { id: 'world' }, svg);
  el('rect', { class: 'plate', x: 0, y: 0, width: W, height: H, fill: 'none', stroke: '#1b2233', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke' }, base);

  // nebulae
  const neb = el('g', { class: 'emblem nebulae' }, base);
  [[790, 640, 260, 'g-neb-red'], [600, 600, 330, 'g-neb-org'], [220, 560, 230, 'g-neb-teal'], [1000, 230, 300, 'g-neb-yel'],
   [910, 470, 120, 'g-neb-pur'], [430, 800, 120, 'g-neb-org']]
    .forEach(([cx, cy, r, f]) => el('circle', { cx, cy, r, fill: `url(#${f})` }, neb));

  // grid
  let minor = '', major = '';
  for (let v = 10; v < W; v += 10) {
    if (v % 100 === 0) { if (v !== 600) major += `M${v} 0V${H}M0 ${v}H${W}`; }
    else minor += `M${v} 0V${H}M0 ${v}H${W}`;
  }
  el('path', { class: 'grid-minor', d: minor }, base);
  el('path', { class: 'grid-major', d: major }, base);
  el('path', { class: 'axis', d: `M600 0V${H}M0 600H${W}` }, base);

  // distance rings + scale: static, drawn with the rest of the background. They used to turn slowly about
  // Sol as separate GPU pictures in a layer of their own, which cost a whole extra window-sized layer
  // (and its raster on every zoom) for an effect hardly anyone noticed
  const rings = el('g', { class: 'rings' }, base);
  [100, 300, 500].forEach(r => el('circle', { class: 'ring', cx: 600, cy: 600, r }, rings));
  el('path', { class: 'ring', d: 'M600 600H1100', style: 'opacity:.3' }, rings);
  // 1 parsec (~3.26 ly) on the scale line: three grid squares east of Sol, under its '1 ps' label
  el('path', { class: 'scale-tick', d: 'M630 596.5V603.5' }, rings);
  const ringLabels = [[622, 'start', '1 ps'], [694, 'end', '10 ly'], [904, 'start', '10 ps'], [1095, 'end', '50 ly']]; // drawn later, above borders
  const corners = el('g', { class: 'corners' }, decoBase);
  [[6, 22, 'α', 'start'], [1194, 22, 'β', 'end'], [6, 1194, 'γ', 'start'], [1194, 1194, 'δ', 'end']].forEach(([x, y, t, a]) => {
    const tx = el('text', { class: 'corner', x, y, 'text-anchor': a }, corners); tx.textContent = t;
  });

  // territories
  // #map holds only an invisible copy of each shape, for the pointer. What is seen lives in #map-deco: the
  // tinted fills (above the flags once those are drawn) and the borders above them, so a hover never
  // repaints the system labels.
  // The hover highlight is not drawn there: a highlight that faded the tints in #map-deco redrew that whole
  // layer (every border, flag and edge mask under the faction's tint) on each frame of the fade, and at overview
  // zoom the borders of all states flickered whenever a system was hovered. It is a second tint of each
  // territory, one group per faction, at the bottom of #map-gw (under the gateway lines): that light layer is
  // the one redrawn while it fades. It had a window-sized layer of its own once, but up close the pointer is
  // nearly always over some territory, so that layer was filled edge to edge and redrawn with all the others on
  // every zoom frame: one layer too many for the GPU, which dropped tiles (black squares) while zooming in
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
  // Territories that run off the map (Skrell, Rezomi, the Forbidden area) fade out towards the map edge,
  // so they read as going on beyond it instead of ending at a hard line
  (function edgeFade() {
    // wide enough to read as a soft fade at overview zoom too; the right side is narrower so Rezomi
    // (only ~140 wide) keeps most of its border
    const FT = 110, FR = 75, FL = 75, FB = 75;
    const fd = el('defs', null, deco);
    const grad = (id, x1, y1, x2, y2) => {
      const g = el('linearGradient', { id, gradientUnits: 'userSpaceOnUse', x1, y1, x2, y2 }, fd);
      // smoothstep: fully transparent at the edge, easing in and out, so the fade has no visible start or end
      for (let i = 0; i <= 8; i++) {
        const t = i / 8, s = t * t * (3 - 2 * t);
        el('stop', { offset: t, 'stop-color': '#000', 'stop-opacity': (1 - s).toFixed(3) }, g);
      }
    };
    grad('fade-t', 0, 0, 0, FT); grad('fade-b', 0, H, 0, H - FB);
    grad('fade-l', 0, 0, FL, 0); grad('fade-r', W, 0, W - FR, 0);
    const m = el('mask', { id: 'edge-fade', maskUnits: 'userSpaceOnUse', x: -20, y: -20, width: W + 40, height: H + 40 }, fd);
    el('rect', { x: -20, y: -20, width: W + 40, height: H + 40, fill: '#fff' }, m);
    el('rect', { x: -20, y: -20, width: W + 40, height: FT + 20, fill: 'url(#fade-t)' }, m);
    el('rect', { x: -20, y: H - FB, width: W + 40, height: FB + 20, fill: 'url(#fade-b)' }, m);
    el('rect', { x: -20, y: -20, width: FL + 20, height: H + 40, fill: 'url(#fade-l)' }, m);
    el('rect', { x: W - FR, y: -20, width: FR + 20, height: H + 40, fill: 'url(#fade-r)' }, m);
    terrEls.forEach(g => {
      const p = g._t.points;
      if (p.some(([x, y]) => x <= 1 || y <= 1 || x >= W - 2 || y >= H - 2)) {
        g._line.setAttribute('mask', 'url(#edge-fade)');
        g._fill.setAttribute('mask', 'url(#edge-fade)');
        g._hl.setAttribute('mask', 'url(#edge-fade)'); // the mask is in #map-deco's defs: ids are per document
      }
    });
  })();

  // emblems (decoration)
  // (in #map-deco, under the territory tints and borders)
  const emb = el('g', { class: 'emblem mottos' }, decoBase); // FORBIDDEN AREA, the Dionaea motto
  // Faction flags: each one is clipped to its faction's territory so it never crosses a border,
  // and the whole layer keeps its size on the map and fades out as the map is zoomed in (see commitHeavy()).
  const flagLayer = el('g', { class: 'emblem flags' }, decoBase);
  const clipOf = {};
  D.territories.forEach(t => {
    if (t.faction === 'independent') return;
    if (!clipOf[t.faction]) clipOf[t.faction] = el('clipPath', { id: 'clip-' + t.faction }, defs);
    el('path', { d: polyD(t), 'clip-rule': 'evenodd' }, clipOf[t.faction]);
  });
  function flag(fid, attrs) {
    const outer = el('g', { class: 'flag-wrap', 'data-f': fid, 'clip-path': clipOf[fid] ? `url(#clip-${fid})` : null }, flagLayer);
    return el('g', Object.assign({ class: 'flag' }, attrs || {}), outer);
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

    const deco = (x, y, txt, color, size, extra) => {
      const t = el('text', Object.assign({ x, y, fill: color, 'font-size': size, 'text-anchor': 'middle', class: 'deco-fixed' }, extra || {}), emb);
      t.textContent = txt;
      return t;
    };
    deco(940, 24, 'Born into darkness to wander amongst the dark void between the light of stars without end', '#7fae6a', 7.2,
      { textLength: 474, lengthAdjust: 'spacingAndGlyphs', 'letter-spacing': '.04em' });
    deco(541, 28, 'FORBIDDEN', '#a3262f', 13, { 'font-weight': 700 });
    deco(541, 44, 'AREA', '#a3262f', 13, { 'font-weight': 700 });
    deco(541, 62, '!', '#a3262f', 15, { 'font-weight': 700 });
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

  decoBase.append(terrFillLayer, terrLineLayer); // territory tints and borders over the flags and emblems

  // gateways
  // in their own layer with only the hover tint under them (see the territories), away from the heavy art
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
      el('circle', { r: 6.5, fill: '#000', stroke: color, 'stroke-width': 1.2 }, mk);
      const sp = el('g', { class: 'spin-fast' }, mk);
      el('path', { d: 'M-5 0A5 5 0 0 1 5 0M5 0A2.5 2.5 0 0 1 0 0M-5 0A2.5 2.5 0 0 0 0 0', fill: 'none', stroke: color, 'stroke-width': 1.3 }, sp);
    } else if (n.type === 'gestalt') {
      // kept small: the Procyon gestalt sits among SCG systems and must not cover them
      el('path', { class: 'throb', d: 'M0 -3L3 0L0 3L-3 0Z', fill: color }, mk);
      el('path', { d: 'M0 -4.6L4.6 0L0 4.6L-4.6 0Z', fill: 'none', stroke: color, 'stroke-width': 0.9 }, mk);
    } else if (n.type === 'unknown-capital') {
      // smaller than the other capitals and shrinks with the labels when zoomed out (see .mk-z)
      const z = el('g', { class: 'mk-z' }, mk);
      el('circle', { class: 'spin', r: 5, fill: 'none', stroke: color, 'stroke-width': 1, 'stroke-dasharray': '1.6 2' }, z);
      const q = el('text', { 'text-anchor': 'middle', y: 2.6, fill: color, 'font-size': 7.5, 'font-weight': 700 }, z);
      q.textContent = '?';
    } else {
      const pos = n.mult === 3 ? [[-2.9, 1.8], [2.9, 1.8], [0, -2.6]] : n.mult === 2 ? [[-2.9, 0], [2.9, 0]] : [[0, 0]];
      // ordinary systems stay still: 130 twinkling markers kept the whole map repainting every frame
      pos.forEach(([x, y]) => plus(mk, x, y, color));
    }
    el('circle', { class: 'ring-hover', r: n.kind === 'system' || n.type === 'gestalt' ? 7.5 : 10 }, parent);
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
    if (n.aff) {
      // faction caption, one line per entry, under the marker. affAbove puts the lines above the name
      // instead (A'Neech's three lines: below the marker they ran into Gaunt's label)
      const aff = n.aff;
      const up = n.affAbove && !below;
      aff.forEach((s, i) => {
        const y = up ? tY - 12 - (aff.length - 1 - i) * 10.5 : off + 11 + i * 11;
        const a = el('text', { class: 'lbl aff', x: 0, y, 'text-anchor': 'middle', fill: color, 'font-size': 9.5 }, lb);
        a.textContent = s;
      });
    }
  }
  function rankOf(n) {
    if (n.kind !== 'system') return 0;
    return n.desc ? 1 : 2;
  }

  // Systems that stand a few units apart in a horizontal row. Their markers keep their size on screen, so
  // zoomed out they ran into one another (Luyten's Star, Procyon and its gestalt are 6-7 units apart): while
  // the real spacing is less than `gap` px the row is spread to an even `gap` about its middle member, and
  // its labels are centred on the middle of the row, the underline's tick pointing at the label's own
  // marker. Zoomed in, the markers are back at their real places (see layoutRows()). The middle member never
  // moves, so its gateways still meet it
  const ROWS = [{ ids: ['luytens-star', 'procyon', 'gestalt-procyon'], gap: 14 }];
  const rows = ROWS.map(r => {
    const ns = r.ids.map(id => NODE.get(id)).sort((a, b) => a.x - b.x);
    const mid = (ns.length - 1) / 2;
    return { gap: r.gap, mid, c: ns[Math.round(mid)].x, members: ns.map(n => ({ n })) };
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
    // a row member's marker and label each sit in a group of their own, shifted along the row
    const rm = rowOf.get(n.id);
    const ms = rm ? (rm.ms = el('g', null, s)) : s;
    const r = n.kind === 'system' || n.type === 'gestalt' ? 9 : 12;
    // hit circles no wider than the spacing: the neighbours' would cover one another
    el('circle', { class: 'hit', r: rm ? Math.min(r, rm.row.gap / 2) : r }, ms);
    marker(ms, n);
    if (!n.nolabel) {
      const lw = rm ? (rm.lw = el('g', null, s)) : s;
      label(lw, n);
      if (rm) rm.ul = toMeasure[toMeasure.length - 1][1];
    }
    a._n = n; a._url = url;
    if (rm) rm.a = a;
    nodeEls.set(n.id, a);
    if (n.type !== 'populated' && n.type !== 'empty' && n.type !== 'known' && n.type !== 'dead') animNodes.push(a);
  });
  // scaled for the zoom in commit(): each system as a whole keeps its size on screen (1/k), its label and
  // the unknown-capital mark grow a little with the zoom (ls). Taken from the map only: the legend icons,
  // drawn by the same marker(), keep their size
  const invEls = [...nodeLayer.querySelectorAll('.node > g > .s')];
  const scaleEls = [...nodeLayer.querySelectorAll('.lb, .mk-z')];
  let lastLs = ''; // ls is clamped: past its limits the labels are not touched at all

  // underline widths need real text metrics
  // an underline across the label with the tick towards the marker, at tx along it (0: the middle)
  function ulPath(ul, tx) {
    const { half, y, below } = ul._m, x = tx.toFixed(1);
    return `M${-half.toFixed(1)} ${y}H${half.toFixed(1)}M${x} ${y}V${below ? y - 3 : y + 3}`;
  }
  function measureLabels() {
    toMeasure.forEach(([t, ul, y, below]) => {
      let w = 30;
      try { w = t.getComputedTextLength(); } catch (e) { /* not rendered */ }
      ul._m = { half: w / 2 + 1.5, y, below };
      ul.setAttribute('d', ulPath(ul, 0));
    });
    layoutRows(); // the row labels' ticks need the widths
  }
  // place the rows' markers and labels for the zoom (see ROWS). Inside a system's `.s` group the units are
  // screen pixels; a label is scaled by the label scale on top of that
  let rowK = 1, rowLs = 1;
  function layoutRows(k = rowK, lsv = rowLs) {
    rowK = k; rowLs = lsv;
    for (const r of rows) for (let i = 0; i < r.members.length; i++) {
      const m = r.members[i], d = m.n.x - r.c, g = (i - r.mid) * r.gap / k;
      // whichever is further from the middle: the even spread or the real place
      const sx = (Math.abs(g) > Math.abs(d) ? g : d) - d; // map units from its real place
      m.a._dx = sx; // where the card hangs (anchorOf)
      const ox = sx * k;
      m.ms.setAttribute('transform', `translate(${ox.toFixed(2)} 0)`);
      if (!m.ul || !m.ul._m) continue;
      // centred on the middle of the row, but never so far off that the tick leaves the underline
      const lim = Math.max(0, (m.ul._m.half - 4) * lsv);
      const lx = clamp(-d * k, -lim, lim);
      m.lw.setAttribute('transform', `translate(${lx.toFixed(2)} 0)`);
      m.ul.setAttribute('d', ulPath(m.ul, (ox - lx) / lsv));
    }
  }

  // ---------- view (pan / zoom) ----------
  // `view` is where the map is looked at; `shown` is what the SVG layers were last rendered for (their viewBox).
  // A pan only moves the layers as a whole with a CSS transform: the compositor does that on the GPU from
  // tiles it has already drawn, without redrawing a single path, gradient or mask (the layers have
  // overflow: visible, so the map beyond the window is already there to slide in).
  // A zoom draws the light layers (#map: systems and labels, #map-gw: gateways) anew every frame: labels,
  // markers and line widths keep their size on screen while the map scales, which a scaled picture of the map
  // could not do: they would swell with it and snap back afterwards. The heavy layers (#map-bg: grid and glows,
  // #map-deco: flags, masks, tints and borders) are not: redrawing all four window-sized layers on every frame
  // went past the GPU tile budget on wide windows, and Chrome showed them with tiles missing, dark rectangles
  // flickering all over the map while zooming. While a zoom runs they are scaled as a picture, which only
  // swells their lines a little; they are drawn anew once the zoom stops, or sooner when the picture would be
  // scaled too far (blurry) or no longer cover the window.
  const view = { x: W / 2, y: H / 2, k: 1 };
  const shown = { x: NaN, y: NaN, k: NaN }; // the light layers
  const shownH = { x: NaN, y: NaN, k: NaN }; // the heavy layers
  const HEAVY_MAX_SCALE = 1.25, HEAVY_SETTLE_MS = 150;
  let heavyTimer = 0;
  let fitK = 1;
  let rect = app.getBoundingClientRect(); // not the SVGs' own: their box moves with the transform
  // the SVG layers reach this far beyond the window on every side (see svg.layer in map.css): the margin a pan
  // slides in without a redraw. Bounded, so the GPU never has to hold tiles for the whole zoomed-in map
  let pad = 0;

  function computeFit() {
    rect = app.getBoundingClientRect();
    fitK = Math.min(rect.width / W, rect.height / H) * 0.97;
    // Kept small: every layer is rasterized whole, margin included, and a zoom redraws all of them at once
    // (the old tiles stay on screen until the new ones are ready, so the GPU briefly holds both sets). With a
    // 35% margin a 2560px-wide window made each of the four layers ~13 MP; past the GPU tile budget Chrome
    // dropped whole layers for a frame while zooming: the backdrop, the flags or everything blinked out
    pad = Math.round(Math.min(Math.max(rect.width, rect.height) * 0.12, 240));
    view$.style.setProperty('--pad', pad + 'px');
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
    // animated markers out of view are paused: a running animation keeps the map repainting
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
  function placeLight(force) {
    if (force || view.k !== shown.k) { commit(); return; } // NaN (first call) commits too
    // a pure pan: the layers slide over their margin; past it they are drawn anew for the new view
    const dx = (shown.x - view.x) * view.k, dy = (shown.y - view.y) * view.k;
    if (Math.abs(dx) > pad || Math.abs(dy) > pad) { commit(); return; }
    slide(LIGHT, dx, dy);
  }
  // the heavy layers, drawn for `shownH`, are moved and scaled onto the current view: a map point p drawn at
  // c + (p - shownH) * shownH.k (c: the window's centre, which is also the layers' transform origin) must be at
  // c + (p - view) * view.k
  function placeHeavy(force) {
    clearTimeout(heavyTimer); heavyTimer = 0;
    if (force || !(shownH.k > 0)) { commitHeavy(); return; }
    const s = view.k / shownH.k;
    const tx = (shownH.x - view.x) * view.k, ty = (shownH.y - view.y) * view.k;
    // the layer (the window plus `pad` on every side) must still cover the whole window once moved and scaled
    const hw = rect.width / 2, hh = rect.height / 2;
    const covers = tx - s * (hw + pad) <= -hw && tx + s * (hw + pad) >= hw &&
                   ty - s * (hh + pad) <= -hh && ty + s * (hh + pad) >= hh;
    if (!covers || s > HEAVY_MAX_SCALE || s < 1 / HEAVY_MAX_SCALE) { commitHeavy(); return; }
    if (s === 1) { slide(HEAVY, tx, ty); return; } // a pan: as sharp as drawn, nothing to redraw later
    // will-change while scaled: without it Chrome may raster the layer again at every new scale, the very
    // redraw this saves; with it the tiles drawn for `shownH` are only stretched (see svg.layer in map.css)
    const t = `translate(${tx.toFixed(2)}px, ${ty.toFixed(2)}px) scale(${s.toFixed(5)}) translateZ(0)`;
    for (const l of HEAVY) { l.style.willChange = 'transform'; l.style.transform = t; }
    // drawn anew for the view once the zoom has stopped (no new frame for a moment)
    heavyTimer = setTimeout(() => { heavyTimer = 0; commitHeavy(); }, HEAVY_SETTLE_MS);
  }
  // the layers' box is the window plus `pad` on every side (see svg.layer in map.css)
  function setViewBox(layers, into) {
    into.x = view.x; into.y = view.y; into.k = view.k;
    const vw = (rect.width + 2 * pad) / view.k, vh = (rect.height + 2 * pad) / view.k;
    const vb = `${(view.x - vw / 2).toFixed(2)} ${(view.y - vh / 2).toFixed(2)} ${vw.toFixed(2)} ${vh.toFixed(2)}`;
    for (const l of layers) {
      l.style.transform = ''; // back to translateZ(0)
      l.setAttribute('viewBox', vb);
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
    for (const l of HEAVY) l.style.willChange = '';
    setViewBox(HEAVY, shownH);
    const k = view.k;
    if (k === lastHK) return;
    lastHK = k;
    setVar(corners, '--fs', (clamp(9 * k, 8, 12) / k).toFixed(3) + 'px');
    // flags: fixed size on the map, they only dissolve while zooming in. The 10 ly ring dissolves with them,
    // otherwise it lingers around Sol like a leftover of the SCG flag
    const fo = overviewOpacity(k);
    [flagLayer, rings].forEach(g => fade(g, fo));
  }
  // render the light layers for the current view: new viewBox, no transform
  function commit() {
    setViewBox(LIGHT, shown);
    const k = view.k;
    if (k === lastK) return; // nothing zoom-dependent to update
    // the first zoom ends the intro fade-in: ~300 opacity animations on top of a full redraw of every layer
    // per frame was too much right after load, the layers blinked out on the first zoom
    if (lastK !== null && view$.classList.contains('intro')) view$.classList.remove('intro');
    lastK = k;
    // Systems are scaled with a transform attribute on each group, not a CSS variable on #nodes: a custom
    // property is inherited, so changing it restyled all ~1500 elements of the systems on every zoom frame
    // (~5 ms); the attribute on the ~290 groups that use it costs about a tenth of that
    const inv = `scale(${(1 / k).toFixed(5)})`;
    for (const e of invEls) e.setAttribute('transform', inv);
    const lsv = +clamp(0.5 + 0.42 * k, 0.78, 1.2).toFixed(3), ls = `scale(${lsv})`;
    if (ls !== lastLs) { lastLs = ls; for (const e of scaleEls) e.setAttribute('transform', ls); }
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
    if (done) wz = null; else anim = requestAnimationFrame(zoomStep);
  }

  let anim = null;
  // stop any running fly-to or eased zoom, e.g. when the map is grabbed
  function stopMotion() { cancelAnimationFrame(anim); wz = null; }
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
      if (t < 1) anim = requestAnimationFrame(step); else done && done();
    };
    anim = requestAnimationFrame(step);
  }
  const resetView = () => flyTo(W / 2, H / 2, fitK);

  // Map input (wheel, drag, pinch, clicks on empty space) is taken on #view, not on the #map layer: a pan
  // moves #map with a transform and redraws it only on the next zoom, so after a pan its box no longer
  // covers the whole window. Space where it slid away from could not be grabbed (only the territories,
  // drawn beyond the box, could). #view never moves; the systems and territories inside still bubble up to it
  // wheel
  view$.addEventListener('wheel', e => {
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    zoomAt(e.clientX, e.clientY, Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0016)));
  }, { passive: false });

  // drag + pinch
  const ptrs = new Map();
  let drag = null, moved = false, pinch = null;
  view$.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    stopMotion();
    // a primary pointer starts a new gesture: drop any pointer whose release never reached us (the button
    // let go in another tab or window, or over a panel). A stale one made the next click count as the
    // second finger of a pinch, i.e. a drag, and every click on empty space was swallowed
    if (e.isPrimary) { ptrs.clear(); pinch = null; }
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
  view$.addEventListener('pointermove', e => {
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
    ptrs.delete(e.pointerId);
    if (ptrs.size < 2) pinch = null;
    if (ptrs.size === 0) { drag = null; view$.classList.remove('dragging'); }
  };
  // on window, not the map: a button released over a panel must still end the gesture
  addEventListener('pointerup', endPtr);
  addEventListener('pointercancel', endPtr);
  const resetPtrs = () => { ptrs.clear(); pinch = null; drag = null; moved = false; view$.classList.remove('dragging'); };
  addEventListener('blur', resetPtrs);
  document.addEventListener('visibilitychange', () => { if (document.hidden) resetPtrs(); });
  // a drag must not open a link
  view$.addEventListener('click', e => { if (moved) { e.preventDefault(); e.stopPropagation(); moved = false; } }, true);
  view$.addEventListener('dblclick', e => {
    if (e.target.closest('.node') || e.target.closest('.terr')) return;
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
  const ICON_PIN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>';
  const COPY_TITLE = 'Скопировать ссылку';
  const PIN_TITLE = 'Карточка закреплена. Нажмите, чтобы открепить';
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

  // shown left of the copy button on a pinned card; a click unpins it, like a click on empty space
  function pinButton(box) {
    const b = h('button', 't-copy t-pin', null, box);
    b.type = 'button';
    b.title = PIN_TITLE;
    b.setAttribute('aria-label', PIN_TITLE);
    b.innerHTML = ICON_PIN;
    b.addEventListener('click', () => deselect());
  }

  // `pin`: the card is pinned — it gets the pin and copy-link buttons; its title links to the wiki
  function fillTip(kind, obj, url, pin, box = tip) {
    box.textContent = '';
    const f = FAC[obj.faction] || FAC.independent;
    box.style.setProperty('--tc', kind === 'node' && obj.faction === 'independent' ? '#cfd6e4' : f.color);
    if (pin) { pinButton(box); copyButton(obj.id, box); }
    let head;
    if (pin && url) {
      // a pinned card's title is a link to the wiki page too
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
      if (!pin) a.tabIndex = -1;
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
  // a pinned territory is drawn by its fill and border in #map-deco: they take .active with it, so a legend
  // filter leaves what the card shows lit (see map.css)
  function setActive(elm, on) { [elm, elm._fill, elm._line, elm._hl].forEach(x => x && x.classList.toggle('active', on)); }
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
  // hover intent: a pointer only passing over a system or territory (e.g. GCC's Mirania on the way from SCG
  // to the Alliance) must not flash its whole faction, so the highlight waits for the pointer to settle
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

  nodeLayer.addEventListener('pointerover', e => {
    const a = e.target.closest('.node');
    if (!a || drag && moved || isTouch(e)) return;
    hovered = a;
    if (pinned) { if (a !== pinned) showPeek(a); return; } // the pinned card stays; this one comes beside it
    fillTip('node', a._n, a._url);
    hoverHighlight(a._n.faction);
    showTipAtNode(a); // anchored to the system, not to the cursor: it stays put while reading
  });
  nodeLayer.addEventListener('pointerout', e => {
    const a = e.target.closest('.node');
    if (a && !a.contains(e.relatedTarget)) { hovered = null; hidePeek(); hideTip(); }
  });
  pinOnClick(nodeLayer, '.node', pinNode);
  nodeLayer.addEventListener('focusin', e => {
    const a = e.target.closest('.node');
    if (a && a.matches(':focus-visible')) pinNode(a);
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
  // territories behave like systems, their card hangs where the territory was clicked. A click from the keyboard
  // (Enter on the link, a screen reader) has no position (detail 0, clientX/Y 0: the window's corner), so it
  // opens the territory as a #link to it does: shown whole, the card on a point inside it
  pinOnClick(terrLayer, '.terr', (g, e) => {
    if (e.detail === 0) focusTerr(g);
    else pinTerr(g, screenToMap(e.clientX, e.clientY));
  });
  // click on empty space closes cards and drops the anchor from the address
  view$.addEventListener('click', e => {
    if (!e.target.closest('.node') && !e.target.closest('.terr')) deselect();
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
    nodeEls.forEach(a => a.classList.toggle('focus', (!fid || a.dataset.f === fid) && (!test || test(a._n))));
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
  const TYPE_FILTERS = {
    populated: n => n.type === 'populated',
    empty: n => n.type === 'empty',
    known: n => n.type === 'known',
    dead: n => n.type === 'dead',
    double: n => n.mult === 2,
    triple: n => n.mult === 3,
    capital: n => n.type === 'capital' || n.type === 'unknown-capital',
    gestalt: n => n.type === 'gestalt',
    blackhole: n => n.type === 'blackhole',
  };
  const lgT = document.getElementById('lg-types');
  [['populated', 'populated', 1, 'заселённая'], ['empty', 'empty', 1, 'пустая'], ['known', 'known', 1, 'известная'],
   ['dead', 'dead', 1, 'мёртвая'], ['double', 'known', 2, 'двойная'], ['triple', 'known', 3, 'тройная'],
   ['capital', 'capital', 1, 'столица'], ['gestalt', 'gestalt', 1, 'гештальт'], ['blackhole', 'blackhole', 1, 'чёрная дыра']]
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
      // «границы» off: a territory's card, pinned or still flying in from a link (the address then holds its
      // exact id), would point at a territory no longer drawn, so it closes as on a click on empty space.
      // A system's card stays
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
    else if (e.key.startsWith('Arrow') && !e.target.closest('.node')) {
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
  // Stars are filled sorted by colour and by alpha rounded to 1/64 (a few 255ths on a pixel, less than one
  // twinkle step changes), so the fill style changes ~150 times a frame instead of twice for every star.
  // Each star keeps a fill of its own: one path of many circles per colour and alpha made far fewer calls,
  // but the GPU antialiased such a path differently (the field came out ~6% dimmer) and took twice as long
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
    stars.raf = 0;
    clearTimeout(stars.timer);
    // the map plate is transparent: the stars show through the whole map, so they are always drawn
    const w = innerWidth, hgt = innerHeight;
    ctx.clearRect(0, 0, w, hgt);
    // Parallax with depth: a pan slides each star by a fraction of the map's own shift (fixed fractions of
    // the overview scale, so a zoom alone does not slide them), and a zoom spreads them out from the centre
    // of the window, the nearer ones (larger d) more: the field seems to come towards the viewer.
    // The field repeats every window width/height; when zoomed out below the overview the copies fill the edges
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

  // ---------- boot ----------
  function onResize() {
    const wasFit = Math.abs(view.k - fitK) < 1e-3;
    computeFit();
    if (wasFit) view.k = fitK;
    lastK = null; // fitK changed: zoom-relative styles must be recomputed
    seedStars();
    apply(true);
  }
  // browsers already fire `resize` at most once a frame (it runs in the rendering steps), so no throttling here
  addEventListener('resize', onResize);
  computeFit();
  view.k = fitK;
  seedStars();
  apply(true);
  idleTimer = setTimeout(checkIdle, IDLE_MS);
  measureLabels();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(measureLabels);
  if (motion) {
    view$.classList.add('anim', 'intro');
    setTimeout(() => view$.classList.remove('intro'), 2600);
  }

  // a territory link shows the whole territory and pins its card at a point inside it
  const TERR = new Map(terrEls.map(g => [g._t.id, g]));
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
    let h = (location.hash || '').slice(1);
    // a malformed escape (`#%E0%A4%A`) throws, which at boot would also lose the hashchange listener below.
    // The raw text names no id, so it is handled as an unknown one
    try { h = decodeURIComponent(h); } catch (e) { /* keep the raw text */ }
    return h.toLowerCase();
  };
  // returns whether the id opened a card
  function openFromHash(id) {
    if (NODE.has(id)) focusNode(NODE.get(id));
    // with «границы» off a territory link is ignored, like an unknown id: it would pin a card on nothing
    // drawn, the very card that switching the toggle off closes
    else if (TERR.has(id) && !view$.classList.contains('no-territories')) focusTerr(TERR.get(id));
    else return false;
    return true;
  }
  const fromHash = idFromHash();
  // Esc or a click in the wait clears the address, a hashchange has opened its own id: then the link is
  // dropped. A link naming nothing is only removed from the address, as on hashchange: no card is open yet
  if (fromHash) setTimeout(() => { if (idFromHash() === fromHash && !openFromHash(fromHash)) clearHash(); }, motion ? 600 : 0);
  // a hash naming nothing (back to an entry without one, an unknown or malformed id, a territory with
  // «границы» off) closes the card, so the screen matches the address. deselect's replaceState fires no hashchange
  addEventListener('hashchange', () => { if (!openFromHash(idFromHash())) deselect(); });
})();
