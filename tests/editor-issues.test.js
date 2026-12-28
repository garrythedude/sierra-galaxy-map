'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { MapData: MD, schema, col: base } = require('./fixture.js');
const GH = require('../js/editor-issues.js');
const S = require('../js/submission.js');
const repo = 'garrythedude/sierra-galaxy-map';
const url = 'https://github.com/' + repo;
const api = 'https://api.github.com/repos/' + repo;
const sha = 'a'.repeat(40), head = 'b'.repeat(40);
const pair = { issue: 5, pr: 7, head };
const edited = structuredClone(base);
edited.systems[0].desc = 'Изменено в ПР.';
const log = { author: 'Тест', title: '', lines: [{ tag: 'tweak', text: 'Новый текст.' }] };
const meta = { issue: 5, author: 4, base: sha, head, changelog: log, hash: '8'.repeat(64) };
const marker = '<!-- galaxy-map-pr:' + Buffer.from(JSON.stringify(meta)).toString('base64') + ' -->';

function fixture() {
  const calls = [];
  const issue = { state: 'open', number: 5, user: { id: 4, login: 'author' } };
  const pr = { number: 7, body: 'PR\r\n' + marker + '\r\n', user: { id: 230455233 }, state: 'open',
    head: { ref: 'edit/5', sha: head, repo: { full_name: repo } }, base: { ref: 'main', repo: { full_name: repo } } };
  const routes = new Map([
    [api + '/commits/main', { sha }], [api + '/issues/5', issue], [api + '/issues/7', { number: 7, pull_request: {} }],
    [api + '/pulls/7', pr], [api + '/pulls?state=open&base=main&head=garrythedude:edit/5', [pr]],
  ]);
  for (const [id, col] of [[sha, base], [head, edited]]) {
    for (const [file, text] of Object.entries(MD.toFiles(col, schema))) {
      routes.set('https://raw.githubusercontent.com/' + repo + '/' + id + '/data/' + file, JSON.parse(text));
    }
  }
  async function request(url, opts) {
    calls.push(url);
    assert.equal(opts.credentials, 'omit');
    assert.equal(opts.method, undefined);
    assert.equal(opts.headers, undefined);
    assert.ok(routes.has(url), url);
    return { ok: true, json: () => structuredClone(routes.get(url)) };
  }
  return { request, issue, pr, calls };
}

test('numbers, links and both issue namespaces resolve to the same pinned PR and original base', async () => {
  for (const value of ['#5', '7', url + '/issues/5#issuecomment-1', url + '/pull/7?x=1']) {
    const f = fixture();
    const loaded = await GH.load(value, schema, f.request);
    assert.deepEqual(loaded, { baseSha: sha, pair, changelog: log, login: 'author', base, col: edited });
    assert.equal(f.calls.filter(u => u.includes('raw.githubusercontent.com')).length, 8);
  }
});

test('reject foreign URLs, mismatched identities, forks, stale metadata and closed requests', async () => {
  for (const value of ['0', '-1', url + '/pull/7/../../1', 'https://github.com/other/repo/pull/42', 'https://notgithub.com/' + repo + '/issues/5']) {
    const f = fixture();
    await assert.rejects(GH.load(value, schema, f.request));
    assert.equal(f.calls.length, 0);
  }
  for (const mutate of [
    f => { f.issue.user.id++; }, f => { f.pr.user.id++; }, f => { f.pr.body += marker; },
    f => { f.pr.head.sha = sha; }, f => { f.pr.head.ref = 'edit/99'; }, f => { f.pr.base.ref = 'test'; },
    f => { f.pr.head.repo.full_name = 'other/repo'; }, f => { f.issue.state = 'closed'; }, f => { f.pr.state = 'closed'; },
  ]) {
    const f = fixture();
    mutate(f);
    await assert.rejects(GH.load(5, schema, f.request));
    assert.equal(f.calls.length, 2);
  }
});

