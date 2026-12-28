'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { schema, col: base } = require('./fixture.js');
const MC = require('../js/changes.js');

const edit = fn => { const c = structuredClone(base); fn(c); return c; };
const describe = (a, b, opts) => MC.describe(a, b, schema, opts);
const head = e => [e.sign, e.kind, e.title, e.verb].join(' ');
const terr = (id, points, more) => ({ id, name: id.toUpperCase(), faction: 'gcc', points, ...more });

test('added and removed objects of every collection: titles, gender of the verb, details', () => {
  const col = edit(c => {
    c.factions.push({ id: 'new-fac', name: 'Новая', full: 'Новая фракция', color: '#112233', desc: 'Текст' });
    c.territories.push(terr('far', [[500, 500], [600, 500], [600, 600]], { dashed: true, wiki: 'Статья' }));
    c.systems.push({ id: 'vega', name: 'Vega', faction: 'new-fac', type: 'dead', mult: 2, label: 'b', x: 700, y: 710.5, capital: true });
    c.gateways.push({ a: 'sol', b: 'vega', kind: 'closed' });
    c.stubs.push({ a: 'vega', to: [900, 10], kind: 'unstable', note: 'в пустоту' });
  });
  const added = describe(base, col);
  assert.deepEqual(added.map(head), ['+ Фракция Новая добавлена', '+ Территория FAR добавлена', '+ Система Vega добавлена',
    '+ Гейтвей sol - Vega добавлен', '+ Обрывающийся гейтвей Vega → (900, 10) добавлен']);
  // only a territory says something about itself in rows: the editor shows no more than that
  assert.deepEqual(added.map(e => e.rows), [[], [{ label: 'Новая', text: 'gcc · вершин: 3 · пунктир' }], [], [], []]);
  const details = e => e.details.map(d => d.label + ': ' + d.text);
  assert.deepEqual(details(added[1]), ['id: far', 'Статья вики: Статья']);
  assert.deepEqual(details(added[2]), ['id: vega', 'Фракция: Новая', 'Тип: мёртвая', 'Кратность звезды: двойная', 'Столица: да',
    'Подпись: a над, b под: под системой', 'Положение: (700, 710.5)']);
  assert.deepEqual(details(added[4]), ['Статус: нестабильный', 'Подпись: в пустоту']);

  const removed = describe(col, base, { review: true });
  assert.deepEqual(removed.map(head), ['− Фракция Новая удалена', '− Территория FAR удалена', '− Система Vega удалена',
    '− Гейтвей sol - Vega удалён', '− Обрывающийся гейтвей Vega → (900, 10) удалён']);
  assert.equal(removed[1].rows[0].label, 'Была');
  assert.ok(details(removed[2]).includes('Фракция: Новая'), 'a removed object is named by the base');
  assert.equal(describe(col, base)[3].title, 'sol - vega', 'the editor keeps showing the id');
});

test('changed fields: values by name, x and y as one move, no details', () => {
  const [sys, gw, stub] = describe(base, edit(c => {
    Object.assign(c.systems[1], { x: 160, faction: 'gcc', type: 'blackhole', dyson: true, worlds: [{ name: 'Земля', wiki: 'Земля' }, { name: 'Марс' }] });
    c.gateways[0].kind = 'unstable';
    c.stubs[0].note = 'край';
  }));
  assert.equal(head(sys), '~ Система sol изменена');
  assert.deepEqual(sys.details, []);
  assert.deepEqual(sys.rows, [
    { label: 'Фракция', from: 'scg', to: 'gcc' },
    { label: 'Тип', from: 'заселённая', to: 'чёрная дыра' },
    { label: 'Сфера Дайсона', from: 'нет', to: 'да' },
    { label: 'Заселённые миры', from: '(пусто)', to: 'Земля [Земля] • Марс' },
    { label: 'Положение', from: '(150, 120)', to: '(160, 120)' },
  ]);
  assert.deepEqual([head(gw), gw.rows], ['~ Гейтвей a-centauri - sol изменён', [{ label: 'Статус', from: 'рабочий', to: 'нестабильный' }]]);
  assert.deepEqual([head(stub), stub.rows], ['~ Обрывающийся гейтвей sol → (300, 180) изменён', [{ label: 'Подпись', from: '(пусто)', to: 'край' }]]);
});

