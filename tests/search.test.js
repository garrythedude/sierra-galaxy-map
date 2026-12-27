// The search field and its list of systems (js/site-shell.js).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const page = require('./shell-page.js');

const NODES = [
  { id: 'sol', name: 'Sol', ru: 'Солнце' }, { id: 'altair', name: 'Altair', ru: 'Альтаир' }, { id: 'a-neech', name: "A'Neech", ru: "А'ниик" },
  { id: 'galilei', name: 'Galilei', ru: 'Галилей' }, { id: 'gaunt', name: 'Gaunt' }, { id: 'alkidr', name: 'Alkidr', ru: 'Аль-Кидр' },
].map(n => ({ faction: 'scg', type: 'known', mult: 1, ...n }));

async function run() {
  const flights = [];
  const p = await page('', {
    win: { MAP_DATA: { factions: [{ id: 'scg', name: 'ЦПСС', color: '#2f9bff' }], territories: [], nodes: NODES, wikiBase: 'https://wiki.example/' } },
    map: { flyTo: id => flights.push(id), setData() {} },
  });
  const field = p.get('#q'), list = p.get('#sys-list');
  return {
    ...p, flights, field, list,
    rows: () => (list.hidden ? null : list.kids.map(li => (li._s ? li._s.n.id : li.textContent))),
    lit: () => list.kids.filter(li => li.attrs['aria-selected'] === 'true').map(li => li._s.n.id),
    type(text) { field.focus(); field.value = text; field.fire('input'); },
    key: key => field.fire('keydown', { key }),
    enter: () => p.get('#search').fire('submit'),
  };
}

test('the arrow opens the whole list by name and closes it', async () => {
  const p = await run();
  assert.equal(p.rows(), null);
  p.get('#q-open').click();
  assert.deepEqual([p.rows(), p.lit()], [['a-neech', 'alkidr', 'altair', 'galilei', 'gaunt', 'sol'], []]);
  assert.equal(p.document.activeElement, p.field);
  p.get('#q-open').click();
  assert.equal(p.rows(), null);
});

test('typing leaves the systems it is found in, the names it starts first; Enter takes the lit one', async () => {
  const p = await run();
  p.type('ал'); // «Галилей» has it inside; «Аль-Кидр» goes without its hyphen
  assert.deepEqual([p.rows(), p.lit()], [['alkidr', 'altair', 'galilei'], ['alkidr']]);
  p.type('aneech');
  assert.deepEqual(p.rows(), ['a-neech']);
  p.type('ал');
  p.key('ArrowDown');
  assert.deepEqual(p.lit(), ['altair']);
  p.enter();
  assert.deepEqual([p.flights, p.field.value, p.rows(), p.document.activeElement], [['altair'], 'Altair', null, null]);
  // the name taken is not a query: the list is whole again, that system lit
  p.get('#q-open').click();
  assert.deepEqual([p.rows().length, p.lit()], [6, ['altair']]);
});

test('the arrow keys open the list and go round its ends; Escape closes it and leaves the text', async () => {
  const p = await run();
  p.field.focus();
  for (const [key, lit] of [['ArrowUp', []], ['ArrowUp', ['sol']], ['ArrowDown', ['a-neech']], ['ArrowUp', ['sol']]]) {
    assert.ok(p.key(key).defaultPrevented);
    assert.deepEqual(p.lit(), lit);
  }
  p.type('sol');
  assert.ok(p.key('Escape').defaultPrevented);
  assert.deepEqual([p.rows(), p.field.value], [null, 'sol']);
  assert.ok(!p.key('Escape').defaultPrevented); // the page's: it leaves the field
});

test('a click takes a row; nothing found says so and goes nowhere', async () => {
  const p = await run();
  p.type('ыыы');
  assert.deepEqual(p.rows(), ['Ничего не найдено']);
  p.key('ArrowDown');
  p.list.kids[0].click();
  p.enter();
  assert.deepEqual([p.flights, p.field.classes.has('nf')], [[], true]);
  p.type('gaunt');
  assert.ok(!p.field.classes.has('nf'));
  p.list.kids[0].kids[1].click();
  assert.deepEqual([p.flights, p.rows()], [['gaunt'], null]);
});

test('new map data makes the list anew', async () => {
  const p = await run();
  p.get('#q-open').click();
  p.shell.setData({ ...p.shell.data(), nodes: NODES.slice(0, 2) });
  assert.equal(p.rows(), null);
  p.get('#q-open').click();
  assert.deepEqual(p.rows(), ['altair', 'sol']);
});
