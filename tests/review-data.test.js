'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { MapData: MD, schema, col } = require('./fixture.js');
const RD = require('../js/review-data.js');
const RAW = 'https://raw.githubusercontent.com/garrythedude/sierra-galaxy-map/';
const sha = 'a1'.repeat(20);

// the fixture with a second territory that follows the first one's right side
const base = structuredClone(col);
base.territories[0].points = [[50, 50], [250, 50, 'n'], [250, 250, 's'], [50, 250]];
base.territories.push({ id: 'east', name: 'East', faction: 'gcc', points: [[400, 250], [254, 250], { follow: 'core', from: 'n', to: 's' }, [254, 50], [400, 50]] });
const edit = fn => { const c = structuredClone(base); fn(c); return c; };

// fetch over versions { ref: collections or { file: text, status or function } }; `calls` collects the addresses
function stub(versions, calls = []) {
  return async (url, opts) => {
    calls.push(url);
    assert.equal(opts.credentials, 'omit');
    assert.equal(opts.cache, 'no-cache');
    assert.ok(url.startsWith(RAW), url);
    const [ref, file] = url.slice(RAW.length).split('/data/'), v = versions[ref];
    if (!v) return new Response('404: Not Found', { status: 404 });
    const a = v.systems ? MD.toFiles(v, schema)[file] : v[file];
    if (typeof a === 'function') return a(opts);
    return typeof a === 'number' ? new Response('', { status: a }) : new Response(a);
  };
}
const load = (now, was = base) => RD.load({ ref: 'edit/7', diff: 'main' }, schema, stub({ 'edit/7': now, main: was }));
// broken versions: the message is Russian, names the version and matches
const refuses = (promise, re) => assert.rejects(promise, e => {
  assert.match(e.message, re);
  assert.match(e.message, /^Версия «/);
  assert.doesNotMatch(e.message, /undefined|TypeError|Cannot|is not|Unexpected|must be/);
  return true;
});

test('parse: no parameters, good refs, hostile ones', () => {
  assert.equal(RD.parse(''), null);
  assert.equal(RD.parse('?edit&x=1'), null);
  for (const ref of ['main', 'edit/7', 'c8511b2', sha, 'map-submissions', 'v1.2_x']) {
    assert.deepEqual(RD.parse('?ref=' + ref), { ref, diff: null });
    assert.deepEqual(RD.parse('?diff=' + encodeURIComponent(ref)), { ref: 'main', diff: ref });
  }
  assert.deepEqual(RD.parse(`?diff=main&ref=edit/7&fps`), { ref: 'edit/7', diff: 'main' });
  const bad = ['', '../x', 'a/../../b', 'a/./b', 'a..b', '%2e%2e', '%252e%252e', '//evil', 'a//b', '/a', 'a/', '.a', 'a.lock', 'https://evil.example/x',
    'main?x', 'main%3Fx', 'main%23x', 'a b', 'a+b', '%20main', 'main%0A', 'a%5Cb', 'a@b', 'ветка', 'a'.repeat(201)];
  for (const v of bad) {
    for (const search of ['?ref=' + v, '?diff=' + v, '?ref=main&diff=' + v]) {
      assert.match(RD.parse(search).error, /^Неверная ссылка/, search);
    }
  }
  assert.match(RD.parse('?ref').error, /не указана/);
  assert.match(RD.parse('?ref=main&ref=edit/7').error, /несколько раз/);
  assert.match(RD.parse('?ref=main&diff=main&diff=main').error, /несколько раз/);
  assert.deepEqual([RD.short(sha), RD.short('edit/7'), RD.short('c8511b2')], ['a1a1a1a', 'edit/7', 'c8511b2']);
});

test('load refuses a bad ref by itself, before any request', async () => {
  for (const args of [{ ref: '../x', diff: null }, { ref: 'main?x', diff: null }, { ref: 'main', diff: 'a/../b' }, { ref: undefined, diff: null }]) {
    const calls = [];
    await assert.rejects(RD.load(args, schema, stub({}, calls)), /Неверная ссылка/);
    assert.equal(calls.length, 0);
  }
});

