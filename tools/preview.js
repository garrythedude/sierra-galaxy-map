#!/usr/bin/env node
/* The picture that chats show for a link to the site (og:image), 1200x630: the galaxy drawn by the map's own core
   (js/gl-core.js) in a headless browser, with a title, the number of the systems and, along the bottom, the shares of the
   repository's languages, as GitHub shows them.
   usage: node tools/preview.js [out file]   (default: dist/preview.jpg)
          node tools/preview.js --key        only prints the picture's key
   The key is a hash of all that the picture is made of: it changes with what the map shows, not with a description or a
   wiki link. The workflow of the site keeps the picture under this key and draws a new one only for a new key
   (.github/workflows/pages.yml), and tools/build.js puts it into the picture's address, as chats remember a picture by
   its address.
   The browser is Edge, Chrome or Chromium; BROWSER_BIN is the path of another one. It needs no video card. */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');
const { createHash } = require('crypto');
const { ROOT, readData, MapData } = require('./lib.js');

// What the picture shows of the map: the map point at its centre and the zoom, as MapCore's flyTo() takes them (below
// k 0.5 only the capitals have labels); the map's square, `css` px wide on the page and `size` px in the picture, its
// centre there and its turn in degrees
const VIEW = { x: 610, y: 590, k: 0.49, css: 640, size: 1120, cx: 895, cy: 300, turn: -25 };
const TIMEOUT = 90000;
// file extension -> GitHub's color of the language
const LANGUAGES = { js: '#f1e05a', css: '#663399', html: '#e34c26' };

