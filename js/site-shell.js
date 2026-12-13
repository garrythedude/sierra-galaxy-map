/* Galactic map of SierraBay12 — the site's shell around the WebGL map core (gl.html). No dependencies.
   The map itself (drawing, camera, zoom, what is under the pointer) is js/gl-core.js; this is the page around it, the
   interface of map.js almost as it is there: the hover tip and the pinned card, the faction highlight, the legend with
   its filters and layer toggles, the search, the anchors, «О карте», the keys, the hidden list that takes the keyboard
   focus for the map, the fallback without WebGL2 and the ?fps meter. It talks to the map only through the core's
   interface (see the top of gl-core.js) and never touches WebGL. See «Архитектура: общее ядро и оболочки» in
   docs/webgl-plan.md. */
(async () => {
  'use strict';

  // the map's text is drawn in the page's monospace font (var(--mono) of map.css). The core measures and paints its
  // glyphs once, at start: a face still loading would be taken in its fallback's shapes, so the page's fonts come first
  await (document.fonts && document.fonts.ready);
  const FONT = getComputedStyle(document.documentElement).getPropertyValue('--mono').trim() || 'monospace';

  const D = window.MAP_DATA;
  const NS = 'http://www.w3.org/2000/svg';
  const app = document.getElementById('app');
  const view$ = document.getElementById('view'); // takes the map's input, as in the SVG version
  const canvas = document.getElementById('gl');
  const tip = document.getElementById('tip');
  const peek = document.getElementById('peek'); // a second card: other systems hovered while one is pinned
  const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const params = new URLSearchParams(location.search);
  // ?aa=0: no multisampling, the edges are antialiased in the shaders only; default (?aa=1): multisampled as well
  const AA = params.get('aa') !== '0';
  // ?fps in the address enables the performance meter
  const perf = params.has('fps') ? { drawn: [], drag: null } : null;
  const FAC = Object.fromEntries(D.factions.map(f => [f.id, f]));

  const TYPE_RU = {
    populated: 'заселённая', empty: 'пустая', known: 'известная', dead: 'мёртвая',
    capital: 'столица', blackhole: 'чёрная дыра', gestalt: 'гештальт', 'unknown-capital': 'столица (местоположение неизвестно)',
    dyson: 'сфера Дайсона',
  };
  const MULT_RU = { 2: 'двойная', 3: 'тройная' };
  // the markers' colours, for the legend's icons (the map's own are drawn by the core)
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
  function wikiUrl(title) {
    if (!title) return null;
    const [page, frag] = title.split('#');
    let u = D.wikiBase + encodeURIComponent(page.replace(/ /g, '_')).replace(/%2F/gi, '/');
    if (frag) u += '#' + encodeURIComponent(frag.replace(/ /g, '_'));
    return u;
  }
  const wikiTitle = t => (t ? t.replace(/_/g, ' ').replace('#', ' → ') : '');

  // the map takes its input on #view, not the canvas: the benchmark script dispatches its wheel and pointer events there
  const map = MapCore.create(canvas, D, { antialias: AA, input: view$, font: FONT, motion });
  if (!map) { fallback(); loaded(); return; }
  map.on('frame', function first(e) {
    if (e.drawn) { map.off('frame', first); loaded(); }
  });
  // gl.html's loading screen fades out once the map's first frame is drawn (or the fallback's message is up) and
  // leaves the page. One that shows a failed start (.failed, see gl.html) stays
  function loaded() {
    const box = document.getElementById('loading');
    if (!box || box.classList.contains('failed')) return;
    if (!motion) { box.remove(); return; }
    box.classList.add('done');
    box.addEventListener('transitionend', () => box.remove(), { once: true });
    setTimeout(() => box.remove(), 400); // no transitionend in a background tab
  }
  // no WebGL2 (switched off, or not supported): a message in place of the map
  function fallback() {
    canvas.remove();
    const box = h('div', 'gl-fallback', null, view$);
    h('p', null, 'Ваш браузер не поддерживает WebGL2 или он отключён, поэтому карта не может работать.', box);
  }

  // nobody has touched the map for a while: #app.idle pauses the page's CSS animations (map.css), as in map.js
  map.on('idle', e => app.classList.toggle('idle', e.idle));
  // ?debug in the address: the map's interface in the console as `map`, e.g. map.highlight({ systems: ['sol'] })
  if (params.has('debug')) window.map = map;

  // ---------- systems and territories ----------
  // What the SVG version's <a class="node"> and <g class="terr"> are to map.js, here plain objects: a system
  // { kind: 'node', id, n: its data, url, link } and a territory { kind: 'terr', id, t: its data, url, link, at: the
  // map point its card hangs on }. `link` is its element in the hidden list below
  const order = { independent: 0, special: 2, capital: 3 };
  // the markers' order in map.js (`sorted`): the order they are drawn in, and the SVG version's tab order
  const sorted = D.nodes.slice().sort((a, b) => (order[a.kind] || 1) - (order[b.kind] || 1));
  const NODES = new Map(sorted.map(n => [n.id, { kind: 'node', id: n.id, n, url: wikiUrl(n.wiki), link: null }]));
  const TERR = new Map(D.territories.map(t => [t.id, { kind: 'terr', id: t.id, t, url: wikiUrl(t.wiki), link: null, at: null }]));
  const objOf = (kind, id) => (kind === 'system' ? NODES.get(id) : kind === 'territory' ? TERR.get(id) : null) || null;

  // The keyboard's way into the map. In the SVG version the territories' links and the systems' markers are elements
  // of the map, which Tab goes through (territories first, then systems in `sorted` order); the canvas has none, so
  // a list of links stands in for them, out of sight but not hidden from assistive technology (see «Доступность с
  // клавиатуры» in docs/webgl-plan.md). A link keeps its wiki address, so a modifier click or a screen reader's
  // context menu treats it as a link; the focus lights its system and pins its card (focusin below), as
  // :focus-visible on a marker does in map.js. Right after #view: first in the tab order, as the map's are
  const links = h('div', 'map-links');
  links.setAttribute('role', 'group');
  links.setAttribute('aria-label', 'Территории и системы карты');
  view$.after(links);
  for (const g of TERR.values()) {
    if (!g.url) continue; // as in map.js: a territory without an article has no link, so no stop for Tab
    const a = h('a', null, null, links);
    a.href = g.url; a.target = '_blank'; a.rel = 'noopener';
    a.setAttribute('aria-label', g.t.name);
    a._o = g; g.link = a;
  }
  for (const o of NODES.values()) {
    const n = o.n, a = h('a', null, null, links);
    a.tabIndex = 0;
    a.setAttribute('aria-label', n.name + (n.ru ? ' (' + n.ru + ')' : ''));
    if (o.url) { a.href = o.url; a.target = '_blank'; a.rel = 'noopener'; }
    a._o = o; o.link = a;
  }
  // A focused territory link: the browser's focus ring round its territory's box, as Chrome draws it about the SVG
  // version's link (an outline in map.css's colour scheme), kept there as the view moves
  const ring = h('div', 'terr-ring');
  ring.hidden = true;
  links.after(ring);
  let ringed = null;
  function placeRing() {
    const xs = ringed.t.points.map(p => p[0] + 0.5), ys = ringed.t.points.map(p => p[1] + 0.5);
    const a = map.mapToScreen(Math.min(...xs), Math.min(...ys)), b = map.mapToScreen(Math.max(...xs), Math.max(...ys));
    ring.style.translate = `${a.x}px ${a.y}px`;
    ring.style.width = (b.x - a.x) + 'px';
    ring.style.height = (b.y - a.y) + 'px';
  }
  function setRing(g) {
    ringed = g;
    ring.hidden = !g;
    if (g) placeRing();
  }

  // ---------- zoom buttons ----------
  document.getElementById('zoom-in').onclick = () => map.zoomIn();
  document.getElementById('zoom-out').onclick = () => map.zoomOut();
  document.getElementById('zoom-reset').onclick = () => { deselect(); map.reset(); };

  // ---------- tooltip ----------
  let pinned = null; // the system or territory whose card is pinned (click / search / anchor)
  let hovered = null; // the system under the pointer
  let kbd = null; // the system whose link has the keyboard focus (:focus-visible in map.js)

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
    fillTip('node', a.n, a.url, false, peek);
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
  // the pinned system or territory stays lit through a legend filter (.active in map.css): the core's select()
  function setActive(o) { map.select(o && (o.kind === 'node' ? { system: o.id } : { territory: o.id })); }
  // the systems drawn lit besides the pinned one: hovered (.hover) and keyboard-focused (:focus-visible, .kbd)
  function setLit() { map.highlight({ systems: [hovered, kbd].filter(Boolean).map(o => o.id) }); }
  function unpin() {
    hidePeek();
    if (pinned) setActive(null);
    pinned = null;
    lockedPlace = null;
    tip.classList.remove('pinned');
    closeTip();
  }
  // the faction highlight: the core draws the tint and fades it (.hl-g); here its timing, as in map.js
  let hlTimer = 0, hlFid = null; // hlFid: the faction lit now
  function highlight(fid) {
    clearTimeout(hlTimer); hlTimer = 0;
    hlFid = fid;
    // straight from one faction to another the tint changes place at once, with the layer still shown (the core)
    map.highlight({ faction: fid });
  }
  // hover intent: a pointer only passing over a system or territory (e.g. a lone system
  // on the way from one faction to another) must not flash its whole faction, so the highlight waits for the pointer to settle
  const HL_DELAY = 120;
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
    map.highlight({ faction: null }); // fades out; the core takes the tint away once it is gone
  }
  // the pointer left a territory or system: the highlight goes a moment later, so what it moved onto (told right
  // after) can keep it (see hoverHighlight)
  function releaseHighlight() {
    clearTimeout(hlTimer);
    hlTimer = setTimeout(clearHighlight, 40);
  }

  // a card hangs on a map point: the system itself (where its marker is drawn), or where its territory was clicked
  // (a pinned territory's `at`). Returns that point on screen, [x, y]
  function anchorOf(o) {
    const p = o.kind === 'node' ? map.screenOf(o.id) : map.mapToScreen(o.at.x, o.at.y);
    return [p.x + 6, p.y + 6];
  }
  function positionTipAtNode(o) { placeTip(...anchorOf(o)); }
  function showTipAtNode(o, immediate) { showTip(...anchorOf(o), immediate); }
  // cards follow the map as it moves (apply() in map.js), the territory ring too
  map.on('view', () => {
    if (pinned || hovered) positionTipAtNode(pinned || hovered);
    if (peekNode) placePeek();
    if (ringed) placeRing();
  });
  // pin the card of a system (kind 'node', obj its data) or of a territory (kind 'terr', obj its data,
  // `at` the map point where it was clicked)
  function pin(o, kind, obj, at) {
    hidePeek();
    pinned = o;
    lockedPlace = null;
    if (at) o.at = at;
    setActive(o);
    selectHash(obj.id);
    fillTip(kind, obj, o.url, true);
    tip.classList.add('pinned');
    highlight(obj.faction);
    showTipAtNode(o, true);
  }
  function pinNode(o) { pin(o, 'node', o.n); }
  function pinTerr(g, at) { pin(g, 'terr', g.t, at); }

  const isTouch = e => e.pointerType === 'touch' || e.pointerType === 'pen';
  // What is under the pointer, as the core tells it when it changes: map.js's pointerout of what it left, then
  // pointerover of what it came to. Nothing is told while a drag or pinch moves the map (`moved` there)
  let over = null;
  map.on('hover', e => {
    const prev = over, next = objOf(e.kind, e.id);
    over = next;
    if (prev && prev.kind === 'node') { setHovered(null); hidePeek(); hideTip(); }
    else if (prev) hideTip();
    if (!next || isTouch(e)) return; // touch and pen have no hover: their tap pins the card (the click below)
    if (next.kind === 'node') {
      setHovered(next);
      if (pinned) { if (next !== pinned) showPeek(next); return; } // the pinned card stays; this one comes beside it
      fillTip('node', next.n, next.url);
      hoverHighlight(next.n.faction);
      showTipAtNode(next); // anchored to the system, not to the cursor: it stays put while reading
    } else {
      if (pinned) return;
      fillTip('terr', next.t, next.url);
      hoverHighlight(next.t.faction);
      showTip(e.clientX, e.clientY);
    }
  });
  // a territory's hover card follows the pointer (after the core's own listener, which tells what is under it)
  view$.addEventListener('pointermove', e => {
    if (over && over.kind === 'terr' && !pinned && !isTouch(e) && !hovered) placeTip(e.clientX, e.clientY);
  });
  function setHovered(o) {
    if (hovered === o) return;
    hovered = o;
    setLit();
  }

  // A click on a system or territory pins its card and puts its anchor into the address; the wiki is opened from the
  // card. With Ctrl, Cmd or Shift it opens the wiki instead, as a click on the SVG version's link does. A click on
  // empty space closes the card and drops the anchor
  map.on('click', e => {
    const o = objOf(e.kind, e.id);
    if (!o) { deselect(); return; }
    if (e.ctrlKey || e.metaKey || e.shiftKey) { if (o.url) window.open(o.url, '_blank', 'noopener'); return; }
    if (e.detail > 1) return;
    if (o.kind === 'node') pinNode(o);
    else if (e.detail === 0) focusTerr(o); // a click with no position opens it as its #link does
    else pinTerr(o, { x: e.x, y: e.y });
  });
  // A press on a system or territory focuses its link, as a press on the SVG version's marker or territory link
  // focuses that, so Tab goes on from there (a press elsewhere on the map takes the focus away, as there). Without
  // :focus-visible, which would pin the card (focusin below); `pressed` covers browsers that ignore focusVisible.
  // The press's own focus change is cancelled, as map.js does for a label
  let pressed = null;
  view$.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    const hit = map.hitAt(e.clientX, e.clientY), o = objOf(hit.kind, hit.id);
    if (!o || !o.link || o.link.hidden) return;
    e.preventDefault();
    pressed = o;
    o.link.focus({ preventScroll: true, focusVisible: false });
    pressed = null;
  });
  // the hidden links, clicked from the keyboard (Enter) or by assistive technology: as map.js's pinOnClick
  links.addEventListener('click', e => {
    const o = e.target.closest('a') && e.target.closest('a')._o;
    if (!o) return;
    if (e.ctrlKey || e.metaKey || e.shiftKey) return; // modifier click still opens the wiki as a plain link
    e.preventDefault();
    if (e.detail > 1) return;
    if (o.kind === 'node') pinNode(o);
    else focusTerr(o); // the link has no place on the map to hang the card on: as a territory's #link
  });
  // the keyboard focus on a system lights it and pins its card; on a territory, the focus ring
  links.addEventListener('focusin', e => {
    const o = e.target._o;
    if (!o || o === pressed || !e.target.matches(':focus-visible')) return;
    if (o.kind === 'terr') { setRing(o); return; }
    kbd = o;
    setLit();
    pinNode(o);
  });
  links.addEventListener('focusout', e => {
    const o = e.target._o;
    if (o && o === kbd) { kbd = null; setLit(); }
    if (o && o === ringed) setRing(null);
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
    b.onclick = () => setFocus(focusFid === f.id ? null : f.id);
    b._fid = f.id;
  });
  // Two filters from the legend, one faction and one kind of system: a system stays lit only if it
  // passes both. The faction filter also lights its territories and flag; the kind filter only systems.
  // The core steps back what they leave out (map.focus(), #view[data-focus] and [data-tfocus] in map.css)
  let focusFid = null; // the faction filter
  let typeFilter = null; // key into TYPE_FILTERS
  function applyFilters() {
    const test = typeFilter && TYPE_FILTERS[typeFilter];
    const ids = focusFid || test ? D.nodes.filter(n => (!focusFid || n.faction === focusFid) && (!test || test(n))).map(n => n.id) : null;
    map.focus({ faction: focusFid, systems: ids });
  }
  function setFocus(fid) {
    focusFid = fid;
    lgF.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b._fid === fid)));
    applyFilters();
  }
  function setTypeFilter(key) {
    typeFilter = key;
    lgT.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b._key === key)));
    applyFilters();
  }
  // The legend's icons: the static drawing of marker() in map.js (in the legend its moving parts stand still and its
  // pulse is unseen, as there: no .anim around them)
  function plus(parent, x, y, color) {
    el('path', { d: `M${x - 2.6} ${y}H${x + 2.6}M${x} ${y - 2.6}V${y + 2.6}`, stroke: color, 'stroke-width': 1.7, 'stroke-linecap': 'square' }, parent);
  }
  function moving(mk, cls, delay) {
    const g = el('g', { class: cls }, mk);
    if (delay) g.style.animationDelay = delay;
    return g;
  }
  // The Dyson sphere's shell: the six sides of a hexagon 3.9 across from its centre, a vertex up, each cut short by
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
  function marker(parent, n) {
    const type = n.dyson ? 'dyson' : n.type;
    const color = TYPE_COLOR[type] || '#fff';
    const mk = el('g', { class: 'mk', style: `color:${color}` }, parent);
    if (type === 'capital') {
      el('circle', { r: 2.6, fill: color }, mk);
      el('circle', { r: 5, stroke: color }, moving(mk, 'pulse', (Math.random() * 3).toFixed(2) + 's'));
      const sp = moving(mk, 'spin');
      let d = '';
      for (let i = 0; i < 8; i++) {
        const a = i * Math.PI / 4, r1 = 2.6, r2 = i % 2 ? 5.4 : 7.2;
        d += `M${(r1 * Math.cos(a)).toFixed(2)} ${(r1 * Math.sin(a)).toFixed(2)}L${(r2 * Math.cos(a)).toFixed(2)} ${(r2 * Math.sin(a)).toFixed(2)}`;
      }
      el('path', { d, stroke: color, 'stroke-width': 1.8, 'stroke-linecap': 'round' }, sp);
    } else if (type === 'blackhole') {
      el('circle', { r: 6.5, fill: '#000', stroke: color, 'stroke-width': 1.2 }, mk);
      const sp = moving(mk, 'spin-fast');
      el('path', { d: 'M-5 0A5 5 0 0 1 5 0M5 0A2.5 2.5 0 0 1 0 0M-5 0A2.5 2.5 0 0 0 0 0', fill: 'none', stroke: color, 'stroke-width': 1.3 }, sp);
    } else if (type === 'gestalt') {
      el('path', { d: 'M0 -4.6L4.6 0L0 4.6L-4.6 0Z', fill: 'none', stroke: color, 'stroke-width': 0.9 }, mk);
      el('path', { d: 'M0 -3L3 0L0 3L-3 0Z', fill: color }, moving(mk, 'throb'));
    } else if (type === 'dyson') {
      el('circle', { r: 4.2, fill: '#000' }, mk);
      el('path', { d: DYSON_SHELL, fill: 'none', stroke: color, 'stroke-width': 1.1 }, moving(mk, 'spin'));
      el('path', { d: 'M0 -2.1L.59 -.59L2.1 0L.59 .59L0 2.1L-.59 .59L-2.1 0L-.59 -.59Z', fill: color }, moving(mk, 'throb'));
    } else if (type === 'unknown-capital') {
      const z = el('g', { class: 'mk-z' }, mk);
      const q = el('text', { 'text-anchor': 'middle', y: 2.6, fill: color, 'font-size': 7.5, 'font-weight': 700 }, z);
      q.textContent = '?';
      el('circle', { r: 5, fill: 'none', stroke: color, 'stroke-width': 1, 'stroke-dasharray': '1.6 2' }, moving(z, 'spin'));
    } else {
      const pos = n.mult === 3 ? [[-2.9, 1.8], [2.9, 1.8], [0, -2.6]] : n.mult === 2 ? [[-2.9, 0], [2.9, 0]] : [[0, 0]];
      pos.forEach(([x, y]) => plus(mk, x, y, color));
    }
    el('circle', { class: 'ring-hover', r: n.kind === 'system' || n.type === 'gestalt' ? 7.5 : 10 }, parent);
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
  // the «Слои» toggles: the core hides a layer and stops it taking the pointer. «границы» also takes the territories'
  // links out of the tab order (a hidden territory answers no Tab, as #view.no-territories #territories in map.css)
  let territoriesOn = true;
  document.querySelectorAll('.toggles input').forEach(inp => {
    inp.addEventListener('change', () => {
      map.setLayers({ [inp.dataset.layer]: inp.checked });
      if (inp.dataset.layer !== 'territories') return;
      territoriesOn = inp.checked;
      for (const g of TERR.values()) if (g.link) g.link.hidden = !territoriesOn;
      // «границы» off closes a territory's card, pinned or still flying in from a link
      if (!territoriesOn && (pinned ? pinned.kind === 'terr' : TERR.has(location.hash.slice(1)))) deselect();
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
    const o = NODES.get(n.id);
    unpin();
    // pin() writes the anchor on landing; a flight cut short must not leave the previous card's in the address
    if (location.hash !== '#' + n.id) clearHash();
    map.flyTo(n.id, k || 3, 800, () => pinNode(o));
  }
  function selectHash(id) {
    try { history.replaceState(null, '', '#' + id); } catch (e) { /* file:// may refuse */ }
  }
  function clearHash() {
    if (!location.hash) return;
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* ignore */ }
  }
  // also cancels a fly-to still on its way: its landing would pin the card again
  function deselect() { map.stop(); unpin(); clearHash(); }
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
    const v = map.view();
    if (e.key === '/') { e.preventDefault(); qi.focus(); }
    else if (e.key === '+' || e.key === '=') map.flyTo(v.x, v.y, v.k * 1.5, 250);
    else if (e.key === '-' || e.key === '_') map.flyTo(v.x, v.y, v.k / 1.5, 250);
    else if (e.key === '0') map.reset();
    else if (e.key === 'Escape') { deselect(); setTypeFilter(null); setFocus(null); }
    // arrows pan wherever focus is, a focused system included
    else if (e.key.startsWith('Arrow')) {
      const step = 80 / v.k;
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      map.flyTo(v.x + d[0], v.y + d[1], v.k, 200);
    }
  });

  // a territory link shows the whole territory and pins its card at a point inside it
  function focusTerr(g) {
    const xs = g.t.points.map(p => p[0]), ys = g.t.points.map(p => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    // the middle of the bounding box can fall outside a concave territory: take the nearest point inside
    const inside = (x, y) => map.inTerritory(g.id, x, y);
    let at = { x: cx, y: cy };
    if (!inside(cx, cy)) {
      let best = Infinity;
      const step = Math.max(2, Math.min(x1 - x0, y1 - y0) / 40);
      for (let x = x0; x <= x1; x += step) for (let y = y0; y <= y1; y += step) {
        const d = (x - cx) ** 2 + (y - cy) ** 2;
        if (d < best && inside(x, y)) { best = d; at = { x, y }; }
      }
    }
    const k = Math.max(map.fitK(), Math.min(view$.clientWidth / (x1 - x0 + 1), view$.clientHeight / (y1 - y0 + 1)) * 0.8);
    unpin();
    if (location.hash !== '#' + g.id) clearHash(); // as in focusNode
    map.flyTo(cx, cy, k, 800, () => pinTerr(g, at));
  }

  const idFromHash = () => {
    let raw = (location.hash || '').slice(1);
    // a malformed escape throws: keep the raw text, which names no id
    try { raw = decodeURIComponent(raw); } catch (e) { /* keep the raw text */ }
    return raw.toLowerCase();
  };
  // returns whether the id opened a card
  function openFromHash(id) {
    if (NODES.has(id)) focusNode(NODES.get(id).n);
    // with «границы» off a territory link is ignored
    else if (TERR.has(id) && territoriesOn) focusTerr(TERR.get(id));
    else return false;
    return true;
  }
  const fromHash = idFromHash();
  // open the link unless the address changed meanwhile; a link naming nothing is removed from the address
  if (fromHash) setTimeout(() => { if (idFromHash() === fromHash && !openFromHash(fromHash)) clearHash(); }, motion ? 600 : 0);
  // a hash naming nothing closes the card (deselect's replaceState fires no hashchange)
  addEventListener('hashchange', () => { if (!openFromHash(idFromHash())) deselect(); });

  // ---------- performance meter (?fps, perfStart() in map.js) ----------
  // frame times, how many frames were drawn, and stats of the last three drags. The SVG meter's per-layer counts
  // (heavy, light, stars) are one count here: every drawn frame draws everything. The frame times are the
  // browser's (its own rAF loop, whether the map draws or not); the drawn frames come from the core's 'frame' event
  function perfStart() {
    const box = h('div', null, null, app), txt = document.createTextNode('');
    box.id = 'perf';
    box.setAttribute('aria-hidden', 'true');
    box.appendChild(txt);
    const ft = [], fd = []; // the last 2 s of frames: their times, and how long after the frame before each came
    const drags = []; // summary lines, newest first
    let raf = 0, last = 0, shownAt = -Infinity, dirty = true, stat = '';
    const col = (vals, w) => vals.map((v, i) => String(v).padStart(w[i])).join('');
    const W_DRAG = [5, 4, 4, 4, 4, 4, 6, 6];
    const HEAD = col(['dur', 'fps', 'p90', 'max', '>33', '>50', 'drawn', 'zoom'], W_DRAG);
    const zoom = () => map.view().k / map.fitK();
    map.on('frame', e => {
      if (!e.drawn) return;
      perf.drawn.push(performance.now());
      if (perf.drag) perf.drag.n++;
    });
    function place() {
      stat = `${innerWidth}×${innerHeight} dpr ${+(devicePixelRatio || 1).toFixed(2)} canvas ${canvas.width}×${canvas.height} aa ${AA ? 1 : 0}`;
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
      const t1 = performance.now() - 1000, a = perf.drawn;
      let k = 0;
      while (k < a.length && a[k] <= t1) k++;
      a.splice(0, k);
      // the slowest and the fastest of the last 10 frames
      const last10 = fd.slice(-10);
      const lo = last10.length ? Math.max(...last10) : 0, hi = last10.length ? Math.min(...last10) : 0;
      const rate = dt => (dt > 0 ? Math.round(1000 / dt) : 0);
      const l10 = `10 fr  min ${rate(lo)} fps (${Math.round(lo)} ms)  max ${rate(hi)} fps (${Math.round(hi)} ms)\n`;
      txt.data = `${n} fps  max ${Math.round(worst)} ms  ×${zoom().toFixed(1)}\n` + l10 +
        `/s  drawn ${a.length}\n${stat}` +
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
      perf.drag = { id: e.pointerId, t0: e.timeStamp, x: e.clientX, y: e.clientY, far: 0, k: zoom(), dts: [], n: 0 };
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
        s.filter(v => v > 33).length, s.filter(v => v > 50).length, d.n, '×' + d.k.toFixed(1)], W_DRAG));
      drags.length = Math.min(drags.length, 3);
      dirty = true;
    };
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
    // after the core's own resize listener (create() above): the canvas has its new size here
    addEventListener('resize', place);
    // a hidden tab gets no frames: the loop stops, and the gap is not taken for one long frame on return
    document.addEventListener('visibilitychange', () => {
      cancelAnimationFrame(raf); raf = 0; last = 0; perf.drag = null;
      if (!document.hidden) raf = requestAnimationFrame(tick);
    });
    place();
    raf = requestAnimationFrame(tick);
  }
  if (perf) perfStart();
})();
