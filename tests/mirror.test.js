// The mirror of the map into SierraBay12 (tools/mirror.js): which pull request is next, what goes into it, and when it
// leaves the decision to the owner.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { readData, gameData, MapData } = require('../tools/lib.js');
const { DEFAULT_TAGS } = require('../js/submission.js');
const { run, changelogOf, packageCommit, branchOf, gitSource, githubTarget, main, SKIP, PAGE, DATA, HOMEWORLDS } = require('../tools/mirror.js');
const { schema, col } = readData();
const copy = v => JSON.parse(JSON.stringify(v));
const text = c => gameData(MapData.assemble(c, schema));
const sha = n => String(n).padStart(40, '0');
const page = (commit, more = '') => `<meta charset="utf-8">\n  <!-- sierra-galaxy-map, build 5 (${commit})${more}: made by tools/build.js, not to be edited here -->`;
const CL = 'Text\n\n🆑Tester\ntweak: changed the map\n/🆑\n';

// A history of this repository and the game beside it. Each edit(c) is a merged pull request: 1, 2, ...
function world(edits, { homeworlds = { sol: ['Earth'] }, start = col } = {}) {
  const maps = new Map([[sha(0), start]]), pulls = [];
  edits.forEach((edit, i) => {
    const c = copy(maps.get(sha(i)));
    edit(c);
    maps.set(sha(i + 1), c);
    pulls.push({ pull: { number: i + 1, title: 'Edit ' + (i + 1), body: CL, labels: [], user: { id: 1 } }, base: sha(i), head: sha(i + 1) });
  });
  const game = { files: { [PAGE]: page(sha(0)), [DATA]: text(start), [HOMEWORLDS]: JSON.stringify(homeworlds) }, mirrors: [], pushes: 0 };
  const source = { has: s => maps.has(s), read: s => copy(maps.get(s)), merged: async () => pulls };
  const branches = {};
  const target = {
    tip: async () => 'tip',
    file: async (f, ref) => (ref === 'tip' ? game.files[f] : ref),
    mirror: async b => game.mirrors.filter(m => m.branch === b).at(-1) || null,
    async push(b, parent, path, content) {
      assert.deepEqual([parent, path], ['tip', DATA]);
      game.pushes++;
      branches[b] = content;
      for (const m of game.mirrors) if (m.branch === b && m.state === 'open') m.head.sha = content;
    },
    async open(branch, title, body) {
      const m = { branch, title, body, state: 'open', merged_at: null, head: { sha: branches[branch] }, html_url: 'mirror-' + (game.mirrors.length + 1) };
      game.mirrors.push(m);
      return m.html_url;
    },
  };
  return {
    game, pulls, go: retry => run(source, target, { retry, tags: DEFAULT_TAGS, schema }),
    merge() { const m = game.mirrors.at(-1); Object.assign(m, { state: 'closed', merged_at: 'now' }); game.files[DATA] = m.head.sha; },
    refuse() { game.mirrors.at(-1).state = 'closed'; },
    inGame: () => MapData.assemble(col, schema) && JSON.parse(game.files[DATA].slice('window.MAP_DATA = '.length, game.files[DATA].lastIndexOf(';'))),
  };
}
const desc = (id, words) => c => { c.systems.find(s => s.id === id).desc = words; };
const nodeIn = (data, id) => data.nodes.find(n => n.id === id);
const short = ({ state, number, done }) => [state, number, done.map(d => d.state).join()];

test('one mirror at a time, in the order the changes were merged', async () => {
  const w = world([desc('sol', 'One.'), desc('nyx', 'Two.')]);
  assert.deepEqual(short(await w.go()), ['opened', 1, '']);
  // the second waits, and running again changes nothing
  assert.deepEqual(short(await w.go()), ['open', 1, '']);
  assert.deepEqual([w.game.mirrors.length, w.game.pushes], [1, 1]);
  w.merge();
  assert.deepEqual([nodeIn(w.inGame(), 'sol').desc, nodeIn(w.inGame(), 'nyx').desc === 'Two.'], ['One.', false]);
  assert.deepEqual(short(await w.go()), ['opened', 2, 'merged']);
  w.merge();
  assert.deepEqual(short(await w.go()), ['up to date', undefined, 'merged,merged']);
  assert.equal(nodeIn(w.inGame(), 'nyx').desc, 'Two.');
  // edited by hand with nothing to open: it only says so
  assert.equal((await w.go()).edited, false);
  w.game.files[DATA] += ' ';
  assert.equal((await w.go()).edited, true);
});

test('the mirror names the original, links to the changes and carries one changelog block', async () => {
  const w = world([desc('sol', 'One.')]);
  w.pulls[0].pull.title = 'New Sol @everyone #5';
  await w.go();
  const { title, body, branch } = w.game.mirrors[0];
  assert.deepEqual([title, branch], ['[MIRROR] New Sol everyone 5', branchOf(1)]);
  assert.ok(body.startsWith('# Оригинальный PR: garrythedude/sierra-galaxy-map#1\n'));
  assert.ok(body.includes(`?diff=${sha(0)}&ref=${sha(1)}`) && body.includes('- изменено: systems `sol`'));
  assert.ok(body.includes('```yml\n🆑Galaxy Map Update: Tester\ntweak: changed the map\n/🆑\n```'));
  assert.equal(body.split('🆑').length, 3);
});

