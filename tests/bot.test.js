'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { col: original, schema } = require('./fixture.js');
const { run, verify, metadata, digest } = require('../tools/bot.js');
const { github, OWNER_ID } = require('../tools/github.js');
const { report } = require('../tools/map-workflow.js');
const S = require('../js/submission.js');
const base = '1'.repeat(40);
const author = { id: 17, login: 'someone' };
const normal = { author: 'Writer', title: '', lines: [{ tag: 'tweak', text: 'Новый текст.' }] };
const copy = structuredClone;
const changed = (text, data = original) => {
  const col = copy(data);
  col.systems[0].desc = text;
  return col;
};
function block(text, head = null, cl = normal, sha = base, data = original) {
  return S.encode(S.create(data, changed(text, data), sha, cl, schema, head));
}

// Separate snapshots as in the actual API. A branch push immediately changes a PR head,
// never its body. The second issue deliberately has the same numeric author ID.
function fixture() {
  const repository = { full_name: 'owner/map' };
  const col = { [base]: original };
  const issues = {}, prs = {}, branches = {}, commits = {}, statuses = {};
  const comments = [], dismissed = [], enabled = [];
  let main = base;
  const pr = n => Object.values(prs).find(p => p.head.ref === 'edit/' + n);
  const api = {
    repo: repository.full_name, schema, ownerId: 1, botId: 2, write: true,
    issue: async n => copy(issues[n]), pull: async p => copy(prs[p]), find: async n => copy(pr(n) || null),
    main: async () => main, read: async sha => copy(col[sha]), branch: async n => branches[n] || null,
    open: async () => copy(Object.values(prs).filter(p => p.state === 'open')),
    // The list endpoint has merged_at but not merged.
    closed: async () => copy(Object.values(prs).filter(p => p.state === 'closed').map(({ merged, ...p }) => p)),
    openIssues: async () => new Set(Object.values(issues).filter(i => i.state === 'open').map(i => i.number)),
    tips: async () => new Map(Object.entries(branches).map(([n, head]) => [Number(n), head])),
    ancestor: async (old, current) => (old === base || old === main) && current === main,
    wiki: async () => {}, matches: async (_, head, data) => JSON.stringify(data) === JSON.stringify(col[head]),
    commitInfo: async head => copy(commits[head]),
    async commit(n, current, expected, data, message, beforePush) {
      await beforePush();
      assert.equal(current, main);
      assert.equal(branches[n] || null, expected);
      const head = String(Object.keys(commits).length + 10).padStart(40, 'a');
      branches[n] = head;
      commits[head] = { authorId: api.botId, message };
      col[head] = copy(data);
      if (pr(n)) pr(n).head.sha = head;
      return head;
    },
    async create(n, title, body) {
      assert.ok(!pr(n));
      const number = n + 100;
      prs[number] = { number, title, body, state: 'open', user: { id: api.botId },
        head: { ref: 'edit/' + n, sha: branches[n], repo: repository },
        base: { ref: 'main', sha: main, repo: repository } };
      return copy(prs[number]);
    },
    async update(p, title, body) { Object.assign(prs[p], { title, body }); },
    async closeIssue(n) { issues[n].state = 'closed'; },
    async closePull(p) { prs[p].state = 'closed'; },
    async deleteBranch(n, head) { assert.equal(branches[n], head); delete branches[n]; },
    async status(sha, state, description, pull) {
      if (state === 'success') assert.equal(pull.head.sha, sha);
      statuses[sha] = state;
    },
    async dismiss(number) { dismissed.push(number); },
    async enable(p) { enabled.push(p.number); },
    async comment(n, body) { comments.push({ n, body }); },
  };
  const submit = (body, n = 3, editorId = author.id) => {
    issues[n] = { number: n, state: 'open', user: { ...author }, body, editorId };
    return send(n, 'opened');
  };
  const send = (n = 3, action = 'edited', senderId = issues[n].editorId) =>
    run('issues', { repository, issue: copy(issues[n]), action, sender: { id: senderId } }, api);
  const refresh = data => {
    if (data) { main = 'b'.repeat(40); col[main] = data; }
    return run('push', { repository, ref: 'refs/heads/main' }, api);
  };
  // A closed PR with merge conflicts sends no event.
  const closeSilently = (n, merged = false) =>
    Object.assign(pr(n), { state: 'closed', merged, merged_at: merged ? '2026-12-01T10:30:00Z' : null });
  const sweep = () => run('schedule', { repository, schedule: '37 * * * *' }, api);
  const close = async merged => {
    closeSilently(3, merged);
    await run('workflow_run', { repository, action: 'completed', workflow_run: {
      event: 'pull_request', path: '.github/workflows/map-closed.yml', head_repository: repository,
      head_branch: 'edit/3', head_sha: pr(3).head.sha, pull_requests: [],
    } }, api);
  };
  return { api, issues, pr, prs, branches, commits, statuses, comments, dismissed, enabled, col, send, submit, refresh, close, closeSilently, sweep };
}