test('load: one version, two versions, the same version; the schema is never requested', async () => {
  const calls = [], now = edit(c => { c.systems[1].desc = 'Новое описание.'; }), fetchFn = stub({ main: base, [sha]: now }, calls);
  const one = await RD.load({ ref: sha, diff: null }, schema, fetchFn);
  assert.deepEqual([one.ref, one.diff, one.base, one.baseData, one.changes, one.marks], [sha, null, null, null, [], []]);
  assert.deepEqual(one.col, MD.canonical(now, schema));
  assert.deepEqual(one.data, MD.assemble(one.col, schema));
  assert.deepEqual(calls, MD.FILES.map(f => RAW + sha + '/data/' + f));

  const two = await RD.load({ ref: sha, diff: 'main' }, schema, fetchFn);
  assert.deepEqual(two.changes.map(c => [c.title, c.rows]), [['sol', [{ label: 'Описание', from: '(пусто)', to: 'Новое описание.' }]]]);
  assert.equal(two.baseData.nodes[1].desc, undefined);
  assert.equal(calls.length, 12);
  assert.ok(calls.every(u => !u.includes('schema')));

  const same = await RD.load({ ref: 'main', diff: 'main' }, schema, fetchFn);
  assert.deepEqual([same.changes, same.marks, same.base], [[], [], same.col]);
  assert.equal(calls.length, 16);
});

test('load: data written before the capital became a trait, and in another order, is no change', async () => {
  const old = edit(c => { c.systems[1].capital = true; }), files = MD.toFiles(old, schema);
  const systems = JSON.parse(files['systems.json']).reverse().map(({ capital, ...s }) => (capital ? { kind: 'capital', ...s, type: 'capital' } : s));
  const r = await load(old, { ...files, 'systems.json': JSON.stringify(systems) });
  assert.deepEqual(r.changes, []);
});

test('load: a version that is not there or not reachable', async () => {
  const get = v => RD.load({ ref: 'edit/7', diff: 'main' }, schema, stub(v));
  await refuses(get({ main: base }), /«edit\/7»: не найдена/);
  await refuses(get({ 'edit/7': base }), /«main»: не найдена/);
  await refuses(RD.load({ ref: sha, diff: null }, schema, stub({})), /«a1a1a1a»: не найдена/);
  const files = MD.toFiles(base, schema);
  for (const status of [403, 429]) await refuses(load({ ...files, 'systems.json': status }), /«edit\/7»: GitHub ограничил запросы/);
  await refuses(load({ ...files, 'systems.json': 500 }), /HTTP 500/);
  await refuses(load({ ...files, 'systems.json': () => { throw new TypeError('Failed to fetch'); } }), /не удалось связаться с GitHub/);
});

test('load: up to three attempts after a lost connection or HTTP 5xx, none after an answer that will not change', async () => {
  const files = MD.toFiles(base, schema);
  // the first answers of systems.json, then the file; resolves to how many times it was asked for
  const tries = async (...first) => {
    let n = 0;
    const file = () => { const a = first[n++]; if (a instanceof Error) throw a; return new Response(a ? '' : files['systems.json'], { status: a || 200 }); };
    const r = await load({ ...files, 'systems.json': file }).catch(e => e.message);
    return [n, typeof r === 'string' ? r.replace(/^.*?: /, '') : r.changes.length];
  };
  const lost = new TypeError('Failed to fetch');
  assert.deepEqual(await tries(lost), [2, 0]);
  assert.deepEqual(await tries(503), [2, 0]);
  assert.deepEqual(await tries(lost, 503), [3, 0]);
  assert.match((await tries(lost, 503, lost)).join(), /^3,не удалось связаться/);
  assert.match((await tries(502, lost, 503)).join(), /^3,GitHub не вернул данные \(HTTP 503\)/);
  for (const status of [404, 403, 429, 400]) assert.equal((await tries(status))[0], 1);
  let asked = 0;
  await refuses(load({ ...files, 'systems.json': () => { asked++; return new Response('{'); } }), /это не JSON/);
  assert.equal(asked, 1);
});

test('load: a stalled attempt is repeated, a slow one is left alone, 30 seconds are the limit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const files = MD.toFiles(base, schema), text = new TextEncoder().encode(files['systems.json']);
  const tick = async ms => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); t.mock.timers.tick(ms); };
  const aborted = signal => new Promise((ok, no) => signal.addEventListener('abort', () => no(signal.reason)));
  // a body that sends a part whenever `next` says so, and breaks off with the request as a real one does
  const body = (signal, next) => new Response(new ReadableStream({
    start(c) { signal.addEventListener('abort', () => { try { c.error(signal.reason); } catch { /* closed */ } }); next(c); },
  }));

  let n = 0;
  const once = load({ ...files, 'systems.json': ({ signal }) => (n++ ? new Response(files['systems.json']) : aborted(signal)) });
  await tick(7999);
  await tick(0);
  assert.equal(n, 1);
  await tick(1);
  assert.deepEqual([(await once).changes, n], [[], 2]);

  n = 0;
  let c;
  const slow = load({ ...files, 'systems.json': ({ signal }) => { n++; return body(signal, x => { c = x; }); } });
  await tick(6000);
  c.enqueue(text.slice(0, 100));
  await tick(6000);
  c.enqueue(text.slice(100));
  await tick(6000);
  c.close();
  assert.deepEqual([(await slow).changes, n], [[], 1]);

  n = 0;
  let over = false;
  const drip = refuses(load({ ...files, 'systems.json': ({ signal }) => { n++; return body(signal, x => { c = x; }); } }), /GitHub не ответил вовремя/).then(() => { over = true; });
  for (let i = 0; i < 6; i++) { c?.enqueue(text.slice(i, i + 1)); await tick(4999); }
  await tick(5);
  assert.equal(over, false);
  await tick(1);
  await drip;
  assert.equal(n, 1);

  n = 0;
  const dead = refuses(load({ ...files, 'systems.json': ({ signal }) => { n++; return aborted(signal); } }), /GitHub не ответил вовремя/);
  for (let i = 0; i < 3; i++) await tick(8000);
  await dead;
  assert.equal(n, 3);
});

