// The page's start with ?ref or ?diff (js/site-shell.js) without a browser: which data the map is made with, and that
// it is not made at all when the version did not load. The published map must never stand in for it.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const page = require('./shell-page.js');

test('the map of a version is made with its data', async () => {
  const data = { factions: [], nodes: [], territories: [] };
  const { made, asked } = await page('?ref=edit/7', { load: async () => ({ data }) });
  assert.equal(made.length, 1);
  assert.equal(made[0], data);
  assert.deepEqual(asked, ['review.css', 'review.js']);
});

test('a version that does not load leaves no map, a reason and a way to the published one', async () => {
  const never = () => { throw new Error('not to be asked for'); };
  for (const [opts, reason] of [
    [{ load: async () => { throw new Error('Версия «edit/7»: не найдена'); } }, /^Версия «edit\/7»: не найдена$/],
    [{ load: async () => { throw new TypeError('x is undefined'); } }, /^Не удалось загрузить эту версию/],
    [{ load: never, parse: () => ({ error: 'Неверная ссылка' }) }, /^Неверная ссылка$/],
    [{ load: never, missing: ['review.js'] }, /сохранённую старую страницу/],
  ]) {
    const { made, loading, links } = await page('?ref=edit/7&edit&fps', opts);
    assert.deepEqual(made, []);
    assert.ok(loading.classes.has('failed'));
    assert.match(loading.p.textContent, reason);
    assert.equal(links.at(-1), '/map/?fps');
  }
});

test('without ?ref and ?diff the published map is made and nothing of the review is loaded', async () => {
  const { made, asked } = await page('?fps', { load: () => { throw new Error('not to be asked for'); } });
  assert.deepEqual([made.length, made[0].published, asked], [1, true, []]);
});
