#!/usr/bin/env node
/* Builds the site into dist/: the map's data from data/*.json, index.html with the stylesheet, the scripts and the data
   inlined (one file to fetch), and the game package. Stops without writing anything if the data has errors.
   usage: node tools/build.js [out dir]   (default: dist/)
   MAP_BOT_ENABLED=true in the environment lets the editor send submissions; otherwise it only saves drafts to files,
   because nothing would answer the Issues.

   dist/
     index.html, favicon.svg, gl.html   the site (GitHub Pages publishes this folder, .github/workflows/pages.yml)
     preview.jpg                        the picture for links in chats. Not made here: tools/preview.js draws it in a
                                        browser after the build. Its address in the page has the picture's key
     editor.<hash>.js, editor.<hash>.css   the editor, loaded by the page only when it is opened («Редактор», ?edit):
                                        js/geometry.js, js/data.js, the data as data/*.json holds it, js/changes.js and
                                        js/editor.js; named by their content's hash, with the build's id in both the page
                                        and the editor
     review.<hash>.js, review.<hash>.css   the review of another version, loaded only with ?ref or ?diff: js/geometry.js,
                                        js/data.js, js/changes.js, js/review-data.js, data/schema.json and js/review.js
     game.<hash>.js, game.<hash>.css    the game mode on the site, loaded only with ?game: js/game.js and js/game-demo.js
     game/                              the map for its window in the game (README.md, «Game package»). Flat names, as the
                                        BYOND window serves no folders; line ends are LF on any system
       starmap.html                     index.html without what only the site has: the game puts the character into it
       starmap.css                      css/map.css and css/game.css
       starmap_core.js                  js/gl-core.js
       starmap_shell.js                 js/card.js, js/game.js and js/site-shell.js
       starmap_data.js                  the map data, an object a line; nothing of the build in it, so the same data give
                                        the same file */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { ROOT, readData, gameData, MapData } = require('./lib.js');
const { previewKey } = require('./preview.js');

// LF whatever the checkout has: the same sources give the same files
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');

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

