/* Entrypoint for trusted jobs. Load the event as data, never as a workflow expression
   in a shell command. No workflow step executes files from an edit branch here. */
'use strict';

const fs = require('node:fs');
const { github, REPO, BOT_ID } = require('./github.js');
const bot = require('./bot.js');
const { DEFAULT_TAGS } = require('../js/submission.js');

async function loadTags(request = fetch) {
  try {
    const response = await request('https://raw.githubusercontent.com/SierraBay/SierraBay12/dev-sierra/tools/changelog/tags.yml',
      { redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error();
    const tags = [];
    tags.defaults = [];
    let section;
    for (const line of (await response.text()).split(/\r?\n/)) {
      if (/^\s*(#|$)/.test(line)) continue;
      const title = /^(\w+):\s*$/.exec(line);
      if (title) { section = title[1]; continue; }
      const m = /^\s+([\w-]+):\s*(.*?)\s*$/.exec(line);
      if (!m) section = null;
      else if (section === 'tags') tags.push(m[1]);
      else if (section === 'defaults') tags.defaults.push(m[2].replace(/^(['"])(.*)\1$/, '$2'));
    }
    if (tags.length && tags.defaults.length) return tags;
  } catch { /* use the same local list as the editor */ }
  console.warn('SierraBay12 tag list unavailable. Using the bundled list.');
  return DEFAULT_TAGS;
}

// Set pending before the slower checks, including on invalid Issue edits with no new commit.
async function invalidate(event, api) {
  const pr = await api.find(event.issue.number);
  if (pr?.state === 'open' && pr.user.id === BOT_ID && pr.head.repo?.full_name === REPO &&
      pr.head.ref === 'edit/' + event.issue.number) {
    // An old, redelivered event must not leave the latest, already verified revision pending.
    const current = await api.issue(event.issue.number);
    const body = issue => (issue.body || '').replace(/\r\n/g, '\n');
    if (current.state !== event.issue.state || body(current) !== body(event.issue)) return;
    await api.status(pr.head.sha, 'pending', 'Rechecking the map submission');
  }
}

async function review(event, api) {
  if (event.pull_request) return reviewPull(await api.pull(event.pull_request.number), api);
  const source = event.workflow_run;
  if (event.action !== 'completed' || source?.event !== 'pull_request' ||
      source.path !== '.github/workflows/map-data.yml' || !source.head_repository?.full_name ||
      !/^[0-9a-f]{40}$/.test(source.head_sha)) return;
  // Fork runs may omit the PR list. Resolve against GitHub and ignore an obsolete run
  // if the head moved, even if the previous checks passed. Do not consume PR artifacts.
  const candidates = source.pull_requests?.length ? source.pull_requests : await api.pullsForCommit(source.head_sha);
  for (const { number } of candidates) {
    const pr = await api.pull(number);
    if (pr.head.sha === source.head_sha && pr.head.ref === source.head_branch &&
        pr.head.repo?.full_name === source.head_repository.full_name) await reviewPull(pr, api);
  }
}

async function reviewPull(pr, api) {
  if (pr.state !== 'open' || pr.base.ref !== 'main' || pr.base.repo?.full_name !== REPO) return;
  const head = pr.head.sha;
  if (pr.user.id !== BOT_ID) {
    // A second PR pointing to the same SHA must not grant a bot commit a green status.
    const tip = await api.commitInfo(head);
    if (tip.authorId === BOT_ID || /^Galaxy-Map: /m.test(tip.message)) return;
    return api.status(head, 'success', 'No linked map submission required');
  }
  await api.status(head, 'pending', 'Checking the latest issue and owner review');
  try {
    await bot.verify(pr, api);
    await api.status(head, 'success', 'Current map submission approved by owner', pr);
  } catch (e) {
    await api.status(head, 'failure', 'Map submission is invalid or out of date');
    throw e;
  }
}

async function main(mode, env) {
  const event = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  // GitHub documents no payload for schedule. The runner still names the repository.
  if (env.GITHUB_EVENT_NAME === 'schedule') event.repository ??= { full_name: env.GITHUB_REPOSITORY };
  if (env.GITHUB_REPOSITORY !== REPO || event.repository?.full_name !== REPO) throw new Error('Unexpected repository');
  const publish = mode === 'publish';
  const api = github({
    token: env.GITHUB_TOKEN, botToken: publish ? env.MAP_BOT_TOKEN : undefined,
    statuses: mode !== 'validate', autoMerge: publish && env.MAP_AUTO_MERGE === 'true',
    tags: mode === 'invalidate' ? undefined : await loadTags(),
  });
  if (mode === 'invalidate') return invalidate(event, api);
  if (mode === 'review') return review(event, api);
  if (publish) await api.authenticate();
  else if (mode !== 'validate') throw new Error('Invalid workflow mode');
  await bot.run(env.GITHUB_EVENT_NAME, event, api);
}
// JSON syntax errors quote the response. Never print them.
function report(e) {
  const text = e => (e.issue ? `Issue #${e.issue}. ` : '') +
    (e instanceof SyntaxError || e.cause instanceof SyntaxError ? 'Malformed JSON' : e.message).replace(/[\r\n]/g, ' ');
  return ['Map workflow failed. ' + text(e), ...(e instanceof AggregateError ? e.errors.map(v => '- ' + text(v)) : [])];
}
if (require.main === module) main(process.argv[2], process.env).catch(e => {
  for (const line of report(e)) console.error(line);
  process.exitCode = 1;
});

module.exports = { loadTags, invalidate, review, main, report };
