'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../js/submission.js');
const G = require('../js/geometry.js');
const { MapData: MD, col: base, schema, texts } = require('./fixture.js');
const sha = 'a'.repeat(40), head = 'b'.repeat(40);
const cl = { author: 'Lore', title: '', lines: [{ tag: 'tweak', text: 'Изменена карта' }] };
const copy = () => structuredClone(base);
const files = c => MD.toFiles(c, schema);
const create = c => S.create(base, c, sha, cl, schema);
const roundtrip = c => S.apply(base, S.parse(S.encode(create(c)), schema), schema);
const merge = (a, t, resolutions) => S.merge(base, a, t, schema, resolutions);
const addedFaction = id => ({ ...base.factions[0], id, name: id, color: '#eeffff' });
const swap = (arr, i, j) => { [arr[i], arr[j]] = [arr[j], arr[i]]; };

test('the current map round-trips byte for byte through the editor format', () => {
  const live = require('../tools/lib.js').readData();
  const sub = S.create(live.col, live.col, sha, cl, schema);
  assert.deepEqual(files(S.apply(live.col, S.parse(S.encode(sub), schema), schema)), live.texts);
});

test('all four files are reproduced byte for byte, including additions, removals and field deletion', () => {
  const col = copy();
  col.factions.splice(2, 0, addedFaction('new-a'), addedFaction('new-b'));
  col.territories[0].name = 'Updated territory';
  col.systems.push({ id: 'new', name: 'New', x: 1, y: 1, type: 'empty', mult: 1, label: 'a', faction: 'new-a' });
  delete col.systems[0].ru;
  col.systems[0].worlds = [{ name: 'Мир', wiki: 'Тиамат' }];
  col.gateways.shift();
  col.gateways.push({ a: 'new', b: base.systems[0].id, kind: 'closed' });
  col.stubs[0].to = [0, 5];
  col.stubs.push({ a: 'new', to: [0.01, 42], kind: 'working' });
  const sub = create(col);
  assert.equal(sub.changes.systems.change[0][1].ru, null);
  assert.deepEqual(sub.changes.factions.order, col.factions.map(f => f.id));
  assert.deepEqual(files(roundtrip(col)), files(col));
  assert.deepEqual(files(base), texts);
  assert.deepEqual(files(roundtrip(base)), texts);
});

test('full SHAs, no local changelog metadata, prose, ordinary code and attachments ignored', () => {
  const draft = { ...cl, lines: [{ tag: 'tweak', text: ' Исправлены   описания ', src: 'internal-id', auto: true }] };
  const sub = S.create(base, base, sha, draft, schema, head);
  const block = S.encode(sub);
  assert.equal(sub.base, sha);
  assert.equal(sub.head, head);
  assert.deepEqual(sub.changelog.lines, [{ tag: 'tweak', text: 'Исправлены описания' }]);
  assert.equal(S.parse('Any unrelated Issue', schema), null);
  assert.equal(S.parse(null, schema), null);
  const human = 'hello\n![image](https://example.com/image.jpg)\n\x60\x60\x60json\n{}\n\x60\x60\x60';
  const body = [human, block, human].join('\n').replaceAll('\n', '\r\n');
  assert.deepEqual(S.parse(body, schema), sub);
  assert.throws(() => S.create(base, base, sha.slice(0, 7), draft, schema));
  assert.throws(() => S.create(base, base, sha, draft, schema, 'main'));
});

test('ambiguous, malformed, oversized and nested blocks fail closed', () => {
  const block = S.encode(create(base));
  const invalid = [
    block + '\n' + block, block + '\n' + S.MARKER, block.replace(':v1', ':v9'), block.slice(0, -1),
    block.replace('"version":1', '"version":0,"version":1'), block.replace('"changes":{}', '"changes":{"__proto__":{}}'),
    block.replace('"changes":{}', '"changes":' + '['.repeat(8000) + ']'.repeat(8000)),
    block.replace('"version":1', '"version":2'), block + 'a'.repeat(65536),
  ];
  for (const body of invalid) assert.throws(() => S.parse(body, schema), e => !!e.ru);
});