// The languages of the last commit by GitHub's measure, the bytes of their files: [{ color, share }] in whole percents,
// the largest first. Whole, or nearly every commit would need a new picture. None outside a git checkout
function languages() {
  let files;
  try {
    files = execFileSync('git', ['ls-tree', '-r', '-l', 'HEAD'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) {
    return [];
  }
  const bytes = {};
  for (const [, size, ext] of files.matchAll(/ (\d+)\t.*\.(\w+)"?$/gm)) {
    if (Object.hasOwn(LANGUAGES, ext)) bytes[ext] = (bytes[ext] || 0) + +size;
  }
  return shares(bytes);
}

// { extension: bytes } -> as languages() returns them. The largest one takes what rounding leaves
function shares(bytes) {
  const all = Object.values(bytes).reduce((a, b) => a + b, 0);
  const list = Object.entries(bytes).sort((a, b) => b[1] - a[1])
    .map(([ext, n]) => ({ color: LANGUAGES[ext], share: Math.round(n / all * 100) })).filter(l => l.share);
  if (list.length) list[0].share += 100 - list.reduce((sum, l) => sum + l.share, 0);
  return list;
}

// Runs in the browser, on a page with the map's data and core. Resolves to the picture as a Blob
async function cover(view, langs) {
  const data = window.MAP_DATA, W = 1200, H = 630;
  const card = document.createElement('canvas');
  card.width = W; card.height = H;
  const c = card.getContext('2d', { alpha: false });

  const canvas = document.getElementById('map');
  const map = MapCore.create(canvas, data, { motion: false, font: 'Consolas, "DejaVu Sans Mono", "Liberation Mono", monospace' });
  if (!map) throw new Error('no WebGL2');
  await map.ready();
  // copied in the frame that drew it: afterwards WebGL drops what is on the canvas
  await new Promise(done => {
    map.on('frame', function drawn(e) {
      if (!e.drawn) return;
      map.off('frame', drawn);
      c.fillStyle = '#05060a'; c.fillRect(0, 0, W, H);
      c.save();
      c.translate(view.cx, view.cy);
      c.rotate(view.turn * Math.PI / 180);
      c.imageSmoothingQuality = 'high';
      c.drawImage(canvas, -view.size / 2, -view.size / 2, view.size, view.size);
      c.restore();
      done();
    });
    map.flyTo(view.x, view.y, view.k, 0);
  });

  const shade = c.createLinearGradient(0, 0, 740, 0);
  shade.addColorStop(0, '#080f1c'); shade.addColorStop(0.7, '#080f1cf2'); shade.addColorStop(1, '#080f1c00');
  c.fillStyle = shade; c.fillRect(0, 0, W, H);

  const white = '#f7faff', gold = '#ffcb57';
  function text(label, x, y, size, color, spacing = 0) { // -> its right end
    c.font = `bold ${size}px Arial, "Liberation Sans", sans-serif`; c.fillStyle = color; c.letterSpacing = spacing + 'px';
    c.fillText(label, x, y);
    return x + c.measureText(label).width;
  }
  function icon(d, x, y) {
    c.save(); c.translate(x, y); c.strokeStyle = gold; c.lineWidth = 2.8;
    c.lineJoin = c.lineCap = 'round'; c.stroke(new Path2D(d)); c.restore();
  }
  c.drawImage(document.getElementById('logo'), 60, 53, 100, 100);
  text('SierraBay12', 178, 116, 38, white, -1);
  text('INTERACTIVE MAP', 69, 266, 25, gold, 4);
  text('Known Space', 62, 356, 80, white, -3.5);
  // a star
  icon('M17 10A7 7 0 1 0 17 24A7 7 0 1 0 17 10M17 0V4M17 30V34M0 17H4M30 17H34M5 5L8 8M26 26L29 29M29 5L26 8M8 26L5 29', 68, 487);
  text(`${data.nodes.length} systems`, 119, 515, 30, white);
  let x = 0;
  for (const { color, share } of langs) {
    c.fillStyle = color; c.fillRect(x, H - 12, W * share / 100, 12);
    x += W * share / 100;
  }
  return new Promise(done => card.toBlob(done, 'image/jpeg', 0.92)); // a PNG is 5 times the size
}

// the page that draws the picture and sends it back, or what went wrong
function coverPage(data, langs) {
  const json = v => JSON.stringify(v).replace(/</g, '\\u003c');
  const logo = fs.readFileSync(path.join(__dirname, 'sierralogo.png')).toString('base64');
  return `<!DOCTYPE html>
<meta charset="utf-8">
<link rel="icon" href="data:,">
<div style="width: ${VIEW.css}px; height: ${VIEW.css}px"><canvas id="map" style="width: 100%; height: 100%"></canvas></div>
<img id="logo" src="data:image/png;base64,${logo}">
<script>
const send = (to, body) => fetch(to, { method: 'POST', body });
const fail = e => send('/error', String(e && e.stack || e));
addEventListener('error', e => fail(e.error || e.message));
window.MAP_DATA = ${json(data)};
</script>
<script>${fs.readFileSync(path.join(ROOT, 'js/gl-core.js'), 'utf8')}</script>
<script>${cover}
addEventListener('load', () => cover(${json(VIEW)}, ${json(langs)}).then(picture => send('/picture', picture)).catch(fail));
</script>
`;
}

// Every part of the data but the texts of the cards: a part added to the data later counts until it is named here.
// Whether a system has a description does show, in the rank of its label
function previewKey(data, langs = languages()) {
  const shown = JSON.stringify(data, (k, v) => (k === 'desc' ? !!v : ['wiki', 'wikiBase', 'worlds', 'full', 'ru'].includes(k) ? undefined : v));
  const hash = createHash('sha1').update(shown + JSON.stringify(langs));
  for (const f of ['js/gl-core.js', 'tools/preview.js', 'tools/sierralogo.png']) {
    hash.update('\0' + fs.readFileSync(path.join(ROOT, f), 'latin1').replace(/\r\n/g, '\n'), 'latin1'); // the same with any line ends
  }
  return hash.digest('hex').slice(0, 10);
}

function browserPath() {
  const found = [process.env.BROWSER_BIN, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium',
  ].find(p => p && fs.existsSync(p));
  if (!found) throw new Error('no browser found: set BROWSER_BIN to the path of Chrome, Chromium or Edge');
  return found;
}

// Resolves to the picture, a JPEG in a Buffer
async function draw(data, langs) {
  const page = coverPage(data, langs), bin = browserPath();
  let answer;
  const picture = new Promise((resolve, reject) => { answer = { resolve, reject }; });
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page); return; }
    const parts = [];
    for await (const part of req) parts.push(part);
    res.end();
    const body = Buffer.concat(parts);
    if (req.url === '/picture') answer.resolve(body); else answer.reject(new Error('in the browser: ' + body));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'galaxy-map-preview-'));
  // always the software renderer, which gives the same picture with any video card. The feature is Edge's: with it an
  // empty window stays in Alt+Tab
  const browser = spawn(bin, ['--headless=new', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--force-device-scale-factor=2',
    `--window-size=${VIEW.css + 100},${VIEW.css + 200}`, '--no-first-run', '--disable-features=msWindowTabManagerPublic', `--user-data-dir=${profile}`,
    `http://127.0.0.1:${server.address().port}/`], { stdio: ['ignore', 'ignore', 'pipe'] });
  let log = '';
  browser.stderr.on('data', d => { log = (log + d).slice(-2000); });
  const gone = new Promise(done => browser.once('close', done));
  browser.once('error', answer.reject);
  gone.then(() => answer.reject(new Error('the browser closed before the picture was drawn\n' + log)));
  const timer = setTimeout(() => answer.reject(new Error(`no picture in ${TIMEOUT / 1000} s\n${log}`)), TIMEOUT);
  try {
    return await picture;
  } finally {
    clearTimeout(timer);
    browser.kill();
    await Promise.race([gone, new Promise(done => setTimeout(done, 5000).unref())]);
    server.closeAllConnections();
    server.close();
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { /* the browser still holds its files */ }
  }
}

async function main(arg) {
  const { schema, col } = readData();
  const data = MapData.assemble(col, schema), langs = languages(), key = previewKey(data, langs);
  if (arg === '--key') { console.log(key); return; }
  const out = path.resolve(arg || path.join(ROOT, 'dist/preview.jpg'));
  const picture = await draw(data, langs);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, picture);
  console.log(`drawn ${path.relative(process.cwd(), out)}: ${(picture.length / 1024).toFixed(0)} KB, key ${key}`);
}

module.exports = { previewKey, languages, shares };
if (require.main === module) {
  main(process.argv[2]).catch(e => {
    console.error('preview error: ' + e.message);
    process.exitCode = 1;
  });
}