test('load: whatever the files hold, a refusal in Russian', async () => {
  const files = MD.toFiles(base, schema), broken = (file, v) => load({ ...files, [file]: typeof v === 'string' ? v : JSON.stringify(v) });
  await refuses(broken('systems.json', '{ "a": '), /файл systems\.json повреждён/);
  await refuses(broken('systems.json', '<html>'), /файл systems\.json повреждён/);
  await refuses(broken('systems.json', JSON.stringify(['я'.repeat(2e6)])), /файл systems\.json слишком большой/);
  const odd = '{"toString":1,"valueOf":1}'; // cannot even be put into a message
  for (const file of MD.FILES) {
    for (const v of ['null', '1', '"x"', '{}', '[]', '[null]', '[[]]', '[{}]', '[{"id":"__proto__"}]', `[{"id":${odd},"name":${odd},"a":${odd}}]`,
      '{"gateways":[null],"stubs":[{"a":1,"to":{}}]}', '{"gateways":{},"stubs":null}', '['.repeat(1e5) + ']'.repeat(1e5)]) {
      if (file === 'territories.json' && v === '[]') continue; // no territories: a valid map
      await refuses(broken(file, v), /данные карты/);
    }
  }
  const bad = edit(c => { c.systems[1].x = 99999; c.systems[1].name = 'и'.repeat(5000); });
  await refuses(load(bad), /не прошли проверку \(ошибок: \d+\)\.\nsystems\.json · sol/);
  await refuses(load(base, bad), /«main»/);
  await assert.rejects(load(edit(c => { c.systems[1].faction = 'x'.repeat(1e5); })), e => e.message.length < 1500);
});

test('load: data made to hang the checks is refused before them', async () => {
  const many = edit(c => { for (let i = 0; i < 8000; i++) c.systems.push({ ...c.systems[0], id: 's' + i }); });
  await refuses(load(many), /слишком много/);
  await refuses(load(edit(c => { for (let i = 0; i < 2001; i++) c.stubs.push({ a: 'sol', to: [300 + i / 10, 181], kind: 'working' }); })), /слишком много/);
  await refuses(load(edit(c => { for (let i = 0; i < 200; i++) c.factions.push({ ...c.factions[0], id: 'f' + i }); })), /слишком много/);
  await refuses(load(edit(c => { c.territories[1].points = Array(20000).fill({ follow: 'core', from: 'n', to: 's' }); })), /слишком много/);
});

// ---------- marks ----------
const noMark = { points: [], lines: [], rings: [] };
const shifted = r => r.map(([x, y]) => [x + 0.5, y + 0.5]);
const CORE = shifted([[50, 50], [250, 50], [250, 250], [50, 250]]), EAST = shifted([[400, 250], [254, 250], [254, 50], [400, 50]]);

test('marks: systems added, removed, moved, edited; gateways that only follow get none', async () => {
  const now = edit(c => {
    c.systems[1].x = 160;
    c.systems[0].desc = 'Текст.';
    c.systems.push({ ...c.systems[0], id: 'zeta', name: 'Zeta', x: 800, y: 900.5 });
  });
  const r = await load(now);
  assert.deepEqual(r.changes.map(c => c.key), ['a-centauri', 'sol', 'zeta']);
  assert.deepEqual(r.marks, [
    { change: 0, op: 'change', box: [100.5, 120.5, 100.5, 120.5], ...noMark, points: [{ x: 100.5, y: 120.5, op: 'change', name: 'a-centauri' }] },
    { change: 1, op: 'change', box: [150.5, 120.5, 160.5, 120.5], ...noMark, points: [{ x: 160.5, y: 120.5, op: 'change', name: 'sol', from: [150.5, 120.5] }] },
    { change: 2, op: 'add', box: [800.5, 901, 800.5, 901], ...noMark, points: [{ x: 800.5, y: 901, op: 'add', name: 'Zeta' }] },
  ]);
  const back = await load(base, now);
  assert.deepEqual(back.marks[2], { change: 2, op: 'remove', box: [800.5, 901, 800.5, 901], ...noMark, points: [{ x: 800.5, y: 901, op: 'remove', name: 'Zeta' }] });
});

