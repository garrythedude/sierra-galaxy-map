/* Galactic map of SierraBay12 — the review of another version of the map (?ref, ?diff): the panel that names the
   versions and lists the changes, the «Было / Стало» switch and the highlights over the map. Loaded by js/site-shell.js
   only when the address asks for it; the data comes ready from js/review-data.js.

   MapReview.start(shell, result)   shell: window.MapShell; result: what MapReviewData.load() gave

   The versions' data is anybody's: it goes into the page only through textContent and fillText.

   The highlights, on a canvas over the map's own, redrawn when the view moves. Colour is never the only cue:
     green +, red −, yellow ~   added, removed, changed, the sign in a small disc by each
     solid / dashed             the object is / is not on the map shown now («Было» or «Стало»)
     a ring around a system, two lines along a gateway (one dashed when it is not there), a territory's outline: where
     it is the same in both versions thin, where it differs bold; a moved system has a dashed line from its old place */
(() => {
  'use strict';

  const REPO = 'https://github.com/garrythedude/sierra-galaxy-map/';
  const COLOR = { add: '#54ff65', remove: '#ff5a66', change: '#ffd800' };
  const HALO = '#05060a';
  const RING_R = 10, BADGE_R = 7, PULSE_MS = 800;
  const NARROW = 720, SHORT = 560; // css/review.css has the same limits

  function h(tag, cls, text, parent) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }
  const boxOf = pts => {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of pts) { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); }
    return b;
  };
  // An outline (rings) split into runs of edges that the outline in the other version (`other`, or null) has too
  // (`same`) and that it has not (`diff`); at: where its sign goes, the first edge that differs or else its top
  const edgeKey = (a, b) => (a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]) ? `${a}|${b}` : `${b}|${a}`);
  function outlineParts(rings, other) {
    const has = new Set();
    for (const q of other || []) q.forEach((p, i) => has.add(edgeKey(p, q[(i + 1) % q.length])));
    const same = [], diff = [];
    let at = null;
    for (const q of rings) {
      let run = null, kind = null;
      q.forEach((a, i) => {
        const b = q[(i + 1) % q.length], to = has.has(edgeKey(a, b)) ? same : diff;
        if (to !== kind) { run = [a]; to.push(run); kind = to; }
        run.push(b);
        if (other && to === diff && !at) at = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      });
    }
    return { same, diff, at: at || rings[0].reduce((t, p) => (p[1] < t[1] ? p : t)) };
  }

  // two long texts -> [how much they share at the start, at the end], in whole words: the part that differs stands out
  function sharedEnds(a, b) {
    const n = Math.min(a.length, b.length);
    if (n < 40) return [0, 0];
    let i = 0, j = 0;
    const gap = (s, k) => k <= 0 || k >= s.length || /\s/.test(s[k - 1]) || /\s/.test(s[k]); // between words
    while (i < n && a[i] === b[i]) i++;
    while (!gap(a, i) || !gap(b, i)) i--;
    while (j < n - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
    while (!gap(a, a.length - j) || !gap(b, b.length - j)) j--;
    return [i, j];
  }

  function start(shell, result) {
    const { map } = shell, { changes, marks } = result;
    const RD = window.MapReviewData;
    const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    const comparing = result.diff !== null;
    const S = { base: false, on: true, sel: -1, pulseAt: 0 }; // base: «Было» is shown; sel: the change picked in the list

    // ---------- the panel ----------
    const heading = comparing ? 'Сравнение версий' : 'Просмотр версии';
    document.title = `${heading} ${RD.short(result.ref)} — ${document.title}`;
    document.body.classList.add('rv-on');
    const panel = h('aside', 'panel rv-panel');
    panel.setAttribute('aria-label', heading);
    const header = document.querySelector('header.top');
    header.after(panel);

    const head = h('div', 'rv-head', null, panel);
    const toggle = h('button', 'rv-toggle', null, h('h2', null, null, head));
    toggle.type = 'button';
    toggle.textContent = heading;
    toggle.setAttribute('aria-controls', 'rv-body');
    h('p', 'rv-note', 'Предпросмотр, не опубликованная карта', head);
    const body = h('div', 'rv-body', null, panel);
    body.id = 'rv-body';
    function setOpen(open) {
      toggle.setAttribute('aria-expanded', String(open));
      body.hidden = !open;
    }
    toggle.onclick = () => setOpen(body.hidden);
    setOpen(innerWidth > NARROW && innerHeight > SHORT);

    if (changes.length) {
      const row = h('div', 'rv-row', null, head);
      const counts = h('ul', 'rv-counts', null, row);
      for (const [op, sign, text] of [['add', '+', 'добавлено'], ['remove', '−', 'удалено'], ['change', '~', 'изменено']]) {
        const n = changes.filter(c => (c.op === 'order' ? 'change' : c.op) === op).length;
        const li = h('li', op + (n ? '' : ' none'), null, counts);
        h('b', null, sign + n, li);
        h('span', null, ' ' + text, li);
      }
      const sw = h('div', 'rv-switch', null, row);
      sw.setAttribute('role', 'radiogroup');
      sw.setAttribute('aria-label', 'Какая версия на карте');
      for (const [base, text] of [[true, 'Было'], [false, 'Стало']]) {
        const label = h('label', null, null, sw), inp = h('input', null, null, label);
        inp.type = 'radio';
        inp.name = 'rv-version';
        inp.checked = base === S.base;
        h('span', null, text, label);
        inp.onchange = () => {
          S.base = base;
          shell.setData(base ? result.baseData : result.data);
          draw();
        };
      }
    }

    const versions = h('dl', 'rv-versions', null, body);
    const version = (label, ref) => {
      h('dt', null, label, versions);
      const a = h('a', null, RD.short(ref), h('dd', null, null, versions));
      a.href = REPO + (/^[0-9a-f]{40}$/i.test(ref) ? 'commit/' : 'tree/') + ref.split('/').map(encodeURIComponent).join('/');
      a.target = '_blank'; a.rel = 'noopener';
      a.title = ref + ' — на GitHub';
    };
    if (comparing) version('Было', result.diff);
    version(comparing ? 'Стало' : 'Версия', result.ref);
    h('a', 'rv-published', 'К опубликованной карте', body).href = shell.publishedAddress();

    if (comparing && !changes.length) h('p', 'rv-empty', 'Отличий в данных карты нет.', body);
    if (marks.length) {
      const label = h('label', 'rv-check', null, body), inp = h('input', null, null, label);
      inp.type = 'checkbox';
      inp.checked = true;
      label.append('подсветка на карте');
      inp.onchange = () => { S.on = inp.checked; draw(); };
    }

    // the changes; one with something to see on the map is a button that shows it
    const markOf = new Map(marks.map(m => [m.change, m]));
    const buttons = [];
    if (changes.length) {
      const list = h('ul', 'rv-list', null, body);
      changes.forEach((c, i) => {
        const li = h('li', 'rv-change ' + c.op, null, list);
        const seen = markOf.has(i);
        const b = h(seen ? 'button' : 'div', 'rv-title', null, li);
        h('span', 'rv-sign', c.sign, b).setAttribute('aria-hidden', 'true');
        const words = h('span', null, null, b);
        h('span', 'rv-kind', c.kind + ' ', words);
        h('b', null, c.title, words);
        if (c.verb) h('span', 'rv-verb', ' ' + c.verb, words);
        const rows = (c.rows || []).concat(c.details || []);
        if (rows.length) fillRows(h('dl', 'rv-rows', null, li), rows);
        if (!seen) return;
        b.type = 'button';
        b.title = 'Показать на карте';
        buttons[i] = b;
        li.classList.add('seen');
        li.addEventListener('click', () => {
          if (b.contains(document.activeElement) || getSelection().isCollapsed) show(i); // not when selecting the text
        });
      });
    }
    function fillRows(dl, rows) {
      for (const r of rows) {
        const row = h('div', r.text != null ? 'rv-line' : null, null, dl);
        if (r.label) h('dt', null, r.label, row);
        if (r.text != null) { h('dd', null, r.text, row); continue; }
        const [i, j] = sharedEnds(r.from, r.to);
        for (const [cls, was, text] of [['rv-from', 'было: ', r.from], ['rv-to', 'стало: ', r.to]]) {
          const dd = h('dd', cls, null, row), end = text.length - j;
          h('span', 'rv-sr', was, dd);
          if (i) h('span', 'rv-shared', text.slice(0, i), dd);
          dd.append(text.slice(i, end));
          if (j) h('span', 'rv-shared', text.slice(end), dd);
        }
      }
    }

    // ---------- to a change ----------
    // the part of the window the panels leave free, client px
    function freeRect() {
      const F = { l: 0, r: innerWidth, t: header.getBoundingClientRect().bottom, b: innerHeight };
      const p = panel.getBoundingClientRect(), lg = document.getElementById('legend').getBoundingClientRect();
      const wide = innerWidth > NARROW;
      if (wide && !body.hidden) F.r = p.left; else F.t = p.bottom;
      if (wide && !document.getElementById('legend-body').hidden) F.l = lg.right; else F.b = lg.top;
      return F.r - F.l < 120 || F.b - F.t < 120 ? { l: 0, r: innerWidth, t: 0, b: innerHeight } : F;
    }
    // the cards open beside the panel, not over it
    shell.setCardEdge(x => {
      const p = innerWidth > NARROW && !body.hidden ? panel.getBoundingClientRect().left : innerWidth;
      return x < p ? p : innerWidth;
    });
    function show(i) {
      select(i);
      const b = markOf.get(i).box;
      const F = freeRect(), w = F.r - F.l, ht = F.b - F.t, pad = Math.min(60, w / 6, ht / 6);
      const fit = Math.min((w - 2 * pad) / Math.max(b[2] - b[0], 1e-6), (ht - 2 * pad) / Math.max(b[3] - b[1], 1e-6));
      const k = Math.max(map.fitK() * 0.8, Math.min(fit, 4));
      map.flyTo((b[0] + b[2]) / 2 + (innerWidth / 2 - (F.l + F.r) / 2) / k, (b[1] + b[3]) / 2 + (innerHeight / 2 - (F.t + F.b) / 2) / k, k, 600,
        () => { if (S.sel === i && motion) { S.pulseAt = performance.now(); drawSoon(); } });
    }
    function select(i) {
      if (buttons[S.sel]) { buttons[S.sel].removeAttribute('aria-current'); buttons[S.sel].parentNode.classList.remove('on'); }
      S.sel = i;
      S.pulseAt = 0;
      if (buttons[i]) { buttons[i].setAttribute('aria-current', 'true'); buttons[i].parentNode.classList.add('on'); }
      drawSoon();
    }
    map.on('click', e => { if (!e.kind) select(-1); });
    addEventListener('keydown', e => { if (e.key === 'Escape' && !e.defaultPrevented) select(-1); });

    // ---------- the highlights ----------
    const layers = {};
    document.querySelectorAll('.toggles input').forEach(inp => {
      layers[inp.dataset.layer] = inp.checked;
      inp.addEventListener('change', () => { layers[inp.dataset.layer] = inp.checked; drawSoon(); });
    });

    // the marks as separate items, with what drawing needs worked out once
    const points = [], lines = [], rings = [];
    for (const m of marks) {
      const c = changes[m.change], obj = c.to || c.from, own = { change: m.change };
      for (const p of m.points) points.push({ ...own, ...p, id: c.key });
      for (const l of m.lines) lines.push({ ...own, ...l, ids: [obj.a, obj.b] });
      m.rings.forEach((r, i) => {
        // an outline before (remove) is followed by the same territory's outline after (change): one sign for both, on
        // the new outline unless only the old one has edges of its own
        const next = m.rings[i + 1], prev = m.rings[i - 1];
        const other = r.op === 'remove' && next && next.op === 'change' ? next : r.op === 'change' && prev && prev.op === 'remove' ? prev : null;
        // a change that left the outline alone (a text, the faction's colour): all of it is the same
        const it = { ...own, ...r, ...outlineParts(r.rings, other ? other.rings : r.op === 'change' ? r.rings : null), pair: !!other, sign: true, box: boxOf(r.rings.flat()) };
        if (other && r.op === 'change') {
          const old = rings[rings.length - 1];
          it.sign = it.diff.length > 0;
          old.sign = !it.sign;
        }
        rings.push(it);
      });
    }

    const ov = h('canvas', 'rv-overlay');
    ov.setAttribute('aria-hidden', 'true');
    document.getElementById('view').after(ov);
    const c = ov.getContext('2d');
    const FONT = getComputedStyle(document.documentElement).getPropertyValue('--mono').trim() || 'monospace';
    let raf = 0;
    function drawSoon() { if (!raf) raf = requestAnimationFrame(draw); }

    function draw() {
      cancelAnimationFrame(raf); raf = 0;
      const W = innerWidth, H = innerHeight, r = devicePixelRatio || 1;
      const pw = Math.round(W * r), ph = Math.round(H * r);
      if (ov.width !== pw || ov.height !== ph) { ov.width = pw; ov.height = ph; }
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, pw, ph);
      if (!S.on || !marks.length) return;
      c.setTransform(r, 0, 0, r, 0, 0);
      c.lineJoin = 'round';

      const o = map.mapToScreen(0, 0), k = map.view().k;
      const X = x => o.x + x * k, Y = y => o.y + y * k;
      const offBox = (x0, y0, x1, y1, m) => Math.max(x0, x1) < -m || Math.min(x0, x1) > W + m || Math.max(y0, y1) < -m || Math.min(y0, y1) > H + m;
      // whether an object of this op is on the map shown now
      const shown = op => op !== (S.base ? 'add' : 'remove');
      // the core spreads close pairs of systems apart sideways: a mark goes where the marker is drawn
      const at = (x, y, id) => {
        const p = { x: X(x), y: Y(y) }, s = id && map.screenOf(id);
        if (!s) return p;
        const q = { x: s.x + k / 2, y: s.y + k / 2 }; // screenOf() leaves out the half unit markers are drawn at
        return Math.abs(q.y - p.y) < 1 && Math.abs(q.x - p.x) < 16 ? q : p;
      };
      const stroke = (color, w, alpha, dash) => {
        c.globalAlpha = alpha; c.strokeStyle = color; c.lineWidth = w; c.setLineDash(dash || []); c.stroke();
      };
      // the current path: a dark halo, for the selected change a white edge, then the colour
      const path = (it, color, w, dash, alpha = 1) => {
        const on = it.change === S.sel, a = it.indirect && !on ? alpha * 0.6 : alpha;
        if (on) { stroke(HALO, w + 5, 0.7); stroke('#ffffff', w + 2.5, 0.9, dash); stroke(color, w + 0.5, 1, dash); return; }
        stroke(HALO, w + 3, 0.7 * a);
        stroke(color, w, a, dash);
      };
      const badges = [];
      const badge = (x, y, it) => { if (!offBox(x, y, x, y, 10)) badges.push([x, y, it]); };

      const drawRing = it => {
        if (offBox(X(it.box[0]), Y(it.box[1]), X(it.box[2]), Y(it.box[3]), 10)) return;
        const color = COLOR[it.op], here = it.pair ? (it.op === 'remove') === S.base : shown(it.op), dash = here ? null : [7, 5];
        const trace = runs => {
          c.beginPath();
          for (const run of runs) run.forEach((p, i) => { if (i) c.lineTo(X(p[0]), Y(p[1])); else c.moveTo(X(p[0]), Y(p[1])); });
        };
        if (it.op !== 'change' && !it.pair) { // a whole territory came or went: tinted too
          trace(it.rings);
          c.globalAlpha = 0.1; c.fillStyle = color; c.fill('evenodd');
        }
        // the edges both versions have: once, a thin line between the two lines of the map's border
        if (it.same.length && here) {
          trace(it.same);
          const on = it.change === S.sel;
          if (on) stroke(HALO, 5, 0.6);
          stroke(COLOR.change, on ? 2 : 1.2, it.indirect && !on ? 0.5 : 0.85);
        }
        if (it.diff.length) { trace(it.diff); path(it, color, 2.6, dash); }
        if (it.sign) badge(X(it.at[0]), Y(it.at[1]), it);
      };
      const drawLine = it => {
        const a = at(it.a[0], it.a[1], it.ids[0]), b = at(it.b[0], it.b[1], it.ids[1]);
        if (offBox(a.x, a.y, b.x, b.y, 12)) return;
        const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1, ux = dx / L, uy = dy / L;
        const cut = Math.min(11, L / 4); // clear of the systems' markers
        c.beginPath();
        for (const g of shown(it.op) ? [-5, 5] : [0]) {
          c.moveTo(a.x + ux * cut - uy * g, a.y + uy * cut + ux * g);
          c.lineTo(b.x - ux * cut - uy * g, b.y - uy * cut + ux * g);
        }
        path(it, COLOR[it.op], shown(it.op) ? 1.6 : 2, shown(it.op) ? null : [6, 5]);
        badge((a.x + b.x) / 2, (a.y + b.y) / 2, it);
      };
      const ghostNames = k > 2 || points.length <= 40;
      // a great many systems far out: smaller rings, the signs when zoomed in
      const dense = points.length > 100 && k < 1.5, R = dense ? 8 : RING_R;
      const drawPoint = it => {
        const now = at(it.x, it.y, it.id), old = it.from ? at(it.from[0], it.from[1], it.id) : now;
        if (offBox(now.x, now.y, old.x, old.y, 80)) return;
        const color = COLOR[it.op], arc = (p, rad) => { c.beginPath(); c.arc(p.x, p.y, rad, 0, 2 * Math.PI); };
        // thin, so that it hides neither the marker inside nor the name right by it; the selected one's white edge is outside
        const circle = (p, rad, dash, w) => {
          arc(p, rad); stroke(HALO, w + 2.4, 0.7); stroke(color, w, 1, dash);
          if (it.change === S.sel && rad === R) { arc(p, rad + 2.6); stroke('#ffffff', 1.4, 1); }
        };
        let here = now, there = null;
        if (it.from) {
          here = S.base ? old : now; there = S.base ? now : old;
          const dx = now.x - old.x, dy = now.y - old.y, L = Math.hypot(dx, dy);
          if (L > R + 10) { // from the old place to the new one, with an arrowhead at the new
            const ux = dx / L, uy = dy / L, r0 = S.base ? R : 6, r1 = (S.base ? 6 : R) + 2;
            const ex = now.x - ux * r1, ey = now.y - uy * r1;
            c.beginPath();
            c.moveTo(old.x + ux * r0, old.y + uy * r0); c.lineTo(ex, ey);
            path(it, color, 1.6, [5, 4]);
            c.beginPath();
            c.moveTo(ex - ux * 7 - uy * 4, ey - uy * 7 + ux * 4); c.lineTo(ex, ey); c.lineTo(ex - ux * 7 + uy * 4, ey - uy * 7 - ux * 4);
            path(it, color, 1.6);
          }
          circle(there, 5, [3, 3], 1.5);
        }
        const real = it.from || shown(it.op);
        circle(here, R, real ? null : [5, 4], 1.8);
        if (it.change === S.sel && S.pulseAt) {
          const t = (performance.now() - S.pulseAt) / PULSE_MS;
          if (t < 1) { arc(here, R + 26 * t); stroke(color, 2, 1 - t); }
        }
        if (!dense || it.change === S.sel) badge(here.x + R + BADGE_R + 1, here.y, it);
        // the name of a system that is not on the map now
        if (real || !it.name || !(ghostNames || it.change === S.sel)) return;
        c.globalAlpha = 1; c.setLineDash([]);
        c.font = `600 12px ${FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle';
        const y = here.y + R + 12, w = c.measureText(it.name).width / 2 + 2;
        c.strokeStyle = HALO; c.lineWidth = 4; c.strokeText(it.name, here.x, y);
        c.fillStyle = color; c.fillText(it.name, here.x, y);
        if (it.op === 'remove') { c.beginPath(); c.moveTo(here.x - w, y); c.lineTo(here.x + w, y); c.lineWidth = 1.4; c.strokeStyle = color; c.stroke(); }
      };
      // the selected change last, over the others
      const each = (items, fn) => {
        for (const it of items) if (it.change !== S.sel) fn(it);
        for (const it of items) if (it.change === S.sel) fn(it);
      };
      if (layers.territories !== false) each(rings, drawRing);
      if (layers.gateways !== false) each(lines, drawLine);
      each(points, drawPoint);

      for (const [x, y, it] of badges) {
        const color = COLOR[it.op === 'remove' && it.pair ? 'change' : it.op], op = it.pair ? 'change' : it.op, on = it.change === S.sel;
        c.globalAlpha = 1; c.setLineDash([]);
        c.beginPath(); c.arc(x, y, BADGE_R, 0, 2 * Math.PI);
        c.fillStyle = on ? color : HALO; c.fill();
        c.strokeStyle = on ? '#ffffff' : color; c.lineWidth = 1.4; c.stroke();
        c.beginPath();
        if (op === 'change') { c.moveTo(x - 3.6, y + 1); c.bezierCurveTo(x - 1.6, y - 3.4, x + 1.6, y + 3.4, x + 3.6, y - 1); } else { c.moveTo(x - 3.5, y); c.lineTo(x + 3.5, y); }
        if (op === 'add') { c.moveTo(x, y - 3.5); c.lineTo(x, y + 3.5); }
        c.strokeStyle = on ? HALO : color; c.lineWidth = 1.8; c.stroke();
      }
      c.globalAlpha = 1;
      if (S.pulseAt) { if (performance.now() - S.pulseAt < PULSE_MS) drawSoon(); else S.pulseAt = 0; }
    }

    // the panel hangs under the header, whatever its height (it wraps on a narrow window)
    function place() { document.body.style.setProperty('--rv-top', Math.round(header.getBoundingClientRect().bottom + 8) + 'px'); }
    map.on('view', draw); // within the map's own frame, so the marks do not lag behind it
    addEventListener('resize', () => { place(); drawSoon(); });
    (function watchDpr() { // another screen or browser zoom
      matchMedia(`(resolution: ${devicePixelRatio || 1}dppx)`).addEventListener('change', () => { drawSoon(); watchDpr(); }, { once: true });
    })();
    place();
    drawSoon();
  }

  window.MapReview = { start };
})();
