/* Shared by tools/build.js and tools/check.js: reading data/*.json from disk, the game package's data file and asking the
   wiki about links. */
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

// The game package's starmap_data.js: the map data (MapData.assemble()) with an object a line, in the order of
// data/*.json, so a change of one system reads as one changed line. Between `window.MAP_DATA = ` and the last `;` it is
// plain JSON, for other tools to read. The same data always give the same file
function gameData(data) {
  const list = v => (v.length && typeof v[0] === 'object' ? `[\n${v.map(o => JSON.stringify(o)).join(',\n')}\n]` : JSON.stringify(v));
  const parts = Object.entries(data).map(([k, v]) => `${JSON.stringify(k)}: ${Array.isArray(v) ? list(v) : JSON.stringify(v)}`);
  return `window.MAP_DATA = {\n${parts.join(',\n')}\n};\n`;
}

// Asks the wiki's API whether every linked article exists (js/data.js does the work, here with a user agent and a
// timeout). Resolves to { errors, warnings, unreachable }, the messages in the format of MapData.validate. With `base`
// (collections) a broken link it had already is a warning. An unreachable wiki is a warning too.
function checkWiki(col, schema, base) {
  const get = url => fetch(url, { headers: { 'user-agent': 'sierra-galaxy-map-check' }, redirect: 'error', signal: AbortSignal.timeout(20000) });
  return MapData.checkWiki(col, schema, get, base);
}

module.exports = { ROOT, DATA, readData, gameData, checkWiki, MapData };
