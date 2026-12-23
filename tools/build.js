#!/usr/bin/env node
/* Builds the site into dist/: the map's data from data/*.json, index.html with the stylesheet, the scripts and the data
   inlined (one file to fetch), and the game package. Stops without writing anything if the data has errors.
   usage: node tools/build.js [out dir]   (default: dist/)
   MAP_BOT_ENABLED=true in the environment lets the editor send submissions; otherwise it only saves drafts to files,
   because nothing would answer the Issues.

   dist/
     index.html, favicon.svg, gl.html   the site (GitHub Pages publishes this folder, .github/workflows/pages.yml)
     editor.<hash>.js, editor.<hash>.css   the editor, loaded by the page only when it is opened («Редактор», ?edit):
                                        js/geometry.js, js/data.js, the data as data/*.json holds it and js/editor.js;
                                        named by their content's hash, with the build's id in both the page and the editor
     game/starmap_core.js               the game package: flat names, as the BYOND window serves them
     game/starmap_data.js
     game/starmap.css */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { ROOT, readData, MapData } = require('./lib.js');

const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

// main's commit count, hash and date, as the header shows them; null outside a git checkout
function buildInfo() {
  try {
    const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const n = +git('rev-list', '--count', 'HEAD');
    const [sha, date] = git('log', '-1', '--format=%H %cI').split(' ');
    return { n, sha: sha.slice(0, 7), fullSha: sha, date };
  } catch (e) {
    return null;
  }
}

// text for inside <script>: nothing that could close the element early
const scriptSafe = (s, name) => {
  if (/<\/script/i.test(s) || /<!--/.test(s)) throw new Error(`${name}: cannot be inlined into <script> (contains </script or <!--)`);
  return s;
};
const jsonForScript = v => JSON.stringify(v).replace(/</g, '\\u003c');

function main(outArg) {
  const out = path.resolve(outArg || path.join(ROOT, 'dist'));
  const { schema, col, texts } = readData();
  const { errors, warnings } = MapData.validate(col, schema);
  for (const w of warnings) console.log('warning: ' + MapData.format(w));
  if (errors.length) {
    for (const e of errors) console.error('error: ' + MapData.format(e));
    console.error(`build stopped: ${errors.length} error(s) in the data (node tools/check.js)`);
    return 1;
  }
  const data = MapData.assemble(col, schema);
  const dataJs = 'window.MAP_DATA = ' + jsonForScript(data) + ';\n';
  const info = buildInfo();
  const css = read('css/map.css'), core = read('js/gl-core.js'), shell = read('js/site-shell.js');
  const submissions = process.env.MAP_BOT_ENABLED === 'true';
  // the editor's bundle: the shared code, the data files as they are (the editor edits those, not MAP_DATA), the editor
  const source = { sha: info?.fullSha || null, submissions, schema, files: Object.fromEntries(MapData.FILES.map(f => [f, JSON.parse(texts[f])])) };
  const hash = t => require('crypto').createHash('sha1').update(t).digest('hex').slice(0, 10);
  const editorSrc = [read('js/geometry.js'), read('js/data.js'), read('js/submission.js'), read('js/editor-issues.js'),
    'window.MAP_SOURCE = ' + jsonForScript(source) + ';\n', read('js/editor.js')].join('\n');
  const editorCss = read('css/editor.css');
  // The build's id, in the page and in the editor: the editor starts only with the page it was built with. The files'
  // names carry a hash of their content, so a page left in a browser's cache after an update cannot load a newer editor
  // (it gets a 404, and the newer page knows what to say about that)
  const buildId = hash([dataJs, css, core, shell, editorSrc, editorCss].join('\n'));
  const editorJs = 'window.MAP_EDITOR_BUILD = ' + JSON.stringify(buildId) + ';\n' + editorSrc;
  const editorFiles = { js: `editor.${hash(editorJs)}.js`, css: `editor.${hash(editorCss)}.css` };
  const editorInfo = { css: editorFiles.css, js: [editorFiles.js], build: buildId };

  // index.html: the stylesheet and the scripts of the page in the repository, inlined
  let page = read('index.html');
  const swap = (re, by, what) => {
    if (!re.test(page)) throw new Error(`index.html: not found: ${what}`);
    page = page.replace(re, () => by);
  };
  swap(/<link rel="stylesheet" href="css\/map\.css">/, `<style>\n${css.trim()}\n</style>`, 'the css/map.css link');
  swap(/ *<!-- the page as it is in the repository[^\n]*\n(?: *<script src="js\/[\w-]+\.js"><\/script>\n)+/,
    `  <script>\n${info ? 'window.MAP_BUILD = ' + jsonForScript(info) + ';\n' : ''}window.MAP_EDITOR = ${jsonForScript(editorInfo)};\n${dataJs}</script>\n` +
    `  <script>\n${scriptSafe(core, 'js/gl-core.js').trim()}\n</script>\n` +
    `  <script>\n${scriptSafe(shell, 'js/site-shell.js').trim()}\n</script>\n`, 'the block of scripts');
  if (/<(?:script|link)[^>]+(?:src|href)="(?:js|css|data)\//.test(page)) throw new Error('index.html: links to js/, css/ or data/ are left');

  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, 'game'), { recursive: true });
  const put = (f, text) => fs.writeFileSync(path.join(out, f), text);
  put('index.html', page);
  put(editorFiles.js, editorJs);
  put(editorFiles.css, editorCss);
  for (const f of ['favicon.svg', 'gl.html']) fs.copyFileSync(path.join(ROOT, f), path.join(out, f));
  put('game/starmap_core.js', core);
  put('game/starmap_data.js', dataJs);
  put('game/starmap.css', css);

  const kb = f => (fs.statSync(path.join(out, f)).size / 1024).toFixed(0) + ' KB';
  console.log(`built into ${path.relative(process.cwd(), out) || '.'}: index.html ${kb('index.html')}, ${editorFiles.js} ${kb(editorFiles.js)}, ` +
    `${data.nodes.length} systems, ${data.gateways.length} gateways, ${data.territories.length} territories, submissions ${submissions ? 'on' : 'off'}` +
    (info ? `, build ${info.n} (${info.sha})` : ''));
  return 0;
}

try {
  process.exitCode = main(process.argv[2]);
} catch (e) {
  console.error('build error: ' + e.message);
  process.exitCode = 1;
}
