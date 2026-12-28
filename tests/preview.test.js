// The picture for links in chats (tools/preview.js): its key follows what the picture shows, and the page asks for it by
// that key. The drawing itself needs a browser and is not tested here.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { readData, MapData } = require('../tools/lib.js');
const { previewKey, languages, shares } = require('../tools/preview.js');

const ROOT = path.join(__dirname, '..');
const { schema, col } = readData();
const data = () => structuredClone(MapData.assemble(col, schema));
const keyAfter = change => { const d = data(); change(d); return previewKey(d); };
const KEY = previewKey(data());

test('the same map has the same key', () => {
  assert.match(KEY, /^[0-9a-f]{10}$/);
  assert.equal(keyAfter(() => {}), KEY);
  assert.equal(execFileSync(process.execPath, [path.join(ROOT, 'tools/preview.js'), '--key'], { encoding: 'utf8' }).trim(), KEY);
});

test('what the picture does not show leaves the key', () => {
  const described = d => d.nodes.find(n => n.desc);
  assert.equal(keyAfter(d => { described(d).desc += ' Новая фраза.'; }), KEY);
  assert.equal(keyAfter(d => { described(d).wiki = 'Другая_статья'; }), KEY);
  assert.equal(keyAfter(d => { d.nodes.find(n => n.worlds).worlds.push({ name: 'Новый мир' }); }), KEY);
  assert.equal(keyAfter(d => { d.factions[0].desc = 'Другое описание'; d.factions[0].full = 'Другое название'; }), KEY);
});

test('every change that the map shows changes the key', () => {
  const changes = {
    'a system moved': d => { d.nodes[0].x += 1; },
    'a system renamed': d => { d.nodes[0].name += ' II'; },
    'a system of another type': d => { d.nodes[0].type = 'dead'; },
    'a system removed': d => { d.nodes.pop(); },
    'a first description': d => { d.nodes.find(n => !n.desc).desc = 'Описание'; },
    'a gateway closed': d => { d.gateways[0].kind = 'closed'; },
    'a gateway removed': d => { d.gateways.pop(); },
    'a border moved': d => { d.territories[0].points[0][0] += 1; },
    'a faction of another color': d => { d.factions[0].color = '#123456'; },
    'data of a new kind': d => { d.nodes[0].something = 1; },
  };
  for (const [name, change] of Object.entries(changes)) assert.notEqual(keyAfter(change), KEY, name);
});

test('the strip shows the shares of the languages in whole percents', () => {
  const js = '#f1e05a', css = '#663399', html = '#e34c26'; // GitHub's colors
  assert.deepEqual(shares({ html: 10706, js: 900582, css: 42427 }), [{ color: js, share: 95 }, { color: css, share: 4 }, { color: html, share: 1 }]);
  assert.deepEqual(shares({ js: 9990, html: 10 }), [{ color: js, share: 100 }]); // too small to show
  assert.deepEqual(shares({}), []);
  const now = languages();
  assert.equal(now.reduce((sum, l) => sum + l.share, 0), 100);
  assert.equal(now[0].color, js);
  assert.equal(previewKey(data(), now), KEY);
  assert.notEqual(previewKey(data(), [{ ...now[0], share: now[0].share - 1 }, ...now.slice(1)]), KEY);
});

test('the page of the build asks for the picture by its key', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'galaxy-map-preview-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  execFileSync(process.execPath, [path.join(ROOT, 'tools/build.js'), dir], { encoding: 'utf8' });
  const page = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  assert.ok(page.includes(`<meta property="og:image" content="https://garrythedude.github.io/sierra-galaxy-map/preview.jpg?v=${KEY}">`));
  assert.match(page, /<meta name="twitter:card" content="summary_large_image">/); // the picture large, not a thumbnail
});
