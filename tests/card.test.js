// The card of a system or a territory (js/card.js) without a browser: elements here only remember what is put into them.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');

const element = tag => ({
  tag, className: '', kids: [], text: null, markup: null, on: {}, style: { setProperty() {} },
  set textContent(v) { this.text = v; this.kids = []; },
  set innerHTML(v) { this.markup = v; },
  append(...v) { this.kids.push(...v); }, appendChild(e) { this.kids.push(e); },
  setAttribute() {}, addEventListener(type, fn) { this.on[type] = fn; },
});
const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/card.js'), 'utf8'), { window, document: { createElement: element } });
const { render, wikiUrl } = window.MapCard;

const BASE = 'https://wiki.example/index.php/';
const factions = { scg: { id: 'scg', name: 'ЦПСС', full: 'Центральное правительство', color: '#0091fb', desc: 'Фракция' } };
const sol = { id: 'sol', name: 'Sol', ru: 'Солнце', faction: 'scg', type: 'populated', mult: 1, desc: 'Дом', wiki: 'Солнечная_система',
  worlds: [{ name: 'Земля', wiki: 'Земля' }, { name: 'Фобос' }] };
const all = e => [e, ...e.kids.filter(k => k.tag).flatMap(all)];
function card(kind, obj, options) {
  const box = element('div');
  render(box, kind, obj, { factions, wikiBase: BASE, ...options });
  return { box, parts: all(box), links: all(box).filter(e => e.tag === 'a') };
}

test("an article's address: spaces, Cyrillic, a section, a subpage", () => {
  assert.equal(wikiUrl('Sol', BASE), BASE + 'Sol');
  assert.equal(wikiUrl('Новая Земля', BASE), BASE + encodeURIComponent('Новая_Земля'));
  assert.equal(wikiUrl('Mi\'tor\'qi#Две луны', BASE), BASE + "Mi'tor'qi#" + encodeURIComponent('Две_луны'));
  assert.equal(wikiUrl('Лор/Скреллы?', BASE), BASE + encodeURIComponent('Лор') + '/' + encodeURIComponent('Скреллы?'));
  for (const none of [undefined, null, '']) assert.equal(wikiUrl(none, BASE), null);
});

test("the data's texts stay text", () => {
  const evil = '<img src=x onerror=alert(1)>';
  for (const pinned of [false, true]) {
    const { parts } = card('node', { ...sol, name: evil, ru: evil + ' ', desc: evil, worlds: [{ name: evil }, { name: evil, wiki: evil }] },
      { pinned, copyLink: () => '', onClose() {} });
    assert.ok(parts.filter(e => e.text && e.text.includes(evil)).length >= 5);
    for (const e of parts) assert.ok(!e.markup || e.markup.startsWith('<svg ') && !e.markup.includes('onerror'));
  }
});

test('links only where there is an article', () => {
  const texts = (kind, obj, pinned) => card(kind, obj, { pinned }).links.map(a => a.text);
  assert.deepEqual(texts('node', sol, true), ['Sol', 'Земля', 'Открыть на вики ↗']);
  assert.deepEqual(texts('node', sol, false), ['Земля', 'Открыть на вики ↗']);
  assert.deepEqual(texts('node', { ...sol, wiki: undefined }, true), ['Земля']);
  const core = { id: 'core', name: 'Ядро', faction: 'scg' };
  assert.deepEqual(texts('terr', core, true), []);
  assert.deepEqual(texts('terr', { ...core, wiki: 'ЦПСС' }, true), ['Ядро', 'Открыть на вики ↗']);
});

test('every link tells openLink its address, on a click and on a middle click', () => {
  const asked = [];
  const { links } = card('node', sol, { pinned: true, openLink: (url, e) => asked.push([url, e]) });
  for (const a of links) {
    const click = {}, middle = { button: 1 };
    a.on.click(click);
    a.on.auxclick(middle);
    a.on.auxclick({ button: 2 }); // the context menu
    assert.deepEqual(asked.splice(0), [[a.href, click], [a.href, middle]]);
  }
});

test('the corner buttons and the extra block are there only when asked for', () => {
  const classes = options => card('node', sol, options).box.kids.map(e => e.className);
  const plain = ['t-name', 't-meta', 't-desc', 't-worlds', 't-foot'];
  assert.deepEqual(classes({}), plain);
  assert.deepEqual(classes({ onClose() {} }), ['t-copy t-close', ...plain]);
  assert.deepEqual(classes({ copyLink: () => '', onClose() {} }), ['t-copy', 't-copy t-close', ...plain]);
  const extra = Object.assign(element('div'), { className: 'extra' });
  for (const pinned of [false, true]) assert.deepEqual(classes({ pinned, extra }), [...plain.slice(0, -1), 'extra', 't-foot']);
});