test('marks: gateways and stubs, a removed one where the base had it', async () => {
  const now = edit(c => {
    c.systems[1].x = 160;
    c.gateways = [];
    c.stubs[0].to = [310, 180];
  });
  const lines = r => r.marks.filter(m => m.lines.length).map(m => [r.changes[m.change].op, m.lines, m.box]);
  assert.deepEqual(lines(await load(now)), [
    ['remove', [{ a: [100.5, 120.5], b: [150.5, 120.5], op: 'remove' }], [100.5, 120.5, 150.5, 120.5]],
    ['add', [{ a: [160.5, 120.5], b: [310, 180], op: 'add' }], [160.5, 120.5, 310, 180]],
    ['remove', [{ a: [150.5, 120.5], b: [300, 180], op: 'remove' }], [150.5, 120.5, 300, 180]],
  ]);
  const kind = await load(edit(c => { c.gateways[0].kind = 'closed'; }));
  assert.deepEqual(kind.marks[0].lines, [{ a: [100.5, 120.5], b: [150.5, 120.5], op: 'change' }]);
});

test('marks: territories added, removed, reworded, reshaped with the follower of their border', async () => {
  const less = edit(c => { c.territories.pop(); c.territories[0].points = [[50, 50], [250, 50], [250, 250], [50, 250]]; });
  // the first territory only gets its labels: its outline is the same
  assert.deepEqual((await load(base, less)).marks.map(m => m.rings), [[{ rings: [CORE], op: 'change' }], [{ rings: [EAST], op: 'add' }]]);
  assert.deepEqual((await load(less)).marks[1], { change: 1, op: 'remove', box: [254.5, 50.5, 400.5, 250.5], ...noMark, rings: [{ rings: [EAST], op: 'remove' }] });
  const named = await load(edit(c => { c.territories[0].name = 'Ядро'; }));
  assert.deepEqual(named.marks.map(m => m.rings), [[{ rings: [CORE], op: 'change' }]]);

  const moved = await load(edit(c => { c.territories[0].points[1][0] = c.territories[0].points[2][0] = 240; }));
  assert.equal(moved.changes.length, 1);
  assert.deepEqual(moved.marks, [{ change: 0, op: 'change', box: [50.5, 50.5, 400.5, 250.5], ...noMark, rings: [
    { rings: [CORE], op: 'remove' },
    { rings: [shifted([[50, 50], [240, 50], [240, 250], [50, 250]])], op: 'change' },
    { rings: [EAST], op: 'remove', indirect: true },
    { rings: [shifted([[400, 250], [244, 250], [244, 50], [400, 50]])], op: 'change', indirect: true },
  ] }]);
});

test('marks: a follower of two changed neighbours goes with the one that moved it', async () => {
  const two = fn => edit(c => {
    c.territories.push({ id: 'far', name: 'Far', faction: 'pu', points: [[600, 50], [600, 250], [404, 250, 's'], [404, 50, 'n']] });
    c.territories[1].points = [[254, 250], { follow: 'core', from: 'n', to: 's' }, [254, 50], [400, 50], { follow: 'far', from: 's', to: 'n' }, [400, 250]];
    if (fn) fn(c);
  });
  const now = two(c => { c.territories[0].points[0][0] = 40; c.territories[2].points[2][0] = c.territories[2].points[3][0] = 410; });
  const r = await load(now, two());
  assert.deepEqual(r.marks.map(m => [r.changes[m.change].key, m.rings.filter(x => x.indirect).length]), [['core', 0], ['far', 2]]);
  assert.deepEqual(r.changes.map(c => c.rows.filter(x => x.label === 'Вместе с ней').map(x => x.text)), [[], ['сдвинулась граница «East»']]);
});

test('marks: a faction on the map only by its colour, the order not at all', async () => {
  const r = await load(edit(c => {
    const f = id => c.factions.find(x => x.id === id);
    f('scg').color = '#123456';
    f('gcc').desc = 'Другое описание';
    f('vox').color = '#654321'; // it has no territory
    c.factions.reverse();
  }));
  assert.equal(r.changes.length, 4);
  assert.deepEqual(r.marks.map(m => [r.changes[m.change].key, m.op, m.rings]), [['scg', 'change', [{ rings: [CORE], op: 'change' }]]]);
});

test('load: the list is worded for a review, long texts whole', async () => {
  const long = 'а'.repeat(200), text = end => edit(c => { c.systems[0].desc = long + end; });
  const { changes: [{ rows: [{ from, to }] }] } = await load(text('да'), text('нет'));
  assert.deepEqual([from, to], [long + 'нет', long + 'да']);
});
