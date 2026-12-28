// The game mode (js/game.js): what it takes from the game, the messages it sends, the marks on the map, and when the
// page (js/site-shell.js) turns it on.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const page = require('./shell-page.js');
const code = fs.readFileSync(path.join(__dirname, '../js/game.js'), 'utf8');

// js/game.js in a window whose elements only remember what is put into them
function load(win = {}) {
  const made = [], warned = [];
  const window = { ...win }, place = { appendChild() {}, prepend() {}, after() {} };
  const document = {
    querySelector: () => place, getElementById: () => place, body: { classList: { add() {} } },
    createElement: tag => {
      const e = {
        tag, kids: [], attrs: {}, on: {}, appendChild(k) { this.kids.push(k); }, append(...k) { this.kids.push(...k); },
        setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(type, fn) { this.on[type] = fn; },
      };
      made.push(e);
      return e;
    },
    querySelectorAll: sel => (['[data-site]', '#about a'].includes(sel) ? [] : (assert.equal(sel, '.t-home button'), made.filter(e => e.tag === 'button'))),
  };
  vm.runInNewContext(code, { window, document, URL, console: { warn: t => warned.push(t) } });
  return { ...window.MapGame, warned };
}
const plain = v => JSON.parse(JSON.stringify(v));
const data = { nodes: ['sol', 'sestris', 'bratis', 'aneech'].map(id => ({ id })), wikiBase: 'https://wiki.example/index.php/' };
const REF = '[0x21000abc]';
const available = { sol: ['Earth', 'Kuiper, Belt'], sestris: ['Amelia'], bratis: ['Amelia'], aneech: ['Birdcage (Colchis Habitat)', "Mi'tor'qi"] };
// a game that keeps the messages
function game(ctx = { ref: REF, available, current: 'Earth' }, win) {
  const sent = [];
  const G = load(win || { BYOND: { topic: m => sent.push(plain(m)) } });
  const g = G.create(ctx, data);
  const buttons = (id, live = true) => { const box = g.worlds(id, live); return box && box.kids.filter(e => e.tag === 'button'); };
  return { g, sent, buttons, warned: G.warned, pulse: () => plain(g.mapOptions.pulse) };
}

test('the character: what is given is kept as it is, anything else is skipped', () => {
  const { parse } = load(), ids = new Set(['sol', 'aneech']);
  const read = ctx => { const { worlds, ...r } = parse(ctx, ids); return plain({ ...r, worlds: [...worlds] }); };
  assert.deepEqual(read({ ref: REF, available: { sol: ['Earth', 'Kuiper, Belt'], aneech: ["Mi'tor'qi"] }, current: 'Earth' }),
    { ref: REF, current: 'Earth', problems: [], worlds: [['sol', ['Earth', 'Kuiper, Belt']], ['aneech', ["Mi'tor'qi"]]] });
  const nothing = { ref: null, current: null, worlds: [] };
  // no homeworlds is a character like any other
  for (const none of [[], {}, { ref: '', available: [], current: '' }, { available: null, current: null }, { available: {} }, { ref: 5, current: ['Earth'] },
    { available: { sol: [], aneech: ['', ' ', null, 7, {}], vox: null } }]) {
    assert.deepEqual(read(none), { ...nothing, problems: [] });
  }
  for (const wrong of [undefined, null, '', 'x', 0, ['sol'], { available: 'sol' }, { available: ['Earth'] }, { available: { sol: 'Earth' } }]) {
    const { problems, ...r } = read(wrong);
    assert.deepEqual(r, nothing);
    assert.equal(problems.length, 1);
  }
  const { problems, ...r } = read({ available: { sol: ['Earth', null, 'Earth', 'Mars'], pirx: ['Pirx Prime'], vox: [] } });
  assert.deepEqual([r, problems.length], [{ ...nothing, worlds: [['sol', ['Earth', 'Mars']]] }, 1]);
});

test('one warning says what is wrong with the character', () => {
  const told = ctx => { const { warned } = game(ctx); assert.ok(warned.length < 2); return warned[0]; };
  for (const fine of [{ ref: REF, available, current: null }, { ref: REF, available: [], current: 'Earth' }, []]) assert.equal(told(fine), undefined);
  assert.match(told({ ref: REF, available: { sol: { Earth: 1 }, pirx: ['Pirx Prime'], aneech: 'Eremus', baroda: ['Putkari'] } }), /in a list: sol, aneech; .* not on the map: pirx, baroda$/);
  assert.match(told({ ref: REF, available: 'Earth' }), /available/);
  assert.match(told(null), /not an object$/);
  // the placeholder left in the page. Its text with the quotes is only where the character goes: the game replaces it
  const left = told('%STARMAP_CTX%');
  assert.match(left, /did not put the character into the page$/);
  assert.ok(!left.includes('%') && !code.includes('"%STARMAP_CTX%"'));
});

