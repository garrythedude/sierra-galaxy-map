/* Galactic map of SierraBay12 — the map editor: systems, gateways, boundaries, factions and the cards' texts, on the
   site's own WebGL map. Loaded by js/site-shell.js only when the «Редактор» button is used or the address has
   ?edit; needs js/geometry.js and js/data.js (MapGeometry, MapData) and the shell (window.MapShell).

   What it keeps: the version the draft started from (`base`) and the edited one (`col`), both as the collections of
   data/*.json (MapData.fromFiles). Every edit makes a new `col` with only the changed objects replaced, so undo and
   redo keep whole versions cheaply, and MapData.diff(base, col) gives the changes per object and field: the panel
   «что изменено» and the change set of a submission. The draft (both versions and the changelog)
   is saved in localStorage and exported as a file; its data is always written as MapData.toFiles() writes it.

   The map: every change goes to the map through MapShell.setData(MapData.assemble(col)); a dragged system moves
   through the core's cheap path (moveSystem), a dragged border vertex through setTerritoryRings (with the territories
   that follow it along a frontier), and either is written once it is let go. What the core does not draw (the
   rubber band of the gateway tool, magnets, errors) is drawn on a 2D canvas over it.

   UI texts are Russian; MapData's checks give a Russian message (format(e, 'ru')). */
