'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

test('the editor accepts submissions only in a build with MAP_BOT_ENABLED=true', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'galaxy-map-build-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const build = value => {
    const env = { ...process.env };
    delete env.MAP_BOT_ENABLED;
    if (value !== undefined) env.MAP_BOT_ENABLED = value;
    const out = execFileSync(process.execPath, [path.join(__dirname, '../tools/build.js'), dir], { env, encoding: 'utf8' });
    const name = fs.readdirSync(dir).find(f => /^editor\.\w+\.js$/.test(f));
    const js = fs.readFileSync(path.join(dir, name), 'utf8');
    const id = /^window\.MAP_EDITOR_BUILD = "(\w+)";/.exec(js)[1];
    assert.ok(fs.readFileSync(path.join(dir, 'index.html'), 'utf8').includes(`"build":"${id}"`));
    return { out, name, id, submissions: JSON.parse(/^window\.MAP_SOURCE = (.*);\r?$/m.exec(js)[1]).submissions };
  };
  const on = build('true'), unset = build(), off = build('false');
  assert.equal(on.submissions, true);
  assert.match(on.out, /submissions on/);
  for (const b of [unset, off]) {
    assert.equal(b.submissions, false);
    assert.match(b.out, /submissions off/);
    assert.notEqual(b.name, on.name);
    assert.notEqual(b.id, on.id);
  }
  assert.equal(unset.name, off.name);
  assert.equal(build('TRUE').submissions, false);
});

test('the page names the bundles of the review and of the game mode, which carry everything they need', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'galaxy-map-build-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  execFileSync(process.execPath, [path.join(__dirname, '../tools/build.js'), dir], { encoding: 'utf8' });
  const read = f => fs.readFileSync(path.join(dir, f), 'utf8');
  const page = read('index.html');
  const { css, js } = JSON.parse(/^window\.MAP_REVIEW = (.*);\r?$/m.exec(page)[1]);
  assert.match(css, /^review\.[0-9a-f]{10}\.css$/);
  assert.equal(js.length, 1);
  assert.match(js[0], /^review\.[0-9a-f]{10}\.js$/);
  assert.match(read(css), /\.rv-panel/);
  // the bundle as the browser runs it: the data half works without a DOM
  const self = {};
  require('node:vm').runInNewContext(read(js[0]), { self, window: self, URLSearchParams });
  assert.deepEqual(JSON.parse(JSON.stringify(self.MAP_SCHEMA)), JSON.parse(fs.readFileSync(path.join(__dirname, '../data/schema.json'), 'utf8')));
  assert.equal(self.MapReviewData.parse('?ref=main').ref, 'main');
  assert.equal(typeof self.MapReview.start, 'function');
  // the build number is written in: only the page as it is in the repository asks GitHub for it
  assert.ok(!page.includes('api.github.com'));
  // the page itself carries none of it, and the editor has the words it shares with the review
  assert.ok(!page.includes('MapReviewData ='));
  assert.ok(read(fs.readdirSync(dir).find(f => /^editor\.\w+\.js$/.test(f))).includes('root.MapChanges = '));
  // the game mode's demo: its files are there, and the page has nothing of it but their names
  const game = JSON.parse(/^window\.MAP_GAME = (.*);\r?$/m.exec(page)[1]);
  assert.match(game.css, /^game\.[0-9a-f]{10}\.css$/);
  assert.match(read(game.css), /\.t-home/);
  assert.equal(game.js.length, 1);
  assert.match(read(game.js[0]), /window\.MapGame = [^]*window\.STARMAP_CTX = /);
  assert.ok(!page.includes('MapGame = '));
});

// A draft from a file can have any text for a colour: in a style attribute it could cover the page or load an address
test('the editor puts no data into a style attribute', () => {
  const js = fs.readFileSync(path.join(__dirname, '../js/editor.js'), 'utf8');
  assert.doesNotMatch(js, /\bstyle: *[^'\s]/);
  assert.doesNotMatch(js, /setAttribute\('style'|cssText/);
});