test("the marks: white for the available systems, and gold for every system of the current homeworld", () => {
  assert.deepEqual(game().pulse(), { sol: '#ffd800', sestris: '#ffffff', bratis: '#ffffff', aneech: '#ffffff' });
  assert.deepEqual(game({ ref: REF, available, current: 'Amelia' }).pulse(), { sol: '#ffffff', sestris: '#ffd800', bratis: '#ffd800', aneech: '#ffffff' });
  // a homeworld with no place on the map
  assert.deepEqual(game({ ref: REF, available: { sol: ['Earth'] }, current: 'Ark-Dweller' }).pulse(), { sol: '#ffffff' });
  // no character: no marks at all, not even the capitals'
  assert.deepEqual(game(null).pulse(), {});
  assert.equal(game().g.mapOptions.decorFps, 30);
});

test('choosing a homeworld sends it as it came and marks it', () => {
  const { sent, buttons } = game();
  const [birdcage, mi] = buttons('aneech'), [earth] = buttons('sol'), hover = buttons('aneech', false);
  assert.deepEqual([birdcage, mi].map(b => [b.textContent, b.type, b.disabled, b.attrs['aria-pressed']]),
    [['Birdcage (Colchis Habitat)', 'button', false, 'false'], ["Mi'tor'qi", 'button', false, 'false']]);
  assert.deepEqual([earth.attrs['aria-pressed'], ...hover.map(b => b.disabled)], ['true', true, true]);
  birdcage.on.click();
  assert.deepEqual(sent, [{ src: REF, set_homeworld: 'Birdcage (Colchis Habitat)' }]);
  assert.deepEqual([birdcage, mi, earth, hover[0]].map(b => b.attrs['aria-pressed']), ['true', 'false', 'false', 'true']);
  mi.on.click();
  earth.on.click();
  assert.deepEqual(sent.slice(1), [{ src: REF, set_homeworld: "Mi'tor'qi" }, { src: REF, set_homeworld: 'Earth' }]);
  // a card made later knows
  assert.equal(buttons('sol')[0].attrs['aria-pressed'], 'true');
});

test('the homeworld marked already is sent too: the character can have been changed elsewhere', () => {
  const { g, sent, buttons } = game(), pulses = [], [earth, belt] = buttons('sol');
  g.attach({ setPulse: p => pulses.push(plain(p)) });
  earth.on.click();
  assert.deepEqual(sent, [{ src: REF, set_homeworld: 'Earth' }]);
  assert.deepEqual([earth, belt].map(b => b.attrs['aria-pressed']), ['true', 'false']);
  // the marks are right as they are
  assert.deepEqual(pulses, []);
});

test('the map gets the new marks after a choice', () => {
  const { g, buttons } = game(), pulses = [];
  g.attach({ setPulse: p => pulses.push(plain(p)) });
  const amelia = buttons('sestris')[0], earth = buttons('sol')[0];
  amelia.on.click();
  amelia.on.click();
  earth.on.click();
  assert.deepEqual(pulses, [{ sol: '#ffffff', sestris: '#ffd800', bratis: '#ffd800', aneech: '#ffffff' }, { sol: '#ffd800', sestris: '#ffffff', bratis: '#ffffff', aneech: '#ffffff' }]);
});

test('a key held down since before does not choose a homeworld', () => {
  const box = game().g.worlds('sol', true);
  const stopped = (key, repeat) => { let was = false; box.on.keydown({ key, repeat, preventDefault: () => { was = true; } }); return was; };
  assert.deepEqual([['Enter', true], [' ', true], ['Enter', false], [' ', false], ['Tab', true]].map(a => stopped(...a)), [true, true, false, false, false]);
});

test('no homeworlds on the card of a system without them', () => {
  assert.equal(game().g.worlds('vega', true), null);
  assert.equal(game([]).g.worlds('sol', true), null);
});

test('the wiki opens by its address, through the game only', () => {
  const { g, sent } = game();
  g.openWiki('https://wiki.example/index.php/%D0%97%D0%B5%D0%BC%D0%BB%D1%8F#a');
  assert.deepEqual(sent, [{ src: REF, open_wiki: 'https://wiki.example/index.php/%D0%97%D0%B5%D0%BC%D0%BB%D1%8F#a' }]);
});

