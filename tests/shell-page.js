// The site's page (js/site-shell.js with js/card.js) without a browser: its start as far as making the map, and with
// `map` its whole run over a map that only keeps what it is told.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const read = f => fs.readFileSync(path.join(__dirname, `../js/${f}.js`), 'utf8');

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
// tag, .class or tag.class
const is = (e, sel) => sel.split('.').every((s, i) => !s || (i ? e.classes.has(s) : e.tag === s));
// search: the address's query. load, parse: MapReviewData's. missing: the addresses that do not load. scripts: files of
// js/ to run when a script of this address loads; before: files to run ahead of the page's own; win: more of the window;
// map: parts of the map's interface to put in place of the silent ones, null for a browser without WebGL2; about: the
// addresses of the links in «О карте»
module.exports = function page(search, { load, parse = () => ({ ref: 'edit/7', diff: null }), missing = [], scripts = {}, before = [], win = {}, map = null, about = [] } = {}) {
  const made = [], options = [], asked = [], warned = [], addresses = [], onMap = {};
  const run = names => vm.runInNewContext(names.map(read).join('\n'), self);
  // an element: takes any property, keeps its children, "loads" what is appended to it unless its address is in `missing`.
  // An event is what fire() makes of it: it goes up the parents, and does nothing by itself
  const element = tag => ({
    tag, kids: [], classes: new Set(), attrs: {}, on: {}, style: { setProperty() {} }, text: '', gone: false,
    get textContent() { return this.text; }, set textContent(v) { this.text = v; this.kids.length = 0; },
    set className(v) { for (const c of v.split(' ')) this.classes.add(c); },
    get classList() { return { add: c => this.classes.add(c), remove: (...c) => c.forEach(x => this.classes.delete(x)), toggle() {}, contains: c => this.classes.has(c) }; },
    get options() { return this.kids; },
    setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k] ?? null; }, hasAttribute(k) { return k in this.attrs; },
    addEventListener(type, fn) { (this.on[type] ||= []).push(fn); },
    fire(type, props) {
      const e = { type, target: this, detail: 0, preventDefault() { this.defaultPrevented = true; }, ...props };
      for (let x = this; x; x = x.parent) for (const fn of x.on[type] || []) fn(e);
      return e;
    },
    click() { this.fire('click'); },
    focus() {
      const was = document.activeElement;
      document.activeElement = this;
      if (was) was.fire('focusout');
      this.fire('focusin');
    },
    blur() { if (document.activeElement === this) { document.activeElement = null; this.fire('focusout'); } },
    select() {}, scrollIntoView() {},
    matches: () => true, contains(e) { for (; e; e = e.parent) if (e === this) return true; return false; },
    closest(sel) { for (let e = this; e; e = e.parent) if (is(e, sel)) return e; return null; },
    // one selector, or two for a descendant
    querySelectorAll(sel) {
      const [outer, inner] = sel.split(' '), found = [];
      const walk = (e, inside) => { for (const k of e.kids) if (k.kids) { if (inside && is(k, inner || outer)) found.push(k); walk(k, inside || is(k, outer)); } };
      walk(this, !inner);
      return found;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    remove() { this.gone = true; }, replaceWith(text) { this.became = text; }, after() {},
    append(...kids) { for (const k of kids) this.appendChild(k); }, prepend(...kids) { this.append(...kids); },
    getContext: () => ({ setTransform() {} }), getBoundingClientRect: () => ({ x: 0, y: 0, width: 0, height: 0 }),
    appendChild(e) {
      this.kids.push(e);
      if (typeof e === 'object') e.parent = this;
      const url = e.src || e.href;
      if (!e.onload) return;
      asked.push(url);
      setImmediate(() => {
        if (missing.includes(url)) { e.onerror(); return; }
        if (scripts[url]) run(scripts[url]);
        e.onload();
      });
    },
  });
  // the page's own elements, made when they are asked for; two of them are the site's alone, as in index.html
  const named = new Map(), get = name => named.get(name) || named.set(name, element('div')).get(name);
  const siteOnly = ['#editor-btn', '#fps-toggle'].map(get);
  const aboutLinks = about.map(href => Object.assign(element('a'), { href, attrs: { href }, textContent: 'ссылка' }));
  const everything = [], loading = get('#loading');
  loading.append(loading.p = element('p'));
  const document = {
    head: get('head'), body: get('body'), documentElement: get('html'), activeElement: null, addEventListener() {},
    createElement(tag) { const e = element(tag); everything.push(e); return e; },
    getElementById: id => (get('#' + id).gone ? null : get('#' + id)),
    querySelector: sel => (sel === '#loading p' ? loading.p : get(sel)),
    querySelectorAll: sel => (sel === '[data-site]' ? siteOnly : sel === '#about a' ? aboutLinks : sel === '.t-home button' ? everything.filter(e => e.tag === 'button' && e.closest('.t-home')) : []),
  };
  const self = vm.createContext({
    console: { error() {}, warn: text => warned.push(text) }, URL, URLSearchParams, setTimeout() {}, clearTimeout() {}, performance,
    location: { search, pathname: '/map/', hash: '', href: 'https://site.example/map/' + search }, matchMedia: () => ({ matches: false }),
    history: { replaceState: (state, title, address) => addresses.push(address) }, addEventListener() {}, innerWidth: 1000, innerHeight: 700, devicePixelRatio: 1,
    getComputedStyle: () => ({ getPropertyValue: () => 'mono' }), document,
    MAP_DATA: { published: true, factions: [], nodes: [], wikiBase: 'https://wiki.example/index.php/' }, MAP_SCHEMA: {}, MAP_EDITOR: { css: 'editor.css', js: ['editor.js'] },
    MAP_BUILD: { n: 1, sha: 'x', date: 0 }, MAP_REVIEW: { css: 'review.css', js: ['review.js'] }, MAP_GAME: { css: 'game.css', js: ['game.js'] },
    MapReviewData: { parse, load, short: r => r }, MapReview: { start() {} },
    MapCore: {
      drawMarker() {},
      create(canvas, data, opts) {
        made.push(data); options.push(opts);
        const silent = Object.fromEntries(['off', 'stop', 'select', 'highlight', 'focus', 'setPulse', 'setInset', 'flyTo'].map(f => [f, () => {}]));
        return map && { ...silent, on(type, fn) { onMap[type] = fn; }, screenOf: () => ({ x: 500, y: 350 }), ...map };
      },
    },
    ...win,
  });
  self.window = self;
  run([...before, 'card', 'site-shell']);
  return settle().then(() => ({
    made, options, asked, warned, addresses, loading, links: loading.kids.map(a => a.href), onMap, get, document, aboutLinks,
    shell: self.MapShell, link: id => everything.find(e => e._o && e._o.id === id),
  }));
};
