/* Galactic map of SierraBay12 — the data behind the review of a version (?ref=, ?diff=): the address's parameters, the
   versions fetched from GitHub and what differs between them, in words (js/changes.js) and as marks for the map.
   No DOM: js/review.js draws it.

   The link may be hostile: GitHub serves commits of anybody's fork by SHA. So the repository and the file names are
   fixed, a version must be a plain git ref, the schema is always the site's own, and nothing is returned that
   MapData.validate() did not pass. The texts are still somebody's: they go into the page as text only. Every error
   from here is in Russian and ready to show.

   Marks: at most one per change, so that a list and the map pair up one to one. A territory that moved only because it
   follows a changed neighbour's border has no change of its own: its rings are in the mark of the neighbour that moved
   it, flagged `indirect` there, and that change says so in a row of its own. No mark: a gateway that only follows a moved system (it is no change either), a
   faction's changes other than its colour, the legend's order.

   Works as a classic script (window.MapReviewData, needs js/geometry.js, js/data.js and js/changes.js before it) and
   as a CommonJS module. */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./geometry.js'), require('./data.js'), require('./changes.js'));
  else root.MapReviewData = factory(root.MapGeometry, root.MapData, root.MapChanges);
})(typeof self !== 'undefined' ? self : this, function (GEO, MD, MC) {
  'use strict';

  const RAW = 'https://raw.githubusercontent.com/garrythedude/sierra-galaxy-map/';
  const MAX_TEXT = 2e6; // characters of one file
  // ms: for everything; for one attempt at a file without a byte coming (a slow download that goes on is left alone).
  // All the attempts, stalled, fit into the whole
  const TIMEOUT = 30000, STALL = 8000, ATTEMPTS = 3;
  // The checks compare every pair of systems and unroll the frontiers before they count the vertices: 2 MB of either
  // would hang the page. The map has about 150 systems and a few hundred vertices
  const MAX_SYSTEMS = 1000, MAX_VERTICES = 4096;
  // Every change is a line in the list and a mark drawn on each frame of a pan
  const MAX_GATEWAYS = 2000, MAX_FACTIONS = 200;
  const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

  const goodRef = s => typeof s === 'string' && REF_RE.test(s) && !s.includes('..') && !s.endsWith('.lock') &&
    s.split('/').every(p => p && p !== '.');
  const short = ref => (/^[0-9a-f]{40}$/i.test(ref) ? ref.slice(0, 7) : ref);

  // location.search -> null (no review), { ref, diff } or { error }
  function parse(search) {
    const q = new URLSearchParams(search || ''), out = { ref: 'main', diff: null };
    if (!q.has('ref') && !q.has('diff')) return null;
    for (const k of ['ref', 'diff']) {
      const v = q.getAll(k);
      if (!v.length) continue;
      if (v.length > 1) return { error: `Неверная ссылка: параметр ${k} указан несколько раз.` };
      if (!v[0]) return { error: `Неверная ссылка: в параметре ${k} не указана версия.` };
      if (!goodRef(v[0])) return { error: `Неверная ссылка: в параметре ${k} должна быть ветка или коммит.` };
      out[k] = v[0];
    }
    return out;
  }

  // ---------- fetching ----------
  // an error whose message is ready to show; anything else thrown on the way is not. `again`: worth another attempt
  class ReviewError extends Error {}
  const fail = (ref, why, again = false) => Object.assign(new ReviewError(`Версия «${short(ref)}»: ${why}`), { again });

  // a response's text, given up as soon as it is too long
  async function textOf(r, ref, file, alive) {
    const big = () => fail(ref, `файл ${file} слишком большой.`);
    if (!r.body) {
      const text = await r.text();
      if (text.length > MAX_TEXT) throw big();
      return text;
    }
    const reader = r.body.getReader(), dec = new TextDecoder();
    let text = '';
    for (;;) {
      const { done, value } = await reader.read();
      alive();
      text += done ? dec.decode() : dec.decode(value, { stream: true });
      if (text.length > MAX_TEXT) { reader.cancel().catch(() => {}); throw big(); }
      if (done) return text;
    }
  }
  // one attempt at a file; `signal` stops it from outside
  async function getText(ref, file, fetchFn, signal) {
    const stop = new AbortController(), cancel = () => stop.abort();
    let timer;
    const alive = () => { clearTimeout(timer); timer = setTimeout(cancel, STALL); };
    signal.addEventListener('abort', cancel);
    alive();
    try {
      const r = await fetchFn(RAW + ref + '/data/' + file, { cache: 'no-cache', credentials: 'omit', signal: stop.signal });
      alive();
      if (r.status === 404) throw fail(ref, 'не найдена на GitHub. Возможно, ветку уже удалили или в ссылке опечатка.');
      if (r.status === 403 || r.status === 429) throw fail(ref, 'GitHub ограничил запросы. Попробуйте позже.');
      if (!r.ok) throw fail(ref, `GitHub не вернул данные (HTTP ${r.status}). Попробуйте позже.`, r.status >= 500);
      return await textOf(r, ref, file, alive);
    } catch (e) {
      if (e instanceof ReviewError) throw e;
      throw fail(ref, stop.signal.aborted ? 'GitHub не ответил вовремя. Попробуйте ещё раз.'
        : 'не удалось связаться с GitHub. Проверьте соединение и попробуйте ещё раз.', true);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      cancel(); // an answer nobody reads to its end
    }
  }
  async function getFile(ref, file, fetchFn, signal) {
    let text;
    for (let left = ATTEMPTS - 1; text === undefined; left--) {
      try { text = await getText(ref, file, fetchFn, signal); } catch (e) {
        if (!left || !e.again || signal.aborted) throw e;
      }
    }
    try { return JSON.parse(text); } catch (e) { throw fail(ref, `файл ${file} повреждён: это не JSON.`); }
  }

  const list = v => (Array.isArray(v) ? v : []);
  const tooMuch = col => list(col.systems).length > MAX_SYSTEMS || list(col.factions).length > MAX_FACTIONS ||
    list(col.gateways).length + list(col.stubs).length > MAX_GATEWAYS ||
    list(col.territories).reduce((n, t) => n + [t && t.points, ...list(t && t.holes)].reduce((m, r) => m + list(r).length, 0), 0) > MAX_VERTICES;

  // parsed files -> { col, data }, checked and in the stored order (a diff is then of the content only)
  function read(ref, files, schema) {
    let errors;
    try {
      const col = MD.upgrade(MD.fromFiles(files, schema));
      if (tooMuch(col)) throw fail(ref, 'в данных слишком много объектов.');
      errors = MD.validate(col, schema).errors.map(e => MD.format(e, 'ru'));
      if (!errors.length) {
        const c = MD.canonical(col, schema);
        return { col: c, data: MD.assemble(c, schema) };
      }
    } catch (e) {
      if (e instanceof ReviewError) throw e;
      throw fail(ref, 'данные карты повреждены.'); // so odd that the checks themselves broke on it
    }
    // a message can quote a value of any length
    const some = errors.slice(0, 3).map(m => (m.length > 300 ? m.slice(0, 299) + '…' : m)).join('\n');
    throw fail(ref, `данные карты не прошли проверку (ошибок: ${errors.length}).\n${some}`);
  }

  // { ref, diff } as parse() gives them -> { ref, diff, col, data, base, baseData, changes, marks }; base and baseData
  // are null without diff. Rejects with an error to show
  async function load({ ref, diff }, schema, fetchFn = fetch) {
    const refs = [...new Set(diff ? [ref, diff] : [ref])];
    for (const r of refs) if (!goodRef(r)) throw new ReviewError('Неверная ссылка: версия должна быть веткой или коммитом.');
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), TIMEOUT);
    let files;
    try {
      files = await Promise.all(refs.map(async r =>
        Object.fromEntries(await Promise.all(MD.FILES.map(async f => [f, await getFile(r, f, fetchFn, stop.signal)])))));
    } finally {
      clearTimeout(timer);
      stop.abort(); // one file failed: the rest are not needed
    }
    const [now, was = now] = files.map((f, i) => read(refs[i], f, schema));
    const out = { ref, diff: diff || null, col: now.col, data: now.data, base: null, baseData: null, changes: [], marks: [] };
    if (!diff) return out;
    const changes = MC.describe(was.col, now.col, schema, { review: true });
    return Object.assign(out, { base: was.col, baseData: was.data, changes, marks: marksOf(was, now, changes, schema) });
  }

  // ---------- marks ----------
  // Where the changes are on the map, in the units mapToScreen() takes: a system is drawn at x + .5, y + .5 and so are
  // the borders; a stub's far end as it is stored
  const mid = p => [p[0] + 0.5, p[1] + 0.5];
  const byId = arr => new Map(arr.map(o => [o.id, o]));

  function marksOf(was, now, changes, schema) {
    const version = v => ({ sys: byId(v.col.systems), terr: byId(v.col.territories), drawn: byId(v.data.territories) });
    const A = version(was), B = version(now);
    const rings = (v, id) => MC.ringsOf(v.drawn.get(id)).map(r => r.map(mid));
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const sysAt = (v, id) => { const s = v.sys.get(id); return mid([s.x, s.y]); };
    // a territory's rings: the old ones too when the border as drawn differs
    const border = (id, extra) => {
      const a = rings(A, id), b = rings(B, id);
      return (same(a, b) ? [] : [{ rings: a, op: 'remove', ...extra }]).concat({ rings: b, op: 'change', ...extra });
    };

    // the territories that moved with a neighbour they follow: change's index -> their ids
    const led = new Map(), own = new Map();
    changes.forEach((c, i) => { if (c.name === 'territories') own.set(c.key, i); });
    for (const [id, t] of B.terr) {
      if (own.has(id) || !A.terr.has(id) || same(rings(A, id), rings(B, id))) continue;
      const masters = [...new Set(MC.ringsOf(t).flat().filter(GEO.isFollow).map(p => p.follow))].filter(m => own.has(m));
      // of two changed neighbours, the one whose old border would give another shape
      const shape = byIdMap => MC.ringsOf(t).map(r => GEO.expandRing(r, byIdMap, schema.geometry.gap, id));
      const terr = Object.fromEntries(B.terr);
      const m = masters.find(x => !same(shape(terr), shape({ ...terr, [x]: A.terr.get(x) }))) || masters[0];
      led.set(own.get(m), (led.get(own.get(m)) || []).concat(id));
    }

    const marks = [];
    changes.forEach((c, i) => {
      const m = { change: i, op: c.op, box: null, points: [], lines: [], rings: [] };
      const o = c.to || c.from, v = c.op === 'remove' ? A : B;
      if (c.name === 'systems') {
        const [x, y] = mid([o.x, o.y]), p = { x, y, op: c.op, name: o.name };
        if (c.op === 'change' && (c.from.x !== o.x || c.from.y !== o.y)) p.from = mid([c.from.x, c.from.y]);
        m.points.push(p);
      } else if (c.name === 'gateways') m.lines.push({ a: sysAt(v, o.a), b: sysAt(v, o.b), op: c.op });
      else if (c.name === 'stubs') m.lines.push({ a: sysAt(v, o.a), b: o.to.slice(), op: c.op });
      else if (c.name === 'territories') {
        m.rings = c.op === 'change' ? border(c.key) : [{ rings: rings(v, c.key), op: c.op }];
        const ids = led.get(i) || [];
        for (const id of ids) m.rings.push(...border(id, { indirect: true }));
        if (ids.length) c.rows.push({ label: 'Вместе с ней', text: `${ids.length > 1 ? 'сдвинулись границы' : 'сдвинулась граница'} ${ids.map(id => `«${MC.visible(B.terr.get(id).name)}»`).join(', ')}` });
      } else if (c.op === 'change' && c.from.color !== o.color) {
        for (const t of B.terr.values()) if (t.faction === c.key) m.rings.push({ rings: rings(B, t.id), op: 'change' });
      }
      const pts = [...m.points.flatMap(p => (p.from ? [[p.x, p.y], p.from] : [[p.x, p.y]])), ...m.lines.flatMap(l => [l.a, l.b]), ...m.rings.flatMap(r => r.rings.flat())];
      if (!pts.length) return;
      const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      m.box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      marks.push(m);
    });
    return marks;
  }

  return { parse, load, short };
});