test('only allowlisted operations, types, lengths, keys and nested fields pass the reader', () => {
  const sub = create(base);
  const key = base.systems[0].id;
  const change = patch => ({ systems: { change: [[key, patch]] } });
  for (const changes of [
    { '../other': {} }, { 'schema.json': {} }, { systems: { rename: [key] } },
    { stubs: { order: ['something'] } }, { territories: { remove: ['../../tools'] } },
    change({ id: 'renamed' }), change({ x: null }), change({ x: -1 }), change({ capital: false }),
    change({ unknown: 'value' }), change({ name: 7 }), change({ desc: 'a'.repeat(241) }),
    change({ worlds: [{ name: 'New', x: 0 }] }), change({ worlds: [{}] }), change({ worlds: [{ constructor: true }] }),
    { systems: { add: [{ name: 'New' }] } }, { systems: { ...change({ x: 1 }).systems, remove: [key] } },
    { factions: { add: [addedFaction('new')] } }, { factions: { order: ['scg', 'scg'] } },
    { gateways: { remove: ['system|system'] } }, { stubs: { remove: ['abc|0,-3'] } },
  ]) {
    assert.throws(() => S.parse(S.encode({ ...sub, changes }), schema), JSON.stringify(changes));
    assert.throws(() => S.apply(base, { ...sub, changes }, schema));
  }
  assert.throws(() => S.parse(S.encode({ ...sub, file: 'tools/build.js' }), schema));
  assert.throws(() => S.parse(S.encode({ ...sub, path: 'data/systems.json' }), schema));
});

test('changelog uses the supplied tag list, rejects sample-only and control text', () => {
  const log = text => ({ ...cl, lines: [{ tag: 'tweak', text }] });
  for (const text of ['tweaked a few things', 'a', 'Line\n#1', '/🆑', '@login', 'Hi #5', 'https://example.com', '/merge', 'x'.repeat(1001)]) {
    assert.throws(() => S.validateChangelog(log(text)));
  }
  assert.throws(() => S.validateChangelog({ ...cl, author: '' }));
  assert.throws(() => S.validateChangelog({ ...cl, title: '<details>' }));
  assert.throws(() => S.validateChangelog({ ...cl, lines: [] }));
  const tags = { tags: ['newtag'], defaults: ['new example'] };
  const custom = { ...cl, lines: [{ tag: 'newtag', text: 'My text' }] };
  const sub = S.create(base, base, sha, custom, schema, null, tags);
  const block = S.encode(sub);
  assert.throws(() => S.parse(block, schema));
  assert.throws(() => S.apply(base, sub, schema));
  assert.deepEqual(files(S.apply(base, S.parse(block, schema, tags), schema, tags)), texts);
  custom.lines[0].text = 'new example';
  assert.throws(() => S.validateChangelog(custom, tags));
});

test('apply checks base-dependent edits, cross-references and whole-map geometry', () => {
  const sub = create(base);
  const key = base.systems[0].id;
  for (const changes of [
    { factions: { order: ['scg'] } }, { systems: { remove: ['missing'] } }, { systems: { add: [base.systems[0]] } },
    { stubs: { change: [[MD.keyOf('stubs', base.stubs[0]), { to: [42, 42] }]] } },
    { systems: { change: [[key, { faction: 'missing' }]] } },
    { systems: { change: [[key, { x: base.systems[1].x, y: base.systems[1].y }]] } },
    { territories: { change: [[base.territories[0].id, { points: [[1, 1], [1, 2], { follow: 'constructor', from: 'a', to: 'b' }] }]] } },
  ]) {
    assert.throws(() => S.apply(base, { ...sub, changes }, schema), e => !!e.ru);
  }
  const col = copy();
  col.stubs.push({ ...col.stubs[0], kind: 'closed' });
  assert.ok(MD.validate(col, schema).errors.some(e => /dead-end gateway/.test(e.msg)));
  assert.throws(() => create(col));
  assert.throws(() => merge(col, base));
});

test('map validation bounds quadratic geometry work and retains the original full intersection API', () => {
  const col = copy();
  col.territories[0].points = Array.from({ length: 4097 }, () => [0, 0]);
  assert.ok(MD.validate(col, schema).errors.some(e => /4096/.test(e.msg)));
  const pentagram = [[0, 0], [4, 3], [0, 3], [4, 0], [2, 5]];
  assert.ok(G.selfCrossings(pentagram).length > 1);
  assert.deepEqual(G.selfCrossings(pentagram, 1), G.selfCrossings(pentagram).slice(0, 1));
});