// whether the package's sources differ from the commit it names
function localChanges() {
  try {
    return execFileSync('git', ['status', '--porcelain', '--', 'index.html', 'js', 'css', 'data', 'tools'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() !== '';
  } catch (e) {
    return false;
  }
}

// index.html with one piece after another replaced: swap(pattern, by, what) throws when the piece is not there
function swapper(text) {
  return {
    swap(re, by, what) {
      if (!re.test(text)) throw new Error(`index.html: not found: ${what}`);
      text = text.replace(re, () => by);
    },
    text: () => text,
  };
}
const CSS_LINK = /<link rel="stylesheet" href="css\/map\.css">/;
const SCRIPTS = / *<!-- the page as it is in the repository[^\n]*\n(?: *<script src="js\/[\w-]+\.js"><\/script>\n)+/;
const checkLinks = (page, name) => {
  if (/<(?:script|link)[^>]+(?:src|href)="(?:js|css|data)\//.test(page)) throw new Error(`${name}: links to js/, css/ or data/ are left`);
};

// The page of the game package, from the site's index.html. The game replaces "%STARMAP_CTX%", quotes included, with the
// character's JSON (js/game.js says what is in it); left as it is, it is a map without a character
function gamePage(indexHtml, info) {
  const p = swapper(indexHtml);
  const version = info ? `build ${info.n} (${info.fullSha})${localChanges() ? ', with local changes' : ''}` : 'an unknown build';
  p.swap(/ *<meta charset="utf-8">\n/, `  <meta charset="utf-8">
  <!-- sierra-galaxy-map, ${version}: made by tools/build.js, not to be edited here -->
  <script>window.STARMAP_CTX = "%STARMAP_CTX%";</script>
`, 'the charset');
  p.swap(/(?: *<meta (?:name="description"|property="og:|name="twitter:|name="theme-color")[^\n]*\n)+/, '', "the site's description");
  p.swap(/<link rel="icon"[^>]*>/, '<link rel="icon" href="data:,">', 'the icon'); // an empty one, or the browser asks for /favicon.ico
  p.swap(/Попробуйте обновить страницу\./, 'Закройте окно и откройте его снова.', 'the advice when the map does not start');
  p.swap(CSS_LINK, '<link rel="stylesheet" href="starmap.css">', 'the css/map.css link');
  p.swap(/ *<!-- data-site:[^\n]*\n/, '', 'the note on data-site');
  p.swap(/^ *<(\w+)\b[^>]* data-site\b[^>]*>[^\n]*<\/\1>\n/gm, '', 'the data-site elements');
  p.swap(SCRIPTS, ['data', 'core', 'shell'].map(f => `  <script src="starmap_${f}.js"></script>\n`).join(''), 'the block of scripts');
  const page = p.text();
  if (page.includes('data-site')) throw new Error('index.html: a data-site element is not on one line of its own');
  checkLinks(page, 'starmap.html');
  return page;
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
  const css = read('css/map.css'), core = read('js/gl-core.js'), card = read('js/card.js'), shell = read('js/site-shell.js');
  const submissions = process.env.MAP_BOT_ENABLED === 'true';
  // the editor's bundle: the shared code, the data files as they are (the editor edits those, not MAP_DATA), the editor
  const source = { sha: info?.fullSha || null, submissions, schema, files: Object.fromEntries(MapData.FILES.map(f => [f, JSON.parse(texts[f])])) };
  const hash = t => require('crypto').createHash('sha1').update(t).digest('hex').slice(0, 10);
  const editorSrc = [read('js/geometry.js'), read('js/data.js'), read('js/submission.js'), read('js/editor-issues.js'),
    read('js/changes.js'), 'window.MAP_SOURCE = ' + jsonForScript(source) + ';\n', read('js/editor.js')].join('\n');
  const editorCss = read('css/editor.css');
  // The build's id, in the page and in the editor: the editor starts only with the page it was built with. The files'
  // names carry a hash of their content, so a page left in a browser's cache after an update cannot load a newer editor
  // (it gets a 404, and the newer page knows what to say about that)
  const buildId = hash([dataJs, css, core, card, shell, editorSrc, editorCss].join('\n'));
  const editorJs = 'window.MAP_EDITOR_BUILD = ' + JSON.stringify(buildId) + ';\n' + editorSrc;
  const editorFiles = { js: `editor.${hash(editorJs)}.js`, css: `editor.${hash(editorCss)}.css` };
  const editorInfo = { css: editorFiles.css, js: [editorFiles.js], build: buildId };
  // the review's bundle has no build id: it shares nothing with the page but the shell's interface, and the hash in its
  // name already keeps an older page from getting a newer one
  const reviewJs = [read('js/geometry.js'), read('js/data.js'), read('js/changes.js'), read('js/review-data.js'),
    'window.MAP_SCHEMA = ' + jsonForScript(schema) + ';\n', read('js/review.js')].join('\n');
  const reviewCss = read('css/review.css');
  const reviewInfo = { css: `review.${hash(reviewCss)}.css`, js: [`review.${hash(reviewJs)}.js`] };
  const game = read('js/game.js'), demoJs = [game, read('js/game-demo.js')].join('\n');
  const gameCss = read('css/game.css');
  const demoInfo = { css: `game.${hash(gameCss)}.css`, js: [`game.${hash(demoJs)}.js`] };

  // index.html: the stylesheet and the scripts of the page in the repository, inlined
  const indexHtml = read('index.html');
  const { swap, text: pageText } = swapper(indexHtml);
  swap(/\/preview\.jpg"/, `/preview.jpg?v=${previewKey(data)}"`, "the picture's address"); // chats ask again only for a new address
  swap(CSS_LINK, `<style>\n${css.trim()}\n</style>`, 'the css/map.css link');
  swap(SCRIPTS,
    `  <script>\n${info ? 'window.MAP_BUILD = ' + jsonForScript(info) + ';\n' : ''}window.MAP_EDITOR = ${jsonForScript(editorInfo)};\nwindow.MAP_REVIEW = ${jsonForScript(reviewInfo)};\nwindow.MAP_GAME = ${jsonForScript(demoInfo)};\n${dataJs}</script>\n` +
    `  <script>\n${scriptSafe(core, 'js/gl-core.js').trim()}\n</script>\n` +
    `  <script>\n${scriptSafe(card, 'js/card.js').trim()}\n</script>\n` +
    `  <script>\n${scriptSafe(shell, 'js/site-shell.js').trim()}\n</script>\n`, 'the block of scripts');
  const page = pageText();
  checkLinks(page, 'index.html');
  const starmap = gamePage(indexHtml, info);

  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, 'game'), { recursive: true });
  const put = (f, text) => fs.writeFileSync(path.join(out, f), text);
  put('index.html', page);
  put(editorFiles.js, editorJs);
  put(editorFiles.css, editorCss);
  put(reviewInfo.js[0], reviewJs);
  put(reviewInfo.css, reviewCss);
  put(demoInfo.js[0], demoJs);
  put(demoInfo.css, gameCss);
  for (const f of ['favicon.svg', 'gl.html']) fs.copyFileSync(path.join(ROOT, f), path.join(out, f));
  put('game/starmap.html', starmap);
  put('game/starmap.css', [css, gameCss].join('\n'));
  put('game/starmap_core.js', core);
  put('game/starmap_shell.js', [card, game, shell].join('\n')); // the shell finds MapGame there and runs as the game's page
  put('game/starmap_data.js', gameData(data));

  const kb = f => (fs.statSync(path.join(out, f)).size / 1024).toFixed(0) + ' KB';
  console.log(`built into ${path.relative(process.cwd(), out) || '.'}: index.html ${kb('index.html')}, ${editorFiles.js} ${kb(editorFiles.js)}, ${reviewInfo.js[0]} ${kb(reviewInfo.js[0])}, ` +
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
