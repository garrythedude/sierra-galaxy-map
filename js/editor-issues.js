/* Read-only GitHub access for the editor. No user-supplied URLs or branch names are fetched.
   The form is submitted by its author on github.com. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./data.js'), require('./submission.js'));
  else root.MapEditorIssues = factory(root.MapData, root.MapSubmission);
})(globalThis, (MD, submission) => {
  'use strict';
  const REPO = 'garrythedude/sierra-galaxy-map';
  const BOT = 230455233; // garrythebot
  const WEB = 'https://github.com/' + REPO;
  const API = 'https://api.github.com/repos/' + REPO;
  const LIMIT = 65536;
  const sha = s => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s);
  const positive = n => Number.isSafeInteger(n) && n > 0;
  const validPair = p => !!p && positive(p.issue) && positive(p.pr) && sha(p.head);

  function number(input) {
    const s = String(input).trim();
    const m = /^(?:#|https:\/\/github\.com\/garrythedude\/sierra-galaxy-map\/(?:issues|pull)\/)?([1-9]\d*)\/?(?:[?#].*)?$/i.exec(s);
    if (!m || !positive(+m[1])) throw new Error('Введите номер или ссылку на Issue или ПР репозитория ' + REPO + '.');
    return +m[1];
  }

  async function get(url, request) {
    let response;
    try {
      response = await request(url, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout?.(20000) });
    } catch {
      throw new Error('Не удалось связаться с GitHub. Проверьте соединение и повторите попытку.');
    }
    if ([403, 429].includes(response.status)) throw new Error('GitHub ограничил запросы. Попробуйте позже.');
    if (!response.ok) throw new Error('GitHub не вернул данные (HTTP ' + response.status + '). Проверьте номер и повторите попытку.');
    return response.json();
  }

  // All four files are pinned to one commit. Use the editor's schema and validation code.
  async function snapshot(id, schema, request = fetch) {
    if (!sha(id)) throw new Error('GitHub не вернул полный SHA.');
    const root = 'https://raw.githubusercontent.com/' + REPO + '/' + id + '/data/';
    const pairs = await Promise.all(MD.FILES.map(async f => [f, await get(root + f, request)]));
    const col = MD.fromFiles(Object.fromEntries(pairs), schema);
    const errors = MD.validate(col, schema).errors;
    if (errors.length) throw new Error('Данные GitHub не прошли проверку. Обновите редактор. ' + MD.format(errors[0], 'ru'));
    return col;
  }

  async function latest(schema, request = fetch) {
    const { sha } = await get(API + '/commits/main', request);
    return { sha, col: await snapshot(sha, schema, request) };
  }

  // Marker is written by the bot. Treat even this data as untrusted, including on imported drafts.
  function metadata(pr) {
    const markers = (pr.body || '').replace(/\r\n/g, '\n').match(/^<!-- galaxy-map-pr:.*$/gm);
    const marker = markers?.length === 1 && /^<!-- galaxy-map-pr:([A-Za-z0-9+/]+=*) -->$/.exec(markers[0]);
    if (marker) {
      try {
        const bytes = Uint8Array.from(atob(marker[1]), c => c.charCodeAt(0));
        const meta = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        const c = meta.changelog;
        if (positive(meta.issue) && positive(meta.author) && sha(meta.base) && sha(meta.head) && /^[a-f0-9]{64}$/.test(meta.hash) &&
            typeof c.author === 'string' && typeof c.title === 'string' && Array.isArray(c.lines) &&
            c.lines.every(l => typeof l.tag === 'string' && typeof l.text === 'string')) return meta;
      } catch { /* malformed, fall through */ }
    }
    throw new Error('Не найдена однозначная связь ПР с заявкой редактора.');
  }

  async function resolve(input, request = fetch) {
    const n = number(input);
    const item = await get(API + '/issues/' + n, request);
    let issue, pr, meta;
    if (item.pull_request) {
      pr = await get(API + '/pulls/' + n, request);
      meta = metadata(pr);
      issue = await get(API + '/issues/' + meta.issue, request);
    } else {
      issue = item;
      const pulls = await get(API + '/pulls?state=open&base=main&head=garrythedude:edit/' + n, request);
      if (pulls.length !== 1) throw Object.assign(new Error('У заявки нет открытого ПР. Проверьте ответ бота в Issue.'), { noPull: true });
      pr = pulls[0];
      meta = metadata(pr);
    }
    if (issue.state !== 'open' || pr.state !== 'open') throw new Error('Заявка или ПР уже закрыты.');
    if (n !== (item.pull_request ? pr.number : issue.number) || !positive(pr.number) || pr.user?.id !== BOT ||
        issue.pull_request || issue.number !== meta.issue || issue.user?.id !== meta.author ||
        pr.head?.ref !== 'edit/' + issue.number || pr.head.repo?.full_name !== REPO || pr.base?.ref !== 'main' ||
        pr.base.repo?.full_name !== REPO || meta.head !== pr.head.sha) {
      throw new Error('Ветка ПР не соответствует заявке. Если бот обновляет ПР, повторите попытку позже.');
    }
    return { pair: { issue: issue.number, pr: pr.number, head: meta.head }, baseSha: meta.base,
      changelog: meta.changelog, login: issue.user.login };
  }

  // The block of a submission on one line. The rest of an Issue is for people, and its author may add to it.
  const block = body => (body || '').replace(/\r\n/g, '\n').split('\n').find(l => l.startsWith('{"version":')) || null;

  // The open Issue made from a form: its author filed it on github.com, so the editor was not told the number.
  // The first one, if somebody has copied the text into another.
  async function find(sent, request = fetch) {
    const list = await get(API + '/issues?state=open&per_page=100', request);
    const found = list.filter(i => !i.pull_request && positive(i.number) && block(i.body) === sent).map(i => i.number);
    return found.length ? Math.min(...found) : null;
  }

  async function load(input, schema, request = fetch) {
    const info = await resolve(input, request);
    const [base, col] = await Promise.all([snapshot(info.baseSha, schema, request), snapshot(info.pair.head, schema, request)]);
    return { ...info, base, col };
  }

  function summary(edit, changes) {
    const c = edit.changelog;
    const list = changes.map(e => {
      if (e.op === 'order') return '- Reordered factions';
      const op = { add: 'Added', remove: 'Removed', change: 'Updated' }[e.op];
      const fields = e.fields.length ? ' (' + e.fields.map(f => f.field).join(', ') + ')' : '';
      return '- ' + op + ' ' + e.name + ' `' + e.key + '`' + fields;
    });
    return ['## Map changes', ...list, '', '## Changelog', '```', '🆑Galaxy Map Update: ' + c.author,
      ...c.lines.map(l => l.tag + ': ' + l.text), '/🆑', '```', '', submission.encode(edit)].join('\n');
  }

  function form(base, col, baseSha, changelog, schema, pair, tags) {
    if (pair && !validPair(pair)) throw new Error('Проверьте номер заявки и версию ПР.');
    const changes = MD.diff(base, col, schema);
    if (!changes.length) throw new Error('Нет изменений карты по сравнению с актуальной версией.');
    const edit = submission.create(base, col, baseSha, changelog, schema, pair?.head || null, tags);
    const title = '[Map] ' + [...(edit.changelog.title || edit.changelog.lines[0].text)].slice(0, 200).join('');
    const body = summary(edit, changes);
    const size = MD.len(body);
    if (size > LIMIT) throw new Error('Заявка не помещается в Issue (' + size + ' из ' + LIMIT + ' символов). Разделите изменения. Черновик можно экспортировать.');
    // Verify the exact text to be copied, including conflicts with a marker inside a user-supplied string.
    submission.parse(body, schema, tags);
    if (pair) return { title, body, url: WEB + '/issues/' + pair.issue, copy: true };
    const url = WEB + '/issues/new?' + new URLSearchParams({ template: 'map-edit.md', title });
    const filled = url + '&' + new URLSearchParams({ body });
    // Keep long issue text out of browser address and GitHub redirects.
    const copy = filled.length > 2000;
    return { title, body, url: copy ? url : filled, copy };
  }

  const page = issue => WEB + '/issues/' + issue;

  return { validPair, sha, number, latest, resolve, load, form, block, find, page };
});
