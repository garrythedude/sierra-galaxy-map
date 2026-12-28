/* Mirrors merged map changes into SierraBay12: one pull request of the map, one [MIRROR] pull request with
   starmap_data.js there, one open at a time. .github/workflows/map-mirror.yml runs it, .github/MAP-MIRROR.md explains it.
   usage: node tools/mirror.js [--dry-run] [--retry <number>]
     --dry-run   says what it would do and writes nothing
     --retry     opens the mirror of this map pull request again after it was closed without merging
   environment:
     MIRROR_TARGET   <owner>/<repository>:<branch> the mirrors go into
     MIRROR_FORK     the repository their branches are pushed to (default: the target's)
     MIRROR_TOKEN    writes to the fork and opens pull requests in the target
     GITHUB_TOKEN    reads this repository's pull requests and comments on them
     MIRROR_SOURCE   the branch of this repository to mirror (default: main)

   There is no state of its own. The commit named in the game's starmap.html is what the game started from, and every map
   pull request merged since is, by its mirror's state: merged - part of the map the game has; open - waited for; closed -
   the owner's to decide; not there yet - the next one to open. The map the game has is made again from these, and must
   give the very file that is in the game, or nothing is opened. */
'use strict';
const { execFileSync } = require('node:child_process');
const { ROOT, gameData, readData, MapData } = require('./lib.js');
const S = require('../js/submission.js');
const bot = require('./bot.js');
const { BOT_ID } = require('./github.js');

const SOURCE = 'garrythedude/sierra-galaxy-map';
const SITE = 'https://garrythedude.github.io/sierra-galaxy-map/';
const MOD = 'mods/starmap_background/';
const PAGE = MOD + 'map/starmap.html', DATA = MOD + 'map/starmap_data.js', HOMEWORLDS = MOD + 'homeworlds.json';
const SKIP = 'mirror: skip'; // the label of a map pull request that is not for the game
const branchOf = n => 'mirror/map-' + n;

// What the owner has to settle. `pull`: the map pull request it is about, which gets a comment
class Stop extends Error {
  constructor(message, pull) { super(message); this.pull = pull; }
}

// the commit the game's package was built from, out of the comment tools/build.js puts into the page
function packageCommit(page) {
  const m = /<!-- sierra-galaxy-map, build \d+ \(([0-9a-f]{40})\)(, with local changes)?:/.exec(page);
  if (!m) throw new Stop(`${PAGE} does not say which build it is.`);
  if (m[2]) throw new Stop(`${PAGE} was built with local changes: put a package built from a clean checkout into the game.`);
  return m[1];
}

// The changelog: from the marker of the bot's pull request, or the 🆑 block of anyone else's description
function changelogOf(pull, tags) {
  let cl = pull.user?.id === BOT_ID ? bot.metadata(pull)?.changelog : null;
  if (!cl) {
    const block = /^[ \t]*🆑[ \t]*(.*)\n([\s\S]*?)^[ \t]*\/🆑/mu.exec((pull.body || '').replace(/\r\n/g, '\n'));
    if (!block) throw new Stop('The description has no 🆑 block, and the game needs a changelog. Add one: `🆑<nickname>`, lines `tweak: <what changed>`, `/🆑`.', pull.number);
    cl = {
      author: MapData.cleanText(block[1].replace(/^Galaxy Map Update:/, '')), title: '',
      lines: block[2].split('\n').filter(l => l.trim()).map(l => { const [, tag, text] = /^\s*([\w-]+):\s*(.*)$/.exec(l) || [null, '', l]; return { tag, text: MapData.cleanText(text) }; }),
    };
  }
  try { S.validateChangelog(cl, tags); }
  catch (e) { throw new Stop('The 🆑 block of the description does not fit: ' + e.message + '.', pull.number); }
  return cl;
}

