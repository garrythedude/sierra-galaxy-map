'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { github, matchesTree, REPO, OWNER_ID, BOT_ID } = require('../tools/github.js');
const { invalidate, review, loadTags } = require('../tools/map-workflow.js');
const { col, schema, texts, MapData } = require('./fixture.js');
const bot = require('../tools/bot.js');
const editor = require('../js/editor-issues.js');

const main = '1'.repeat(40), head = '2'.repeat(40);
const changes = structuredClone(col);
changes.systems[0].ru = 'Новая подпись';
const updated = MapData.toFiles(changes, schema);
function tree(files) {
  return { tree: [...Object.entries(files).map(([name, text]) => ({
    path: 'data/' + name, type: 'blob', mode: '100644',
    sha: createHash('sha1').update('blob ' + Buffer.byteLength(text) + '\0' + text).digest('hex'),
  })), { path: 'data/schema.json', type: 'blob', mode: '100644', sha: 'a'.repeat(40) }] };
}
test('exact tree check rejects unexpected files, modes, missing files, partial responses and stale data', () => {
  const valid = tree(updated);
  assert(matchesTree(tree(texts), valid, updated));
  for (const change of [
    t => { t.truncated = true; },
    t => { t.tree[0].mode = '120000'; },
    t => { t.tree[0].path = 'other'; },
    t => { t.tree.at(-1).sha = head; },
    t => t.tree.pop(),
    t => t.tree.push({ path: '.github/workflows/pages.yml' }),
  ]) {
    const bad = structuredClone(valid);
    change(bad);
    assert.equal(matchesTree(tree(texts), bad, updated), false);
  }
  assert.equal(matchesTree(tree(texts), valid, texts), false);
});

const ok = value => new Response(JSON.stringify(value));
test('read-only API never writes, and bot credentials must belong to the configured account', async () => {
  const request = async url => {
    assert.equal(url, 'https://api.github.com/user');
    return ok({ id: OWNER_ID });
  };
  const api = github({ request });
  assert.throws(() => api.create(3, 'Title', 'Body'), /Read-only/);
  assert.throws(() => api.closeIssue(3), /Read-only/);
  await assert.rejects(api.status(head, 'success', 'Ready'), /disabled/);
  await assert.rejects(api.branch('../main'), /Invalid/);
  await assert.rejects(api.read('main'), /Invalid/);
  await assert.rejects(github({ botToken: 'test', request }).authenticate(), /garrythebot/);
});

test('GitHub metadata determines Issue editor, never a username in the text', async () => {
  const issue = { number: 9, state: 'OPEN', author: { login: 'sample', databaseId: 31 }, body: 'From owner' };
  const api = github({ request: async () => ok({ data: { repository: { issue } } }) });
  assert.equal((await api.issue(9)).editorId, 31);
  issue.lastEditedAt = '2026-12-01T10:30:00Z';
  assert.equal((await api.issue(9)).editorId, null);
  issue.editor = { databaseId: OWNER_ID };
  assert.equal((await api.issue(9)).editorId, OWNER_ID);
});

