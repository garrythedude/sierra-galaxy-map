/* Galactic map of SierraBay12: what a change says in words: MapData.diff()'s entries with their titles, verbs and
   rows «было → стало», in Russian. One copy for the editor's panel «Изменения» and the review of a version
   (js/review-data.js). No DOM: whoever shows the words puts them into the page as text.

   Works as a classic script (window.MapChanges, needs js/geometry.js and js/data.js before it) and as a CommonJS
   module. */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./geometry.js'), require('./data.js'));
  else root.MapChanges = factory(root.MapGeometry, root.MapData);
})(typeof self !== 'undefined' ? self : this, function (GEO, MD) {
  'use strict';

  const KIND_RU = { working: 'рабочий', closed: 'закрытый', unstable: 'нестабильный' };
  const TYPE_RU = {
    populated: 'заселённая', empty: 'пустая', known: 'известная', dead: 'мёртвая', blackhole: 'чёрная дыра',
    gestalt: 'гештальт', unknown: 'местоположение неизвестно',
  };
  const MULT_RU = { 1: 'одиночная', 2: 'двойная', 3: 'тройная' };
  const LABEL_RU = { a: 'над системой', b: 'под системой' };
  const COLL_RU = { systems: 'Система', gateways: 'Гейтвей', stubs: 'Обрывающийся гейтвей', factions: 'Фракция', territories: 'Территория' };
  const SIGN = { add: '+', remove: '−', change: '~', order: '↕' };
  const VERB = { add: 'добавлен', remove: 'удалён', change: 'изменён', order: 'изменён' };
  const VERB_F = { add: 'добавлена', remove: 'удалена', change: 'изменена' };
  const FEM = new Set(['systems', 'factions', 'territories']);

  const plural = (n, one, few, many) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many);
  // a territory's rings as stored, the outline first
  const ringsOf = t => [t.points, ...(t.holes || [])];
  // territory id's followers in a version of the data (ids)
  const followersIn = (col, id) => col.territories.filter(t => t.id !== id && ringsOf(t).some(r => r.some(p => GEO.isFollow(p) && p.follow === id))).map(t => t.id);

  // Characters that show nothing or turn the text around (zero-width, bidi controls) as ⟨U+200B⟩: a name that differs
  // by one of them must not look the same
  const visible = s => s.replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, ch => `⟨U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`);

  // The words for the changes between two versions (collections). opts.review: for somebody who did not make the
  // changes. Long texts are then not cut (a change near the end of a description must be seen), and what is gone is
  // named by the base (a removed gateway whose system went with it); the editor shows the id there. Two values that
  // read the same are shown as the file has them, invisible characters by their codes
  function words(base, col, schema, opts = {}) {
    const byId = c => Object.fromEntries(['systems', 'factions', 'territories'].map(n => [n, new Map(c[n].map(o => [o.id, o]))]));
    const was = byId(base), now = byId(col), before = opts.review ? was : now;
    const nameOf = (name, id, at) => (at[name].get(id) || { name: id }).name;
    const labelOf = (name, k) => { const f = schema.files[name].fields[k]; return (f && (f.labelRu || f.label)) || k; };
    const terrNameAny = id => { const t = now.territories.get(id) || was.territories.get(id); return t ? t.name || t.id : id; };
    const namesRu = ids => [...new Set(ids)].map(id => `«${terrNameAny(id)}»`).join(', ');
    const at = p => `(${p.join(', ')})`;

    const valueText = v => {
      if (v === undefined) return '(пусто)';
      if (typeof v === 'string') return v.length > 120 && !opts.review ? v.slice(0, 117) + '…' : v;
      if (Array.isArray(v) && v.length && typeof v[0] === 'object') return v.map(w => w.name + (w.wiki ? ` [${w.wiki}]` : '')).join(' • ');
      if (Array.isArray(v)) return v.join(v.every(x => typeof x === 'number') ? ', ' : ' / ');
      if (v === true) return 'да';
      return String(v);
    };
    function entryTitle(e) {
      if (e.op === 'order') return 'порядок в легенде';
      const o = e.to || e.from, ver = e.to ? now : before;
      if (e.name === 'gateways') return `${nameOf('systems', o.a, ver)} - ${nameOf('systems', o.b, ver)}`;
      if (e.name === 'stubs') return `${nameOf('systems', o.a, ver)} → ${at(o.to)}`;
      return o.name || o.id;
    }
    // a field's value as the editor names it: Russian names of enum values, factions and systems by name, flags yes/no
    function valueRu(name, k, v, ver = now) {
      const f = schema.files[name] && schema.files[name].fields[k];
      if (f && f.type === 'flag') return v ? 'да' : 'нет';
      if (v === undefined) return '(пусто)';
      if (f && f.type === 'ref') return nameOf(f.to, v, ver);
      if (f && f.type === 'enum') {
        const names = k === 'type' ? TYPE_RU : k === 'mult' ? MULT_RU : k === 'label' ? LABEL_RU : k === 'kind' ? KIND_RU : null;
        if (names && names[v] !== undefined) return names[v];
      }
      return valueText(v);
    }

    // A border's change in words: «3 вершины сдвинуты, 1 вершина добавлена» (MapData.ringChanges); holes the same,
    // added or removed holes by count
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
    // the double lines along territory id that came or went between the versions: «теперь её повторяет «…»»
    function leadWords(id) {
      const a = followersIn(base, id), b = followersIn(col, id), out = [];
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
    const terrSummary = (t, ver) => `${nameOf('factions', t.faction, ver)} · вершин: ${(t.points || []).filter(GEO.isVertex).length}${t.holes ? ` · вырезов: ${t.holes.length}` : ''}${t.dashed ? ' · пунктир' : ''}`;

    // «было → стало» of an entry: { label, from, to }, or { label, text } where words say it better
    function rowsOf(e) {
      if (e.op === 'order') { // the factions' order: the legend before and after
        const names = keys => keys.map(k => (now.factions.get(k) || was.factions.get(k) || { name: k }).name).join(' · ');
        return [{ label: 'Порядок', from: names(e.from), to: names(e.to) }];
      }
      if (e.op !== 'change') {
        if (e.name !== 'territories') return [];
        return [e.op === 'add' ? { label: 'Новая', text: terrSummary(e.to, now) } : { label: 'Была', text: terrSummary(e.from, before) }];
      }
      const rows = [];
      for (const { field, from, to } of e.fields) {
        if (field === 'x' || field === 'y') continue;
        if (e.name === 'territories' && (field === 'points' || field === 'holes')) { // in words, not two lists of numbers
          rows.push({ label: field === 'points' ? 'Граница' : 'Вырезы', text: borderWords(field, from, to, e.key) });
        } else if (e.name === 'territories' && field === 'dashed') rows.push({ label: 'Граница', text: to ? 'теперь пунктирная' : 'теперь сплошная' });
        else {
          const row = { label: labelOf(e.name, field), from: valueRu(e.name, field, from, before), to: valueRu(e.name, field, to) };
          if (opts.review && row.from === row.to) Object.assign(row, { from: JSON.stringify(from) || '(пусто)', to: JSON.stringify(to) || '(пусто)' });
          rows.push(row);
        }
      }
      // x and y read as one move
      if (e.fields.some(f => f.field === 'x' || f.field === 'y')) rows.push({ label: 'Положение', from: at([e.from.x, e.from.y]), to: at([e.to.x, e.to.y]) });
      return rows;
    }
    // An added or removed object's own fields, { label, text } each, for who sees it for the first time. Left out:
    // what the title says (the name, a gateway's ends), and a territory's faction, border and dashes (its row has them)
    function detailsOf(e) {
      if (e.op !== 'add' && e.op !== 'remove') return [];
      const o = e.to || e.from, ver = e.to ? now : before, out = [];
      const said = e.name === 'territories' ? ['name', 'faction', 'dashed', 'points', 'holes'] : e.name === 'gateways' || e.name === 'stubs' ? ['a', 'b', 'to'] : ['name'];
      for (const k of Object.keys(schema.files[e.name].fields)) {
        if (o[k] === undefined || said.includes(k) || k === 'y') continue;
        if (k === 'x') out.push({ label: 'Положение', text: at([o.x, o.y]) });
        else out.push({ label: labelOf(e.name, k), text: valueRu(e.name, k, o[k], ver) });
      }
      if (e.name === 'factions') {
        const all = (e.to ? col : base).factions;
        out.push({ label: 'Место в легенде', text: `${all.indexOf(o) + 1} из ${all.length}` });
      }
      return out;
    }
    const shown = opts.review ? visible : s => s;
    const shownRow = r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, shown(v)]));
    const entry = e => Object.assign({}, e, {
      kind: e.op === 'order' ? 'Фракции' : COLL_RU[e.name],
      title: shown(entryTitle(e)),
      sign: SIGN[e.op],
      verb: (FEM.has(e.name) && VERB_F[e.op]) || VERB[e.op],
      rows: rowsOf(e).map(shownRow),
      details: detailsOf(e).map(shownRow),
    });
    return { entry, entryTitle, valueRu, labelOf, terrNameAny, namesRu };
  }

  // The changes from `base` to `col` in words, in MapData.diff()'s order: its entries (name, key, op, from, to,
  // fields) with kind, title, sign, verb, rows [{ label, from, to } | { label, text }] and details [{ label, text }]
  // (detailsOf(); empty unless the object was added or removed). opts: see words()
  function describe(base, col, schema, opts) {
    const w = words(base, col, schema, opts);
    return MD.diff(base, col, schema).map(w.entry);
  }

  return { describe, words, visible, plural, followersIn, ringsOf, KIND_RU, TYPE_RU, MULT_RU, COLL_RU };
});
