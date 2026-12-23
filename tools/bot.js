/* Map submissions. The workflow serializes publishers. The event is a hint about what to
   reconcile, never the source of the map, the author, the target branch or the PR contents. */
'use strict';
const { createHash } = require('node:crypto');
const MD = require('../js/data.js');
const S = require('../js/submission.js');

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const id = n => Number.isSafeInteger(n) && n > 0;
const sha = s => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s);
const body = o => (o.body || '').replace(/\r\n/g, '\n');
const validAuthor = issue => id(issue.user?.id) && typeof issue.user.login === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]*$/.test(issue.user.login);
const authorized = (api, issue, userId) => id(userId) && (userId === issue.user?.id || userId === api.ownerId);

// Only these messages can be posted to GitHub. Never echo issue text or API errors.
class Invalid extends Error {}
function requireValid(value, reason) {
  if (!value) throw new Invalid(reason);
}
function plain(value) {
  const clean = String(value).replace(/[^\p{L}\p{M}\p{N} ,.'():+!?–—-]+/gu, ' ').trim();
  return [...clean].slice(0, 200).join('').trimEnd();
}
function validated(fn) {
  try { return fn(); }
  catch (e) { throw new Invalid('Invalid editor data. ' + plain(e.message)); }
}

// This marker is for the editor. Trust only a PR with the exact regenerated title/body and
// a matching bot commit. In particular another user's PR cannot claim an author's slot.
function metadata(pr) {
  const marks = body(pr).match(/^<!-- galaxy-map-pr:.*$/gm);
  if (marks?.length !== 1) return null;
  const found = /^<!-- galaxy-map-pr:([A-Za-z0-9+/]+=*) -->$/.exec(marks[0]);
  if (!found) return null;
  try {
    const m = JSON.parse(Buffer.from(found[1], 'base64').toString('utf8'));
    if (id(m.issue) && id(m.author) && sha(m.base) && sha(m.head) && /^[a-f0-9]{64}$/.test(m.hash) &&
        Array.isArray(m.changelog?.lines)) return m;
  } catch { /* malformed marker */ }
  return null;
}

function linked(pr, api) {
  const n = Number(/^edit\/([1-9]\d*)$/.exec(pr.head?.ref)?.[1]);
  return id(n) && pr.user?.id === api.botId && pr.head.repo?.full_name === api.repo &&
    pr.base.repo?.full_name === api.repo && pr.base.ref === 'main' && sha(pr.head.sha) ? n : null;
}

// The commit records which request produced its tree, including changelog-only edits.
// This also permits recovery after a failure between pushing and creating/updating the PR.
function message(issue, main, hash) {
  const { id, login } = issue.user;
  return `Update the galaxy map for issue #${issue.number}\n\n` +
    `Galaxy-Map: ${issue.number} ${id} ${main} ${hash}\n\n` +
    `Co-authored-by: ${login} <${id}+${login}@users.noreply.github.com>`;
}
async function proof(api, issue, head) {
  const info = await api.commitInfo(head);
  const m = /^Galaxy-Map: (\d+) (\d+) ([0-9a-f]{40}) ([0-9a-f]{64})$/m.exec(info.message);
  requireValid(info.authorId === api.botId && m && Number(m[1]) === issue.number && Number(m[2]) === issue.user.id,
    'The edit branch is not linked to this submission. Please contact the repository owner.');
  return { base: m[3], hash: m[4] };
}

function describe(issue, plan, head) {
  const { main, hash, changes, submission: { changelog } } = plan;
  const title = plain(changelog.title || changelog.lines[0].text) || 'Update the galaxy map';
  const marker = Buffer.from(JSON.stringify({
    issue: issue.number, author: issue.user.id, base: main, head, hash, changelog,
  })).toString('base64');
  const summary = changes.map(c => {
    const fields = c.fields.map(f => f.field).join(', ');
    return `- ${c.op} ${c.name}` + (c.key ? ' `' + c.key + '`' : '') + (fields ? ` (${fields})` : '');
  });
  const text = [
    `Submitted by \`${issue.user.login}\` in #${issue.number}.`, '',
    '## Map changes', ...summary, '', '## Changelog', '```text',
    `🆑Galaxy Map Update: ${changelog.author}`,
    ...changelog.lines.map(l => `${l.tag}: ${l.text}`),
    '/🆑', '```', '', `<!-- galaxy-map-pr:${marker} -->`,
  ].join('\n');
  requireValid(text.length <= 65536, 'The pull request description is too long. Shorten the changelog or split the submission.');
  return { title, body: text };
}

// Recompute the map from the original base and the current main. Never use a PR tree as input.
async function prepare(api, issue, submission, main, head, unpublished = false) {
  const hash = digest(submission);
  const previous = head && await proof(api, issue, head);
  const same = previous?.hash === hash;
  // An interrupted first publication can leave a bot commit but no PR to load in the editor.
  // Until a PR exists, an authorized correction of the original issue still has a null head.
  const expected = unpublished ? null : head;
  requireValid(same || submission.head === expected, 'The edit branch changed. Load the latest version in the editor.');
  requireValid(await api.ancestor(submission.base, main), 'The base commit is not in the history of main.');
  let base;
  try { base = await api.read(submission.base); }
  catch (e) {
    if (e.status === 404 || e instanceof SyntaxError) throw new Invalid('Map files are unavailable at this base commit. Refresh the editor.');
    throw e;
  }
  const ours = validated(() => S.apply(base, submission, api.schema, api.tags));
  const current = main === submission.base ? base : await api.read(main);
  const { col, conflicts } = validated(() => S.merge(base, ours, current, api.schema));
  if (conflicts.length) {
    const list = conflicts.slice(0, 8).map(c => plain([c.name, c.key, c.field].join(' '))).join(', ');
    throw new Invalid('Resolve conflicts with main in the editor. Conflicting fields: ' + list);
  }
  const invalid = MD.validate(col, api.schema).errors;
  if (invalid.length) throw new Invalid('Map validation failed. ' + plain(MD.format(invalid[0])));
  const changes = MD.diff(current, col, api.schema);
  requireValid(changes.length, 'No map changes remain relative to main.');
  const plan = { col, main, hash, submission, changes, reuse: same && previous.base === main };
  describe(issue, plan, main); // check the body length before writing a commit
  return plan;
}

function sameDescription(pr, expected) {
  return pr.title === expected.title && body(pr) === expected.body;
}
async function checkLimit(api, issue) {
  for (const other of await api.open()) {
    const n = linked(other, api);
    if (!n || n === issue.number || other.state !== 'open') continue;
    const source = await api.issue(n);
    requireValid(source.user?.id !== issue.user.id, `Only one open submission is allowed per author. See #${other.number}.`);
  }
}

// Reject a stale result even when GitHub has delivered an old event again. A new event will
// handle the changed state. An infrastructure error or stale result must never post success.
async function guard(api, issue, pr, head, main, retry = 0) {
  const n = issue.number;
  const [fresh, linkedPR, tip, current] = await Promise.all([api.issue(n), api.find(n), api.branch(n), api.main()]);
  if (fresh.state !== 'open' || fresh.user?.id !== issue.user.id || fresh.user.login !== issue.user.login || fresh.editorId !== issue.editorId ||
      body(fresh) !== body(issue) || current !== main ||
      (pr ? !linkedPR || linkedPR.state !== 'open' || linked(linkedPR, api) !== n ||
        linkedPR.number !== pr.number || !sameDescription(linkedPR, { title: pr.title, body: body(pr) })
        : linkedPR)) throw new Error('Submission changed during processing. Retry the latest revision.');
  if (tip === head && (!pr || linkedPR.head.sha === head)) return linkedPR;
  // GitHub can serve the previous revision briefly on either endpoint after a push.
  // Only wait for that exact SHA. Recheck all mutable state on every attempt.
  const expected = new Set([head, pr?.head.sha]);
  if (!pr || head === pr.head.sha || !expected.has(tip) || !expected.has(linkedPR.head.sha) || retry >= 5)
    throw new Error('Submission changed during processing. Unexpected branch or PR revision.');
  await new Promise(resolve => setTimeout(resolve, 500 * 2 ** retry));
  return guard(api, issue, pr, head, main, retry + 1);
}

async function verify(pr, api) {
  const n = linked(pr, api);
  requireValid(n && pr.state === 'open', 'Not an open map submission.');
  const issue = await api.issue(n);
  requireValid(issue.state === 'open' && validAuthor(issue) && authorized(api, issue, issue.editorId),
    'Issue closed or not edited by its author or owner.');
  const submission = validated(() => S.parse(body(issue), api.schema, api.tags));
  requireValid(submission, 'Missing submission block.');
  const main = await api.main(), head = pr.head.sha;
  const plan = await prepare(api, issue, submission, main, head);
  requireValid(plan.reuse && sameDescription(pr, describe(issue, plan, head)), 'Pull request does not match the latest submission.');
  requireValid(await api.matches(main, head, plan.col), 'Unexpected files or data on the edit branch.');
  await guard(api, issue, pr, head, main);
}

async function publish(api, issue, pr, head, main, submission) {
  const n = issue.number;
  if (!pr) await checkLimit(api, issue);
  const plan = await prepare(api, issue, submission, main, head, !pr);
  try { await api.wiki(plan.col); }
  catch { throw new Invalid('Wiki validation failed. Check the linked articles in the editor.'); }
  if (!api.write) return;
  if (!pr) await checkLimit(api, issue);
  if (!plan.reuse) {
    await guard(api, issue, pr, head, main);
    if (pr) {
      // An empty commit (only the changelog changed) may not invalidate code reviews.
      await api.dismiss(pr.number);
      await guard(api, issue, pr, head, main);
    }
    head = await api.commit(n, main, head, plan.col, message(issue, main, plan.hash),
      () => guard(api, issue, pr, head, main));
  }
  requireValid(await api.matches(main, head, plan.col), 'Unexpected files or data on the edit branch.');
  const description = describe(issue, plan, head);
  pr = await guard(api, issue, pr, head, main);
  if (!pr) pr = await api.create(n, description.title, description.body);
  else if (!sameDescription(pr, description)) {
    await api.update(pr.number, description.title, description.body);
    pr = await api.pull(pr.number);
  }
  if (pr.head.sha !== head || !sameDescription(pr, description)) throw new Error('Pull request update has not propagated yet.');
  await api.comment(n, `Tracking this submission in #${pr.number}. To revise it, update this issue using the map editor.`);
  await guard(api, issue, pr, head, main);
  await verify(pr, api);
  await api.status(head, 'success', 'Map matches the latest authorized submission and main', pr);
  await api.enable(pr);
}

async function finish(api, issue, pr, withdraw) {
  if (!api.write || !pr) return;
  const n = issue.number;
  if (linked(pr, api) !== n || !id(issue.user?.id)) return;
  await proof(api, issue, pr.head.sha);
  if (withdraw && pr.state === 'open') {
    if ((await api.issue(n)).state !== 'closed') return;
    await api.closePull(pr.number);
  }
  const latest = await api.pull(pr.number);
  if (latest.state !== 'closed' || linked(latest, api) !== n || latest.head.sha !== pr.head.sha) return;
  if (issue.state === 'open') await api.closeIssue(n);
  if (!latest.merged && !latest.merged_at && await api.branch(n) === latest.head.sha) {
    await api.deleteBranch(n, latest.head.sha);
  }
}

async function reconcile(api, n, event) {
  if (!id(n)) return;
  const issue = await api.issue(n);
  if (issue.pull_request || issue.number !== n) return;
  if (event && (event.issue.user?.id !== issue.user?.id || body(event.issue) !== body(issue) ||
      event.issue.state !== issue.state)) return;
  const pr = await api.find(n);
  if (pr && linked(pr, api) !== n) return;
  if (!validAuthor(issue)) {
    if (pr?.state === 'open' && api.write) await api.status(pr.head.sha, 'failure', 'Issue author unavailable');
    return;
  }
  if (pr?.state === 'closed') {
    if (issue.state === 'open' && api.write) await api.comment(n, 'This submission is closed. Please create a new issue to submit again.');
    return;
  }
  if (issue.state === 'closed') {
    if (event?.action === 'closed' && authorized(api, issue, event.sender?.id)) await finish(api, issue, pr, true);
    else if (pr && api.write) await api.status(pr.head.sha, 'failure', 'The submission issue is closed');
    return;
  }
  if (pr && api.write) await api.status(pr.head.sha, 'pending', 'Checking the latest submission');
  try {
    const submission = validated(() => S.parse(body(issue), api.schema, api.tags));
    if (!submission && !pr) return; // unrelated issue
    requireValid(authorized(api, issue, issue.editorId) && (!event || authorized(api, issue, event.sender?.id)),
      'Only the issue author or repository owner can update this submission.');
    requireValid(submission, 'The editor block is missing. Restore the complete block in this issue.');
    const head = await api.branch(n), main = await api.main();
    requireValid(!pr || head === pr.head.sha, 'The edit branch and pull request do not match.');
    await publish(api, issue, pr, head, main, submission);
  } catch (e) {
    if (!(e instanceof Invalid)) throw e;
    if (!api.write) return;
    const fresh = await api.issue(n);
    if (fresh.state !== 'open' || body(fresh) !== body(issue) || fresh.editorId !== issue.editorId) return;
    if (pr) await api.status(pr.head.sha, 'failure', 'Submission needs attention. See the linked issue.');
    const link = pr ? ` [Continue editing](https://garrythedude.github.io/sierra-galaxy-map/?edit&issue=${n}).` : '';
    await api.comment(n, `Could not apply this submission. ${e.message}${link}`);
  }
}

// Closing a PR with merge conflicts starts no pull_request workflow. Finish rejected PRs that
// left an open Issue or their own branch tip. A branch that moved afterwards is kept, so once
// its Issue is closed no work remains. finish() rechecks the live state.
async function sweep(api, errors) {
  if (!api.write) return;
  const rejected = new Map();
  for (const pr of await api.closed()) {
    const n = linked(pr, api);
    if (n && !pr.merged_at) rejected.set(n, pr.head.sha);
  }
  if (!rejected.size) return;
  const tips = await api.tips(), open = await api.openIssues();
  for (const [n, head] of rejected) {
    if (tips.get(n) !== head && !open.has(n)) continue;
    try {
      const pr = await api.find(n);
      if (pr?.state === 'closed' && !pr.merged && !pr.merged_at) await finish(api, await api.issue(n), pr, false);
    } catch (e) {
      // Retrying cannot repair an invalid entry. Leave it to the owner without failing every run.
      if (e instanceof Invalid) console.warn(`Skipped edit/${n}. ${e.message}`);
      else errors.push(failure(e, n));
    }
  }
}

// Failed reads are cached, so several submissions can share one error. Wrap it for each Issue.
const failure = (e, issue) => Object.assign(new Error(e.message, { cause: e }), { issue });

async function run(eventName, event, api) {
  if (event.repository.full_name !== api.repo) return;
  if (eventName === 'issues' && ['opened', 'edited', 'closed', 'reopened'].includes(event.action)) {
    return reconcile(api, event.issue.number, event);
  }
  if (eventName === 'workflow_run' && event.action === 'completed') {
    // Closed PRs often have an empty workflow_run.pull_requests array. Resolve the
    // reserved branch against the live API, then verify author, commit and state.
    const source = event.workflow_run;
    if (source?.event !== 'pull_request' || source.path !== '.github/workflows/map-closed.yml' ||
        source.head_repository?.full_name !== api.repo || !sha(source.head_sha)) return;
    const n = Number(/^edit\/([1-9]\d*)$/.exec(source.head_branch)?.[1]);
    if (!id(n)) return;
    const pr = await api.find(n);
    if (pr?.state === 'closed' && linked(pr, api) === n && pr.head.sha === source.head_sha)
      await finish(api, await api.issue(n), pr, false);
  }
  const push = eventName === 'push' && event.ref === 'refs/heads/main';
  if (push || eventName === 'schedule') {
    const errors = [];
    if (push) for (const pr of await api.open()) {
      const n = linked(pr, api);
      try { await reconcile(api, n); }
      catch (e) { errors.push(failure(e, n)); }
    }
    try { await sweep(api, errors); }
    catch (e) { errors.push(failure(e)); }
    if (errors.length) throw new AggregateError(errors, 'Failed to refresh one or more submissions.');
  }
}

module.exports = { run, verify, digest, metadata };