test('main is resolved once, never read via a moving branch', async () => {
  const f = fixture();
  assert.deepEqual(await GH.latest(schema, f.request), { sha, col: base });
  assert.equal(f.calls.length, 5);
  await assert.rejects(GH.latest(schema, async () => ({ status: 429 })), /ограничил/);
  await assert.rejects(GH.latest(schema, async () => ({ ok: true, json: () => ({ sha: 'abc' }) })), /SHA/);
});

test('new issue has human summary and one copyable block, no local changelog annotations', () => {
  const draft = structuredClone(log);
  Object.assign(draft.lines[0], { auto: true, src: 'internal-key' });
  const form = GH.form(base, edited, sha, draft, schema);
  const params = new URL(form.url).searchParams;
  assert.equal(params.get('template'), 'map-edit.md');
  assert.equal(params.get('body'), form.body);
  assert.match(params.get('title'), /Новый текст/);
  assert.match(form.body, /Updated systems .*desc/);
  assert.doesNotMatch(form.body, /internal-key/);
  const edit = S.parse(form.body, schema);
  assert.equal(edit.head, null);
  assert.equal(edit.base, sha);
  assert.deepEqual(edit.changelog, log);
  assert.deepEqual(S.apply(base, edit, schema), edited);
});

test('updating an issue keeps old PR edits alongside new edits and changelog-only corrections', () => {
  const next = structuredClone(edited);
  next.systems[1].desc = 'Изменено после продолжения.';
  for (const col of [next, edited]) {
    const form = GH.form(base, col, sha, { ...log, title: 'Исправлено' }, schema, pair);
    assert.equal(form.url, url + '/issues/5');
    assert.ok(form.copy);
    const edit = S.parse(form.body, schema);
    assert.equal(edit.head, head);
    assert.equal(edit.changelog.title, 'Исправлено');
    assert.deepEqual(S.apply(base, edit, schema), col);
    const separate = GH.form(base, col, sha, log, schema, null);
    assert.equal(S.parse(separate.body, schema).head, null);
  }
});

test('a sent form is found again by its block among the open issues', async () => {
  const { body } = GH.form(base, edited, sha, log, schema), sent = GH.block(body);
  assert.deepEqual(JSON.parse(sent).changelog, log);
  const issue = (number, body, more) => ({ number, body, ...more });
  const list = [
    issue(9, body), // a copy in a later one
    issue(8, body.replaceAll('Новый текст.', 'Другой текст.')),
    issue(7, body, { pull_request: {} }),
    issue(6, null),
    issue(5, 'Пояснение автора\r\n\r\n' + body.replace(/\n/g, '\r\n') + '\r\n\r\nСкриншот'), // as GitHub returns it
  ];
  const at = answer => async (address, opts) => {
    assert.equal(address, api + '/issues?state=open&per_page=100');
    assert.equal(opts.credentials, 'omit');
    return { ok: true, json: async () => answer };
  };
  assert.equal(await GH.find(sent, at(list)), 5);
  assert.equal(await GH.find(sent, at(list.slice(1, 4))), null);
  assert.equal(await GH.find(sent, at([])), null);
  assert.equal(GH.block('Просто вопрос'), null);
  assert.equal(GH.page(5), url + '/issues/5');
  await assert.rejects(GH.find(sent, async () => ({ status: 403 })), /ограничил/);
  // the bot has refused it or has not answered yet: the editor then replaces the text of the same Issue
  const f = fixture(), none = async (address, opts) => address.includes('/pulls?') ? { ok: true, json: async () => [] } : f.request(address, opts);
  await assert.rejects(GH.resolve(5, none), e => e.noPull && /нет открытого ПР/.test(e.message));
});

test('long text uses the clipboard path and oversized issues are stopped before navigation', () => {
  const line = { tag: 'tweak', text: 'Я'.repeat(800) };
  const form = GH.form(base, edited, sha, { ...log, lines: [line] }, schema);
  assert.ok(form.copy);
  assert.equal(new URL(form.url).searchParams.get('body'), null);
  assert.deepEqual(S.parse(form.body, schema).changelog.lines, [line]);
  assert.throws(() => GH.form(base, edited, sha, { ...log, lines: Array(50).fill(line) }, schema), /65536/);
  assert.throws(() => GH.form(base, base, sha, log, schema), /Нет изменений/);
});