test('without the game nothing is sent or marked, and the console says so', () => {
  const sent = [];
  for (const [ctx, win] of [[undefined, {}], [undefined, { BYOND: {} }], [{ available }, { BYOND: { topic: m => sent.push(m) } }]]) {
    const { g, warned, buttons } = game(ctx, win);
    g.openWiki('https://wiki.example/');
    const mars = buttons('sol')[1];
    mars.on.click();
    assert.equal(warned.length, 2);
    assert.equal(mars.attrs['aria-pressed'], 'false');
  }
  assert.deepEqual(sent, []);
});

// ---------- in a frame ----------
// the page of the package as it is, in a frame of the character setup; tell(): a message of the window around it
function framed(ctx = '%STARMAP_CTX%') {
  const sent = [], pulses = [], hears = [], closed = [], parent = { postMessage: (m, to) => sent.push([plain(m), to]) };
  const G = load({ parent, addEventListener: (type, fn) => { assert.equal(type, 'message'); hears.push(fn); } });
  const g = G.create(ctx, data);
  g.page();
  g.attach({ setPulse: p => pulses.push(plain(p)) }, () => closed.push(1));
  const buttons = id => { const box = g.worlds(id, true); return box && box.kids.filter(e => e.tag === 'button'); };
  return { g, sent, pulses, closed, hears, buttons, warned: G.warned, tell: (d, source = parent) => hears.forEach(fn => fn({ source, data: d })) };
}

test('in a frame the character comes in messages, and the choice goes back in one', () => {
  const f = framed();
  // it asks for the character, and has nothing to mark or to warn of until then
  assert.deepEqual([f.sent, plain(f.g.mapOptions.pulse), f.buttons('sol'), f.warned], [[[{ starmap: { ready: true } }, '*']], {}, null, []]);
  f.tell({ starmap: { available, current: 'Earth' } });
  assert.deepEqual(f.pulses, [{ sol: '#ffd800', sestris: '#ffffff', bratis: '#ffffff', aneech: '#ffffff' }]);
  const amelia = f.buttons('sestris')[0], earth = f.buttons('sol')[0];
  amelia.on.click();
  f.g.openWiki('https://wiki.example/');
  assert.deepEqual(f.sent.slice(1), [[{ starmap: { set_homeworld: 'Amelia' } }, '*'], [{ starmap: { open_wiki: 'https://wiki.example/' } }, '*']]);
  assert.deepEqual([amelia, earth].map(b => b.attrs['aria-pressed']), ['true', 'false']);
  // refused: the answer has the homeworld there was, and the card on the screen follows it
  f.tell({ starmap: { available, current: 'Earth' } });
  assert.deepEqual([amelia, earth].map(b => b.attrs['aria-pressed']), ['false', 'true']);
  assert.deepEqual([f.pulses.length, f.pulses.at(-1).sestris, f.closed.length, f.warned], [3, '#ffffff', 1, []]);
  // another character: the card with the homeworlds of the last one closes
  f.tell({ starmap: { available: { aneech: ['Eremus'] }, current: null } });
  assert.deepEqual([f.closed.length, f.buttons('sol'), f.buttons('aneech').map(b => b.value), f.pulses.at(-1)], [2, null, ['Eremus'], { aneech: '#ffffff' }]);
});

test('a frame hears only the window around it, and only messages for the map', () => {
  const f = framed();
  for (const d of [null, 'starmap', 5, {}, { type: 'update' }]) f.tell(d);
  f.tell({ starmap: { available, current: 'Earth' } }, {});
  assert.deepEqual([f.pulses, f.warned], [[], []]);
  // a character put into the page goes before the frame
  const own = framed({ ref: REF, available, current: 'Earth' });
  assert.deepEqual([own.hears.length, own.sent, own.buttons('sol').length], [0, [], 2]);
});

// ---------- the page ----------
const STARMAP_CTX = { ref: REF, available: { sol: ['Earth'] }, current: 'Earth' };
const win = { STARMAP_CTX, MAP_DATA: { ...data, factions: [] } };

test('?game loads the game mode, then makes the map with its marks and frame limit', async () => {
  const { asked, options } = await page('?game&edit#sol', { win, scripts: { 'game.js': ['game'] } });
  assert.deepEqual(asked, ['game.css', 'game.js']);
  assert.equal(options.length, 1);
  assert.deepEqual([plain(options[0].pulse), options[0].decorFps], [{ sol: '#ffd800' }, 30]);
});