test('a refused mirror stops the queue until the owner decides', async () => {
  const w = world([desc('sol', 'One.'), desc('nyx', 'Two.'), desc('sol', 'Three.')]);
  await w.go();
  w.refuse();
  await assert.rejects(w.go(), e => e.pull === 1 && /closed without merging/.test(e.message));
  // opened again: a pull request of its own
  assert.deepEqual(short(await w.go(1)), ['opened', 1, '']);
  assert.equal(w.game.mirrors.length, 2);
  w.refuse();
  // left out: the next goes without it, and a change on top of it does not fit
  w.pulls[0].pull.labels = [{ name: SKIP }];
  assert.deepEqual(short(await w.go()), ['opened', 2, 'skipped']);
  w.merge();
  assert.deepEqual([nodeIn(w.inGame(), 'sol').desc === 'One.', nodeIn(w.inGame(), 'nyx').desc], [false, 'Two.']);
  await assert.rejects(w.go(), e => e.pull === 3 && /not in the game: systems sol desc/.test(e.message));
  await assert.rejects(w.go(9), /#9 is not among/);
});

test('a change taken back before it reached the game needs no mirror', async () => {
  const old = col.systems.find(s => s.id === 'sol').desc, w = world([desc('sol', 'One.'), desc('sol', old)]);
  w.pulls[0].pull.labels = [{ name: SKIP }];
  // the way back starts from a map the game never had, and leads to the one it has
  assert.deepEqual(short(await w.go()), ['up to date', undefined, 'skipped,nothing to mirror']);
  assert.equal(w.game.mirrors.length, 0);
});

test('an open mirror is made anew when it does not bring the right file', async () => {
  const w = world([desc('sol', 'One.')]);
  await w.go();
  w.game.mirrors[0].head.sha = 'something else';
  assert.deepEqual(short(await w.go()), ['updated', 1, '']);
  assert.deepEqual([w.game.mirrors.length, w.game.mirrors[0].head.sha.includes('One.')], [1, true]);
});

test('nothing is opened over a file this repository would not make', async () => {
  const w = world([desc('sol', 'One.')]);
  w.game.files[DATA] += '\n';
  await assert.rejects(w.go(), e => !e.pull && /edited by hand/.test(e.message));
  w.game.files[PAGE] = page(sha(0), ', with local changes');
  await assert.rejects(w.go(), /local changes/);
  w.game.files[PAGE] = page(sha(77));
  await assert.rejects(w.go(), /not in the history/);
  w.game.files[PAGE] = '<html>';
  await assert.rejects(w.go(), /which build/);
  assert.equal(w.game.pushes, 0);
});

test('a system with homeworlds in the game cannot go', async () => {
  const lone = col.systems.find(s => !['gateways', 'stubs'].some(k => col[k].some(g => g.a === s.id || g.b === s.id)));
  const gone = c => { c.systems = c.systems.filter(s => s.id !== lone.id); };
  const w = world([gone], { homeworlds: { [lone.id]: ['Earth'] } });
  await assert.rejects(w.go(), e => e.pull === 1 && e.message.includes(lone.id));
  assert.deepEqual(short(await world([gone]).go()), ['opened', 1, '']);
});

test("the changelog comes from the bot's marker or from the description", () => {
  const of = (body, id = 1) => changelogOf({ number: 4, body, user: { id } }, DEFAULT_TAGS);
  assert.deepEqual(of(CL.replace(/\n/g, '\r\n')), { author: 'Tester', title: '', lines: [{ tag: 'tweak', text: 'changed the map' }] });
  const marker = { issue: 2, author: 3, base: sha(1), head: sha(2), hash: '0'.repeat(64), changelog: { author: 'Lore', title: 'T', lines: [{ tag: 'tweak', text: 'moved Sol' }] } };
  const marked = `x\n<!-- galaxy-map-pr:${Buffer.from(JSON.stringify(marker)).toString('base64')} -->`;
  assert.equal(of(marked, 230455233).author, 'Lore');
  // anyone can write a marker, only the bot's counts
  assert.throws(() => of(marked), e => e.pull === 4 && /no 🆑 block/.test(e.message));
  for (const bad of ['', '🆑Tester\n/🆑', '🆑Tester\nnonsense: x y\n/🆑', '🆑\ntweak: changed\n/🆑', '🆑Tester\ntweak: see @someone\n/🆑']) assert.throws(() => of(bad), e => e.pull === 4);
});

test('the commit of the package is read from the page tools/build.js makes', () => assert.equal(packageCommit(page(sha(3))), sha(3)));

// ---------- GitHub and git ----------
function fake(answers) {
  const calls = [];
  return { calls, request: async (url, { method, body, headers }) => {
    const path = url.replace('https://api.github.com', '');
    calls.push([method, path, body && JSON.parse(body), headers.Authorization]);
    const hit = Object.entries(answers).find(([k]) => `${method} ${path}`.startsWith(k));
    return { ok: !!hit, status: hit ? 200 : 404, json: async () => hit[1] };
  } };
}

test('a mirror is a commit of one file on a branch of the fork, forced only onto that branch', async () => {
  const made = { 'POST /repos/bot/game/git/trees': { sha: 't' }, 'POST /repos/bot/game/git/commits': { sha: 'c' }, 'POST /repos/bot/game/git/refs': {}, 'POST /repos/org/game/pulls': { html_url: 'u' } };
  const f = fake({ ...made, 'GET /repos/bot/game/git/matching-refs/heads/mirror/map-1': [{ ref: 'refs/heads/mirror/map-12' }] });
  const t = githubTarget('secret', 'org/game', 'dev', 'bot/game', f);
  await t.push(branchOf(1), 'p', DATA, 'text', 'm');
  assert.equal(await t.open(branchOf(1), 'T', 'B'), 'u');
  assert.deepEqual(f.calls.map(c => c[0]), ['POST', 'POST', 'GET', 'POST', 'POST']);
  assert.deepEqual(f.calls[0][2], { base_tree: 'p', tree: [{ path: DATA, mode: '100644', type: 'blob', content: 'text' }] });
  assert.deepEqual([f.calls[3][2].ref, f.calls[4][2].head, f.calls[4][2].base], ['refs/heads/mirror/map-1', 'bot:mirror/map-1', 'dev']);
  assert.ok(f.calls.every(c => c[3] === 'Bearer secret'));
  const g = fake({ ...made, 'GET /repos/bot/game/git/matching-refs/heads/mirror/map-1': [{ ref: 'refs/heads/mirror/map-1' }], 'PATCH /repos/bot/game/git/refs/heads/mirror/map-1': {} });
  await githubTarget('secret', 'org/game', 'dev', 'bot/game', g).push(branchOf(1), 'p', DATA, 'text', 'm');
  assert.deepEqual(g.calls.at(-1).slice(0, 3), ['PATCH', '/repos/bot/game/git/refs/heads/mirror/map-1', { sha: 'c', force: true }]);
});

test('a dry run writes nothing, and the latest pull request of a branch counts', async () => {
  const f = fake({ 'GET /repos/org/game/pulls': [{ number: 3 }, { number: 9 }, { number: 5 }] });
  const t = githubTarget(null, 'org/game', 'dev', 'org/game', { ...f, dry: true });
  await t.push('b', 'p', DATA, 'x', 'm');
  assert.match(await t.open('b', 'T', 'B'), /dry run/);
  assert.equal(f.calls.length, 0);
  assert.equal((await t.mirror('b')).number, 9);
  assert.match(f.calls[0][1], /state=all&base=dev&head=org:b/);
});

test('the history: merged pull requests that changed the map, also rebased ones, and nothing else', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mirror-'));
  try {
    const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8' }).trim();
    const commit = (file, content) => { fs.writeFileSync(path.join(cwd, file), content); git('add', '-A'); git('commit', '-qm', file); return git('rev-parse', 'HEAD'); };
    git('init', '-qb', 'main');
    fs.mkdirSync(path.join(cwd, 'data'));
    for (const [f, t] of Object.entries(MapData.toFiles(col, schema))) fs.writeFileSync(path.join(cwd, 'data', f), t);
    const start = commit('a', '1'), code = commit('a', '2');
    git('checkout', '-qb', 'edit');
    commit('data/systems.json', '[]');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'merge', 'edit');
    const merge = git('rev-parse', 'HEAD');
    commit('data/factions.json', '[]'); // two commits of one rebased pull request, the last not of the map
    const rebased = commit('a', '3');
    const pull = (number, merge_commit_sha, merged_at = 'x') => ({ number, merge_commit_sha, merged_at, updated_at: '2020-01-01T00:00:00Z' });
    const list = [pull(1, code), pull(2, merge), pull(3, rebased), pull(4, start), pull(5, merge, null)];
    const s = gitSource(null, 'main', { cwd, ...fake({ 'GET /repos/garrythedude/sierra-galaxy-map/pulls?state=closed&base=main': list }) });
    assert.deepEqual([s.has(start), s.has(sha(1))], [true, false]);
    assert.equal(s.read(start).systems.length, col.systems.length);
    assert.deepEqual((await s.merged(start)).map(e => [e.pull.number, e.base, e.head]), [[2, code, merge], [3, merge, rebased]]);
    assert.deepEqual(await s.merged(rebased), []);
    commit('data/systems.json', '[ ]');
    await assert.rejects(s.merged(start), /without a merged pull request/);
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
});

test('the settings are checked before anything is asked', async () => {
  for (const env of [{}, { MIRROR_TARGET: 'x' }, { MIRROR_TARGET: 'a/b:c', MIRROR_FORK: '../x' }, { MIRROR_TARGET: 'a/b:c', MIRROR_RETRY: '1; ls' }]) await assert.rejects(main([], env), /MIRROR_|--retry/);
});