(() => {
  'use strict';

  const DRAFT_KEY = 'galaxy-map-editor-draft-v1';
  const AUTHOR_KEY = 'galaxy-map-cl-author';
  const TAGS_KEY = 'galaxy-map-cl-tags-v1';
  const TAGS_URL = 'https://raw.githubusercontent.com/SierraBay/SierraBay12/dev-sierra/tools/changelog/tags.yml';
  // SierraBay12's tools/changelog/tags.yml as of 2026-12-14: used when the file cannot be fetched
  const TAGS_FALLBACK = {
    tags: ['bugfix', 'wip', 'tweak', 'soundadd', 'sounddel', 'rscdel', 'rscadd', 'imageadd', 'imagedel', 'maptweak', 'spellcheck', 'experiment', 'balance', 'admin'],
    defaults: ['fixed a few things', 'implemented wip things', 'tweaked a few things', 'added a new sound thingy', 'removed an old sound thingy',
      'removed old things', 'added new things', 'added some icons and images', 'deleted some icons and images', 'edited some maps',
      'fixed a few typos', 'implemented experiment things', 'rebalanced something', 'messed with admin stuff'],
  };
  const TAG_RU = {
    rscadd: 'добавлено', rscdel: 'удалено', tweak: 'изменено', maptweak: 'карта', spellcheck: 'опечатки', bugfix: 'исправление',
    balance: 'баланс', experiment: 'эксперимент', wip: 'в работе', soundadd: 'звук +', sounddel: 'звук −', imageadd: 'спрайты +',
    imagedel: 'спрайты −', admin: 'админка',
  };
  // magnets, CSS px on screen (rescaled by the zoom: the same feel at any zoom); capture at R, release at 1.3 R
  const MAG = { system: 24, point: 10, release: 1.3 };
  const NEAR_SYSTEM = 3; // a gateway passing closer than this (map units) to a third system: a warning hint
  const GW_HIT = 5; // CSS px: a click this close to a gateway's line selects it
  const KIND_RU = { working: 'рабочий', closed: 'закрытый', unstable: 'нестабильный' };
  // gateways' status colours, as the map draws them but at full strength (the map dims the unstable ones), and their
  // dashes scaled up for a line drawn thicker over the map's own (a selected or hovered gateway)
  const GW_COLOR = { working: '#9a7cff', closed: '#ff4650', unstable: '#ffb020' };
  const GW_DASH = { working: [4, 4], closed: [4, 4], unstable: [4, 7] };
  const TYPE_RU = {
    populated: 'заселённая', empty: 'пустая', known: 'известная', dead: 'мёртвая', blackhole: 'чёрная дыра',
    gestalt: 'гештальт', unknown: 'местоположение неизвестно',
  };
  const MULT_RU = { 1: 'одиночная', 2: 'двойная', 3: 'тройная' };
  const LABEL_RU = { a: 'над системой', b: 'под системой' };
  const COLL_RU = { systems: 'Система', gateways: 'Гейтвей', stubs: 'Обрывающийся гейтвей', factions: 'Фракция', territories: 'Территория' };

  // ---------- magnets for a border's vertex: a pure engine (no DOM, no editor state) ----------
  // Used by a dragged vertex (and a new one from an edge's middle) and by the drawing of a new territory (stage 3c).
  // A guide is a line the point may stick to: { kind, key (stable between pointer moves: the hysteresis), label, p,
  // d (unit direction), t0, t1 (the part that holds: p + t d for t0 <= t <= t1, ±Infinity for a whole line), anchor
  // (a direction's vertex), src ([a, b]: the edge a parallel runs along) }. A point target (`close`: the first vertex
  // of a ring being drawn): { kind, key, label, p }. Kinds, best first:
  const MAG_PRI = { close: 1, cross: 2, parallel: 3, dir: 4, edge: 5, grid: 6 };
  const MAG_DIRS = [0, 45, 90, 135];
  const Magnets = {
    line(kind, key, label, p, d, t0 = -Infinity, t1 = Infinity, extra) {
      const L = Math.hypot(d[0], d[1]) || 1;
      return Object.assign({ kind, key, label, p, d: [d[0] / L, d[1] / L], t0, t1 }, extra);
    },
    // The parallels at `gap` outside a territory's rings, one per edge, a little longer than the edge (`ext` past
    // either end, so that two of them meet at a corner); `inside(p)`: is p inside the territory
    parallels(id, rings, gap, label, inside, ext = 3 * gap) {
      const out = [];
      rings.forEach((r, ri) => r.forEach((a, i) => {
        const b = r[(i + 1) % r.length], d = [b[0] - a[0], b[1] - a[1]], L = Math.hypot(d[0], d[1]);
        if (L < 1e-9) return;
        let n = [-d[1] / L, d[0] / L];
        const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        if (inside([m[0] + n[0] * 0.05, m[1] + n[1] * 0.05])) n = [-n[0], -n[1]];
        out.push(Magnets.line('parallel', `par:${id}:${ri}:${i}`, label, [a[0] + n[0] * gap, a[1] + n[1] * gap], d, -ext, L + ext, { src: [a, b], owner: id }));
      }));
      return out;
    },
    // 0°, 45°, 90°, 135° through each anchor (the neighbouring vertices of the one being placed)
    directions(anchors) {
      const out = [];
      anchors.forEach((a, i) => {
        if (a) for (const deg of MAG_DIRS) {
          const rad = deg * Math.PI / 180;
          out.push(Magnets.line('dir', `dir:${i}:${deg}`, `${deg}°`, a, [Math.cos(rad), Math.sin(rad)], -Infinity, Infinity, { anchor: a }));
        }
      });
      return out;
    },
    // the point of a line's holding part nearest q
    project(g, q) {
      const t = Math.max(g.t0, Math.min(g.t1, (q[0] - g.p[0]) * g.d[0] + (q[1] - g.p[1]) * g.d[1]));
      return [g.p[0] + t * g.d[0], g.p[1] + t * g.d[1]];
    },
    mapEdges(W, H) {
      const l = 'край карты';
      return [Magnets.line('edge', 'edge:l', l, [0, 0], [0, 1], 0, H), Magnets.line('edge', 'edge:r', l, [W, 0], [0, 1], 0, H),
        Magnets.line('edge', 'edge:t', l, [0, 0], [1, 0], 0, W), Magnets.line('edge', 'edge:b', l, [0, H], [1, 0], 0, W)];
    },
    // Where the point `want` (map units) sticks. o: { lines, points, scale (px per map unit), R (px), release (the
    // keep radius is R * release), keep (the key it stuck to last time), grid (step), slide ({ p, d }: the point stays
    // on this line, only crossings with it count) }. Every target within reach, best first (by kind, then nearest):
    // [{ p, kind, key, label, guides: [lines involved], dist }]; empty: nothing within reach. The caller takes the
    // first one its own hard rules allow
    snap(want, o) {
      const r = o.R / o.scale, rk = r * (o.release || 1), keep = o.keep;
      const reach = key => (key === keep ? rk : r);
      const at = (g, t) => [g.p[0] + t * g.d[0], g.p[1] + t * g.d[1]];
      const tOf = (g, q) => (q[0] - g.p[0]) * g.d[0] + (q[1] - g.p[1]) * g.d[1];
      const holds = (g, t) => t >= g.t0 - 1e-9 && t <= g.t1 + 1e-9;
      const dist = q => Math.hypot(q[0] - want[0], q[1] - want[1]);
      const cross = (g, h) => { // where two lines meet: [x, y] on both their holding parts, or null
        const den = g.d[0] * h.d[1] - g.d[1] * h.d[0];
        if (Math.abs(den) < 1e-9) return null;
        const t = ((h.p[0] - g.p[0]) * h.d[1] - (h.p[1] - g.p[1]) * h.d[0]) / den, q = at(g, t);
        return holds(g, t) && holds(h, tOf(h, q)) ? q : null;
      };
      // along a line at 0°, 45°, 90° or 135°, the grid too: x on the grid (y on an upright line), when its step is
      // within reach
      const onGrid = (g, q) => {
        const G = o.grid, ax = Math.abs(g.d[0]), ay = Math.abs(g.d[1]);
        if (!G || G > r || !(ax < 1e-9 || ay < 1e-9 || Math.abs(ax - ay) < 1e-9)) return q;
        const x = ax < 1e-9 ? q[0] : Math.round(q[0] / G) * G, t = ax < 1e-9 ? (Math.round(q[1] / G) * G - g.p[1]) / g.d[1] : (x - g.p[0]) / g.d[0];
        return holds(g, t) ? at(g, t) : q;
      };
      const out = [], lines = o.lines || [];
      for (const pt of o.points || []) { const d = dist(pt.p); if (d <= reach(pt.key)) out.push({ p: pt.p, kind: pt.kind, key: pt.key, label: pt.label, guides: [], dist: d }); }
      if (o.slide) { // on a line already: where the guides cross it
        const s = Magnets.line('slide', 'slide', '', o.slide.p, o.slide.d);
        for (const g of lines) {
          const q = cross(s, g);
          if (q) { const d = dist(q); if (d <= reach(g.key)) out.push({ p: q, kind: g.kind, key: g.key, label: g.label, guides: [g], dist: d }); }
        }
      } else {
        const near = [];
        for (const g of lines) {
          const t = tOf(g, want);
          if (!holds(g, t)) continue;
          const q = at(g, t), d = dist(q);
          if (d > rk) continue;
          near.push(g);
          if (d <= reach(g.key)) out.push({ p: onGrid(g, q), kind: g.kind, key: g.key, label: g.label, guides: [g], dist: d });
        }
        for (let i = 0; i < near.length; i++) for (let j = i + 1; j < near.length; j++) {
          const g = near[i], h = near[j];
          if (g.anchor && g.anchor === h.anchor) continue; // two directions through one vertex meet at the vertex
          const q = cross(g, h);
          if (!q) continue;
          const key = `${g.key}×${h.key}`, d = dist(q);
          // two guides named alike are named once (a neighbour's two parallels: its corner)
          const label = g.label !== h.label ? `${g.label} × ${h.label}` : g.owner && g.owner === h.owner ? `${g.label} (угол)` : g.label;
          if (d <= reach(key)) out.push({ p: q, kind: 'cross', key, label, guides: [g, h], dist: d });
        }
        if (o.grid) {
          const q = [Math.round(want[0] / o.grid) * o.grid, Math.round(want[1] / o.grid) * o.grid], d = dist(q);
          if (d <= r) out.push({ p: q, kind: 'grid', key: 'grid', label: `сетка ${String(o.grid).replace('.', ',')}`, guides: [], dist: d });
        }
      }
      return out.sort((a, b) => MAG_PRI[a.kind] - MAG_PRI[b.kind] || a.dist - b.dist);
    },
  };

  let started = false;
  // A page and an editor from different versions of the site must not work together (a browser can keep an old page
  // in its cache while the server has the new editor): start() refuses with an error marked `stale`, and the shell
  // asks to reload the page
  const stale = msg => Object.assign(new Error('the page and the editor are from different versions: ' + msg), { stale: true });
  // what this editor needs from the page; a page without it is older
  const NEEDS = {
    MapData: ['load', 'fromFiles', 'toFiles', 'validate', 'assemble', 'diff', 'keyOf', 'upgrade', 'markerKind', 'wikiPages', 'wikiKept', 'normalizeWiki', 'ringChanges'],
    MapShell: ['setData', 'setEditing', 'renderCard', 'source', 'data'],
    map: ['setData', 'moveSystem', 'setTerritoryRings', 'setPress', 'toMap', 'screenOf', 'hitAt'],
    MapGeometry: ['ringsMeet', 'segmentsMeet', 'pointInShape', 'ringLayout', 'frontierMake', 'frontierSplit'],
    MapSubmission: ['merge', 'create', 'encode', 'parse', 'validateChangelog'],
    MapEditorIssues: ['load', 'latest', 'resolve', 'form'],
  };
  function checkVersion(shell) {
    // the built page and the editor carry the build's id (tools/build.js); the page in the repository carries none
    const want = window.MAP_EDITOR && window.MAP_EDITOR.build, have = window.MAP_EDITOR_BUILD;
    if ((want || have) && want !== have) throw stale(`page build ${want || '(none)'}, editor build ${have || '(none)'}`);
    const objs = { MapData: window.MapData, MapShell: shell, map: shell && shell.map, MapGeometry: window.MapGeometry,
      MapSubmission: window.MapSubmission, MapEditorIssues: window.MapEditorIssues };
    for (const [name, fns] of Object.entries(NEEDS)) {
      const missing = fns.filter(f => !objs[name] || typeof objs[name][f] !== 'function');
      if (missing.length) throw stale(`${name} has no ${missing.join(', ')}`);
    }
  }

  async function start(shell) {
    if (started) return;
    checkVersion(shell);
    started = true;
    const MD = window.MapData, GEO = window.MapGeometry, map = shell.map;
    const GH = window.MapEditorIssues, SUB = window.MapSubmission;
    // the data as published: from the shell (the page in the repository), the built page's bundle, or data/
    let src = shell.source();
    if (!src && window.MAP_SOURCE) src = { schema: window.MAP_SOURCE.schema, col: MD.fromFiles(window.MAP_SOURCE.files, window.MAP_SOURCE.schema) };
    if (!src) src = await MD.load('data/');
    const schema = src.schema, GEOM = schema.geometry, [MW, MH] = schema.map.size;
    const SPEC = schema.files;
    const clone = v => JSON.parse(JSON.stringify(v));
    // the collections in their stored form (key order, sorting): what a draft and an export hold
    const filesOf = col => Object.fromEntries(Object.entries(MD.toFiles(col, schema)).map(([f, t]) => [f, JSON.parse(t)]));
    const canon = col => MD.fromFiles(filesOf(col), schema);
    const site = canon(clone(src.col));
    // the published data always passes the checks: errors in it mean pieces of two versions of the site
    const v0 = MD.validate(site, schema);
    if (v0.errors.length) { started = false; throw stale(`the site's own data fails ${v0.errors.length} checks, e.g. ${MD.format(v0.errors[0])}`); }
    document.body.classList.add('ed-on');
    const siteKey = JSON.stringify(filesOf(site));
    // the published site takes submissions only while the bot is on (tools/build.js); from the sources, always
    const canSubmit = !window.MAP_SOURCE || window.MAP_SOURCE.submissions === true;
    const siteSha = GH.sha(window.MAP_SOURCE?.sha) ? window.MAP_SOURCE.sha : null;

    // ---------- state ----------
    const S = {
      base: site, col: site, sel: null, tool: 'select', gwKind: 'working', tab: 'object',
      baseSha: siteSha, pair: null, // pair = { issue, pr, head }, the loaded PR commit (not its moving branch)
      changelog: { author: '', title: '', lines: [] },
      baseStale: false, // the draft started from another version of the data than the site has now
    };
    const hist = { undo: [], redo: [], merge: null };
    let issues = { errors: [], warnings: [] };

    // ---------- small helpers ----------
    const len = MD.len;
    const cut = (s, n) => [...s].slice(0, n).join('');
    const round = v => Math.round(v / GEOM.precision) * GEOM.precision;
    const fix = v => +round(v).toFixed(2);
    const snap = v => +(Math.round(v / GEOM.grid) * GEOM.grid).toFixed(2);
    const patch = (o, p) => {
      const n = Object.assign({}, o);
      for (const k of Object.keys(p)) { if (p[k] === undefined) delete n[k]; else n[k] = p[k]; }
      return n;
    };
    function h(tag, props, ...kids) {
      const e = document.createElement(tag);
      for (const [k, v] of Object.entries(props || {})) {
        if (v == null || v === false) continue;
        if (k === 'class') e.className = v;
        else if (k === 'text') e.textContent = v;
        else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
        else if (k in e && typeof v !== 'string') e[k] = v;
        else e.setAttribute(k, v === true ? '' : v);
      }
      for (const c of kids.flat()) if (c != null && c !== false) e.append(c);
      return e;
    }
    // lookups over the current version, made again when it changes
    let IX = null;
    function ix() {
      if (IX && IX.col === S.col) return IX;
      IX = {
        col: S.col,
        sys: new Map(S.col.systems.map(s => [s.id, s])),
        fac: new Map(S.col.factions.map(f => [f.id, f])),
        terr: new Map(S.col.territories.map(t => [t.id, t])),
        gw: new Map(S.col.gateways.map(g => [MD.keyOf('gateways', g), g])),
        stub: new Map(S.col.stubs.map(g => [MD.keyOf('stubs', g), g])),
      };
      return IX;
    }
    const baseIx = (() => {
      let b = null, m = null;
      return () => {
        if (b !== S.base) { b = S.base; m = Object.fromEntries(MD.COLLECTIONS.map(n => [n, new Map((S.base[n] || []).map(o => [MD.keyOf(n, o), o]))])); }
        return m;
      };
    })();
    // was this link ({ name, id, title }) there when the draft started? Broken, it is then a warning, not an error
    const wikiKept = (() => {
      let b = null, kept = null;
      return l => {
        if (b !== S.base) { b = S.base; kept = MD.wikiKept(b, schema); }
        return kept(l);
      };
    })();
    const sysName = id => (ix().sys.get(id) || { name: id }).name;
    const facName = id => (ix().fac.get(id) || { name: id }).name;
    const gwName = g => `${sysName(g.a)} — ${sysName(g.b)}`;
    // territories' rings with the frontiers expanded, for «which territory is this point in»
    let ringsCache = { t: null, r: null };
    function rings() {
      if (ringsCache.t !== S.col.territories) {
        let r = null;
        try { r = MD.territoryRings(S.col, schema); } catch (e) { r = null; }
        ringsCache = { t: S.col.territories, r };
      }
      return ringsCache.r;
    }
    function homeOf(x, y) {
      const r = rings();
      if (!r) return null;
      return S.col.territories.find(t => !t.dashed && r[t.id] && GEO.pointInShape([x, y], r[t.id])) || null;
    }

    // ---------- borders: a territory's rings as stored and as drawn ----------
    // A ring as stored holds vertices ([x, y] or [x, y, "label"]) and follow elements ({ follow, from, to }: a stretch
    // that runs parallel to a neighbour's border, see js/geometry.js). Ring 0 is the outline, the rest are holes
    const ringsOf = t => [t.points, ...(t.holes || [])];
    const withRing = (t, r, raw) => (r ? patch(t, { holes: t.holes.map((h0, i) => (i === r - 1 ? raw : h0)) }) : patch(t, { points: raw }));
    const terrName = id => { const t = ix().terr.get(id); return t ? t.name || t.id : id; };
    // territories whose rings follow territory `id` somewhere
    const followersOf = id => S.col.territories.filter(t => t.id !== id && ringsOf(t).some(r => r.some(p => GEO.isFollow(p) && p.follow === id)));
    // the territories whose frontier rests on territory id's vertex labelled `label` (it cannot be removed while they do)
    const labelUsers = (id, label) => S.col.territories.filter(t => ringsOf(t).some(r => r.some(p => GEO.isFollow(p) && p.follow === id && (p.from === label || p.to === label))));
    // One ring as drawn: { pts: its points with the frontiers expanded, at: raw index -> index in pts (vertices; -1 for a
    // follow element), runs: [{ k, start, count, master }]: a follow element's corners are pts[start .. start + count - 1] }.
    // null when a frontier is broken
    function layoutRing(raw, byId, ownerId) {
      try { return GEO.ringLayout(raw, byId, GEOM.gap, ownerId); } catch (e) { return null; }
    }
    // the territories by id, with `t` (and `more`: territories changing with it) in place of the ones with their ids
    const byIdWith = (t, more) => { const m = {}; for (const x of S.col.territories) m[x.id] = x; for (const x of [t].concat(more || [])) if (x) m[x.id] = x; return m; };
    // A territory's shape as it would be with `t` in place of the one with its id: its rings and those of the territories
    // following it, expanded and checked (no ring crosses itself, no two vertices in one place, the frontiers hold).
    // { ok: true, rings: { id: [outline, ...holes] } } as the map core takes them, or { ok: false, why } in Russian.
    // With env (gapEnv()): the space to the other territories too (gapCheck()). more: territories that change with t
    // (a frontier's master getting its labels)
    function shapeCheck(t, env, more) {
      const byId = byIdWith(t, more), out = {};
      for (const u of [t, ...followersOf(t.id)]) {
        const rs = [];
        for (const [i, raw] of ringsOf(u).entries()) {
          let pts;
          try { pts = GEO.expandRing(raw, byId, GEOM.gap, u.id); } catch (e) { return { ok: false, why: e.ru || e.message }; }
          const what = u.id !== t.id ? `граница «${u.name}»` : i ? `вырез ${i}` : 'контур';
          if (pts.length < 3) return { ok: false, why: `${what}: меньше 3 вершин` };
          if (pts.some((p, j) => { const q = pts[(j + 1) % pts.length]; return Math.abs(p[0] - q[0]) < 1e-6 && Math.abs(p[1] - q[1]) < 1e-6; })) return { ok: false, why: `${what}: две вершины в одной точке` };
          if (GEO.selfCrossings(pts).length) return { ok: false, why: `${what} пересёк${u.id !== t.id ? 'ла' : ''} бы сам${u.id !== t.id ? 'у' : ''} себя` };
          rs.push(pts);
        }
        const hw = holesWhy(rs);
        if (hw) return { ok: false, why: u.id !== t.id ? `граница «${u.name}»: ${hw}` : hw };
        out[u.id] = rs;
      }
      if (env) { const g = gapCheck(env, out); if (!g.ok) return g; }
      return { ok: true, rings: out };
    }

    // holes (rings 1…) inside their outline, clear of it and of each other: why not, or null
    function holesWhy(rs) {
      for (let i = 1; i < rs.length; i++) {
        if (GEO.ringsMeet(rs[i], rs[0])) return `вырез ${i} задел бы контур`;
        if (!GEO.pointInRing(rs[i][0], rs[0])) return `вырез ${i} вышел бы за контур`;
        for (let j = 1; j < i; j++) if (GEO.ringsMeet(rs[i], rs[j]) || GEO.pointInRing(rs[i][0], rs[j]) || GEO.pointInRing(rs[j][0], rs[i])) return `вырезы ${j} и ${i} наложились бы`;
      }
      return null;
    }

    // ---------- borders: the space between territories ----------
    const boxOf = rs => {
      const b = [Infinity, Infinity, -Infinity, -Infinity];
      for (const r of rs) for (const p of r) { if (p[0] < b[0]) b[0] = p[0]; if (p[1] < b[1]) b[1] = p[1]; if (p[0] > b[2]) b[2] = p[0]; if (p[1] > b[3]) b[3] = p[1]; }
      return b;
    };
    const boxesMeet = (a, b, m = 0) => a[0] - m <= b[2] && b[0] - m <= a[2] && a[1] - m <= b[3] && b[1] - m <= a[3];
    const terrShort = t => facName(t.faction);
    // What the gap check of a changing territory needs, made once (a drag's start): the territory `t` as it is at the
    // start and the territories following it (`ids`: their rings change with it; `start`: their rings then), every
    // other territory's rings expanded and boxed (`others`), and each pair's limit. A pair that runs along a frontier,
    // or that already sat between gap − tolerance and gap, may come to gap − tolerance (the frontiers' corners are
    // rounded to 0.01); any other pair to gap (less the data's rounding); a pair already closer is left alone (the
    // checks report it). null when the borders cannot be expanded (a frontier is broken)
    function gapEnv(t) {
      const R = rings(), first = shapeCheck(t);
      if (!R || !first.ok) return null;
      const ids = Object.keys(first.rings), start = first.rings, changing = new Set(ids);
      const others = S.col.territories.filter(u => !changing.has(u.id) && R[u.id]).map(u => ({ id: u.id, name: terrShort(u), rings: R[u.id], box: boxOf(R[u.id]) }));
      const byId = byIdWith(t), follows = (a, b) => ringsOf(byId[a] || { points: [] }).some(r => r.some(p => GEO.isFollow(p) && p.follow === b));
      const all = ids.map(id => ({ id, rings: start[id] })).concat(others);
      const limit = new Map(), strict = GEOM.gap - 0.01, loose = GEOM.gap - GEOM.gapTolerance;
      for (const id of ids) for (const v of all) {
        if (v.id === id || limit.has(`${v.id}|${id}`)) continue;
        let d = Infinity;
        for (const r1 of start[id]) for (const r2 of v.rings) d = Math.min(d, GEO.ringDistance(r1, r2).d);
        d = +d.toFixed(2);
        const over = GEO.pointInShape(start[id][0][0], v.rings) || GEO.pointInShape(v.rings[0][0], start[id]);
        const lim = d < loose || over ? -Infinity : follows(id, v.id) || follows(v.id, id) || d < strict ? loose : strict;
        limit.set(`${id}|${v.id}`, lim); limit.set(`${v.id}|${id}`, lim);
      }
      return { tid: t.id, ids, start, others, limit };
    }
    // The same for a territory not on the map yet (id): every other territory as it is, every edge of it new, each pair
    // kept to gap
    function gapEnvNew(id) {
      const R = rings();
      if (!R) return null;
      const others = S.col.territories.filter(u => u.id !== id && R[u.id]).map(u => ({ id: u.id, name: terrShort(u), rings: R[u.id], box: boxOf(R[u.id]) }));
      const limit = new Map(), strict = GEOM.gap - 0.01;
      for (const v of others) { limit.set(`${id}|${v.id}`, strict); limit.set(`${v.id}|${id}`, strict); }
      return { tid: id, ids: [id], start: {}, others, limit };
    }
    // Do the changing territories' rings `rs` ({ id: rings }) keep their space? Only edges that differ from the start
    // are measured (the rest kept it then), against every other territory and each other; a ring that would swallow
    // another territory whole counts too. { ok } or { ok: false, why: «граница ЦПСС», long, id }
    function gapCheck(env, rs) {
      const named = id => { const o = env.others.find(v => v.id === id); return o ? o.name : terrShort(ix().terr.get(id) || { faction: id }); };
      const fail = (id, inside) => ({ ok: false, id, why: `граница ${named(id)}`,
        long: inside ? `граница зашла бы на «${terrName(id)}»` : `граница подошла бы к «${terrName(id)}» ближе ${GEOM.gap}` });
      const cur = env.ids.map(id => ({ id, rings: rs[id] || env.start[id] })).map(v => Object.assign(v, { box: boxOf(v.rings) }));
      const all = cur.concat(env.others);
      for (const u of cur) {
        u.edges = [];
        u.rings.forEach((r, ri) => {
          const s = env.start[u.id] && env.start[u.id][ri];
          for (let i = 0; i < r.length; i++) {
            const a = r[i], b = r[(i + 1) % r.length];
            if (s && s.length === r.length) { const a0 = s[i], b0 = s[(i + 1) % s.length]; if (a0[0] === a[0] && a0[1] === a[1] && b0[0] === b[0] && b0[1] === b[1]) continue; }
            u.edges.push([a, b]);
          }
        });
      }
      for (const u of cur) {
        for (const v of all) {
          if (v.id === u.id) continue;
          const lim = env.limit.get(`${u.id}|${v.id}`);
          if (lim === -Infinity) continue;
          if (!boxesMeet(u.box, v.box, GEOM.gap)) continue;
          for (const [a, b] of u.edges) {
            const eb = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
            if (!boxesMeet(eb, v.box, GEOM.gap)) continue;
            for (const r2 of v.rings) for (let j = 0; j < r2.length; j++) {
              const d = +GEO.segSegDist(a, b, r2[j], r2[(j + 1) % r2.length]).toFixed(2);
              if (d < lim) return fail(v.id, d === 0);
            }
            if (GEO.pointInShape(a, v.rings)) return fail(v.id, true);
          }
          // swallowed whole: no edge comes near, but the other territory is inside
          if (u.edges.length && boxesMeet(u.box, v.box) && GEO.pointInShape(v.rings[0][0], u.rings)) return fail(v.id, true);
        }
      }
      return { ok: true };
    }

    // ---------- the draft ----------
    const draftKey = pair => pair ? DRAFT_KEY + '-issue-' + pair.issue + '-pr-' + pair.pr : DRAFT_KEY;
    function loadDraft(d) {
      const base = d.base ? MD.upgrade(MD.fromFiles(d.base, schema)) : site;
      const col = MD.upgrade(MD.fromFiles(d.data, schema));
      for (const n of MD.COLLECTIONS) if (!Array.isArray(col[n]) || !Array.isArray(base[n])) throw new Error('в черновике нет ' + n);
      if (d.pair && !GH.validPair(d.pair)) throw new Error('некорректная ссылка на ПР');
      const baseData = canon(base), data = canon(col);
      S.base = baseData;
      S.col = data;
      S.baseStale = JSON.stringify(filesOf(baseData)) !== siteKey;
      // Old drafts have the actual base files but no SHA. Keep them for the same three-way merge.
      S.baseSha = GH.sha(d.baseSha) ? d.baseSha : S.baseStale ? null : siteSha;
      S.pair = d.pair ? { issue: d.pair.issue, pr: d.pair.pr, head: d.pair.head } : null;
      const cl = d.changelog || {};
      S.changelog = {
        author: typeof cl.author === 'string' ? cl.author : '',
        title: typeof cl.title === 'string' ? cl.title : '',
        // auto: written by «Подсказать по изменениям» and not touched since; lines of older drafts count as the author's
        lines: Array.isArray(cl.lines) ? cl.lines.filter(l => l && typeof l === 'object').map(l => Object.assign({ tag: String(l.tag || ''), text: String(l.text || '') }, l.auto === true ? { auto: true } : {}, typeof l.src === 'string' ? { src: l.src } : {})) : [],
      };
      S.sel = null;
      hist.undo = []; hist.redo = []; hist.merge = null;
    }
    function draftObject() {
      return {
        format: 'sierra-galaxy-map-draft', version: 2, savedAt: new Date().toISOString(),
        baseSha: S.baseSha, pair: S.pair,
        base: filesOf(S.base), data: filesOf(S.col), changelog: clone(S.changelog),
      };
    }
    let saveTimer = 0;
    function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 600); }
    function saveNow() {
      clearTimeout(saveTimer);
      saveTimer = 0;
      try {
        const key = draftKey(S.pair);
        if (!S.pair && !dirty() && !S.changelog.lines.length && !S.changelog.title) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(draftObject()));
        setSaved(true);
        return true;
      } catch (e) {
        setSaved(false, e.message);
        return false;
      }
    }
    addEventListener('beforeunload', () => { if (saveTimer) saveNow(); });
    const dirty = () => S.col !== S.base && diffNow().length > 0;
    let diffCache = { col: null, base: null, d: [] };
    function diffNow() {
      if (diffCache.col !== S.col || diffCache.base !== S.base) diffCache = { col: S.col, base: S.base, d: MD.diff(S.base, S.col, schema) };
      return diffCache.d;
    }
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (raw) loadDraft(JSON.parse(raw));
    } catch (e) {
      console.warn('editor: the saved draft could not be read', e);
    }
    if (!S.changelog.author) try { S.changelog.author = localStorage.getItem(AUTHOR_KEY) || ''; } catch (e) { /* no storage */ }

    // ---------- changes and history ----------
    // commit(col, { merge }): a new version. Edits with the same `merge` key in a row (typing in one field) are one
    // step of undo; any other edit, or leaving the field, starts a new one
    function commit(col, o = {}) {
      if (col === S.col) return;
      if (!(o.merge && hist.merge === o.merge)) hist.undo.push({ col: S.col, sel: S.sel });
      if (hist.undo.length > 300) hist.undo.shift();
      hist.redo = [];
      hist.merge = o.merge || null;
      S.col = col;
      if (o.sel !== undefined) S.sel = o.sel;
      changed(o);
    }
    function undo() {
      const st = hist.undo.pop();
      if (!st) return toast('Нечего отменять');
      hist.redo.push({ col: S.col, sel: S.sel });
      hist.merge = null;
      VS = null;
      S.col = st.col; S.sel = st.sel;
      changed({ rerender: true });
    }
    function redo() {
      const st = hist.redo.pop();
      if (!st) return toast('Нечего повторять');
      hist.undo.push({ col: S.col, sel: S.sel });
      hist.merge = null;
      VS = null;
      S.col = st.col; S.sel = st.sel;
      changed({ rerender: true });
    }
    // what follows a change: the map (at once, or a moment later while typing), the checks, the draft, the panels
    let mapTimer = 0, checkTimer = 0;
    function changed(o = {}) {
      clearTimeout(mapTimer);
      if (o.lazyMap) mapTimer = setTimeout(pushMap, 250);
      else pushMap();
      clearTimeout(checkTimer);
      checkTimer = setTimeout(runChecks, o.lazyMap ? 250 : 60);
      saveSoon();
      if (askOk && askCol !== S.col) closeAsk(); // a deletion asked about another version
      hintSoon();
      if (S.sel && !selObj()) S.sel = null;
      if (DT) refreshDraw();
      if (S.tool === 'frontier') { // the pick goes on for the same territory; anything else ends it
        if (!(S.sel && S.sel.kind === 'territory' && FP && S.sel.id === FP.tid)) setTool('select');
        else if (FP.t !== selObj()) Object.assign(FP, { t: selObj(), a: null, b: null, plan: null });
      }
      hoverGw = null; // its object may be gone
      if (quickOpen) { if (S.sel && S.sel.kind === 'system') renderQuick(); else closeQuick(); }
      placeQuick();
      if (o.rerender) renderTab();
      else refreshLive();
      updateBar();
      drawSoon();
    }
    function pushMap() {
      clearTimeout(mapTimer);
      let d;
      try { d = MD.assemble(S.col, schema); } catch (e) { console.warn('editor: the map cannot be drawn', e); return; }
      shell.setData(d);
      applySelection();
    }

    // ---------- checks ----------
    function runChecks() {
      clearTimeout(checkTimer);
      let v;
      try { v = MD.validate(S.col, schema); } catch (e) { console.error(e); v = { errors: [{ file: '', id: '', field: '', msg: e.message, ru: 'проверка упала: ' + e.message }], warnings: [] }; }
      const w = wikiIssues();
      issues = { errors: v.errors.concat(w.errors), warnings: v.warnings.concat(w.warnings) };
      errObjects = objectsOf(issues.errors);
      wikiQueueAll();
      updateBar();
      updateFieldErrors();
      if (S.tab === 'checks') renderTab();
      drawSoon();
    }
    // the objects an error is about, for the red marks on the map: { systems: Set, gateways: Set, stubs: Set, territories: Set }
    let errObjects = { systems: new Set(), gateways: new Set(), stubs: new Set(), territories: new Set(), factions: new Set() };
    function objectsOf(list) {
      const o = { systems: new Set(), gateways: new Set(), stubs: new Set(), territories: new Set(), factions: new Set() };
      for (const e of list) {
        const t = targetOf(e);
        if (t && o[t.coll]) o[t.coll].add(t.key);
      }
      return o;
    }
    // an error's object: { coll, key } or null (validate names gateways "a — b" and stubs "a — x,y")
    function targetOf(e) {
      if (!e.id) return null;
      if (e.file === SPEC.systems.file) return { coll: 'systems', key: e.id };
      if (e.file === SPEC.factions.file) return { coll: 'factions', key: e.id };
      if (e.file === SPEC.territories.file) return { coll: 'territories', key: e.id };
      if (e.file === SPEC.gateways.file) {
        const [a, b] = e.id.split(' — ');
        if (b && b.includes(',')) return { coll: 'stubs', key: a + '|' + b };
        return { coll: 'gateways', key: [a, b].sort().join('|') };
      }
      return null;
    }
    const selOf = t => (t.coll === 'systems' ? { kind: 'system', id: t.key } : t.coll === 'factions' ? { kind: 'faction', id: t.key }
      : t.coll === 'territories' ? { kind: 'territory', id: t.key } : t.coll === 'gateways' ? { kind: 'gateway', key: t.key } : { kind: 'stub', key: t.key });

    // ---------- the wiki ----------
    // page -> { missing, to } as the API answered; pages waiting for a request; whether the wiki was unreachable
    const WK = { cache: new Map(), queue: new Set(), timer: 0, busy: false, down: null };
    const wikiFetch = url => fetch(url, { signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined });
    function wikiQueueAll() {
      for (const l of MD.wikiLinks(S.col, schema)) {
        const r = MD.normalizeWiki(l.title, schema);
        if (r.title && !WK.cache.has(MD.wikiPage(r.title))) WK.queue.add(MD.wikiPage(r.title));
      }
      if (WK.queue.size && !WK.down) { clearTimeout(WK.timer); WK.timer = setTimeout(wikiFlush, 700); }
    }
    function wikiFlush() {
      if (WK.busy) { WK.timer = setTimeout(wikiFlush, 300); return WK.pending; }
      return WK.pending = wikiBatch();
    }
    async function wikiBatch() {
      const pages = [...WK.queue];
      if (!pages.length) return;
      WK.queue.clear();
      WK.busy = true;
      updateWikiUI();
      try {
        const found = await MD.wikiPages(pages, schema, wikiFetch);
        for (const [p, v] of found) WK.cache.set(p, v);
        WK.down = null;
      } catch (e) {
        WK.down = e.message || String(e);
        for (const p of pages) WK.queue.add(p); // asked again with «проверить снова», or by itself in a minute
        clearTimeout(WK.retry);
        WK.retry = setTimeout(() => { if (WK.down) wikiRetry(); }, 60000);
      }
      WK.busy = false;
      applyRedirects();
      updateWikiUI();
      runChecks();
    }
    function wikiRetry() { WK.down = null; wikiQueueAll(); clearTimeout(WK.timer); wikiFlush(); }
    // a link's state: null (empty), { kind: 'bad', msg } (not a link to the wiki), 'pending', 'down', 'missing',
    // 'redirect' (with `to`), 'ok'
    function wikiState(v) {
      if (!v) return null;
      const r = MD.normalizeWiki(v, schema);
      if (r.error) return { kind: 'bad', msg: r.error.ru };
      const c = WK.cache.get(MD.wikiPage(r.title));
      if (!c) return { kind: WK.down ? 'down' : 'pending' };
      if (c.missing) return { kind: 'missing' };
      if (c.to) return { kind: 'redirect', to: MD.wikiRedirected(r.title, c.to) };
      return { kind: 'ok' };
    }
    function wikiIssues() {
      const errors = [], warnings = [];
      let pending = 0;
      for (const l of MD.wikiLinks(S.col, schema)) {
        const st = wikiState(l.title);
        if (!st || st.kind === 'bad') continue; // validate() reports those
        const w = { file: l.file, id: l.id, field: l.name === 'systems' && l.world !== undefined ? 'worlds' : l.field, wiki: true };
        const list = wikiKept(l) ? warnings : errors;
        if (st.kind === 'missing') list.push(Object.assign(w, { msg: `the wiki has no article "${l.title}"`, ru: `${l.world !== undefined ? 'мир «' + l.field.slice(8) + '»: ' : ''}статьи «${l.title}» на вики нет` }));
        else if (st.kind === 'redirect') list.push(Object.assign(w, { msg: `"${l.title}" is a redirect to "${st.to}"`, ru: `${l.world !== undefined ? 'мир «' + l.field.slice(8) + '»: ' : ''}«${l.title}» — перенаправление, настоящее название «${st.to}»`,
          fix: { name: l.name, id: l.id, world: l.world, to: st.to } }));
        else if (st.kind === 'pending' || st.kind === 'down') pending++;
      }
      if (WK.down) warnings.push({ file: '', id: '', field: '', msg: 'the wiki is unreachable', ru: `вики недоступна (${WK.down}): ссылки не проверены (${pending})` });
      return { errors, warnings };
    }
    // a link typed or pasted in this draft that turns out to be a redirect is replaced by the real title; links the
    // draft started with are left alone (the checks report them)
    function applyRedirects() {
      const subs = [];
      const fixLink = (name, id, v) => {
        if (!v || wikiKept({ name, id, title: v })) return v;
        const st = wikiState(v);
        if (st && st.kind === 'redirect') { subs.push([v, st.to]); return st.to; }
        return v;
      };
      let col = S.col;
      for (const name of ['systems', 'factions', 'territories']) {
        const arr = col[name].map(o => {
          let n = o;
          if (o.wiki) { const v = fixLink(name, o.id, o.wiki); if (v !== o.wiki) n = patch(n, { wiki: v }); }
          if (Array.isArray(o.worlds)) {
            const ws = o.worlds.map(w => {
              const v = fixLink(name, o.id, w.wiki);
              return v !== w.wiki ? patch(w, { wiki: v }) : w;
            });
            if (ws.some((w, i) => w !== o.worlds[i])) n = patch(n, { worlds: ws });
          }
          return n;
        });
        if (arr.some((o, i) => o !== col[name][i])) col = Object.assign({}, col, { [name]: arr });
      }
      if (col !== S.col) {
        commit(col, { merge: hist.merge || 'redirect' });
        refreshInputs(true);
        toast(subs.map(([a, b]) => `«${a}» — перенаправление, подставлено «${b}»`).join('\n'));
      }
    }

    // ---------- the changelog's tags (SierraBay12's tools/changelog/tags.yml) ----------
    let TAGS = TAGS_FALLBACK, tagsFrom = 'встроенный список';
    try {
      const c = JSON.parse(localStorage.getItem(TAGS_KEY) || 'null');
      if (c && Array.isArray(c.tags) && c.tags.length) { TAGS = c; tagsFrom = 'SierraBay12 (сохранённый)'; }
    } catch (e) { /* none saved */ }
    // the two maps of tags.yml: `tags:` (tag: tag) and `defaults:` (tag: default text)
    function parseTags(text) {
      const out = { tags: [], defaults: [] };
      let sec = null;
      for (const line of text.split(/\r?\n/)) {
        if (/^\s*(#|$)/.test(line)) continue;
        const top = /^(\w+):\s*$/.exec(line);
        if (top) { sec = top[1]; continue; }
        const m = /^\s+([\w-]+):\s*(.*?)\s*$/.exec(line);
        if (!m) { sec = null; continue; }
        const val = m[2].replace(/^(['"])(.*)\1$/, '$2');
        if (sec === 'tags') out.tags.push(m[1]);
        else if (sec === 'defaults') out.defaults.push(val);
      }
      return out;
    }
    fetch(TAGS_URL, { cache: 'no-cache', signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined })
      .then(r => (r.ok ? r.text() : Promise.reject(new Error('HTTP ' + r.status))))
      .then(t => {
        const p = parseTags(t);
        if (!p.tags.length) throw new Error('no tags');
        TAGS = p; tagsFrom = 'SierraBay12';
        try { localStorage.setItem(TAGS_KEY, JSON.stringify(p)); } catch (e) { /* no storage */ }
        if (clOpen) renderChangelog();
      })
      .catch(e => { console.warn('editor: tags.yml not fetched, using ' + tagsFrom, e); });

    // ---------- selection ----------
    function selObj(sel = S.sel) {
      if (!sel) return null;
      const I = ix();
      if (sel.kind === 'system') return I.sys.get(sel.id) || null;
      if (sel.kind === 'faction') return I.fac.get(sel.id) || null;
      if (sel.kind === 'territory') return I.terr.get(sel.id) || null;
      if (sel.kind === 'gateway') return I.gw.get(sel.key) || null;
      if (sel.kind === 'stub') return I.stub.get(sel.key) || null;
      return null;
    }
    function select(sel, o = {}) {
      if (askOk) closeAsk();
      hintSoon();
      VS = null;
      S.sel = sel;
      if (S.tool === 'frontier' && !(sel && sel.kind === 'territory' && FP && sel.id === FP.tid)) setTool('select');
      hist.merge = null;
      applySelection();
      const tab = S.tab;
      if (o.tab !== false && sel) S.tab = sel.kind === 'faction' ? 'factions' : 'object';
      renderTabs();
      renderTab(S.tab !== tab || (sel && sel.kind !== 'faction'));
      if (o.fly && sel) flyToSel();
      if (!(sel && sel.kind === 'system')) closeQuick();
      else if (quickOpen) renderQuick();
      placeQuick();
      drawSoon();
    }
    function applySelection() {
      const s = S.sel;
      map.select(s && s.kind === 'system' ? { system: s.id } : s && s.kind === 'territory' ? { territory: s.id } : null);
      map.highlight({ faction: s && s.kind === 'faction' ? s.id : null });
      setLit();
    }
    // The part of the window where the map is not hidden (client px { l, r, t, b, pad }): left of the dock, below the
    // header, and right of or above each panel on the left (the legend, the changelog panel). Of the ways round them,
    // the one that shows box `bx` (map units) at the biggest zoom with `pad` px around it; no box: the biggest
    function freeRect(bx, pad = 80) {
      const dl = Math.min(innerWidth, dock.getBoundingClientRect().left) - 8, hd = document.querySelector('header.top');
      const top = hd ? Math.min(innerHeight / 2, hd.getBoundingClientRect().bottom) : 0;
      const obs = [document.getElementById('legend'), clOpen ? cl$ : null].filter(el => el && el.offsetParent !== null)
        .map(el => el.getBoundingClientRect()).filter(r => r.width && r.height && r.left < dl);
      let best = null, bs = -Infinity;
      for (let m = 0; m < 1 << obs.length; m++) {
        const F = { l: 0, r: dl, t: top, b: innerHeight };
        obs.forEach((o, i) => { if ((m >> i) & 1) F.l = Math.max(F.l, o.right + 8); else F.b = Math.min(F.b, o.top - 8); });
        const w = F.r - F.l, ht = F.b - F.t;
        if (w < 80 || ht < 80) continue;
        F.pad = Math.min(pad, w / 6, ht / 6);
        const s = bx ? Math.min((w - 2 * F.pad) / Math.max(bx[2] - bx[0], 1e-6), (ht - 2 * F.pad) / Math.max(bx[3] - bx[1], 1e-6)) * 1e6 + w * ht : w * ht;
        if (s > bs) { bs = s; best = F; }
      }
      return best || { l: 0, r: dl, t: top, b: innerHeight, pad: Math.min(pad, dl / 6) };
    }
    // to a map point and zoom, the point landing in the middle of the map's free part (freeRect)
    function flyCenter(x, y, kk, done, F = freeRect()) {
      map.flyTo(x + (innerWidth / 2 - (F.l + F.r) / 2) / kk, y + (innerHeight / 2 - (F.t + F.b) / 2) / kk, kk, 600, done);
    }
    // To a box of the map [x0, y0, x1, y1] (map units), framed in the map's free part with `pad` px around it: the
    // zoom stays when the box fits at it, else it zooms out just enough
    function flyFrame(b, done, pad = 80) {
      const F = freeRect(b, pad);
      const bw = Math.max(b[2] - b[0], 1e-6), bh = Math.max(b[3] - b[1], 1e-6);
      const fit = Math.min((F.r - F.l - 2 * F.pad) / bw, (F.b - F.t - 2 * F.pad) / bh);
      const kk = Math.max(map.fitK() * 0.8, Math.min(map.view().k, fit, 12));
      flyCenter((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, kk, done, F);
    }
    function flyToSel() {
      const s = S.sel, o = selObj();
      if (!o) return;
      if (s.kind === 'system') flyCenter(o.x + 0.5, o.y + 0.5, Math.max(map.view().k, 2.5));
      else if (s.kind === 'gateway') {
        const a = ix().sys.get(o.a), b = ix().sys.get(o.b);
        if (a && b) flyCenter((a.x + b.x) / 2, (a.y + b.y) / 2, Math.max(map.view().k, 1.5));
      } else if (s.kind === 'stub') flyCenter(o.to[0], o.to[1], Math.max(map.view().k, 2));
      else if (s.kind === 'territory') {
        const r = rings(), ps = r ? r[o.id][0] : o.points.filter(Array.isArray);
        const xs = ps.map(p => p[0]), ys = ps.map(p => p[1]);
        flyCenter((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2, map.fitK() * 1.5);
      }
    }
    // systems lit on the map: the hovered one, the ends of the selected gateway, the gateway tool's start and target
    let hovered = null;
    function setLit() {
      const ids = new Set();
      if (hovered) ids.add(hovered);
      const o = selObj();
      if (o && S.sel.kind === 'gateway') { ids.add(o.a); ids.add(o.b); }
      if (o && S.sel.kind === 'stub') ids.add(o.a);
      if (GT.from) ids.add(GT.from);
      if (GT.target) ids.add(GT.target);
      map.highlight({ systems: [...ids] });
    }

    // ---------- edits ----------
    const withObj = (name, key, fn) => Object.assign({}, S.col, { [name]: S.col[name].map(o => (MD.keyOf(name, o) === key ? fn(o) : o)) });
    function setField(sel, field, value, o = {}) {
      const name = { system: 'systems', faction: 'factions', territory: 'territories', gateway: 'gateways', stub: 'stubs' }[sel.kind];
      const key = sel.id || sel.key;
      let next = withObj(name, key, x => patch(x, { [field]: value }));
      let nsel;
      if (sel.kind === 'stub' && field === 'to') {
        const st = next.stubs.find(x => x.a === selObj(sel).a && x.to === value);
        nsel = st ? { kind: 'stub', key: MD.keyOf('stubs', st) } : null;
      }
      commit(next, Object.assign({ merge: o.merge, lazyMap: o.lazyMap }, nsel !== undefined ? { sel: nsel } : {}));
    }
    const isNewSystem = id => !baseIx().systems.has(id);
    // combining marks (U+0300..U+036F), built from char codes: a raw escape in a regex literal is fragile here
    const MARKS_RE = new RegExp('[' + String.fromCharCode(0x300) + '-' + String.fromCharCode(0x36f) + ']', 'g');
    // Cyrillic to Latin for ids (factions' names are Russian)
    const TRANSLIT = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm',
      н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y',
      ь: '', э: 'e', ю: 'yu', я: 'ya' };
    const slug = s => [...String(s).toLowerCase()].map(c => (c in TRANSLIT ? TRANSLIT[c] : c)).join('').normalize('NFKD').replace(MARKS_RE, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
    // a free id from a name, `except` (the object's own id) counting as free; taken: the ids in use
    function freeId(base, except, taken = ix().sys, fallback = 'system') {
      const b = slug(base) || fallback;
      let id = b, i = 2;
      while (taken.has(id) && id !== except) id = `${b}-${i++}`.slice(0, 40);
      return id;
    }
    // a new system's id follows its name until it is set by hand; gateways and stubs follow the id
    function renameSystem(col, from, to) {
      if (from === to) return col;
      const ren = x => (x === from ? to : x);
      return Object.assign({}, col, {
        systems: col.systems.map(s => (s.id === from ? patch(s, { id: to }) : s)),
        gateways: col.gateways.map(g => (g.a === from || g.b === from ? patch(g, { a: ren(g.a), b: ren(g.b) }) : g)),
        stubs: col.stubs.map(g => (g.a === from ? patch(g, { a: to }) : g)),
      });
    }
    function setSystemName(id, name, merge) {
      const s = ix().sys.get(id);
      let col = withObj('systems', id, x => patch(x, { name }));
      let nid = id;
      if (isNewSystem(id) && id === freeId(s.name, id)) {
        nid = freeId(name || 'system', id);
        col = renameSystem(col, id, nid);
      }
      commit(col, { merge, lazyMap: true, sel: nid !== id ? { kind: 'system', id: nid } : undefined });
      if (nid !== id) { const f = panel.querySelector('[data-key="id"]'); if (f) f.value = nid; retargetErrs(id, nid); }
    }
    // the panel's error slots ("file|id|field") follow an id renamed while its fields are being typed in
    function retargetErrs(from, to) {
      for (const el of panel.querySelectorAll('[data-err]')) {
        const [file, id, ...rest] = el.dataset.err.split('|');
        if (id === from) el.dataset.err = [file, to, ...rest].join('|');
      }
      updateFieldErrors();
    }
    // ----- factions: a new one's id follows its short name until set by hand; systems and territories follow the id
    const isNewFaction = id => !baseIx().factions.has(id);
    const PROTECTED = new Set(SPEC.factions.protected || []);
    const facId = (name, except) => freeId(name, except, ix().fac, 'faction');
    function renameFaction(col, from, to) {
      if (from === to) return col;
      return Object.assign({}, col, {
        factions: col.factions.map(f => (f.id === from ? patch(f, { id: to }) : f)),
        systems: col.systems.map(x => (x.faction === from ? patch(x, { faction: to }) : x)),
        territories: col.territories.map(x => (x.faction === from ? patch(x, { faction: to }) : x)),
      });
    }
    function setFactionName(id, name, merge) {
      const f = ix().fac.get(id);
      let col = withObj('factions', id, x => patch(x, { name }));
      let nid = id;
      if (isNewFaction(id) && id === facId(f.name, id)) {
        nid = facId(name, id);
        col = renameFaction(col, id, nid);
      }
      commit(col, { merge, lazyMap: true, sel: nid !== id ? { kind: 'faction', id: nid } : undefined });
      if (nid !== id) { const el = panel.querySelector('.ed-fac[open] [data-key="fid"]'); if (el) el.value = nid; retargetErrs(id, nid); }
      // the open row's title follows the name and id as they are typed
      const nm = panel.querySelector('.ed-fac[open] > summary .ed-fac-name'), sb = panel.querySelector('.ed-fac[open] > summary .ed-sub');
      if (nm) nm.textContent = name;
      if (sb) sb.textContent = nid + (isNewFaction(nid) ? ' · новая' : '');
    }
    // a new faction goes before «independent» when that is last (it closes the legend); its full name and
    // description start empty, so the checks point at them
    function addFaction() {
      const name = 'Новая фракция', id = facId(name);
      const f = { id, name, full: '', color: freeColor(), desc: '' };
      const arr = S.col.factions.slice(), last = arr.length && arr[arr.length - 1].id === 'independent';
      arr.splice(last ? arr.length - 1 : arr.length, 0, f);
      commit(Object.assign({}, S.col, { factions: arr }), { sel: { kind: 'faction', id } });
      select({ kind: 'faction', id });
      const el = panel.querySelector('.ed-fac[open] [data-key="name"]');
      if (el) { el.focus(); el.select(); }
    }
    function moveFaction(id, to) {
      const arr = S.col.factions.slice(), i = arr.findIndex(f => f.id === id);
      if (i < 0) return;
      const [f] = arr.splice(i, 1);
      arr.splice(Math.max(0, Math.min(arr.length, to > i ? to - 1 : to)), 0, f);
      if (arr.every((x, k) => x === S.col.factions[k])) return;
      commit(Object.assign({}, S.col, { factions: arr }), { rerender: true });
    }
    // removes a faction; its systems and territories go to `to` in the same step
    function deleteFaction(id, to) {
      const f = ix().fac.get(id);
      if (!f || PROTECTED.has(id)) return;
      if (to === 'independent' && S.col.territories.some(x => x.faction === id)) return; // territories never go to the independents
      const col = Object.assign({}, S.col, { factions: S.col.factions.filter(x => x.id !== id) });
      if (to) {
        col.systems = col.systems.map(x => (x.faction === id ? patch(x, { faction: to }) : x));
        col.territories = col.territories.map(x => (x.faction === id ? patch(x, { faction: to }) : x));
      }
      commit(col, { sel: null, rerender: true });
      toast(`Удалена фракция ${f.name}${to ? `, её системы и территории — у фракции ${facName(to)}` : ''}. Отменить: Ctrl+Z`);
    }
    // a link that is a redirect, replaced by the real title (one step); fix: { name, id, world, to }
    function replaceWiki(f) {
      hist.merge = null;
      commit(withObj(f.name, f.id, o => (f.world === undefined ? patch(o, { wiki: f.to })
        : patch(o, { worlds: o.worlds.map((w, i) => (i === f.world ? patch(w, { wiki: f.to }) : w)) }))), { rerender: true });
      hist.merge = null;
    }

    // ----- territories: a new one's id follows its name until set by hand; frontiers that follow it follow the id
    const isNewTerritory = id => !baseIx().territories.has(id);
    const terrId = (name, except) => freeId(name, except, ix().terr, 'territory');
    // the most territories the map draws (gl-core.js, MAX_T): the editor never makes one more
    const MAX_TERR = (map.limits && map.limits.territories) || 16;
    function renameTerritory(col, from, to) {
      if (from === to) return col;
      const ren = r => r.map(p => (GEO.isFollow(p) && p.follow === from ? patch(p, { follow: to }) : p));
      const refers = t => ringsOf(t).some(r => r.some(p => GEO.isFollow(p) && p.follow === from));
      return Object.assign({}, col, {
        territories: col.territories.map(t => {
          let n = t.id === from ? patch(t, { id: to }) : t;
          if (refers(n)) n = patch(n, { points: ren(n.points), holes: n.holes ? n.holes.map(ren) : undefined });
          return n;
        }),
      });
    }
    function setTerritoryName(id, name, merge) {
      const t = ix().terr.get(id);
      if (!t) return;
      const fresh = freshFaction(t);
      let col = withObj('territories', id, x => patch(x, { name }));
      let nid = id, fid = fresh && fresh.id;
      if (isNewTerritory(id) && id === terrId(t.name, id)) {
        nid = terrId(name, id);
        col = renameTerritory(col, id, nid);
      }
      if (fresh) { // its fresh faction is named with it; the faction's id follows while it is not set by hand
        const short = facShort(name);
        col = Object.assign({}, col, { factions: col.factions.map(f => (f.id === fresh.id ? patch(f, { name: short, full: name }) : f)) });
        if (fresh.id === facId(fresh.name, fresh.id)) { fid = facId(short, fresh.id); col = renameFaction(col, fresh.id, fid); }
      }
      commit(col, { merge, lazyMap: true, sel: nid !== id ? { kind: 'territory', id: nid } : undefined });
      if (nid !== id) { const f = panel.querySelector('[data-key="tid"]'); if (f) f.value = nid; retargetErrs(id, nid); }
      if (fresh) {
        if (fid !== fresh.id) retargetErrs(fresh.id, fid);
        const b = panel.querySelector('[data-key="faction"] .ed-facbtn-name');
        if (b) b.textContent = facShort(name) || '(без имени)';
        const w = panel.querySelector('.ed-fresh-clash');
        if (w) { const c = nameClash(name, fid); w.hidden = !c; w.textContent = c ? clashText(c) : ''; }
      }
    }

    // ----- a territory's fresh faction: «Новая фракция», made together with it, named with it -----
    // Faction F is territory T's fresh faction while F is new (not in the base), no other territory has F, and F's
    // short name is T's name cut to the short name's limit and F's full name is T's name. Renaming T then renames F
    // (and F's id follows while it is not set by hand). Editing F's names in «Фракции» or giving F to another
    // territory ends it; F's colour, description, link and its systems do not
    const NEW_FAC = 'Новая фракция';
    const facShort = name => MD.cleanText(cut(name || '', maxOf('factions', 'name')));
    function freshFaction(t, col = S.col) {
      if (!t || !isNewFaction(t.faction)) return null;
      const f = col.factions.find(x => x.id === t.faction);
      if (!f || (f.full || '') !== (t.name || '') || (f.name || '') !== facShort(t.name)) return null;
      return col.territories.some(u => u.id !== t.id && u.faction === f.id) ? null : f;
    }
    const facUsed = (col, id) => col.systems.some(s => s.faction === id) || col.territories.some(t => t.faction === id);
    // another faction (not `except`) whose short or full name is `name`, case aside
    function nameClash(name, except, col = S.col) {
      const n = MD.cleanText(name || '').toLowerCase();
      return n ? col.factions.find(f => f.id !== except && ((f.name || '').toLowerCase() === n || (f.full || '').toLowerCase() === n || (f.name || '').toLowerCase() === facShort(n))) || null : null;
    }
    const clashText = f => `Такое имя уже у фракции ${f.name}: получатся две фракции с одним именем. Если территория её — выберите «${f.name}» в поле «Фракция».`;
    // «Новая фракция», «Новая фракция 2», …: the first no faction and no territory is named
    function newFacName(col = S.col) {
      const taken = new Set(col.factions.flatMap(f => [f.name, f.full]).concat(col.territories.map(t => t.name)).filter(Boolean).map(s => s.toLowerCase()));
      for (let i = 1; ; i++) { const n = i > 1 ? `${NEW_FAC} ${i}` : NEW_FAC; if (!taken.has(n.toLowerCase())) return n; }
    }
    // a colour for a new faction: of the palette, the one farthest from every faction's colour (and the map's white)
    const FAC_COLORS = ['#ff5ec8', '#2fe0d0', '#ffb03a', '#6a7cff', '#d07aff', '#ff8f8f', '#3de0a0', '#c08a50', '#5ed0ff', '#e6e66e',
      '#ff4fa0', '#a0e04a', '#8fa8ff', '#e07a3a', '#40b0c0', '#c05ad0'];
    function freeColor(col = S.col) {
      const rgb = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
      const used = col.factions.map(f => f.color).filter(c => /^#[0-9a-f]{6}$/i.test(c || '')).map(rgb);
      // a rough perceptual distance (weighted RGB)
      const dist = (a, b) => { const r = (a[0] + b[0]) / 2, d = a.map((v, i) => v - b[i]); return Math.sqrt((2 + r / 256) * d[0] * d[0] + 4 * d[1] * d[1] + (3 - r / 256) * d[2] * d[2]); };
      let best = FAC_COLORS[0], far = -1;
      for (const c of FAC_COLORS) {
        const m = Math.min(Infinity, ...used.map(u => dist(rgb(c), u)));
        if (m > far) { far = m; best = c; }
      }
      return best;
    }
    // col with a new faction named `name` (short: cut to its limit) before «independent», as «+ Фракция» puts it;
    // its description empty, so the checks point at it. { col, id }
    function withNewFaction(col, name) {
      const short = facShort(name), id = freeId(short, null, new Set(col.factions.map(f => f.id)), 'faction');
      const f = { id, name: short, full: name, color: freeColor(col), desc: '' };
      const arr = col.factions.slice(), last = arr.length && arr[arr.length - 1].id === 'independent';
      arr.splice(last ? arr.length - 1 : arr.length, 0, f);
      return { col: Object.assign({}, col, { factions: arr }), id };
    }
    // col without faction `id` if it is new and nothing uses it any more
    const dropUnused = (col, id) => (id && isNewFaction(id) && !facUsed(col, id) ? Object.assign({}, col, { factions: col.factions.filter(f => f.id !== id) }) : col);
    // The territory's faction: an existing one (never «independent») or NEW_PICK, a new faction. The territory's name
    // never changes here. The new faction is named with the territory and stays its fresh faction (renaming the
    // territory renames it) when the name is free; when another faction has that name (or the territory has none) it
    // is «Новая фракция N», named in «Фракции», with no tie to the territory's name. The fresh faction the territory
    // had goes when nothing else uses it. One step of undo
    const NEW_PICK = '+new';
    function setTerritoryFaction(id, faction) {
      const t = ix().terr.get(id);
      if (!t || t.faction === faction || faction === 'independent') return;
      // the faction it leaves goes when nothing uses it any more and it is new and still blank (no description, no
      // link): its fresh faction, or a «Новая фракция N» picked for it
      const prev = ix().fac.get(t.faction), blank = prev && isNewFaction(prev.id) && !prev.desc && !prev.wiki ? prev : null;
      const old = freshFaction(t) || blank;
      if (faction === NEW_PICK && old && old === freshFaction(t)) { toast(`У территории уже своя новая фракция «${old.name}»: её имя — название территории, цвет и описание — во вкладке «Фракции»`); return; }
      let col = S.col, fid = faction, fname = '', clash = null;
      if (faction === NEW_PICK) {
        clash = nameClash(t.name, null);
        fname = !MD.cleanText(t.name || '') || clash ? newFacName() : t.name;
        const nf = withNewFaction(col, fname);
        col = nf.col; fid = nf.id;
      }
      col = Object.assign({}, col, { territories: col.territories.map(x => (x.id === id ? patch(x, { faction: fid }) : x)) });
      if (old) col = dropUnused(col, old.id);
      const gone = old && !col.factions.some(f => f.id === old.id);
      hist.merge = null;
      commit(col, { rerender: S.tab === 'object' });
      hist.merge = null;
      const notes = [];
      if (faction === NEW_PICK) notes.push(fname === t.name ? `Создана фракция «${facShort(fname)}»: её имя следует за названием территории, цвет и описание — во вкладке «Фракции»`
        : `Создана фракция «${fname}»${clash ? ` (имя «${t.name}» уже у фракции ${clash.name})` : ''}: её имя, цвет и описание — во вкладке «Фракции»; название территории не меняется`);
      if (gone) notes.push(`фракция «${old.name}», созданная для территории, больше не нужна и удалена`);
      else if (old) notes.push(`фракция «${old.name}» осталась: у неё есть системы`);
      if (notes.length) { const n = notes.join('; '); toast(n[0].toUpperCase() + n.slice(1) + '. Отменить: Ctrl+Z'); }
    }
    // A territory removed (its systems stay), as a plan: { col, t, split (followers whose double line along it becomes
    // plain vertices first), freed (master labels no frontier needs any more), fresh, facGone } or { why }. The labels
    // of the masters a removed follower followed go when no other frontier uses them
    function territoryDeletion(id) {
      const t = ix().terr.get(id);
      if (!t) return null;
      const split = followersOf(id);
      let terrs = S.col.territories;
      const freed = []; // (the labels a split drops are the removed territory's own: not told)
      if (split.length) {
        try { terrs = splitAlongTerrs(terrs, id).terrs; } catch (e) { return { why: 'не отвязать соседа: ' + (e.ru || e.message) }; }
      }
      terrs = terrs.filter(x => x.id !== id);
      const masters = [...new Set(t.points.filter(GEO.isFollow).map(p => p.follow))];
      for (const mid of masters) {
        const users = new Set(terrs.flatMap(u => ringsOf(u).flatMap(r => r.filter(p => GEO.isFollow(p) && p.follow === mid).flatMap(p => [p.from, p.to]))));
        terrs = terrs.map(m => {
          if (m.id !== mid) return m;
          const pts = m.points.map(p => { const l = GEO.labelOf(p); if (l && !users.has(l)) { freed.push(l); return [p[0], p[1]]; } return p; });
          return patch(m, { points: pts });
        });
      }
      // its fresh faction goes with it when nothing else uses it (its systems keep it)
      const fresh = freshFaction(t);
      let col = Object.assign({}, S.col, { territories: terrs });
      if (fresh) col = dropUnused(col, fresh.id);
      return { col, t, split, freed, fresh, facGone: !!fresh && !col.factions.some(f => f.id === fresh.id) };
    }
    // one step of undo: the double lines along it split and the territory removed
    function deleteTerritory(id) {
      const p = territoryDeletion(id);
      if (!p || p.why) { if (p) toast('Территорию не удалить: ' + p.why); return; }
      const { t, fresh, facGone, freed, split } = p;
      VS = null;
      commit(p.col, { sel: null, rerender: true });
      toast(`Удалена территория ${t.name || t.id}; системы в ней остались${split.length ? `; граница ${split.map(u => `«${u.name}»`).join(', ')} теперь из обычных вершин` : ''}${facGone ? `; фракция «${fresh.name}», созданная вместе с ней, больше ничем не используется и тоже удалена` : fresh ? `; её фракция «${fresh.name}» осталась у систем` : ''}${freed.length ? `; метки привязки ${freed.join(', ')} больше не нужны и убраны` : ''}. Отменить: Ctrl+Z`);
    }
    // where a dialog about territory id stands: the middle of its outline on screen, kept in what the dock leaves of it
    function terrPoint(id) {
      const R = rings(), r = R && R[id];
      if (!r) return null;
      const b = boxOf([r[0]]), q = sp((b[0] + b[2]) / 2 + 0.5, (b[1] + b[3]) / 2 + 0.5);
      const right = dock.getBoundingClientRect().left - 40;
      return { x: Math.max(40, Math.min(right, q.x)), y: Math.max(40, Math.min(innerHeight - 40, q.y)) };
    }

    // ----- frontiers: «Сделать двойной линией» and «Разделить» (the geometry: GEO.frontierMake, GEO.frontierSplit) -----
    const withTerrs = ts => Object.assign({}, S.col, { territories: S.col.territories.map(t => ts.find(x => x.id === t.id) || t) });
    // The plan for making territory tid's outline between its vertices a and b (raw indices) a frontier, checked as a
    // dragged vertex is: the follower's shape and its space to the others (to the master: a frontier's tolerance).
    // GEO.frontierMake's result with `rings` (the follower's, for the map), or { ok: false, ru }. Kept for one col and pair
    let FPC = { col: null, key: '', plan: null };
    function frontierPlan(tid, a, b) {
      const key = `${tid}|${Math.min(a, b)}|${Math.max(a, b)}`;
      if (FPC.col === S.col && FPC.key === key) return FPC.plan;
      let plan = GEO.frontierMake(S.col.territories, tid, a, b, GEOM.gap, { systems: S.col.systems });
      if (plan.ok) {
        const env = gapEnv(ix().terr.get(tid)), loose = GEOM.gap - GEOM.gapTolerance;
        if (env) for (const k of [`${tid}|${plan.masterId}`, `${plan.masterId}|${tid}`]) if (env.limit.get(k) !== -Infinity) env.limit.set(k, loose);
        const res = shapeCheck(plan.follower, env, [plan.master]);
        plan = res.ok ? Object.assign(plan, { rings: res.rings }) : { ok: false, ru: res.long || res.why };
      }
      FPC = { col: S.col, key, plan };
      return plan;
    }
    const shiftText = v => String(+v.toFixed(2));
    const shiftWords = v => (v >= 0.005 ? `сдвиг до ${shiftText(v)}` : 'без сдвига');
    // one step of undo; the pick mode ends
    function makeFrontier(tid, a, b, at) {
      const plan = frontierPlan(tid, a, b);
      if (!plan.ok) { holdHint('Двойную линию здесь не сделать: ' + plan.ru, at); return; }
      const F = ix().terr.get(tid), M = ix().terr.get(plan.masterId);
      VS = null;
      commit(withTerrs([plan.follower, plan.master]), { sel: { kind: 'territory', id: tid }, rerender: true });
      setTool('select');
      toast(`Граница «${F.name}» теперь повторяет границу «${M.name}», ${shiftWords(plan.shift)}${plan.reversed ? '; порядок её вершин развёрнут' : ''}. Отменить: Ctrl+Z`);
    }
    // Territory tid's follow element k as plain vertices: one step of undo
    function splitFrontier(tid, k) {
      const F = ix().terr.get(tid);
      let s;
      try { s = GEO.frontierSplit(S.col.territories, tid, k, GEOM.gap); } catch (e) { toast('Не отвязать: ' + (e.ru || e.message)); return; }
      VS = null;
      commit(withTerrs([s.follower, s.master]), { rerender: true });
      toast(`Граница «${F.name}» отвязана от «${terrName(s.masterId)}»: привязанный участок стал обычными вершинами (${s.count})${s.removed.length ? `; метки ${s.removed.join(', ')} у «${terrName(s.masterId)}» больше не нужны и убраны` : ''}. Отменить: Ctrl+Z`);
    }
    // every frontier along territory id's border split: { terrs, n, removed (labels) }; throws as GEO.frontierSplit
    function splitAlongTerrs(terrs, id) {
      let n = 0;
      const removed = [];
      for (let guard = 0; guard < 64; guard++) {
        const u = terrs.find(t => t.id !== id && t.points.some(p => GEO.isFollow(p) && p.follow === id));
        if (!u) break;
        const s = GEO.frontierSplit(terrs, u.id, u.points.findIndex(p => GEO.isFollow(p) && p.follow === id), GEOM.gap);
        terrs = terrs.map(t => (t.id === s.follower.id ? s.follower : t.id === s.masterId ? s.master : t));
        removed.push(...s.removed); n++;
      }
      return { terrs, n, removed };
    }
    // A frontier as drawn: the follower's side (its two ends and the corners between) and the master's side, for
    // «показать» and the pick's preview. null when it is broken
    function frontierShape(tid, k) {
      const t = ix().terr.get(tid), raw = t && t.points, f = raw && raw[k];
      if (!GEO.isFollow(f)) return null;
      const L = layoutRing(raw, byIdWith(), tid), M = ix().terr.get(f.follow);
      if (!L || !M) return null;
      const run = L.runs.find(x => x.k === k), n = raw.length;
      const follower = [L.pts[L.at[(k - 1 + n) % n]], ...L.pts.slice(run.start, run.start + run.count), L.pts[L.at[(k + 1) % n]]];
      const P = M.points, i = P.findIndex(p => GEO.labelOf(p) === f.from), j = P.findIndex(p => GEO.labelOf(p) === f.to), side = [];
      if (i >= 0 && j >= 0) for (let q = i; ; q = (q + 1) % P.length) { side.push([P[q][0], P[q][1]]); if (q === j) break; }
      return { follower, side };
    }
    function showFrontier(tid, k) {
      const fs = frontierShape(tid, k);
      if (!fs) return;
      FL = null;
      flyFrame(boxOf([fs.follower, fs.side]).map(v => v + 0.5), () => { FL = { at: performance.now(), marks: { systems: [], segs: [], rings: [], paths: [fs.follower, fs.side], ghost: null } }; drawSoon(); });
    }
    // hole r (1, 2, …) of a territory removed: the territory as it would be, or { why } (another territory lies in it:
    // it would be inside this one)
    function holeDeletion(tid, r) {
      const t = ix().terr.get(tid);
      if (!t || !t.holes || !t.holes[r - 1]) return null;
      const holes = t.holes.filter((x, j) => j !== r - 1);
      const nt = patch(t, { holes: holes.length ? holes : undefined });
      const R = rings(), byId = byIdWith(nt);
      let shape = null;
      try { shape = ringsOf(nt).map(x => GEO.expandRing(x, byId, GEOM.gap, tid)); } catch (e) { shape = null; }
      const inside = shape && R ? S.col.territories.filter(u => u.id !== tid && R[u.id] && GEO.pointInShape(R[u.id][0][0], shape)) : [];
      if (inside.length) return { why: `в нём лежит ${inside.map(u => `«${u.name}»`).join(', ')}` };
      return { t, nt };
    }
    function deleteHole(tid, r) {
      const p = holeDeletion(tid, r);
      if (!p || p.why) { if (p) toast(`Вырез ${r} убрать нельзя: ${p.why}`); return; }
      VS = null;
      commit(withObj('territories', tid, () => p.nt), { sel: { kind: 'territory', id: tid }, rerender: true });
      toast(`Удалён вырез ${r} территории ${p.t.name || p.t.id}. Отменить: Ctrl+Z`);
    }

    // removes a system (with its gateways), a gateway or a stub: one step of undo
    function deleteObj(s) {
      const o = selObj(s);
      if (!o) return;
      if (s.kind === 'territory') return deleteTerritory(o.id);
      if (s.kind === 'system') {
        const ng = S.col.gateways.filter(g => g.a === o.id || g.b === o.id).length + S.col.stubs.filter(g => g.a === o.id).length;
        commit(Object.assign({}, S.col, {
          systems: S.col.systems.filter(x => x.id !== o.id),
          gateways: S.col.gateways.filter(g => g.a !== o.id && g.b !== o.id),
          stubs: S.col.stubs.filter(g => g.a !== o.id),
        }), { sel: null, rerender: true });
        toast(`Удалена система ${o.name}${ng ? ` и её гейтвеи (${ng})` : ''}. Отменить: Ctrl+Z`);
      } else if (s.kind === 'gateway') {
        commit(Object.assign({}, S.col, { gateways: S.col.gateways.filter(g => g !== o) }), { sel: null, rerender: true });
        toast(`Удалён гейтвей ${gwName(o)}. Отменить: Ctrl+Z`);
      } else if (s.kind === 'stub') {
        commit(Object.assign({}, S.col, { stubs: S.col.stubs.filter(g => g !== o) }), { sel: null, rerender: true });
        toast(`Удалён обрывающийся гейтвей из ${sysName(o.a)}. Отменить: Ctrl+Z`);
      }
    }

    // ----- deletions ask first (confirmDel), whether from the Delete key, a panel's button or the quick menu: what goes
    // and what goes or changes with it. Vertices do not ask (cheap, frequent, one Ctrl+Z away)
    const gwWord = n => plural(n, 'гейтвей', 'гейтвея', 'гейтвеев');
    // where the box stands: beside the object when it is in sight on the map, else beside the button pressed (left of
    // the dock), else in the middle of the map's free part
    function delAt(pt, from) {
      return () => {
        const q = pt && pt(), F = freeRect();
        if (q && q.x > F.l && q.x < F.r && q.y > F.t && q.y < F.b) return q;
        if (from && from.isConnected) { const r = from.getBoundingClientRect(); if (r.width) return { x: Math.min(r.left, dock.getBoundingClientRect().left), y: r.top + r.height / 2 }; }
        return { x: (F.l + F.r) / 2 - 150, y: (F.t + F.b) / 2 };
      };
    }
    // sel: { kind: system | gateway | stub | territory } (the selection's form), { kind: 'hole', tid, r } or
    // { kind: 'faction', id, to (the faction its systems and territories go to) }; from: the button pressed
    function askDelete(sel, from) {
      if (!sel) return;
      const I = ix();
      if (sel.kind === 'hole') {
        const p = holeDeletion(sel.tid, sel.r);
        if (!p) return;
        if (p.why) { toast(`Вырез ${sel.r} убрать нельзя: ${p.why}`); return; }
        const ring = (rings() || {})[sel.tid], hr = ring && ring[sel.r];
        const at = hr ? () => { const b = boxOf([hr]); return sp((b[0] + b[2]) / 2 + 0.5, (b[1] + b[3]) / 2 + 0.5); } : null;
        return confirmDel(`Удалить вырез ${sel.r} территории «${p.t.name || p.t.id}»? Его место станет частью территории.`, () => deleteHole(sel.tid, sel.r), delAt(at, from));
      }
      if (sel.kind === 'faction') {
        const f = I.fac.get(sel.id);
        if (!f || PROTECTED.has(f.id)) return;
        const ns = S.col.systems.filter(x => x.faction === f.id).length, nt = S.col.territories.filter(x => x.faction === f.id).length;
        const what = [nt ? `${nt} ${plural(nt, 'территория', 'территории', 'территорий')}` : '', ns ? `${ns} ${plural(ns, 'система', 'системы', 'систем')}` : ''].filter(Boolean).join(' и ');
        return confirmDel(`Удалить фракцию «${f.name}»?${sel.to && what ? ` Её ${what} ${ns + nt > 1 ? 'перейдут' : 'перейдёт'} фракции «${facName(sel.to)}».` : ''}`, () => deleteFaction(f.id, sel.to), delAt(null, from));
      }
      const o = selObj(sel);
      if (!o) return;
      if (sel.kind === 'territory') {
        const p = territoryDeletion(o.id);
        if (p.why) { toast('Территорию не удалить: ' + p.why); return; }
        const parts = [`Удалить территорию «${o.name || o.id}»? Системы в ней останутся.`];
        if (p.split.length) parts.push(`За её границей следует ${p.split.map(u => `«${u.name}»`).join(', ')} (привязка к соседу): ${p.split.length > 1 ? 'их граница станет' : 'её граница станет'} обычными вершинами там, где проходит сейчас.`);
        if (p.facGone) parts.push(`Её фракция «${p.fresh.name}», созданная вместе с ней, тоже удалится.`);
        else if (p.fresh) parts.push(`Её фракция «${p.fresh.name}» останется у систем.`);
        return confirmDel(parts.join(' '), () => deleteTerritory(o.id), delAt(() => terrPoint(o.id), from), p.split.length ? 'Отвязать и удалить' : 'Удалить');
      }
      if (sel.kind === 'system') {
        const ng = S.col.gateways.filter(g => g.a === o.id || g.b === o.id).length, nb = S.col.stubs.filter(g => g.a === o.id).length, n = ng + nb;
        return confirmDel(`Удалить систему ${o.name}?${n ? ` Вместе с ней ${plural(n, 'удалится', 'удалятся', 'удалятся')} ${n} ${gwWord(n)}${nb ? ` (обрывающихся: ${nb})` : ''}.` : ''}`,
          () => deleteObj(sel), delAt(() => { const x = ix().sys.get(o.id); return x && sysPt(x); }, from));
      }
      if (sel.kind === 'gateway') {
        return confirmDel(`Удалить гейтвей ${gwName(o)}?`, () => deleteObj(sel), delAt(() => {
          const a = ix().sys.get(o.a), b = ix().sys.get(o.b);
          return a && b ? sp((a.x + b.x) / 2 + 0.5, (a.y + b.y) / 2 + 0.5) : null;
        }, from));
      }
      if (sel.kind === 'stub') return confirmDel(`Удалить обрывающийся гейтвей из ${sysName(o.a)}?`, () => deleteObj(sel), delAt(() => sp(o.to[0], o.to[1]), from));
    }
    function addSystem(x, y) {
      const home = homeOf(x, y);
      const id = freeId('New System');
      const s = { id, name: id === 'new-system' ? 'New System' : 'New System ' + id.split('-').pop(), faction: home ? home.faction : 'independent',
        type: 'known', mult: 1, label: 'a', x, y };
      commit(Object.assign({}, S.col, { systems: S.col.systems.concat([s]) }), { sel: { kind: 'system', id }, rerender: true });
      select({ kind: 'system', id });
      const f = panel.querySelector('[data-key="name"]');
      if (f) { f.focus(); f.select(); }
      toast(`Добавлена система ${s.name}${home ? ` (${facName(home.faction)})` : ''}. Задайте название и id.`);
    }
    function addGateway(a, b) {
      const g = a < b ? { a, b, kind: S.gwKind } : { a: b, b: a, kind: S.gwKind };
      commit(Object.assign({}, S.col, { gateways: S.col.gateways.concat([g]) }), { sel: { kind: 'gateway', key: MD.keyOf('gateways', g) }, rerender: true });
      renderTabs();
    }
    function addStub(a, to) {
      const g = { a, to, kind: S.gwKind };
      commit(Object.assign({}, S.col, { stubs: S.col.stubs.concat([g]) }), { sel: { kind: 'stub', key: MD.keyOf('stubs', g) }, rerender: true });
      renderTabs();
    }
    // the base version of one object back (its changes undone; an added one removed, a removed one restored)
    function revert(e) {
      let arr = S.col[e.name];
      if (e.op === 'order') { // the base's order; objects the base does not have keep theirs, after
        const at = new Map(e.from.map((k, i) => [k, i]));
        arr = arr.map((o, i) => [o, at.has(MD.keyOf(e.name, o)) ? at.get(MD.keyOf(e.name, o)) : e.from.length + i]).sort((a, b) => a[1] - b[1]).map(x => x[0]);
        return commit(Object.assign({}, S.col, { [e.name]: arr }), { rerender: true });
      }
      if (e.name === 'territories' && e.op === 'remove' && arr.length >= MAX_TERR) return toast(`Территорий уже ${arr.length}: больше карта не рисует`);
      // a faction added: its territories cannot become independent. A base territory gets its faction of the base back,
      // a new one made with it (its fresh faction) goes with it; any other: not reverted, the user decides
      const drops = [], backs = [], fname = e.name === 'factions' ? facName(e.key) : '';
      if (e.name === 'factions' && e.op === 'add') {
        for (const t of S.col.territories.filter(x => x.faction === e.key)) {
          const b = baseIx().territories.get(t.id), fr = freshFaction(t);
          if (b && b.faction !== e.key && ix().fac.has(b.faction)) backs.push([t.id, b.faction]);
          else if (!b && fr && fr.id === e.key) drops.push(t);
          else { toast(`Фракцию «${facName(e.key)}» не вернуть: её территория «${t.name || t.id}» — сначала дайте территории другую фракцию или удалите её`); return; }
        }
        if (drops.some(t => followersOf(t.id).length)) { toast(`Фракцию «${facName(e.key)}» не вернуть: за границей её территории следует сосед — сначала отвяжите его`); return; }
      }
      const fresh = e.name === 'territories' && e.op === 'add' ? freshFaction(ix().terr.get(e.key)) : null;
      if (e.op === 'add') arr = arr.filter(o => MD.keyOf(e.name, o) !== e.key);
      else if (e.op === 'remove') arr = arr.concat([e.from]);
      else arr = arr.map(o => (MD.keyOf(e.name, o) === e.key ? e.from : o));
      let col = Object.assign({}, S.col, { [e.name]: arr });
      if (e.name === 'systems' && e.op === 'add') {
        col.gateways = col.gateways.filter(g => g.a !== e.key && g.b !== e.key);
        col.stubs = col.stubs.filter(g => g.a !== e.key);
      }
      if (e.name === 'factions' && e.op === 'add') { // its systems become independent
        col.systems = col.systems.map(x => (x.faction === e.key ? patch(x, { faction: 'independent' }) : x));
        const back = new Map(backs), dropIds = new Set(drops.map(t => t.id));
        col.territories = col.territories.filter(x => !dropIds.has(x.id)).map(x => (back.has(x.id) ? patch(x, { faction: back.get(x.id) }) : x));
      }
      if (fresh) col = dropUnused(col, fresh.id); // a territory added: its fresh faction goes too when nothing else has it
      const facGone = fresh && !col.factions.some(f => f.id === fresh.id);
      // a border back as it was takes along the borders tied to it by a double line (see borderPartners)
      let tied = null;
      if (e.name === 'territories' && (e.op !== 'change' || e.fields.some(f => f.field === 'points' || f.field === 'holes'))) {
        tied = borderPartners(e.key);
        if (tied.fresh.length) { toast(`«${terrNameAny(e.key)}» не вернуть: к ней привязана новая территория ${namesRu(tied.fresh)} — сначала отвяжите её («Отвязать» в панели «Граница»)`); return; }
        const B = baseIx().territories, have = new Set(col.territories.map(t => t.id));
        if (tied.restored.length && col.territories.length + tied.restored.length > MAX_TERR) return toast(`Территорий уже ${col.territories.length}: больше карта не рисует`);
        col.territories = col.territories.map(t => (tied.borders.includes(t.id) ? patch(t, { points: B.get(t.id).points, holes: B.get(t.id).holes }) : t))
          .concat(tied.restored.filter(id => !have.has(id)).map(id => B.get(id)));
      }
      commit(col, { rerender: true });
      if (drops.length) toast(`Вместе с фракцией «${fname}» убрана её территория ${drops.map(t => `«${t.name || t.id}»`).join(', ')}: они созданы вместе. Отменить: Ctrl+Z`);
      else if (facGone) toast(`Вместе с территорией убрана её фракция «${fresh.name}»: они созданы вместе. Отменить: Ctrl+Z`);
      if (tied && (tied.borders.length || tied.restored.length)) toast(`Вместе с «${terrNameAny(e.key)}» ${[tied.borders.length ? `${tied.borders.length > 1 ? 'возвращены границы' : 'возвращена граница'} ${namesRu(tied.borders)}` : '',
        tied.restored.length ? `${tied.restored.length > 1 ? 'восстановлены' : 'восстановлена'} ${namesRu(tied.restored)}` : ''].filter(Boolean).join(' и ')}: одна привязана к другой, и по отдельности они не сходятся. Отменить: Ctrl+Z`);
    }
    // The territories a border's revert takes along: tied to territory `id` by a double line (either way) in the base
    // or now, and so on from them, whose border is not as in the base: { borders (changed: their rings go back to the
    // base, the rest of them stays), restored (removed: back whole), fresh (new: no base to go back to — the revert is
    // refused) }. One of a pair reverted alone would not fit the other (a broken frontier, or a border at 3.9x where
    // the double line kept 4)
    function borderPartners(id) {
      const tiedIn = (col, a) => {
        const t = col.territories.find(x => x.id === a), out = new Set(followersIn(col, a));
        if (t) for (const r of ringsOf(t)) for (const p of r) if (GEO.isFollow(p)) out.add(p.follow);
        return out;
      };
      const B = baseIx().territories, seen = new Set([id]), queue = [id], res = { borders: [], restored: [], fresh: [] };
      while (queue.length) {
        const a = queue.shift();
        for (const b of new Set([...tiedIn(S.base, a), ...tiedIn(S.col, a)])) {
          if (seen.has(b)) continue;
          seen.add(b);
          const cur = ix().terr.get(b), base = B.get(b);
          if (!base) { if (cur) res.fresh.push(b); continue; }
          if (!cur) res.restored.push(b);
          else if (JSON.stringify(ringsOf(cur)) !== JSON.stringify(ringsOf(base))) res.borders.push(b);
          else continue; // as it was: the tie holds there
          queue.push(b);
        }
      }
      return res;
    }

    // ---------- a system's look: type, star, marker, label (the panel and the quick menu on the map) ----------
    const FONT = getComputedStyle(document.documentElement).getPropertyValue('--mono').trim() || 'monospace';
    const PLUS_TYPES = ['populated', 'empty', 'known', 'dead']; // drawn as pluses: one, two or three by `mult`
    const TYPE_SHORT = { populated: 'заселённая', empty: 'пустая', known: 'известная', dead: 'мёртвая',
      blackhole: 'чёрная дыра', gestalt: 'гештальт', unknown: 'неизвестно где' };
    // a marker as the map and the legend draw it (MapCore.drawMarker), w x h CSS px
    function markerIcon(n, w = 26, ht = 22) {
      const r = devicePixelRatio || 1, c = h('canvas', { class: 'ed-mk', 'aria-hidden': 'true' });
      c.width = Math.round(w * r); c.height = Math.round(ht * r);
      c.style.width = w + 'px'; c.style.height = ht + 'px';
      const ctx = c.getContext('2d');
      ctx.setTransform(r, 0, 0, r, w / 2 * r, ht / 2 * r);
      MapCore.drawMarker(ctx, n, FONT);
      return c;
    }
    // Pickers for a system's look; each click is one step: apply(patch). The icons show the look that click gives
    // the factions as chips (swatch and short name); onPick(id)
    function factionChips(current, onPick, keyPrefix = 'fac.', facs = S.col.factions) {
      return facs.map(f => h('button', { type: 'button', class: 'ed-opt ed-facchip', 'data-key': keyPrefix + f.id, 'aria-pressed': String(f.id === current),
        title: f.full || f.name, onclick: () => onPick(f.id) }, h('span', { class: 'chip', style: `color:${f.color}` }), h('span', { text: f.name })));
    }
    // Pickers for a system's look; each click is one step: apply(patch). The icons show the look that click gives.
    // Type and multiplicity are one choice each; the traits (capital, Dyson sphere) go with any type and together.
    // withFaction: the faction chips first (the quick menu)
    function lookControls(o, apply, withFaction) {
      const opt = (key, on, title, kids, p) => h('button', { type: 'button', class: 'ed-opt', 'data-key': 'look.' + key, 'aria-pressed': String(!!on), title, onclick: () => apply(p) }, kids);
      const group = (label, cls, items) => h('div', { class: 'ed-look-g' }, h('div', { class: 'ed-look-h', text: label }), h('div', { class: 'ed-look-row ' + cls }, items));
      const plus = PLUS_TYPES.includes(o.type), plusType = plus ? o.type : 'known';
      const multNote = !plus ? ' (видна у заселённых, пустых, известных, мёртвых)' : o.capital ? ' (у столицы не видна)' : '';
      return h('div', { class: 'ed-look' },
        withFaction ? group(labelOf('systems', 'faction'), 'facs', factionChips(o.faction, id => apply({ faction: id }), 'look.fac.')) : null,
        group(labelOf('systems', 'type'), 'types', SPEC.systems.fields.type.values.map(v => opt('type.' + v, o.type === v, TYPE_RU[v] || v,
          [markerIcon({ id: o.id, type: v, mult: o.mult, capital: o.capital }), h('span', { text: TYPE_SHORT[v] || v })], { type: v }))),
        group(labelOf('systems', 'mult') + multNote, 'mults',
          SPEC.systems.fields.mult.values.map(v => opt('mult.' + v, o.mult === v, MULT_RU[v] || String(v),
            [markerIcon({ type: plusType, mult: v }), h('span', { text: MULT_RU[v] || String(v) })], { mult: v }))),
        group('Особенности — можно вместе', 'traits', [
          opt('capital', o.capital, o.capital ? 'Столица фракции: снять' : 'Столица фракции: пульсирует, крупная подпись видна всегда, «столица» в легенде',
            [markerIcon({ id: o.id, type: o.type, mult: o.mult, capital: true }, 22, 20), h('span', { text: 'столица' })], { capital: o.capital ? undefined : true }),
          opt('dyson', o.dyson, o.dyson ? 'Сфера Дайсона: снять' : 'Сфера Дайсона: система рисуется сферой',
            [markerIcon({ type: o.type, dyson: true, capital: o.capital }, 22, 20), h('span', { text: 'сфера Дайсона' })], { dyson: o.dyson ? undefined : true }),
        ]),
        group('Подпись', 'labels', [
          opt('label.a', o.label === 'a' && !o.nolabel, 'Название над системой', h('span', { text: 'над' }), { label: 'a', nolabel: undefined }),
          opt('label.b', o.label === 'b' && !o.nolabel, 'Название под системой', h('span', { text: 'под' }), { label: 'b', nolabel: undefined }),
          opt('nolabel', o.nolabel, 'Без подписи на карте', h('span', { text: 'без подписи' }), { nolabel: o.nolabel ? undefined : true }),
        ]));
    }
    function applyLook(id, p) {
      hist.merge = null;
      const o = ix().sys.get(id);
      if (!o || Object.keys(p).every(k => o[k] === p[k])) return;
      commit(withObj('systems', id, s => patch(s, p)), { rerender: S.tab === 'object' });
      hist.merge = null;
    }

    // the faction picker under an element (the card's faction chip, the panel's faction button): one click, one step
    const facPick = h('div', { class: 'ed-facpick', hidden: true, role: 'dialog', 'aria-label': 'Фракция' });
    // (a system's or a territory's: the selected one)
    function openFacPicker(anchor) {
      if (facShut && facShut === anchor) { facShut = null; return; } // the press that closed it, on its anchor
      const o = selObj(), terr = !!o && S.sel.kind === 'territory';
      if (!o || (S.sel.kind !== 'system' && !terr)) return;
      facAnchor = anchor;
      const title = terr ? 'Фракция территории' : 'Фракция системы';
      facPick.textContent = '';
      facPick.setAttribute('aria-label', title);
      // a territory: any faction but the independents (they claim nothing), or a new one named with the territory
      const pick = id => { closeFacPicker(); if (terr) setTerritoryFaction(o.id, id); else applyLook(o.id, { faction: id }); };
      const chips = factionChips(o.faction, pick, 'pick.', terr ? S.col.factions.filter(f => f.id !== 'independent') : S.col.factions);
      if (terr) chips.push(h('button', { type: 'button', class: 'ed-opt ed-facchip ed-facnew', 'data-key': 'pick.' + NEW_PICK,
        title: 'Новая фракция с именем территории (её цвет и описание — во вкладке «Фракции»)', onclick: () => pick(NEW_PICK) }, h('span', { text: '+ Новая фракция' })));
      facPick.append(h('div', { class: 'ed-look-h', text: title }), h('div', { class: 'ed-look-row facs' }, chips),
        terr ? h('div', { class: 'ed-note', text: 'Независимым территорию не отдают.' }) : null);
      facPick.hidden = false;
      const r = anchor.getBoundingClientRect(), w = facPick.offsetWidth, hh = facPick.offsetHeight;
      const x = Math.max(8, Math.min(innerWidth - w - 8, r.left)), y = r.bottom + hh + 6 > innerHeight ? Math.max(8, r.top - hh - 6) : r.bottom + 6;
      facPick.style.translate = `${Math.round(x)}px ${Math.round(y)}px`;
      const cur = facPick.querySelector('[aria-pressed="true"]') || facPick.querySelector('button');
      if (cur) cur.focus({ preventScroll: true });
    }
    // a press on the picker's own anchor closes it, and the click that follows must not open it again
    let facAnchor = null, facShut = null;
    function closeFacPicker() { facPick.hidden = true; facAnchor = null; }
    addEventListener('pointerdown', e => {
      facShut = null;
      if (facPick.hidden || facPick.contains(e.target)) return;
      if (facAnchor && facAnchor.contains(e.target)) facShut = facAnchor;
      closeFacPicker();
    }, true);

    const legend = (text, tip) => h('legend', {}, text, tip ? infoTip(tip) : null);
    // ⓘ: a short help behind a small button: it shows on hover, a click pins it (a click again, Esc or a click
    // elsewhere unpins), like a system's card on the map
    const tipBox = h('div', { class: 'ed-tipbox', hidden: true, role: 'tooltip' });
    let tipBtn = null, tipPinned = false;
    function infoTip(text, label = 'Подсказка') {
      const b = h('button', { type: 'button', class: 'ed-info', text: 'i', 'aria-label': label, 'aria-expanded': 'false' });
      b.addEventListener('mouseenter', () => { if (!tipPinned) showTip(b, text); });
      b.addEventListener('mouseleave', () => { if (!tipPinned && tipBtn === b) hideTip(); });
      b.addEventListener('focus', () => { if (!tipPinned) showTip(b, text); });
      b.addEventListener('blur', () => { if (!tipPinned && tipBtn === b) hideTip(); });
      b.addEventListener('click', e => {
        e.stopPropagation();
        if (tipPinned && tipBtn === b) { hideTip(); return; }
        showTip(b, text); tipPinned = true; b.classList.add('on'); tipBox.classList.add('pinned');
      });
      return b;
    }
    function showTip(b, text) {
      if (tipBtn && tipBtn !== b) { tipBtn.classList.remove('on'); tipBtn.setAttribute('aria-expanded', 'false'); }
      tipBtn = b; tipPinned = false; tipBox.classList.remove('pinned');
      tipBox.textContent = text; tipBox.hidden = false; b.setAttribute('aria-expanded', 'true');
      const r = b.getBoundingClientRect(), w = tipBox.offsetWidth, hh = tipBox.offsetHeight;
      const x = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)), y = r.bottom + hh + 6 > innerHeight ? Math.max(8, r.top - hh - 6) : r.bottom + 6;
      tipBox.style.translate = `${Math.round(x)}px ${Math.round(y)}px`;
    }
    function hideTip() {
      if (tipBtn) { tipBtn.classList.remove('on'); tipBtn.setAttribute('aria-expanded', 'false'); }
      tipBtn = null; tipPinned = false; tipBox.hidden = true; tipBox.classList.remove('pinned');
    }
    addEventListener('pointerdown', e => { if (tipPinned && !tipBox.contains(e.target) && !(tipBtn && tipBtn.contains(e.target))) hideTip(); }, true);
    // the panel redraws: a tip whose button is gone goes with it
    const tipGone = () => { if (tipBtn && !tipBtn.isConnected) hideTip(); };

    // the quick menu beside the selected system: its handle (a small button), or a right click on a system
    let quickOpen = false;
    const quick = h('div', { class: 'ed-quick', hidden: true, role: 'dialog', 'aria-label': 'Вид системы на карте' });
    const quickBtn = h('button', { type: 'button', class: 'ed-quick-btn', hidden: true, text: '◈',
      title: 'Вид на карте: тип, звезда, маркер, подпись (или правый клик по системе)', 'aria-label': 'Вид системы на карте',
      onclick: () => (quickOpen ? closeQuick() : openQuick()) });
    function openQuick() {
      if (!(S.sel && S.sel.kind === 'system') || S.tool !== 'select') return;
      quickOpen = true;
      renderQuick();
      quick.hidden = false;
      quickBtn.setAttribute('aria-expanded', 'true');
      placeQuick();
    }
    function closeQuick() {
      if (!quickOpen) return;
      quickOpen = false;
      quick.hidden = true;
      quickBtn.setAttribute('aria-expanded', 'false');
    }
    function renderQuick() {
      const o = selObj();
      if (!o || S.sel.kind !== 'system') return closeQuick();
      const keep = document.activeElement && quick.contains(document.activeElement) ? document.activeElement.dataset.key : null;
      quick.textContent = '';
      quick.append(h('div', { class: 'ed-quick-head' }, h('span', { text: o.name }),
        h('button', { type: 'button', class: 'ed-icon', title: 'Закрыть (Esc)', text: '✕', onclick: closeQuick })),
      lookControls(o, p => applyLook(o.id, p), true));
      if (keep) { const b = quick.querySelector(`[data-key="${CSS.escape(keep)}"]`); if (b) b.focus({ preventScroll: true }); }
    }
    // the handle at the system's upper right, the menu beside it, both kept in the window and out of the dock
    function placeQuick() {
      const o = S.sel && S.sel.kind === 'system' ? selObj() : null;
      const q = o && map.screenOf(o.id);
      const right = dock.getBoundingClientRect().left - 8;
      const show = !!q && S.tool === 'select' && !(DR && DR.moved) && q.x > 0 && q.x < right && q.y > 0 && q.y < innerHeight;
      quickBtn.hidden = !show;
      if (!show) { if (quickOpen && !q) closeQuick(); quick.hidden = true; return; }
      // right of the marker at its height: the name and the faction caption are above or below it, never beside
      const rr = MD.markerKind(o) === 'system' ? 7 : 11;
      quickBtn.style.translate = `${Math.round(q.x + rr + 3)}px ${Math.round(q.y - 10)}px`;
      if (!quickOpen) return;
      quick.hidden = false;
      const w = quick.offsetWidth, hh = quick.offsetHeight;
      let x = q.x + 40, y = q.y - hh / 2;
      if (x + w > right) x = q.x - w - 24;
      x = Math.max(8, x);
      y = Math.max(8, Math.min(innerHeight - hh - 8, y));
      quick.style.translate = `${Math.round(x)}px ${Math.round(y)}px`;
    }
    // a press anywhere else closes it (a right click on a system opens it again: see contextmenu)
    addEventListener('pointerdown', e => {
      if (quickOpen && !quick.contains(e.target) && e.target !== quickBtn) closeQuick();
    }, true);

    // ---------- the overlay (what the core does not draw) ----------
    const view$ = document.getElementById('view');
    const app = document.getElementById('app');
    const ov = h('canvas', { class: 'ed-overlay', 'aria-hidden': 'true' });
    view$.after(ov);
    const octx = ov.getContext('2d');
    const hint = h('div', { class: 'ed-hint', hidden: true });
    app.appendChild(hint);
    app.append(quickBtn, quick, facPick, tipBox);
    let drawRaf = 0;
    // the flash of a change shown from «Изменения» (showChange()): { at, marks }; 1.6 s, a removed object's ghost 3 s
    let FL = null;
    const FL_MS = 1000, GHOST_MS = 2500;
    function drawSoon() { if (!drawRaf) drawRaf = requestAnimationFrame(draw); }
    function sizeOverlay() {
      const r = devicePixelRatio || 1;
      ov.width = Math.round(innerWidth * r); ov.height = Math.round(innerHeight * r);
      drawSoon();
    }
    addEventListener('resize', sizeOverlay);
    sizeOverlay();
    // screen points: a system is drawn at its point + .5, a stub's far end and the territories' rings as they are
    // (+.5 for the rings: see gl-core.js)
    const sp = (x, y) => map.mapToScreen(x, y);
    const sysPt = s => map.mapToScreen(s.x + 0.5, s.y + 0.5);
    const k = () => map.view().k;
    function draw() {
      drawRaf = 0;
      const flashing = FL && performance.now() - FL.at < (FL.marks.ghost ? GHOST_MS : FL_MS);
      if (FL && !flashing) FL = null;
      const r = devicePixelRatio || 1, c = octx;
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, ov.width, ov.height);
      c.setTransform(r, 0, 0, r, 0, 0);
      const I = ix();
      const line = (a, b, color, w, dash) => {
        c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y);
        c.strokeStyle = color; c.lineWidth = w; c.setLineDash(dash || []); c.stroke(); c.setLineDash([]);
      };
      // a gateway marked without hiding it: a thin line on either side, `gap` px off, its own colour and dashes between
      const outline = (a, b, color, w = 1.5, gap = 4) => {
        const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1, nx = -dy / L * gap, ny = dx / L * gap;
        line({ x: a.x + nx, y: a.y + ny }, { x: b.x + nx, y: b.y + ny }, color, w);
        line({ x: a.x - nx, y: a.y - ny }, { x: b.x - nx, y: b.y - ny }, color, w);
      };
      // a gateway drawn over the map's line: a dark halo under it, then its own colour and dashes, thicker
      const gwLine = (a, b, kind, w, haloW, haloA) => {
        line(a, b, `rgba(5,6,10,${haloA})`, haloW);
        c.lineCap = 'round';
        line(a, b, GW_COLOR[kind] || '#fff', w, GW_DASH[kind]);
        c.lineCap = 'butt';
      };
      const ring = (p, rad, color, w, dash) => {
        c.beginPath(); c.arc(p.x, p.y, rad, 0, 2 * Math.PI);
        c.strokeStyle = color; c.lineWidth = w; c.setLineDash(dash || []); c.stroke(); c.setLineDash([]);
      };
      // errors: red
      for (const id of errObjects.territories) {
        const R = rings();
        if (!R || !R[id]) continue;
        c.beginPath();
        for (const rr of R[id]) rr.forEach((p, i) => { const q = sp(p[0] + 0.5, p[1] + 0.5); if (i) c.lineTo(q.x, q.y); else c.moveTo(q.x, q.y); });
        c.closePath();
        c.strokeStyle = 'rgba(255,59,59,.8)'; c.lineWidth = 2; c.setLineDash([6, 4]); c.stroke(); c.setLineDash([]);
      }
      for (const key of errObjects.gateways) {
        const g = I.gw.get(key), a = g && I.sys.get(g.a), b = g && I.sys.get(g.b);
        if (a && b) outline(sysPt(a), sysPt(b), 'rgba(255,59,59,.85)');
      }
      for (const key of errObjects.stubs) {
        const g = I.stub.get(key), a = g && I.sys.get(g.a);
        if (a) outline(sysPt(a), sp(g.to[0], g.to[1]), 'rgba(255,59,59,.85)');
      }
      for (const id of errObjects.systems) {
        const s = I.sys.get(id);
        if (s && !(DR && DR.id === id)) ring(sysPt(s), 13, '#ff3b3b', 2);
      }
      // the selection
      const o = selObj();
      if (o && S.sel.kind === 'gateway') {
        const a = I.sys.get(o.a), b = I.sys.get(o.b);
        // the selection is the gateway itself, bold in its status colour; a faint outline further off marks it
        if (a && b) { outline(sysPt(a), sysPt(b), 'rgba(255,255,255,.25)', 1, 7); gwLine(sysPt(a), sysPt(b), o.kind, 2.6, 7, 0.75); }
      }
      if (o && S.sel.kind === 'stub') {
        const a = I.sys.get(o.a), to = SD ? SD.to : o.to;
        if (a) {
          // while its end is dragged the line itself is not redrawn by the map yet: drawn here in its colour
          outline(sysPt(a), sp(to[0], to[1]), 'rgba(255,255,255,.25)', 1, 7);
          gwLine(sysPt(a), sp(to[0], to[1]), o.kind, 2.6, 7, 0.75);
          const q = sp(to[0], to[1]);
          c.beginPath(); c.arc(q.x, q.y, 5, 0, 2 * Math.PI); c.fillStyle = '#ffd800'; c.fill();
          c.strokeStyle = '#05060a'; c.lineWidth = 1.5; c.stroke();
        }
      }
      if (S.tool === 'select' && hoverGw && !(o && hoverGw.obj === o)) {
        const g = hoverGw.obj, a = I.sys.get(g.a), b = hoverGw.stub ? null : I.sys.get(g.b);
        if (a) gwLine(sysPt(a), b ? sysPt(b) : sp(g.to[0], g.to[1]), g.kind, 2, 6, 0.5);
      }
      // the selected territory's handles: stored vertices filled (a frontier's label amber, a frontier's end blue,
      // diamond: it slides), the corners a frontier makes hollow and dim, edges' middles small and faint
      const BT = borderTarget();
      const VM = VD && VD.moved && !VD.cancel && BT && VD.tid === BT.id ? VD : null;
      if (VM && VM.env) { // the territories following this one too, as they are now (their frontier side follows the vertex)
        const now = VM.last && VM.last.res.rings;
        const fol = VM.env.ids.filter(id => id !== VM.tid).map(id => { const rs = (now && now[id]) || VM.env.start[id]; return { id, rings: rs, box: boxOf(rs) }; });
        drawBand(c, { cur: [VM.x, VM.y], anchors: VM.anchors, others: VM.env.others.concat(fol), blockId: VM.blockId });
      }
      if (VM && VM.snap) drawGuides(c, VM.snap, [VM.x, VM.y]);
      if (BT) {
        const hs = handlesOf(BT);
        const isOn = hd => (VD && !VD.cancel && hd.type === 'vertex' && hd.r === VD.r && hd.k === VD.k) || (!VD && VS && hd.type === 'vertex' && VS.tid === BT.id && hd.r === VS.r && hd.k === VS.k);
        const dot = (q, rad, fill, stroke, diamond) => {
          c.beginPath();
          if (diamond) { c.moveTo(q.x, q.y - rad - 1); c.lineTo(q.x + rad + 1, q.y); c.lineTo(q.x, q.y + rad + 1); c.lineTo(q.x - rad - 1, q.y); c.closePath(); } else c.arc(q.x, q.y, rad, 0, 2 * Math.PI);
          if (fill) { c.fillStyle = fill; c.fill(); }
          c.strokeStyle = stroke; c.lineWidth = 1.5; c.stroke();
        };
        if ((!VD || !VD.moved) && S.tool === 'select') for (const hd of hs) if (hd.type === 'mid') {
          const q = sp(hd.pos[0] + 0.5, hd.pos[1] + 0.5), hov = sameHandle(hd, hoverH);
          dot(q, hov ? 4 : 2.8, hov ? 'rgba(255,255,255,.9)' : 'rgba(5,6,10,.55)', hov ? '#05060a' : 'rgba(255,255,255,.6)');
        }
        for (const hd of hs) if (hd.type === 'follow') {
          const q = sp(hd.pos[0] + 0.5, hd.pos[1] + 0.5), hov = sameHandle(hd, hoverH);
          c.setLineDash([2, 2]);
          dot(q, hov ? 4.5 : 3.5, 'rgba(5,6,10,.5)', hov ? 'rgba(200,210,230,.95)' : 'rgba(180,190,210,.75)');
          c.setLineDash([]);
        }
        for (const hd of hs) if (hd.type === 'vertex') {
          const q = sp(hd.pos[0] + 0.5, hd.pos[1] + 0.5), hov = sameHandle(hd, hoverH), on = isOn(hd);
          const fill = hd.end ? '#7fd8ff' : hd.label ? '#ffd800' : '#ffffff';
          dot(q, hov || on ? 4.6 : 3.6, fill, '#05060a', !!hd.end);
          if (on) ring(q, 8, VD && VD.block ? 'rgba(255,59,59,.95)' : 'rgba(255,216,0,.95)', 1.5);
        }
      }
      if (VM && VM.snap) drawSnapMark(c, VM.snap, [VM.x, VM.y]);
      if (S.tool === 'frontier' && FP) drawFrontierPick(c);
      if (S.tool === 'territory' && DT) drawDraft(c);
      // a system being dragged: its neighbours' keep-out circles, the one it rests against in red
      if (DR && DR.moved) {
        const s = I.sys.get(DR.id), rad = GEOM.minSystemDistance * k();
        for (const n of S.col.systems) {
          if (n.id === DR.id || Math.hypot(n.x - DR.x, n.y - DR.y) > GEOM.minSystemDistance * 4) continue;
          ring(sysPt(n), rad, DR.block === n.id ? 'rgba(255,59,59,.9)' : 'rgba(255,255,255,.25)', DR.block === n.id ? 1.5 : 1, DR.block === n.id ? null : [3, 3]);
        }
        if (s) {
          const q = sp(DR.x + 0.5, DR.y + 0.5);
          c.strokeStyle = 'rgba(255,216,0,.9)'; c.lineWidth = 1;
          c.beginPath(); c.moveTo(q.x - 9, q.y); c.lineTo(q.x + 9, q.y); c.moveTo(q.x, q.y - 9); c.lineTo(q.x, q.y + 9); c.stroke();
        }
      }
      // the gateway tool: the line from its start to the target or the pointer; the target ringed
      if (S.tool === 'gateway') {
        const from = GT.from && I.sys.get(GT.from), tgt = GT.target && I.sys.get(GT.target);
        if (from) ring(sysPt(from), 11, 'rgba(255,216,0,.9)', 1.5);
        if (from && GT.pt) {
          const end = tgt ? sysPt(tgt) : GT.pt;
          const bad = tgt && (GT.target === GT.from);
          line(sysPt(from), end, bad ? 'rgba(255,59,59,.8)' : GW_COLOR[S.gwKind], 2, GT.exists ? null : [6, 4]);
          if (!tgt && GT.shift) { c.beginPath(); c.arc(end.x, end.y, 4, 0, 2 * Math.PI); c.fillStyle = GW_COLOR[S.gwKind]; c.fill(); }
        }
        if (tgt) ring(sysPt(tgt), 14, GT.target === GT.from ? '#ff3b3b' : '#ffffff', 1.5);
        for (const id of GT.through || []) { const s = I.sys.get(id); if (s) ring(sysPt(s), 10, 'rgba(255,165,2,.9)', 1.5, [3, 2]); }
      }
      // the system tool: where a click puts the new system
      if (S.tool === 'system' && AT.p) {
        const q = sp(AT.p.x + 0.5, AT.p.y + 0.5);
        ring(q, GEOM.minSystemDistance * k(), AT.ok ? 'rgba(84,255,101,.8)' : 'rgba(255,59,59,.9)', 1.5, [4, 3]);
        c.strokeStyle = AT.ok ? '#54ff65' : '#ff3b3b'; c.lineWidth = 1.7;
        c.beginPath(); c.moveTo(q.x - 3, q.y); c.lineTo(q.x + 3, q.y); c.moveTo(q.x, q.y - 3); c.lineTo(q.x, q.y + 3); c.stroke();
      }
      // A change shown from «Изменения»: two soft pulses of a pale warm light close to the object, fading out over a
      // second (ease out); a removed object as a calm ghost that fades over 2.5 s
      if (flashing) {
        const t = Math.min(1, (performance.now() - FL.at) / FL_MS), M = FL.marks;
        const a = 0.5 * (1 - t) * (1 - t) * (0.6 + 0.4 * Math.cos(t * Math.PI * 4));
        const col = `rgba(255,236,170,${a.toFixed(3)})`;
        if (a > 0.005) {
          for (const id of M.systems) { const s = I.sys.get(id); if (s) ring(sysPt(s), 10 + 2 * t, col, 1.2); }
          for (const [p0, p1, gone] of M.segs) if (!gone) outline(sp(p0[0], p0[1]), sp(p1[0], p1[1]), col, 1, 3.5);
          for (const r of M.rings) {
            c.beginPath();
            r.forEach((p, i) => { const q = sp(p[0] + 0.5, p[1] + 0.5); if (i) c.lineTo(q.x, q.y); else c.moveTo(q.x, q.y); });
            c.closePath(); c.strokeStyle = col; c.lineWidth = 1.5; c.stroke();
          }
          for (const r of M.paths || []) { // a frontier's two sides
            c.beginPath();
            r.forEach((p, i) => { const q = sp(p[0] + 0.5, p[1] + 0.5); if (i) c.lineTo(q.x, q.y); else c.moveTo(q.x, q.y); });
            c.strokeStyle = col; c.lineWidth = 3; c.lineJoin = 'round'; c.stroke();
          }
        }
        if (M.ghost) {
          const g = Math.max(0, 1 - (performance.now() - FL.at) / GHOST_MS), gc = `rgba(255,175,180,${(0.6 * g).toFixed(3)})`;
          for (const [p0, p1, gone] of M.segs) if (gone) line(sp(p0[0], p0[1]), sp(p1[0], p1[1]), gc, 1.2, [4, 4]);
          for (const r of M.ghostRings || []) {
            c.beginPath();
            r.forEach((p, i) => { const q = sp(p[0] + 0.5, p[1] + 0.5); if (i) c.lineTo(q.x, q.y); else c.moveTo(q.x, q.y); });
            c.closePath(); c.strokeStyle = gc; c.lineWidth = 1.2; c.setLineDash([4, 4]); c.stroke(); c.setLineDash([]);
          }
          const q = sp(M.ghost.x, M.ghost.y);
          if (!M.ghost.noRing) {
            ring(q, 7, gc, 1, [2, 2]);
            c.beginPath(); c.moveTo(q.x - 3, q.y - 3); c.lineTo(q.x + 3, q.y + 3); c.moveTo(q.x + 3, q.y - 3); c.lineTo(q.x - 3, q.y + 3);
            c.strokeStyle = gc; c.lineWidth = 1; c.stroke();
          }
          c.font = '10px ' + FONT; c.textAlign = 'center'; c.fillStyle = gc;
          c.fillText(M.ghost.text, q.x, q.y - 12);
        }
        drawSoon(); // the next frame of the flash
      }
    }
    // ---------- the overlay: a border's vertex being dragged ----------
    // the hatching of the band no border may enter: thin diagonal lines, made once (CSS px); the territory the vertex
    // rests against stronger
    const hatchOf = (() => {
      const made = {};
      return (color, c) => {
        if (made[color]) return made[color];
        const t = document.createElement('canvas'), n = 7;
        t.width = t.height = n;
        const x = t.getContext('2d');
        x.strokeStyle = color; x.lineWidth = 1;
        x.beginPath(); x.moveTo(-1, 1); x.lineTo(1, -1); x.moveTo(0, n); x.lineTo(n, 0); x.moveTo(n - 1, n + 1); x.lineTo(n + 1, n - 1); x.stroke();
        return (made[color] = c.createPattern(t, 'repeat'));
      };
    })();
    const ringsPath = (c, rs) => {
      for (const r of rs) {
        r.forEach((p, i) => { const q = sp(p[0] + 0.5, p[1] + 0.5); if (i) c.lineTo(q.x, q.y); else c.moveTo(q.x, q.y); });
        c.closePath();
      }
    };
    // The band (gap around the other territories, outside them), only near the edges that move: within gap + 70 px
    // of the edges from the point `cur` to each of `anchors`, so a frame stays cheap at any zoom. B: { cur, anchors,
    // others ({ id, rings, box }), blockId (the one it rests against: stronger) }
    function drawBand(c, B) {
      const kk = k(), rad = GEOM.gap * kk + 70, cur = B.cur;
      const path = B.anchors.filter(Boolean).flatMap(a => [a, cur]);
      if (!path.length) path.push(cur);
      const near = boxOf([path]), m = rad / kk;
      c.save();
      c.beginPath();
      for (let i = 0; i < path.length; i += 2) { // circles along each edge: their union is the area hatched
        const a = sp(path[i][0] + 0.5, path[i][1] + 0.5), b = path[i + 1] ? sp(path[i + 1][0] + 0.5, path[i + 1][1] + 0.5) : a;
        const n = Math.min(240, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (rad * 0.5)));
        for (let j = 0; j <= n; j++) {
          const x = a.x + (b.x - a.x) * (n ? j / n : 0), y = a.y + (b.y - a.y) * (n ? j / n : 0);
          c.moveTo(x + rad, y); c.arc(x, y, rad, 0, 2 * Math.PI);
        }
      }
      c.clip();
      const m0 = sp(0.5, 0.5), m1 = sp(MW + 0.5, MH + 0.5); // and inside the map
      c.beginPath(); c.rect(m0.x, m0.y, m1.x - m0.x, m1.y - m0.y); c.clip();
      for (const v of B.others) {
        if (!boxesMeet(v.box, near, m + GEOM.gap)) continue;
        c.save();
        c.beginPath(); c.rect(0, 0, innerWidth, innerHeight); ringsPath(c, v.rings); c.clip('evenodd'); // outside it
        c.beginPath(); ringsPath(c, v.rings);
        c.lineWidth = 2 * GEOM.gap * kk; c.lineJoin = 'round';
        c.strokeStyle = hatchOf(v.id === B.blockId ? 'rgba(255,80,80,.85)' : 'rgba(255,120,120,.4)', c);
        c.stroke();
        c.restore();
      }
      c.restore();
    }
    // the line(s) a vertex stuck to, faint: a parallel along its neighbour's edge, a direction from its vertex, the
    // map's edge near the point
    const GUIDE = 'rgba(150,215,255,.55)', GUIDE_ON = 'rgba(170,225,255,.95)';
    function drawGuides(c, s, at) {
      const seg = (a, b) => {
        const p = sp(a[0] + 0.5, a[1] + 0.5), q = sp(b[0] + 0.5, b[1] + 0.5);
        c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(q.x, q.y); c.stroke();
      };
      c.save();
      c.strokeStyle = GUIDE; c.lineWidth = 1; c.setLineDash([5, 4]);
      const ext = 40 / k();
      for (const g of s.guides) {
        const tq = (at[0] - g.p[0]) * g.d[0] + (at[1] - g.p[1]) * g.d[1], P = t => [g.p[0] + t * g.d[0], g.p[1] + t * g.d[1]];
        if (g.kind === 'parallel') { const L = Math.hypot(g.src[1][0] - g.src[0][0], g.src[1][1] - g.src[0][1]); seg(P(Math.min(0, tq - ext / 2)), P(Math.max(L, tq + ext / 2))); }
        else if (g.kind === 'dir') { const ta = (g.anchor[0] - g.p[0]) * g.d[0] + (g.anchor[1] - g.p[1]) * g.d[1], sg = tq >= ta ? 1 : -1; seg(P(ta - sg * ext / 2), P(tq + sg * ext)); }
        else seg(P(Math.max(g.t0, tq - 1.5 * ext)), P(Math.min(g.t1, tq + 1.5 * ext)));
      }
      c.restore();
    }
    // the target and what it is, beside it (the grid only in the hint: it is there nearly always)
    function drawSnapMark(c, s, at) {
      if (s.kind === 'grid') return;
      const q = sp(at[0] + 0.5, at[1] + 0.5);
      c.save();
      c.strokeStyle = GUIDE_ON; c.lineWidth = 1.4;
      c.beginPath();
      if (s.kind === 'cross') { c.moveTo(q.x - 6, q.y - 6); c.lineTo(q.x + 6, q.y + 6); c.moveTo(q.x + 6, q.y - 6); c.lineTo(q.x - 6, q.y + 6); }
      else c.arc(q.x, q.y, s.kind === 'close' ? 10 : 7, 0, 2 * Math.PI);
      c.stroke();
      c.font = '11px ' + FONT; c.textAlign = 'left'; c.textBaseline = 'bottom';
      // to the right of it, unless the editor's panel would hide it there
      const w = c.measureText(s.label).width, edge = Math.min(innerWidth, dock.getBoundingClientRect().left) - 6;
      const tx = q.x + 11 + w > edge ? q.x - 11 - w : q.x + 11, ty = q.y - 9;
      c.lineWidth = 3; c.strokeStyle = 'rgba(5,6,10,.85)'; c.lineJoin = 'round'; c.strokeText(s.label, tx, ty);
      c.fillStyle = GUIDE_ON; c.fillText(s.label, tx, ty);
      c.restore();
    }
    // The territory tool's ring being drawn: its edges, the next edge to the point a click takes (red to the pointer
    // when there is none), the edge that would close it, faint; the band, the guides and the magnet's mark as for a
    // dragged vertex
    function drawDraft(c) {
      const D = DT, n = D.pts.length, Q = p => sp(p[0] + 0.5, p[1] + 0.5), last = D.pts[n - 1], end = D.cur || D.ptr;
      const seg = (a, b, color, w, dash) => {
        const p = Q(a), q = Q(b);
        c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(q.x, q.y);
        c.strokeStyle = color; c.lineWidth = w; c.setLineDash(dash || []); c.stroke(); c.setLineDash([]);
      };
      if (end) drawBand(c, { cur: end, anchors: n ? [last].concat(n >= 2 ? [D.pts[0]] : []) : [], others: D.others, blockId: D.blockId });
      if (D.snap && D.cur) drawGuides(c, D.snap, D.cur);
      c.save();
      c.lineJoin = 'round'; c.lineCap = 'round';
      if (D.hole && D.own) { // the territory the hole goes into
        c.beginPath(); ringsPath(c, D.own);
        c.strokeStyle = 'rgba(255,216,0,.35)'; c.lineWidth = 1; c.setLineDash([2, 3]); c.stroke(); c.setLineDash([]);
      }
      if (n >= 2) {
        c.beginPath();
        D.pts.forEach((p, i) => { const q = Q(p); if (i) c.lineTo(q.x, q.y); else c.moveTo(q.x, q.y); });
        c.strokeStyle = 'rgba(5,6,10,.7)'; c.lineWidth = 4; c.stroke();
        c.strokeStyle = '#ffd800'; c.lineWidth = 1.8; c.stroke();
      }
      if (n && D.cur) seg(last, D.cur, 'rgba(255,216,0,.9)', 1.5, D.close ? null : [6, 4]);
      else if (n && D.ptr) seg(last, D.ptr, 'rgba(255,59,59,.85)', 1.2, [3, 3]);
      if (n >= 2 && D.cur && !D.close) seg(D.cur, D.pts[0], 'rgba(255,216,0,.3)', 1, [2, 4]);
      D.pts.forEach((p, i) => {
        const q = Q(p);
        c.beginPath(); c.arc(q.x, q.y, i ? 3.2 : 4.2, 0, 2 * Math.PI);
        c.fillStyle = i ? '#ffffff' : '#ffd800'; c.fill();
        c.strokeStyle = '#05060a'; c.lineWidth = 1.5; c.stroke();
        if (!i && n >= 3) { // it closes the ring
          c.beginPath(); c.arc(q.x, q.y, D.close ? 9 : 7, 0, 2 * Math.PI);
          c.strokeStyle = D.close ? 'rgba(84,255,101,.95)' : 'rgba(255,216,0,.6)'; c.lineWidth = 1.5; c.stroke();
        }
      });
      if (D.cur && !D.close) {
        const q = Q(D.cur);
        c.strokeStyle = D.block ? '#ffb020' : '#54ff65'; c.lineWidth = 1.6;
        c.beginPath(); c.moveTo(q.x - 5, q.y); c.lineTo(q.x + 5, q.y); c.moveTo(q.x, q.y - 5); c.lineTo(q.x, q.y + 5); c.stroke();
      } else if (!D.cur && D.ptr && D.block) {
        const q = Q(D.ptr);
        c.strokeStyle = '#ff3b3b'; c.lineWidth = 1.6;
        c.beginPath(); c.moveTo(q.x - 4, q.y - 4); c.lineTo(q.x + 4, q.y + 4); c.moveTo(q.x + 4, q.y - 4); c.lineTo(q.x - 4, q.y + 4); c.stroke();
      }
      c.restore();
      if (D.snap && D.cur && D.snap.kind !== 'close') drawSnapMark(c, D.snap, D.cur);
    }
    // «Сделать двойной линией»: the first end picked (ringed), and with the vertex under the pointer the preview: the
    // master's side amber with its labels, the follower's side as it is (faint) and as it would be (cyan); a refusal: the
    // pair in red
    function drawFrontierPick(c) {
      const t = ix().terr.get(FP.tid);
      if (!t) return;
      const Q = p => sp(p[0] + 0.5, p[1] + 0.5);
      const path = (pts, color, w, dash) => {
        c.beginPath();
        pts.forEach((p, i) => { const q = Q(p); if (i) c.lineTo(q.x, q.y); else c.moveTo(q.x, q.y); });
        c.strokeStyle = color; c.lineWidth = w; c.setLineDash(dash || []); c.stroke(); c.setLineDash([]);
      };
      const L = layoutRing(t.points, byIdWith(), t.id), pos = k => (L ? L.pts[L.at[k]] : t.points[k]);
      c.save();
      c.lineJoin = 'round'; c.lineCap = 'round';
      const plan = FP.plan;
      if (plan && plan.ok) {
        path(plan.side, 'rgba(5,6,10,.7)', 6); path(plan.side, '#ffb020', 3);
        path(plan.before, 'rgba(255,255,255,.45)', 1.2, [3, 3]);
        path(plan.after, 'rgba(5,6,10,.7)', 5); path(plan.after, '#7fd8ff', 2.4);
        c.font = '11px ' + FONT; c.textBaseline = 'bottom';
        for (const [p, l] of [[plan.side[0], plan.from], [plan.side[plan.side.length - 1], plan.to]]) {
          const q = Q(p);
          c.beginPath(); c.arc(q.x, q.y, 4.5, 0, 2 * Math.PI); c.fillStyle = '#ffd800'; c.fill(); c.strokeStyle = '#05060a'; c.lineWidth = 1.5; c.stroke();
          c.lineWidth = 3; c.strokeStyle = 'rgba(5,6,10,.85)'; c.strokeText(l, q.x + 8, q.y - 6);
          c.fillStyle = '#ffd800'; c.fillText(l, q.x + 8, q.y - 6);
        }
      }
      const mark = (k, color) => { const q = Q(pos(k)); c.beginPath(); c.arc(q.x, q.y, 8, 0, 2 * Math.PI); c.strokeStyle = color; c.lineWidth = 2; c.stroke(); };
      if (FP.a != null) mark(FP.a, plan && !plan.ok ? 'rgba(255,59,59,.95)' : '#7fd8ff');
      if (FP.b != null) mark(FP.b, plan && !plan.ok ? 'rgba(255,59,59,.95)' : '#7fd8ff');
      c.restore();
    }
    map.on('view', () => { drawSoon(); placeHint(); placeAsk(); placeQuick(); if (S.tool === 'territory' && DT && P.in) drawTo(P.x, P.y, P.alt); else hintSoon(); });

    // the hint beside the pointer (or a system)
    let hintAt = null;
    function showHint(text, at, tone) {
      if (!text) { hint.hidden = true; hintAt = null; return; }
      hint.textContent = text;
      hint.className = 'ed-hint' + (tone ? ' ' + tone : '');
      hint.hidden = false;
      hintAt = at;
      placeHint();
    }
    // What the hint must not cover while a border is drawn or dragged (client px): the point being placed, its edges
    // to the neighbouring vertices, the ring drawn so far, and the other territories' borders near it (where their
    // hatched band is). [] otherwise
    function hintAvoid() {
      const out = [], Q = p => sp(p[0] + 0.5, p[1] + 0.5);
      let cur = null, anchors = [], others = [], path = [];
      if (VD && VD.moved && !VD.cancel) { cur = [VD.x, VD.y]; anchors = VD.anchors.filter(Boolean); others = VD.env ? VD.env.others : []; }
      else if (S.tool === 'territory' && DT) {
        cur = DT.cur || DT.ptr; others = DT.others; path = DT.pts;
        const n = DT.pts.length;
        if (n) anchors = [DT.pts[n - 1]].concat(n >= 2 ? [DT.pts[0]] : []);
      }
      if (!cur) return out;
      // each point with its weight: the point itself and its edges count most, the neighbours' borders least
      const c = Q(cur), RAD = 190;
      out.push({ x: c.x, y: c.y, w: 3 });
      const seg = (p, q, near, w) => {
        const n = Math.min(60, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / 14));
        for (let i = 0; i <= n; i++) {
          const x = p.x + (q.x - p.x) * i / (n || 1), y = p.y + (q.y - p.y) * i / (n || 1);
          if (!near || Math.hypot(x - c.x, y - c.y) < RAD) out.push({ x, y, w });
        }
      };
      for (const a of anchors) seg(Q(a), c, false, 1.5);
      for (let i = 0; i + 1 < path.length; i++) seg(Q(path[i]), Q(path[i + 1]), true, 1);
      const m = RAD / k(), box = [cur[0] - m, cur[1] - m, cur[0] + m, cur[1] + m];
      for (const v of others) {
        if (!boxesMeet(v.box, box, GEOM.gap)) continue;
        for (const r of v.rings) for (let j = 0; j < r.length; j++) {
          const a = r[j], b = r[(j + 1) % r.length];
          if (!boxesMeet([Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])], box, GEOM.gap)) continue;
          seg(Q(a), Q(b), true, 0.6);
        }
      }
      return out;
    }
    // Beside the pointer, inside the map's part of the window (not over the dock). While a border is drawn or dragged:
    // on the side that covers the least of hintAvoid(), preferring the side the pointer moves away from and the side it
    // stood on last (no jumping about); otherwise below right of the pointer, as ever
    let hintSide = null;
    const HINT_SIDES = [[1, 1], [1, -1], [-1, 1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]];
    function placeHint() {
      if (hint.hidden || !hintAt) return;
      const w = hint.offsetWidth, hh = hint.offsetHeight, a = hintAt;
      const F = { l: 8, t: 8, r: Math.min(innerWidth, dock.getBoundingClientRect().left) - 8, b: innerHeight - 8 };
      const avoid = hintAvoid(), v = P.v;
      const at = ([dx, dy]) => [dx > 0 ? a.x + 16 : dx < 0 ? a.x - 16 - w : a.x - w / 2, dy > 0 ? a.y + 18 : dy < 0 ? a.y - 14 - hh : a.y - hh / 2];
      let best = HINT_SIDES[0], bs = Infinity;
      HINT_SIDES.forEach((sd, i) => {
        const [x, y] = at(sd);
        let s = i * 0.5 + 60 * (Math.max(0, F.l - x) + Math.max(0, x + w - F.r) + Math.max(0, F.t - y) + Math.max(0, y + hh - F.b));
        if (avoid.length) {
          for (const q of avoid) if (q.x > x - 8 && q.x < x + w + 8 && q.y > y - 8 && q.y < y + hh + 8) s += 30 * q.w;
          if (v) s -= 12 * -(sd[0] * v.x + sd[1] * v.y) / Math.hypot(sd[0], sd[1]);
          if (hintSide && sd[0] === hintSide[0] && sd[1] === hintSide[1]) s -= 20;
        }
        if (s < bs) { bs = s; best = sd; }
      });
      hintSide = avoid.length ? best : null;
      let [x, y] = at(best);
      x = Math.max(F.l, Math.min(F.r - w, x)); y = Math.max(F.t, Math.min(F.b - hh, y));
      hint.style.translate = `${Math.round(x)}px ${Math.round(y)}px`;
    }
    // the hint again for where the pointer is, a frame later: after a click, an edit, Esc or a camera's move the
    // pointer stays put while what is under it changes
    let hintRaf = 0;
    function hintSoon() {
      if (!hintRaf) hintRaf = requestAnimationFrame(() => { hintRaf = 0; if (P.in && !DR && !SD && !VD) pointerHint(); });
    }

    // A question with buttons next to a point on the map (not modal; Esc, a press on the map or, for a deletion, the
    // next edit, another selection or focus going elsewhere closes it). o.del: a deletion's confirmation — its first
    // button deletes (focused: Enter), Esc cancels; the focus goes back where it was
    const ask = h('div', { class: 'ed-ask', hidden: true, role: 'dialog' });
    app.appendChild(ask);
    let askAt = null, askOk = null, askCol = null, askBack = null;
    function showAsk(text, buttons, at, o = {}) {
      const back = ask.hidden ? document.activeElement : askBack;
      ask.textContent = '';
      ask.className = 'ed-ask' + (o.del ? ' del' : '');
      ask.setAttribute('role', o.del ? 'alertdialog' : 'dialog');
      ask.setAttribute('aria-label', o.del ? 'Подтвердите удаление' : 'Вопрос');
      // a deletion done: the focus does not go back (its object, and the field it was in, may be gone)
      ask.append(h('p', { text }), h('div', { class: 'ed-ask-b' }, buttons.map(([t, fn, cls], i) => h('button', { type: 'button', class: cls || '', text: t, onclick: () => { closeAsk(!(o.del && i === 0)); fn(); } }))));
      ask.hidden = false;
      askAt = at;
      askOk = o.del ? buttons[0][1] : null;
      askCol = o.del ? S.col : null;
      askBack = back;
      placeAsk();
      const b = ask.querySelector('button');
      if (b) b.focus({ preventScroll: true });
    }
    function closeAsk(restore = true) {
      if (ask.hidden) return;
      const back = askBack, inside = ask.contains(document.activeElement);
      ask.hidden = true; askAt = null; askOk = null; askCol = null; askBack = null;
      if (inside && restore && back && back.isConnected && back !== document.body) back.focus({ preventScroll: true });
      else if (inside) document.activeElement.blur();
    }
    // a deletion asks first: what goes, and what goes or changes with it; ok() does it (one step of undo)
    const confirmDel = (text, ok, at, okText = 'Удалить') => showAsk(text, [[okText, ok, 'danger'], ['Отмена', () => {}]], at, { del: true });
    addEventListener('focusin', e => { if (askOk && !ask.contains(e.target)) closeAsk(); });
    function placeAsk() {
      if (ask.hidden || !askAt) return;
      const q = askAt();
      if (!q) return closeAsk();
      const w = ask.offsetWidth, hh = ask.offsetHeight, right = Math.min(innerWidth, dock.getBoundingClientRect().left) - 8;
      let x = q.x + 18, y = q.y - hh / 2;
      if (x + w > right) x = q.x - w - 18;
      x = Math.max(8, x);
      y = Math.max(8, Math.min(innerHeight - hh - 8, y));
      ask.style.translate = `${Math.round(x)}px ${Math.round(y)}px`;
    }

    // ---------- input on the map ----------
    // the pointer as last seen over the map (client px) and Alt (soft magnets off)
    const P = { x: 0, y: 0, in: false, alt: false, shift: false, v: null };
    // a system drag: { id, pointerId, dx, dy (grab offset, map units), x, y (where it is now), x0, y0, moved, block,
    // ignore: neighbours it already was too close to, home0: its territory before }
    let DR = null;
    // a stub's far end being dragged: { key, pointerId, to }
    let SD = null;
    // A border's vertex being dragged: { tid, r: ring, k: raw index, pointerId, cx0, cy0, moved, insert (a new vertex
    // from an edge's middle), base (the territory with element k to be replaced), t (as it is now), x, y (stored
    // point now), dx, dy (grab offset, map units), line ({ p, d }: a frontier end slides along this line), lineRange
    // ([s0, s1]: how far along it), block (why it stopped), followers (names) }
    let VD = null;
    // the selected vertex of the selected territory { tid, r, k } (Delete removes it); the handle under the pointer
    let VS = null, hoverH = null, hintHold = 0;
    // the gateway tool: the chain's last system, the magnet's target, the pointer, flags for the hint
    const GT = { from: null, target: null, pt: null, exists: false, shift: false, through: [] };
    // the system tool: the point a click would take and whether it is free
    const AT = { p: null, ok: false };
    // The territory tool: the ring being drawn (newDraw()): { hole: the territory a hole goes into (null: a new
    // territory), pts: the vertices placed, cur: where a click puts the next one (null: nowhere), ptr: the pointer's
    // point, close: a click closes the ring, block (why the point rests where it does), blockId, closeWhy, snap,
    // others: the territories kept gap from ({ id, name, rings, box }), own: the hole's territory's rings, base and
    // lines: the magnets, closeRes: the ring's check once closed (for pts.length) }
    let DT = null;
    // «Сделать двойной линией» (the tool 'frontier'): the two ends of a side of the selected territory's outline, picked
    // on the map: { tid, a (the first end: raw index; null: none yet), b (the vertex under the pointer), plan
    // (frontierPlan(tid, a, b)) }
    let FP = null;
    let suppressClick = 0;
    let hoverGw = null;
    // a swallowed press (on a point that cannot be dragged): its pointer, until it is let go
    let FX = null;

    const toMapPt = (cx, cy) => map.toMap(cx, cy);
    // o.hole: the territory tool draws a hole in that territory. 'frontier': the ends of a double line on the selected
    // territory (from its «Граница» panel)
    function setTool(t, o = {}) {
      if (t === 'territory' && !o.hole && S.col.territories.length >= MAX_TERR) {
        toast(`Территорий уже ${S.col.territories.length}: больше карта не рисует. Чтобы нарисовать новую, удалите ненужную.`);
        return;
      }
      if (t === 'frontier' && !(S.sel && S.sel.kind === 'territory' && selObj())) return;
      const was = S.tool;
      S.tool = t;
      VS = null; // a selected vertex belongs to the select tool (else Esc and Delete would act on it unseen)
      DT = t === 'territory' ? newDraw(o.hole || null) : null;
      if (DT && o.faction) DT.faction = o.faction; // drawn for a faction that has none
      FP = t === 'frontier' ? { tid: S.sel.id, t: selObj(), a: null, b: null, plan: null } : null;
      if ((was === 'frontier' || t === 'frontier') && S.tab === 'object') renderTab();
      GT.from = null; GT.target = null; GT.through = [];
      AT.p = null;
      document.body.dataset.edTool = t;
      bar.querySelectorAll('[data-tool]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tool === t)));
      gwKindSel.hidden = t !== 'gateway';
      if (t !== 'select') closeQuick();
      placeQuick();
      showHint(null);
      setLit();
      drawSoon();
      if (P.in) pointerHint();
    }

    // the nearest system within the magnet's radius of a client point (hysteresis: `keep` stays until 1.3 R)
    function magnetSystem(cx, cy, keep) {
      const R = MAG.system, I = ix();
      if (keep) {
        const s = I.sys.get(keep);
        if (s) { const q = sysPt(s); if (Math.hypot(q.x - cx, q.y - cy) <= R * MAG.release) return keep; }
      }
      let best = null, bd = R;
      for (const s of S.col.systems) {
        const q = sysPt(s), d = Math.hypot(q.x - cx, q.y - cy);
        if (d <= bd) { bd = d; best = s.id; }
      }
      return best;
    }
    // the gateway or stub whose line passes within GW_HIT px of a client point
    function gatewayAt(cx, cy) {
      const I = ix();
      let best = null, bd = GW_HIT;
      const test = (obj, a, b, stub) => {
        const d = GEO.pointSegDist([cx, cy], [a.x, a.y], [b.x, b.y]);
        if (d <= bd) { bd = d; best = { obj, stub }; }
      };
      for (const g of S.col.gateways) { const a = I.sys.get(g.a), b = I.sys.get(g.b); if (a && b) test(g, sysPt(a), sysPt(b), false); }
      for (const g of S.col.stubs) { const a = I.sys.get(g.a); if (a) test(g, sysPt(a), sp(g.to[0], g.to[1]), true); }
      return best;
    }
    // third systems a gateway from a to b passes closer than NEAR_SYSTEM to (map units)
    function through(a, b) {
      const out = [];
      for (const s of S.col.systems) {
        if (s.id === a.id || s.id === b.id) continue;
        if (GEO.pointSegDist([s.x, s.y], [a.x, a.y], [b.x, b.y]) < NEAR_SYSTEM) out.push(s.id);
      }
      return out;
    }
    const gwExists = (a, b) => ix().gw.has([a, b].sort().join('|'));

    // the hint and targets for where the pointer is now
    function pointerHint() {
      const cx = P.x, cy = P.y;
      if (S.tool === 'gateway') {
        GT.pt = { x: cx, y: cy };
        GT.shift = P.shift;
        GT.target = P.alt ? (map.hitAt(cx, cy).kind === 'system' ? map.hitAt(cx, cy).id : null) : magnetSystem(cx, cy, GT.target);
        GT.exists = false; GT.through = [];
        const I = ix(), from = GT.from && I.sys.get(GT.from), tgt = GT.target && I.sys.get(GT.target);
        let text = null, tone = '';
        if (!from) {
          if (tgt) text = `Клик — начать гейтвей от ${tgt.name}`;
          else text = 'Гейтвей: клик по системе — начало линии';
        } else if (tgt && tgt.id === from.id) {
          text = 'Гейтвей из системы в неё же невозможен'; tone = 'bad';
        } else if (tgt) {
          if (gwExists(from.id, tgt.id)) { GT.exists = true; text = `Гейтвей ${from.name} — ${tgt.name} уже есть · клик — выбрать его`; tone = 'muted'; }
          else {
            GT.through = through(from, tgt);
            text = `Клик — гейтвей ${from.name} — ${tgt.name} (${KIND_RU[S.gwKind]})`;
            if (GT.through.length) { text += `\nпроходит через ${GT.through.map(sysName).join(', ')}`; tone = 'warn'; }
          }
        } else if (P.shift) {
          text = `Клик — обрывающийся гейтвей из ${from.name} (${KIND_RU[S.gwKind]})`;
        } else {
          text = `От ${from.name}: наведите на систему · Shift+клик — обрыв · Esc, правая кнопка — закончить`; tone = 'muted';
        }
        showHint(text, { x: cx, y: cy }, tone);
        setLit();
        drawSoon();
        return;
      }
      if (S.tool === 'territory') { if (DT) drawTo(cx, cy, P.alt); return; }
      if (S.tool === 'frontier') { if (FP) frontierHover(cx, cy); return; }
      if (S.tool === 'system') {
        const m = toMapPt(cx, cy);
        let x = m.x - 0.5, y = m.y - 0.5;
        x = P.alt ? fix(x) : snap(x); y = P.alt ? fix(y) : snap(y);
        x = Math.min(MW, Math.max(0, x)); y = Math.min(MH, Math.max(0, y));
        const near = S.col.systems.find(s => Math.hypot(s.x - x, s.y - y) < GEOM.minSystemDistance - 1e-9);
        AT.p = { x, y }; AT.ok = !near;
        const home = homeOf(x, y);
        showHint(near ? `Слишком близко к ${near.name} (меньше ${GEOM.minSystemDistance})` : `Клик — новая система (${x}, ${y})${home ? ' · ' + home.name : ''}`, { x: cx, y: cy }, near ? 'bad' : '');
        drawSoon();
        return;
      }
      // the select tool: a selected territory's handles, else gateways light up under the pointer
      if (!DR && !SD && !VD) {
        const hd = handleAt(cx, cy);
        if (!sameHandle(hd, hoverH)) { hoverH = hd; drawSoon(); }
        view$.classList.toggle('ed-h', !!hd);
        if (hd) view$.dataset.edHandle = hd.type === 'mid' ? 'mid' : hd.type === 'follow' ? 'fixed' : 'vertex';
        else delete view$.dataset.edHandle;
        const hit = hd ? { kind: null } : map.hitAt(cx, cy);
        const g = hd || hit.kind === 'system' ? null : gatewayAt(cx, cy);
        if ((g && g.obj) !== (hoverGw && hoverGw.obj)) { hoverGw = g; drawSoon(); }
        view$.classList.toggle('ed-over-gw', !!g);
        if (performance.now() < hintHold) return;
        showHint(hd ? handleHint(hd) : null, { x: cx, y: cy }, hd && hd.type === 'follow' ? 'muted' : '');
      }
    }

    // «Сделать двойной линией»: the vertex under the pointer, and with the first end picked, the plan for the pair
    const pickHandle = (cx, cy) => { const hd = handleAt(cx, cy); return hd && hd.type !== 'mid' ? hd : null; }; // no middles here
    function frontierHover(cx, cy) {
      const hd = pickHandle(cx, cy);
      FP.b = null; FP.plan = null;
      let text, tone = '';
      if (hd && hd.type === 'vertex' && hd.r === 0) {
        if (FP.a == null) text = 'Клик — первый конец участка вдоль соседа';
        else if (hd.k === FP.a) { text = 'Клик — снять первый конец'; tone = 'muted'; }
        else {
          FP.b = hd.k;
          FP.plan = frontierPlan(FP.tid, FP.a, hd.k);
          const pl = FP.plan;
          if (pl.ok) text = `Клик — граница «${terrName(FP.tid)}» будет повторять «${terrName(pl.masterId)}» · ${shiftWords(pl.shift)}${pl.reversed ? '\nпорядок вершин развернётся' : ''}`;
          else { text = 'Не получится: ' + pl.ru; tone = 'bad'; }
        }
      } else if (hd && hd.type === 'follow') { text = `Здесь граница уже привязана к «${terrName(hd.master)}»`; tone = 'muted'; }
      else if (hd && hd.type === 'vertex') { text = 'Двойная линия — только по внешнему контуру, не по вырезу'; tone = 'muted'; }
      else text = FP.a == null ? 'Двойная линия: клик по вершине — один конец участка вдоль соседа · Esc — отмена' : 'Клик по вершине — второй конец участка · Esc — выбрать заново';
      view$.classList.toggle('ed-h', !!hd);
      if (hd) view$.dataset.edHandle = hd.type === 'vertex' && hd.r === 0 ? 'vertex' : 'fixed';
      else delete view$.dataset.edHandle;
      if (performance.now() >= hintHold) showHint(text, { x: cx, y: cy }, tone);
      drawSoon();
    }
    function frontierClick(e) {
      P.x = e.clientX; P.y = e.clientY;
      const hd = pickHandle(e.clientX, e.clientY), at = { x: e.clientX, y: e.clientY };
      if (!hd || hd.type !== 'vertex' || hd.r !== 0) { frontierHover(e.clientX, e.clientY); return; }
      if (FP.a == null) FP.a = hd.k;
      else if (FP.a === hd.k) FP.a = null;
      else { makeFrontier(FP.tid, FP.a, hd.k, at); return; }
      hintHold = 0;
      frontierHover(e.clientX, e.clientY);
      if (S.tab === 'object') renderTab();
    }
    // Esc and the right button in the pick: the first end dropped, else the pick ends
    function frontierBack() {
      if (FP && FP.a != null) { FP.a = null; FP.plan = null; hintHold = 0; if (P.in) frontierHover(P.x, P.y); if (S.tab === 'object') renderTab(); return; }
      setTool('select');
    }

    view$.addEventListener('pointermove', e => {
      // the pointer's direction of travel, smoothed (the hint keeps out of its way)
      const mx = e.clientX - P.x, my = e.clientY - P.y, md = Math.hypot(mx, my);
      if (P.in && md > 0.5) {
        const vx = (P.v ? P.v.x * 0.6 : 0) + mx / md * 0.4, vy = (P.v ? P.v.y * 0.6 : 0) + my / md * 0.4, L = Math.hypot(vx, vy);
        P.v = L > 1e-6 ? { x: vx / L, y: vy / L } : null;
      }
      P.x = e.clientX; P.y = e.clientY; P.in = true; P.alt = e.altKey; P.shift = e.shiftKey;
      if (DR || SD || VD) return;
      pointerHint();
    });
    view$.addEventListener('pointerleave', () => {
      P.in = false;
      if (!DR && !SD && !VD) { showHint(null); GT.pt = null; GT.target = null; AT.p = null; hoverGw = null; hoverH = null; drawSoon(); setLit(); }
      if (DT) { DT.cur = null; DT.ptr = null; DT.snap = null; DT.close = false; }
    });
    // Alt mid-drag: a border's vertex goes again where the pointer is, with the magnets off or back on
    const altVertex = () => { if (VD && VD.moved && !VD.cancel) vertexDragTo(P.x, P.y, P.alt); };
    addEventListener('keydown', e => { if (e.key === 'Alt' || e.key === 'Shift') { P.alt = e.altKey; P.shift = e.shiftKey; if (P.in && !DR && !SD && !VD) pointerHint(); altVertex(); if (e.key === 'Alt') e.preventDefault(); } });
    addEventListener('keyup', e => { if (e.key === 'Alt' || e.key === 'Shift') { P.alt = e.altKey; P.shift = e.shiftKey; if (P.in && !DR && !SD && !VD) pointerHint(); altVertex(); } });

    map.on('hover', e => {
      hovered = e.kind === 'system' && !DR && !VD ? e.id : null;
      setLit();
    });

    // a press on the map: a system starts a drag (select tool); the selected stub's far end too; the rest pans
    map.setPress(e => {
      // a point that cannot be dragged (the cursor says «not allowed»): the press is swallowed, the map does not pan,
      // its hint stays
      if (S.tool === 'frontier' && FP) {
        const hd = pickHandle(e.clientX, e.clientY);
        if (hd && !(hd.type === 'vertex' && hd.r === 0)) { FX = e.pointerId; return true; }
        return false;
      }
      if (S.tool !== 'select') return false;
      closeAsk();
      const hd = handleAt(e.clientX, e.clientY);
      if (hd && hd.type === 'follow') { FX = e.pointerId; holdHint(handleHint(hd), { x: e.clientX, y: e.clientY }, 'muted'); return true; }
      if (hd) { pressHandle(hd, e); return true; }
      const o = selObj();
      if (o && S.sel.kind === 'stub') {
        const q = sp(o.to[0], o.to[1]);
        if (Math.hypot(q.x - e.clientX, q.y - e.clientY) <= MAG.point) {
          SD = { key: S.sel.key, pointerId: e.pointerId, to: o.to.slice(), moved: false, x0: e.clientX, y0: e.clientY };
          try { view$.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
          return true;
        }
      }
      if (e.kind !== 'system') return false;
      const s = ix().sys.get(e.id);
      if (!s) return false;
      const m = toMapPt(e.clientX, e.clientY);
      DR = { id: s.id, pointerId: e.pointerId, dx: s.x - (m.x - 0.5), dy: s.y - (m.y - 0.5), x: s.x, y: s.y, x0: s.x, y0: s.y,
        cx: e.clientX, cy: e.clientY, moved: false, block: null, home0: homeOf(s.x, s.y),
        ignore: new Set(S.col.systems.filter(n => n.id !== s.id && Math.hypot(n.x - s.x, n.y - s.y) < GEOM.minSystemDistance - 1e-9).map(n => n.id)) };
      try { view$.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      return true;
    });
    addEventListener('pointermove', e => {
      if (DR && e.pointerId === DR.pointerId) {
        P.alt = e.altKey;
        if (!DR.moved && Math.hypot(e.clientX - DR.cx, e.clientY - DR.cy) < 4) return;
        if (!DR.moved) { DR.moved = true; view$.classList.add('ed-dragging'); hovered = null; setLit(); closeQuick(); placeQuick(); }
        dragTo(e.clientX, e.clientY, e.altKey);
      } else if (VD && e.pointerId === VD.pointerId) {
        if (VD.cancel) return;
        if (!VD.moved && Math.hypot(e.clientX - VD.cx0, e.clientY - VD.cy0) < 3) return;
        if (!VD.moved) { VD.moved = true; view$.classList.add('ed-dragging'); view$.classList.remove('ed-h'); hoverH = null; hintHold = 0; }
        P.alt = e.altKey;
        vertexDragTo(e.clientX, e.clientY, e.altKey);
      } else if (SD && e.pointerId === SD.pointerId) {
        if (!SD.moved && Math.hypot(e.clientX - SD.x0, e.clientY - SD.y0) < 3) return;
        SD.moved = true;
        const m = toMapPt(e.clientX, e.clientY);
        const f = e.altKey ? fix : snap;
        SD.to = [Math.min(MW, Math.max(0, f(m.x))), Math.min(MH, Math.max(0, f(m.y)))];
        showHint(`(${SD.to[0]}, ${SD.to[1]})`, { x: e.clientX, y: e.clientY }, 'muted');
        drawSoon();
      }
    });
    const endPress = e => {
      if (FX !== null && e.pointerId === FX) { FX = null; suppressClick = performance.now(); return; }
      if (DR && e.pointerId === DR.pointerId) {
        const d = DR;
        DR = null;
        view$.classList.remove('ed-dragging');
        showHint(null);
        if (!d.moved) { select({ kind: 'system', id: d.id }); return; }
        suppressClick = performance.now();
        if (e.type === 'pointercancel' || (d.x === d.x0 && d.y === d.y0)) { pushMap(); drawSoon(); return; }
        commit(withObj('systems', d.id, s => patch(s, { x: d.x, y: d.y })), { sel: { kind: 'system', id: d.id } });
        select({ kind: 'system', id: d.id }, { tab: true });
        // into another faction's territory: change the faction?
        const s = ix().sys.get(d.id), home = homeOf(d.x, d.y);
        if (s && home && home !== d.home0 && (!d.home0 || home.id !== d.home0.id) && home.faction !== s.faction) {
          const f = ix().fac.get(home.faction);
          showAsk(`Система теперь на территории ${f ? f.name : home.faction}. Сменить фракцию?`, [
            [`Сменить на ${f ? f.name : home.faction}`, () => { setField({ kind: 'system', id: s.id }, 'faction', home.faction); renderTab(); }, 'primary'],
            ['Оставить', () => {}],
          ], () => { const x = ix().sys.get(s.id); return x ? sysPt(x) : null; });
        }
      } else if (VD && e.pointerId === VD.pointerId) {
        endVertexDrag(e);
      } else if (SD && e.pointerId === SD.pointerId) {
        const d = SD;
        SD = null;
        showHint(null);
        if (d.moved) {
          suppressClick = performance.now();
          const o = ix().stub.get(d.key);
          if (o && (o.to[0] !== d.to[0] || o.to[1] !== d.to[1])) setField({ kind: 'stub', key: d.key }, 'to', d.to);
          renderTab();
        }
        drawSoon();
      }
    };
    addEventListener('pointerup', endPress);
    addEventListener('pointercancel', endPress);

    // Where a dragged system goes: the pointer's point snapped to the grid (Alt: as it is, to the data's precision),
    // inside the map. Never closer than minSystemDistance to another system: a point inside a neighbour's circle is
    // pushed out to its edge (the system slides round it), and a step that would cross a circle stops where it
    // enters it (the system rests against the neighbour instead of passing through)
    function dragTo(cx, cy, alt) {
      const m = toMapPt(cx, cy), R = GEOM.minSystemDistance, eps = 1e-9;
      const clampX = v => Math.min(MW, Math.max(0, v)), clampY = v => Math.min(MH, Math.max(0, v));
      const want = { x: clampX(m.x - 0.5 + DR.dx), y: clampY(m.y - 0.5 + DR.dy) };
      const others = S.col.systems.filter(n => n.id !== DR.id && !DR.ignore.has(n.id) && Math.abs(n.x - want.x) < 60 && Math.abs(n.y - want.y) < 60
        || (n.id !== DR.id && !DR.ignore.has(n.id) && Math.abs(n.x - DR.x) < 60 && Math.abs(n.y - DR.y) < 60));
      const ok = (x, y) => others.every(n => Math.hypot(n.x - x, n.y - y) >= R - eps);
      let block = null;
      // the target: snapped, else pushed out of any circle
      let t = alt ? { x: fix(want.x), y: fix(want.y) } : { x: snap(want.x), y: snap(want.y) };
      if (!ok(t.x, t.y)) {
        t = { x: want.x, y: want.y };
        for (let it = 0; it < 6; it++) {
          const n = others.find(q => Math.hypot(q.x - t.x, q.y - t.y) < R - eps);
          if (!n) break;
          block = n.id;
          let dx = t.x - n.x, dy = t.y - n.y, d = Math.hypot(dx, dy);
          if (d < 1e-6) { dx = DR.x - n.x; dy = DR.y - n.y; d = Math.hypot(dx, dy) || 1; }
          t = { x: n.x + dx / d * R, y: n.y + dy / d * R };
        }
        t = nearestFree(t, alt, ok);
      }
      // the step from where it is: through no circle (a slide along one may cut its edge by up to 1 unit)
      const from = { x: DR.x, y: DR.y };
      let stop = 1;
      for (const n of others) {
        if (GEO.pointSegDist([n.x, n.y], [from.x, from.y], [t.x, t.y]) >= R - 1) continue;
        // where the segment enters the circle: |from + s (t - from) - n| = R
        const fx = from.x - n.x, fy = from.y - n.y, ddx = t.x - from.x, ddy = t.y - from.y;
        const A = ddx * ddx + ddy * ddy, B = 2 * (fx * ddx + fy * ddy), C = fx * fx + fy * fy - R * R;
        const disc = B * B - 4 * A * C;
        if (A < 1e-12 || disc < 0) continue;
        const s1 = (-B - Math.sqrt(disc)) / (2 * A);
        if (s1 >= 0 && s1 < stop) { stop = s1; block = n.id; }
      }
      if (stop < 1) t = nearestFree({ x: from.x + (t.x - from.x) * stop, y: from.y + (t.y - from.y) * stop }, alt, ok, from);
      if (!t) t = from;
      DR.block = block;
      if (t.x !== DR.x || t.y !== DR.y) {
        DR.x = t.x; DR.y = t.y;
        map.moveSystem(DR.id, t.x, t.y);
      }
      const home = homeOf(t.x, t.y);
      showHint(`${sysName(DR.id)} (${t.x}, ${t.y})${home ? ' · ' + home.name : ''}${block ? '\nупор: ' + sysName(block) + ` (не ближе ${R})` : ''}`, { x: cx, y: cy }, block ? 'warn' : 'muted');
      drawSoon();
    }
    // the free point nearest p: on the grid (or the precision with Alt) among the points around it; `fallback`
    // when none is free
    function nearestFree(p, alt, ok, fallback) {
      const st = alt ? GEOM.precision : GEOM.grid;
      const bx = Math.floor(p.x / st) * st, by = Math.floor(p.y / st) * st;
      let best = null, bd = Infinity;
      for (let i = -1; i <= 2; i++) for (let j = -1; j <= 2; j++) {
        const x = +(bx + i * st).toFixed(2), y = +(by + j * st).toFixed(2);
        if (x < 0 || y < 0 || x > MW || y > MH || !ok(x, y)) continue;
        const d = Math.hypot(x - p.x, y - p.y);
        if (d < bd) { bd = d; best = { x, y }; }
      }
      return best || fallback || null;
    }

    // ---------- borders: vertex handles of the selected territory ----------
    // hit radii, CSS px (the same at any zoom)
    const HANDLE_HIT = { vertex: 8, mid: 7 };
    // the territory whose handles are shown: the selected one as it is now (mid-drag: as dragged), with the select tool
    function borderTarget() {
      if ((S.tool !== 'select' && S.tool !== 'frontier') || !S.sel || S.sel.kind !== 'territory') return null;
      if (VD && VD.tid === S.sel.id && !VD.cancel) return VD.t;
      return selObj();
    }
    // The handles of territory t: { type, r, k, pos ([x, y] as drawn), ... }. type 'vertex' (a stored vertex; label,
    // locked: a frontier rests on its label; end: next to a follow element, it slides along the frontier's line),
    // 'follow' (a corner a follow element makes: not draggable; master), 'mid' (the middle of an edge between two stored
    // vertices: a press there inserts a vertex at k)
    function handlesOf(t) {
      const byId = byIdWith(t), out = [];
      ringsOf(t).forEach((raw, r) => {
        const L = layoutRing(raw, byId, t.id);
        if (!L) return;
        const n = raw.length;
        raw.forEach((p, k) => {
          if (GEO.isFollow(p)) return;
          const label = GEO.labelOf(p);
          const end = GEO.isFollow(raw[(k + 1) % n]) ? 'before' : GEO.isFollow(raw[(k - 1 + n) % n]) ? 'after' : null;
          out.push({ type: 'vertex', r, k, pos: L.pts[L.at[k]], label, locked: label ? labelUsers(t.id, label).map(u => u.name) : [], end });
          const q = raw[(k + 1) % n];
          if (!GEO.isFollow(q)) {
            const a = L.pts[L.at[k]], b = L.pts[L.at[(k + 1) % n]];
            out.push({ type: 'mid', r, k: k + 1, pos: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] });
          }
        });
        for (const run of L.runs) for (let c = 0; c < run.count; c++) out.push({ type: 'follow', r, k: run.k, pos: L.pts[run.start + c], master: run.master });
      });
      return out;
    }
    // the handle under a client point: vertices (stored or not) before edges' middles, the nearest of each
    function handleAt(cx, cy) {
      const t = borderTarget();
      if (!t) return null;
      let best = null, bd = Infinity, mid = null, md = Infinity;
      for (const hd of handlesOf(t)) {
        const q = sp(hd.pos[0] + 0.5, hd.pos[1] + 0.5), d = Math.hypot(q.x - cx, q.y - cy);
        if (hd.type === 'mid') { if (d <= HANDLE_HIT.mid && d < md) { md = d; mid = hd; } } else if (d <= HANDLE_HIT.vertex && d < bd) { bd = d; best = hd; }
      }
      return best || mid;
    }
    const sameHandle = (a, b) => !!a && !!b && a.type === b.type && a.r === b.r && a.k === b.k && (a.type !== 'follow' || (a.pos[0] === b.pos[0] && a.pos[1] === b.pos[1]));
    const ptText = p => `(${+p[0].toFixed(2)}, ${+p[1].toFixed(2)})`;
    function handleHint(hd) {
      if (hd.type === 'mid') return 'Тянуть или клик — новая вершина';
      if (hd.type === 'follow') return `Повторяет «${terrName(hd.master)}»: двигается с её границей`;
      const del = 'правая кнопка или Delete — удалить';
      if (hd.locked.length) return `«${hd.label}» ${ptText(hd.pos)}: к ней привязана граница «${hd.locked.join('», «')}»\nтянуть можно, удалить нельзя`;
      if (hd.end) return `Конец привязанного участка ${ptText(hd.pos)}: скользит вдоль соседа · ${del}`;
      return `${hd.label ? `«${hd.label}» ` : 'Вершина '}${ptText(hd.pos)} · тянуть · ${del}`;
    }
    // a hint that the next pointer moves leave alone for a while (a refusal)
    function holdHint(text, at, tone = 'bad') {
      showHint(text, at, tone);
      hintHold = performance.now() + 2600;
    }
    // The line a frontier's end slides along: the master's edge it ends on, offset by gap (see js/geometry.js,
    // expandRing). `end` 'before' (the follow element comes next) or 'after'
    function endLine(raw, k, end) {
      const n = raw.length, f = raw[end === 'before' ? (k + 1) % n : (k - 1 + n) % n];
      const master = ix().terr.get(f.follow);
      if (!master) return null;
      try {
        const lines = GEO.frontierLines(master, f.from, f.to, GEOM.gap);
        return end === 'before' ? lines[lines.length - 1] : lines[0];
      } catch (e) { return null; }
    }
    // a press on a handle: a vertex drag begins (a middle: with a vertex inserted there first)
    function pressHandle(hd, e) {
      const t = selObj(), raw = ringsOf(t)[hd.r];
      let base = t, k = hd.k, line = null;
      if (hd.type === 'mid') base = withRing(t, hd.r, raw.slice(0, k).concat([[fix(hd.pos[0]), fix(hd.pos[1])]], raw.slice(k)));
      else if (hd.end) line = endLine(raw, k, hd.end);
      const m = toMapPt(e.clientX, e.clientY);
      const env = gapEnv(base), L = layoutRing(ringsOf(base)[hd.r], byIdWith(base), t.id);
      // the neighbouring vertices as drawn: the directions' anchors
      let anchors = [];
      if (L) { const n = L.pts.length, i = L.at[k]; anchors = [L.pts[(i - 1 + n) % n], L.pts[(i + 1) % n]]; }
      // a frontier's end: how far along its line it may go (s of p + s d; see vertexDragTo)
      let lineRange = null;
      if (line) { const d = line.d, s = ((hd.pos[0] - line.p[0]) * d[0] + (hd.pos[1] - line.p[1]) * d[1]) / (d[0] * d[0] + d[1] * d[1]); lineRange = [Math.min(0, s), Math.max(1, s)]; }
      VD = { tid: t.id, r: hd.r, k, pointerId: e.pointerId, cx0: e.clientX, cy0: e.clientY, moved: false, insert: hd.type === 'mid',
        base, t: base, x: hd.pos[0], y: hd.pos[1], dx: hd.pos[0] - (m.x - 0.5), dy: hd.pos[1] - (m.y - 0.5), line, lineRange, block: null,
        followers: followersOf(t.id).map(u => u.name), env, anchors,
        lines: magnetLines(env ? env.others : []).concat(Magnets.directions(anchors)), snap: null };
      try { view$.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    }
    // The magnets' lines around a border being edited: the parallels at gap outside the other territories (`others`
    // as gapEnv() gives them: { id, name, rings }) and the map's edges. The directions come per vertex
    // (Magnets.directions); stage 3c adds the first vertex of the ring it draws as a point target
    function magnetLines(others) {
      const out = [];
      for (const v of others) out.push(...Magnets.parallels(v.id, v.rings, GEOM.gap, `∥ ${GEOM.gap} — ${v.name}`, p => GEO.pointInShape(p, v.rings)));
      return out.concat(Magnets.mapEdges(MW, MH));
    }
    // the magnets for a vertex at point w (map units) at the current zoom: Magnets.snap's list, best first
    const snapAt = (w, lines, keep, slide, points) => Magnets.snap(w, { lines, points, scale: k(), R: MAG.point, release: MAG.release, keep, grid: GEOM.grid, slide });
    // the territory with ring r's element k at point p (its label kept)
    function withVertex(t, r, k, p) {
      const raw = ringsOf(t)[r], old = raw[k], v = GEO.labelOf(old) ? [p[0], p[1], old[2]] : [p[0], p[1]];
      return withRing(t, r, raw.map((q, i) => (i === k ? v : q)));
    }
    // Where a dragged vertex goes: the pointer's point to the data's precision, inside the map (a frontier's end: the
    // point of its line nearest the pointer), stuck to a magnet within reach (Alt: none; see Magnets). Hard rules: no
    // ring crosses itself (its own, or a follower's that the move drags along), no border comes closer than gap to
    // another territory (gapCheck). A magnet's point they refuse gives way to the next one; a pointer's point they
    // refuse stops the vertex at the last fine point on the way, resting against the obstacle; against a neighbour's
    // band (magnets on) it then slides along the band's edge after the pointer, or steps onto that edge if it is close
    function vertexDragTo(cx, cy, alt) {
      const m = toMapPt(cx, cy);
      // a frontier's end: onto its line, within the master's edge it runs along (the edge offset by gap: p + s d,
      // 0 <= s <= 1), never past the master's corner along the line's extension; an end the data already has past
      // the corner may stay as far out as it was (VD.lineRange)
      const onLine = q => {
        const { p, d } = VD.line, L2 = d[0] * d[0] + d[1] * d[1], [s0, s1] = VD.lineRange;
        const s = Math.max(s0, Math.min(s1, ((q[0] - p[0]) * d[0] + (q[1] - p[1]) * d[1]) / L2));
        return [p[0] + s * d[0], p[1] + s * d[1]];
      };
      let w = [m.x - 0.5 + VD.dx, m.y - 0.5 + VD.dy];
      if (VD.line) w = onLine(w);
      const pt = q => { if (VD.line) q = onLine(q); return [fix(Math.min(MW, Math.max(0, q[0]))), fix(Math.min(MH, Math.max(0, q[1])))]; };
      const want = pt(w);
      const t0 = performance.now();
      let tests = 0;
      const test = q => {
        if (VD.last && q[0] === VD.last.q[0] && q[1] === VD.last.q[1]) return VD.last;
        tests++;
        const t = withVertex(VD.base, VD.r, VD.k, q);
        return { t, q, res: shapeCheck(t, VD.env) };
      };
      const snaps = q => (alt ? [] : snapAt(q, VD.lines, VD.snap && VD.snap.key, VD.line));
      let c = null, snapped = null;
      VD.block = null; VD.blockId = null;
      for (const s of snaps(w).slice(0, 3)) { // the best magnets the hard rules allow
        const r = test(pt(s.p));
        if (r.res.ok) { c = r; snapped = s; break; }
      }
      if (!c) {
        c = test(want);
        if (!c.res.ok) {
          VD.block = c.res.why; VD.blockId = c.res.id || null;
          // the farthest fine point on the way from where it is: a short binary search
          const from = [VD.x, VD.y];
          let lo = 0, hi = 1, best = null, stop = c;
          for (let i = 0; i < 14 && hi - lo > 1e-4; i++) {
            const s = (lo + hi) / 2, r = test(pt([from[0] + (want[0] - from[0]) * s, from[1] + (want[1] - from[1]) * s]));
            if (r.res.ok) { lo = s; best = r; } else { hi = s; stop = r; }
          }
          c = best;
          VD.block = stop.res.why; VD.blockId = stop.res.id || null; // what it rests against: the first refusal past it
          // against a neighbour's band, magnets on: it slides along the band's edge (the parallel nearest the pointer),
          // never farther from where it rests than the pointer is
          const rest = c ? c.q : [VD.x, VD.y], far = Math.hypot(want[0] - rest[0], want[1] - rest[1]);
          const along = alt || !VD.blockId ? [] : VD.lines.filter(g => g.kind === 'parallel' && g.owner === VD.blockId)
            .map(g => ({ g, q: Magnets.project(g, w) })).filter(o => Math.hypot(o.q[0] - rest[0], o.q[1] - rest[1]) <= far)
            .sort((a, b) => Math.hypot(a.q[0] - w[0], a.q[1] - w[1]) - Math.hypot(b.q[0] - w[0], b.q[1] - w[1]));
          for (const o of along.slice(0, 3)) {
            const r = test(pt(o.q));
            if (r.res.ok) { c = r; snapped = { p: o.q, kind: 'parallel', key: o.g.key, label: o.g.label, guides: [o.g] }; break; }
          }
          // resting: onto the band's edge (a parallel, or two meeting) when it is that close
          if (c && !snapped) for (const s of snaps(c.q).filter(s => s.guides.some(g => g.kind === 'parallel')).slice(0, 2)) {
            const r = test(pt(s.p));
            if (r.res.ok) { c = r; snapped = s; break; }
          }
        }
      }
      VD.snap = snapped;
      if (c && (c.q[0] !== VD.x || c.q[1] !== VD.y || !VD.last)) {
        VD.x = c.q[0]; VD.y = c.q[1]; VD.t = c.t; VD.last = c;
        map.setTerritoryRings(c.res.rings);
      }
      VD.ms = performance.now() - t0; VD.tests = tests;
      (VD.perf || (VD.perf = [])).push(VD.ms);
      // short: where it is and what holds it; the panel says the rest
      const lb = GEO.labelOf(ringsOf(VD.base)[VD.r][VD.k]);
      const lines = [`${VD.insert ? 'новая ' : ''}${lb ? `«${lb}» ` : ''}${ptText([VD.x, VD.y])}${snapped ? ' · ' + snapped.label : alt ? ' · без магнитов' : ''}`];
      if (VD.block) lines.push('упор: ' + VD.block);
      showHint(lines.join('\n'), { x: cx, y: cy }, VD.block ? 'warn' : 'muted');
      drawSoon();
    }
    // the drag ends: one step of undo (an insert with no move too); a press with no move selects the vertex
    function endVertexDrag(e) {
      const d = VD;
      VD = null;
      view$.classList.remove('ed-dragging');
      showHint(null);
      suppressClick = performance.now();
      if (e.type === 'pointercancel' || d.cancel) { pushMap(); drawSoon(); hintSoon(); return; }
      VS = { tid: d.tid, r: d.r, k: d.k };
      const was = ix().terr.get(d.tid);
      if (d.t !== was && JSON.stringify(d.t) !== JSON.stringify(was) && !sameBorder(d, was)) {
        commit(withObj('territories', d.tid, () => d.t), { sel: { kind: 'territory', id: d.tid } });
        if (S.tab === 'object') renderTab();
      } else if (d.moved) pushMap(); // nothing to write: the map shows the territory as it is
      drawSoon();
      pointerHint();
    }
    // A drag that comes to nothing worth a step of undo: every vertex within NOOP of where it was (the rings' structure
    // and labels the same), or the border as drawn (with its followers') within NOOP everywhere — a frontier's end
    // pushed across its line lands where it was
    const NOOP = 0.05;
    function sameBorder(d, was) {
      const ra = ringsOf(d.t), rb = ringsOf(was);
      const close = (p, q) => Math.abs(p[0] - q[0]) < NOOP && Math.abs(p[1] - q[1]) < NOOP;
      if (ra.length === rb.length && ra.every((r, i) => r.length === rb[i].length && r.every((p, j) => {
        const q = rb[i][j];
        return GEO.isFollow(p) || GEO.isFollow(q) ? JSON.stringify(p) === JSON.stringify(q) : GEO.labelOf(p) === GEO.labelOf(q) && close(p, q);
      }))) return true;
      const now = d.last && d.last.res.ok && d.last.res.rings, then = shapeCheck(was);
      if (!now || !then.ok) return false;
      const ids = Object.keys(then.rings);
      return ids.length === Object.keys(now).length && ids.every(id => now[id] && now[id].length === then.rings[id].length &&
        now[id].every((r, i) => r.length === then.rings[id][i].length && r.every((p, j) => close(p, then.rings[id][i][j]))));
    }
    // removes a stored vertex: never one a frontier rests on, never below 3 vertices, never into a ring that crosses
    // itself or a border closer than gap to another territory; a refusal says why next to the vertex
    function deleteVertex(v) {
      const t = ix().terr.get(v.tid), raw = t && ringsOf(t)[v.r], p = raw && raw[v.k];
      if (!p || GEO.isFollow(p)) return;
      const L = layoutRing(raw, byIdWith(), t.id), pos = L ? L.pts[L.at[v.k]] : p;
      const q = sp(pos[0] + 0.5, pos[1] + 0.5), at = { x: q.x, y: q.y };
      const label = GEO.labelOf(p), users = label ? labelUsers(t.id, label) : [];
      if (users.length) return holdHint(`Вершину «${label}» удалить нельзя: на неё опирается фронтир — за этой границей следует «${users.map(u => u.name).join('», «')}»`, at);
      const next = raw.filter((x, i) => i !== v.k);
      if (next.filter(GEO.isVertex).length < 3) return holdHint(`Вершину удалить нельзя: в ${v.r ? 'вырезе' : 'контуре'} должно остаться не меньше 3 вершин${v.r ? '. Вырез целиком — «Удалить вырез» в панели «Граница»' : ''}`, at);
      const nt = withRing(t, v.r, next), res = shapeCheck(nt, gapEnv(t));
      if (!res.ok) return holdHint('Вершину удалить нельзя: ' + (res.long || res.why), at);
      VS = null;
      commit(withObj('territories', t.id, () => nt), { sel: { kind: 'territory', id: t.id } });
      if (S.tab === 'object') renderTab();
      toast(`Удалена вершина ${ptText(pos)} территории ${t.name}. Отменить: Ctrl+Z`);
    }

    // ---------- borders: the territory tool (a new territory, a hole) ----------
    function newDraw(hole) {
      const R = rings() || {};
      const others = S.col.territories.filter(u => u.id !== hole && R[u.id]).map(u => ({ id: u.id, name: terrShort(u), rings: R[u.id], box: boxOf(R[u.id]) }));
      const D = { hole, pts: [], cur: null, ptr: null, close: false, block: null, blockId: null, closeWhy: null, snap: null,
        others, own: hole ? R[hole] || null : null, base: magnetLines(others), lines: [], closeRes: null };
      drawLines(D);
      return D;
    }
    // the magnets for the next vertex: the neighbours' parallels and the map's edges, the directions from the last
    // vertex and from the first (where the closing edge would leave)
    function drawLines(D) {
      const n = D.pts.length;
      D.lines = D.base.concat(Magnets.directions(n ? [D.pts[n - 1]].concat(n >= 2 ? [D.pts[0]] : []) : []));
      D.closeRes = null;
    }
    // after an edit (an undo with nothing drawn, a field typed in): the neighbours as they are now, the vertices kept
    function refreshDraw() {
      if (DT.hole && !ix().terr.has(DT.hole)) { setTool('select'); return; }
      const pts = DT.pts;
      DT = newDraw(DT.hole);
      DT.pts = pts;
      drawLines(DT);
    }
    // Room for an edge a–b of the ring being drawn (a point when a = b): no closer than gap to another territory and
    // not into one; a hole's inside its territory and clear of its rings. { ok } or { ok: false, why, long, id }
    function edgeRoom(a, b) {
      const D = DT, lim = GEOM.gap - 0.01;
      if (D.hole && D.own) {
        if (!GEO.pointInShape(b, D.own)) return { ok: false, why: 'вне территории', long: `вырез должен лежать внутри «${terrName(D.hole)}»` };
        for (const r of D.own) for (let j = 0; j < r.length; j++) {
          if (GEO.segmentsMeet(a, b, r[j], r[(j + 1) % r.length])) return { ok: false, why: 'граница территории', long: 'вырез не должен задевать контур территории и другие вырезы' };
        }
      }
      const eb = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
      for (const v of D.others) {
        if (!boxesMeet(eb, v.box, GEOM.gap)) continue;
        const fail = inside => ({ ok: false, id: v.id, why: `граница ${v.name}`,
          long: inside ? `граница зашла бы на «${terrName(v.id)}»` : `граница подошла бы к «${terrName(v.id)}» ближе ${GEOM.gap}` });
        for (const r of v.rings) for (let j = 0; j < r.length; j++) {
          const d = +GEO.segSegDist(a, b, r[j], r[(j + 1) % r.length]).toFixed(2);
          if (d < lim) return fail(d === 0);
        }
        if (GEO.pointInShape(b, v.rings)) return fail(true);
      }
      return { ok: true };
    }
    // Can q be the next vertex? Not the last one again, not straight back along the last edge, the new edge clear of
    // the ones drawn (no ring crossing itself) and with room (edgeRoom)
    function drawStep(q) {
      const pts = DT.pts, n = pts.length, last = pts[n - 1];
      if (!n) return edgeRoom(q, q);
      if (q[0] === last[0] && q[1] === last[1]) return { ok: false, why: 'та же точка' };
      if (n >= 2) {
        const p = pts[n - 2], ux = last[0] - p[0], uy = last[1] - p[1], vx = q[0] - last[0], vy = q[1] - last[1];
        if (Math.abs(ux * vy - uy * vx) < 1e-9 && ux * vx + uy * vy < 0) return { ok: false, why: 'назад по ребру' };
      }
      for (let i = 0; i + 2 < n; i++) if (GEO.segmentsMeet(pts[i], pts[i + 1], last, q)) return { ok: false, why: 'контур пересёк бы сам себя' };
      return edgeRoom(last, q);
    }
    // The ring closed: the territory it makes (a new one: id from an empty name, faction by the systems inside) or the
    // hole's territory with it, checked as a dragged vertex is (shapeCheck: crossings, holes; gapCheck). { ok, t, rings,
    // why, long }; kept until a vertex is added or removed
    function closeCheck(D) {
      if (D.closeRes && D.closeRes.n === D.pts.length) return D.closeRes;
      const pts = D.pts.map(p => p.slice());
      let res;
      if (pts.length < 3) res = { ok: false, why: 'нужно хотя бы 3 вершины' };
      else if (D.hole) {
        const T = ix().terr.get(D.hole), t = patch(T, { holes: (T.holes || []).concat([pts]) });
        res = Object.assign({ t }, shapeCheck(t, gapEnv(T)));
      } else {
        const id = terrId(''), t = { id, faction: 'independent', name: '', points: pts };
        res = Object.assign({ t }, shapeCheck(t, gapEnvNew(id)));
      }
      res.n = D.pts.length;
      return (D.closeRes = res);
    }
    // Where a click puts the next vertex: the pointer's point to the data's precision, inside the map, stuck to a
    // magnet within reach (Alt: none but the first vertex, which closes the ring), as the hard rules allow; a point they
    // refuse rests at the last fine point on the way from the last vertex (against a neighbour's band it slides along
    // the band's edge after the pointer), as a dragged vertex does
    function drawTo(cx, cy, alt) {
      const D = DT, n = D.pts.length, first = D.pts[0], last = D.pts[n - 1];
      const m = toMapPt(cx, cy), w = [m.x - 0.5, m.y - 0.5];
      const pt = q => [fix(Math.min(MW, Math.max(0, q[0]))), fix(Math.min(MH, Math.max(0, q[1])))];
      const want = pt(w);
      const closeAt = n >= 3 ? [{ kind: 'close', key: 'close', label: 'замкнуть контур', p: first }] : [];
      const isFirst = q => n >= 3 && q[0] === first[0] && q[1] === first[1];
      const test = q => {
        if (isFirst(q)) { const r = closeCheck(D); return { q, ok: r.ok, close: true, res: r }; }
        const r = drawStep(q);
        return { q, ok: r.ok, res: r };
      };
      const keep = D.snap && D.snap.key;
      const snaps = q => (alt ? Magnets.snap(q, { points: closeAt, scale: k(), R: MAG.point, release: MAG.release, keep }) : snapAt(q, D.lines, keep, null, closeAt));
      let c = null, snapped = null, stop = null;
      D.closeWhy = null;
      for (const s of snaps(w).slice(0, 3)) {
        const r = test(s.kind === 'close' ? first : pt(s.p));
        if (r.ok) { c = r; snapped = s; break; }
        if (s.kind === 'close') D.closeWhy = r.res.long || r.res.why;
      }
      if (!c && n && want[0] === last[0] && want[1] === last[1]) stop = null; // on the last vertex: nothing to say
      else if (!c) {
        c = test(want);
        if (!c.ok) {
          const direct = c;
          stop = c;
          const from = n ? last : D.cur;
          let best = null;
          if (from) { // the farthest fine point on the way: a short binary search
            let lo = 0, hi = 1;
            for (let i = 0; i < 14 && hi - lo > 1e-4; i++) {
              const s = (lo + hi) / 2, r = test(pt([from[0] + (want[0] - from[0]) * s, from[1] + (want[1] - from[1]) * s]));
              if (r.ok && !r.close) { lo = s; best = r; } else { hi = s; stop = r; }
            }
          }
          c = best;
          if (!best || stop.res.why === 'та же точка') stop = direct; // nothing fine on the way: why not the pointer's point
          const blockId = stop.res.id;
          // against a neighbour's band, magnets on: along the band's edge, never farther from where it rests than the
          // pointer is
          const rest = c ? c.q : from;
          if (!alt && blockId && rest) {
            const far = Math.hypot(want[0] - rest[0], want[1] - rest[1]);
            const along = D.lines.filter(g => g.kind === 'parallel' && g.owner === blockId).map(g => ({ g, q: Magnets.project(g, w) }))
              .filter(o => Math.hypot(o.q[0] - rest[0], o.q[1] - rest[1]) <= far)
              .sort((a, b) => Math.hypot(a.q[0] - w[0], a.q[1] - w[1]) - Math.hypot(b.q[0] - w[0], b.q[1] - w[1]));
            for (const o of along.slice(0, 3)) {
              const r = test(pt(o.q));
              if (r.ok && !r.close) { c = r; snapped = { p: o.q, kind: 'parallel', key: o.g.key, label: o.g.label, guides: [o.g] }; break; }
            }
          }
          if (c && !snapped && !alt) for (const s of snaps(c.q).filter(s => s.guides.some(g => g.kind === 'parallel')).slice(0, 2)) {
            const r = test(pt(s.p));
            if (r.ok && !r.close) { c = r; snapped = s; break; }
          }
        }
      }
      D.cur = c ? c.q : null; D.close = !!(c && c.close); D.snap = snapped; D.ptr = want;
      D.block = stop ? stop.res.long || stop.res.why : null; D.blockId = stop ? stop.res.id || null : null;
      // the hint
      // short: the point and its magnet, what stops it, how to close; the keys only for the first vertices
      const lines = [];
      if (!n) lines.push(`${D.hole ? `Вырез в «${terrName(D.hole)}»` : 'Новая территория'}: клик — первая вершина · Esc — выйти`);
      if (D.close) lines.push('клик — замкнуть контур');
      else if (D.cur) lines.push(`${ptText(D.cur)}${snapped ? ' · ' + snapped.label : alt ? ' · без магнитов' : ''}`);
      if (D.block) lines.push((D.cur ? 'упор: ' : 'нельзя: ') + D.block);
      if (D.closeWhy) lines.push('замкнуть нельзя: ' + D.closeWhy);
      else if (n >= 3 && !D.close) lines.push(`вершин: ${n} · Enter — замкнуть`);
      if (n && n < 3) lines.push('Backspace — убрать последнюю · Esc — отменить');
      if (performance.now() >= hintHold) showHint(lines.join('\n'), { x: cx, y: cy }, !D.cur && D.block ? 'bad' : D.block || D.closeWhy ? 'warn' : 'muted');
      drawSoon();
    }
    function drawClick(e) {
      P.x = e.clientX; P.y = e.clientY; P.alt = e.altKey;
      hintHold = 0;
      drawTo(P.x, P.y, P.alt);
      const D = DT;
      if (D.close) return finishDraw();
      if (!D.cur) {
        if (D.block) holdHint('Здесь вершину не поставить: ' + D.block, { x: e.clientX, y: e.clientY });
        return;
      }
      D.pts.push(D.cur);
      drawLines(D);
      D.snap = null;
      drawTo(P.x, P.y, P.alt);
    }
    // the last vertex off (none: out of the tool)
    function drawBack() {
      const D = DT;
      if (!D) return;
      if (!D.pts.length) { setTool('select'); return; }
      D.pts.pop();
      drawLines(D);
      hintHold = 0;
      if (P.in) drawTo(P.x, P.y, P.alt);
      else drawSoon();
    }
    function drawCancel() {
      const n = DT.pts.length;
      DT.pts = [];
      drawLines(DT);
      hintHold = 0;
      if (P.in) drawTo(P.x, P.y, P.alt);
      else drawSoon();
      toast(`Контур отменён (вершин: ${n})`);
    }
    // Enter: closes the ring when it can be closed
    function tryClose() {
      const D = DT, r = closeCheck(D);
      if (r.ok) return finishDraw();
      const at = D.pts.length ? sp(D.pts[0][0] + 0.5, D.pts[0][1] + 0.5) : { x: P.x, y: P.y };
      holdHint('Замкнуть нельзя: ' + (r.long || r.why), at);
    }
    // the ring closed: one step of undo; a new territory comes with a fresh faction (see freshFaction), a hole goes
    // into its territory
    function finishDraw() {
      const D = DT, r = closeCheck(D);
      if (!r.ok) return;
      if (D.hole) {
        const T = ix().terr.get(D.hole);
        setTool('select');
        commit(withObj('territories', T.id, () => r.t), { sel: { kind: 'territory', id: T.id }, rerender: true });
        select({ kind: 'territory', id: T.id });
        toast(`Добавлен вырез ${r.t.holes.length} в территорию ${T.name || T.id} (вершин: ${D.pts.length}). Отменить: Ctrl+Z`);
        return;
      }
      // drawn for a faction («Нарисовать территорию» in «Фракции»): it goes to that faction, named after it
      const forFac = D.faction && ix().fac.get(D.faction);
      if (forFac) {
        const name = forFac.name || forFac.id, t = patch(r.t, { id: terrId(name), name, faction: forFac.id });
        setTool('select');
        commit(Object.assign({}, S.col, { territories: S.col.territories.concat([t]) }), { sel: { kind: 'territory', id: t.id }, rerender: true });
        select({ kind: 'territory', id: t.id });
        toast(`Добавлена территория «${name}» фракции «${forFac.name}» (вершин: ${D.pts.length}). Отменить: Ctrl+Z`);
        return;
      }
      // with a fresh faction of its own: both «Новая фракция» (N), in one step
      const name = newFacName(), nf = withNewFaction(S.col, name);
      const t = patch(r.t, { id: terrId(name), name, faction: nf.id });
      setTool('select');
      commit(Object.assign({}, nf.col, { territories: nf.col.territories.concat([t]) }), { sel: { kind: 'territory', id: t.id }, rerender: true });
      select({ kind: 'territory', id: t.id });
      const el = panel.querySelector('[data-key="name"]');
      if (el) { el.focus(); el.select(); }
      toast(`Добавлена территория «${name}» (вершин: ${D.pts.length}) и её новая фракция. Название территории — имя фракции, id следуют за ним; другую фракцию — в поле «Фракция». Отменить: Ctrl+Z`);
    }

    // clicks: the core tells them (not the one a pan ends with); ours after a drag are dropped
    map.on('click', e => {
      P.x = e.clientX; P.y = e.clientY; P.in = true; // where the pointer is, also when no move came before the click
      if (performance.now() - suppressClick < 400) return;
      if (e.detail > 1) return;
      closeAsk();
      if (S.tool === 'territory') return DT && drawClick(e);
      if (S.tool === 'frontier') return FP && frontierClick(e);
      if (S.tool === 'gateway') return gatewayClick(e);
      if (S.tool === 'system') {
        P.x = e.clientX; P.y = e.clientY; P.alt = e.altKey;
        pointerHint();
        if (!AT.p) return;
        if (!AT.ok) { toast('Здесь систему не поставить: слишком близко к другой'); return; }
        addSystem(AT.p.x, AT.p.y);
        setTool('select');
        return;
      }
      if (e.kind === 'system') return; // a press on a system selects it on release (see endPress)
      const g = gatewayAt(e.clientX, e.clientY);
      if (g) return select(g.stub ? { kind: 'stub', key: MD.keyOf('stubs', g.obj) } : { kind: 'gateway', key: MD.keyOf('gateways', g.obj) });
      if (e.kind === 'territory') return select({ kind: 'territory', id: e.id });
      select(null);
    });
    function gatewayClick(e) {
      P.x = e.clientX; P.y = e.clientY; P.alt = e.altKey; P.shift = e.shiftKey;
      pointerHint();
      const I = ix();
      if (!GT.from) {
        if (GT.target) { GT.from = GT.target; GT.target = null; pointerHint(); return; }
        const g = gatewayAt(e.clientX, e.clientY);
        if (g) select(g.stub ? { kind: 'stub', key: MD.keyOf('stubs', g.obj) } : { kind: 'gateway', key: MD.keyOf('gateways', g.obj) });
        return;
      }
      const from = I.sys.get(GT.from);
      if (!from) { GT.from = null; return; }
      if (GT.target) {
        if (GT.target === GT.from) return;
        if (gwExists(GT.from, GT.target)) select({ kind: 'gateway', key: [GT.from, GT.target].sort().join('|') });
        else addGateway(GT.from, GT.target);
        GT.from = GT.target; // the chain goes on from here
        GT.target = null;
        pointerHint();
        return;
      }
      if (e.shiftKey) {
        const f = e.altKey ? fix : snap;
        const to = [Math.min(MW, Math.max(0, f(e.x))), Math.min(MH, Math.max(0, f(e.y)))];
        addStub(GT.from, to);
        pointerHint();
      }
    }
    view$.addEventListener('contextmenu', e => {
      if (S.tool === 'gateway' && GT.from) { e.preventDefault(); GT.from = null; pointerHint(); setLit(); return; }
      if (S.tool === 'territory') { e.preventDefault(); drawBack(); return; }
      if (S.tool === 'frontier') { e.preventDefault(); frontierBack(); return; }
      if (S.tool !== 'select' || DR || SD || VD) return;
      const hd = handleAt(e.clientX, e.clientY);
      if (hd) { // a vertex: removed; a frontier's corner: why not
        e.preventDefault();
        if (hd.type === 'vertex') deleteVertex({ tid: S.sel.id, r: hd.r, k: hd.k });
        else if (hd.type === 'follow') holdHint(handleHint(hd) + '. Удалить её нельзя', { x: e.clientX, y: e.clientY });
        return;
      }
      const hit = map.hitAt(e.clientX, e.clientY);
      if (hit.kind !== 'system') return;
      e.preventDefault();
      if (!(S.sel && S.sel.kind === 'system' && S.sel.id === hit.id)) select({ kind: 'system', id: hit.id });
      openQuick();
    });

    // keys: tools, undo, delete, Esc
    addEventListener('keydown', e => {
      if (e.defaultPrevented || typeof e.key !== 'string' || issueDialog.open) return;
      // a deletion's confirmation: Enter deletes (a focused button of the box answers by itself)
      if (askOk && e.key === 'Enter' && !e.repeat && !(e.target.closest && e.target.closest('.ed-ask button'))) { e.preventDefault(); const f = askOk; closeAsk(false); f(); return; }
      const typing = e.target.closest && e.target.closest('input, textarea, select, [contenteditable]');
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase(), code = e.code;
      if (mod && !e.altKey && (code === 'KeyZ' || key === 'z' || key === 'я')) {
        if (typing && typing.type === 'file') return;
        e.preventDefault();
        if (!typing && !e.shiftKey && S.tool === 'territory' && DT && DT.pts.length) { drawBack(); return; } // the vertex drawn last
        if (typing) typing.dispatchEvent(new Event('change')); // the field's last value first
        if (e.shiftKey) redo(); else undo();
        return;
      }
      if (mod && !e.altKey && (code === 'KeyY' || key === 'y' || key === 'н')) { e.preventDefault(); redo(); return; }
      if (mod && !e.altKey && (code === 'KeyS' || key === 's')) { e.preventDefault(); saveNow(); toast('Черновик сохранён в браузере'); return; }
      if (e.key === 'Escape') {
        if (!ask.hidden) { closeAsk(); return; }
        if (!facPick.hidden) { closeFacPicker(); return; }
        if (!tipBox.hidden) { hideTip(); return; }
        if (quickOpen) { closeQuick(); return; }
        if (typing) { typing.blur(); return; }
        if (DR) return;
        if (VD) { VD.cancel = true; pushMap(); showHint(null); drawSoon(); return; } // the drag is dropped; let go ends it
        if (VS) { VS = null; drawSoon(); hintSoon(); return; }
        if (S.tool === 'gateway' && GT.from) { GT.from = null; pointerHint(); setLit(); return; }
        if (S.tool === 'territory' && DT && DT.pts.length) { drawCancel(); return; }
        if (S.tool === 'frontier') { frontierBack(); return; }
        if (S.tool !== 'select') { setTool('select'); return; }
        if (S.sel) select(null, { tab: false });
        return;
      }
      if (typing || mod || e.altKey) return;
      if (S.tool === 'territory' && DT) {
        if (e.key === 'Enter') { e.preventDefault(); tryClose(); return; }
        if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); if (DT.pts.length) drawBack(); return; }
      }
      if (code === 'KeyG' || key === 'g' || key === 'п') { setTool(S.tool === 'gateway' ? 'select' : 'gateway'); e.preventDefault(); }
      else if (code === 'KeyT' || key === 't' || key === 'е') { setTool(S.tool === 'territory' ? 'select' : 'territory'); e.preventDefault(); }
      else if (code === 'KeyV' || key === 'v' || key === 'м') { setTool('select'); e.preventDefault(); }
      else if (code === 'KeyN' || key === 'n' || key === 'т') { setTool(S.tool === 'system' ? 'select' : 'system'); e.preventDefault(); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && S.sel && S.sel.kind === 'territory') {
        e.preventDefault();
        if (VD || S.tool === 'frontier') return;
        if (VS && VS.tid === S.sel.id) deleteVertex(VS);
        else askDelete(S.sel);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && S.sel && S.sel.kind !== 'faction') { e.preventDefault(); if (!DR && !SD) askDelete(S.sel); }
    });

    // ---------- the panels ----------
    // the dock on the right: tools, tabs (object, factions, checks, changes), the status at the bottom
    const dock = h('aside', { class: 'panel ed-dock', 'aria-label': 'Редактор карты' });
    const gwKindSel = h('select', { class: 'ed-gwkind', title: 'Статус новых гейтвеев', hidden: true,
      onchange: () => { S.gwKind = gwKindSel.value; if (P.in) pointerHint(); } },
    Object.entries(KIND_RU).map(([v, t]) => h('option', { value: v, text: t })));
    const tbtn = (tool, text, title) => h('button', { type: 'button', class: 'ed-btn', 'data-tool': tool, title, text, onclick: () => setTool(S.tool === tool && tool !== 'select' ? 'select' : tool) });
    const undoBtn = h('button', { type: 'button', class: 'ed-btn', title: 'Отменить (Ctrl+Z)', text: '↶', onclick: undo });
    const redoBtn = h('button', { type: 'button', class: 'ed-btn', title: 'Повторить (Ctrl+Y, Ctrl+Shift+Z)', text: '↷', onclick: redo });
    const clBtn = h('button', { type: 'button', class: 'ed-btn', text: 'Чейнджлог', title: 'Панель чейнджлога', 'aria-pressed': 'false', onclick: () => setChangelog(!clOpen) });
    const fileIn = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: () => { if (fileIn.files[0]) importFile(fileIn.files[0]); fileIn.value = ''; } });
    const bar = h('div', { class: 'ed-bar' },
      h('div', { class: 'ed-row' },
        tbtn('select', 'Выбор', 'Выбор и перетаскивание (V)'),
        tbtn('gateway', 'Гейтвей', 'Гейтвеи: клик по системе, затем по следующей; цепочки; Shift+клик — обрыв (G)'),
        tbtn('system', 'Система', 'Новая система: клик на карте (N)'),
        tbtn('territory', 'Территория', 'Новая территория: клики на карте — вершины; клик по первой вершине или Enter — замкнуть (T)'),
        gwKindSel,
        h('span', { class: 'ed-sep' }), undoBtn, redoBtn),
      h('div', { class: 'ed-row' },
        clBtn,
        h('button', { type: 'button', class: 'ed-btn', text: 'Экспорт', title: 'Скачать черновик файлом (данные и чейнджлог)', onclick: exportFile }),
        h('button', { type: 'button', class: 'ed-btn', text: 'Импорт', title: 'Загрузить черновик из файла', onclick: () => fileIn.click() }),
        h('button', { type: 'button', class: 'ed-btn', text: 'Сбросить', title: 'Отменить все изменения черновика', onclick: resetAll }),
        h('span', { class: 'ed-sep' }),
        h('button', { type: 'button', class: 'ed-btn', text: 'Выйти', title: 'Вернуться к карте (черновик останется в браузере)', onclick: exit })),
      fileIn);
    const tabs = h('div', { class: 'ed-tabs', role: 'tablist' });
    const panel = h('div', { class: 'ed-panel' });
    const status = h('div', { class: 'ed-status' });
    dock.append(bar, tabs, panel, status);
    app.appendChild(dock);
    const savedEl = h('span', { class: 'ed-saved' });

    const TABS = [['object', 'Объект'], ['factions', 'Фракции'], ['checks', 'Проверки'], ['changes', 'Изменения']];
    function renderTabs() {
      tabs.textContent = '';
      const nErr = issues.errors.length, nCh = diffNow().length;
      for (const [id, t] of TABS) {
        const b = h('button', { type: 'button', role: 'tab', class: 'ed-tab', 'aria-selected': String(S.tab === id), onclick: () => { S.tab = id; renderTabs(); renderTab(true); } }, t);
        if (id === 'checks' && (nErr || issues.warnings.length)) b.append(h('span', { class: 'ed-badge' + (nErr ? ' bad' : ''), text: String(nErr || issues.warnings.length) }));
        if (id === 'changes' && nCh) b.append(h('span', { class: 'ed-badge', text: String(nCh) }));
        tabs.append(b);
      }
    }
    function updateBar() {
      undoBtn.disabled = !hist.undo.length;
      redoBtn.disabled = !hist.redo.length;
      renderTabs();
      const nErr = issues.errors.length, cl = clIssues();
      status.textContent = '';
      const off = { disabled: !canSubmit, 'aria-describedby': canSubmit ? null : 'ed-submit-off' };
      const st = nErr ? `Ошибок: ${nErr}` : 'Ошибок нет';
      status.append(
        h('div', { class: 'ed-st-line' },
          h('button', { type: 'button', class: 'ed-link' + (nErr ? ' bad' : ' ok'), text: st + (issues.warnings.length ? ` · предупреждений: ${issues.warnings.length}` : ''), onclick: () => { S.tab = 'checks'; renderTabs(); renderTab(); } }),
          savedEl),
        h('div', { class: 'ed-st-line' },
          h('button', { type: 'button', class: 'ed-link' + (cl.length ? ' bad' : ' ok'), text: cl.length ? `Чейнджлог: ${cl[0]}` : 'Чейнджлог заполнен', onclick: () => setChangelog(true) }),
          S.pair && h('button', { type: 'button', class: 'ed-link', text: 'Issue #' + S.pair.issue + ' · ПР #' + S.pair.pr, title: 'Вернуться к основному черновику', onclick: mainDraft })),
        ...(canSubmit ? [] : [h('div', { class: 'ed-note warn', id: 'ed-submit-off' }, 'Заявки временно не принимаются. Черновик можно ',
          h('button', { type: 'button', class: 'ed-link', text: 'сохранить в файл', onclick: exportFile }), '.')]),
        h('div', { class: 'ed-st-line' },
          h('button', { type: 'button', class: 'ed-link', text: 'Продолжить правки', onclick: () => continueDraft() }),
          S.pair && h('button', { type: 'button', class: 'ed-link', text: 'Отдельная заявка', ...off, onclick: () => submitDraft(null) }),
          h('button', { type: 'button', class: 'ed-btn primary', text: S.pair ? 'Обновить заявку' : 'Отправить', ...off, onclick: () => submitDraft(S.pair) })));
    }
    function setSaved(ok, msg) {
      savedEl.textContent = ok ? (dirty() ? 'черновик сохранён' : '') : 'черновик не сохранён!';
      savedEl.title = ok ? 'Черновик хранится в этом браузере' : (msg || '');
      savedEl.classList.toggle('bad', !ok);
    }

    function renderTab(top) {
      const keep = document.activeElement && panel.contains(document.activeElement) ? document.activeElement.dataset.key : null;
      const scroll = top ? 0 : panel.scrollTop;
      panel.textContent = '';
      if (S.tab === 'object') renderObject();
      else if (S.tab === 'factions') renderFactions();
      else if (S.tab === 'checks') renderChecks();
      else if (S.tab === 'changes') renderChanges();
      panel.scrollTop = scroll;
      if (keep) { const f = panel.querySelector(`[data-key="${CSS.escape(keep)}"]`); if (f) f.focus({ preventScroll: true }); }
      updateFieldErrors();
      updateWikiUI();
      updateDescHint();
      tipGone();
    }
    // what changes in place, without rebuilding the panel (it would take the caret away): the preview, counters
    // A description that lists the worlds the line «Заселённые миры» shows anyway: two or more of their names in it
    // (a name's first letters, so declensions count too). A hint by the field, not a check
    const stemOf = n => { const t = n.toLowerCase().replace(/ё/g, 'е'); return t.length > 5 ? t.slice(0, t.length - 2) : t; };
    function descRepeats(o) {
      if (!o || !o.desc || !Array.isArray(o.worlds)) return [];
      const d = o.desc.toLowerCase().replace(/ё/g, 'е');
      return o.worlds.filter(w => w && w.name && d.includes(stemOf(w.name)));
    }
    function updateDescHint() {
      const el = panel.querySelector('[data-desc-hint]');
      if (!el) return;
      const o = selObj();
      el.textContent = S.sel && S.sel.kind === 'system' && descRepeats(o).length >= 2 ? '⚠ Миры уже перечислены в строке «Заселённые миры» — в описании их можно не повторять' : '';
    }
    function refreshLive() {
      updateDescHint();
      for (const el of panel.querySelectorAll('[data-fresh-note]')) fillFreshNote(el);
      const pv = panel.querySelector('.ed-preview');
      if (pv) fillPreview(pv);
      const o = selObj(), t = panel.querySelector('.ed-title');
      if (o && t && S.sel.kind !== 'gateway' && S.sel.kind !== 'stub') t.textContent = o.name || '(без названия)';
      if (S.tab === 'changes' || S.tab === 'checks') renderTab();
    }
    // inputs show the data's values again (after an undo or a redirect), except the one being typed in
    function refreshInputs(all) {
      for (const el of panel.querySelectorAll('[data-key]')) {
        if ((!all && el === document.activeElement) || !el._get) continue;
        const v = el._get();
        if (el.type === 'checkbox') el.checked = !!v;
        else if (String(v == null ? '' : v) !== el.value) el.value = v == null ? '' : v;
        if (el._count) el._count();
      }
    }

    // ---------- fields ----------
    // a field's row: label, control, counter, the checks' messages for it (data-err: "file|id|field")
    function row(label, control, o = {}) {
      return h('label', { class: 'ed-field' + (o.wide ? ' wide' : '') },
        h('span', { class: 'ed-label' }, label, o.count || null),
        control, o.extra || null,
        o.err ? h('span', { class: 'ed-err', 'data-err': o.err }) : null);
    }
    // a text field with a character limit (in characters, as the checks count): extra input is cut off; one
    // paragraph; what is stored is cleaned (double spaces, spaces at the ends), what is shown is as typed until the
    // field is left. get() / set(value or undefined) bind it to the data
    function textInput(key, { max, multiline, get, set, placeholder, required }) {
      const el = multiline ? h('textarea', { rows: 4, 'data-key': key, spellcheck: true, placeholder }) : h('input', { type: 'text', 'data-key': key, spellcheck: false, placeholder });
      el.value = get() == null ? '' : get();
      el._get = get;
      const count = max ? h('span', { class: 'ed-count' }) : null;
      el._count = () => {
        if (!count) return;
        const n = len(el.value);
        count.textContent = `${n} / ${max}`;
        count.classList.toggle('near', n >= max * 0.9);
      };
      el._count();
      el.addEventListener('input', () => {
        let v = el.value;
        if (/[\r\n\t]/.test(v)) v = v.replace(/[\r\n\t]+/g, ' ');
        if (max && len(v) > max) v = cut(v, max);
        if (v !== el.value) { const p = el.selectionStart; el.value = v; try { el.setSelectionRange(p, p); } catch (e) { /* ignore */ } }
        el._count();
        const c = MD.cleanText(v);
        set(c || (required ? '' : undefined), key);
      });
      el.addEventListener('blur', () => { hist.merge = null; const v = get(); el.value = v == null ? '' : v; el._count(); });
      return { el, count };
    }
    // a wiki field: a full address or an article's title; stored as the title; its state under it. of(): the object it
    // belongs to, { name: collection, id }
    function wikiInput(key, { of, get, set }) {
      const { el, count } = textInput(key, { max: 100, get, set: v => {
        if (v === undefined) return set(undefined, key);
        const r = MD.normalizeWiki(v, schema);
        set(r.title || v, key); // not a wiki link: kept as typed, the checks say why
        wikiQueueAll();
        updateWikiUI();
      }, placeholder: 'название статьи или адрес на ' + schema.map.wikiHost });
      el.classList.add('ed-wiki');
      el.addEventListener('blur', () => { const v = get(); el.value = v == null ? '' : v; });
      const st = h('span', { class: 'ed-wiki-st', 'data-wiki': key });
      st._get = get;
      st._of = of;
      st._el = el;
      // «Заменить на …»: the real title, one step of undo
      st._fix = to => { hist.merge = null; set(to, key); hist.merge = null; refreshInputs(true); updateWikiUI(); };
      return { el, count, st };
    }
    function updateWikiUI() {
      for (const st of panel.querySelectorAll('[data-wiki]')) {
        const v = st._get(), s = wikiState(v);
        const kept = !!s && wikiKept({ ...st._of(), title: v }); // broken before this draft: marked as a warning
        st.textContent = '';
        st.className = 'ed-wiki-st';
        st._el.classList.remove('bad');
        if (!s) continue;
        if (s.kind === 'bad') { st.textContent = '✗ ' + s.msg; st.classList.add('bad'); st._el.classList.add('bad'); }
        else if (s.kind === 'pending') st.textContent = WK.busy ? 'проверяю на вики…' : 'проверка на вики…';
        else if (s.kind === 'down') {
          st.append('вики недоступна — не проверено ', h('button', { type: 'button', class: 'ed-link', text: 'проверить снова', onclick: e => { e.preventDefault(); wikiRetry(); } }));
          st.classList.add('warn');
        } else if (s.kind === 'missing' && kept) { st.textContent = '⚠ такой статьи на вики нет (ссылка уже была на карте)'; st.classList.add('warn'); }
        else if (s.kind === 'missing') { st.textContent = '✗ такой статьи на вики нет'; st.classList.add('bad'); st._el.classList.add('bad'); }
        else if (s.kind === 'redirect') {
          st.append(`↪ перенаправление на «${s.to}» `, h('button', { type: 'button', class: 'ed-fix', text: `Заменить на «${s.to}»`, onclick: e => { e.preventDefault(); st._fix(s.to); } }));
          st.classList.add('warn'); st._el.classList.toggle('bad', !kept);
        }
        else {
          st.append('✓ ', h('a', { href: MD.wikiUrl(v, schema), target: '_blank', rel: 'noopener', text: 'статья есть' }));
          st.classList.add('ok');
        }
      }
    }
    function updateFieldErrors() {
      const by = new Map();
      for (const e of issues.errors.concat(issues.warnings.map(w => Object.assign({ warn: true }, w)))) {
        if (e.wiki) continue; // a link's state is shown once, under its field (updateWikiUI)
        const k = `${e.file}|${e.id}|${e.field}`;
        if (!by.has(k)) by.set(k, []);
        by.get(k).push(e);
      }
      for (const el of panel.querySelectorAll('[data-err]')) {
        const list = by.get(el.dataset.err) || [];
        el.textContent = list.map(e => (e.warn ? '⚠ ' : '✗ ') + e.ru).join('\n');
        el.classList.toggle('warn', list.length > 0 && list.every(e => e.warn));
        const field = el.closest('.ed-field');
        if (field) field.classList.toggle('has-err', list.some(e => !e.warn));
      }
    }
    function select$(key, options, get, set) {
      const el = h('select', { 'data-key': key }, options.map(([v, t]) => h('option', { value: String(v), text: t })));
      el.value = String(get());
      el._get = () => String(get());
      el.addEventListener('change', () => set(el.value));
      return el;
    }
    function check$(key, get, set) {
      const el = h('input', { type: 'checkbox', 'data-key': key });
      el.checked = !!get();
      el._get = get;
      el.addEventListener('change', () => set(el.checked ? true : undefined));
      return el;
    }
    const labelOf = (coll, k) => (SPEC[coll].fields[k] && (SPEC[coll].fields[k].labelRu || SPEC[coll].fields[k].label)) || k;
    const maxOf = (coll, k) => SPEC[coll].fields[k] && SPEC[coll].fields[k].max;

    // the card's preview, as the site draws it
    function fillPreview(box) {
      const s = S.sel, o = selObj();
      if (!o) return;
      const fac = Object.fromEntries(S.col.factions.map(f => [f.id, f]));
      if (s.kind === 'system' || s.kind === 'territory') {
        shell.renderCard(box, s.kind === 'system' ? 'node' : 'terr', o, { pinned: true, buttons: false, factions: fac });
        // the faction chip is the way to change the faction: a click opens the picker
        const chip = box.querySelector('.t-fac');
        if (chip) {
          chip.classList.add('ed-pickable');
          chip.title = 'Сменить фракцию';
          chip.tabIndex = 0;
          chip.setAttribute('role', 'button');
          chip.onclick = () => openFacPicker(chip);
          chip.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openFacPicker(chip); } };
        }
      }
      else if (s.kind === 'faction') {
        const t = S.col.territories.filter(x => x.faction === o.id).sort((a, b) => b.points.length - a.points.length)[0];
        shell.renderCard(box, 'terr', t || { id: o.id, name: o.full, faction: o.id, wiki: o.wiki }, { pinned: true, buttons: false, factions: fac });
      }
    }
    const preview = () => { const b = h('div', { class: 'tip pinned still ed-preview' }); fillPreview(b); return h('div', { class: 'ed-pv-wrap' }, h('div', { class: 'ed-h3', text: 'Карточка на сайте' }), b); };

    function renderObject() {
      const s = S.sel, o = selObj();
      if (!o) {
        panel.append(h('div', { class: 'ed-empty' },
          h('p', { text: 'Выберите систему, гейтвей или территорию на карте.' }),
          h('ul', { class: 'ed-keys' },
            h('li', {}, 'Выбор (V)', infoTip('Клик — выбрать, перетаскивание системы — переместить (шаг 0,5; Alt — без сетки).')),
            h('li', {}, 'Гейтвей (G)', infoTip('Клик по системе, затем по следующей — гейтвей, дальше цепочкой. Shift+клик в пустоте — обрывающийся гейтвей. Esc или правая кнопка — закончить.')),
            h('li', {}, 'Система (N)', infoTip('Клик на карте — новая система.')),
            h('li', {}, 'Территория (T)', infoTip('Клики — вершины, клик по первой или Enter — замкнуть. Backspace или правая кнопка — убрать последнюю, Esc — отменить контур.')),
            h('li', {}, 'Delete, Ctrl+Z / Ctrl+Y, Esc', infoTip('Delete — удалить выбранное (с подтверждением), Ctrl+Z / Ctrl+Y — отмена и повтор, Esc — снять выбор. Черновик сохраняется в браузере. «Отправить» готовит заявку на GitHub, «Экспорт» сохраняет копию в файл.'))),
          S.baseStale ? h('p', { class: 'ed-note warn', text: 'Данные на сайте изменились после начала черновика: изменения считаются от версии, с которой он начат.' }) : null));
        return;
      }
      if (s.kind === 'system') return renderSystem(o);
      if (s.kind === 'gateway') return renderGateway(o);
      if (s.kind === 'stub') return renderStub(o);
      if (s.kind === 'territory') return renderTerritory(o);
      if (s.kind === 'faction') { S.tab = 'factions'; renderTabs(); return renderFactions(); }
    }
    const head = (kind, title, sub, actions) => h('div', { class: 'ed-head' },
      h('div', {}, h('div', { class: 'ed-kind', text: kind }), h('div', { class: 'ed-title', text: title }), sub ? h('div', { class: 'ed-sub', text: sub }) : null),
      h('div', { class: 'ed-actions' }, actions));

    function renderSystem(o) {
      const id = o.id, file = SPEC.systems.file, sel = { kind: 'system', id };
      const get = k => () => { const x = ix().sys.get(S.sel && S.sel.id); return x ? x[k] : undefined; };
      const set = (k, lazy = true) => v => setField(S.sel, k, v, { merge: `sys:${S.sel.id}:${k}`, lazyMap: lazy });
      const err = k => `${file}|${S.sel.id}|${k}`;
      const isNew = isNewSystem(id);
      const gws = S.col.gateways.filter(g => g.a === id || g.b === id), stubs = S.col.stubs.filter(g => g.a === id);
      panel.append(head('Система', o.name, isNew ? 'новая' : `id: ${id}`, [
        h('button', { type: 'button', class: 'ed-btn', text: 'Показать', onclick: flyToSel }),
        h('button', { type: 'button', class: 'ed-btn danger', text: 'Удалить', title: 'Удалить систему и её гейтвеи (Delete)', onclick: e => askDelete(S.sel, e.currentTarget) }),
      ]));
      const fo = ix().fac.get(o.faction);
      const facBtn = h('button', { type: 'button', class: 'ed-facbtn', 'data-key': 'faction', title: 'Сменить фракцию',
        onclick: () => openFacPicker(facBtn) }, h('span', { class: 'chip', style: `color:${fo ? fo.color : '#fff'}` }),
      h('span', { text: fo ? `${fo.name}${fo.full && fo.full !== fo.name ? ' — ' + fo.full : ''}` : o.faction }), h('span', { class: 'ed-sub', text: '▾' }));
      panel.append(row(labelOf('systems', 'faction'), facBtn, { err: err('faction') }));
      panel.append(preview());
      const card = h('fieldset', { class: 'ed-group' }, h('legend', { text: 'Карточка' }));
      const nm = textInput('name', { max: maxOf('systems', 'name'), get: get('name'), set: v => setSystemName(S.sel.id, v, `sys:${S.sel.id}:name`), required: true });
      card.append(row(labelOf('systems', 'name'), nm.el, { count: nm.count, err: err('name') }));
      if (isNew) {
        const idIn = h('input', { type: 'text', 'data-key': 'id', spellcheck: false, value: id });
        idIn._get = () => (S.sel ? S.sel.id : '');
        idIn.addEventListener('change', () => {
          const v = idIn.value.trim().toLowerCase();
          if (!v || v === S.sel.id) { idIn.value = S.sel.id; return; }
          if (ix().sys.has(v)) { toast(`id «${v}» уже занят`); idIn.value = S.sel.id; return; }
          const from = S.sel.id;
          commit(renameSystem(S.col, from, v), { sel: { kind: 'system', id: v } });
        });
        card.append(row('id (латиница; после отправки не меняется)', idIn, { err: err('id') }));
      }
      const ru = textInput('ru', { max: maxOf('systems', 'ru'), get: get('ru'), set: set('ru') });
      card.append(row(labelOf('systems', 'ru'), ru.el, { count: ru.count, err: err('ru') }));
      const desc = textInput('desc', { max: maxOf('systems', 'desc'), multiline: true, get: get('desc'), set: set('desc', true), placeholder: 'Пусто: «Система: <полное имя фракции>.»' });
      card.append(row(labelOf('systems', 'desc'), desc.el, { count: desc.count, err: err('desc'), wide: true, extra: h('span', { class: 'ed-err warn', 'data-desc-hint': '' }) }));
      const wk = wikiInput('wiki', { of: () => ({ name: 'systems', id: S.sel && S.sel.id }), get: get('wiki'), set: set('wiki') });
      card.append(row(labelOf('systems', 'wiki'), wk.el, { count: wk.count, err: err('wiki'), extra: wk.st }));
      card.append(worldsEditor(o));
      panel.append(card);

      const onmap = h('fieldset', { class: 'ed-group' }, legend('На карте', `Тяните систему на карте: шаг ${String(GEOM.grid).replace('.', ',')}, Alt — без сетки. Ближе ${GEOM.minSystemDistance} к другой системе не подойдёт.`));
      onmap.append(lookControls(o, p => applyLook(S.sel.id, p)));
      for (const k of ['type', 'mult', 'capital', 'label', 'nolabel', 'dyson']) onmap.append(h('span', { class: 'ed-err', 'data-err': err(k) }));
      onmap.append(affEditor(o));
      const flag = k => h('label', { class: 'ed-check' }, check$(k, get(k), v => setField(S.sel, k, v)), labelOf('systems', k));
      onmap.append(h('div', { class: 'ed-checks' }, flag('affAbove')));
      const coord = k => {
        const el = h('input', { type: 'number', step: String(GEOM.grid), min: 0, max: k === 'x' ? MW : MH, 'data-key': k, value: String(o[k]) });
        el._get = get(k);
        el.addEventListener('change', () => {
          const v = fix(+el.value);
          if (!isFinite(v)) { el.value = String(get(k)()); return; }
          setField(S.sel, k, Math.min(k === 'x' ? MW : MH, Math.max(0, v)));
        });
        return el;
      };
      onmap.append(h('div', { class: 'ed-cols' }, row('x', coord('x'), { err: err('x') }), row('y', coord('y'), { err: err('y') })));
      onmap.append(h('div', { class: 'ed-note', text: `Гейтвеев: ${gws.length}${stubs.length ? `, обрывающихся: ${stubs.length}` : ''}.` }));
      panel.append(onmap);
    }
    // the faction caption: up to maxItems lines
    function affEditor(o) {
      const f = SPEC.systems.fields.aff, lines = o.aff || [];
      const box = h('div', { class: 'ed-field wide' }, h('span', { class: 'ed-label', text: `${labelOf('systems', 'aff')} (до ${f.maxItems} строк)` }));
      const setLines = (arr, merge) => setField(S.sel, 'aff', arr.length ? arr : undefined, { merge, lazyMap: true });
      lines.forEach((l, i) => {
        const t = textInput('aff.' + i, { max: f.max, get: () => ((selObj() || {}).aff || [])[i], set: v => {
          const cur = ((selObj() || {}).aff || []).slice();
          cur[i] = v === undefined ? '' : v;
          setLines(cur, `sys:${S.sel.id}:aff.${i}`);
        } });
        box.append(h('div', { class: 'ed-line' }, t.el, t.count,
          h('button', { type: 'button', class: 'ed-icon', title: 'Убрать строку', text: '✕', onclick: () => { const cur = ((selObj() || {}).aff || []).filter((x, j) => j !== i); setLines(cur); renderTab(); } })));
      });
      if (lines.length < f.maxItems) box.append(h('button', { type: 'button', class: 'ed-link', text: '+ строка подписи', onclick: () => { setLines(((selObj() || {}).aff || []).concat(['']), null); renderTab(); const el = panel.querySelector(`[data-key="aff.${lines.length}"]`); if (el) el.focus(); } }));
      box.append(h('span', { class: 'ed-err', 'data-err': `${SPEC.systems.file}|${o.id}|aff` }));
      return box;
    }
    // the populated worlds: add, remove, reorder; each a name and an optional wiki link
    function worldsEditor(o) {
      const f = SPEC.systems.fields.worlds, ws = o.worlds || [];
      const box = h('div', { class: 'ed-field wide ed-worlds' }, h('span', { class: 'ed-label', text: `${f.labelRu} (${ws.length} / ${f.maxItems}; первым — главный)` }));
      const cur = () => ((selObj() || {}).worlds || []).slice();
      const put = (arr, merge, lazy = true) => setField(S.sel, 'worlds', arr.length ? arr : undefined, { merge, lazyMap: lazy });
      ws.forEach((w, i) => {
        const nm = textInput(`worlds.${i}.name`, { max: f.item.name.max, required: true, get: () => (cur()[i] || {}).name, set: v => {
          const a = cur(); a[i] = patch(a[i], { name: v || '' }); put(a, `sys:${S.sel.id}:worlds.${i}.name`);
        } });
        nm.el.placeholder = 'Название мира';
        const wk = wikiInput(`worlds.${i}.wiki`, { of: () => ({ name: 'systems', id: S.sel && S.sel.id }), get: () => (cur()[i] || {}).wiki, set: v => {
          const a = cur(); a[i] = patch(a[i], { wiki: v }); put(a, `sys:${S.sel.id}:worlds.${i}.wiki`);
        } });
        const move = d => () => { const a = cur(); const j = i + d; if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; put(a, null, false); renderTab(); };
        box.append(h('div', { class: 'ed-world' },
          h('div', { class: 'ed-line' }, h('span', { class: 'ed-num', text: String(i + 1) }), nm.el, nm.count,
            h('button', { type: 'button', class: 'ed-icon', title: 'Выше', text: '↑', disabled: i === 0, onclick: move(-1) }),
            h('button', { type: 'button', class: 'ed-icon', title: 'Ниже', text: '↓', disabled: i === ws.length - 1, onclick: move(1) }),
            h('button', { type: 'button', class: 'ed-icon', title: 'Убрать мир', text: '✕', onclick: () => { put(cur().filter((x, j) => j !== i), null, false); renderTab(); } })),
          h('div', { class: 'ed-line ed-sub-line' }, h('span', { class: 'ed-num' }), wk.el, wk.count),
          h('div', { class: 'ed-line ed-sub-line' }, h('span', { class: 'ed-num' }), wk.st)));
      });
      if (ws.length < f.maxItems) box.append(h('button', { type: 'button', class: 'ed-link', text: '+ мир', onclick: () => { put(cur().concat([{ name: '' }]), null, false); renderTab(); const el = panel.querySelector(`[data-key="worlds.${ws.length}.name"]`); if (el) el.focus(); } }));
      box.append(h('span', { class: 'ed-err', 'data-err': `${SPEC.systems.file}|${o.id}|worlds` }));
      return box;
    }
    function renderGateway(o) {
      const id = `${o.a} — ${o.b}`;
      const a = ix().sys.get(o.a), b = ix().sys.get(o.b);
      panel.append(head('Гейтвей', gwName(o), null, [
        h('button', { type: 'button', class: 'ed-btn', text: 'Показать', onclick: flyToSel }),
        h('button', { type: 'button', class: 'ed-btn danger', text: 'Удалить', title: 'Удалить гейтвей (Delete)', onclick: e => askDelete(S.sel, e.currentTarget) }),
      ]));
      const g = h('fieldset', { class: 'ed-group' }, h('legend', { text: 'Гейтвей' }));
      g.append(row(labelOf('gateways', 'kind'), select$('kind', Object.entries(KIND_RU), () => (selObj() || {}).kind, v => setField(S.sel, 'kind', v)), { err: `${SPEC.gateways.file}|${id}|kind` }));
      const go = sid => h('button', { type: 'button', class: 'ed-link', text: sysName(sid), onclick: () => select({ kind: 'system', id: sid }, { fly: true }) });
      g.append(h('div', { class: 'ed-note' }, 'Концы: ', go(o.a), ' — ', go(o.b), a && b ? ` · длина ${Math.hypot(a.x - b.x, a.y - b.y).toFixed(1)}` : ''));
      if (a && b) {
        const th = through(a, b);
        if (th.length) g.append(h('div', { class: 'ed-note warn', text: `Проходит через ${th.map(sysName).join(', ')} (ближе ${NEAR_SYSTEM}).` }));
      }
      g.append(h('span', { class: 'ed-err', 'data-err': `${SPEC.gateways.file}|${id}|a` }), h('span', { class: 'ed-err', 'data-err': `${SPEC.gateways.file}|${id}|b` }));
      panel.append(g);
    }
    function renderStub(o) {
      const id = `${o.a} — ${o.to.join(',')}`, file = SPEC.stubs.file;
      panel.append(head('Обрывающийся гейтвей', `${sysName(o.a)} → (${o.to[0]}, ${o.to[1]})`, null, [
        h('button', { type: 'button', class: 'ed-btn', text: 'Показать', onclick: flyToSel }),
        h('button', { type: 'button', class: 'ed-btn danger', text: 'Удалить', title: 'Удалить (Delete)', onclick: e => askDelete(S.sel, e.currentTarget) }),
      ]));
      const g = h('fieldset', { class: 'ed-group' }, legend('Гейтвей в пустоту', 'Дальний конец можно перетащить на карте за жёлтую точку.'));
      g.append(row(labelOf('stubs', 'kind'), select$('kind', Object.entries(KIND_RU), () => (selObj() || {}).kind, v => setField(S.sel, 'kind', v)), { err: `${file}|${id}|kind` }));
      const note = textInput('note', { max: maxOf('stubs', 'note'), get: () => (selObj() || {}).note, set: v => setField(S.sel, 'note', v, { merge: `stub:${S.sel.key}:note`, lazyMap: true }) });
      g.append(row(labelOf('stubs', 'note') + ' (у дальнего конца, видна вблизи)', note.el, { count: note.count, err: `${file}|${id}|note` }));
      const coord = i => {
        const el = h('input', { type: 'number', step: String(GEOM.grid), min: 0, max: i ? MH : MW, 'data-key': 'to.' + i, value: String(o.to[i]) });
        el._get = () => (selObj() || { to: [] }).to[i];
        el.addEventListener('change', () => {
          const v = fix(+el.value);
          const cur = selObj();
          if (!cur || !isFinite(v)) return;
          const to = cur.to.slice(); to[i] = Math.min(i ? MH : MW, Math.max(0, v));
          setField(S.sel, 'to', to);
          renderTab();
        });
        return el;
      };
      g.append(h('div', { class: 'ed-cols' }, row('Конец: x', coord(0)), row('Конец: y', coord(1))));
      g.append(h('div', { class: 'ed-note' }, 'Из системы: ', h('button', { type: 'button', class: 'ed-link', text: sysName(o.a), onclick: () => select({ kind: 'system', id: o.a }, { fly: true }) })));
      g.append(h('span', { class: 'ed-err', 'data-err': `${file}|${id}|to` }));
      panel.append(g);
    }
    function renderTerritory(o) {
      const file = SPEC.territories.file, id = o.id, isNew = isNewTerritory(id);
      const get = k => () => (selObj() || {})[k];
      const fol = followersOf(id);
      panel.append(head('Территория', o.name || '(без названия)', isNew ? 'новая' : `id: ${id}`, [
        h('button', { type: 'button', class: 'ed-btn', text: 'Показать', onclick: flyToSel }),
        h('button', { type: 'button', class: 'ed-btn danger', text: 'Удалить', onclick: e => askDelete(S.sel, e.currentTarget),
          title: 'Удалить территорию (спросит подтверждение); системы в ней останутся' + (fol.length ? `, граница ${fol.map(t => `«${t.name}»`).join(', ')} станет обычными вершинами` : '') + ' (Delete, когда не выбрана вершина)' }),
      ]));
      const fo = ix().fac.get(o.faction), fresh = freshFaction(o);
      const facBtn = h('button', { type: 'button', class: 'ed-facbtn', 'data-key': 'faction', title: 'Сменить фракцию',
        onclick: () => openFacPicker(facBtn) }, h('span', { class: 'chip', style: `color:${fo ? fo.color : '#fff'}` }),
      h('span', { class: 'ed-facbtn-name', text: fresh ? fo.name || '(без имени)' : fo ? `${fo.name}${fo.full && fo.full !== fo.name ? ' — ' + fo.full : ''}` : o.faction }),
      fresh ? h('span', { class: 'ed-sub', text: 'новая' }) : null, h('span', { class: 'ed-sub', text: '▾' }));
      panel.append(row(labelOf('territories', 'faction'), facBtn, { err: `${file}|${id}|faction` }));
      if (fresh) { // named with the territory; the rest of it is in «Фракции»
        const clash = nameClash(o.name, fresh.id);
        panel.append(h('div', { class: 'ed-note' }, 'Новая фракция: имя — название территории. ',
          h('button', { type: 'button', class: 'ed-link', text: 'Цвет и описание', onclick: () => { const t = selObj(); if (!t) return; select({ kind: 'faction', id: t.faction }); const d = panel.querySelector('.ed-fac[open]'); if (d) d.scrollIntoView({ block: 'start' }); } }),
          ' ', infoTip('Фракция создана вместе с территорией: её короткое и полное имя меняются вместе с названием территории. Связь кончится, если переименовать фракцию во вкладке «Фракции» или отдать её другой территории.')),
        h('div', { class: 'ed-note warn ed-fresh-clash', hidden: !clash, text: clash ? clashText(clash) : '' }));
      }
      panel.append(preview());
      const g = h('fieldset', { class: 'ed-group' }, legend('Тексты', 'Описание в карточке территории — описание её фракции (вкладка «Фракции»).'));
      const mk = `terr:${id}:name`; // one step of undo for the typing, whatever the id becomes meanwhile
      const nm = textInput('name', { max: maxOf('territories', 'name'), required: true, get: get('name'), set: v => setTerritoryName(S.sel.id, v || '', mk) });
      g.append(row(labelOf('territories', 'name'), nm.el, { count: nm.count, err: `${file}|${id}|name` }));
      if (isNew) {
        const idIn = h('input', { type: 'text', 'data-key': 'tid', spellcheck: false, value: id });
        idIn._get = () => (S.sel ? S.sel.id : '');
        idIn.addEventListener('change', () => {
          const v = idIn.value.trim().toLowerCase();
          if (!v || v === S.sel.id) { idIn.value = S.sel.id; return; }
          if (ix().terr.has(v)) { toast(`id «${v}» уже занят`); idIn.value = S.sel.id; return; }
          commit(renameTerritory(S.col, S.sel.id, v), { sel: { kind: 'territory', id: v }, rerender: true });
        });
        g.append(row('id (латиница; после отправки не меняется)', idIn, { err: `${file}|${id}|id` }));
      }
      const wk = wikiInput('wiki', { of: () => ({ name: 'territories', id: S.sel && S.sel.id }), get: get('wiki'), set: v => setField(S.sel, 'wiki', v, { merge: `terr:${S.sel.id}:wiki`, lazyMap: true }) });
      g.append(row(labelOf('territories', 'wiki'), wk.el, { count: wk.count, err: `${file}|${id}|wiki`, extra: wk.st }));
      panel.append(g);
      // dashed: a zone rather than a border
      const m = h('fieldset', { class: 'ed-group' }, h('legend', { text: 'На карте' }));
      m.append(h('div', { class: 'ed-checks' }, h('label', { class: 'ed-check' },
        check$('dashed', get('dashed'), v => { hist.merge = null; setField(S.sel, 'dashed', v); hist.merge = null; }), labelOf('territories', 'dashed')),
        infoTip('Зона без твёрдой границы (как запретная зона Восхождения): граница — пунктиром, системы внутри не считаются системами территории.')));
      m.append(h('span', { class: 'ed-err', 'data-err': `${file}|${id}|dashed` }));
      panel.append(m);
      // the border: what it holds, its holes, how to edit it on the map
      const b = h('fieldset', { class: 'ed-group' }, legend('Граница', 'Тяните вершину. Середина ребра — новая вершина. Правая кнопка или Delete — удалить вершину. Esc при перетаскивании — вернуть. Alt — без магнитов.\nМагниты: параллель соседа на ' + GEOM.gap + ', углы 0/45/90/135°, край карты, сетка. Ближе ' + GEOM.gap + ' к соседу нельзя (штриховка).'));
      const nv = r => r.filter(GEO.isVertex).length;
      b.append(h('div', { class: 'ed-note', text: `Вершин в контуре: ${nv(o.points)}` }));
      const holes = o.holes || [];
      if (holes.length) {
        const list = h('div', { class: 'ed-holes' });
        holes.forEach((hr, i) => list.append(h('div', { class: 'ed-line' },
          h('span', { class: 'ed-hole-name', text: `Вырез ${i + 1}: вершин ${nv(hr)}` }),
          h('button', { type: 'button', class: 'ed-link', text: 'показать', onclick: () => showHole(id, i + 1) }),
          h('button', { type: 'button', class: 'ed-btn danger', text: 'Удалить вырез', onclick: e => askDelete({ kind: 'hole', tid: S.sel.id, r: i + 1 }, e.currentTarget) }))));
        b.append(list);
      }
      b.append(h('div', { class: 'ed-line' }, h('button', { type: 'button', class: 'ed-btn', text: '+ Вырез', title: 'Нарисовать вырез внутри территории: клики — вершины, клик по первой или Enter — замкнуть',
        onclick: () => setTool('territory', { hole: S.sel.id }) })));
      b.append(frontiersBox(o, fol));
      b.append(h('span', { class: 'ed-err', 'data-err': `${file}|${id}|points` }), h('span', { class: 'ed-err', 'data-err': `${file}|${id}|holes` }));
      panel.append(b);
    }
    // The «Граница» group's double lines: the ones this territory follows and the ones that follow it, each with
    // «показать» and «Разделить»; «Сделать двойной линией», and while its ends are picked, what to do
    function frontiersBox(o, fol) {
      const box = h('div', { class: 'ed-frontiers' });
      const line = (text, tid, k) => box.append(h('div', { class: 'ed-line' },
        h('span', { class: 'ed-hole-name', text }),
        h('button', { type: 'button', class: 'ed-link', text: 'показать', onclick: () => showFrontier(tid, k) }),
        h('button', { type: 'button', class: 'ed-btn', text: 'Отвязать', title: 'Превратить привязанный участок в обычные вершины там, где он сейчас', onclick: () => splitFrontier(tid, k) })));
      o.points.forEach((p, k) => { if (GEO.isFollow(p)) line(`К «${terrName(p.follow)}» (${p.from} → ${p.to})`, o.id, k); });
      for (const u of fol) u.points.forEach((p, k) => { if (GEO.isFollow(p) && p.follow === o.id) line(`«${u.name}» к этой (${p.from} → ${p.to})`, u.id, k); });
      if (box.childNodes.length) box.prepend(h('div', { class: 'ed-sub', text: 'Привязки к соседям' }));
      const own = o.points.some(GEO.isFollow);
      if (S.tool === 'frontier' && FP && FP.tid === o.id) {
        box.append(h('div', { class: 'ed-note warn', text: FP.a == null
          ? 'Кликните по вершине — первому концу участка.'
          : 'Кликните по второму концу. Голубая — как пройдёт граница, оранжевая — сосед. Esc — заново.' }),
        h('div', { class: 'ed-line' }, h('button', { type: 'button', class: 'ed-btn', text: 'Отмена', onclick: () => setTool('select') })));
      } else {
        box.append(h('div', { class: 'ed-line' }, h('button', { type: 'button', class: 'ed-btn', text: 'Привязать к соседу',
          onclick: () => {
            if (fol.length) { toast(`К границе «${o.name}» уже привязан сосед (${fol.map(t => `«${t.name}»`).join(', ')}): такую границу саму привязать нельзя. Сначала отвяжите соседа.`); return; }
            setTool('frontier');
          } }), infoTip('Участок границы между двумя выбранными вершинами станет точной копией границы соседа на расстоянии ' + GEOM.gap + ' и будет двигаться вместе с ней. Удобно, где границы идут вплотную. Привязанные точки — полые, концы участка — голубые ромбы (скользят по линии соседа). «Отвязать» превращает участок в обычные вершины.')));
      }
      return box;
    }
    // to a hole of a territory (r: 1, 2, …), which flashes there
    function showHole(tid, r) {
      const R = rings(), ring = R && R[tid] && R[tid][r];
      if (!ring) return;
      FL = null;
      flyFrame(boxOf([ring]).map(v => v + 0.5), () => { FL = { at: performance.now(), marks: { systems: [], segs: [], rings: [ring], ghost: null } }; drawSoon(); });
    }
    function renderFactions() {
      const file = SPEC.factions.file;
      const cur = S.sel && S.sel.kind === 'faction' ? S.sel.id : null;
      panel.append(h('div', { class: 'ed-head' },
        h('p', { class: 'ed-note' }, 'Порядок — как в легенде. ', infoTip('Меняйте порядок, перетаскивая фракцию за ⠿, или кнопками ↑ ↓. Описание фракции — текст карточки её территорий.')),
        h('div', { class: 'ed-actions' }, h('button', { type: 'button', class: 'ed-btn', text: '+ Фракция', title: 'Новая фракция', onclick: addFaction }))));
      const list = h('div', { class: 'ed-facs' });
      let dragId = null;
      const clearDrop = () => list.querySelectorAll('.drop-before, .drop-after').forEach(x => x.classList.remove('drop-before', 'drop-after'));
      S.col.factions.forEach((f, idx) => {
        const open = f.id === cur;
        const mv = (d, t) => h('button', { type: 'button', class: 'ed-icon', text: t, title: d < 0 ? 'Выше в легенде' : 'Ниже в легенде',
          disabled: d < 0 ? idx === 0 : idx === S.col.factions.length - 1,
          onclick: e => { e.preventDefault(); e.stopPropagation(); moveFaction(f.id, d < 0 ? idx - 1 : idx + 2); } });
        const sum = h('summary', { draggable: 'true' },
          h('span', { class: 'ed-grip', text: '⠿', 'aria-hidden': 'true' }),
          h('span', { class: 'chip', style: `color:${f.color}` }), h('span', { class: 'ed-fac-name', text: f.name }),
          h('span', { class: 'ed-sub', text: f.id + (isNewFaction(f.id) ? ' · новая' : '') }), mv(-1, '↑'), mv(1, '↓'));
        const det = h('details', { class: 'ed-fac', open, ontoggle: () => {
          if (det.open && !(S.sel && S.sel.kind === 'faction' && S.sel.id === f.id)) select({ kind: 'faction', id: f.id }, { tab: false });
          else if (!det.open && S.sel && S.sel.kind === 'faction' && S.sel.id === f.id) { S.sel = null; applySelection(); }
        } }, sum);
        // drag and drop: before or after the faction it is dropped on, by the half of its title row
        sum.addEventListener('dragstart', e => { dragId = f.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', f.id); det.classList.add('dragging'); });
        sum.addEventListener('dragend', () => { dragId = null; det.classList.remove('dragging'); clearDrop(); });
        det.addEventListener('dragover', e => {
          if (!dragId) return;
          e.preventDefault();
          const r = sum.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
          clearDrop();
          det.classList.add(after ? 'drop-after' : 'drop-before');
        });
        det.addEventListener('dragleave', e => { if (!det.contains(e.relatedTarget)) det.classList.remove('drop-before', 'drop-after'); });
        det.addEventListener('drop', e => {
          if (!dragId) return;
          e.preventDefault();
          const after = det.classList.contains('drop-after'), id = dragId;
          clearDrop();
          moveFaction(id, idx + (after ? 1 : 0));
        });
        if (open) det.append(...factionFields(f, file));
        list.append(det);
      });
      panel.append(list);
    }
    // The note on a faction made with a territory (its fresh faction), as it is now: typing the faction's own name
    // here ends the tie, and the note says so at once
    function fillFreshNote(el) {
      const t = ix().terr.get(el.dataset.freshNote), f = selObj(), fr = t && freshFaction(t);
      const go = t ? h('button', { type: 'button', class: 'ed-link', text: `«${t.name || t.id}»`, onclick: () => select({ kind: 'territory', id: t.id }, { fly: true }) }) : '';
      el.textContent = '';
      if (fr && f && fr.id === f.id) el.append('Создана вместе с территорией ', go, ': короткое и полное имя меняются вместе с её названием. Правка имени здесь отвяжет фракцию от названия территории.');
      else el.append('Создана вместе с территорией ', go, ': имя фракции теперь своё — название территории его больше не меняет.');
      el.classList.toggle('warn', !(fr && f && fr.id === f.id));
    }
    // «Нарисовать территорию» for a faction with none: the territory tool, whose outline goes to this faction
    const drawFor = f => h('button', { type: 'button', class: 'ed-btn', text: 'Нарисовать территорию',
      title: 'Нарисовать на карте территорию этой фракции: клики — вершины, клик по первой или Enter — замкнуть, Esc — отмена',
      onclick: () => { const id = S.sel && S.sel.kind === 'faction' ? S.sel.id : f.id; setTool('territory', { faction: id }); if (DT) toast(`Рисуйте территорию фракции «${facName(id)}»: клики — вершины, клик по первой или Enter — замкнуть, Esc — отмена`); } });
    // the open faction's fields; they follow S.sel, whose id a new faction's name may change
    function factionFields(f, file) {
      const out = [];
      const fid = () => (S.sel && S.sel.kind === 'faction' ? S.sel.id : f.id);
      const get = k => () => (ix().fac.get(fid()) || {})[k];
      const set = k => v => setField(S.sel, k, v, { merge: `fac:${fid()}:${k}`, lazyMap: true });
      const err = k => `${file}|${f.id}|${k}`;
      out.push(preview());
      const ft = S.col.territories.find(t => { const fr = freshFaction(t); return fr && fr.id === f.id; });
      if (ft) { const el = h('div', { class: 'ed-note', 'data-fresh-note': ft.id }); fillFreshNote(el); out.push(el); }
      const nm = textInput('name', { max: maxOf('factions', 'name'), required: true, get: get('name'), set: v => setFactionName(fid(), v || '', `fac:${fid()}:name`) });
      out.push(row(labelOf('factions', 'name'), nm.el, { count: nm.count, err: err('name') }));
      if (isNewFaction(f.id)) {
        const idIn = h('input', { type: 'text', 'data-key': 'fid', spellcheck: false, value: f.id });
        idIn._get = fid;
        idIn.addEventListener('change', () => {
          const v = idIn.value.trim().toLowerCase();
          if (!v || v === fid()) { idIn.value = fid(); return; }
          if (ix().fac.has(v)) { toast(`id «${v}» уже занят`); idIn.value = fid(); return; }
          commit(renameFaction(S.col, fid(), v), { sel: { kind: 'faction', id: v }, rerender: true });
        });
        out.push(row('id (латиница; после отправки не меняется)', idIn, { err: err('id') }));
      }
      const full = textInput('full', { max: maxOf('factions', 'full'), required: true, get: get('full'), set: set('full') });
      out.push(row(labelOf('factions', 'full'), full.el, { count: full.count, err: err('full') }));
      const pick = h('input', { type: 'color', value: f.color, 'data-key': 'color-pick' });
      const hex = h('input', { type: 'text', value: f.color, 'data-key': 'color', spellcheck: false, maxLength: 7, class: 'ed-hex' });
      hex._get = get('color');
      pick.addEventListener('input', () => { hex.value = pick.value.toLowerCase(); set('color')(pick.value.toLowerCase()); });
      hex.addEventListener('input', () => {
        const v = hex.value.trim().toLowerCase();
        if (/^#[0-9a-f]{6}$/.test(v)) { pick.value = v; set('color')(v); }
      });
      hex.addEventListener('blur', () => { hex.value = get('color')(); });
      out.push(row(labelOf('factions', 'color'), h('div', { class: 'ed-line' }, pick, hex), { err: err('color') }));
      const desc = textInput('desc', { max: maxOf('factions', 'desc'), multiline: true, required: true, get: get('desc'), set: set('desc') });
      out.push(row(labelOf('factions', 'desc'), desc.el, { count: desc.count, err: err('desc'), wide: true }));
      const wk = wikiInput('wiki', { of: () => ({ name: 'factions', id: fid() }), get: get('wiki'), set: set('wiki') });
      out.push(row(labelOf('factions', 'wiki'), wk.el, { count: wk.count, err: err('wiki'), extra: wk.st }));
      out.push(h('span', { class: 'ed-err', 'data-err': err('id') }));
      // who uses it, and removing it
      const sys = S.col.systems.filter(x => x.faction === f.id), ter = S.col.territories.filter(x => x.faction === f.id);
      const box = h('div', { class: 'ed-fac-del' });
      if (PROTECTED.has(f.id)) {
        box.append(h('p', { class: 'ed-note', text: `Систем: ${sys.length}, территорий: ${ter.length}. Стандартная фракция: удалить нельзя, id «${f.id}» не меняется.` }));
        if (!ter.length && f.id !== 'independent') box.append(h('div', { class: 'ed-line' }, drawFor(f)));
      } else if (!sys.length && !ter.length) {
        box.append(h('p', { class: 'ed-note', text: 'Фракцию не использует ни одна система или территория.' }),
          h('div', { class: 'ed-line' }, drawFor(f),
            h('button', { type: 'button', class: 'ed-btn danger', text: 'Удалить фракцию', onclick: e => askDelete({ kind: 'faction', id: f.id }, e.currentTarget) })));
      } else {
        if (!ter.length && f.id !== 'independent') box.append(h('div', { class: 'ed-line' }, drawFor(f)));
        const go = (kind, id, name) => h('button', { type: 'button', class: 'ed-link', text: name, onclick: () => select({ kind, id }, { fly: true }) });
        const users = [...ter.map(t => go('territory', t.id, t.name)), ...sys.slice(0, 30).map(x => go('system', x.id, x.name))];
        // a territory cannot go to the independents: with territories, only the other factions are offered
        const to = h('select', { 'data-key': 'fac-to' }, S.col.factions.filter(x => x.id !== f.id && !(ter.length && x.id === 'independent')).map(x => h('option', { value: x.id, text: x.name })));
        to.value = ter.length ? to.options[0].value : 'independent';
        box.append(h('p', { class: 'ed-note', text: `Фракцию используют: территорий ${ter.length}, систем ${sys.length}. Перед удалением их нужно передать другой фракции:` }),
          h('div', { class: 'ed-users' }, users.flatMap((u, i) => (i ? [', ', u] : [u])), sys.length > 30 ? ` и ещё ${sys.length - 30}` : ''),
          h('div', { class: 'ed-line' }, h('span', { text: 'Передать фракции' }), to,
            h('button', { type: 'button', class: 'ed-btn danger', text: 'и удалить', onclick: e => askDelete({ kind: 'faction', id: f.id, to: to.value }, e.currentTarget) })));
      }
      out.push(box);
      return out;
    }
    // the checks: errors, then warnings; a click shows the object
    function renderChecks() {
      const item = (e, cls) => {
        const t = targetOf(e);
        const b = h('button', { type: 'button', class: 'ed-issue ' + cls, disabled: !t }, h('span', { text: MD.format(e, 'ru') }));
        if (t) b.onclick = () => select(selOf(t), { fly: true });
        if (!e.fix) return b;
        return h('div', { class: 'ed-issue-fix' }, b, h('button', { type: 'button', class: 'ed-fix', text: `Заменить на «${e.fix.to}»`, onclick: () => replaceWiki(e.fix) }));
      };
      if (!issues.errors.length && !issues.warnings.length) panel.append(h('p', { class: 'ed-note ok', text: 'Ошибок и предупреждений нет.' }));
      if (issues.errors.length) {
        panel.append(h('div', { class: 'ed-h3 bad', text: `Ошибки (${issues.errors.length}) — с ними правки не принять` }));
        issues.errors.forEach(e => panel.append(item(e, 'bad')));
      }
      if (issues.warnings.length) {
        panel.append(h('div', { class: 'ed-h3 warn', text: `Предупреждения (${issues.warnings.length})` }));
        issues.warnings.forEach(e => panel.append(item(e, 'warn')));
      }
      if (WK.down) panel.append(h('button', { type: 'button', class: 'ed-btn', text: 'Проверить ссылки на вики снова', onclick: wikiRetry }));
      panel.append(h('p', { class: 'ed-note' }, 'Те же проверки, что в CI. ', infoTip('Поля и лимиты, связи, расстояния (системы не ближе ' + GEOM.minSystemDistance + ' друг к другу и ' + GEOM.minBorderToSystem + ' к границам, границы не ближе ' + GEOM.gap + ' друг к другу), ссылки на вики. Битая ссылка, которая уже была на карте, — предупреждение: отправке она не мешает.')));
    }
    // what changed, per object and field
    const valueText = v => {
      if (v === undefined) return '—';
      if (typeof v === 'string') return v.length > 120 ? v.slice(0, 117) + '…' : v;
      if (Array.isArray(v) && v.length && typeof v[0] === 'object') return v.map(w => w.name + (w.wiki ? ` [${w.wiki}]` : '')).join(' • ');
      if (Array.isArray(v)) return v.join(v.every(x => typeof x === 'number') ? ', ' : ' / ');
      if (v === true) return 'да';
      return String(v);
    };
    function entryTitle(e) {
      if (e.op === 'order') return 'порядок в легенде';
      const o = e.to || e.from;
      if (e.name === 'gateways') return `${sysName(o.a)} — ${sysName(o.b)}`;
      if (e.name === 'stubs') return `${sysName(o.a)} → (${o.to.join(', ')})`;
      return o.name || o.id;
    }
    const fieldRu = (name, k) => (k === 'x' || k === 'y' ? k : labelOf(name, k));
    // a field's value as the editor names it: Russian names of enum values, factions and systems by name, flags yes/no
    function valueRu(name, k, v) {
      const f = SPEC[name] && SPEC[name].fields[k];
      if (f && f.type === 'flag') return v ? 'да' : 'нет';
      if (v === undefined) return '—';
      if (f && f.type === 'ref') return f.to === 'factions' ? facName(v) : f.to === 'systems' ? sysName(v) : String(v);
      if (f && f.type === 'enum') {
        const names = k === 'type' ? TYPE_RU : k === 'mult' ? MULT_RU : k === 'label' ? LABEL_RU : k === 'kind' ? KIND_RU : null;
        if (names && names[v] !== undefined) return names[v];
      }
      return valueText(v);
    }

    // A border's change in words: «3 вершины сдвинуты, 1 вершина добавлена» (MapData.ringChanges); holes the same,
    // added or removed holes by count
    const plural = (n, one, few, many) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many);
    const terrNameAny = id => { const t = ix().terr.get(id) || baseIx().territories.get(id); return t ? t.name || t.id : id; };
    const namesRu = ids => [...new Set(ids)].map(id => `«${terrNameAny(id)}»`).join(', ');
    function ringWords(c) {
      const out = [];
      const v = (n, verb) => `${n} ${plural(n, 'вершина', 'вершины', 'вершин')} ${plural(n, verb + 'а', verb + 'ы', verb + 'о')}`;
      if (c.followed && c.followed.length) out.push(`теперь повторяет границу ${namesRu(c.followed)}`);
      if (c.parted && c.parted.length) out.push(`отделена от ${namesRu(c.parted)}`);
      if (c.moved) out.push(v(c.moved, 'сдвинут'));
      if (c.added) out.push(v(c.added, 'добавлен'));
      if (c.removed) out.push(v(c.removed, 'удален'));
      if (c.frontiers) out.push(`${plural(c.frontiers, 'изменён', 'изменены', 'изменено')} ${c.frontiers} ${plural(c.frontiers, 'участок', 'участка', 'участков')} вдоль соседа`);
      if (c.labelsAdded && c.labelsAdded.length) out.push(`${plural(c.labelsAdded.length, 'метка', 'метки', 'меток')} привязки: ${c.labelsAdded.join(', ')}`);
      if (c.labelsRemoved && c.labelsRemoved.length) out.push(`${plural(c.labelsRemoved.length, 'убрана метка', 'убраны метки', 'убрано меток')} ${c.labelsRemoved.join(', ')}`);
      return out;
    }
    // territory id's followers in a version of the data (ids)
    const followersIn = (col, id) => col.territories.filter(t => t.id !== id && ringsOf(t).some(r => r.some(p => GEO.isFollow(p) && p.follow === id))).map(t => t.id);
    // the double lines along territory id that came or went between the base and now: «теперь её повторяет «…»»
    function leadWords(id) {
      const a = followersIn(S.base, id), b = followersIn(S.col, id), out = [];
      const come = b.filter(x => !a.includes(x)), gone = a.filter(x => !b.includes(x));
      if (come.length) out.push(`её теперь повторяет ${namesRu(come)}`);
      if (gone.length) out.push(`${namesRu(gone)} ${gone.length > 1 ? 'отделены' : 'отделена'} от неё`);
      return out;
    }
    // holes: the ones in both versions as they were are left out, the rest compared in order; added or removed by count
    function borderWords(field, from, to, id) {
      if (field === 'points') return (id ? leadWords(id) : []).concat(ringWords(MD.ringChanges(from, to))).join(', ') || 'изменена';
      const same = new Set((from || []).map(r => JSON.stringify(r)).filter(x => (to || []).some(r => JSON.stringify(r) === x)));
      const a = (from || []).filter(r => !same.has(JSON.stringify(r))), b = (to || []).filter(r => !same.has(JSON.stringify(r))), out = [];
      const holesN = n => `${n} ${plural(n, 'вырез', 'выреза', 'вырезов')}`;
      if (b.length > a.length) out.push(`${plural(b.length - a.length, 'добавлен', 'добавлены', 'добавлено')} ${holesN(b.length - a.length)}`);
      if (a.length > b.length) out.push(`${plural(a.length - b.length, 'убран', 'убраны', 'убрано')} ${holesN(a.length - b.length)}`);
      const sum = { moved: 0, added: 0, removed: 0, frontiers: 0, followed: [], parted: [], labelsAdded: [], labelsRemoved: [] };
      for (let i = 0; i < Math.min(a.length, b.length); i++) { const c = MD.ringChanges(a[i], b[i]); for (const k in sum) sum[k] = Array.isArray(sum[k]) ? sum[k].concat(c[k] || []) : sum[k] + c[k]; }
      const w = ringWords(sum);
      return out.concat(w.length ? ['в вырезах: ' + w.join(', ')] : []).join(', ') || 'изменены';
    }
    // a territory added or removed, in a line: faction, vertices, holes, dashed
    const terrSummary = t => `${facName(t.faction)} · вершин: ${(t.points || []).filter(GEO.isVertex).length}${t.holes ? ` · вырезов: ${t.holes.length}` : ''}${t.dashed ? ' · пунктир' : ''}`;

    // A change on the map: the camera frames where it is (where it was, for a removed object, which shows as a
    // ghost there for a moment) and the place flashes once it lands. The selection stays as it is
    function changeBox(e) {
      const B = baseIx(), I = ix();
      const sysAt = id => I.sys.get(id) || B.systems.get(id);
      const pts = [], marks = { systems: [], segs: [], rings: [], ghost: null };
      const o = e.to || e.from;
      if (e.name === 'systems') {
        const s = e.op === 'remove' ? e.from : I.sys.get(e.key) || e.to;
        pts.push([s.x + 0.5, s.y + 0.5]);
        if (e.op === 'remove') marks.ghost = { x: s.x + 0.5, y: s.y + 0.5, text: 'удалена: ' + s.name };
        else marks.systems.push(s.id);
      } else if (e.name === 'gateways' || e.name === 'stubs') {
        const a = sysAt(o.a), b = e.name === 'gateways' ? sysAt(o.b) : null;
        if (!a) return null;
        const pa = [a.x + 0.5, a.y + 0.5], pb = b ? [b.x + 0.5, b.y + 0.5] : o.to.slice();
        pts.push(pa, pb);
        marks.segs.push([pa, pb, e.op === 'remove']);
        if (e.op === 'remove') marks.ghost = { x: (pa[0] + pb[0]) / 2, y: (pa[1] + pb[1]) / 2, text: 'удалён гейтвей', noRing: true };
      } else if (e.name === 'territories' && e.op === 'remove') { // where it was, by the base version
        let BR = null;
        try { BR = MD.territoryRings(S.base, schema)[e.key]; } catch (err) { BR = null; }
        if (!BR) return null;
        for (const p of BR[0]) pts.push([p[0] + 0.5, p[1] + 0.5]);
        marks.ghostRings = [BR[0]];
        const b = boxOf([BR[0]]);
        marks.ghost = { x: (b[0] + b[2]) / 2 + 0.5, y: (b[1] + b[3]) / 2 + 0.5, text: 'удалена: ' + (e.from.name || e.from.id), noRing: true };
      } else if (e.name === 'territories' || e.name === 'factions') {
        const R = rings();
        const ts = e.name === 'territories' ? [I.terr.get(e.key)].filter(Boolean) : S.col.territories.filter(t => t.faction === e.key);
        for (const t of ts) if (R && R[t.id]) { marks.rings.push(R[t.id][0]); for (const p of R[t.id][0]) pts.push([p[0] + 0.5, p[1] + 0.5]); }
      }
      if (!pts.length) return null;
      const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      return { box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], marks };
    }
    function showChange(e) {
      if (e.op === 'order') return;
      const c = changeBox(e);
      if (!c) return;
      FL = null;
      flyFrame(c.box, () => { FL = { at: performance.now(), marks: c.marks }; drawSoon(); });
    }
    function renderChanges() {
      const d = diffNow();
      if (S.baseStale) panel.append(h('p', { class: 'ed-note warn', text: 'Данные на сайте изменились после начала черновика: изменения считаются от версии, с которой он начат.' }));
      if (!d.length) { panel.append(h('p', { class: 'ed-note', text: 'Изменений нет.' })); return; }
      const OP = { add: ['+', 'добавлен'], remove: ['−', 'удалён'], change: ['~', 'изменён'], order: ['↕', 'изменён'] };
      const OP_F = { add: ['+', 'добавлена'], remove: ['−', 'удалена'], change: ['~', 'изменена'] }, FEM = new Set(['systems', 'factions', 'territories']);
      for (const e of d) {
        if (e.op === 'order') { // the factions' order: the legend before and after
          const nm = k => (ix().fac.get(k) || baseIx().factions.get(k) || { name: k }).name;
          panel.append(h('div', { class: 'ed-change change' },
            h('div', { class: 'ed-change-h' }, h('span', { class: 'ed-op', text: '↕' }), h('span', { class: 'ed-kind', text: 'Фракции' }),
              h('button', { type: 'button', class: 'ed-link', text: 'порядок в легенде', onclick: () => { S.tab = 'factions'; renderTabs(); renderTab(true); } }),
              h('button', { type: 'button', class: 'ed-icon', title: 'Вернуть прежний порядок', text: '⟲', onclick: () => revert(e) })),
            h('div', { class: 'ed-diff' }, h('span', { class: 'ed-from', text: e.from.map(nm).join(' · ') }), h('span', { class: 'ed-to', text: e.to.map(nm).join(' · ') }))));
          continue;
        }
        const t = { coll: e.name, key: e.key };
        const box = h('div', { class: 'ed-change ' + e.op, tabindex: '0', role: 'button', title: 'Показать на карте', 'aria-label': `${COLL_RU[e.name]} ${entryTitle(e)}: показать на карте`,
          onclick: ev => { if (!ev.target.closest('button')) showChange(e); },
          onkeydown: ev => { if (ev.target === ev.currentTarget && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); showChange(e); } } },
          h('div', { class: 'ed-change-h' },
            h('span', { class: 'ed-op', text: OP[e.op][0] }),
            h('span', { class: 'ed-kind', text: COLL_RU[e.name] }),
            e.op !== 'remove' ? h('button', { type: 'button', class: 'ed-link', text: entryTitle(e), onclick: () => select(selOf(t), { fly: true }) }) : h('span', { text: entryTitle(e) }),
            h('span', { class: 'ed-sub', text: (FEM.has(e.name) ? OP_F : OP)[e.op][1] }),
            h('button', { type: 'button', class: 'ed-icon', title: 'Вернуть как было', text: '⟲', onclick: () => revert(e) })));
        if (e.name === 'territories' && e.op !== 'change') box.append(h('div', { class: 'ed-diff' }, h('span', { class: 'ed-label', text: e.op === 'add' ? 'Новая' : 'Была' }), h('span', { class: e.op === 'add' ? 'ed-to' : 'ed-from', text: terrSummary(e.to || e.from) })));
        if (e.op === 'change') {
          // x and y read as one move
          const fs = e.fields.slice(), xi = fs.findIndex(f => f.field === 'x'), yi = fs.findIndex(f => f.field === 'y');
          if (xi >= 0 || yi >= 0) {
            const from = `(${e.from.x}, ${e.from.y})`, to = `(${e.to.x}, ${e.to.y})`;
            fs.splice(0, fs.length, ...fs.filter(f => f.field !== 'x' && f.field !== 'y'), { field: 'position', from, to });
          }
          for (const f of fs) {
            if (e.name === 'territories' && (f.field === 'points' || f.field === 'holes')) { // in words, not two lists of numbers
              box.append(h('div', { class: 'ed-diff' }, h('span', { class: 'ed-label', text: f.field === 'points' ? 'Граница' : 'Вырезы' }),
                h('span', { class: 'ed-to', text: borderWords(f.field, f.from, f.to, e.key) })));
              continue;
            }
            if (e.name === 'territories' && f.field === 'dashed') {
              box.append(h('div', { class: 'ed-diff' }, h('span', { class: 'ed-label', text: 'Граница' }), h('span', { class: 'ed-to', text: f.to ? 'теперь пунктирная' : 'теперь сплошная' })));
              continue;
            }
            box.append(h('div', { class: 'ed-diff' },
              h('span', { class: 'ed-label', text: f.field === 'position' ? 'Положение' : fieldRu(e.name, f.field) }),
              h('span', { class: 'ed-from', text: valueRu(e.name, f.field, f.from) }), h('span', { class: 'ed-arrow', text: '→' }), h('span', { class: 'ed-to', text: valueRu(e.name, f.field, f.to) })));
          }
        }
        panel.append(box);
      }
    }

    // ---------- the changelog ----------
    let clOpen = false;
    const cl$ = h('aside', { class: 'panel ed-cl', 'aria-label': 'Чейнджлог', hidden: true });
    app.appendChild(cl$);
    // under the header, whatever its height
    function placeChangelog() {
      const hd = document.querySelector('header.top');
      cl$.style.top = Math.round((hd ? hd.getBoundingClientRect().bottom : 70) + 8) + 'px';
    }
    addEventListener('resize', () => { if (clOpen) placeChangelog(); });
    function setChangelog(on) {
      clOpen = on;
      cl$.hidden = !on;
      if (on) placeChangelog();
      document.body.classList.toggle('ed-cl-open', on);
      clBtn.setAttribute('aria-pressed', String(on));
      if (on) renderChangelog();
    }
    // what check_changelog of SierraBay12 would say: [] when it passes
    function clIssues() {
      const c = S.changelog, out = [];
      if (!c.author.trim()) out.push('укажите ник');
      const known = new Set(TAGS.tags), defaults = new Set(TAGS.defaults);
      const bad = c.lines.filter(l => !known.has(l.tag));
      if (bad.length) out.push(`неизвестный тег: ${[...new Set(bad.map(l => l.tag || '(пусто)'))].join(', ')}`);
      const empty = c.lines.filter(l => !/^\S.+/.test(l.text.trim()));
      if (empty.length) out.push('пустая или слишком короткая строка');
      const real = c.lines.filter(l => known.has(l.tag) && /^\S.+/.test(l.text.trim()) && !defaults.has(l.text.trim()));
      if (!real.length) out.push('нет ни одной строки');
      if (!out.length) {
        try {
          SUB.validateChangelog({ author: MD.cleanText(c.author), title: MD.cleanText(c.title),
            lines: c.lines.map(l => ({ tag: l.tag, text: MD.cleanText(l.text) })) }, TAGS);
        } catch (e) { out.push(e.ru || e.message); }
      }
      return out;
    }
    function clChanged(re) {
      saveSoon();
      updateBar();
      if (re) renderChangelog();
      else { const p = cl$.querySelector('.ed-cl-pre'); if (p) p.textContent = clText(); const ch = cl$.querySelector('.ed-cl-check'); if (ch) fillClCheck(ch); }
    }
    // The block as it goes into the PR (and, as is, into the mirror in SierraBay12): the author line carries the map's
    // prefix before the nick, which the nick field leaves out
    const CL_AUTHOR_PREFIX = 'Galaxy Map Update: ';
    const clText = () => `🆑${CL_AUTHOR_PREFIX}${S.changelog.author.trim()}\n${S.changelog.lines.map(l => `${l.tag}: ${MD.cleanText(l.text)}`).join('\n')}\n/🆑`;
    function fillClCheck(box) {
      const is = clIssues();
      box.textContent = is.length ? '✗ ' + is.join('; ') : '✓ чейнджлог в порядке (как проверяет SierraBay12)';
      box.className = 'ed-cl-check ' + (is.length ? 'bad' : 'ok');
    }
    function renderChangelog() {
      cl$.textContent = '';
      const c = S.changelog;
      cl$.append(h('div', { class: 'ed-head' }, h('div', {}, h('div', { class: 'ed-kind', text: 'Чейнджлог' }), h('div', { class: 'ed-sub', text: 'Пишется по ходу работы, уходит вместе с правками' })),
        h('div', { class: 'ed-actions' }, h('button', { type: 'button', class: 'ed-icon', title: 'Закрыть', text: '✕', onclick: () => setChangelog(false) }))));
      const nick = h('input', { type: 'text', value: c.author, spellcheck: false, placeholder: 'как вас подписать', 'data-cl': 'author' });
      nick.addEventListener('input', () => { c.author = nick.value; try { localStorage.setItem(AUTHOR_KEY, nick.value.trim()); } catch (e) { /* no storage */ } clChanged(); });
      cl$.append(row('Ник в чейнджлоге (в ПР: «Galaxy Map Update: ник»)', nick));
      // Written by the lore editor, in any language
      const title = h('input', { type: 'text', value: c.title, placeholder: 'коротко: что изменено (на любом языке)', 'data-cl': 'title' });
      title.addEventListener('input', () => { c.title = title.value; clChanged(); });
      cl$.append(row('Заголовок ПР (если пусто — первая строка чейнджлога)', title));
      const list = h('div', { class: 'ed-cl-lines' });
      c.lines.forEach((l, i) => {
        const known = TAGS.tags.includes(l.tag);
        const tag = h('select', { title: 'Тег SierraBay12' },
          (known ? [] : [h('option', { value: l.tag, text: `${l.tag || '(пусто)'} — неизвестный` })]).concat(TAGS.tags.map(t => h('option', { value: t, text: t, title: TAG_RU[t] || '' }))));
        tag.title = TAG_RU[l.tag] ? `${l.tag}: ${TAG_RU[l.tag]}` : 'Тег SierraBay12';
        tag.value = l.tag;
        tag.classList.toggle('bad', !known);
        tag.addEventListener('change', () => { l.tag = tag.value; delete l.auto; clChanged(true); });
        const text = h('input', { type: 'text', value: l.text, placeholder: 'что изменилось' });
        text.addEventListener('input', () => {
          l.text = text.value.replace(/[\r\n]+/g, ' ');
          if (l.auto) { delete l.auto; const b = text.parentNode.querySelector('.ed-auto'); if (b) b.remove(); }
          clChanged();
        });
        list.append(h('div', { class: 'ed-line' }, tag, text,
          l.auto ? h('span', { class: 'ed-auto', text: 'авто', title: 'Подсказано по изменениям; уйдёт само, если изменения не станет. Правка делает строку вашей' }) : null,
          h('button', { type: 'button', class: 'ed-icon', title: 'Убрать строку', text: '✕', onclick: () => { c.lines.splice(i, 1); clChanged(true); } })));
      });
      cl$.append(h('div', { class: 'ed-field wide' }, h('span', { class: 'ed-label', text: 'Строки «тег — текст»' }), list,
        h('div', { class: 'ed-line' },
          h('button', { type: 'button', class: 'ed-link', text: '+ строка', onclick: () => { c.lines.push({ tag: 'maptweak', text: '' }); clChanged(true); const ins = cl$.querySelectorAll('.ed-cl-lines input'); if (ins.length) ins[ins.length - 1].focus(); } }),
          h('button', { type: 'button', class: 'ed-link', text: 'Подсказать по изменениям', title: 'Добавить черновые строки из списка изменений', onclick: suggest }))));
      const check = h('div', { class: 'ed-cl-check' });
      fillClCheck(check);
      cl$.append(check);
      cl$.append(h('div', { class: 'ed-h3', text: 'Как это будет в ПР' }), h('pre', { class: 'ed-cl-pre', text: clText() }));
      cl$.append(h('p', { class: 'ed-note', text: `Теги: ${tagsFrom}. Строки с текстом по умолчанию из tags.yml не считаются.` }));
    }
    // draft lines from the changes, in Russian as SierraBay12's changelog is; ones already there are skipped
    function suggest() {
      const d = diffNow();
      const LOOK = ['type', 'mult', 'capital', 'label', 'aff', 'affAbove', 'nolabel', 'dyson'];
      const out = [];
      for (const e of d) {
        const name = entryTitle(e), fs = e.fields.map(f => f.field);
        const src = `${e.name}|${e.key}|${e.op}`; // the change a line comes from
        const out0 = out.length;
        if (e.name === 'systems') {
          if (e.op === 'add') out.push(['rscadd', `Добавлена система ${name}.`]);
          else if (e.op === 'remove') out.push(['rscdel', `Удалена система ${name}.`]);
          else {
            const what = [];
            if (fs.includes('name') || fs.includes('ru')) what.push('новое название');
            if (fs.includes('desc')) what.push('обновлено описание');
            if (fs.includes('wiki')) what.push('ссылка на вики');
            if (fs.includes('worlds')) what.push('список заселённых миров');
            if (fs.includes('x') || fs.includes('y')) what.push('перемещена');
            if (fs.includes('faction')) what.push(`теперь ${facName(e.to.faction)}`);
            if (fs.some(f => LOOK.includes(f))) what.push('вид на карте');
            const tag = fs.some(f => ['x', 'y', 'faction'].concat(LOOK).includes(f)) ? 'maptweak' : 'tweak';
            out.push([tag, `Система ${name}: ${what.join(', ')}.`]);
          }
        } else if (e.name === 'gateways') {
          if (e.op === 'add') out.push(['maptweak', `Добавлен гейтвей ${name}${e.to.kind !== 'working' ? ` (${KIND_RU[e.to.kind]})` : ''}.`]);
          else if (e.op === 'remove') out.push(['maptweak', `Убран гейтвей ${name}.`]);
          else out.push(['maptweak', `Гейтвей ${name} теперь ${KIND_RU[e.to.kind]}.`]);
        } else if (e.name === 'stubs') {
          if (e.op === 'add') out.push(['maptweak', `Добавлен обрывающийся гейтвей из ${sysName(e.to.a)}.`]);
          else if (e.op === 'remove') out.push(['maptweak', `Убран обрывающийся гейтвей из ${sysName(e.from.a)}.`]);
          else out.push(['maptweak', `Изменён обрывающийся гейтвей из ${sysName(e.to.a)}.`]);
        } else if (e.name === 'factions' && e.op === 'order') {
          out.push(['tweak', 'Изменён порядок фракций в легенде.']);
        } else if (e.name === 'factions' && e.op === 'add') {
          // with its new territories: one line (theirs say nothing then)
          const ts = d.filter(x => x.name === 'territories' && x.op === 'add' && x.to.faction === e.key).map(x => x.to);
          const fn = e.to.full || name, tn = ts.filter(t => t.name && t.name !== fn && t.name !== e.to.name).map(t => `«${t.name}»`);
          out.push(['rscadd', !ts.length ? `Добавлена фракция ${fn}.` : `Добавлена фракция «${fn}» и ${ts.length > 1 ? 'её территории' : 'её территория'}${tn.length ? ' ' + tn.join(', ') : ''}.`]);
        } else if (e.name === 'factions' && e.op === 'remove') {
          out.push(['rscdel', `Удалена фракция ${e.from.full || name}.`]);
        } else if (e.name === 'factions') {
          const what = [];
          if (fs.includes('name') || fs.includes('full')) what.push('название');
          if (fs.includes('color')) what.push('цвет');
          if (fs.includes('desc')) what.push('описание');
          if (fs.includes('wiki')) what.push('ссылка на вики');
          out.push(['tweak', `Фракция ${name}: обновлены ${what.join(', ')}.`]);
        } else if (e.name === 'territories' && e.op === 'add') {
          if (!d.some(x => x.name === 'factions' && x.op === 'add' && x.key === e.to.faction)) out.push(['maptweak', `Добавлена территория ${name} (${facName(e.to.faction)}).`]);
        } else if (e.name === 'territories' && e.op === 'remove') {
          out.push(['maptweak', `Убрана территория ${name}.`]);
        } else if (e.name === 'territories') {
          const f = k => e.fields.find(x => x.field === k);
          // the border: holes only added or removed (the outline and the other holes as they were) read as such
          const ph = f('points'), hh = f('holes');
          if (ph || hh) {
            const a = (e.from.holes || []).map(r => JSON.stringify(r)), b = (e.to.holes || []).map(r => JSON.stringify(r));
            const added = b.filter(x => !a.includes(x)).length, gone = a.filter(x => !b.includes(x)).length;
            const onlyHoles = !ph && (added === 0 || gone === 0) && Math.abs(b.length - a.length) === added + gone;
            // a double line made or split: said by the follower; the master's labels alone change nothing on the map
            const c = ph ? MD.ringChanges(e.from.points, e.to.points) : null;
            const fr = c && (c.followed.length || c.parted.length);
            const onlyLabels = c && !hh && !fr && !c.moved && !c.added && !c.removed && !c.frontiers;
            const text = fr ? [c.followed.length ? `Граница «${name}» теперь повторяет границу ${namesRu(c.followed)}.` : '', c.parted.length ? `Граница «${name}» отделена от ${namesRu(c.parted)}.` : ''].filter(Boolean).join(' ')
              : onlyHoles && added ? `Территория ${name}: ${added > 1 ? 'добавлены вырезы' : 'добавлен вырез'}.` : onlyHoles && gone ? `Территория ${name}: ${gone > 1 ? 'убраны вырезы' : 'убран вырез'}.` : `Изменена граница территории ${name}.`;
            if (!onlyLabels) out.push(['maptweak', text, src + '|border']);
          }
          if (f('dashed')) out.push(['maptweak', `Граница территории ${name} теперь ${e.to.dashed ? 'пунктирная' : 'сплошная'}.`, src + '|dashed']);
          if (f('faction')) out.push(['maptweak', `Территория ${name} теперь принадлежит фракции ${facName(e.to.faction)}.`, src + '|faction']);
          const rest = fs.filter(x => !['points', 'holes', 'dashed', 'faction'].includes(x));
          if (rest.length) out.push(['tweak', `Территория ${name}: обновлены ${rest.map(x => labelOf('territories', x).toLowerCase()).join(', ')}.`, src + '|text']);
        }
        for (let k = out0; k < out.length; k++) if (!out[k][2]) out[k][2] = src;
      }
      // Reconcile with what is there: suggested lines nobody touched that no change matches any more go, the author's
      // own and edited lines stay, new changes get a line unless one with that text is there already
      // (a line keeps `src`, the change it was suggested for, also once edited: that change then has its line)
      const want = new Set(out.map(([tag, text, src]) => src + '|' + tag + '|' + text));
      const before = S.changelog.lines.length;
      S.changelog.lines = S.changelog.lines.filter(l => !l.auto || want.has(l.src + '|' + l.tag + '|' + l.text));
      const dropped = before - S.changelog.lines.length;
      const have = new Set(S.changelog.lines.map(l => l.text.trim())), covered = new Set(S.changelog.lines.map(l => l.src).filter(Boolean));
      let n = 0;
      for (const [tag, text, src] of out) {
        if (have.has(text) || covered.has(src)) continue;
        S.changelog.lines.push({ tag, text, auto: true, src });
        have.add(text); covered.add(src); n++;
      }
      clChanged(true);
      const msg = [n ? `добавлено строк: ${n}` : '', dropped ? `убрано устаревших: ${dropped}` : ''].filter(Boolean).join(', ');
      toast(msg ? msg[0].toUpperCase() + msg.slice(1) + (n ? '. Поправьте их своими словами.' : '.') : d.length ? 'Строки уже соответствуют изменениям' : 'Изменений пока нет');
    }

    // ---------- GitHub Issues ----------
    // Closing a dialog cancels the corresponding action, including a pending network request's result.
    const issueDialog = h('dialog', { class: 'ed-submission', 'aria-labelledby': 'ed-issue-title' });
    document.body.append(issueDialog);
    const issueButton = (text, onclick, primary = false) => h('button', { type: 'button', text, onclick, class: 'ed-btn' + (primary ? ' primary' : '') });
    const note = (text, warn = false) => h('p', { class: 'ed-note' + (warn ? ' warn' : ''), text });
    function showIssue(title, ...content) {
      const box = h('div', {}, h('div', { class: 'ed-head' },
        h('div', { class: 'ed-title', id: 'ed-issue-title', text: title }),
        h('button', { type: 'button', class: 'ed-icon', 'aria-label': 'Закрыть', text: '✕', onclick: () => issueDialog.close() })), ...content);
      issueDialog.replaceChildren(box);
      if (!issueDialog.open) issueDialog.showModal();
      issueDialog.scrollTop = 0;
      return () => issueDialog.open && issueDialog.firstChild === box;
    }
    function failure(e) {
      showIssue('Заявка не готова', note(e.ru || e.message, true),
        h('div', { class: 'ed-row' }, issueButton('Экспорт', exportFile),
          issueButton('Вернуться в редактор', () => issueDialog.close(), true)));
    }
    function switchDraft(d) {
      loadDraft(d);
      const url = new URL(location.href);
      if (S.pair) url.searchParams.set('issue', S.pair.issue);
      else url.searchParams.delete('issue');
      try { history.replaceState(null, '', url.href); } catch { /* file:// */ }
      issueDialog.close();
      setTool('select');
      S.tab = 'changes';
      changed({ rerender: true });
      runChecks();
      saveNow();
      if (clOpen) renderChangelog();
    }
    function restoreDraft(key = DRAFT_KEY) {
      try {
        if (!saveNow()) throw new Error('Сначала экспортируйте текущий черновик. Браузер не смог его сохранить.');
        const raw = localStorage.getItem(key);
        const draft = raw ? JSON.parse(raw) : { data: filesOf(site), changelog: { author: localStorage.getItem(AUTHOR_KEY) || '' } };
        if (draftKey(draft.pair) !== key) throw new Error('Черновик этой заявки не найден.');
        switchDraft(draft);
      } catch (e) { failure(e); }
    }
    const mainDraft = () => restoreDraft();
    function continueDraft(input) {
      if (input) return openPair(input);
      const field = h('input', { type: 'text', 'aria-label': 'Номер или ссылка на Issue или ПР', placeholder: 'Например, 42 или https://github.com/…', required: true });
      // Local copies remain accessible offline or after a PR is closed. An update always checks the live pair.
      const local = [];
      try {
        for (const key of Object.keys(localStorage)) {
          if (!key.startsWith(DRAFT_KEY) || key === draftKey(S.pair)) continue;
          const m = /^-issue-(\d+)-pr-(\d+)$/.exec(key.slice(DRAFT_KEY.length));
          if (m) local.push(issueButton('Issue #' + m[1] + ' · ПР #' + m[2], () => restoreDraft(key)));
        }
      } catch { /* storage disabled */ }
      showIssue('Продолжить правки', note('Введите номер или ссылку на Issue или ПР карты. У каждой заявки свой черновик.'),
        h('form', { class: 'ed-row', onsubmit: e => { e.preventDefault(); openPair(field.value); } },
          field, h('button', { class: 'ed-btn primary', type: 'submit', text: 'Загрузить' })),
        local.length > 0 && note('Сохранённые в браузере черновики без загрузки с GitHub'),
        h('div', { class: 'ed-row' }, ...local, S.pair && issueButton('Вернуться к основному черновику', mainDraft)));
      field.focus();
    }
    async function openPair(input) {
      const active = showIssue('Продолжить правки', note('Загружаем версию ПР и его исходную карту…'));
      try {
        const info = await GH.load(input, schema);
        if (!active()) return;
        if (!saveNow() && (S.pair || dirty() || S.changelog.lines.length || S.changelog.title)) {
          throw new Error('Не удалось сохранить текущий черновик. Сначала экспортируйте его.');
        }
        const { pair, base, col, changelog, baseSha, login } = info;
        const remote = { pair, base: filesOf(base), data: filesOf(col), baseSha, changelog };
        let raw;
        try { raw = localStorage.getItem(draftKey(pair)); } catch { /* no saved draft */ }
        const local = raw && JSON.parse(raw);
        if (local && draftKey(local.pair) !== draftKey(pair)) throw new Error('Неверная связь черновика и ПР.');
        const open = d => {
          try { switchDraft(d); toast('Заявка #' + pair.issue + ' · ' + login + ' · ПР #' + pair.pr); } catch (e) { failure(e); }
        };
        if (!local || (local.pair.head === pair.head && JSON.stringify(local.data) === JSON.stringify(remote.data) &&
            JSON.stringify(local.changelog) === JSON.stringify(changelog))) return open(remote);
        showIssue('Заявка #' + pair.issue + ' · ПР #' + pair.pr,
          note('Есть сохранённый черновик этой заявки. Загрузка версии из GitHub заменит его.'),
          local.pair.head !== pair.head && note('Ветка ПР обновилась. Старый черновик можно экспортировать' + (canSubmit ? ' или отправить отдельно.' : '.'), true),
          h('div', { class: 'ed-row' }, issueButton('Открыть черновик', () => open(local), true),
            issueButton('Заменить версией ПР', () => open(remote))));
      } catch (e) { if (active()) failure(e); }
    }
    function checkDraft() {
      runChecks();
      const cl = clIssues();
      if (cl.length) setChangelog(true);
      if (issues.errors.length) { S.tab = 'checks'; renderTabs(); renderTab(true); }
      if (!issues.errors.length && !cl.length) return true;
      issueDialog.close();
      toast('Перед отправкой исправьте ошибки ' + [issues.errors.length && 'в проверках', cl.length && 'в чейнджлоге'].filter(Boolean).join(' и '));
      return false;
    }
    async function submitDraft(pair) {
      if (!canSubmit) return toast('Заявки временно не принимаются. Черновик можно сохранить в файл: «Экспорт».');
      if (!checkDraft()) return;
      if (!dirty()) return toast('В черновике нет изменений карты');
      saveNow();
      const active = showIssue('Проверка заявки', note('Сверяем правки с актуальной картой и проверяем ссылки…'));
      try {
        const current = await GH.latest(schema);
        if (!active()) return;
        if (pair) {
          const remote = await GH.resolve(pair.issue);
          if (!active()) return;
          if (remote.pair.head !== pair.head || remote.pair.pr !== pair.pr) {
            return showIssue('ПР обновился', note('Сохраните правки файлом и откройте последнюю версию заявки. Старый черновик можно отправить отдельно.', true),
              h('div', { class: 'ed-row' }, issueButton('Экспорт', exportFile), issueButton('Продолжить правки', () => openPair(pair.issue), true)));
          }
        }
        // The checks may already be fetching links. Wait for those before consuming the current state.
        if (WK.busy) await WK.pending;
        if (!active()) return;
        if (WK.queue.size && !WK.down) await wikiFlush();
        if (!active() || !checkDraft()) return;
        const merged = SUB.merge(S.base, S.col, current.col, schema);
        if (merged.conflicts.length) resolveConflicts(current, pair, merged.conflicts);
        else prepareIssue(current, pair, merged.col);
      } catch (e) { if (active()) failure(e); }
    }
    function resolveConflicts(current, pair, conflicts) {
      const choices = {};
      const apply = issueButton('Применить выбор', () => {
        try {
          const merged = SUB.merge(S.base, S.col, current.col, schema, choices);
          prepareIssue(current, pair, merged.col);
        } catch (e) { failure(e); }
      }, true);
      apply.disabled = true;
      const labels = { order: 'Порядок фракций', object: 'Объект', position: 'Положение' };
      const list = conflicts.map(({ name, key, field, ours, theirs, base }, i) => {
        const label = labels[field] || fieldRu(name, field);
        const value = v => {
          if (v === undefined) return 'удалено';
          if (['object', 'points', 'holes'].includes(field)) return JSON.stringify(v);
          // A difference near the end of a long description must remain visible when choosing a side.
          if (typeof v === 'string' && v.length > 120) return v;
          return valueRu(name, field, v);
        };
        const option = (side, text, v) => h('label', {}, h('input', { type: 'radio', name: 'conflict-' + i, onchange: () => {
          choices[i] = side;
          apply.disabled = Object.keys(choices).length !== conflicts.length;
        } }), h('span', { text: text + ' · ' + value(v) }));
        return h('fieldset', {}, h('legend', { text: [COLL_RU[name], key, label].filter(Boolean).join(' · ') }),
          note('Было · ' + value(base)), option('ours', 'Черновик', ours), option('theirs', 'Карта', theirs));
      });
      showIssue('Конфликты с картой · ' + conflicts.length, note('Выберите версию каждого поля. Можно закрыть окно, изменить черновик и повторить отправку.'),
        ...list, apply);
    }
    function prepareIssue(current, pair, col) {
      const errors = MD.validate(col, schema).errors;
      if (errors.length) {
        // Cross-object constraints can fail even without shared fields. Keep the original draft editable.
        showIssue('Правки несовместимы с актуальной картой', note('Измените черновик и повторите отправку.'),
          ...errors.map(e => note(MD.format(e, 'ru'), true)));
        return;
      }
      const form = GH.form(current.col, col, current.sha, S.changelog, schema, pair, TAGS);
      const rebased = MD.diff(S.base, current.col, schema).length > 0;
      if (rebased) {
        switchDraft({ base: filesOf(current.col), data: filesOf(col), baseSha: current.sha, pair: S.pair, changelog: S.changelog });
        if (!checkDraft()) return;
      } else {
        S.baseSha = current.sha;
        saveNow();
      }
      const body = h('textarea', { readOnly: true, spellcheck: false, 'aria-label': 'Текст заявки', text: form.body });
      const feedback = h('div', { class: 'ed-note', role: 'status' });
      const copy = issueButton('Скопировать', async () => {
        try {
          await navigator.clipboard.writeText(form.body);
          feedback.textContent = 'Текст скопирован.';
        } catch {
          body.focus();
          body.select();
          feedback.textContent = 'Скопируйте выделенный текст вручную (Ctrl+C или ⌘C).';
        }
      });
      const link = h('a', { class: 'ed-btn primary', href: form.url, target: '_blank', rel: 'noopener noreferrer',
        text: pair ? 'Открыть Issue #' + pair.issue : 'Создать Issue на GitHub' });
      const instructions = pair ? 'Скопируйте текст и откройте исходную Issue. Нажмите Edit, замените текст заявки и сохраните. Обновить её может автор или владелец репозитория.'
        : form.copy ? 'Текст слишком длинный для ссылки. Скопируйте его, откройте GitHub и замените шаблон в описании Issue.'
        : 'Откройте заполненную форму GitHub и подтвердите создание Issue. Если текст не подставился, скопируйте его отсюда.';
      showIssue(pair ? 'Обновить заявку #' + pair.issue : 'Новая заявка',
        rebased && note('Черновик объединён с актуальной картой. Проверьте результат перед отправкой.', true),
        note(instructions), h('div', { text: form.title }), body, feedback,
        h('div', { class: 'ed-row' }, copy, link), note('Черновик останется в редакторе.'));
    }

    // ---------- files ----------
    function exportFile() {
      saveNow();
      const d = draftObject();
      const blob = new Blob([JSON.stringify(d, null, 1) + '\n'], { type: 'application/json' });
      const a = h('a', { href: URL.createObjectURL(blob), download: `galaxy-map-draft-${d.savedAt.slice(0, 16).replace(/[:T]/g, '-')}.json` });
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      const n = issues.errors.length;
      toast(`Черновик выгружен${n ? `. В нём ошибок: ${n} — такие правки не примут` : ''}. Владелец карты проверяет его: node tools/check.js --draft <файл>`);
    }
    async function importFile(file) {
      let d;
      try { d = JSON.parse(await file.text()); } catch (e) { toast('Это не JSON: ' + e.message); return; }
      if (!d || d.format !== 'sierra-galaxy-map-draft' || !d.data) { toast('Это не черновик редактора карты'); return; }
      if (d.pair && !GH.validPair(d.pair)) return toast('В файле неверная ссылка на ПР');
      const switching = draftKey(d.pair) !== draftKey(S.pair);
      if (switching && !saveNow()) return toast('Не удалось сохранить текущий черновик');
      if ((switching || dirty() || S.changelog.lines.length || S.changelog.title) &&
          !confirm('Заменить черновик ' + (d.pair ? 'заявки #' + d.pair.issue : 'основной карты') + ' загруженным файлом? Можно сначала сделать «Экспорт».')) return;
      try { switchDraft(d); } catch (e) { toast('Черновик не прочитан: ' + e.message); return; }
      toast(`Черновик загружен: изменений ${diffNow().length}${S.baseStale ? '. Он начат с другой версии данных, чем на сайте сейчас' : ''}`);
    }
    function resetAll() {
      if (!dirty()) { toast('Изменений нет'); return; }
      if (!confirm('Отменить все изменения черновика? Это можно вернуть кнопкой «↷»/Ctrl+Y, пока страница открыта.')) return;
      commit(S.base, { sel: null, rerender: true });
      // suggested lines nobody edited go with the changes; the author's own stay
      const n = S.changelog.lines.length;
      S.changelog.lines = S.changelog.lines.filter(l => !l.auto);
      if (n !== S.changelog.lines.length) { clChanged(clOpen); toast(`Изменения сброшены; подсказанные строки чейнджлога убраны (${n - S.changelog.lines.length}), ваши остались`); }
    }
    function exit() {
      saveNow();
      const q = location.search.slice(1).split('&').filter(s => s && !['edit', 'issue'].includes(s.split('=')[0]));
      location.href = location.pathname + (q.length ? '?' + q.join('&') : '') + location.hash;
    }

    // ---------- toasts ----------
    const toasts = h('div', { class: 'ed-toasts', 'aria-live': 'polite' });
    app.appendChild(toasts);
    function toast(text) {
      const t = h('div', { class: 'ed-toast', text });
      toasts.appendChild(t);
      setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, 4200);
    }

    // ---------- start ----------
    shell.setEditing(true, (kind, id) => { if (kind === 'system') select({ kind: 'system', id }, { fly: true }); });
    setTool('select');
    pushMap();
    runChecks();
    renderTab();
    updateBar();
    setSaved(true);
    if (dirty()) toast(`Загружен черновик из браузера: изменений ${diffNow().length}`);
    const linked = new URLSearchParams(location.search).get('issue');
    if (linked) continueDraft(linked);
    window.MapEditor.debug = { S, hist, select, vs: () => VS, flash: () => FL, drawing: () => DT, showChange, issues: () => issues, commit, undo, redo, diff: diffNow, draft: draftObject, WK };
  }

  window.MapEditor = { start };
})();
