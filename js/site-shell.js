/* Galactic map of SierraBay12: the page around the WebGL map core (js/gl-core.js): hover and pinned cards (drawn by
   js/card.js), the faction highlight, the menu on the left (search, the legend with its filters, the layers), anchors, keys, keyboard
   access to the map, the fallback without WebGL2, the ?fps meter, and the «Редактор карты» button, which loads the editor
   (js/editor.js) only when it is used or the address has ?edit. Talks to the map only through the core's interface.

   ?ref=<version>, ?diff=<version>[&ref=<version>]: the map of another version of the data, for reviewing a submission.
   The review files (js/review-data.js, js/review.js) are loaded first and the map is made with that version's data at
   once, so the published map never shows; when anything fails, the loading screen says what, and no map is made.

   The game mode, for the map's window in the game: on when js/game.js is loaded before this file, and on the site with
   ?game, which loads it. The cards then offer the character's homeworlds, the game opens the wiki, and there is no
   editor and no anchor in the address. ?ref and ?diff go before ?game, and ?game before ?edit.

   For the editor and the review the shell is window.MapShell:
     map                         the map core
     data()                      the map data drawn now (MapData.assemble() of the collections)
     source()                    { schema, col } as loaded from data/*.json, or null when the page has the data inlined
     setData(data)               new map data: the map, the legend, search and the keyboard links follow; the pinned card
                                 stays if its object is still there
     setEditing(on, pick, width) cards, highlights and clicks step aside for the editor, whose panel covers `width` px on
                                 the right; pick(kind, id) is called where
                                 the site would fly to a system and pin its card (search)
     renderCard(box, kind, obj, { pinned, buttons, factions })   a card as the site draws it, into `box`: kind 'node'
                                 (a system) or 'terr'; pinned: links live; buttons: the copy and close buttons;
                                 factions: id -> faction (default: the data's)
     publishedAddress()          the address of the published map: this page without the review and the editor
     mapBox()                    the part of the window where the map is in sight, not under the menu or the editor's
                                 panel: { left, top, right, bottom }, client px; map.flyTo() lands in its middle
     setCardEdge(fn)             fn(x) -> the right edge the cards keep to, client px, for an anchor at x (default: the
                                 window's) */
