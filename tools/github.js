/* GitHub transport for the map bot. Only the publisher gets a machine account token.
   Reads and status updates use the job token. All paths and branch names are local constants. */
'use strict';

const { createHash } = require('node:crypto');
const { MapData, readData, checkWiki } = require('./lib.js');
const { record, sameEdit } = require('./bot.js');

const REPO = 'garrythedude/sierra-galaxy-map';
const OWNER_ID = 36139218;
const BOT_ID = 230455233; // garrythebot
const CONTEXT = 'Map submission';
const FILES = ['factions.json', 'territories.json', 'systems.json', 'gateways.json'];

function number(n) {
  if (!Number.isSafeInteger(n) || n < 1) throw new Error('Invalid issue or pull request number');
  return n;
}
function sha(s) {
  if (typeof s !== 'string' || !/^[0-9a-f]{40}$/.test(s)) throw new Error('Invalid commit SHA');
  return s;
}
const edit = n => 'edit/' + number(n);
const blobId = s => createHash('sha1').update('blob ' + Buffer.byteLength(s) + '\0').update(s).digest('hex');

// Comparing the whole tree also detects extra files, renames, removals, symlinks and mode changes.
// Directory hashes of the modified files change, so compare every leaf and check directories separately.
function matchesTree(base, head, texts) {
  if (base.truncated || head.truncated || base.tree.length !== head.tree.length) return false;
  const expected = new Map(base.tree.map(e => [e.path, { ...e }]));
  for (const f of FILES) {
    const entry = expected.get('data/' + f);
    if (entry?.mode !== '100644' || entry.type !== 'blob') return false;
    entry.sha = blobId(texts[f]);
  }
  for (const file of head.tree) {
    const original = expected.get(file.path);
    if (!original || original.mode !== file.mode || original.type !== file.type) return false;
    if (file.type !== 'tree' && file.sha !== original.sha) return false;
    expected.delete(file.path);
  }
  return !expected.size;
}

const ISSUE = 'query($n: Int!) { repository(owner:"garrythedude", name:"sierra-galaxy-map") { issue(number:$n) {' +
  'number state body lastEditedAt author {login ... on User {databaseId}} editor {... on User {databaseId}} } } }';

