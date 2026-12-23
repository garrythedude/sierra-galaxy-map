'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { MapData: MD, col: fixture, schema } = require('./fixture.js');

const ROOT = path.resolve(__dirname, '..');
// a wiki without the articles whose titles start with "Gone", and with "Old" redirecting to "New"
const wiki = async url => {
  const titles = new URL(url).searchParams.get('titles').split('|');
  return { ok: true, json: async () => ({ query: {
    redirects: titles.includes('Old') ? [{ from: 'Old', to: 'New' }] : [],
    pages: titles.map(t => ({ title: t === 'Old' ? 'New' : t, missing: t.startsWith('Gone') })),
  } }) };
};
// the fixture with the first system changed
const map = props => {
  const col = structuredClone(fixture);
  Object.assign(col.systems[0], props);
  return col;
};
const check = async (col, base) => {
  const { errors, warnings, unreachable } = await MD.checkWiki(col, schema, wiki, base);
  assert.equal(unreachable, false);
  return { errors: errors.map(e => e.msg), warnings: warnings.map(e => e.msg) };
};
const missing = t => `the wiki has no article "${t}"`;
const redirect = '"Old" is a redirect; write the real title "New"';

test('without a base every broken link and redirect is an error', async () => {
  const col = map({ wiki: 'Gone', worlds: [{ name: 'A', wiki: 'Old' }, { name: 'B', wiki: 'Fine' }, { name: 'C' }] });
  assert.deepEqual(await check(col), { errors: [missing('Gone'), redirect], warnings: [] });
});

test('with a base only added and changed links are errors', async () => {
  const base = map({ wiki: 'Gone', worlds: [{ name: 'A', wiki: 'Old' }] });
  assert.deepEqual(await check(base, base), { errors: [], warnings: [missing('Gone'), redirect] });
  assert.deepEqual(await check(map({ desc: 'Other', wiki: 'Gone' }), base), { errors: [], warnings: [missing('Gone')] });
  assert.deepEqual(await check(map({ wiki: 'Gone_2' }), base), { errors: [missing('Gone_2')], warnings: [] });
  assert.deepEqual(await check(map({ wiki: 'Old' }), map({ wiki: 'Fine' })), { errors: [redirect], warnings: [] });
  assert.deepEqual(await check(map({ wiki: 'Gone' }), fixture), { errors: [missing('Gone')], warnings: [] });
});

test('the same broken title on another object is a new link', async () => {
  const base = map({ wiki: 'Gone' }), col = structuredClone(base);
  col.systems[1].wiki = 'Gone';
  col.factions[0].wiki = 'Gone';
  const r = await MD.checkWiki(col, schema, wiki, base);
  assert.deepEqual(r.errors.map(e => e.id).sort(), [col.factions[0].id, col.systems[1].id].sort());
  assert.deepEqual(r.warnings.map(e => e.id), [col.systems[0].id]);
});

test('reordered and renamed worlds keep their links', async () => {
  const base = map({ worlds: [{ name: 'A', wiki: 'Gone' }, { name: 'B', wiki: 'Fine' }] });
  const col = map({ worlds: [{ name: 'B', wiki: 'Fine' }, { name: 'New', wiki: 'Gone_new' }, { name: 'A2', wiki: 'Gone' }] });
  assert.deepEqual(await check(col, base), { errors: [missing('Gone_new')], warnings: [missing('Gone')] });
});

test('an unreachable wiki is one warning', async () => {
  for (const fetchFn of [async () => { throw new Error('offline'); }, async () => ({ ok: false, status: 503 }),
    async () => new Response('{"error":{"code":"ratelimited"}}')]) {
    for (const base of [undefined, fixture]) {
      const r = await MD.checkWiki(map({ wiki: 'Gone' }), schema, fetchFn, base);
      assert.equal(r.unreachable, true);
      assert.deepEqual(r.errors, []);
      assert.equal(r.warnings.length, 1);
    }
  }
});

// ---------- tools/check.js --base ----------
const NO_WIKI = 'globalThis.fetch = async () => { throw new Error("the wiki was asked"); };';
const temp = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'galaxy-map-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
// runs a check.js with global fetch replaced by a script
const run = (root, stub, ...args) => {
  const r = spawnSync(process.execPath, ['--require', stub, path.join(root, 'tools/check.js'), ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

test('check.js refuses a wrong --base', t => {
  const stub = path.join(temp(t), 'stub.js');
  fs.writeFileSync(stub, NO_WIKI);
  for (const args of [['--base', 'HEAD'], ['--wiki', '--base'], ['--base', '--wiki'], ['--wiki', '--base', ''], ['--draft', 'x.json', '--base', 'HEAD']]) {
    const r = run(ROOT, stub, ...args);
    assert.equal(r.code, 2, args.join(' '));
    assert.match(r.err, /^usage: /);
  }
  const bad = run(ROOT, stub, '--wiki', '--base', 'no-such-ref');
  assert.equal(bad.code, 1);
  assert.match(bad.err, /^error: --base: no-such-ref:data\/factions\.json: /);
  assert.equal(bad.out, '');
});

test('check.js --base compares with the data at a git ref', t => {
  const dir = temp(t), stub = path.join(dir, 'stub.js'), git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  fs.writeFileSync(stub, `globalThis.fetch = async url => ({ ok: true, json: async () => ({ query: {
    pages: new URL(url).searchParams.get('titles').split('|').map(title => ({ title, missing: true })) } }) });`);
  for (const f of ['js/data.js', 'js/geometry.js', 'tools/lib.js', 'tools/check.js', 'data/schema.json']) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  }
  const write = col => { for (const [f, text] of Object.entries(MD.toFiles(col, schema))) fs.writeFileSync(path.join(dir, 'data', f), text); };
  const commit = () => { git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'data'); };
  git('init', '-q');
  write(map({ wiki: 'Gone' }));
  commit();

  const same = run(dir, stub, '--wiki', '--base', 'HEAD');
  assert.equal(same.code, 0, same.out + same.err);
  assert.match(same.out, /^warning: .*no article "Gone"/m);
  assert.equal(run(dir, stub, '--wiki').code, 1);

  write(map({ wiki: 'Gone', worlds: [{ name: 'A', wiki: 'Gone_new' }] }));
  commit();
  const added = run(dir, stub, '--wiki', '--base', 'HEAD^1');
  assert.equal(added.code, 1);
  assert.match(added.out, /^warning: .*no article "Gone"/m);
  assert.match(added.out, /^error: .*no article "Gone_new"/m);

  fs.writeFileSync(path.join(dir, 'data/systems.json'), '{');
  commit();
  write(map({ wiki: 'Gone' }));
  const broken = run(dir, stub, '--wiki', '--base', 'HEAD');
  assert.equal(broken.code, 1);
  assert.match(broken.err, /^error: --base: HEAD:data\/systems\.json: not valid JSON/);
});