function describe(entry, changes, changelog) {
  const MAX = 60;
  const lines = changes.map(c => `- ${{ add: 'добавлено', remove: 'удалено', change: 'изменено' }[c.op] || c.op}: ${c.name}` + (c.key ? ' `' + c.key + '`' : ''));
  if (lines.length > MAX) lines.splice(MAX, Infinity, `- и ещё ${changes.length - MAX}`);
  const title = bot.plain(entry.pull.title).replace(/ {2,}/g, ' ') || 'Update the galaxy map';
  return {
    title: `[MIRROR] ${title}`,
    body: [
      `# Оригинальный PR: ${SOURCE}#${entry.pull.number}`, '',
      `Обновление данных карты галактики. Файл сгенерирован, меняется только \`${DATA}\`.`, '',
      `[Посмотреть изменения на карте](${SITE}?diff=${entry.base}&ref=${entry.head})`, '', ...lines, '',
      '### Чейнджлог', '```yml',
      bot.unlinked(`🆑Galaxy Map Update: ${changelog.author}`), ...changelog.lines.map(l => bot.unlinked(`${l.tag}: ${l.text}`)), '/🆑', '```',
    ].join('\n'),
  };
}

// source: this repository's history and pull requests; target: SierraBay12. Returns { state, ... } for the log
async function run(source, target, { retry = null, tags, schema }) {
  const tip = await target.tip();
  const [page, inGame, homeworlds] = await Promise.all([PAGE, DATA, HOMEWORLDS].map(f => target.file(f, tip)));
  const start = packageCommit(page);
  if (!source.has(start)) throw new Stop(`The game's package was built from ${start}, which is not in the history of the mirrored branch.`);
  const text = col => gameData(MapData.assemble(col, schema));
  const queue = await source.merged(start);
  if (retry && !queue.some(e => e.pull.number === retry)) throw new Stop(`#${retry} is not among the map changes merged since the game's package.`);

  let map = source.read(start);
  const done = [];
  for (const entry of queue) {
    const { number } = entry.pull;
    const mirror = await target.mirror(branchOf(number));
    const merged = !!mirror?.merged_at, open = mirror?.state === 'open';
    if (!merged && !open) {
      if (entry.pull.labels?.some(l => l.name === SKIP)) { done.push({ number, state: 'skipped' }); continue; }
      if (mirror && retry !== number) {
        throw new Stop(`The mirror ${mirror.html_url} was closed without merging, and later changes wait. Label this pull request \`${SKIP}\` to leave it out of the game, `
          + `or run the workflow "Mirror the map" with its number to open the mirror again.`, number);
      }
    }
    const { col: next, conflicts } = S.merge(source.read(entry.base), map, source.read(entry.head), schema);
    if (conflicts.length) {
      const list = conflicts.slice(0, 8).map(c => bot.plain([c.name, c.key, c.field].join(' '))).join(', ');
      throw new Stop(`The change needs one that is not in the game: ${list}.`, number);
    }
    if (merged) { map = next; done.push({ number, state: 'merged' }); continue; }

    const before = text(map), after = text(next);
    if (before !== inGame) {
      throw new Stop(`${DATA} in the game is not what this repository makes of the same map: it was edited by hand, or the package in the game is too old for this data. Update the whole package.`);
    }
    if (after === before) { done.push({ number, state: 'nothing to mirror' }); continue; }
    const { errors } = MapData.validate(next, schema);
    if (errors.length) throw new Stop('The map would have errors in the game: ' + bot.plain(MapData.format(errors[0])) + '.', number);
    const ids = new Set(next.systems.map(s => s.id)), lost = Object.keys(JSON.parse(homeworlds)).filter(id => !ids.has(id));
    if (lost.length) throw new Stop(`${HOMEWORLDS} in the game still has homeworlds in ${lost.map(bot.plain).join(', ')}. Change it there first.`, number);

    const { title, body } = describe(entry, MapData.diff(map, next, schema), changelogOf(entry.pull, tags));
    // an open mirror is made anew only when the file it brings is not the right one any more
    if (open && await target.file(DATA, mirror.head.sha) === after) return { state: 'open', number, url: mirror.html_url, done };
    await target.push(branchOf(number), tip, DATA, after, `Update the galaxy map\n\nMirrors ${SOURCE}#${number}`);
    if (open) return { state: 'updated', number, url: mirror.html_url, done };
    return { state: 'opened', number, url: await target.open(branchOf(number), title, body), done };
  }
  return { state: 'up to date', done, edited: text(map) !== inGame };
}