test('merge agrees on the same edits, combines independent fields and preserves undefined as deletion', () => {
  const a = copy(), t = copy();
  a.systems[0].name = t.systems[0].name = 'New';
  a.systems[0].desc = 'Added information';
  delete t.systems[0].ru;
  t.factions[0].name = 'Updated';
  const { col, conflicts } = merge(a, t);
  assert.deepEqual(conflicts, []);
  assert.equal(col.systems[0].name, 'New');
  assert.equal(col.systems[0].desc, a.systems[0].desc);
  assert.ok(!Object.hasOwn(col.systems[0], 'ru'));
  assert.equal(col.factions[0].name, 'Updated');
  assert.deepEqual(files(merge(col, col).col), files(col));
  assert.deepEqual(files(roundtrip(col)), files(col));
});

test('field, position, delete/edit and add/add conflict choices preserve unrelated changes', () => {
  const a = copy(), t = copy();
  a.systems[0].x += 0.1;
  t.systems[0].y += 0.2;
  t.systems[0].name = 'Other';
  a.systems[0].name = 'Mine';
  a.systems[0].desc = 'Keep this';
  a.gateways.shift();
  t.gateways[0].kind = 'unstable';
  a.factions.push(addedFaction('test'));
  t.factions.push({ ...addedFaction('test'), name: 'Other' });
  const { col, conflicts } = merge(a, t);
  assert.deepEqual(conflicts.map(e => e.field), ['object', 'name', 'position', 'object']);
  assert.deepEqual(files(col), files(a));
  assert.deepEqual(conflicts[2].theirs, [t.systems[0].x, t.systems[0].y]);
  const result = merge(a, t, conflicts.map(() => 'theirs'));
  assert.deepEqual(result.conflicts, conflicts);
  t.systems[0].desc = 'Keep this';
  assert.deepEqual(files(result.col), files(t));
});

test('legend order merges independent insertions and swaps, conflicting reorder needs a choice', () => {
  const a = copy(), t = copy();
  a.factions.splice(1, 0, addedFaction('a'));
  t.factions.splice(3, 0, addedFaction('b'));
  swap(a.factions, 6, 7);
  swap(t.factions, 9, 10);
  const { col, conflicts } = merge(a, t);
  assert.deepEqual(conflicts, []);
  const expected = copy().factions;
  swap(expected, 5, 6);
  swap(expected, 8, 9);
  expected.splice(3, 0, addedFaction('b'));
  expected.splice(1, 0, addedFaction('a'));
  assert.deepEqual(col.factions, expected);
  assert.deepEqual(files(roundtrip(col)), files(col));
  const x = copy(), y = copy();
  swap(x.factions, 0, 1);
  swap(y.factions, 1, 2);
  assert.equal(merge(x, y).conflicts[0].field, 'order');
  assert.deepEqual(merge(x, y).col.factions, x.factions);
  assert.deepEqual(merge(x, y, { 0: 'theirs' }).col.factions, y.factions);
  y.factions.push(addedFaction('b'));
  assert.deepEqual(merge(x, y).col.factions, [...x.factions, addedFaction('b')]);
});

test('lore containing marker text is data, never a second submission', () => {
  const col = copy();
  col.systems[0].desc = 'Тест ' + S.MARKER;
  assert.deepEqual(files(roundtrip(col)), files(col));
});

test('resolving a faction deletion never shifts choices on other conflicts', () => {
  const initial = copy();
  initial.factions.splice(1, 0, addedFaction('custom'));
  const a = structuredClone(initial), t = structuredClone(initial);
  a.factions[1].name = 'Renamed';
  t.factions.splice(1, 1);
  swap(t.factions, 0, 1);
  a.systems[0].name = 'Mine';
  t.systems[0].name = 'Other';
  const before = S.merge(initial, a, t, schema);
  assert.deepEqual(before.conflicts.map(c => c.field), ['object', 'order', 'name']);
  const after = S.merge(initial, a, t, schema, ['theirs', 'ours', 'theirs']);
  assert.deepEqual(after.conflicts, before.conflicts);
  assert.equal(after.col.systems[0].name, 'Other');
  assert.ok(!after.col.factions.some(f => f.id === 'custom'));
});