test("in the game's package the mode is there from the start", async () => {
  const { asked, options } = await page('', { win, before: ['game'] });
  assert.deepEqual([asked, options.length, options[0].decorFps], [[], 1, 30]);
});

test('?ref and ?diff go before ?game', async () => {
  const version = { factions: [], nodes: [], territories: [] };
  for (const search of ['?game&ref=edit/7', '?diff=main&game']) {
    const { asked, made, options } = await page(search, { win, load: async () => ({ data: version }), scripts: { 'game.js': ['game'] } });
    assert.deepEqual(asked, ['review.css', 'review.js']);
    assert.equal(made[0], version);
    assert.ok(!('decorFps' in options[0]) && !('pulse' in options[0]));
  }
});

test('without ?game nothing of it is loaded and the map has its usual look', async () => {
  const { asked, options } = await page('?fps', { win });
  assert.deepEqual(asked, []);
  assert.ok(!('decorFps' in options[0]) && !('pulse' in options[0]));
});

test('a game mode that does not load leaves no map, a reason and a way to the site', async () => {
  const { made, loading, links } = await page('?game&fps', { win, missing: ['game.js'] });
  assert.deepEqual(made, []);
  assert.ok(loading.classes.has('failed'));
  assert.match(loading.p.textContent, /игровой режим/);
  assert.equal(links.at(-1), '/map/?fps');
});

// The page run through over a map that keeps what it is told. Sol has an article, Sestris has none
const NODES = [{ id: 'sol', name: 'Sol', wiki: 'Солнечная система', worlds: [{ name: 'Earth', wiki: 'Земля' }] }, { id: 'sestris', name: 'Sestris' }].map(n => ({ faction: 'independent', ...n }));
const SOL = 'https://wiki.example/index.php/' + encodeURIComponent('Солнечная_система');
async function run(search, { before = ['game'], ...opts } = {}) {
  const sent = [], opened = [], pulses = [], flights = [], at = { sol: { x: 500, y: 350 }, sestris: { x: 500, y: 350 } };
  const p = await page(search, {
    before, about: ['https://wiki.example/', 'https://code.example/map'], ...opts,
    win: {
      STARMAP_CTX: { ref: REF, available: { sol: ['Earth', 'Mars'], sestris: ['Amelia'] }, current: 'Earth' }, BYOND: { topic: m => sent.push(plain(m)) },
      open: url => opened.push(url), MAP_DATA: { factions: [], territories: [], nodes: NODES, wikiBase: data.wikiBase },
    },
    map: { setPulse: m => pulses.push(plain(m)), flyTo: (...a) => flights.push(a), screenOf: id => at[id] },
  });
  const tip = p.get('#tip'), click = (id, e) => p.onMap.click({ kind: 'system', id, detail: 1, ...e });
  const homes = () => tip.querySelectorAll('.t-home button'), focus = () => p.document.activeElement;
  // Enter on a system's hidden link: a browser makes a click of it only when the link has an address
  const enter = (id, props) => {
    const link = p.link(id), e = link.fire('keydown', { key: 'Enter', ...props });
    if (link.href && !e.defaultPrevented) link.click();
    return e;
  };
  return { ...p, sent, opened, pulses, flights, at, tip, click, homes, focus, enter, copy: () => tip.querySelector('.t-copy') !== tip.querySelector('.t-close') };
}

test('the page in the game mode: homeworlds on the card, no copy button, nothing in the address, nothing of the site alone', async () => {
  const p = await run('?edit');
  assert.ok(p.shell && p.document.body.classes.has('game'));
  assert.deepEqual([p.document.getElementById('editor-btn'), p.document.getElementById('fps-toggle'), p.asked], [null, null, []]);
  assert.match(p.get('.top .sub').kids.at(-1).textContent, /откройте карточку/);
  p.click('sol');
  assert.deepEqual(p.homes().map(b => [b.value, b.disabled]), [['Earth', false], ['Mars', false]]);
  assert.ok(!p.copy() && p.tip.querySelector('.t-close'));
  p.homes()[1].click();
  assert.deepEqual([p.sent, p.pulses], [[{ src: REF, set_homeworld: 'Mars' }], [{ sol: '#ffd800', sestris: '#ffffff' }]]);
  assert.deepEqual([p.addresses, p.opened, p.warned], [[], [], []]);
});

