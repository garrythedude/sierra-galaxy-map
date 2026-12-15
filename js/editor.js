/* Galactic map of SierraBay12 — the map editor (stage 2): systems, gateways, factions and the cards' texts, on the
   site's own WebGL map. Loaded by js/site-shell.js only when the «Редактор» button is used or the address has
   ?edit; needs js/geometry.js and js/data.js (MapGeometry, MapData) and the shell (window.MapShell).

   What it keeps: the version the draft started from (`base`) and the edited one (`col`), both as the collections of
   data/*.json (MapData.fromFiles). Every edit makes a new `col` with only the changed objects replaced, so undo and
   redo keep whole versions cheaply, and MapData.diff(base, col) gives the changes per object and field: the panel
   «что изменено» now, the change set of a submission later (stage 4). The draft (both versions and the changelog)
   is saved in localStorage and exported as a file; its data is always written as MapData.toFiles() writes it.

   The map: every change goes to the map through MapShell.setData(MapData.assemble(col)); a dragged system moves
   through the core's cheap path (moveSystem) and is written once it is let go. What the core does not draw (the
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

  let started = false;
  // A page and an editor from different versions of the site must not work together (a browser can keep an old page
  // in its cache while the server has the new editor): start() refuses with an error marked `stale`, and the shell
  // asks to reload the page
  const stale = msg => Object.assign(new Error('the page and the editor are from different versions: ' + msg), { stale: true });
  // what this editor needs from the page; a page without it is older
  const NEEDS = {
    MapData: ['load', 'fromFiles', 'toFiles', 'validate', 'assemble', 'diff', 'keyOf', 'upgrade', 'markerKind', 'wikiPages', 'normalizeWiki'],
    MapShell: ['setData', 'setEditing', 'renderCard', 'source', 'data'],
    map: ['setData', 'moveSystem', 'setPress', 'toMap', 'screenOf', 'hitAt'],
  };
  function checkVersion(shell) {
    // the built page and the editor carry the build's id (tools/build.js); the page in the repository carries none
    const want = window.MAP_EDITOR && window.MAP_EDITOR.build, have = window.MAP_EDITOR_BUILD;
    if ((want || have) && want !== have) throw stale(`page build ${want || '(none)'}, editor build ${have || '(none)'}`);
    const objs = { MapData: window.MapData, MapShell: shell, map: shell && shell.map };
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

    // ---------- state ----------
    const S = {
      base: site, col: site, sel: null, tool: 'select', gwKind: 'working', tab: 'object',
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

    // ---------- the draft ----------
    function loadDraft(d) {
      const base = d.base ? MD.upgrade(MD.fromFiles(d.base, schema)) : site;
      const col = MD.upgrade(MD.fromFiles(d.data, schema));
      for (const n of MD.COLLECTIONS) if (!Array.isArray(col[n]) || !Array.isArray(base[n])) throw new Error('в черновике нет ' + n);
      S.base = canon(base);
      S.col = canon(col);
      S.baseStale = JSON.stringify(filesOf(S.base)) !== siteKey;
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
        format: 'sierra-galaxy-map-draft', version: 1, savedAt: new Date().toISOString(),
        base: filesOf(S.base), data: filesOf(S.col), changelog: clone(S.changelog),
      };
    }
    let saveTimer = 0;
    function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 600); }
    function saveNow() {
      clearTimeout(saveTimer);
      saveTimer = 0;
      try {
        if (!dirty() && !S.changelog.lines.length && !S.changelog.title) localStorage.removeItem(DRAFT_KEY);
        else localStorage.setItem(DRAFT_KEY, JSON.stringify(draftObject()));
        setSaved(true);
      } catch (e) {
        setSaved(false, e.message);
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
      S.col = st.col; S.sel = st.sel;
      changed({ rerender: true });
    }
    function redo() {
      const st = hist.redo.pop();
      if (!st) return toast('Нечего повторять');
      hist.undo.push({ col: S.col, sel: S.sel });
      hist.merge = null;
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
      if (S.sel && !selObj()) S.sel = null;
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
    async function wikiFlush() {
      if (WK.busy) { WK.timer = setTimeout(wikiFlush, 300); return; }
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
        if (st.kind === 'missing') errors.push(Object.assign(w, { msg: `the wiki has no article "${l.title}"`, ru: `${l.world !== undefined ? 'мир «' + l.field.slice(8) + '»: ' : ''}статьи «${l.title}» на вики нет` }));
        else if (st.kind === 'redirect') errors.push(Object.assign(w, { msg: `"${l.title}" is a redirect to "${st.to}"`, ru: `${l.world !== undefined ? 'мир «' + l.field.slice(8) + '»: ' : ''}«${l.title}» — перенаправление, настоящее название «${st.to}»`,
          fix: { name: l.name, id: l.id, world: l.world, to: st.to } }));
        else if (st.kind === 'pending' || st.kind === 'down') pending++;
      }
      if (WK.down) warnings.push({ file: '', id: '', field: '', msg: 'the wiki is unreachable', ru: `вики недоступна (${WK.down}): ссылки не проверены (${pending})` });
      return { errors, warnings };
    }
    // a link typed or pasted in this draft that turns out to be a redirect is replaced by the real title; links the
    // draft started with are left alone (the checks report them)
    function applyRedirects() {
      const B = baseIx();
      const subs = [];
      const fixLink = (v, was) => {
        if (!v || v === was) return v;
        const st = wikiState(v);
        if (st && st.kind === 'redirect') { subs.push([v, st.to]); return st.to; }
        return v;
      };
      let col = S.col;
      for (const name of ['systems', 'factions', 'territories']) {
        const arr = col[name].map(o => {
          const b = B[name].get(o.id);
          let n = o;
          if (o.wiki) { const v = fixLink(o.wiki, b && b.wiki); if (v !== o.wiki) n = patch(n, { wiki: v }); }
          if (Array.isArray(o.worlds)) {
            const ws = o.worlds.map(w => {
              const bw = b && Array.isArray(b.worlds) ? b.worlds.find(x => x.name === w.name) : null;
              const v = w.wiki ? fixLink(w.wiki, bw && bw.wiki) : w.wiki;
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
      S.sel = sel;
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
    // to a map point and zoom, the point landing in the middle of what the dock leaves of the window
    function flyCenter(x, y, kk, done) {
      const r = dock.getBoundingClientRect(), free = Math.max(0, innerWidth - r.left);
      map.flyTo(x + free / 2 / kk, y, kk, 600, done);
    }
    // To a box of the map [x0, y0, x1, y1] (map units), framed in what the dock leaves of the window with `pad` px
    // around it: the zoom stays when the box fits at it, else it zooms out just enough
    function flyFrame(b, done, pad = 80) {
      const freeW = dock.getBoundingClientRect().left, freeH = innerHeight;
      const bw = Math.max(b[2] - b[0], 1e-6), bh = Math.max(b[3] - b[1], 1e-6);
      const fit = Math.min((freeW - 2 * pad) / bw, (freeH - 2 * pad) / bh);
      const kk = Math.max(map.fitK() * 0.8, Math.min(map.view().k, fit, 12));
      flyCenter((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, kk, done);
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
    }
    // a new faction goes before «independent» when that is last (it closes the legend); its full name and
    // description start empty, so the checks point at them
    function addFaction() {
      const name = 'Новая фракция', id = facId(name);
      const f = { id, name, full: '', color: '#a0a8b8', desc: '' };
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

    function deleteSel() {
      const s = S.sel, o = selObj();
      if (!o) return;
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
      if (e.op === 'add') arr = arr.filter(o => MD.keyOf(e.name, o) !== e.key);
      else if (e.op === 'remove') arr = arr.concat([e.from]);
      else arr = arr.map(o => (MD.keyOf(e.name, o) === e.key ? e.from : o));
      let col = Object.assign({}, S.col, { [e.name]: arr });
      if (e.name === 'systems' && e.op === 'add') {
        col.gateways = col.gateways.filter(g => g.a !== e.key && g.b !== e.key);
        col.stubs = col.stubs.filter(g => g.a !== e.key);
      }
      if (e.name === 'factions' && e.op === 'add') { // its systems and territories become independent
        col.systems = col.systems.map(x => (x.faction === e.key ? patch(x, { faction: 'independent' }) : x));
        col.territories = col.territories.map(x => (x.faction === e.key ? patch(x, { faction: 'independent' }) : x));
      }
      commit(col, { rerender: true });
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
    function factionChips(current, onPick, keyPrefix = 'fac.') {
      return S.col.factions.map(f => h('button', { type: 'button', class: 'ed-opt ed-facchip', 'data-key': keyPrefix + f.id, 'aria-pressed': String(f.id === current),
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
    const facPick = h('div', { class: 'ed-facpick', hidden: true, role: 'dialog', 'aria-label': 'Фракция системы' });
    function openFacPicker(anchor) {
      const o = selObj();
      if (!o || S.sel.kind !== 'system') return;
      facPick.textContent = '';
      facPick.append(h('div', { class: 'ed-look-h', text: 'Фракция системы' }),
        h('div', { class: 'ed-look-row facs' }, factionChips(o.faction, id => { closeFacPicker(); applyLook(o.id, { faction: id }); }, 'pick.')));
      facPick.hidden = false;
      const r = anchor.getBoundingClientRect(), w = facPick.offsetWidth, hh = facPick.offsetHeight;
      const x = Math.max(8, Math.min(innerWidth - w - 8, r.left)), y = r.bottom + hh + 6 > innerHeight ? Math.max(8, r.top - hh - 6) : r.bottom + 6;
      facPick.style.translate = `${Math.round(x)}px ${Math.round(y)}px`;
      const cur = facPick.querySelector('[aria-pressed="true"]') || facPick.querySelector('button');
      if (cur) cur.focus({ preventScroll: true });
    }
    function closeFacPicker() { facPick.hidden = true; }
    addEventListener('pointerdown', e => { if (!facPick.hidden && !facPick.contains(e.target)) closeFacPicker(); }, true);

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
    app.append(quickBtn, quick, facPick);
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
        }
        if (M.ghost) {
          const g = Math.max(0, 1 - (performance.now() - FL.at) / GHOST_MS), gc = `rgba(255,175,180,${(0.6 * g).toFixed(3)})`;
          for (const [p0, p1, gone] of M.segs) if (gone) line(sp(p0[0], p0[1]), sp(p1[0], p1[1]), gc, 1.2, [4, 4]);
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
    map.on('view', () => { drawSoon(); placeHint(); placeAsk(); placeQuick(); });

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
    function placeHint() {
      if (hint.hidden || !hintAt) return;
      const w = hint.offsetWidth, hh = hint.offsetHeight;
      let x = hintAt.x + 16, y = hintAt.y + 18;
      if (x + w > innerWidth - 8) x = hintAt.x - w - 16;
      if (y + hh > innerHeight - 8) y = hintAt.y - hh - 12;
      hint.style.translate = `${Math.round(x)}px ${Math.round(y)}px`;
    }

    // a question with buttons next to a point on the map (not modal; the next edit or Esc closes it)
    const ask = h('div', { class: 'ed-ask', hidden: true, role: 'dialog' });
    app.appendChild(ask);
    let askAt = null;
    function showAsk(text, buttons, at) {
      ask.textContent = '';
      ask.append(h('p', { text }), h('div', { class: 'ed-ask-b' }, buttons.map(([t, fn, cls]) => h('button', { type: 'button', class: cls || '', text: t, onclick: () => { closeAsk(); fn(); } }))));
      ask.hidden = false;
      askAt = at;
      placeAsk();
      const b = ask.querySelector('button');
      if (b) b.focus({ preventScroll: true });
    }
    function closeAsk() { ask.hidden = true; askAt = null; }
    function placeAsk() {
      if (ask.hidden || !askAt) return;
      const q = askAt();
      if (!q) return closeAsk();
      const w = ask.offsetWidth, hh = ask.offsetHeight;
      let x = q.x + 18, y = q.y - hh / 2;
      if (x + w > innerWidth - 8) x = q.x - w - 18;
      y = Math.max(8, Math.min(innerHeight - hh - 8, y));
      ask.style.translate = `${Math.round(x)}px ${Math.round(y)}px`;
    }

    // ---------- input on the map ----------
    // the pointer as last seen over the map (client px) and Alt (soft magnets off)
    const P = { x: 0, y: 0, in: false, alt: false, shift: false };
    // a system drag: { id, pointerId, dx, dy (grab offset, map units), x, y (where it is now), x0, y0, moved, block,
    // ignore: neighbours it already was too close to, home0: its territory before }
    let DR = null;
    // a stub's far end being dragged: { key, pointerId, to }
    let SD = null;
    // the gateway tool: the chain's last system, the magnet's target, the pointer, flags for the hint
    const GT = { from: null, target: null, pt: null, exists: false, shift: false, through: [] };
    // the system tool: the point a click would take and whether it is free
    const AT = { p: null, ok: false };
    let suppressClick = 0;
    let hoverGw = null;

    const toMapPt = (cx, cy) => map.toMap(cx, cy);
    function setTool(t) {
      S.tool = t;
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
      // the select tool: gateways light up under the pointer
      if (!DR && !SD) {
        const hit = map.hitAt(cx, cy);
        const g = hit.kind === 'system' ? null : gatewayAt(cx, cy);
        if ((g && g.obj) !== (hoverGw && hoverGw.obj)) { hoverGw = g; drawSoon(); }
        view$.classList.toggle('ed-over-gw', !!g);
        showHint(null);
      }
    }

    view$.addEventListener('pointermove', e => {
      P.x = e.clientX; P.y = e.clientY; P.in = true; P.alt = e.altKey; P.shift = e.shiftKey;
      if (DR || SD) return;
      pointerHint();
    });
    view$.addEventListener('pointerleave', () => {
      P.in = false;
      if (!DR && !SD) { showHint(null); GT.pt = null; GT.target = null; AT.p = null; hoverGw = null; drawSoon(); setLit(); }
    });
    addEventListener('keydown', e => { if (e.key === 'Alt' || e.key === 'Shift') { P.alt = e.altKey; P.shift = e.shiftKey; if (P.in && !DR && !SD) pointerHint(); if (e.key === 'Alt') e.preventDefault(); } });
    addEventListener('keyup', e => { if (e.key === 'Alt' || e.key === 'Shift') { P.alt = e.altKey; P.shift = e.shiftKey; if (P.in && !DR && !SD) pointerHint(); } });

    map.on('hover', e => {
      hovered = e.kind === 'system' && !DR ? e.id : null;
      setLit();
    });

    // a press on the map: a system starts a drag (select tool); the selected stub's far end too; the rest pans
    map.setPress(e => {
      if (S.tool !== 'select') return false;
      closeAsk();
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

    // clicks: the core tells them (not the one a pan ends with); ours after a drag are dropped
    map.on('click', e => {
      if (performance.now() - suppressClick < 400) return;
      if (e.detail > 1) return;
      closeAsk();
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
      if (S.tool !== 'select' || DR || SD) return;
      const hit = map.hitAt(e.clientX, e.clientY);
      if (hit.kind !== 'system') return;
      e.preventDefault();
      if (!(S.sel && S.sel.kind === 'system' && S.sel.id === hit.id)) select({ kind: 'system', id: hit.id });
      openQuick();
    });

    // keys: tools, undo, delete, Esc
    addEventListener('keydown', e => {
      if (e.defaultPrevented || typeof e.key !== 'string') return;
      const typing = e.target.closest && e.target.closest('input, textarea, select, [contenteditable]');
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase(), code = e.code;
      if (mod && !e.altKey && (code === 'KeyZ' || key === 'z' || key === 'я')) {
        if (typing && typing.type === 'file') return;
        e.preventDefault();
        if (typing) typing.dispatchEvent(new Event('change')); // the field's last value first
        if (e.shiftKey) redo(); else undo();
        return;
      }
      if (mod && !e.altKey && (code === 'KeyY' || key === 'y' || key === 'н')) { e.preventDefault(); redo(); return; }
      if (mod && !e.altKey && (code === 'KeyS' || key === 's')) { e.preventDefault(); saveNow(); toast('Черновик сохранён в браузере'); return; }
      if (e.key === 'Escape') {
        if (!ask.hidden) { closeAsk(); return; }
        if (!facPick.hidden) { closeFacPicker(); return; }
        if (quickOpen) { closeQuick(); return; }
        if (typing) { typing.blur(); return; }
        if (DR) return;
        if (S.tool === 'gateway' && GT.from) { GT.from = null; pointerHint(); setLit(); return; }
        if (S.tool !== 'select') { setTool('select'); return; }
        if (S.sel) select(null, { tab: false });
        return;
      }
      if (typing || mod || e.altKey) return;
      if (code === 'KeyG' || key === 'g' || key === 'п') { setTool(S.tool === 'gateway' ? 'select' : 'gateway'); e.preventDefault(); }
      else if (code === 'KeyV' || key === 'v' || key === 'м') { setTool('select'); e.preventDefault(); }
      else if (code === 'KeyN' || key === 'n' || key === 'т') { setTool(S.tool === 'system' ? 'select' : 'system'); e.preventDefault(); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && S.sel && S.sel.kind !== 'faction' && S.sel.kind !== 'territory') { e.preventDefault(); deleteSel(); }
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
      const st = nErr ? `Ошибок: ${nErr}` : 'Ошибок нет';
      status.append(
        h('div', { class: 'ed-st-line' },
          h('button', { type: 'button', class: 'ed-link' + (nErr ? ' bad' : ' ok'), text: st + (issues.warnings.length ? ` · предупреждений: ${issues.warnings.length}` : ''), onclick: () => { S.tab = 'checks'; renderTabs(); renderTab(); } }),
          savedEl),
        h('div', { class: 'ed-st-line' },
          h('button', { type: 'button', class: 'ed-link' + (cl.length ? ' bad' : ' ok'), text: cl.length ? `Чейнджлог: ${cl[0]}` : 'Чейнджлог заполнен', onclick: () => setChangelog(true) }),
          h('button', { type: 'button', class: 'ed-btn primary', text: 'Отправить', disabled: true, title: 'Отправка правок заявкой появится на следующем этапе' })),
        // why it is off, in plain sight: until submission exists (stage 4) the draft goes to the map's owner as a file
        h('div', { class: 'ed-st-note' }, 'Отправка заявкой будет позже. Пока: ',
          h('button', { type: 'button', class: 'ed-link', text: 'Экспорт', onclick: exportFile }), ' — и файл владельцу карты.'));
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
      const pv = panel.querySelector('.ed-preview');
      if (pv) fillPreview(pv);
      const o = selObj(), t = panel.querySelector('.ed-title');
      if (o && t && S.sel.kind !== 'gateway' && S.sel.kind !== 'stub') t.textContent = o.name;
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
    // a wiki field: a full address or an article's title; stored as the title; its state under it
    function wikiInput(key, { get, set }) {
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
      st._el = el;
      // «Заменить на …»: the real title, one step of undo
      st._fix = to => { hist.merge = null; set(to, key); hist.merge = null; refreshInputs(true); updateWikiUI(); };
      return { el, count, st };
    }
    function updateWikiUI() {
      for (const st of panel.querySelectorAll('[data-wiki]')) {
        const v = st._get(), s = wikiState(v);
        st.textContent = '';
        st.className = 'ed-wiki-st';
        st._el.classList.remove('bad');
        if (!s) continue;
        if (s.kind === 'bad') { st.textContent = '✗ ' + s.msg; st.classList.add('bad'); st._el.classList.add('bad'); }
        else if (s.kind === 'pending') st.textContent = WK.busy ? 'проверяю на вики…' : 'проверка на вики…';
        else if (s.kind === 'down') {
          st.append('вики недоступна — не проверено ', h('button', { type: 'button', class: 'ed-link', text: 'проверить снова', onclick: e => { e.preventDefault(); wikiRetry(); } }));
          st.classList.add('warn');
        } else if (s.kind === 'missing') { st.textContent = '✗ такой статьи на вики нет'; st.classList.add('bad'); st._el.classList.add('bad'); }
        else if (s.kind === 'redirect') {
          st.append(`↪ перенаправление на «${s.to}» `, h('button', { type: 'button', class: 'ed-fix', text: `Заменить на «${s.to}»`, onclick: e => { e.preventDefault(); st._fix(s.to); } }));
          st.classList.add('warn'); st._el.classList.add('bad');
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
      if (s.kind === 'system') {
        shell.renderCard(box, 'node', o, { pinned: true, buttons: false, factions: fac });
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
      else if (s.kind === 'territory') shell.renderCard(box, 'terr', o, { pinned: true, buttons: false, factions: fac });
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
          h('ul', {},
            h('li', { text: 'Выбор (V): клик — выбрать, перетаскивание системы — переместить (шаг сетки 0,5; Alt — без сетки).' }),
            h('li', { text: 'Гейтвей (G): клик по системе, затем по следующей — гейтвей; цепочкой дальше. Shift+клик в пустоте — обрывающийся гейтвей. Esc или правая кнопка — закончить.' }),
            h('li', { text: 'Система (N): клик на карте — новая система.' }),
            h('li', { text: 'Delete — удалить выбранное, Ctrl+Z / Ctrl+Y — отмена и повтор, Esc — снять выбор.' }),
            h('li', { text: 'Черновик сохраняется в браузере сам. Чтобы передать правки, нажмите «Экспорт».' })),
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
        h('button', { type: 'button', class: 'ed-btn danger', text: 'Удалить', title: 'Удалить систему и её гейтвеи (Delete)', onclick: deleteSel }),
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
      const wk = wikiInput('wiki', { get: get('wiki'), set: set('wiki') });
      card.append(row(labelOf('systems', 'wiki'), wk.el, { count: wk.count, err: err('wiki'), extra: wk.st }));
      card.append(worldsEditor(o));
      panel.append(card);

      const onmap = h('fieldset', { class: 'ed-group' }, h('legend', { text: 'На карте' }));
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
      onmap.append(h('div', { class: 'ed-note', text: `Гейтвеев: ${gws.length}${stubs.length ? `, обрывающихся: ${stubs.length}` : ''}. Перетаскивайте систему на карте: шаг ${String(GEOM.grid).replace('.', ',')}, Alt — без сетки; ближе ${GEOM.minSystemDistance} к другой системе не подойдёт.` }));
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
        const wk = wikiInput(`worlds.${i}.wiki`, { get: () => (cur()[i] || {}).wiki, set: v => {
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
        h('button', { type: 'button', class: 'ed-btn danger', text: 'Удалить', title: 'Удалить гейтвей (Delete)', onclick: deleteSel }),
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
        h('button', { type: 'button', class: 'ed-btn danger', text: 'Удалить', title: 'Удалить (Delete)', onclick: deleteSel }),
      ]));
      const g = h('fieldset', { class: 'ed-group' }, h('legend', { text: 'Гейтвей в пустоту' }));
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
      g.append(h('div', { class: 'ed-note', text: 'Дальний конец можно перетащить на карте за жёлтую точку.' }));
      g.append(h('div', { class: 'ed-note' }, 'Из системы: ', h('button', { type: 'button', class: 'ed-link', text: sysName(o.a), onclick: () => select({ kind: 'system', id: o.a }, { fly: true }) })));
      g.append(h('span', { class: 'ed-err', 'data-err': `${file}|${id}|to` }));
      panel.append(g);
    }
    function renderTerritory(o) {
      const file = SPEC.territories.file;
      const get = k => () => (selObj() || {})[k];
      panel.append(head('Территория', o.name, `id: ${o.id} · ${facName(o.faction)}`, [h('button', { type: 'button', class: 'ed-btn', text: 'Показать', onclick: flyToSel })]));
      panel.append(preview());
      const g = h('fieldset', { class: 'ed-group' }, h('legend', { text: 'Тексты' }));
      const nm = textInput('name', { max: maxOf('territories', 'name'), required: true, get: get('name'), set: v => setField(S.sel, 'name', v, { merge: `terr:${S.sel.id}:name`, lazyMap: true }) });
      g.append(row(labelOf('territories', 'name'), nm.el, { count: nm.count, err: `${file}|${o.id}|name` }));
      const wk = wikiInput('wiki', { get: get('wiki'), set: v => setField(S.sel, 'wiki', v, { merge: `terr:${S.sel.id}:wiki`, lazyMap: true }) });
      g.append(row(labelOf('territories', 'wiki'), wk.el, { count: wk.count, err: `${file}|${o.id}|wiki`, extra: wk.st }));
      g.append(h('div', { class: 'ed-note', text: 'Описание в карточке территории — описание её фракции (вкладка «Фракции»). Границы в редакторе пока не меняются.' }));
      g.append(h('span', { class: 'ed-err', 'data-err': `${file}|${o.id}|points` }));
      panel.append(g);
    }
    function renderFactions() {
      const file = SPEC.factions.file;
      const cur = S.sel && S.sel.kind === 'faction' ? S.sel.id : null;
      panel.append(h('div', { class: 'ed-head' },
        h('p', { class: 'ed-note', text: 'Порядок — как в легенде: перетащите фракцию за ⠿ или ↑ ↓. Описание фракции — текст карточки её территорий.' }),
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
    // the open faction's fields; they follow S.sel, whose id a new faction's name may change
    function factionFields(f, file) {
      const out = [];
      const fid = () => S.sel.id;
      const get = k => () => (ix().fac.get(fid()) || {})[k];
      const set = k => v => setField(S.sel, k, v, { merge: `fac:${fid()}:${k}`, lazyMap: true });
      const err = k => `${file}|${f.id}|${k}`;
      out.push(preview());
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
      const wk = wikiInput('wiki', { get: get('wiki'), set: set('wiki') });
      out.push(row(labelOf('factions', 'wiki'), wk.el, { count: wk.count, err: err('wiki'), extra: wk.st }));
      out.push(h('span', { class: 'ed-err', 'data-err': err('id') }));
      // who uses it, and removing it
      const sys = S.col.systems.filter(x => x.faction === f.id), ter = S.col.territories.filter(x => x.faction === f.id);
      const box = h('div', { class: 'ed-fac-del' });
      if (PROTECTED.has(f.id)) {
        box.append(h('p', { class: 'ed-note', text: `Систем: ${sys.length}, территорий: ${ter.length}. Стандартная фракция: удалить нельзя, id «${f.id}» не меняется.` }));
      } else if (!sys.length && !ter.length) {
        box.append(h('p', { class: 'ed-note', text: 'Фракцию не использует ни одна система или территория.' }),
          h('button', { type: 'button', class: 'ed-btn danger', text: 'Удалить фракцию', onclick: () => deleteFaction(f.id) }));
      } else {
        const go = (kind, id, name) => h('button', { type: 'button', class: 'ed-link', text: name, onclick: () => select({ kind, id }, { fly: true }) });
        const users = [...ter.map(t => go('territory', t.id, t.name)), ...sys.slice(0, 30).map(x => go('system', x.id, x.name))];
        const to = h('select', { 'data-key': 'fac-to' }, S.col.factions.filter(x => x.id !== f.id).map(x => h('option', { value: x.id, text: x.name })));
        to.value = 'independent';
        box.append(h('p', { class: 'ed-note', text: `Фракцию используют: территорий ${ter.length}, систем ${sys.length}. Перед удалением их нужно передать другой фракции:` }),
          h('div', { class: 'ed-users' }, users.flatMap((u, i) => (i ? [', ', u] : [u])), sys.length > 30 ? ` и ещё ${sys.length - 30}` : ''),
          h('div', { class: 'ed-line' }, h('span', { text: 'Передать фракции' }), to,
            h('button', { type: 'button', class: 'ed-btn danger', text: 'и удалить', onclick: () => deleteFaction(f.id, to.value) })));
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
      panel.append(h('p', { class: 'ed-note', text: 'Проверки те же, что в CI: поля и лимиты, связи, расстояния (системы не ближе ' + GEOM.minSystemDistance + ' друг к другу и ' + GEOM.minBorderToSystem + ' к границам), ссылки на вики.' }));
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
            h('span', { class: 'ed-sub', text: OP[e.op][1] }),
            h('button', { type: 'button', class: 'ed-icon', title: 'Вернуть как было', text: '⟲', onclick: () => revert(e) })));
        if (e.op === 'change') {
          // x and y read as one move
          const fs = e.fields.slice(), xi = fs.findIndex(f => f.field === 'x'), yi = fs.findIndex(f => f.field === 'y');
          if (xi >= 0 || yi >= 0) {
            const from = `(${e.from.x}, ${e.from.y})`, to = `(${e.to.x}, ${e.to.y})`;
            fs.splice(0, fs.length, ...fs.filter(f => f.field !== 'x' && f.field !== 'y'), { field: 'position', from, to });
          }
          for (const f of fs) {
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
      // written by the lore editor, in any language; nothing checks it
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
          out.push(['rscadd', `Добавлена фракция ${e.to.full || name}.`]);
        } else if (e.name === 'factions' && e.op === 'remove') {
          out.push(['rscdel', `Удалена фракция ${e.from.full || name}.`]);
        } else if (e.name === 'factions') {
          const what = [];
          if (fs.includes('name') || fs.includes('full')) what.push('название');
          if (fs.includes('color')) what.push('цвет');
          if (fs.includes('desc')) what.push('описание');
          if (fs.includes('wiki')) what.push('ссылка на вики');
          out.push(['tweak', `Фракция ${name}: обновлены ${what.join(', ')}.`]);
        } else if (e.name === 'territories') {
          out.push(['tweak', `Территория ${name}: обновлены ${fs.map(f => labelOf('territories', f).toLowerCase()).join(', ')}.`]);
        }
        for (let k = out0; k < out.length; k++) out[k][2] = src;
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
      if (dirty() && !confirm('Заменить текущий черновик загруженным? Текущие изменения пропадут (можно сначала сделать «Экспорт»).')) return;
      try { loadDraft(d); } catch (e) { toast('Черновик не прочитан: ' + e.message); return; }
      saveNow();
      changed({ rerender: true });
      select(null, { tab: false });
      if (clOpen) renderChangelog();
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
      const q = location.search.slice(1).split('&').filter(s => s && s.split('=')[0] !== 'edit');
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
    window.MapEditor.debug = { S, hist, flash: () => FL, showChange, issues: () => issues, commit, undo, redo, diff: diffNow, draft: draftObject, WK };
  }

  window.MapEditor = { start };
})();