// ---------- GitHub and git ----------
function rest(token, request = fetch) {
  const send = async (path, method = 'GET', data) => {
    const r = await request('https://api.github.com' + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(30000), body: data && JSON.stringify(data),
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'sierra-galaxy-map', ...(token && { Authorization: 'Bearer ' + token }) },
    });
    if (!r.ok) throw Object.assign(new Error(`GitHub ${method} ${path} HTTP ${r.status}`), { status: r.status });
    return r.json();
  };
  return send;
}

function gitSource(token, branch, { cwd = ROOT, request } = {}) {
  const git = (...a) => execFileSync('git', a, { cwd, encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] });
  const { schema } = readData();
  const send = rest(token, request), files = MapData.FILES.map(f => 'data/' + f), read = new Map();
  return {
    has(sha) { try { git('merge-base', '--is-ancestor', sha, branch); return true; } catch { return false; } },
    read(sha) {
      if (!read.has(sha)) read.set(sha, MapData.fromFiles(Object.fromEntries(MapData.FILES.map(f => [f, JSON.parse(git('show', `${sha}:data/${f}`))])), schema));
      return read.get(sha);
    },
    // the merged pull requests that changed the map after `start`, oldest first: { pull, base, head }, the commits the
    // branch had before and after. A rebased one has several commits there, and GitHub names the last
    async merged(start) {
      const commits = git('log', '--first-parent', '--reverse', '--format=%H', `${start}..${branch}`).split('\n').filter(Boolean);
      if (!commits.length) return [];
      const base = branch.replace(/^origin\//, ''), left = new Set(commits), pulls = new Map();
      for (let page = 1; ; page++) {
        const part = await send(`/repos/${SOURCE}/pulls?state=closed&base=${encodeURIComponent(base)}&sort=updated&direction=desc&per_page=100&page=${page}`);
        for (const p of part) if (p.merged_at && left.has(p.merge_commit_sha)) pulls.set(p.merge_commit_sha, p);
        // one merged after `start` was made has been updated after it too
        if (part.length < 100 || Date.parse(part.at(-1).updated_at) < Date.parse(git('log', '-1', '--format=%cI', start))) break;
      }
      const found = [];
      let from = null;
      for (const sha of commits) {
        from ||= git('rev-parse', sha + '^1').trim();
        const pull = pulls.get(sha), last = sha === commits.at(-1);
        if (!pull && !last) continue;
        if (git('diff', '--name-only', from, sha, '--', ...files)) {
          if (!pull) throw new Stop(`The commit ${sha} changed the map without a merged pull request.`);
          found.push({ pull, base: from, head: sha });
        }
        from = null;
      }
      return found;
    },
    async comment(n, body) {
      const path = `/repos/${SOURCE}/issues/${n}/comments`, old = await send(path + '?per_page=100');
      if (!old.some(c => c.body === body)) await send(path, 'POST', { body });
    },
  };
}

