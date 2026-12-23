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
