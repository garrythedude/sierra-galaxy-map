#!/usr/bin/env node
/* Checks the map's data: data/*.json against data/schema.json (fields, limits, ids, gateways, frontiers, geometry)
   and that every file is written in its stable form.
   usage: node tools/check.js [--fix] [--wiki] [--draft FILE [--apply]]
     --fix    rewrite the files in their stable form (key order, sorting, layout); the data itself is not changed
     --wiki   also ask the wiki whether every linked article exists (an unreachable wiki is only a warning)
     --draft  check the data of a draft exported by the editor (a .json file) instead of data/
     --apply  with --draft: when its data has no errors, write it into data/ in the stable form
   Exit code 1 when there are errors. */
'use strict';
const fs = require('fs');
const path = require('path');
const { DATA, readData, checkWiki, MapData } = require('./lib.js');

async function main(argv) {
  const usage = 'usage: node tools/check.js [--fix] [--wiki] [--draft FILE [--apply]]';
  const di = argv.indexOf('--draft'), draftFile = di >= 0 ? argv[di + 1] : null;
  const rest = di < 0 ? argv : argv.filter((a, i) => i !== di && i !== di + 1);
  const unknown = rest.filter(a => !['--fix', '--wiki', '--apply'].includes(a));
  if (unknown.length || (di >= 0 && !draftFile) || (argv.includes('--apply') && !draftFile) || (draftFile && argv.includes('--fix'))) { console.error(usage); return 2; }
  const fix = argv.includes('--fix'), wiki = argv.includes('--wiki'), apply = argv.includes('--apply');
  let data;
  try { data = readData(); } catch (e) { console.error('error: ' + e.message); return 1; }
  let { schema, col, texts } = data;
  let upgraded = false;
  if (draftFile) {
    // a draft from the editor's «Экспорт»: { format, version, data: { 'factions.json': value, ... }, ... }
    let d;
    try { d = JSON.parse(fs.readFileSync(draftFile, 'utf8')); } catch (e) { console.error(`error: ${draftFile}: ${e.message}`); return 1; }
    if (!d || d.format !== 'sierra-galaxy-map-draft' || !d.data) { console.error(`error: ${draftFile}: not a draft exported by the map editor`); return 1; }
    const raw = MapData.fromFiles(d.data, schema);
    col = MapData.upgrade(raw); // a draft from before the capital trait: upgraded
    upgraded = col !== raw;
    texts = null;
    data = d;
  }
  const { errors, warnings } = MapData.validate(col, schema);
  if (upgraded) warnings.push({ file: '', id: '', field: '', msg: 'the draft was written in the older format (system types "capital", "unknown-capital" and a stored "kind"): read as upgraded', ru: 'черновик в старом формате (типы «capital», «unknown-capital» и поле «kind»): прочитан с обновлением' });
  // the editor writes a draft's data in the stable order of keys and objects already
  if (!errors.length && draftFile && !upgraded) {
    for (const [f, text] of Object.entries(MapData.toFiles(col, schema))) {
      if (JSON.stringify(data.data[f]) !== JSON.stringify(JSON.parse(text))) errors.push({ file: f, id: '', field: '', msg: 'the draft\'s data is not in the stable order of keys and objects', ru: 'данные черновика не в устойчивом порядке ключей и объектов' });
    }
  }

  // the stable form: only once the fields are sound, so --fix never rewrites a file it could not read right
  if (!errors.length && texts) {
    const want = MapData.toFiles(col, schema);
    for (const [f, text] of Object.entries(want)) {
      if (texts[f] === text) continue;
      if (fix) { fs.writeFileSync(path.join(DATA, f), text); console.log(`rewritten in the stable form: data/${f}`); }
      else errors.push({ file: f, id: '', field: '', msg: 'not written in the stable form (order of keys and objects, layout): run node tools/check.js --fix', ru: 'записан не в устойчивом виде (порядок ключей и объектов, отступы): node tools/check.js --fix' });
    }
  }
  if (wiki) {
    const w = await checkWiki(col, schema);
    errors.push(...w.errors);
    warnings.push(...w.warnings);
  }
  // a draft's data is written in the stable form by --apply, when nothing is wrong with it
  if (!errors.length && draftFile && apply) {
    for (const [f, text] of Object.entries(MapData.toFiles(col, schema))) {
      fs.writeFileSync(path.join(DATA, f), text);
      console.log(`written from the draft: data/${f}`);
    }
  }
  for (const w of warnings) console.log('warning: ' + MapData.format(w));
  for (const e of errors) console.log('error: ' + MapData.format(e));
  const n = k => col[k] ? col[k].length : 0;
  console.log(`${errors.length ? 'FAILED' : 'OK'}: ${errors.length} error(s), ${warnings.length} warning(s) · ` +
    `${n('systems')} systems, ${n('gateways')} gateways, ${n('territories')} territories, ${n('factions')} factions`);
  return errors.length ? 1 : 0;
}

main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => { console.error(e); process.exitCode = 1; });