function githubTarget(token, repo, base, fork = repo, { request, dry = false } = {}) {
  const send = rest(token, request), owner = fork.split('/')[0];
  const write = (...a) => { if (dry) throw new Error('a dry run writes nothing'); return send(...a); };
  return {
    tip: async () => (await send(`/repos/${repo}/git/ref/heads/${base}`)).object.sha,
    async file(path, ref) {
      const f = await send(`/repos/${repo}/contents/${path}?ref=${ref}`);
      return Buffer.from(f.content, 'base64').toString('utf8');
    },
    // the latest pull request of this branch: one opened again after a refusal is a new one
    async mirror(branch) {
      const all = await send(`/repos/${repo}/pulls?state=all&base=${encodeURIComponent(base)}&head=${owner}:${branch}&per_page=100`);
      return all.sort((a, b) => b.number - a.number)[0] || null;
    },
    async push(branch, parent, path, content, message) {
      if (dry) return;
      const tree = await write(`/repos/${fork}/git/trees`, 'POST', { base_tree: parent, tree: [{ path, mode: '100644', type: 'blob', content }] });
      const commit = await write(`/repos/${fork}/git/commits`, 'POST', { message, tree: tree.sha, parents: [parent] });
      const old = await send(`/repos/${fork}/git/matching-refs/heads/${branch}`);
      // the branches mirror/map-N are this script's alone
      if (old.some(r => r.ref === 'refs/heads/' + branch)) await write(`/repos/${fork}/git/refs/heads/${branch}`, 'PATCH', { sha: commit.sha, force: true });
      else await write(`/repos/${fork}/git/refs`, 'POST', { ref: 'refs/heads/' + branch, sha: commit.sha });
    },
    async open(branch, title, body) {
      if (dry) return `(dry run)\n${title}\n\n${body}`;
      return (await write(`/repos/${repo}/pulls`, 'POST', { title, body, base, head: `${owner}:${branch}`, maintainer_can_modify: fork !== repo })).html_url;
    },
  };
}

async function main(args, env) {
  const m = /^(\w[\w.-]*\/\w[\w.-]*):(\w[\w./-]*)$/.exec(env.MIRROR_TARGET || '');
  if (!m) throw new Error('MIRROR_TARGET has to be <owner>/<repository>:<branch>');
  const fork = env.MIRROR_FORK || m[1];
  if (!/^\w[\w.-]*\/\w[\w.-]*$/.test(fork)) throw new Error('MIRROR_FORK has to be <owner>/<repository>');
  const at = args.indexOf('--retry'), given = at < 0 ? env.MIRROR_RETRY || '' : args[at + 1];
  if (given && !/^[1-9]\d{0,8}$/.test(given)) throw new Error('--retry needs the number of a map pull request');
  const dry = args.includes('--dry-run');
  const { loadTags } = require('./map-workflow.js');
  const source = gitSource(env.GITHUB_TOKEN, env.MIRROR_SOURCE || 'main');
  const target = githubTarget(env.MIRROR_TOKEN, m[1], m[2], fork, { dry });
  try {
    const { state, number, url, done, edited } = await run(source, target, { retry: given ? Number(given) : null, tags: await loadTags(), schema: readData().schema });
    for (const d of done) console.log(`#${d.number}: ${d.state}`);
    console.log(number ? `#${number}: ${state}: ${url}` : state);
    // nothing waits for it yet, so no failed run every hour
    if (edited) console.log(`::warning::${DATA} in the game was edited by hand. The next mirror cannot be opened until the package there is updated.`);
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    // the owner hears once: a comment where there is a pull request to put it on, and a failed run where there is none
    console.log(`::warning::${(e.pull ? `#${e.pull}: ` : '') + e.message.replace(/\r?\n/g, ' ')}`);
    if (!e.pull) return 1;
    if (!dry) await source.comment(e.pull, '**Mirror to the game**: ' + e.message);
  }
  return 0;
}

module.exports = { run, main, packageCommit, changelogOf, describe, gitSource, githubTarget, Stop, SKIP, branchOf, PAGE, DATA, HOMEWORLDS };
if (require.main === module) {
  main(process.argv.slice(2), process.env).then(code => { process.exitCode = code; }, e => {
    console.error('::error::' + String(e.message).replace(/\r?\n/g, ' '));
    process.exitCode = 1;
  });
}
