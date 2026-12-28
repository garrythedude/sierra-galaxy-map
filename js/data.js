/* Galactic map of SierraBay12: the map's data files (data/*.json): loading, checking against data/schema.json,
   writing in their stable form, putting together the object the map core draws (window.MAP_DATA), asking the wiki
   whether linked articles exist and listing what changed between two versions.
   Shared by the site, the editor, the build and the checks (tools/build.js, tools/check.js) and the game.

   Collections and their files (data/schema.json, "files"):
     factions    factions.json     an array, in legend order
     territories territories.json  an array, sorted by id
     systems     systems.json      an array, sorted by id
     gateways    gateways.json     {"gateways": [...], "stubs": [...]}, sorted by their ends
     stubs       gateways.json

   Works as a classic script (window.MapData, needs js/geometry.js before it) and as a CommonJS module. */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./geometry.js'));
  else root.MapData = factory(root.MapGeometry);
})(typeof self !== 'undefined' ? self : this, function (G) {
  'use strict';

  const COLLECTIONS = ['factions', 'territories', 'systems', 'gateways', 'stubs'];
  const FILES = ['factions.json', 'territories.json', 'systems.json', 'gateways.json'];
  const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  const LABEL_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  const COLOR_RE = /^#[0-9a-f]{6}$/;
  // control characters, line and paragraph separators: the texts are one plain paragraph
  const hasCtrl = t => [...t].some(c => {
    const n = c.codePointAt(0);
    return n < 32 || (n >= 127 && n < 160) || n === 0x2028 || n === 0x2029;
  });
  // a message in two languages: en for the tools and the CI (GitHub), ru for the editor
  const M = (en, ru) => ({ en, ru });
  const len = s => [...s].length; // in characters, not UTF-16 units

  // ---------- plain text and wiki links ----------
  // one paragraph: runs of whitespace (line breaks too) become one space, none at the ends
  const cleanText = s => String(s).replace(/\s+/g, ' ').trim();

  // A wiki link as typed: a page title or a full address on the wiki's host. Returns { title } in the stored
  // form (spaces as underscores, first letter capital, "#section" kept), { title: null } for an empty field,
  // or { error: { en, ru } } for another site or something that is not a link.
  function normalizeWiki(input, schema) {
    const host = schema.map.wikiHost;
    let s = cleanText(input == null ? '' : input);
    if (!s) return { title: null };
    let title = s;
    // an address: a scheme, //host, host/path, or a bare host name such as youtube.com or www.example.org (Latin
    // labels with a letters-only last label and no spaces: no article title of the wiki looks like that)
    const looksUrl = /^[a-z][a-z0-9+.-]*:/i.test(s) || /^\/\//.test(s) || /^[\w-]+(\.[\w-]+)+\//.test(s) ||
      /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/?#].*)?$/i.test(s);
    if (looksUrl) {
      let u;
      try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : 'https://' + s.replace(/^\/\//, '')); } catch (e) { return { error: M('this is not a page address', 'это не адрес страницы') }; }
      if (!/^https?:$/.test(u.protocol)) return { error: M('the link must lead to ' + host, 'ссылка должна вести на ' + host) };
      if (u.hostname.replace(/^www\./, '') !== host) return { error: M('links to ' + host + ' only', 'ссылки только на ' + host) };
      let path = null;
      if (u.searchParams.get('title')) path = u.searchParams.get('title');
      else {
        const m = /^\/(?:index\.php|wiki)\/(.+)$/.exec(u.pathname);
        if (m) path = m[1];
      }
      if (!path) return { error: M('this is not the address of a wiki article', 'это не адрес статьи вики') };
      try { title = decodeURIComponent(path.replace(/\+/g, u.searchParams.get('title') ? ' ' : '+')); } catch (e) { title = path; }
      if (u.hash.length > 1) {
        let frag = u.hash.slice(1);
        try { frag = decodeURIComponent(frag); } catch (e) { /* as is */ }
        title += '#' + frag;
      }
    }
    let [page, ...rest] = title.split('#');
    let frag = rest.join('#');
    const tidy = t => t.replace(/[\s_]+/g, '_').replace(/^_+|_+$/g, '');
    page = tidy(page);
    frag = tidy(frag);
    if (!page) return { error: M('no article title', 'нет названия статьи') };
    if (/[<>[\]{}|]/.test(page) || hasCtrl(page)) return { error: M('characters not allowed in an article title', 'недопустимые символы в названии статьи') };
    page = page[0].toUpperCase() + page.slice(1); // MediaWiki: the first letter of a title is always capital
    return { title: frag ? page + '#' + frag : page };
  }
  function wikiUrl(title, schema) {
    if (!title) return null;
    const [page, ...rest] = title.split('#');
    let u = schema.map.wikiBase + encodeURIComponent(page.replace(/ /g, '_')).replace(/%2F/gi, '/');
    if (rest.length) u += '#' + encodeURIComponent(rest.join('#').replace(/ /g, '_'));
    return u;
  }

  // ---------- does the article exist? (the wiki's API; the editor, tools/check.js --wiki, the CI) ----------
  // every wiki link in the data: [{ name: collection, file, id, field, title }]; a world's link has field
  // "worlds: <world's name>" and world: its index
  function wikiLinks(col, schema) {
    const out = [];
    for (const name of COLLECTIONS) {
      const spec = schema.files[name];
      for (const o of col[name] || []) {
        if (!o || typeof o !== 'object') continue;
        for (const [k, f] of Object.entries(spec.fields)) {
          if (f.type === 'wiki' && typeof o[k] === 'string') out.push({ name, file: spec.file, id: o.id, field: k, title: o[k] });
          if (f.type === 'list' && Array.isArray(o[k])) {
            o[k].forEach((it, i) => {
              for (const [ik, iff] of Object.entries(f.item)) {
                if (iff.type === 'wiki' && it && typeof it[ik] === 'string') out.push({ name, file: spec.file, id: o.id, field: `${k}: ${it.name}`, world: i, title: it[ik] });
              }
            });
          }
        }
      }
    }
    return out;
  }
  // the page a stored title names, as the API takes it: the part before '#', with spaces
  const wikiPage = t => String(t).split('#')[0].replace(/_/g, ' ');

  // Asks the wiki's API about pages (titles as wikiPage() makes them), up to 50 to a request and no more than
  // about 6000 characters of address (Cyrillic titles grow 6-fold when encoded; servers refuse long addresses). Resolves to a Map
  // page -> { missing, to }: `to` is the real title (with spaces) when the page is a redirect. Rejects when the wiki
  // is unreachable. fetchFn(url) is fetch or a wrapper (Node sets a user agent and a timeout there); origin=* is what
  // lets a page on another site read the answer (CORS)
  async function wikiPages(pages, schema, fetchFn = fetch) {
    const api = `https://${schema.map.wikiHost}/api.php`, found = new Map();
    const list = [...new Set(pages)].filter(Boolean), batches = [];
    for (const p of list) {
      const b = batches[batches.length - 1], size = encodeURIComponent(p).length + 3;
      if (!b || b.n >= 50 || b.size + size > 6000) batches.push({ pages: [p], n: 1, size });
      else { b.pages.push(p); b.n++; b.size += size; }
    }
    for (const { pages: batch } of batches) {
      const q = new URLSearchParams({ action: 'query', titles: batch.join('|'), redirects: '1', format: 'json', formatversion: '2', origin: '*' });
      const r = await fetchFn(`${api}?${q}`);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = (await r.json()).query;
      if (!j) throw new Error('no query in the answer'); // an API error comes with HTTP 200: not a reason to call every article missing
      const norm = new Map((j.normalized || []).map(n => [n.from, n.to]));
      const redir = new Map((j.redirects || []).map(n => [n.from, n.to]));
      const byTitle = new Map((j.pages || []).map(p => [p.title, p]));
      for (const asked of batch) {
        const n = norm.get(asked) || asked;
        const to = redir.get(n);
        const p = byTitle.get(to || n);
        found.set(asked, { missing: !p || !!p.missing || !!p.invalid, to: to || null });
      }
    }
    return found;
  }
  // a stored title with its page replaced by a redirect's target (the "#section" kept)
  function wikiRedirected(title, to) {
    const rest = String(title).split('#').slice(1);
    return to.replace(/ /g, '_') + (rest.length ? '#' + rest.join('#') : '');
  }

  // Which links were on the map before: a test for a link of wikiLinks(), true when the same object (collection and
  // id) had the same title in `base`. Neither its place in the object nor a world's name matters: worlds get
  // reordered and renamed. A renamed or removed article must not block the changes of somebody who never touched
  // its link, so such a link is a warning where a new or changed one is an error
  function wikiKept(base, schema) {
    const key = l => JSON.stringify([l.name, l.id, l.title]);
    const was = new Set(wikiLinks(base, schema).map(key));
    return l => was.has(key(l));
  }

  // Checks every link in the data. Resolves to { errors, warnings, unreachable }, the messages in the format of
  // validate(): no article, or a redirect (the real title is written instead), is an error, or a warning when `base`
  // (the collections the changes started from) had that link already; an unreachable wiki is one warning, not an
  // error: a check should not fail on that
  async function checkWiki(col, schema, fetchFn = fetch, base = null) {
    const links = wikiLinks(col, schema), errors = [], warnings = [];
    const kept = base ? wikiKept(base, schema) : () => false;
    let found;
    try {
      found = await wikiPages(links.map(l => wikiPage(l.title)), schema, fetchFn);
    } catch (e) {
      warnings.push({ file: '', id: '', field: '', msg: `the wiki ${schema.map.wikiHost} is unreachable (${e.message}): links not checked`, ru: `вики ${schema.map.wikiHost} недоступна (${e.message}): ссылки не проверены` });
      return { errors, warnings, unreachable: true };
    }
    for (const l of links) {
      const f = found.get(wikiPage(l.title));
      if (!f) continue;
      const w = { file: l.file, id: l.id, field: l.field }, list = kept(l) ? warnings : errors;
      if (f.missing) list.push(Object.assign(w, { msg: `the wiki has no article "${l.title}"`, ru: `статьи «${l.title}» на вики нет` }));
      else if (f.to) {
        const real = wikiRedirected(l.title, f.to);
        list.push(Object.assign(w, { msg: `"${l.title}" is a redirect; write the real title "${real}"`, ru: `«${l.title}» перенаправляет на «${real}», пишите настоящее название` }));
      }
    }
    return { errors, warnings, unreachable: false };
  }

  // ---------- files <-> collections ----------
  // parsed file contents { 'factions.json': value, ... } -> { factions: [...], ..., stubs: [...] }
  function fromFiles(files, schema) {
    const out = {};
    for (const name of COLLECTIONS) {
      const spec = schema.files[name], v = files[spec.file];
      out[name] = spec.key ? (v && v[spec.key]) : v;
    }
    return out;
  }

  // keys in schema order (unknown keys last, in their own order); nested objects too
  function orderKeys(obj, fields) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
    const out = {};
    for (const k of Object.keys(fields)) if (k in obj) out[k] = obj[k];
    for (const k of Object.keys(obj)) if (!(k in out)) out[k] = obj[k];
    for (const [k, f] of Object.entries(fields)) {
      if (f.type === 'list' && Array.isArray(out[k])) out[k] = out[k].map(it => orderKeys(it, f.item));
      if ((f.type === 'ring') && Array.isArray(out[k])) out[k] = out[k].map(orderVertex);
      if ((f.type === 'rings') && Array.isArray(out[k])) out[k] = out[k].map(r => (Array.isArray(r) ? r.map(orderVertex) : r));
    }
    return out;
  }
  const orderVertex = p => (G.isFollow(p) ? orderKeys(p, { follow: 1, from: 1, to: 1 }) : p);
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const SORTS = {
    file: null,
    id: (a, b) => cmp(a.id, b.id),
    ab: (a, b) => cmp(a.a, b.a) || cmp(a.b, b.b),
    a: (a, b) => cmp(a.a, b.a) || cmp(JSON.stringify(a.to), JSON.stringify(b.to)),
  };
  // the collections in their stored order, keys in schema order: what stringify writes
  function canonical(col, schema) {
    const out = {};
    for (const name of COLLECTIONS) {
      const spec = schema.files[name];
      let arr = Array.isArray(col[name]) ? col[name].map(o => orderKeys(o, spec.fields)) : col[name];
      if (Array.isArray(arr) && SORTS[spec.order]) arr = arr.slice().sort(SORTS[spec.order]);
      out[name] = arr;
    }
    return out;
  }

  // Stable JSON: two-space indent; every object of a collection on its own lines, one key per line; a list of
  // lists or objects one element per line; numbers, strings and flat lists inline. So a change shows in a diff as
  // the lines of the one object and field it touched.
  function stringifyValue(v, ind) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    const flat = x => x === null || typeof x !== 'object' || (Array.isArray(x) && x.every(y => y === null || typeof y !== 'object'));
    if (Array.isArray(v)) {
      if (!v.length) return '[]';
      if (v.every(x => x === null || typeof x !== 'object')) return '[' + v.map(x => JSON.stringify(x)).join(', ') + ']';
      const pad = ind + '  ';
      return '[\n' + v.map(x => pad + stringifyValue(x, pad)).join(',\n') + '\n' + ind + ']';
    }
    const keys = Object.keys(v);
    if (!keys.length) return '{}';
    if (keys.every(k => flat(v[k]))) return '{ ' + keys.map(k => JSON.stringify(k) + ': ' + stringifyValue(v[k], ind)).join(', ') + ' }';
    return stringifyObject(v, ind);
  }
  function stringifyObject(v, ind) {
    const pad = ind + '  ';
    return '{\n' + Object.keys(v).map(k => pad + JSON.stringify(k) + ': ' + stringifyValue(v[k], pad)).join(',\n') + '\n' + ind + '}';
  }
  function stringifyCollection(arr) {
    if (!Array.isArray(arr) || !arr.length) return '[]';
    return '[\n' + arr.map(o => '  ' + (o && typeof o === 'object' && !Array.isArray(o) ? stringifyObject(o, '  ') : stringifyValue(o, '  '))).join(',\n') + '\n]';
  }
  // collections -> { 'factions.json': text, ... } in the stable form, each text ending with a newline
  function toFiles(col, schema) {
    const c = canonical(col, schema), out = {};
    for (const name of COLLECTIONS) {
      const spec = schema.files[name];
      if (spec.key) (out[spec.file] = out[spec.file] || {})[spec.key] = c[name];
      else out[spec.file] = c[name];
    }
    const text = {};
    for (const [file, v] of Object.entries(out)) {
      if (Array.isArray(v)) text[file] = stringifyCollection(v) + '\n';
      else text[file] = '{\n' + Object.keys(v).map(k => '  ' + JSON.stringify(k) + ': ' + stringifyCollection(v[k]).replace(/\n/g, '\n  ')).join(',\n') + '\n}\n';
    }
    return text;
  }

  // ---------- what the map core draws ----------
  // territory id -> its rings (outline first, then holes) with every frontier expanded; throws G.FrontierError
  function territoryRings(col, schema) {
    const byId = Object.create(null);
    for (const t of col.territories || []) byId[t.id] = t;
    const gap = schema.geometry.gap, out = {};
    for (const t of col.territories || []) {
      out[t.id] = [G.expandRing(t.points, byId, gap, t.id), ...(t.holes || []).map(h => G.expandRing(h, byId, gap, t.id))];
    }
    return out;
  }
  // A system's marker class, which the map core sizes and orders markers and labels by: a capital (the trait), a
  // special object (a black hole, a gestalt, an unlocated system) or an ordinary system. Not stored: it follows from
  // the data (data/schema.json, systems)
  const SPECIAL_TYPES = ['blackhole', 'gestalt', 'unknown'];
  const markerKind = s => (s.capital ? 'capital' : SPECIAL_TYPES.includes(s.type) ? 'special' : 'system');
  // collections -> window.MAP_DATA: { size, wikiBase, factions, territories, nodes (each with its `kind`), gateways, stubs }
  function assemble(col, schema) {
    const rings = territoryRings(col, schema);
    return {
      size: schema.map.size.slice(),
      wikiBase: schema.map.wikiBase,
      factions: col.factions.map(f => Object.assign({}, f)),
      territories: col.territories.map(t => {
        const o = Object.assign({}, t, { points: rings[t.id][0] });
        if (t.holes) o.holes = rings[t.id].slice(1);
        return o;
      }),
      nodes: col.systems.map(s => Object.assign({}, s, { kind: markerKind(s) })),
      gateways: col.gateways.map(g => Object.assign({}, g)),
      stubs: col.stubs.map(s => Object.assign({}, s)),
    };
  }

  // ---------- checks ----------
  // Every message comes in two languages: `msg` in English (the tools, the CI, everything on GitHub) and `ru` in
  // Russian (the editor). M(en, ru) makes such a pair; a field's name is a pair too, from the schema's label/labelRu.
  const fieldName = (k, f) => M(f.label || k, f.labelRu || f.label || k);
  const sub = (ctx, name) => (ctx ? M(`${ctx.en}, ${name.en}`, `${ctx.ru}, ${name.ru}`) : name);

  // Reuse the same schema checks on incoming patches, before we have a base map. Resolve references on
  // the complete map only, since a patch can refer to an object it adds in a later operation.
  function fieldChecker(schema, ids, err) {
    const geo = schema.geometry, [W, H] = schema.map.size;
    const onGrid = x => Math.abs(x / geo.precision - Math.round(x / geo.precision)) < 1e-6;
    const coordOk = (v, max) => typeof v === 'number' && isFinite(v) && v >= 0 && v <= max && onGrid(v);
    const tooLong = (n, v, max) => M(`${n.en}: ${len(v)} characters, at most ${max}`, `${n.ru}: ${len(v)} символов, можно не больше ${max}`);

    function checkField(w, k, f, v, nm) {
      const n = nm || fieldName(k, f);
      switch (f.type) {
        case 'id':
          if (typeof v !== 'string' || !ID_RE.test(v) || v.length > 40) err(w, k, M(`id "${v}": lowercase Latin letters, digits and hyphens only, up to 40 characters`, `id «${v}»: только строчные латинские буквы, цифры и дефисы, до 40 символов`));
          break;
        case 'line': case 'text':
          if (typeof v !== 'string') { err(w, k, M(`${n.en}: must be a string`, `${n.ru}: должна быть строка`)); break; }
          if (!v) err(w, k, M(`${n.en}: empty value; remove the field or fill it in`, `${n.ru}: пустое значение, уберите поле или заполните его`));
          else if (hasCtrl(v) || v !== cleanText(v)) err(w, k, M(`${n.en}: one paragraph, without line breaks, double spaces or spaces at the ends`, `${n.ru}: один абзац без переносов строк, двойных пробелов и пробелов по краям`));
          if (f.max && len(v) > f.max) err(w, k, tooLong(n, v, f.max));
          break;
        case 'lines':
          if (!Array.isArray(v) || !v.length) { err(w, k, M(`${n.en}: must be a non-empty list of strings`, `${n.ru}: должен быть непустой список строк`)); break; }
          if (f.maxItems && v.length > f.maxItems) err(w, k, M(`${n.en}: at most ${f.maxItems} lines`, `${n.ru}: не больше ${f.maxItems} строк`));
          v.forEach(s => checkField(w, k, { type: 'line', max: f.max }, s, n));
          break;
        case 'color':
          if (typeof v !== 'string' || !COLOR_RE.test(v)) err(w, k, M(`${n.en}: a colour like #1a2b3c (lowercase)`, `${n.ru}: цвет вида #1a2b3c (строчные буквы)`));
          break;
        case 'wiki': {
          if (typeof v !== 'string' || !v) { err(w, k, M(`${n.en}: must be a string`, `${n.ru}: должна быть строка`)); break; }
          const r = normalizeWiki(v, schema);
          if (r.error) err(w, k, M(`${n.en}: ${r.error.en}`, `${n.ru}: ${r.error.ru}`), { wiki: true }); // wiki: the editor shows it by the field
          else if (r.title !== v) err(w, k, M(`${n.en}: is written as "${r.title}"`, `${n.ru}: записывается как «${r.title}»`));
          if (f.max && len(v) > f.max) err(w, k, tooLong(n, v, f.max));
          break;
        }
        case 'ref':
          if (!ids) checkField(w, k, { type: 'id' }, v, n);
          else if (typeof v !== 'string' || !ids[f.to].has(v)) err(w, k, M(`${n.en}: no object "${v}" in ${schema.files[f.to].file}`, `${n.ru}: нет такого объекта «${v}» в ${schema.files[f.to].file}`));
          break;
        case 'enum':
          if (!f.values.includes(v)) err(w, k, M(`${n.en}: "${v}"; allowed: ${f.values.join(', ')}`, `${n.ru}: «${v}», а допустимо ${f.values.join(', ')}`));
          break;
        case 'flag':
          if (v !== true) err(w, k, M(`${n.en}: only true is written; otherwise remove the field`, `${n.ru}: пишется только true, иначе поле убирают`));
          break;
        case 'coord': {
          const max = k === 'y' ? H : W;
          if (!coordOk(v, max)) err(w, k, M(`${k}: a number from 0 to ${max} with precision ${geo.precision}`, `${k}: число от 0 до ${max} с точностью ${geo.precision}`));
          break;
        }
        case 'point':
          if (!Array.isArray(v) || v.length !== 2 || !coordOk(v[0], W) || !coordOk(v[1], H)) err(w, k, M(`${n.en}: a point [x, y] within the map`, `${n.ru}: точка [x, y] в пределах карты`));
          break;
        case 'ring': checkRing(w, k, v, n); break;
        case 'rings':
          if (!Array.isArray(v) || !v.length) err(w, k, M(`${n.en}: must be a non-empty list of outlines`, `${n.ru}: должен быть непустой список контуров`));
          else v.forEach((r, i) => checkRing(w, k, r, M(`${n.en} ${i + 1}`, `${n.ru} ${i + 1}`)));
          break;
        case 'list': {
          if (!Array.isArray(v) || !v.length) { err(w, k, M(`${n.en}: a non-empty list, or remove the field`, `${n.ru}: непустой список, или уберите поле`)); break; }
          if (f.maxItems && v.length > f.maxItems) err(w, k, M(`${n.en}: ${v.length}, at most ${f.maxItems}`, `${n.ru}: ${v.length}, можно не больше ${f.maxItems}`));
          const seen = new Set();
          v.forEach((it, i) => {
            const ctx = M(`${n.en} ${i + 1}`, `${n.ru} ${i + 1}`);
            if (!it || typeof it !== 'object' || Array.isArray(it)) { err(w, k, M(`${ctx.en}: must be an object`, `${ctx.ru}: должен быть объект`)); return; }
            checkObject(w, it, f.item, ctx, k);
            if (typeof it.name === 'string') {
              if (seen.has(it.name)) err(w, k, M(`${n.en}: "${it.name}" is repeated`, `${n.ru}: «${it.name}» повторяется`));
              seen.add(it.name);
            }
          });
          break;
        }
        default: err(w, k, M(`unknown field type in the schema: ${f.type}`, `неизвестный тип поля в схеме: ${f.type}`));
      }
    }
    function checkRing(w, k, r, n) {
      if (!Array.isArray(r) || r.length < 3) { err(w, k, M(`${n.en}: needs at least 3 vertices`, `${n.ru}: нужно хотя бы 3 вершины`)); return; }
      const labels = new Set();
      r.forEach((p, i) => {
        if (G.isFollow(p)) {
          const extra = Object.keys(p).filter(x => !['follow', 'from', 'to'].includes(x));
          if (extra.length || p.follow.length > 40 || !ID_RE.test(p.follow) ||
              ![p.from, p.to].every(s => typeof s === 'string' && LABEL_RE.test(s))) err(w, k, M(`${n.en}, element ${i + 1}: a frontier is written as {"follow": id, "from": label, "to": label}`, `${n.ru}, элемент ${i + 1}: фронтир пишется как {"follow": id, "from": метка, "to": метка}`));
          return;
        }
        if (!Array.isArray(p) || (p.length !== 2 && p.length !== 3) || !coordOk(p[0], W) || !coordOk(p[1], H)) {
          err(w, k, M(`${n.en}, vertex ${i + 1}: [x, y] or [x, y, "label"] within the map, precision ${geo.precision}`, `${n.ru}, вершина ${i + 1}: [x, y] или [x, y, "метка"] в пределах карты с точностью ${geo.precision}`));
          return;
        }
        if (p.length === 3) {
          if (typeof p[2] !== 'string' || !LABEL_RE.test(p[2])) err(w, k, M(`${n.en}, vertex ${i + 1}: a label is lowercase Latin letters, digits and hyphens`, `${n.ru}, вершина ${i + 1}: в метке можно только строчные латинские буквы, цифры и дефисы`));
          else if (labels.has(p[2])) err(w, k, M(`${n.en}: label "${p[2]}" is repeated`, `${n.ru}: метка «${p[2]}» повторяется`));
          labels.add(p[2]);
        }
      });
    }
    function checkObject(w, obj, fields, ctx, parentKey, partial = false) {
      const pre = ctx ? M(`${ctx.en}: `, `${ctx.ru}: `) : M('', '');
      for (const [k, f] of Object.entries(fields)) {
        if (!(k in obj) || obj[k] === undefined) {
          if (f.required && !partial) err(w, parentKey || k, M(`${pre.en}missing required field "${k}"`, `${pre.ru}нет обязательного поля «${k}»`));
          continue;
        }
        if (obj[k] === null) { err(w, parentKey || k, M(`${pre.en}${k}: null is not written; remove the field`, `${pre.ru}${k}: null не пишут, уберите поле`)); continue; }
        checkField(w, parentKey || k, f, obj[k], ctx ? sub(ctx, fieldName(k, f)) : undefined);
      }
      for (const k of Object.keys(obj)) if (!Object.hasOwn(fields, k)) err(w, parentKey || k, M(`${pre.en}unknown field "${k}"`, `${pre.ru}неизвестное поле «${k}»`));
    }
    return checkObject;
  }

  function validateFields(name, obj, schema, partial = false) {
    const errors = [];
    const check = fieldChecker(schema, null, (w, field, m) => errors.push({ ...w, field, msg: m.en, ru: m.ru }));
    check({ file: schema.files[name].file }, obj, schema.files[name].fields, null, null, partial);
    return errors;
  }

  // { errors: [...], warnings: [...] }; each { file, id, field, msg, ru }. format() makes a line of one.
  function validate(col, schema) {
    const errors = [], warnings = [];
    const geo = schema.geometry;
    const where = (name, obj, i) => ({ file: schema.files[name].file, id: obj && typeof obj === 'object' && obj.id ? obj.id : (name === 'gateways' || name === 'stubs') && obj ? [obj.a, obj.b || (Array.isArray(obj.to) && obj.to.join(','))].filter(Boolean).join(' - ') : '#' + (i + 1) });
    const err = (w, field, m, extra) => errors.push(Object.assign({}, w, { field, msg: m.en, ru: m.ru }, extra));
    const warn = (w, field, m) => warnings.push(Object.assign({}, w, { field, msg: m.en, ru: m.ru }));
    const ids = {};
    for (const name of COLLECTIONS) {
      if (!Array.isArray(col[name])) { err({ file: schema.files[name].file, id: '' }, name, M('must be a list', 'должен быть список')); col = Object.assign({}, col, { [name]: [] }); }
      if (schema.files[name].fields.id) ids[name] = new Set(col[name].filter(o => o && typeof o.id === 'string').map(o => o.id));
    }
    const checkObject = fieldChecker(schema, ids, err);

    // fields of every object, ids unique
    for (const name of COLLECTIONS) {
      const spec = schema.files[name], seen = new Set();
      col[name].forEach((o, i) => {
        const w = where(name, o, i);
        if (!o || typeof o !== 'object' || Array.isArray(o)) { err(w, '', M('must be an object', 'должен быть объект')); return; }
        checkObject(w, o, spec.fields);
        if (spec.fields.id && typeof o.id === 'string') {
          if (seen.has(o.id)) err(w, 'id', M(`id "${o.id}" is repeated`, `id «${o.id}» повторяется`));
          seen.add(o.id);
        }
      });
    }
    // the standard factions (schema: files.factions.protected) cannot be removed: the game and the flags rely on them
    for (const id of schema.files.factions.protected || []) {
      if (!ids.factions.has(id)) err({ file: schema.files.factions.file, id }, 'id', M(`the standard faction "${id}" is missing; it cannot be removed`, `нет стандартной фракции «${id}»: её нельзя удалять`));
    }
    if (!ids.factions.has('independent')) err({ file: schema.files.factions.file, id: '' }, 'id', M('the faction "independent" is required: the map draws systems without a faction with it', 'нужна фракция «independent»: ею карта рисует системы без фракции'));
    // a territory is a faction's claim: the independents claim none
    col.territories.forEach((t, i) => {
      if (t && t.faction === 'independent') err(where('territories', t, i), 'faction', M('a territory cannot belong to the independents: pick a faction or make a new one', 'территория не может принадлежать независимым: выберите фракцию или создайте новую'));
    });

    // gateways: two different ends, each pair once
    const pairs = new Set();
    col.gateways.forEach((g, i) => {
      if (!g || typeof g !== 'object') return;
      const w = where('gateways', g, i);
      if (g.a === g.b) err(w, 'b', M('a gateway from a system to itself', 'гейтвей из системы в неё же'));
      const key = [g.a, g.b].sort().join('|');
      if (pairs.has(key)) err(w, 'a', M('this gateway already exists', 'такой гейтвей уже есть'));
      pairs.add(key);
    });
    const ends = new Set();
    col.stubs.forEach((s, i) => {
      if (!s || typeof s.a !== 'string' || !Array.isArray(s.to)) return;
      const key = keyOf('stubs', s);
      if (ends.has(key)) err(where('stubs', s, i), 'to', M('this dead-end gateway already exists', 'такой обрыв гейтвея уже есть'));
      ends.add(key);
    });

    // geometry; skipped where the fields are already broken
    const systems = col.systems.filter(s => s && typeof s.x === 'number' && typeof s.y === 'number' && typeof s.id === 'string');
    for (let i = 0; i < systems.length; i++) {
      for (let j = i + 1; j < systems.length; j++) {
        const a = systems[i], b = systems[j], d = +Math.hypot(a.x - b.x, a.y - b.y).toFixed(2);
        if (d < geo.minSystemDistance - 1e-9) err(where('systems', a), 'x', M(`closer than ${geo.minSystemDistance} to system "${b.id}" (${d})`, `ближе ${geo.minSystemDistance} к системе «${b.id}» (${d})`));
      }
    }
    // The renderer has 64 territory slots. Bound work before the quadratic intersection tests: each
    // frontier can stand for a long run of vertices, even in a very small submission.
    const tw = { file: schema.files.territories.file, id: '' };
    if (col.territories.length > 64) err(tw, '', M('at most 64 territories', 'не больше 64 территорий'));
    let rings = null;
    try {
      if (!errors.some(e => e.file === tw.file)) {
        rings = territoryRings(col, schema);
        const total = Object.values(rings).reduce((n, list) => list.reduce((sum, r) => sum + r.length, n), 0);
        if (total > 4096) {
          err(tw, 'points', M('at most 4096 expanded vertices across the map', 'не больше 4096 вершин на всей карте после разворота фронтиров'));
          rings = null;
        }
      }
    } catch (e) {
      if (!(e instanceof G.FrontierError)) throw e;
      err({ file: schema.files.territories.file, id: '' }, 'points', M(e.message, e.ru || e.message));
    }
    if (rings) {
      const T = col.territories;
      // labels that no frontier uses
      const used = new Set();
      for (const t of T) for (const r of [t.points, ...(t.holes || [])]) for (const p of r) if (G.isFollow(p)) { used.add(p.follow + '|' + p.from); used.add(p.follow + '|' + p.to); }
      for (const t of T) for (const r of [t.points, ...(t.holes || [])]) for (const p of r) {
        const l = G.labelOf(p);
        if (l && !used.has(t.id + '|' + l)) warn(where('territories', t), 'points', M(`label "${l}" is not used by any frontier`, `метка «${l}» не используется ни одним фронтиром`));
      }
      for (const t of T) {
        rings[t.id].forEach((r, k) => {
          const x = G.selfCrossings(r, 1);
          if (x.length) err(where('territories', t), k ? 'holes' : 'points', M(`${k ? 'hole ' + k : 'the outline'} crosses itself (edges ${x[0][0] + 1} and ${x[0][1] + 1})`, `${k ? 'вырез ' + k : 'контур'} пересекает сам себя (рёбра ${x[0][0] + 1} и ${x[0][1] + 1})`));
          if (k && !G.pointInRing(r[0], rings[t.id][0])) err(where('territories', t), 'holes', M(`hole ${k} lies outside the outline`, `вырез ${k} лежит вне контура`));
          else if (k && G.ringsMeet(r, rings[t.id][0])) err(where('territories', t), 'holes', M(`hole ${k} crosses the outline`, `вырез ${k} пересекает контур`));
          for (let j = 1; j < k; j++) {
            const q = rings[t.id][j];
            if (G.ringsMeet(r, q) || G.pointInRing(r[0], q) || G.pointInRing(q[0], r)) err(where('territories', t), 'holes', M(`holes ${j} and ${k} overlap`, `вырезы ${j} и ${k} накладываются`));
          }
        });
      }
      for (let i = 0; i < T.length; i++) {
        for (let j = i + 1; j < T.length; j++) {
          const A = T[i], B = T[j], ra = rings[A.id], rb = rings[B.id];
          let d = Infinity;
          for (const r1 of ra) for (const r2 of rb) d = Math.min(d, G.ringDistance(r1, r2).d);
          d = +d.toFixed(2);
          const inside = ra[0].some(p => G.pointInShape(p, rb)) || rb[0].some(p => G.pointInShape(p, ra));
          if (inside) err(where('territories', A), 'points', M(`overlaps territory "${B.id}"`, `перекрывается с территорией «${B.id}»`));
          else if (d < geo.gap - geo.gapTolerance) err(where('territories', A), 'points', M(`border closer than ${geo.gap} to territory "${B.id}" (${d})`, `граница ближе ${geo.gap} к территории «${B.id}» (${d})`));
        }
      }
      for (const s of systems) {
        let d = Infinity, near = null;
        for (const t of T) {
          const dt = G.distToRings([s.x, s.y], rings[t.id]);
          if (dt < d) { d = dt; near = t.id; }
        }
        d = +d.toFixed(2);
        if (d < geo.minBorderToSystem - 1e-9) err(where('systems', s), 'x', M(`closer than ${geo.minBorderToSystem} to the border of territory "${near}" (${d})`, `ближе ${geo.minBorderToSystem} к границе территории «${near}» (${d})`));
        const home = T.find(t => !t.dashed && G.pointInShape([s.x, s.y], rings[t.id]));
        if (home && home.faction !== s.faction && s.faction !== 'independent') warn(where('systems', s), 'faction', M(`a "${s.faction}" system in territory "${home.id}" (${home.faction})`, `система фракции «${s.faction}» на территории «${home.id}» (${home.faction})`));
      }
    }
    return { errors, warnings };
  }
  // one line of an error or a warning; lang 'en' (default) or 'ru'
  const format = (e, lang = 'en') => `${e.file}${e.id ? ' · ' + e.id : ''}${e.field ? ' · ' + e.field : ''}: ${lang === 'ru' && e.ru ? e.ru : e.msg}`;

  // ---------- older data ----------
  // Systems as written before the capital became a trait (2026-12-14): type "capital" (now "populated" + capital)
  // and "unknown-capital" ("unknown" + capital), and a stored `kind` (now derived). Drafts saved by the editor before
  // then come through this; a new collections object, the rest shared
  function upgrade(col) {
    if (!col || !Array.isArray(col.systems)) return col;
    const old = s => s && (s.kind !== undefined || s.type === 'capital' || s.type === 'unknown-capital');
    if (!col.systems.some(old)) return col;
    return Object.assign({}, col, { systems: col.systems.map(s => {
      if (!old(s)) return s;
      const n = Object.assign({}, s);
      if (n.type === 'capital') { n.type = 'populated'; n.capital = true; }
      if (n.type === 'unknown-capital') { n.type = 'unknown'; n.capital = true; }
      delete n.kind;
      return n;
    }) });
  }

  // ---------- what changed ----------
  // An object's key within its collection: the id; a gateway's two ends, in order; a stub's system and far end
  function keyOf(name, o) {
    if (!o || typeof o !== 'object') return '';
    if (name === 'gateways') return [o.a, o.b].sort().join('|');
    if (name === 'stubs') return o.a + '|' + (Array.isArray(o.to) ? o.to.join(',') : '');
    return String(o.id);
  }
  // The changes from `base` to `col`, per object and field: [{ name: collection, key, op: 'add' | 'remove' |
  // 'change', from: object in base, to: object in col, fields: [{ field, from, to }] }] (fields of a change only;
  // a value left out is undefined). The order: collections as COLLECTIONS, objects in col's order, removed ones last.
  // A collection kept in file order (the factions: the legend's order) whose objects present in both versions come
  // in another order gets one more entry { name, key: '', op: 'order', from: [keys in base], to: [keys in col] }.
  // The editor's «что изменено» and, later, the change set a submission carries
  function diff(base, col, schema) {
    const out = [];
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    for (const name of COLLECTIONS) {
      const fields = Object.keys(schema.files[name].fields);
      const was = new Map((base[name] || []).map(o => [keyOf(name, o), o]));
      const now = new Map((col[name] || []).map(o => [keyOf(name, o), o]));
      for (const [key, o] of now) {
        const b = was.get(key);
        if (!b) { out.push({ name, key, op: 'add', from: null, to: o, fields: [] }); continue; }
        if (b === o) continue;
        const keys = fields.concat(Object.keys(o).filter(k => !fields.includes(k)), Object.keys(b).filter(k => !fields.includes(k) && !(k in o)));
        const ch = keys.filter(k => !same(b[k], o[k])).map(k => ({ field: k, from: b[k], to: o[k] }));
        if (ch.length) out.push({ name, key, op: 'change', from: b, to: o, fields: ch });
      }
      for (const [key, b] of was) if (!now.has(key)) out.push({ name, key, op: 'remove', from: b, to: null, fields: [] });
      if (schema.files[name].order === 'file') {
        const a = [...was.keys()].filter(k => now.has(k)), c = [...now.keys()].filter(k => was.has(k));
        if (a.join('\n') !== c.join('\n')) out.push({ name, key: '', op: 'order', from: [...was.keys()], to: [...now.keys()], fields: [] });
      }
    }
    return out;
  }

  // What happened to the vertices of one ring (a territory's `points` or a hole) between two versions, for a change
  // list that reads as words rather than as two lists of numbers: { moved, added, removed, frontiers (follow elements
  // changed), followed, parted (the masters of follow elements added, removed: ids), labelsAdded, labelsRemoved }.
  // Elements equal in both are matched in order (the longest common subsequence); between two matched ones, an element
  // gone and one come in its place count as a vertex moved, unless only its label changed. The vertices a new follow
  // element took the place of are not counted as removed, nor those a removed one became as added
  function ringChanges(from, to) {
    const a = (Array.isArray(from) ? from : []).map(p => JSON.stringify(p));
    const b = (Array.isArray(to) ? to : []).map(p => JSON.stringify(p));
    const n = a.length, m = b.length;
    const L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const out = { moved: 0, added: 0, removed: 0, frontiers: 0, followed: [], parted: [], labelsAdded: [], labelsRemoved: [] };
    let gone = [], come = [];
    const settle = () => { // one gap between matched elements
      const left = come.filter(G.isFollow).map(p => p.follow), parted = [];
      for (const id of gone.filter(G.isFollow).map(p => p.follow)) {
        const k = left.indexOf(id);
        if (k >= 0) { left.splice(k, 1); out.frontiers++; } else parted.push(id);
      }
      out.followed.push(...left); out.parted.push(...parted);
      const vg = gone.filter(p => !G.isFollow(p));
      const vc = come.filter(p => !G.isFollow(p)).filter(q => { // a vertex that only got or lost a label stays
        const k = vg.findIndex(p => Array.isArray(p) && Array.isArray(q) && p[0] === q[0] && p[1] === q[1]);
        if (k < 0) return true;
        vg.splice(k, 1);
        return false;
      });
      out.moved += Math.min(vg.length, vc.length);
      if (!left.length) out.removed += Math.max(0, vg.length - vc.length);
      if (!parted.length) out.added += Math.max(0, vc.length - vg.length);
      gone = []; come = [];
    };
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[i] === b[j]) { settle(); i++; j++; }
      else if (j >= m || (i < n && L[i + 1][j] >= L[i][j + 1])) gone.push(from[i++]);
      else come.push(to[j++]);
    }
    settle();
    const labels = r => (Array.isArray(r) ? r : []).map(G.labelOf).filter(Boolean);
    const la = labels(from), lb = labels(to);
    out.labelsAdded = lb.filter(l => !la.includes(l));
    out.labelsRemoved = la.filter(l => !lb.includes(l));
    return out;
  }

  // ---------- loading ----------
  // base: the folder of the data files, with a trailing slash (data/ on the site, a raw.githubusercontent.com
  // address for another version). Resolves to { schema, col }.
  async function load(base, fetchFn = fetch) {
    const get = async name => {
      const r = await fetchFn(base + name, { cache: 'no-cache' });
      if (!r.ok) throw new Error(`${base}${name}: ${r.status}`);
      return r.json();
    };
    const [schema, ...parts] = await Promise.all(['schema.json', ...FILES].map(get));
    return { schema, col: fromFiles(Object.fromEntries(FILES.map((f, i) => [f, parts[i]])), schema) };
  }

  return {
    COLLECTIONS, FILES, cleanText, normalizeWiki, wikiUrl, fromFiles, canonical, toFiles, territoryRings, assemble,
    validate, validateFields, format, load, markerKind, upgrade, wikiLinks, wikiPage, wikiPages, wikiRedirected, wikiKept, checkWiki, keyOf, diff, len,
    ringChanges,
  };
});