test('a change at the end of a long text is visible in a review', () => {
  const long = 'а'.repeat(200), was = edit(c => { c.systems[0].desc = long + ' да'; }), now = edit(c => { c.systems[0].desc = long + ' нет'; });
  const row = opts => describe(was, now, opts)[0].rows[0];
  assert.equal(row().from, row().to);
  assert.deepEqual(row({ review: true }), { label: 'Описание', from: long + ' да', to: long + ' нет' });
});

test('a review never shows a change as two equal values, nor hides a character', () => {
  const row = (a, b) => describe(edit(c => Object.assign(c.systems[0], a)), edit(c => Object.assign(c.systems[0], b)), { review: true })[0];
  const { from, to } = row({ worlds: [{ name: 'Кьюиг', wiki: 'Кьюиг' }] }, { worlds: [{ name: 'Кьюиг [Кьюиг]' }] }).rows[0];
  assert.deepEqual([from, to], ['[{"name":"Кьюиг","wiki":"Кьюиг"}]', '[{"name":"Кьюиг [Кьюиг]"}]']);
  const aff = row({ aff: ['A', 'B'] }, { aff: ['A / B'] }).rows[0];
  assert.deepEqual([aff.from, aff.to], ['["A","B"]', '["A / B"]']);
  const named = row({ name: 'Sirius' }, { name: '\u202eSir\u200bius' });
  assert.equal(named.title, '⟨U+202E⟩Sir⟨U+200B⟩ius');
  assert.deepEqual(named.rows, [{ label: named.rows[0].label, from: 'Sirius', to: '⟨U+202E⟩Sir⟨U+200B⟩ius' }]);
});

test('a new faction says where it stands in the legend', () => {
  const [e] = describe(base, edit(c => { c.factions.unshift({ id: 'new-fac', name: 'Н', full: 'Н', color: '#112233', desc: 'Т' }); }));
  assert.deepEqual(e.details.at(-1), { label: 'Место в легенде', text: `1 из ${base.factions.length + 1}` });
});

test('the order of factions is one entry with both legends', () => {
  const [e, ...rest] = describe(base, edit(c => { c.factions.reverse(); }));
  const names = base.factions.map(f => f.name);
  assert.equal(rest.length, 0);
  assert.equal(head(e), '↕ Фракции порядок в легенде изменён');
  assert.deepEqual(e.rows, [{ label: 'Порядок', from: names.join(' · '), to: names.slice().reverse().join(' · ') }]);
});

test('borders in words: vertices, holes, dashes, a follower tied and parted', () => {
  const tied = edit(c => {
    c.territories[0].points = [[50, 50], [250, 50, 'n'], [250, 250, 's'], [50, 250]];
    c.territories.push(terr('east', [[400, 250], [254, 250], { follow: 'core', from: 'n', to: 's' }, [254, 50], [400, 50]]));
  });
  const loose = structuredClone(tied);
  loose.territories[1].points.splice(2, 1);
  loose.territories[0].points = base.territories[0].points;
  const text = (a, b) => describe(a, b).map(e => e.rows.map(r => r.label + ': ' + r.text));
  assert.deepEqual(text(loose, tied), [['Граница: её теперь повторяет «EAST», метки привязки: n, s'], ['Граница: теперь повторяет границу «Core»']]);
  assert.deepEqual(text(tied, loose), [['Граница: «EAST» отделена от неё, убраны метки n, s'], ['Граница: отделена от «Core»']]);
  assert.deepEqual(text(base, edit(c => {
    Object.assign(c.territories[0], { points: [[55, 50], [250, 55], [250, 250], [50, 250], [40, 150]], holes: [[[90, 200], [95, 200], [95, 210]]], dashed: true });
  })), [['Граница: теперь пунктирная', 'Граница: 2 вершины сдвинуты, 1 вершина добавлена', 'Вырезы: добавлен 1 вырез']]);
});