test('the site: a copy button and the address of the system, and no homeworlds', async () => {
  const p = await run('', { before: [] });
  p.click('sol');
  assert.deepEqual([p.homes(), p.copy(), p.addresses, p.pulses], [[], true, ['#sol'], []]);
  assert.ok(p.document.getElementById('editor-btn'));
  // Enter on a hidden link pins the card and leaves the focus and the map alone; on one with no address nothing comes of it
  p.link('sol').focus();
  assert.ok(!p.enter('sol', { repeat: true }).defaultPrevented && !p.enter('sestris').defaultPrevented);
  assert.deepEqual([p.focus(), p.link('sestris').attrs.role, p.flights], [p.link('sol'), undefined, []]);
});

test('a way to the wiki: the game opens it instead of the browser, on the site the browser does', async () => {
  for (const [before, inGame] of [[['game'], true], [[], false]]) {
    const { click, tip, link, sent, opened } = await run('', { before });
    click('sol');
    // the title, a homeworld and the link below; the last with the middle button too; the hidden link with Ctrl
    const links = ['.t-name-link', '.t-worlds a', '.t-wiki'].map(s => tip.querySelector(s));
    const events = [...links.map(a => a.fire('click', { detail: 1 })), links[2].fire('auxclick', { button: 1 }), link('sol').fire('click', { ctrlKey: true })];
    assert.deepEqual(events.map(e => !!e.defaultPrevented), Array(5).fill(inGame));
    click('sol', { ctrlKey: true }); // on the map
    const earth = data.wikiBase + encodeURIComponent('Земля');
    assert.deepEqual(sent, inGame ? [SOL, earth, SOL, SOL, SOL, SOL].map(url => ({ src: REF, open_wiki: url })) : []);
    assert.deepEqual(opened, inGame ? [] : [SOL]);
  }
});

test('«О карте» in the game mode: the game opens the wiki, any other address is only to read', async () => {
  const { aboutLinks: [wiki, code], sent } = await run('');
  assert.ok(wiki.fire('click').defaultPrevented && wiki.fire('auxclick', { button: 1 }).defaultPrevented);
  assert.deepEqual(sent, Array(2).fill({ src: REF, open_wiki: 'https://wiki.example/' }));
  assert.deepEqual([wiki.became, code.became, code.on], [undefined, 'ссылка (https://code.example/map)', {}]);
  const site = await run('', { before: [] });
  assert.ok(site.aboutLinks.every(a => !a.became && !a.fire('click').defaultPrevented));
});

test('Enter on a system leads to its homeworlds, with an article or without; held down it does nothing more', async () => {
  const p = await run('');
  for (const [id, world] of [['sol', 'Earth'], ['sestris', 'Amelia']]) {
    p.link(id).focus();
    assert.ok(p.enter(id, { repeat: true }).defaultPrevented);
    assert.equal(p.focus(), p.link(id));
    p.enter(id);
    assert.equal(p.focus().value, world);
    assert.ok(p.focus().fire('keydown', { key: 'Enter', repeat: true }).defaultPrevented);
    // closing the card leads back
    p.tip.querySelector('.t-close').click();
    assert.equal(p.focus(), p.link(id));
  }
  assert.equal(p.link('sestris').attrs.role, 'link');
  assert.deepEqual([p.sent, p.flights], [[], []]);
});

test('a system outside the window is flown to before its homeworlds get the focus', async () => {
  const p = await run(''), land = () => { p.at.sol = { x: 500, y: 350 }; p.flights.at(-1)[3](); };
  const start = () => { p.at.sol = { x: -900, y: 350 }; p.link('sol').focus(); p.enter('sol'); };
  start();
  assert.deepEqual([p.flights.length, p.flights[0][0], p.focus()], [1, 'sol', p.link('sol')]);
  land();
  assert.equal(p.focus().value, 'Earth');
  // the focus went on, and even back: it stays where it is
  start();
  p.link('sestris').focus();
  p.link('sol').focus();
  land();
  assert.deepEqual([p.flights.length, p.focus()], [2, p.link('sol')]);
  // the map moved while the focus is on a homeworld: a key there only leads back to it
  p.enter('sol');
  p.homes()[1].focus();
  for (const key of ['Enter', ' ']) {
    const mars = p.focus();
    assert.ok(!mars.fire('keydown', { key }).defaultPrevented);
    mars.getBoundingClientRect = () => ({ x: 1200, y: 300, width: 40, height: 20 });
    p.at.sol = { x: 1100, y: 350 };
    assert.ok(mars.fire('keydown', { key }).defaultPrevented);
    assert.equal(p.focus(), p.link('sol'));
    land();
    assert.deepEqual([p.focus().value, p.focus() === mars], ['Mars', false]);
  }
  assert.deepEqual([p.flights.length, p.sent], [4, []]);
});
