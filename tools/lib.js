/* Shared by tools/build.js and tools/check.js: reading data/*.json from disk and asking the wiki about links. */
'use strict';
const fs = require('fs');
const path = require('path');
const MapData = require('../js/data.js');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'data');

// { schema, col, texts: { 'factions.json': text as on disk } }; throws with the file's name on bad JSON
function readData(dir = DATA) {
  const read = f => {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    try { return { text, value: JSON.parse(text) }; } catch (e) { throw new Error(`${f}: not valid JSON: ${e.message}`); }
  };
  const schema = read('schema.json').value;
  const texts = {}, values = {};
  for (const f of MapData.FILES) {
    const r = read(f);
    texts[f] = r.text.replace(/\r\n/g, '\n');
    values[f] = r.value;
  }
  return { schema, col: MapData.fromFiles(values, schema), texts };
}

// every wiki link in the data: [{ file, id, field, title }]
function wikiLinks(col, schema) {
  const out = [];
  for (const name of MapData.COLLECTIONS) {
    const spec = schema.files[name];
    for (const o of col[name] || []) {
      if (!o || typeof o !== 'object') continue;
      for (const [k, f] of Object.entries(spec.fields)) {
        if (f.type === 'wiki' && typeof o[k] === 'string') out.push({ file: spec.file, id: o.id, field: k, title: o[k] });
        if (f.type === 'list' && Array.isArray(o[k])) {
          for (const it of o[k]) {
            for (const [ik, iff] of Object.entries(f.item)) {
              if (iff.type === 'wiki' && it && typeof it[ik] === 'string') out.push({ file: spec.file, id: o.id, field: `${k}: ${it.name}`, title: it[ik] });
            }
          }
        }
      }
    }
  }
  return out;
}

// Asks the wiki's API whether the articles exist (the part before '#'). Resolves to { errors, warnings } in the
// format of MapData.validate. An unreachable wiki is a warning, not an error: a check should not fail on that.
async function checkWiki(col, schema) {
  const links = wikiLinks(col, schema);
  const pageOf = t => t.split('#')[0].replace(/_/g, ' ');
  const pages = [...new Set(links.map(l => pageOf(l.title)))];
  const api = `https://${schema.map.wikiHost}/api.php`;
  const found = new Map(); // page as asked -> { missing, to }
  const errors = [], warnings = [];
  try {
    for (let i = 0; i < pages.length; i += 50) {
      const batch = pages.slice(i, i + 50);
      const q = new URLSearchParams({ action: 'query', titles: batch.join('|'), redirects: '1', format: 'json', formatversion: '2' });
      const r = await fetch(`${api}?${q}`, { headers: { 'user-agent': 'sierra-galaxy-map-check' }, signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = (await r.json()).query || {};
      const norm = new Map((j.normalized || []).map(n => [n.from, n.to]));
      const redir = new Map((j.redirects || []).map(n => [n.from, n.to]));
      const pagesBy = new Map((j.pages || []).map(p => [p.title, p]));
      for (const asked of batch) {
        const n = norm.get(asked) || asked;
        const to = redir.get(n);
        const p = pagesBy.get(to || n);
        found.set(asked, { missing: !p || !!p.missing || !!p.invalid, to });
      }
    }
  } catch (e) {
    warnings.push({ file: '', id: '', field: '', msg: `the wiki ${schema.map.wikiHost} is unreachable (${e.message}): links not checked`, ru: `вики ${schema.map.wikiHost} недоступна (${e.message}): ссылки не проверены` });
    return { errors, warnings };
  }
  for (const l of links) {
    const f = found.get(pageOf(l.title));
    if (!f) continue;
    const w = { file: l.file, id: l.id, field: l.field };
    if (f.missing) errors.push(Object.assign(w, { msg: `the wiki has no article "${l.title}"`, ru: `статьи «${l.title}» на вики нет` }));
    else if (f.to) {
      const frag = l.title.includes('#') ? '#' + l.title.split('#').slice(1).join('#') : '';
      const real = f.to.replace(/ /g, '_') + frag;
      errors.push(Object.assign(w, { msg: `"${l.title}" is a redirect; write the real title "${real}"`, ru: `«${l.title}» — перенаправление, пишите настоящее название «${real}»` }));
    }
  }
  return { errors, warnings };
}

module.exports = { ROOT, DATA, readData, wikiLinks, checkWiki, MapData };