(async () => {
  'use strict';

  const params = new URLSearchParams(location.search);
  const REVIEW = params.has('ref') || params.has('diff');
  const GAME = !REVIEW && (!!window.MapGame || params.has('game'));

  // ---------- build number in the header ----------
  // the build is main's commit count: tools/build.js writes it into the page (window.MAP_BUILD); the page as it is in the
  // repository has a promise of it there (js/dev-build-number.js)
  (async () => {
    if (REVIEW || GAME) return; // not what is shown: the review panel names the versions, the game has its own package
    const b = await window.MAP_BUILD, el = document.getElementById('build');
    if (!b) return;
    const d = new Date(b.date);
    el.textContent = ' · build ' + b.n;
    el.title = 'commit ' + b.sha + ', ' + d.toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short' });
    el.hidden = false;
  })();

  // the core paints its glyphs once, at start: the page's font must be loaded first
  await (document.fonts && document.fonts.ready);
  const FONT = getComputedStyle(document.documentElement).getPropertyValue('--mono').trim() || 'monospace';

  // the build (tools/build.js) puts the data into the page; the page as it is in the repository loads data/*.json
  let D = window.MAP_DATA, SOURCE = null, review = null;
  if (REVIEW) {
    review = await loadReview();
    if (!review) return; // the loading screen says why
    D = window.MAP_DATA = review.data;
  } else if (!D) {
    SOURCE = await MapData.load('data/');
    D = window.MAP_DATA = MapData.assemble(SOURCE.col, SOURCE.schema);
  }
  if (GAME && !await loadGame()) return;
  const game = GAME ? window.MapGame.create(window.STARMAP_CTX, D) : null;
  if (game) game.page();
  const app = document.getElementById('app');
  const view$ = document.getElementById('view');
  const canvas = document.getElementById('gl');
  const tip = document.getElementById('tip');
  const peek = document.getElementById('peek'); // a second card: other systems hovered while one is pinned
  const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const AA = params.get('aa') !== '0'; // ?aa=0: no multisampling
  let FAC = Object.fromEntries(D.factions.map(f => [f.id, f]));
  let editing = false, pick = null; // the editor is on (setEditing()); where it takes a pick

  // ---------- helpers ----------
  function h(tag, cls, text, parent) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }
  const { TYPE_RU, MULT_RU } = MapCard;
  const wikiUrl = title => MapCard.wikiUrl(title, D.wikiBase);
  // Every way to the wiki comes here: with `e`, a click on a link (a card's, a hidden one's), which the browser follows
  // by itself; without, a click on the map that asks for the article. In the game mode the game opens it
  function openLink(url, e) {
    if (game) { if (e) e.preventDefault(); game.openWiki(url); }
    else if (!e) window.open(url, '_blank', 'noopener');
  }

  // ---------- the menu ----------
  // It opens over the map, which stays where it is; the core only hears what part of it is covered, so that the whole
  // map and what is flown to come into the part in sight. On a narrow window the menu starts closed and is not counted:
  // it closes by itself there
  const NARROW = 720; // as in css/map.css
  const sideBtn = document.getElementById('side-toggle');
  const narrow = () => innerWidth <= NARROW;
  let sideOpen = true, dockWidth = 0; // dockWidth: the editor's panel, on the right
  function setSide(open) {
    sideOpen = open;
    document.body.classList.toggle('side-closed', !open);
    sideBtn.setAttribute('aria-expanded', String(open));
  }
  setSide(!narrow());
  const covered = () => ({ left: sideOpen && !narrow() ? document.getElementById('side').getBoundingClientRect().width : 0, right: dockWidth });

  // input is taken on #view, not the canvas, so a benchmark can dispatch its events there
  const map = MapCore.create(canvas, D, { antialias: AA, input: view$, font: FONT, motion, inset: covered(), ...(game && game.mapOptions) });
  if (!map) { fallback(); loaded(); return; }
  let area; // the part of the window where the map is in sight (mapBox())
  function setArea() {
    const c = covered();
    area = { left: c.left, top: 0, right: innerWidth - c.right, bottom: innerHeight };
    map.setInset(c);
  }
  setArea();
  addEventListener('resize', setArea); // after the core's own, which goes by the panels as they were
  function toggleSide(open) {
    if (open === sideOpen) return;
    setSide(open);
    setArea();
  }
  sideBtn.onclick = () => toggleSide(!sideOpen);
  view$.addEventListener('pointerdown', () => { if (narrow()) toggleSide(false); });
  if (game) game.attach(map, () => { if (pinned) deselect(); else hideTip(); });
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
    h('p', null, game ? game.noMap : 'Ваш браузер не поддерживает WebGL2 или он отключён, поэтому карта не может работать.', box);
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
      else if (game) a.setAttribute('role', 'link'); // Enter works on it there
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

  const linkTo = id => location.href.split('#')[0] + '#' + id;
  // a pinned card gets the copy and close buttons, and its title links to the wiki; in the game mode there is nothing to
  // copy, and a system's card offers its homeworlds
  function fillTip(kind, obj, isPinned, box = tip) {
    renderCard(box, kind, obj, { pinned: isPinned, buttons: isPinned });
  }
  // a card, as the site and the editor's preview draw it (see MapShell at the top)
  function renderCard(box, kind, obj, { pinned, buttons, factions = FAC } = {}) {
    MapCard.render(box, kind, obj, {
      factions, wikiBase: D.wikiBase, pinned, openLink,
      copyLink: buttons && !game ? () => linkTo(obj.id) : null, onClose: buttons ? deselect : null,
      extra: game && kind === 'node' ? game.worlds(obj.id, pinned) : null,
    });
  }
  // Hover intent: the first card appears after a short pause, so sweeping across the map stays quiet; while one is
  // open (or was just closed) the next appears at once, without animation. Cards sit beside their anchor, flipped
  // to stay where the map is in sight
  const SHOW_DELAY = 220, WARM_MS = 450, OUT_MS = 110;
  let tipOn = false, showTimer = 0, hideTimer = 0, lastHidden = -1e9;
  const tipAt = { x: 0, y: 0 };

  // a card tw x th beside its anchor (x, y): below right, flipped where it would leave the window, then kept 8 px
  // inside the top edge and the menu's. ox/oy: the card's corner nearest the anchor; dx/dy: how far the clamp moved it
  const TIP_GAP = 14;
  let cardEdge = () => innerWidth; // the right edge the cards keep to, for an anchor at x (setCardEdge)
  function besideAnchor(x, y, tw, th) {
    let left = x + TIP_GAP, top = y + TIP_GAP, ox = 'left', oy = 'top';
    if (left + tw > cardEdge(x) - 8) { left = x - tw - TIP_GAP; ox = 'right'; }
    if (top + th > innerHeight - 8) { top = y - th - TIP_GAP; oy = 'bottom'; }
    const cl = Math.max(area.left + 8, left), ct = Math.max(8, top);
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
    fillTip('node', a.n, false, peek);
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
    fillTip(kind, obj, true);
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
      fillTip('node', next.n, false);
      hoverHighlight(next.n.faction);
      showTipAtNode(next); // anchored to the system, not the cursor: it stays put while reading
    } else {
      if (pinned) return;
      fillTip('terr', next.t, false);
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
    if (e.ctrlKey || e.metaKey || e.shiftKey) { if (o.url) openLink(o.url); return; }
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
    focusQuietly(o);
  });
  function focusQuietly(o) {
    pressed = o;
    o.link.focus({ preventScroll: true, focusVisible: false });
    pressed = null;
  }
  // the hidden links, clicked from the keyboard (Enter) or by assistive technology
  links.addEventListener('click', e => {
    const a = e.target.closest('a'), o = a && a._o;
    if (!o) return;
    if (editing) { e.preventDefault(); if (o.kind === 'node' && pick) pick('system', o.id); return; }
    if (e.ctrlKey || e.metaKey || e.shiftKey) { if (o.url) openLink(o.url, e); return; } // opens the wiki as a plain link
    e.preventDefault();
    if (e.detail > 1) return;
    if (o.kind === 'node') pinNode(o);
    else focusTerr(o);
    if (game && e.detail === 0 && o === pinned && tip.querySelector('.t-home button')) toHomeworlds(o);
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
    if (o && o === homing) homing = null;
  });

  // ---------- the game mode: to the homeworlds from the keyboard ----------
  // Enter on a system leads on to the homeworlds in its card, which is far down the tab order; closing the card leads
  // back. A homeworld is chosen only where it can be seen: a system outside the window is flown to first. A flight cut
  // short never lands, and one whose system's link has lost the focus meanwhile leaves the focus and the cards alone
  let homing = null; // the system flown to
  const inWindow = (x, y) => x >= area.left && y >= area.top && x <= area.right && y <= area.bottom;
  function toHomeworlds(o, world) { // world: the one to stop at, or the first
    const land = () => {
      pinNode(o);
      const all = [...tip.querySelectorAll('.t-home button')];
      (all.find(b => b.value === world) || all[0]).focus();
    };
    const { x, y } = map.screenOf(o.id);
    if (inWindow(x, y)) { land(); return; }
    unpin();
    homing = o;
    map.flyTo(o.id, 3, 800, () => { if (homing === o) { homing = null; land(); } });
  }
  if (game) {
    links.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      if (e.repeat) { e.preventDefault(); return; } // held down, it would start the flight anew each time
      // the link of a system without an article has no address, and the browser makes no click of Enter on it
      if (e.target.href || e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      e.target.click();
    });
    // the map has been moved since the focus came to the card, and the card is out of the window: back to it first
    tip.addEventListener('keydown', e => {
      if ((e.key !== 'Enter' && e.key !== ' ') || e.defaultPrevented || !pinned || !e.target.closest('.t-home')) return;
      const r = e.target.getBoundingClientRect(), o = pinned;
      if (inWindow(r.x + r.width / 2, r.y + r.height / 2)) return;
      e.preventDefault();
      focusQuietly(o);
      toHomeworlds(o, e.target.value);
    });
  }

  // ---------- legend ----------
  const lgF = document.getElementById('lg-factions');
  function buildLegendFactions() {
    lgF.textContent = '';
    D.factions.forEach(f => {
      const li = h('li', null, null, lgF);
      const b = h('button', null, null, li);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(focusFid === f.id));
      b.title = f.full + ': показать только эту фракцию';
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
  // a marker's icon, 18 x 14 CSS px, drawn by the core
  function markerIcon(marker, parent) {
    const icon = h('canvas', 'marker', null, parent);
    icon.width = Math.round(18 * iconDpr); icon.height = Math.round(14 * iconDpr);
    icon.setAttribute('aria-hidden', 'true');
    const ctx = icon.getContext('2d');
    ctx.setTransform(iconDpr, 0, 0, iconDpr, 9 * iconDpr, 7 * iconDpr);
    MapCore.drawMarker(ctx, Object.assign({ mult: 1 }, marker), FONT);
  }
  TYPE_ROWS.forEach(([key, marker, text]) => {
    const li = h('li', null, null, lgT);
    const b = h('button', null, null, li);
    b.type = 'button';
    b.setAttribute('aria-pressed', 'false');
    b.title = `${text}: показать только такие системы`;
    markerIcon(marker, b);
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

  // ---------- search & deep links ----------
  // The field and the list under it: every system, or those the typed text is found in. The focus stays in the field:
  // the arrow keys walk the list, Enter takes the lit row
  const qi = document.getElementById('q'), list = document.getElementById('sys-list');
  const norm = s => (s || '').toLowerCase().replace(/[’'`.\s-]/g, '').replace(/ё/g, 'е');
  let systems; // { n, keys, row } by name; row: its <li>, made when it is first shown
  let shown = [], lit = null; // the rows in the open list, and the lit one of them
  let typed = false; // the field has typed text, not the name of the system taken last
  function buildSearch() {
    closeList();
    systems = D.nodes.slice().sort((a, b) => a.name.localeCompare(b.name))
      .map(n => ({ n, keys: [norm(n.name), norm(n.ru), n.id.replace(/-/g, '')], row: null }));
  }
  buildSearch();
  // the systems with a key that is the query, then those with one that starts with it, then those with one that has it inside
  function findSystems(q) {
    const s = norm(q);
    if (!s) return [];
    const rank = k => (k === s ? 0 : k.startsWith(s) ? 1 : k.includes(s) ? 2 : 3);
    return systems.map(o => [Math.min(...o.keys.map(rank)), o]).filter(([r]) => r < 3).sort((a, b) => a[0] - b[0]).map(([, o]) => o);
  }
  function makeRow(o) {
    const n = o.n, f = FAC[n.faction], li = h('li');
    li.id = 'sys-' + n.id;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', 'false');
    markerIcon(n, li);
    const names = h('span', 'names', n.name, li);
    if (n.ru && norm(n.ru) !== norm(n.name)) h('span', 'ru', n.ru, names);
    if (f) {
      const chip = h('span', 'chip', null, li);
      chip.style.color = f.color;
      chip.title = f.name;
    }
    li._s = o;
    return li;
  }
  function light(o, scroll) {
    if (lit) lit.row.setAttribute('aria-selected', 'false');
    lit = o || null;
    qi.setAttribute('aria-activedescendant', lit ? lit.row.id : '');
    if (!lit) return;
    lit.row.setAttribute('aria-selected', 'true');
    if (scroll) lit.row.scrollIntoView({ block: 'nearest' });
  }
  function openList() {
    const some = typed && !!norm(qi.value);
    shown = some ? findSystems(qi.value) : systems;
    list.textContent = '';
    for (const o of shown) list.appendChild(o.row || (o.row = makeRow(o)));
    if (!shown.length) {
      const li = h('li', 'none', 'Ничего не найдено', list);
      li.setAttribute('role', 'option');
      li.setAttribute('aria-disabled', 'true');
    }
    list.hidden = false;
    qi.setAttribute('aria-expanded', 'true');
    list.scrollTop = 0;
    light(some ? shown[0] : shown.find(o => o.n.name === qi.value), true);
  }
  function closeList() {
    light(null);
    list.hidden = true;
    qi.setAttribute('aria-expanded', 'false');
  }
  function take(o) {
    qi.value = o.n.name;
    typed = false;
    qi.classList.remove('nf');
    closeList();
    focusNode(o.n);
    qi.blur();
  }
  function focusNode(n, k) {
    if (narrow()) toggleSide(false); // the menu is over the map
    if (editing) { if (pick) pick('system', n.id); return; } // the editor flies there itself
    unpin();
    // pin() writes the anchor on landing; a flight cut short must not leave the previous card's in the address
    if (location.hash !== '#' + n.id) clearHash();
    map.flyTo(n.id, k || 3, 800, () => { const o = NODES.get(n.id); if (o) pinNode(o); }); // setData() may have come meanwhile
  }
  function selectHash(id) {
    if (game) return; // the address in the game's window is nobody's to share
    try { history.replaceState(null, '', '#' + id); } catch (e) { /* file:// may refuse */ }
  }
  function clearHash() {
    if (!location.hash || game) return;
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* ignore */ }
  }
  // also cancels a fly-to on its way: its landing would pin the card again
  function deselect() {
    const from = game && tip.contains(document.activeElement) && pinned;
    map.stop();
    unpin();
    clearHash();
    if (from && from.link) focusQuietly(from);
  }
  document.getElementById('search').addEventListener('submit', e => {
    e.preventDefault();
    const o = lit || findSystems(qi.value)[0];
    if (o) take(o); else qi.classList.add('nf');
  });
  qi.addEventListener('input', () => {
    qi.classList.remove('nf');
    typed = true;
    openList();
  });
  qi.addEventListener('click', () => {
    if (!list.hidden) return;
    if (!typed) qi.select(); // the name of the last one taken: typing replaces it
    openList();
  });
  qi.addEventListener('focusout', () => { closeList(); qi.classList.remove('nf'); });
  qi.addEventListener('keydown', e => {
    if (e.isComposing) return;
    const down = e.key === 'ArrowDown';
    if (e.key === 'Escape' && !list.hidden) closeList();
    else if (!down && e.key !== 'ArrowUp') return;
    else if (list.hidden) openList();
    else if (shown.length) {
      const i = shown.indexOf(lit);
      light(shown.at(down ? (i + 1) % shown.length : Math.max(i, 0) - 1), true); // round the ends
    }
    e.preventDefault();
  });
  const openBtn = document.getElementById('q-open');
  openBtn.addEventListener('click', () => {
    if (!list.hidden) { closeList(); return; }
    qi.focus();
    openList();
  });
  for (const el of [openBtn, list]) el.addEventListener('mousedown', e => e.preventDefault()); // the field keeps the focus
  const rowOf = e => { const li = e.target.closest('li'); return li && li._s; };
  list.addEventListener('pointermove', e => { const o = rowOf(e); if (o && o !== lit) light(o); });
  list.addEventListener('click', e => { const o = rowOf(e); if (o) take(o); });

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
  const fpsBtn = document.getElementById('fps-toggle'); // none in the game mode
  function showFpsBtn(on) {
    if (!fpsBtn) return;
    fpsBtn.setAttribute('aria-pressed', String(on));
    fpsBtn.textContent = on ? 'Скрыть счётчик FPS' : 'Показать счётчик FPS';
  }
  if (fpsBtn) fpsBtn.onclick = () => {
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
    if (e.key === '/') { e.preventDefault(); toggleSide(true); qi.focus(); }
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
    const k = Math.max(map.fitK(), Math.min((area.right - area.left) / (x1 - x0 + 1), (area.bottom - area.top) / (y1 - y0 + 1)) * 0.8);
    unpin();
    if (location.hash !== '#' + g.id) clearHash(); // as in focusNode
    map.flyTo(cx, cy, k, 800, () => { const now = TERR.get(g.id); if (now) pinTerr(now, at); }); // as in focusNode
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
  const fromHash = game ? '' : idFromHash();
  // open the link unless the address changed meanwhile; a link naming nothing is removed from the address
  if (fromHash) setTimeout(() => { if (idFromHash() === fromHash && !openFromHash(fromHash)) clearHash(); }, motion ? 600 : 0);
  // a hash naming nothing closes the card (replaceState fires no hashchange)
  if (!game) addEventListener('hashchange', () => { if (!editing && !openFromHash(idFromHash())) deselect(); });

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

  // ---------- for the editor and the review ----------
  function setData(d) {
    const was = pinned;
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
    if (!was) return;
    const o = (was.kind === 'node' ? NODES : TERR).get(was.id);
    if (!o) clearHash();
    else if (o.kind === 'node') pinNode(o);
    else pinTerr(o, was.at);
  }
  function setEditing(on, onPick, width) {
    editing = !!on;
    pick = onPick || null;
    if (editing) { deselect(); clearHighlight(); setHovered(null); hidePeek(); }
    const v = map.view(), [w, ht] = D.size;
    const whole = Math.abs(v.k - map.fitK()) < 1e-3 && Math.hypot(v.x - w / 2, v.y - ht / 2) < 1;
    dockWidth = editing && width || 0;
    if (editing && innerWidth < 1100) setSide(false);
    setArea();
    if (whole) map.reset(); // the whole map stays whole beside the editor's panel
  }
  window.MapShell = {
    map, data: () => D, source: () => SOURCE, setData, setEditing,
    renderCard, publishedAddress, mapBox: () => area,
    setCardEdge(fn) { cardEdge = fn; },
  };

  if (game) return; // no editor there

  // The review: its panel and highlights over the map just made. No editor here: it works on the published data. Still
  // before the first frame, so a failure leaves the loading screen up, never a map with nothing saying it is a preview
  const edBtn = document.getElementById('editor-btn');
  if (review) {
    edBtn.remove();
    try {
      window.MapReview.start(window.MapShell, review);
    } catch (e) {
      console.error(e);
      startFailed('Не удалось показать эту версию карты.');
    }
    return;
  }

  // The «Редактор карты» button and ?edit: the editor's stylesheet and scripts are loaded only then
  let editorLoad = null;
  function loadEditor() {
    if (editorLoad) return editorLoad;
    editorLoad = loadAssets(window.MAP_EDITOR || {
      css: 'css/editor.css', js: ['js/submission.js', 'js/editor-issues.js', 'js/changes.js', 'js/editor.js'],
    }).then(() => {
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
    h('b', null, 'Вышла новая версия сайта, обновите страницу', box);
    h('p', null, 'Браузер показал сохранённую старую страницу, а файлы редактора на сервере уже новые. После обновления всё заработает.', box);
    const b = h('button', null, 'Обновить', box);
    b.type = 'button';
    b.onclick = () => location.replace(freshAddress('edit'));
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

  // ---------- parts loaded on use: the editor, the review, the game mode ----------
  // Where a part's files are: { css, js: [...] } in window.MAP_EDITOR, MAP_REVIEW and MAP_GAME (tools/build.js writes them
  // into the built page), or the repository's files. The built page names them with their content's hash (editor.<hash>.js): a page
  // kept in a browser's cache after an update asks for files the server no longer has, never for newer ones; and the
  // editor checks the build's id it shares with the page. The page as it is in the repository is the developer's and
  // asks for them afresh each time. A file that does not load rejects with `loadFailed`
  function loadAssets({ css, js }) {
    const fresh = window.MAP_EDITOR ? '' : '?v=' + Date.now().toString(36);
    const add = (tag, attrs, parent, name) => new Promise((ok, fail) => {
      const el = Object.assign(document.createElement(tag), attrs);
      el.onload = ok; el.onerror = () => fail(Object.assign(new Error(name + ': not loaded'), { loadFailed: true }));
      parent.appendChild(el);
    });
    return Promise.all([
      add('link', { rel: 'stylesheet', href: css + fresh }, document.head, css),
      js.reduce((p, src) => p.then(() => add('script', { src: src + fresh }, document.body, src)), Promise.resolve()),
    ]);
  }
  // this address with a fresh query string, which fetches the page itself anew; `flag`: a parameter to have in it
  function freshAddress(flag) {
    const q = new URLSearchParams(location.search);
    q.set('r', Date.now().toString(36));
    if (flag && !q.has(flag)) q.set(flag, '');
    return location.pathname + '?' + q.toString().replace(/=(?=&|$)/g, '') + location.hash;
  }

  // the game mode's files, unless the page came with them; false when the loading screen shows what went wrong
  async function loadGame() {
    try {
      if (!window.MapGame) await loadAssets(window.MAP_GAME || { css: 'css/game.css', js: ['js/game.js', 'js/game-demo.js'] });
      if (!window.MapGame) throw new Error('the game mode did not start');
      return true;
    } catch (e) {
      console.error(e);
      startFailed('Не удалось загрузить игровой режим. Возможно, сайт обновился, а браузер показал сохранённую старую страницу.', true);
      return false;
    }
  }
  // the review's files, then the versions' data: MapReviewData.load()'s result, or null when the loading screen shows
  // what went wrong
  async function loadReview() {
    const say = text => { document.querySelector('#loading p').textContent = text; };
    say('Загрузка версии карты…');
    try {
      await loadAssets(window.MAP_REVIEW || { css: 'css/review.css', js: ['js/changes.js', 'js/review-data.js', 'js/review.js'] });
      const RD = window.MapReviewData;
      if (!RD || !window.MapReview) throw Object.assign(new Error('the review did not start'), { loadFailed: true });
      const q = RD.parse(location.search);
      if (!q || q.error) { startFailed(q ? q.error : 'Не удалось разобрать адрес страницы.'); return null; }
      say(q.diff ? `Загрузка версий ${RD.short(q.diff)} и ${RD.short(q.ref)}…` : `Загрузка версии ${RD.short(q.ref)}…`);
      let schema = window.MAP_SCHEMA; // the site's own, never the version's
      if (!schema) {
        const r = await fetch('data/schema.json', { cache: 'no-cache' });
        if (!r.ok) throw Object.assign(new Error('data/schema.json: ' + r.status), { loadFailed: true });
        schema = await r.json();
      }
      return await RD.load(q, schema);
    } catch (e) {
      console.error(e);
      // a missing file: this page, kept by the browser, is older than the server's files (or the connection is gone)
      if (e.loadFailed) startFailed('Не удалось загрузить просмотр версий. Возможно, сайт обновился, а браузер показал сохранённую старую страницу.', true);
      else startFailed(/[а-яё]/i.test(e.message) ? e.message : 'Не удалось загрузить эту версию карты.');
      return null;
    }
  }
  // the loading screen says why there is no map and stays; `again`: offer to fetch the page anew
  function startFailed(text, again) {
    const box = document.getElementById('loading');
    box.classList.add('failed');
    box.querySelector('p').textContent = text;
    if (again) h('a', null, 'Обновить страницу', box).href = freshAddress();
    h('a', null, 'К опубликованной карте', box).href = publishedAddress();
  }
  // this page without the review, the game mode and the editor
  function publishedAddress() {
    const q = new URLSearchParams(location.search);
    for (const k of ['ref', 'diff', 'game', 'edit', 'issue', 'r']) q.delete(k);
    const s = q.toString().replace(/=(?=&|$)/g, '');
    return location.pathname + (s && '?' + s);
  }
})();