function github({ token, botToken, statuses = false, autoMerge = false, tags, request = fetch }) {
  const { schema } = readData();
  const write = !!botToken;
  async function send(path, method, data, credential) {
    const response = await request('https://api.github.com' + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { Accept: 'application/vnd.github+json', 'Content-Type': 'application/json',
        'User-Agent': 'sierra-galaxy-map', ...(credential ? { Authorization: 'Bearer ' + credential } : {}) },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    if (!response.ok) throw Object.assign(new Error('GitHub ' + method + ' ' + path + ' HTTP ' + response.status), { status: response.status });
    return response.status === 204 ? null : response.json();
  }
  const get = path => send('/repos/' + REPO + path, 'GET', undefined, token);
  const post = (path, body, method = 'POST') => {
    if (!write) throw new Error('Read-only job');
    return send('/repos/' + REPO + path, method, body, botToken);
  };
  async function graph(query, variables, mutation = false) {
    if (mutation && !write) throw new Error('Read-only job');
    const result = await send('/graphql', 'POST', { query, variables }, mutation ? botToken : token);
    if (result.errors?.length || !result.data) throw new Error('GitHub GraphQL request failed');
    return result.data;
  }
  async function list(path) {
    const values = [];
    for (let page = 1; ; page++) {
      const part = await get(path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page);
      values.push(...part);
      if (part.length < 100) return values;
    }
  }
  // Cache immutable objects only. Never cache branch, PR or Issue state.
  const cache = new Map();
  function immutable(path) {
    if (!cache.has(path)) cache.set(path, get(path));
    return cache.get(path);
  }
  const commitData = id => immutable('/commits/' + sha(id));
  const tree = async id => immutable('/git/trees/' + sha((await commitData(id)).commit.tree.sha) + '?recursive=1');
  const main = async () => sha((await get('/git/ref/heads/main')).object.sha);
  async function branch(n) {
    try { return sha((await get('/git/ref/heads/' + edit(n))).object.sha); }
    catch (e) { if (e.status === 404) return null; throw e; }
  }
  async function read(id) {
    const entries = await Promise.all(FILES.map(async f => {
      const file = await immutable('/contents/data/' + f + '?ref=' + sha(id));
      if (file.type !== 'file' || file.encoding !== 'base64') throw new Error('Expected a map data file');
      return [f, JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'))];
    }));
    return MapData.fromFiles(Object.fromEntries(entries), schema);
  }
  function checked(col) {
    if (MapData.validate(col, schema).errors.length) throw new Error('Map validation failed');
    return MapData.toFiles(col, schema);
  }
  async function matches(base, head, col) {
    const texts = checked(col);
    return matchesTree(await tree(base), await tree(head), texts);
  }
  async function commit(n, base, expected, col, message, beforePush) {
    const ref = 'heads/' + edit(n);
    const texts = checked(col);
    const baseTree = sha((await commitData(base)).commit.tree.sha);
    const items = FILES.map(f => ({ path: 'data/' + f, mode: '100644', type: 'blob', content: texts[f] }));
    const next = await post('/git/trees', { base_tree: baseTree, tree: items });
    if (!matchesTree(await tree(base), await immutable('/git/trees/' + sha(next.sha) + '?recursive=1'), texts))
      throw new Error('Unexpected change in the prepared Git tree');
    const parents = expected ? [sha(expected)] : [];
    if (!expected || !(await ancestor(base, expected))) parents.push(sha(base));
    const result = await post('/git/commits', { message, tree: next.sha, parents });
    const id = sha(result.sha);
    await beforePush();
    if (await branch(n) !== expected || await main() !== base) throw new Error('Branch changed while preparing commit');
    if (expected) await post('/git/refs/' + ref, { sha: id, force: false }, 'PATCH');
    else await post('/git/refs', { ref: 'refs/' + ref, sha: id });
    return id;
  }
  async function ancestor(base, head) {
    if (sha(base) === sha(head)) return true;
    try {
      const comparison = await immutable('/compare/' + base + '...' + head + '?per_page=1');
      return comparison.merge_base_commit?.sha === base;
    } catch (e) {
      if (e.status === 404) return false;
      throw e;
    }
  }
  async function commitInfo(id) {
    const entry = await commitData(id);
    return { message: entry.commit.message, authorId: entry.author?.id };
  }
  // An approval belongs to an edit. It also covers later commits by the bot that only merge main.
  async function covers(approved, head) {
    if (!approved || approved === head) return !!approved; // GitHub may omit the commit of a review
    let info;
    try { info = await commitInfo(approved); }
    catch (e) {
      if (e.status === 404 || e.status === 422) return false; // GitHub answers 422 for an unknown SHA
      throw e;
    }
    return sameEdit(record(info, BOT_ID), record(await commitInfo(head), BOT_ID));
  }
  return {
    write, schema, tags, ownerId: OWNER_ID, botId: BOT_ID, repo: REPO,
    main, branch, read, matches, commit, ancestor,
    async authenticate() {
      if (!write || (await send('/user', 'GET', undefined, botToken)).id !== BOT_ID)
        throw new Error('MAP_BOT_TOKEN must belong to garrythebot');
    },
    async issue(n) {
      const item = (await graph(ISSUE, { n: number(n) })).repository.issue;
      if (!item || item.number !== n) throw new Error('Issue unavailable');
      const user = { login: item.author?.login, id: item.author?.databaseId ?? null };
      const editorId = item.editor ? item.editor.databaseId ?? null : item.lastEditedAt ? null : user.id;
      return { number: n, state: item.state.toLowerCase(), body: item.body, user, editorId };
    },
    commitInfo,
    pull: n => get('/pulls/' + number(n)),
    pullsForCommit: id => list('/commits/' + sha(id) + '/pulls'),
    async find(n) {
      const results = await get('/pulls?state=all&base=main&head=garrythedude:' + edit(n));
      if (results.length > 1) throw new Error('Ambiguous pull request for ' + edit(n));
      return results.length ? get('/pulls/' + number(results[0].number)) : null;
    },
    async open() {
      const items = await list('/pulls?state=open&base=main');
      return items.filter(pr => pr.user?.id === BOT_ID && pr.head.repo?.full_name === REPO && /^edit\/[1-9]\d*$/.test(pr.head.ref));
    },
    closed: () => list('/pulls?state=closed&base=main'),
    // By issue number. GitHub lists pull requests as issues too.
    openIssues: async () => new Map((await list('/issues?state=open')).filter(i => !i.pull_request)
      .map(i => [i.number, { body: i.body || '', comments: i.comments }])),
    // Tips of the remaining edit branches. This endpoint returns every match and ignores page parameters.
    async tips() {
      const found = new Map();
      for (const { ref, object } of await get('/git/matching-refs/heads/edit/')) {
        const n = Number(/^refs\/heads\/edit\/([1-9]\d*)$/.exec(ref)?.[1]);
        if (Number.isSafeInteger(n)) found.set(n, object.sha);
      }
      return found;
    },
    async wiki(col, base) {
      const { errors, warnings, unreachable } = await checkWiki(col, schema, base);
      if (unreachable) console.warn('Wiki unavailable. Link checks skipped.');
      else if (warnings.length) {
        // Titles are free text. Keep line breaks and workflow commands out of the log.
        const text = warnings.slice(0, 5).map(w => MapData.format(w).replace(/[^\p{L}\p{M}\p{N} _.,:'"()/·-]+/gu, ' ')).join('; ');
        console.warn(`Wiki warnings (${warnings.length}). ${text.slice(0, 1000)}`);
      }
      if (errors.length) throw new Error(MapData.format(errors[0]));
    },
    create: (n, title, body) => post('/pulls', { title, body, base: 'main', head: edit(n) }),
    update: (n, title, body) => post('/pulls/' + number(n), { title, body }, 'PATCH'),
    closeIssue: n => post('/issues/' + number(n), { state: 'closed' }, 'PATCH'),
    closePull: n => post('/pulls/' + number(n), { state: 'closed' }, 'PATCH'),
    async deleteBranch(n, expected) {
      if (await branch(n) !== sha(expected)) throw new Error('Branch changed before deletion');
      return post('/git/refs/heads/' + edit(n), undefined, 'DELETE');
    },
    async comment(n, body) {
      const path = '/issues/' + number(n) + '/comments';
      const last = (await list(path)).findLast(c => c.user?.id === BOT_ID);
      if (last?.body !== body) await post(path, { body });
    },
    async status(id, state, description, pr) {
      if (!statuses || !token) throw new Error('Status updates are disabled');
      // CODEOWNERS requests the review. Check its author and the approved edit here so that
      // owner-authored PRs can still pass without the owner having to approve their own work.
      if (state === 'success' && pr) {
        if (pr.head.sha !== id || pr.user.id !== BOT_ID) throw new Error('Unexpected review target');
        const reviews = await list('/pulls/' + number(pr.number) + '/reviews');
        const decision = reviews.findLast(r => r.user?.id === OWNER_ID && ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state));
        if (decision?.state !== 'APPROVED' || !await covers(decision.commit_id, id)) {
          state = 'pending';
          description = 'Waiting for garrythedude to approve this revision';
        }
      }
      return send('/repos/' + REPO + '/statuses/' + sha(id), 'POST',
        { context: CONTEXT, state, description: description.slice(0, 140) }, token);
    },
    async dismiss(n) {
      const path = '/pulls/' + number(n) + '/reviews';
      const reviews = await list(path);
      for (const review of reviews) {
        if (review.state !== 'APPROVED' || review.user?.id !== OWNER_ID) continue;
        try { await post(path + '/' + number(review.id) + '/dismissals', { message: 'Map submission changed. Please review again.' }, 'PUT'); }
        catch (e) {
          // Branch protection can reserve dismissals for administrators. status() still
          // ignores this approval because the next revision records another edit.
          if (e.status !== 403) throw e;
          console.warn('Not allowed to dismiss the previous approval. It does not apply to the new revision.');
          return;
        }
      }
    },
    async enable(pr) {
      if (!autoMerge || pr.auto_merge || pr.user?.id !== BOT_ID || pr.head.repo?.full_name !== REPO) return;
      await graph('mutation($id:ID!, $head:GitObjectID!) { enablePullRequestAutoMerge(input:{pullRequestId:$id,expectedHeadOid:$head,mergeMethod:SQUASH}) { clientMutationId } }',
        { id: pr.node_id, head: sha(pr.head.sha) }, true);
    },
  };
}

module.exports = { github, matchesTree, REPO, OWNER_ID, BOT_ID };
