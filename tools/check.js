#!/usr/bin/env node
/* Checks the map's data: data/*.json against data/schema.json (fields, limits, ids, gateways, frontiers, geometry)
   and that every file is written in its stable form.
   usage: node tools/check.js [--fix] [--wiki]
     --fix    rewrite the files in their stable form (key order, sorting, layout); the data itself is not changed
     --wiki   also ask the wiki whether every linked article exists (an unreachable wiki is only a warning)
   Exit code 1 when there are errors. */
'use strict';
const fs = require('fs');
const path = require('path');
const { DATA, readData, checkWiki, MapData } = require('./lib.js');

async function main(argv) {
  const unknown = argv.filter(a => !['--fix', '--wiki'].includes(a));
  if (unknown.length) { console.error('usage: node tools/check.js [--fix] [--wiki]'); return 2; }
  const fix = argv.includes('--fix'), wiki = argv.includes('--wiki');
  let data;
  try { data = readData(); } catch (e) { console.error('error: ' + e.message); return 1; }
  const { schema, col, texts } = data;
  const { errors, warnings } = MapData.validate(col, schema);

  // the stable form: only once the fields are sound, so --fix never rewrites a file it could not read right
  if (!errors.length) {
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
  for (const w of warnings) console.log('warning: ' + MapData.format(w));
  for (const e of errors) console.log('error: ' + MapData.format(e));
  const n = k => col[k] ? col[k].length : 0;
  console.log(`${errors.length ? 'FAILED' : 'OK'}: ${errors.length} error(s), ${warnings.length} warning(s) · ` +
    `${n('systems')} systems, ${n('gateways')} gateways, ${n('territories')} territories, ${n('factions')} factions`);
  return errors.length ? 1 : 0;
}

main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => { console.error(e); process.exitCode = 1; });
