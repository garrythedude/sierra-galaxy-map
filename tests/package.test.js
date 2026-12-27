// The game package (dist/game/, tools/build.js): the files the map's window in the game is made of.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { readData, gameData, MapData } = require('../tools/lib.js');

const ROOT = path.join(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'galaxy-map-package-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
// { name: text } of one build's package, and the site's page
function build(name, root = ROOT) {
  const out = path.join(dir, name), game = path.join(out, 'game');
  execFileSync(process.execPath, [path.join(root, 'tools/build.js'), out], { encoding: 'utf8' });
  return { files: Object.fromEntries(fs.readdirSync(game).map(f => [f, fs.readFileSync(path.join(game, f), 'utf8')])), site: fs.readFileSync(path.join(out, 'index.html'), 'utf8') };
}
const { files, site } = build('a');
const page = files['starmap.html'];
const PREFIX = 'window.MAP_DATA = ';
const json = text => { assert.ok(text.startsWith(PREFIX) && text.endsWith(';\n')); return JSON.parse(text.slice(PREFIX.length, -2)); };

test('five files with flat names, and the page asks for the other four', () => {
  assert.deepEqual(Object.keys(files).sort(), ['starmap.css', 'starmap.html', 'starmap_core.js', 'starmap_data.js', 'starmap_shell.js']);
  const asked = [...page.matchAll(/<(?:script|link)\b[^>]*\s(?:src|href)="([^"]*)"/g)].map(m => m[1]);
  // the empty icon keeps the browser from asking for /favicon.ico
  assert.deepEqual(asked, ['data:,', 'starmap.css', 'starmap_data.js', 'starmap_core.js', 'starmap_shell.js']);
  // the game mode has to be there before the page's own script, which looks for it
  const shell = files['starmap_shell.js'], at = ['window.MapCard = ', 'window.MapGame = ', 'window.MapShell = '].map(s => shell.indexOf(s));
  assert.ok(at[0] > 0 && at[0] < at[1] && at[1] < at[2]);
  assert.match(files['starmap.css'], /\.game \.t-home/);
});

test('the page has one place for the character, before every script, and nothing of the site alone', () => {
  assert.equal(page.split('%STARMAP_CTX%').length, 2);
  const line = '<script>window.STARMAP_CTX = "%STARMAP_CTX%";</script>';
  assert.equal(page.indexOf('<script'), page.indexOf(line));
  assert.ok(page.indexOf(line) < page.indexOf('</head>'));
  assert.ok(page.startsWith('<!DOCTYPE html>\n'));
  assert.match(page, /<!-- sierra-galaxy-map, (build \d+ \([0-9a-f]{40}\)|an unknown build)/);
  for (const gone of ['data-site', 'editor-btn', 'fps-toggle', 'og:', 'twitter:', 'preview.jpg', 'favicon', 'обновить страницу']) assert.ok(!page.includes(gone), gone);
  assert.match(page, /Закройте окно и откройте его снова/);
});

test('nothing comes from outside the package', () => {
  // in the page only links have outside addresses, for the game to open
  const outside = [...page.matchAll(/<(\w+)\b[^>]*?\s[\w:-]+\s*=\s*["']?\s*(?:https?:)?\/\//gi)].map(m => m[1].toLowerCase());
  assert.ok(outside.length > 0);
  assert.deepEqual([...new Set(outside)], ['a']);
  // the styles and the code name none; the data have the wiki's, which the cards link to
  for (const f of ['starmap.css', 'starmap_core.js', 'starmap_shell.js']) {
    assert.deepEqual([...files[f].matchAll(/\w+:\/\/[\w.-]+/g)].map(m => m[0]).filter(a => a !== 'http://www.w3.org'), [], f); // SVG's namespace
    assert.ok(!/@import|url\(\s*['"]?\/\//.test(files[f]), f);
  }
});

test('line ends are LF whatever the sources have', () => {
  const [lf, crlf] = ['\n', '\r\n'].map((eol, i) => {
    const root = path.join(dir, 'sources' + i);
    for (const from of ['index.html', 'favicon.svg', 'gl.html', 'css', 'js', 'data', 'tools/build.js', 'tools/lib.js', 'tools/preview.js', 'tools/sierralogo.png']) {
      fs.cpSync(path.join(ROOT, from), path.join(root, from), { recursive: true });
    }
    for (const f of fs.readdirSync(root, { recursive: true }).map(f => path.join(root, f))) {
      if (fs.statSync(f).isFile()) fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/\r?\n/g, eol));
    }
    return build('eol' + i, root).files;
  });
  assert.ok(Object.values(crlf).every(text => !text.includes('\r')));
  assert.deepEqual(crlf, lf);
});

test("the data are the site's, an object a line", () => {
  const data = json(files['starmap_data.js']);
  assert.deepEqual(data, JSON.parse(/^window\.MAP_DATA = (.*);$/m.exec(site)[1]));
  const lines = files['starmap_data.js'].split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l.replace(/,$/, '')));
  assert.deepEqual(lines, [...data.factions, ...data.territories, ...data.nodes, ...data.gateways, ...data.stubs]);
});

test('a change of one system changes one line', () => {
  const { col, schema } = readData();
  const lines = c => gameData(MapData.assemble(c, schema)).split('\n');
  const before = lines(col), changed = structuredClone(col), sol = changed.systems.find(s => s.id === 'sol');
  Object.assign(sol, { ru: 'Солнце', desc: 'Другое описание </script>.', x: sol.x + 1 });
  const after = lines(changed);
  assert.equal(after.length, before.length);
  assert.deepEqual(after.filter((l, i) => l !== before[i]).map(l => JSON.parse(l.replace(/,$/, '')).ru), ['Солнце']);
});

test('the data file is plain JSON whatever a collection holds', () => {
  const { col, schema } = require('./fixture.js');
  for (const c of [col, { ...col, stubs: [] }]) {
    const data = MapData.assemble(c, schema);
    assert.deepEqual(json(gameData(data)), JSON.parse(JSON.stringify(data)));
  }
});

test('the same sources give the same package', () => {
  assert.deepEqual(build('b').files, files);
});