test('editor → validation → publisher → owner review → invalid Issue on same SHA', async () => {
  const changelog = { author: 'Writer', title: 'Star label', lines: [{ tag: 'tweak', text: 'Обновлена подпись' }] };
  const issue = { number: 3, state: 'open', body: editor.form(col, changes, main, changelog, schema).body,
    user: { login: 'writer', id: 33 } };
  const repo = { full_name: REPO };
  const event = { repository: repo, issue, action: 'opened', sender: issue.user };
  let branch = null, pr = null, message;
  const statuses = [], reviews = [], comments = [];
  const request = async (url, options) => {
    const { method, headers } = options;
    assert.equal(options.redirect, 'error');
    const data = options.body && JSON.parse(options.body);
    const path = url.replace('https://api.github.com/repos/' + REPO, '').replace('https://api.github.com', '');
    assert.equal(headers.Authorization, 'Bearer ' +
      (path === '/graphql' || path.startsWith('/statuses/') || (method === 'GET' && path !== '/user') ? 'job' : 'machine'));
    if (path === '/user') return ok({ id: BOT_ID });
    if (path === '/graphql') return ok({ data: { repository: { issue: { ...issue, author: { login: 'writer', databaseId: 33 } } } } });
    if (path === '/git/ref/heads/main') return ok({ object: { sha: main } });
    if (path === '/git/ref/heads/edit/3') return branch ? ok({ object: { sha: branch } }) : new Response('', { status: 404 });
    if (path.startsWith('/contents/data/')) {
      const file = path.split('?')[0].split('/').pop();
      assert.equal(path.split('?ref=')[1], main);
      return ok({ type: 'file', encoding: 'base64', content: Buffer.from(texts[file]).toString('base64') });
    }
    if (path.startsWith('/commits/')) {
      const id = path.slice('/commits/'.length);
      return ok({ commit: { tree: { sha: id }, message }, author: { id: id === head ? BOT_ID : OWNER_ID } });
    }
    if (path === '/git/trees') {
      assert.deepEqual(data.tree.map(v => v.path).sort(), MapData.FILES.map(f => 'data/' + f).sort());
      for (const entry of data.tree) assert.equal(entry.content, updated[entry.path.slice(5)]);
      return ok({ sha: head });
    }
    if (path.startsWith('/git/trees/')) return ok(tree(path.includes(main) ? texts : updated));
    if (path === '/git/commits') {
      assert.deepEqual(data.parents, [main]);
      message = data.message;
      return ok({ sha: head });
    }
    if (path === '/git/refs') {
      assert.deepEqual(data, { ref: 'refs/heads/edit/3', sha: head });
      branch = head;
      return ok({});
    }
    if (path.startsWith('/pulls?')) return ok(pr ? [pr] : []);
    if (path === '/pulls') {
      assert.equal(data.head, 'edit/3');
      assert.equal(data.base, 'main');
      pr = { title: data.title, body: data.body, number: 4, user: { id: BOT_ID }, state: 'open',
        head: { repo, ref: data.head, sha: head }, base: { repo, ref: 'main', sha: main } };
      return ok(pr);
    }
    if (path === '/pulls/4') return ok(pr);
    if (path.startsWith('/pulls/4/reviews?')) return ok(reviews);
    if (path.startsWith('/issues/3/comments?')) return ok(comments);
    if (path === '/issues/3/comments') { comments.push({ user: { id: BOT_ID }, body: data.body }); return ok({}); }
    if (path === '/statuses/' + head) { statuses.push(data.state); return ok({}); }
    throw new Error('Unexpected request ' + method + ' ' + path);
  };
  const job = opts => ({ ...github({ request, token: 'job', ...opts }), wiki: async () => {} });
  await bot.run('issues', event, job({}));
  assert.equal(branch, null);
  const publisher = job({ botToken: 'machine', statuses: true });
  await publisher.authenticate();
  await bot.run('issues', event, publisher);
  assert.equal(comments.length, 1);
  assert.equal(statuses.at(-1), 'pending');
  const resolved = await editor.resolve('3', async url => ok(url.includes('/pulls?') ? [pr] : issue));
  assert.deepEqual(resolved.pair, { issue: 3, pr: 4, head });
  assert.deepEqual(resolved.changelog, changelog);
  const status = job({ statuses: true });
  const checkReview = () => review({ pull_request: pr }, status);
  reviews.push({ user: { id: OWNER_ID }, state: 'APPROVED', commit_id: main });
  reviews.push({ user: { id: 404 }, state: 'APPROVED', commit_id: head });
  await checkReview();
  assert.equal(statuses.at(-1), 'pending');
  reviews.push({ user: { id: OWNER_ID }, state: 'APPROVED', commit_id: head });
  await checkReview();
  assert.equal(statuses.at(-1), 'success');
  await invalidate({ issue: { ...issue, body: 'old event' } }, status);
  assert.equal(statuses.at(-1), 'success');
  issue.body = 'Removed the block';
  await invalidate(event, status);
  assert.equal(statuses.at(-1), 'pending');
  await assert.rejects(checkReview(), /Missing submission/);
  assert.equal(statuses.at(-1), 'failure');
  assert.equal(branch, head);
});

test('a completed map check resolves a live PR by repository, branch and SHA, including fork runs without PR metadata', async () => {
  const fork = { full_name: 'contributor/map' };
  const pr = { number: 7, state: 'open', base: { ref: 'main', repo: { full_name: REPO } },
    head: { ref: 'change', repo: fork, sha: head }, user: { id: 33 } };
  const source = { event: 'pull_request', path: '.github/workflows/map-data.yml', head_repository: fork,
    head_branch: 'change', head_sha: head, pull_requests: [{ number: pr.number }] };
  const results = [];
  const api = {
    pull: async n => { assert.equal(n, pr.number); return pr; },
    pullsForCommit: async sha => { assert.equal(sha, head); return [pr]; },
    commitInfo: async () => ({ authorId: 33, message: 'Data change' }),
    status: async (id, state) => results.push([id, state]),
  };
  const dispatch = overrides => review({ action: 'completed', workflow_run: { ...source, ...overrides } }, api);
  await dispatch({});
  await dispatch({ pull_requests: [] });
  for (const bad of [{ head_repository: { full_name: REPO } }, { head_sha: main }, { head_branch: 'other' },
    { path: '.github/workflows/other.yml' }, { event: 'push' }]) await dispatch(bad);
  pr.state = 'closed';
  await dispatch({});
  assert.deepEqual(results, [[head, 'success'], [head, 'success']]);
});

test('Sierra tag list supplies tag keys and default text', async () => {
  const tags = await loadTags(async () => new Response('tags:\n  example: example\ndefaults:\n  example: "placeholder"\n'));
  assert.deepEqual([...tags], ['example']);
  assert.deepEqual(tags.defaults, ['placeholder']);
});
