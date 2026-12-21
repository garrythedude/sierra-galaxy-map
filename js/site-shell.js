/* Galactic map of SierraBay12 — the page around the WebGL map core (js/gl-core.js): hover and pinned cards, the
   faction highlight, the legend with its filters and layer toggles, search, anchors, keys, keyboard access to the map,
   the fallback without WebGL2, the ?fps meter, and the «Редактор» button, which loads the editor (js/editor.js) only
   when it is used or the address has ?edit. Talks to the map only through the core's interface.

   For the editor the shell is window.MapShell:
     map                         the map core
     data()                      the map data drawn now (MapData.assemble() of the collections)
     source()                    { schema, col } as loaded from data/*.json, or null when the page has the data inlined
     setData(data)               new map data: the map, the legend, search and the keyboard links follow
     setEditing(on, pick)        cards, highlights and clicks step aside for the editor; pick(kind, id) is called where
                                 the site would fly to a system and pin its card (search)
     renderCard(box, kind, obj, { pinned, buttons, factions })   a card as the site draws it, into `box`: kind 'node'
                                 (a system) or 'terr'; pinned: links live; buttons: the copy and close buttons;
                                 factions: id -> faction (default: the data's) */
(async () => {
  'use strict';

  // ---------- build number in the header ----------
  // the build is main's commit count: tools/build.js writes it into the page (window.MAP_BUILD); the page as it is
  // in the repository asks GitHub for it instead and keeps the answer for 10 min
  (async () => {
    const el = document.getElementById('build');
    const KEY = 'build-v1', TTL = 10 * 60e3;
    let b = window.MAP_BUILD || null;
    if (!b) try { b = JSON.parse(localStorage.getItem(KEY)); } catch (e) { /* no storage */ }
    if (!window.MAP_BUILD && (!b || Date.now() - b.at > TTL)) {
      try {
        const r = await fetch('https://api.github.com/repos/garrythedude/sierra-galaxy-map/commits?sha=main&per_page=1');
        if (!r.ok) throw r.status;
        const [c] = await r.json();
        const last = /[?&]page=(\d+)>; rel="last"/.exec(r.headers.get('link') || '');
        b = { n: last ? +last[1] : 1, sha: c.sha.slice(0, 7), date: c.commit.committer.date, at: Date.now() };
        try { localStorage.setItem(KEY, JSON.stringify(b)); } catch (e) { /* no storage */ }
      } catch (e) { if (!b) return; } // offline or rate-limited: an older answer, or nothing
    }
    const d = new Date(b.date);
    el.textContent = ' · сборка ' + b.n;
    el.title = 'коммит ' + b.sha + ', ' + d.toLocaleString('ru-RU', { dateStyle: 'long', timeStyle: 'short' });
    el.hidden = false;
  })();

  // the core paints its glyphs once, at start: the page's font must be loaded first
  await (document.fonts && document.fonts.ready);
  const FONT = getComputedStyle(document.documentElement).getPropertyValue('--mono').trim() || 'monospace';

  // the build (tools/build.js) puts the data into the page; the page as it is in the repository loads data/*.json
  let D = window.MAP_DATA, SOURCE = null;
  if (!D) {
    SOURCE = await MapData.load('data/');
    D = window.MAP_DATA = MapData.assemble(SOURCE.col, SOURCE.schema);
  }
  const app = document.getElementById('app');
  const view$ = document.getElementById('view');
  const canvas = document.getElementById('gl');
  const tip = document.getElementById('tip');
  const peek = document.getElementById('peek'); // a second card: other systems hovered while one is pinned
  const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const params = new URLSearchParams(location.search);
  const AA = params.get('aa') !== '0'; // ?aa=0: no multisampling
  let FAC = Object.fromEntries(D.factions.map(f => [f.id, f]));
  let editing = false, pick = null; // the editor is on (setEditing()); where it takes a pick

  const TYPE_RU = {
    populated: 'заселённая', empty: 'пустая', known: 'известная', dead: 'мёртвая',
    blackhole: 'чёрная дыра', gestalt: 'гештальт', unknown: 'местоположение неизвестно',
    capital: 'столица', dyson: 'сфера Дайсона',
  };
  const MULT_RU = { 2: 'двойная', 3: 'тройная' };

  // ---------- helpers ----------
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

  // input is taken on #view, not the canvas, so a benchmark can dispatch its events there
  const map = MapCore.create(canvas, D, { antialias: AA, input: view$, font: FONT, motion });
  if (!map) { fallback(); loaded(); return; }
  map.on('frame', function first(e) {
    if (e.drawn) { map.off('frame', first); loaded(); }
  });
  // the loading screen fades out after the first frame; one showing a failed start (.failed) stays
  function loaded() {
    const box = document.getElementById('loading');
    if (!box || box.classList.contains('failed')) return;
    if (!motion) { box.remove(); return; }
    box.classList.add('done');
    box.addEventListener('transitionend', () => box.remove(), { once: true });
    setTimeout(() => box.remove(), 400); // no transitionend in a background tab
  }
  function fallback() {
    canvas.remove();
    const box = h('div', 'gl-fallback', null, view$);
    h('p', null, 'Ваш браузер не поддерживает WebGL2 или он отключён, поэтому карта не может работать.', box);
  }

  // ?debug: the map's interface in the console as `map`
  if (params.has('debug')) window.map = map;

  // ---------- systems and territories ----------
  // a system { kind: 'node', id, n, url, link } and a territory { kind: 'terr', id, t, url, link, at: the map point
  // its card hangs on }; `link` is its element in the hidden list below
  const order = { independent: 0, special: 2, capital: 3 };
  // the order the core draws markers in, used as the tab order
  let NODES, TERR;
  function indexObjects() {
    const sorted = D.nodes.slice().sort((a, b) => (order[a.kind] || 1) - (order[b.kind] || 1));
    NODES = new Map(sorted.map(n => [n.id, { kind: 'node', id: n.id, n, url: wikiUrl(n.wiki), link: null }]));
    TERR = new Map(D.territories.map(t => [t.id, { kind: 'terr', id: t.id, t, url: wikiUrl(t.wiki), link: null, at: null }]));
  }
  indexObjects();
  const objOf = (kind, id) => (kind === 'system' ? NODES.get(id) : kind === 'territory' ? TERR.get(id) : null) || null;

  // Keyboard access: the canvas has no focusable parts, so a visually hidden list of links stands in for them
  // (territories first, then systems), right after #view in the tab order. A link keeps its wiki address, so a
  // modifier click or a screen reader treats it as a link; keyboard focus lights its system and pins its card
  const links = h('div', 'map-links');
  links.setAttribute('role', 'group');
  links.setAttribute('aria-label', 'Территории и системы карты');
  view$.after(links);
  function buildLinks() {
    links.textContent = '';
    for (const g of TERR.values()) {
      if (!g.url) continue; // a territory without an article gets no link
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
  }
  buildLinks();
  // a focused territory link: a focus ring around its territory's box, kept there as the view moves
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
  let kbd = null; // the system whose link has the keyboard focus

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
  function closeButton(box) {
    const b = h('button', 't-copy t-close', null, box);
    b.type = 'button';
    b.title = CLOSE_TITLE;
    b.setAttribute('aria-label', CLOSE_TITLE);
    b.innerHTML = ICON_CLOSE;
    b.addEventListener('click', () => deselect());
  }

  // a pinned card gets the copy and close buttons, and its title links to the wiki
  function fillTip(kind, obj, url, isPinned, box = tip) {
    return renderCard(box, kind, obj, { pinned: isPinned, buttons: isPinned, url });
  }
  // A card, as the site and the editor's preview draw it (see MapShell at the top). Text only through textContent:
  // the data's texts are plain text, never markup
  function renderCard(box, kind, obj, opts = {}) {
    const isPinned = !!opts.pinned, fac = opts.factions || FAC;
    const url = opts.url !== undefined ? opts.url : wikiUrl(obj.wiki);
    box.textContent = '';
    const f = fac[obj.faction] || fac.independent || { id: 'independent', name: '', full: '', color: '#cfd6e4', desc: '' };
    box.style.setProperty('--tc', kind === 'node' && obj.faction === 'independent' ? '#cfd6e4' : f.color);
    if (opts.buttons) { copyButton(obj.id, box); closeButton(box); }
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
      // a capital is «столица», with its type unless it is a populated one: «столица (местоположение неизвестно)»,
      // «столица · гештальт»
      let ty = TYPE_RU[obj.type] || obj.type;
      if (obj.capital) ty = obj.type === 'populated' ? TYPE_RU.capital : obj.type === 'unknown' ? `${TYPE_RU.capital} (${ty})` : `${TYPE_RU.capital} · ${ty}`;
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
    // the system's populated worlds; on a pinned card those with an article are links
    if (kind === 'node' && obj.worlds && obj.worlds.length) {
      const p = h('p', 't-worlds', null, box);
      h('span', 't-worlds-h', 'Заселённые миры: ', p);
      obj.worlds.forEach((w, i) => {
        if (i) p.append(' • ');
        const u = wikiUrl(w.wiki);
        if (u) {
          const a = h('a', null, w.name, p);
          a.href = u; a.target = '_blank'; a.rel = 'noopener';
          a.title = wikiTitle(w.wiki);
          if (!isPinned) a.tabIndex = -1;
        } else {
          h('span', null, w.name, p);
        }
      });
    }
    const foot = h('div', 't-foot', null, box);
    // the wiki link is on a hover card too; it becomes clickable once the card is pinned
    if (url) {
      const a = h('a', 't-wiki', 'Открыть на вики ↗', foot);
      a.href = url; a.target = '_blank'; a.rel = 'noopener';
      if (!isPinned) a.tabIndex = -1;
      h('div', 't-src', wikiTitle(obj.wiki), foot);
    } else {
      h('div', null, 'Отдельной статьи в вики пока нет', foot);
    }
    return foot;
  }
  // Hover intent: the first card appears after a short pause, so sweeping across the map stays quiet; while one is
  // open (or was just closed) the next appears at once, without animation. Cards sit beside their anchor, flipped
  // to stay inside the window
  const SHOW_DELAY = 220, WARM_MS = 450, OUT_MS = 110;
  let tipOn = false, showTimer = 0, hideTimer = 0, lastHidden = -1e9;
  const tipAt = { x: 0, y: 0 };

  // a card tw x th beside its anchor (x, y): below right, flipped where it would leave the window, then kept 8 px
  // inside the top and left edges. ox/oy: the card's corner nearest the anchor; dx/dy: how far the clamp moved it
  const TIP_GAP = 14;
  function besideAnchor(x, y, tw, th) {
    let left = x + TIP_GAP, top = y + TIP_GAP, ox = 'left', oy = 'top';
    if (left + tw > innerWidth - 8) { left = x - tw - TIP_GAP; ox = 'right'; }
    if (top + th > innerHeight - 8) { top = y - th - TIP_GAP; oy = 'bottom'; }
    const cl = Math.max(8, left), ct = Math.max(8, top);
    return { left: cl, top: ct, ox, oy, dx: cl - left, dy: ct - top };
  }
  // a pinned card picks its side once and keeps it while the map pans, rather than jumping to the other side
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
  // while a card is pinned, a hovered system shows its card in a second box that follows the hover rules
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
  // the pinned system or territory stays lit, also through a legend filter
  function setActive(o) { map.select(o && (o.kind === 'node' ? { system: o.id } : { territory: o.id })); }
  // the systems lit besides the pinned one: hovered and keyboard-focused
  function setLit() { map.highlight({ systems: [hovered, kbd].filter(Boolean).map(o => o.id) }); }
  function unpin() {
    hidePeek();
    if (pinned) setActive(null);
    pinned = null;
    lockedPlace = null;
    tip.classList.remove('pinned');
    closeTip();
  }
  // the faction highlight: the core draws and fades the tint, the shell decides when
  let hlTimer = 0, hlFid = null; // hlFid: the faction lit now
  function highlight(fid) {
    clearTimeout(hlTimer); hlTimer = 0;
    hlFid = fid;
    map.highlight({ faction: fid });
  }
  // hover intent: a pointer only passing over a system or territory must not flash its whole faction
  const HL_DELAY = 120;
  function hoverHighlight(fid) {
    clearTimeout(hlTimer); hlTimer = 0;
    if (fid === hlFid) return; // from a territory onto one of its own systems, or back: stays lit
    hlTimer = setTimeout(() => highlight(fid), HL_DELAY);
  }
  function clearHighlight() {
    clearTimeout(hlTimer); hlTimer = 0;
    hlFid = null;
    map.highlight({ faction: null });
  }
  // the pointer left a territory or system: the highlight goes a moment later, so what it moved onto can keep it
  function releaseHighlight() {
    clearTimeout(hlTimer);
    hlTimer = setTimeout(clearHighlight, 40);
  }

  // a card's anchor on screen, [x, y]: the system's marker, or where its territory was clicked (`at`)
  function anchorOf(o) {
    const p = o.kind === 'node' ? map.screenOf(o.id) : map.mapToScreen(o.at.x, o.at.y);
    return [p.x + 6, p.y + 6];
  }
  function positionTipAtNode(o) { placeTip(...anchorOf(o)); }
  function showTipAtNode(o, immediate) { showTip(...anchorOf(o), immediate); }
  // cards and the territory ring follow the map as it moves
  map.on('view', () => {
    if (pinned || hovered) positionTipAtNode(pinned || hovered);
    if (peekNode) placePeek();
    if (ringed) placeRing();
  });
  // pin the card of a system (kind 'node') or of a territory (kind 'terr', `at`: where it was clicked)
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
  // what is under the pointer, told by the core when it changes (never while a drag or pinch moves the map)
  let over = null;
  map.on('hover', e => {
    if (editing) { over = null; return; } // the editor shows its own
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
      showTipAtNode(next); // anchored to the system, not the cursor: it stays put while reading
    } else {
      if (pinned) return;
      fillTip('terr', next.t, next.url);
      hoverHighlight(next.t.faction);
      showTip(e.clientX, e.clientY);
    }
  });
  // a territory's hover card follows the pointer
  view$.addEventListener('pointermove', e => {
    if (over && over.kind === 'terr' && !pinned && !isTouch(e) && !hovered) placeTip(e.clientX, e.clientY);
  });
  function setHovered(o) {
    if (hovered === o) return;
    hovered = o;
    setLit();
  }

  // A click on a system or territory pins its card and puts its anchor into the address; with Ctrl, Cmd or Shift it
  // opens the wiki instead. A click on empty space closes the card
  map.on('click', e => {
    if (editing) return; // the editor's
    const o = objOf(e.kind, e.id);
    if (!o) { deselect(); return; }
    if (e.ctrlKey || e.metaKey || e.shiftKey) { if (o.url) window.open(o.url, '_blank', 'noopener'); return; }
    if (e.detail > 1) return;
    if (o.kind === 'node') pinNode(o);
    else if (e.detail === 0) focusTerr(o); // a click with no position
    else pinTerr(o, { x: e.x, y: e.y });
  });
  // A press on a system or territory focuses its hidden link, so Tab continues from there. Without :focus-visible,
  // which would pin the card (focusin below); `pressed` covers browsers that ignore focusVisible
  let pressed = null;
  view$.addEventListener('mousedown', e => {
    if (e.button !== 0 || editing) return;
    const hit = map.hitAt(e.clientX, e.clientY), o = objOf(hit.kind, hit.id);
    if (!o || !o.link || o.link.hidden) return;
    e.preventDefault();
    pressed = o;
    o.link.focus({ preventScroll: true, focusVisible: false });
    pressed = null;
  });
  // the hidden links, clicked from the keyboard (Enter) or by assistive technology
  links.addEventListener('click', e => {
    const a = e.target.closest('a'), o = a && a._o;
    if (!o) return;
    if (editing) { e.preventDefault(); if (o.kind === 'node' && pick) pick('system', o.id); return; }
    if (e.ctrlKey || e.metaKey || e.shiftKey) return; // a modifier click opens the wiki as a plain link
    e.preventDefault();
    if (e.detail > 1) return;
    if (o.kind === 'node') pinNode(o);
    else focusTerr(o);
  });
  // keyboard focus on a system lights it and pins its card; on a territory, shows the focus ring
  links.addEventListener('focusin', e => {
    const o = e.target._o;
    if (!o || o === pressed || editing || !e.target.matches(':focus-visible')) return;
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
  function buildLegendFactions() {
    lgF.textContent = '';
    D.factions.forEach(f => {
      const li = h('li', null, null, lgF);
      const b = h('button', null, null, li);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(focusFid === f.id));
      b.title = f.full + ' — показать только эту фракцию';
      const chip = h('span', 'chip', null, b);
      chip.style.color = f.color;
      b.append(f.name);
      b.onclick = () => setFocus(focusFid === f.id ? null : f.id);
      b._fid = f.id;
    });
  }
  // Two legend filters, a faction and a kind of system: a system stays lit only if it passes both. The faction
  // filter also keeps its territories and flag lit; the core steps back the rest
  let focusFid = null; // the faction filter
  let typeFilter = null; // key into TYPE_FILTERS
  buildLegendFactions();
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
  // the legend rows and the kind filter: [key, the icon's marker, text, predicate]; texts shared with the cards.
  // «столица» is the trait: every capital, whatever its type (the gestalt Dionaea, the unlocated A'Neech)
  const TYPE_ROWS = [
    ['populated', { type: 'populated' }, TYPE_RU.populated, n => n.type === 'populated'],
    ['empty', { type: 'empty' }, TYPE_RU.empty, n => n.type === 'empty'],
    ['known', { type: 'known' }, TYPE_RU.known, n => n.type === 'known'],
    ['dead', { type: 'dead' }, TYPE_RU.dead, n => n.type === 'dead'],
    ['double', { type: 'known', mult: 2 }, MULT_RU[2], n => n.mult === 2],
    ['triple', { type: 'known', mult: 3 }, MULT_RU[3], n => n.mult === 3],
    ['capital', { type: 'populated', capital: true }, TYPE_RU.capital, n => !!n.capital],
    ['gestalt', { type: 'gestalt' }, TYPE_RU.gestalt, n => n.type === 'gestalt'],
    ['dyson', { type: 'dyson' }, TYPE_RU.dyson, n => !!n.dyson],
    ['blackhole', { type: 'blackhole' }, TYPE_RU.blackhole, n => n.type === 'blackhole'],
  ];
  const TYPE_FILTERS = Object.fromEntries(TYPE_ROWS.map(r => [r[0], r[3]]));
  const lgT = document.getElementById('lg-types');
  const iconDpr = devicePixelRatio || 1;
  TYPE_ROWS.forEach(([key, marker, text]) => {
    const li = h('li', null, null, lgT);
    const b = h('button', null, null, li);
    b.type = 'button';
    b.setAttribute('aria-pressed', 'false');
    b.title = `${text} — показать только такие системы`;
    // the marker's icon, 18 x 14 CSS px, drawn by the core
    const icon = h('canvas', null, null, b);
    icon.width = Math.round(18 * iconDpr); icon.height = Math.round(14 * iconDpr);
    icon.setAttribute('aria-hidden', 'true');
    const ctx = icon.getContext('2d');
    ctx.setTransform(iconDpr, 0, 0, iconDpr, 9 * iconDpr, 7 * iconDpr);
    MapCore.drawMarker(ctx, Object.assign({ mult: 1 }, marker), FONT);
    b.append(text);
    b.onclick = () => setTypeFilter(typeFilter === key ? null : key);
    b._key = key;
  });
  // the «Слои» toggles; «границы» also takes the territories' links out of the tab order
  let territoriesOn = true;
  document.querySelectorAll('.toggles input').forEach(inp => {
    inp.addEventListener('change', () => {
      map.setLayers({ [inp.dataset.layer]: inp.checked });
      if (inp.dataset.layer !== 'territories') return;
      territoriesOn = inp.checked;
      for (const g of TERR.values()) if (g.link) g.link.hidden = !territoriesOn;
      // closes a territory's card, pinned or still flying in from a link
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
  // findNode walks byName's order too: a tie goes to the option listed first
  let byName, searchKeys, optionValues;
  function buildSearch() {
    byName = D.nodes.slice().sort((a, b) => a.name.localeCompare(b.name));
    dl.textContent = '';
    byName.forEach(n => {
      const o = document.createElement('option');
      o.value = n.ru && norm(n.ru) !== norm(n.name) ? `${n.name} — ${n.ru}` : n.name;
      dl.appendChild(o);
    });
    searchKeys = byName.map(n => [norm(n.name), norm(n.ru), n.id.replace(/-/g, '')]);
    optionValues = new Set([...dl.options].map(o => o.value));
  }
  buildSearch();
  // an exact key wins at once; else the shortest key that starts with the query; else the shortest that contains it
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
    if (editing) { if (pick) pick('system', n.id); return; } // the editor flies there itself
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
  // also cancels a fly-to on its way: its landing would pin the card again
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
    if (optionValues.has(qi.value)) { const n = findNode(qi.value); if (n) focusNode(n); }
  });

  // about
  const about = document.getElementById('about');
  document.getElementById('about-btn').onclick = () => (about.showModal ? about.showModal() : about.setAttribute('open', ''));
  // a click on the backdrop closes it: the backdrop's clicks come to the dialog itself, outside its box. Both ends
  // of the click must be outside, so a text selection dragged out of the card does not close it
  let downOutside = false;
  const outside = e => {
    const r = about.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  about.addEventListener('pointerdown', e => { downOutside = e.target === about && outside(e); });
  about.addEventListener('click', e => {
    if (downOutside && e.target === about && outside(e) && about.close) about.close();
    downOutside = false;
  });
  // the FPS meter's switch: it writes ?fps into the address, so the link with the meter on can be shared
  const fpsBtn = document.getElementById('fps-toggle');
  function showFpsBtn(on) {
    fpsBtn.setAttribute('aria-pressed', String(on));
    fpsBtn.textContent = on ? 'Скрыть счётчик FPS' : 'Показать счётчик FPS';
  }
  fpsBtn.onclick = () => {
    const on = fpsBtn.getAttribute('aria-pressed') !== 'true';
    const q = location.search.slice(1).split('&').filter(s => s && s.split('=')[0] !== 'fps');
    if (on) q.push('fps');
    try { history.replaceState(null, '', location.pathname + (q.length ? '?' + q.join('&') : '') + location.hash); } catch (e) { /* file:// may refuse */ }
    setPerf(on);
    showFpsBtn(on);
  };

  // keyboard
  addEventListener('keydown', e => {
    // not while About is open, nor with Ctrl/Cmd/Alt (page zoom, history); Shift is allowed (`+` is Shift+= on many
    // layouts). Autofill can send a keydown without a key
    if (about.hasAttribute('open') || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || typeof e.key !== 'string') return;
    if (e.target === qi) { if (e.key === 'Escape') qi.blur(); return; }
    // typing in a field (the editor's panels) is not a command to the map
    if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable]')) return;
    if (editing && e.key === 'Escape') return; // the editor's
    const v = map.view();
    if (e.key === '/') { e.preventDefault(); qi.focus(); }
    else if (e.key === '+' || e.key === '=') map.flyTo(v.x, v.y, v.k * 1.5, 250);
    else if (e.key === '-' || e.key === '_') map.flyTo(v.x, v.y, v.k / 1.5, 250);
    else if (e.key === '0') map.reset();
    else if (e.key === 'Escape') { deselect(); setTypeFilter(null); setFocus(null); }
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
    try { raw = decodeURIComponent(raw); } catch (e) { /* a malformed escape: keep the raw text */ }
    return raw.toLowerCase();
  };
  // returns whether the id opened a card; with «границы» off a territory is ignored
  function openFromHash(id) {
    if (editing) return false;
    if (NODES.has(id)) focusNode(NODES.get(id).n);
    else if (TERR.has(id) && territoriesOn) focusTerr(TERR.get(id));
    else return false;
    return true;
  }
  const fromHash = idFromHash();
  // open the link unless the address changed meanwhile; a link naming nothing is removed from the address
  if (fromHash) setTimeout(() => { if (idFromHash() === fromHash && !openFromHash(fromHash)) clearHash(); }, motion ? 600 : 0);
  // a hash naming nothing closes the card (replaceState fires no hashchange)
  addEventListener('hashchange', () => { if (!editing && !openFromHash(idFromHash())) deselect(); });

  // ---------- performance meter (?fps, or its switch in About) ----------
  // browser frame times (its own rAF loop), frames the core drew, and stats of the last three drags.
  // Made on first use; switched off, it is hidden and its loop stops
  let perfCtl = null;
  function setPerf(on) {
    if (on && !perfCtl) perfCtl = perfStart();
    if (perfCtl) perfCtl.set(on);
  }
  function perfStart() {
    const perf = { drawn: [], drag: null };
    let on = false;
    const box = h('div', null, null, app), txt = document.createTextNode('');
    box.hidden = true;
    box.id = 'perf';
    box.setAttribute('aria-hidden', 'true');
    box.appendChild(txt);
    const ft = [], fd = []; // the last 2 s of frames: their times, and the gap before each
    const drags = []; // summary lines, newest first
    let raf = 0, last = 0, shownAt = -Infinity, dirty = true, stat = '';
    const col = (vals, w) => vals.map((v, i) => String(v).padStart(w[i])).join('');
    const W_DRAG = [5, 4, 4, 4, 4, 4, 6, 6];
    const HEAD = col(['dur', 'fps', 'p90', 'max', '>33', '>50', 'drawn', 'zoom'], W_DRAG);
    const zoom = () => map.view().k / map.fitK();
    map.on('frame', e => {
      if (!on || !e.drawn) return;
      perf.drawn.push(performance.now());
      if (perf.drag) perf.drag.n++;
    });
    function place() {
      stat = `${innerWidth}×${innerHeight} dpr ${+(devicePixelRatio || 1).toFixed(2)} canvas ${canvas.width}×${canvas.height} aa ${AA ? 1 : 0}`;
      // under the header, whatever its height (it wraps on a narrow window)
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
      if (!on || !e.isPrimary || e.button !== 0 && e.pointerType === 'mouse') return;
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
    addEventListener('resize', () => { if (on) place(); }); // registered after the core's: the canvas has its new size
    // a hidden tab gets no frames: the loop stops, and the gap is not taken for one long frame on return
    function run() {
      cancelAnimationFrame(raf); raf = 0; last = 0; perf.drag = null;
      if (on && !document.hidden) raf = requestAnimationFrame(tick);
    }
    document.addEventListener('visibilitychange', run);
    return {
      set(v) {
        if (v === on) return;
        on = v;
        box.hidden = !on;
        if (on) { ft.length = fd.length = perf.drawn.length = 0; place(); }
        run();
      },
    };
  }
  if (params.has('fps')) setPerf(true);
  showFpsBtn(params.has('fps'));

  // ---------- for the editor ----------
  function setData(d) {
    D = window.MAP_DATA = d;
    FAC = Object.fromEntries(D.factions.map(f => [f.id, f]));
    unpin();
    indexObjects();
    buildLinks();
    for (const g of TERR.values()) if (g.link) g.link.hidden = !territoriesOn;
    if (focusFid && !FAC[focusFid]) focusFid = null;
    buildLegendFactions();
    buildSearch();
    map.setData(D);
    applyFilters();
  }
  function setEditing(on, onPick) {
    editing = !!on;
    pick = onPick || null;
    if (editing) { deselect(); clearHighlight(); setHovered(null); hidePeek(); }
  }
  window.MapShell = {
    map, data: () => D, source: () => SOURCE, setData, setEditing,
    renderCard: (box, kind, obj, opts) => renderCard(box, kind, obj, opts),
  };

  // The «Редактор» button and ?edit: the editor's stylesheet and scripts are loaded only then. Where they are:
  // window.MAP_EDITOR (tools/build.js writes it into the built page), or the repository's files
  const edBtn = document.getElementById('editor-btn');
  // The built page names them with their content's hash (editor.<hash>.js): a page kept in a browser's cache after an
  // update asks for files the server no longer has, never for newer ones; and the editor checks the build's id it
  // shares with the page. The page as it is in the repository is the developer's and asks for them afresh each time
  const fresh = '?v=' + Date.now().toString(36);
  const EDITOR = window.MAP_EDITOR || {
    css: 'css/editor.css' + fresh,
    js: ['js/submission.js', 'js/editor-issues.js', 'js/editor.js'].map(src => src + fresh),
  };
  let editorLoad = null;
  function loadEditor() {
    if (editorLoad) return editorLoad;
    const css = new Promise((ok, fail) => {
      const l = document.createElement('link');
      l.rel = 'stylesheet'; l.href = EDITOR.css;
      l.onload = ok; l.onerror = () => fail(Object.assign(new Error(EDITOR.css + ': not loaded'), { loadFailed: true }));
      document.head.appendChild(l);
    });
    const js = EDITOR.js.reduce((p, src) => p.then(() => new Promise((ok, fail) => {
      const sc = document.createElement('script');
      sc.src = src;
      sc.onload = ok; sc.onerror = () => fail(Object.assign(new Error(src + ': not loaded'), { loadFailed: true }));
      document.body.appendChild(sc);
    })), Promise.resolve());
    editorLoad = Promise.all([css, js]).then(() => {
      if (!window.MapEditor || typeof window.MapEditor.start !== 'function') throw Object.assign(new Error('the editor did not start'), { stale: true });
      return window.MapEditor.start(window.MapShell);
    });
    editorLoad.catch(e => {
      console.error(e);
      editorLoad = null;
      edBtn.disabled = false;
      // a missing file or a version mix: the page itself is older than the server's files
      if (e.stale || e.loadFailed) staleNotice();
      else alert('Не удалось загрузить редактор: ' + e.message);
    });
    return editorLoad;
  }
  // «the site was updated»: the page from the browser's cache is older than the files on the server. Reloading with a
  // fresh query string fetches the page itself anew; ?edit stays
  function staleNotice() {
    if (document.getElementById('stale')) return;
    const box = h('div', 'panel stale-notice', null, app);
    box.id = 'stale';
    box.setAttribute('role', 'alertdialog');
    h('b', null, 'Сайт обновился — обновите страницу', box);
    h('p', null, 'Браузер показал сохранённую старую страницу, а файлы редактора на сервере уже новые. После обновления всё заработает.', box);
    const b = h('button', null, 'Обновить', box);
    b.type = 'button';
    b.onclick = () => {
      const q = new URLSearchParams(location.search);
      q.set('r', Date.now().toString(36));
      if (!q.has('edit')) q.set('edit', '');
      location.replace(location.pathname + '?' + q.toString().replace(/=(?=&|$)/g, '') + location.hash);
    };
    b.focus();
  }
  function openEditor() {
    edBtn.disabled = true;
    if (!params.has('edit')) {
      try { history.replaceState(null, '', location.pathname + (location.search ? location.search + '&' : '?') + 'edit' + location.hash); } catch (e) { /* file:// may refuse */ }
    }
    loadEditor();
  }
  edBtn.onclick = openEditor;
  if (params.has('edit')) openEditor();
})();