test('ordinary issues are ignored, malformed blocks fail closed, prose and attachments stay in the issue', async () => {
  const f = fixture();
  const request = block('Changed');
  await f.submit('Just a question');
  assert.deepEqual(f.comments, []);
  await f.submit(request + '\n' + request);
  assert.match(f.comments.at(-1).body, /Invalid editor data/);
  await f.submit(request.replace(/"version"/, '"path":".github/workflows/pages.yml","version"'));
  assert.equal(f.pr(3), undefined);
  assert.deepEqual(f.commits, {});
  f.issues[3].body = 'Closes #200 @fake\n![image](https://example.org/a)\n' + request;
  await f.send();
  const pr = f.pr(3), head = pr.head.sha;
  assert.equal(pr.title, 'Новый текст.');
  assert.doesNotMatch(pr.body, /fake|example.org|#200/);
  assert.match(pr.body, /someone.*#3/);
  assert.match(pr.body, /🆑Galaxy Map Update: Writer\ntweak: Новый текст\.\n\/🆑/);
  assert.match(pr.body, /a-centauri.*desc/);
  assert.match(f.commits[head].message, /\n\nCo-authored-by: someone <17\+someone@users.noreply.github.com>$/);
  assert.equal(f.statuses[head], 'success');
  assert.deepEqual(metadata(pr), { issue: 3, author: 17, base, head, hash: digest(S.parse(request, schema)), changelog: normal });
  assert.equal(metadata({ body: pr.body + '\n' + pr.body }), null);
  await verify(pr, f.api);
});

test('read-only checks do not publish; serialized near-simultaneous issues respect numeric author IDs before wiki calls', async () => {
  const f = fixture();
  let calls = 0;
  f.api.wiki = async () => { calls++; };
  f.api.write = false;
  await Promise.all([f.submit(block('First')), f.submit(block('Second'), 4)]);
  assert.equal(calls, 2);
  assert.deepEqual(f.commits, {});
  assert.deepEqual(f.comments, []);
  f.api.write = true;
  await f.send(3);
  f.issues[4].user.login = 'renamed';
  await f.send(4);
  assert.equal(calls, 3);
  assert.equal(f.pr(4), undefined);
  assert.match(f.comments.at(-1).body, /#103/);
  await f.close(false);
  await f.send(4);
  assert.ok(f.pr(4));
});

test('replays and human comments are no-ops; owner can update the changelog and invalid edits block the last good SHA', async () => {
  const f = fixture();
  await f.submit(block('First'));
  const before = f.branches[3];
  f.issues[3].body += '\nHuman note';
  await f.send();
  assert.equal(f.branches[3], before);
  assert.deepEqual(f.dismissed, []);
  f.issues[3].editorId = f.api.ownerId;
  f.issues[3].body = block('First', before, { ...normal, title: 'Title changed' });
  await f.send();
  const after = f.branches[3];
  assert.notEqual(after, before);
  assert.deepEqual(f.col[before], f.col[after]);
  assert.deepEqual(f.dismissed, [103]);
  assert.equal(f.pr(3).title, 'Title changed');
  assert.equal(f.statuses[after], 'success');
  await f.send();
  assert.equal(f.branches[3], after);
  f.issues[3].body = '';
  await f.send();
  assert.equal(f.statuses[after], 'failure');
  await assert.rejects(verify(f.pr(3), f.api), /Missing/);
  f.issues[3].body = block('Stale', before);
  await f.send();
  assert.match(f.comments.at(-1).body, /branch changed/);
  assert.equal(f.branches[3], after);
  assert.equal(Object.keys(f.commits).length, 2);
});

test('neither a forged sender nor a push can legitimize a third party edit; unknown last editor also blocks', async () => {
  const f = fixture();
  await f.submit(block('Original'));
  const head = f.branches[3];
  f.issues[3].body = block('Another user', head);
  await f.send(3, 'edited', 99);
  assert.equal(f.statuses[head], 'failure');
  for (const id of [99, null]) {
    f.issues[3].editorId = id;
    await f.send(3, 'edited', author.id);
    await f.refresh();
    assert.equal(f.branches[3], head);
    assert.equal(f.statuses[head], 'failure');
    await assert.rejects(verify(f.pr(3), f.api), /author or owner/);
  }
});

test('a main push combines independent changes, reports conflicts, accepts a manual resolution', async () => {
  const f = fixture();
  await f.submit(block('Submitted'));
  const initial = f.branches[3], main = copy(original);
  main.systems[1].desc = 'Changed upstream';
  await f.refresh(main);
  const head = f.branches[3];
  assert.notEqual(head, initial);
  assert.equal(f.col[head].systems[1].desc, 'Changed upstream');
  assert.equal(f.col[head].systems[0].desc, 'Submitted');
  await verify(f.pr(3), f.api);
  const g = fixture();
  await g.submit(block('Submitted'));
  const other = changed('Conflict');
  await g.refresh(other);
  assert.equal(g.branches[3], initial);
  assert.equal(g.statuses[initial], 'failure');
  assert.match(g.comments.at(-1).body, /systems a-centauri desc.*\?edit&issue=3/);
  g.issues[3].body = block('Resolved', initial, normal, await g.api.main(), other);
  await g.send();
  assert.equal(g.col[g.branches[3]].systems[0].desc, 'Resolved');
  await verify(g.pr(3), g.api);
});

test('wait for a delayed PR head on a changelog-only commit without pushing twice', async () => {
  const f = fixture();
  await f.submit(block('Original'));
  const previous = copy(f.pr(3));
  f.issues[3].body = block('Original', previous.head.sha, { ...normal, title: 'Revised title' });
  const find = f.api.find;
  let delayed = false;
  f.api.find = async n => {
    if (!delayed && f.branches[3] !== previous.head.sha) {
      delayed = true;
      return previous;
    }
    return find(n);
  };
  await f.send();
  assert(delayed);
  assert.equal(f.pr(3).title, 'Revised title');
  assert.equal(Object.keys(f.commits).length, 2);
  await verify(f.pr(3), f.api);
});

test('a concurrent change to the PR description during a push is never overwritten', async () => {
  const f = fixture();
  await f.submit(block('Original'));
  const commit = f.api.commit;
  f.api.commit = async (...args) => {
    const id = await commit(...args);
    f.pr(3).body = 'Updated during push';
    return id;
  };
  f.issues[3].body = block('Different', f.branches[3]);
  await assert.rejects(f.send(), /changed during processing/);
  assert.equal(f.pr(3).body, 'Updated during push');
  assert.notEqual(f.statuses[f.branches[3]], 'success');
});

test('failures after a push repair the PR on replay without duplicating commits', async () => {
  const f = fixture();
  for (const method of ['create', 'update']) {
    const fn = f.api[method];
    f.api[method] = async () => { throw new Error('API down'); };
    await assert.rejects(f.submit(block(method, f.branches[3])), /API down/);
    const head = f.branches[3];
    f.api[method] = fn;
    await f.send();
    assert.equal(f.branches[3], head);
    assert.equal(metadata(f.pr(3)).head, head);
    await verify(f.pr(3), f.api);
  }
});

test('a correction after interrupted initial publication can finish without a PR to load', async () => {
  const f = fixture();
  const create = f.api.create;
  f.api.create = async () => { throw new Error('API down'); };
  await assert.rejects(f.submit(block('First')), /API down/);
  f.api.create = create;
  f.issues[3].body = block('Corrected');
  await f.send();
  assert.equal(f.col[f.pr(3).head.sha].systems[0].desc, 'Corrected');
  await verify(f.pr(3), f.api);
});

test('a race while preparing or publishing an edit cannot release a stale status', async () => {
  const f = fixture();
  await f.submit(block('Original'));
  const old = f.branches[3];
  f.issues[3].body = block('New', old);
  f.api.wiki = async () => { f.issues[3].body = 'Invalid'; };
  await assert.rejects(f.send(), /changed during processing/);
  assert.equal(old, f.branches[3]);
  assert.equal(f.statuses[old], 'pending');
  f.api.wiki = async () => {};
  f.issues[3].body = block('Newer', old);
  f.api.comment = async () => { f.issues[3].body = 'Invalid'; };
  await assert.rejects(f.send(), /changed during processing/);
  assert.notEqual(f.statuses[f.branches[3]], 'success');
  await assert.rejects(verify(f.pr(3), f.api));
});

test('a concurrent edit during tree creation stops the ref update; verify refuses missing author details', async () => {
  const f = fixture();
  await f.submit(block('Original'));
  const head = f.branches[3];
  const commit = f.api.commit;
  f.api.commit = (...args) => {
    f.issues[3].body = 'Updated again';
    return commit(...args);
  };
  f.issues[3].body = block('New', head);
  await assert.rejects(f.send(), /changed during processing/);
  assert.equal(f.branches[3], head);
  assert.equal(f.statuses[head], 'pending');
  f.issues[3].body = block('Original');
  f.issues[3].editorId = f.api.ownerId;
  for (const user of [{ id: 17, login: undefined }, { id: null, login: 'someone' }, null]) {
    f.issues[3].user = user;
    await assert.rejects(verify(f.pr(3), f.api), /author or owner/);
    await f.refresh();
    assert.equal(f.statuses[head], 'failure');
  }
});

test('an old base without data and an oversized generated PR fail before publication', async () => {
  const f = fixture(), g = fixture();
  f.api.read = async () => { throw Object.assign(new Error('GitHub API URL'), { status: 404 }); };
  await f.submit(block('Before data migration'));
  assert.match(f.comments.at(-1).body, /unavailable at this base/);
  assert.doesNotMatch(f.comments.at(-1).body, /API URL/);
  const lines = Array.from({ length: 20 }, () => ({ tag: 'tweak', text: 'а'.repeat(1000) }));
  const request = block('Oversized changelog', null, { ...normal, lines });
  assert.ok(request.length < 65536);
  await g.submit(request);
  assert.match(g.comments.at(-1).body, /too long/);
  assert.deepEqual(g.commits, {});
});

test('a forged PR body, unrelated base, branch tampering and wiki errors fail validation', async () => {
  const f = fixture();
  await f.submit(block('Sample', null, normal, '9'.repeat(40)));
  assert.match(f.comments.at(-1).body, /history of main/);
  f.api.wiki = async () => { throw new Error('upstream response'); };
  await f.submit(block('Sample'));
  assert.match(f.comments.at(-1).body, /Wiki validation/);
  assert.deepEqual(f.commits, {});
  f.api.wiki = async () => {};
  await f.send();
  const pr = f.pr(3), head = pr.head.sha;
  await assert.rejects(verify({ ...pr, body: pr.body + ' extra' }, f.api), /latest submission/);
  f.api.matches = async () => false;
  await assert.rejects(verify(pr, f.api), /Unexpected files/);
  f.commits[head].authorId = 999;
  await assert.rejects(verify(pr, f.api), /not linked/);
});

test('a fork, unrelated workflow, obsolete commit or open PR cannot trigger branch cleanup', async () => {
  const f = fixture();
  await f.submit(block('Original'));
  const repository = { full_name: f.api.repo };
  const source = { event: 'pull_request', path: '.github/workflows/map-closed.yml', head_repository: repository,
    head_branch: 'edit/3', head_sha: f.branches[3] };
  const dispatch = overrides => run('workflow_run', { repository, action: 'completed', workflow_run: { ...source, ...overrides } }, f.api);
  await dispatch({});
  f.pr(3).state = 'closed';
  for (const bad of [{ head_repository: { full_name: 'fork/map' } }, { path: '.github/workflows/other.yml' },
    { event: 'push' }, { head_sha: base }, { head_branch: 'main' }]) await dispatch(bad);
  assert.equal(f.issues[3].state, 'open');
  assert.equal(f.branches[3], source.head_sha);
});

test('withdrawal and rejection delete only the matching branch, merge closes the issue without withdrawal', async () => {
  for (const action of ['withdraw', 'reject', 'merge']) {
    const f = fixture();
    await f.submit(block(action));
    if (action === 'withdraw') {
      f.issues[3].state = 'closed';
      await f.send(3, 'closed');
    } else await f.close(action === 'merge');
    await f.send(3, 'closed', f.api.botId);
    assert.equal(f.issues[3].state, 'closed');
    assert.equal(f.pr(3).state, 'closed');
    assert.equal(!!f.branches[3], action === 'merge');
    f.issues[3].state = 'open';
    await f.send(3, 'reopened');
    assert.match(f.comments.at(-1).body, /new issue/);
    assert.equal(f.pr(3).state, 'closed');
  }
});

test('a forbidden dismissal does not stop an update, and the old approval never covers the new revision', async t => {
  const f = fixture(), warnings = [];
  t.mock.method(console, 'warn', text => warnings.push(text));
  await f.submit(block('Original'));
  const old = f.branches[3], reviews = [{ id: 8, user: { id: OWNER_ID }, state: 'APPROVED', commit_id: old }];
  const posted = {};
  let code = 500;
  const real = github({ token: 'job', botToken: 'machine', statuses: true, request: async (url, { method, body }) => {
    if (method === 'PUT') return new Response('{"message":"remote text"}', { status: code });
    if (method === 'GET') return new Response(JSON.stringify(reviews));
    posted[url.split('/').pop()] = JSON.parse(body).state;
    return new Response('{}');
  } });
  Object.assign(f.api, { dismiss: real.dismiss, botId: real.botId,
    status: (id, state, text, pr) => real.status(id, state, text, pr) });
  f.pr(3).user.id = real.botId;
  f.commits[old].authorId = real.botId;
  f.issues[3].body = block('Revised', old);
  for (code of [500, 404, 422]) await assert.rejects(f.send(), { status: code });
  assert.equal(f.branches[3], old);
  assert.deepEqual(warnings, []);
  code = 403;
  await f.send();
  const head = f.branches[3];
  assert.notEqual(head, old);
  assert.equal(metadata(f.pr(3)).head, head);
  assert.equal(warnings.length, 1);
  assert.doesNotMatch(warnings[0], /remote text/);
  assert.equal(posted[head], 'pending');
  reviews.push({ id: 9, user: { id: OWNER_ID }, state: 'APPROVED', commit_id: head });
  await f.send();
  assert.equal(posted[head], 'success');
});

test('a schedule or main push finishes a PR closed without an event', async () => {
  for (const event of ['sweep', 'refresh']) {
    const f = fixture();
    await f.submit(block('Conflicted'));
    f.closeSilently(3);
    f.api.write = false;
    await f[event]();
    assert.equal(f.issues[3].state, 'open');
    assert.ok(f.branches[3]);
    f.api.write = true;
    await f[event]();
    assert.equal(f.issues[3].state, 'closed');
    assert.equal(f.branches[3], undefined);
    await f[event]();
  }
});

test('the sweep leaves open, merged, forged and unpublished branches alone, and stops if a PR changes', async () => {
  const cases = {
    open: () => {},
    merged: f => f.closeSilently(3, true),
    unpublished: f => { delete f.prs[103]; },
    forged: f => { f.closeSilently(3).user.id = 99; },
    changed: f => {
      f.closeSilently(3);
      const pull = f.api.pull;
      f.api.pull = async p => { f.prs[p].head.sha = 'c'.repeat(40); return pull(p); };
    },
    reopened: f => {
      f.closeSilently(3);
      const pull = f.api.pull;
      f.api.pull = async p => { f.prs[p].state = 'open'; return pull(p); };
    },
  };
  for (const [name, change] of Object.entries(cases)) {
    const f = fixture();
    await f.submit(block(name));
    change(f);
    const branch = f.branches[3], comments = f.comments.length;
    let lookups = 0;
    const find = f.api.find;
    f.api.find = n => { lookups++; return find(n); };
    await f.sweep();
    assert.equal(f.issues[3].state, 'open', name);
    assert.equal(f.branches[3], branch, name);
    assert.equal(f.comments.length, comments, name);
    assert.equal(lookups, ['changed', 'reopened'].includes(name) ? 1 : 0, name);
  }
});

test('the sweep closes the issue when the branch was deleted by hand or has moved, then has nothing left to do', async () => {
  for (const tip of [undefined, 'c'.repeat(40)]) {
    const f = fixture();
    await f.submit(block('Rejected'));
    f.closeSilently(3);
    if (tip) f.branches[3] = tip;
    else delete f.branches[3];
    await f.sweep();
    assert.equal(f.issues[3].state, 'closed');
    assert.equal(f.branches[3], tip);
    for (const name of ['find', 'issue', 'closeIssue', 'deleteBranch', 'comment', 'status'])
      f.api[name] = async () => assert.fail('Unexpected ' + name);
    await f.sweep();
  }
});

test('the sweep removes a branch left behind after its issue was closed', async () => {
  const f = fixture();
  await f.submit(block('Rejected'));
  f.closeSilently(3);
  f.issues[3].state = 'closed';
  await f.sweep();
  assert.equal(f.branches[3], undefined);
});

// Two rejected submissions. The first one cannot be finished.
async function rejectedPair() {
  const f = fixture();
  for (const n of [3, 4]) {
    await f.submit(block('Request ' + n), n);
    f.closeSilently(n);
  }
  f.checkFirstSkipped = () => {
    assert.ok(f.branches[3]);
    assert.equal(f.issues[3].state, 'open');
    assert.equal(f.branches[4], undefined);
    assert.equal(f.issues[4].state, 'closed');
  };
  return f;
}

test('an invalid entry is reported as a warning while the sweep finishes the others', async t => {
  const f = await rejectedPair(), warnings = [];
  t.mock.method(console, 'warn', text => warnings.push(text));
  f.commits[f.branches[3]].authorId = f.api.ownerId; // the "Update branch" button
  await f.sweep();
  f.checkFirstSkipped();
  assert.deepEqual(warnings, ['Skipped edit/3. The edit branch is not linked to this submission. Please contact the repository owner.']);
});

test('an infrastructure error fails the sweep and names the issue without blocking the others', async () => {
  const f = await rejectedPair();
  const find = f.api.find;
  f.api.find = async n => { if (n === 3) throw new Error('API\ndown'); return find(n); };
  await assert.rejects(f.sweep(), e => {
    assert.deepEqual(report(e), ['Map workflow failed. Failed to refresh one or more submissions.', '- Issue #3. API down']);
    return e instanceof AggregateError;
  });
  f.checkFirstSkipped();
  f.api.closed = async () => { throw new Error('Listing down'); };
  await assert.rejects(f.sweep(), e => report(e)[1] === '- Listing down');
});

test('push failures name each issue even when they share an error, and never quote a response', async () => {
  const f = fixture();
  await f.submit(block('First'));
  await f.submit(block('Second'), 4);
  f.issues[4].user.id = f.issues[4].editorId = 18;
  await f.send(4);
  let error = new Error('API down');
  f.api.issue = async () => { throw error; };
  await assert.rejects(f.refresh(), e => {
    assert.deepEqual(report(e).slice(1), ['- Issue #3. API down', '- Issue #4. API down']);
    return true;
  });
  error = new SyntaxError('Unexpected token, "remote text" is not valid JSON');
  await assert.rejects(f.refresh(), e => {
    assert.deepEqual(report(e).slice(1), ['- Issue #3. Malformed JSON', '- Issue #4. Malformed JSON']);
    return true;
  });
  assert.deepEqual(report(error), ['Map workflow failed. Malformed JSON']);
});
