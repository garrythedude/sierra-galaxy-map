/* Galactic map of SierraBay12: the game mode: the map in a window of the character setup, where a system's card picks
   the character's homeworld. The page around the map (js/site-shell.js) runs in this mode when this file is loaded
   before it; on the site ?game loads it, with a made-up character (js/game-demo.js).

   The game tells the page about the character in window.STARMAP_CTX, set before the scripts:
     { ref        the `src` of the messages
       available  { <system id>: [homeworld, ...] }: the homeworlds the character may have, by the system they are in
       current }  the character's homeworld now, or null
   No homeworlds is not an error ([] is json_encode()'s empty list). Anything of another shape is skipped with one
   warning in the console: the map works without a character too.
   The page has two messages for the game, both through BYOND.topic({ src: ref, ... }):
     set_homeworld   a homeworld, spelled as in `available`
     open_wiki       an article's full address
   The page marks the new homeworld at once and needs no reload. It does not hear of a change made elsewhere in the
   character setup, so it sends the homeworld it has marked already too. The game must check both messages, since a
   player can send anything, and opens the page again when it refuses a homeworld.

   In a frame (SierraBay12's character setup on TGUI) the page is a file as it is, with no character put into it, and
   talks to the window around it with postMessage() instead:
     to the page     { starmap: { available, current } }, as above, any number of times: the map follows each
     from the page   { starmap: { ready: true } } once it listens, then { starmap: { set_homeworld } } and
                     { starmap: { open_wiki } }, which the window passes on to the game
   The window answers every choice with the character as it is now, so a refused homeworld loses its mark again.

   MapGame.create(ctx, data) -> game     ctx: STARMAP_CTX; data: the map data
     mapOptions          for MapCore.create(): the marks (setPulse()) and the frame limit
     page()              makes the page the game's: the header, the legend, «О карте»; takes away what only the site
                         has (the elements with data-site)
     attach(map, closeCard)   the marks on this map follow the choice; closeCard(): the homeworlds on it are out of date
     worlds(id, live)    the homeworlds to choose from, for a system's card, or null; live: they can be pressed
     openWiki(url)
     noMap               what to say instead of the map without WebGL2
   MapGame.parse(ctx, ids) -> { ref, current, worlds: Map(id -> [homeworld, ...]), problems: [text, ...] }
                                         ids: a Set of the map's systems; problems: what was skipped and why */
(() => {
  'use strict';

  // the marks on the systems of the available homeworlds and of the current one: gold is no marker's own colour, and the
  // white of a pulse is told from a lit system's ring by its size
  const AVAILABLE = '#ffffff', CHOSEN = '#ffd800';
  const DECOR_FPS = 30; // without a video card each frame is the processor's work
  const PLACEHOLDER = '%STARMAP_CTX%'; // what the package's page has where the game puts the character in

  function h(tag, cls, text, parent) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }

  function parse(ctx, ids) {
    const given = v => typeof v === 'string' && v.trim() !== '';
    // an object of the game's, where its empty list stands for one with nothing in it
    const isObject = v => !!v && typeof v === 'object' && !(Array.isArray(v) && v.length);
    const worlds = new Map(), problems = [], unlisted = [], unknown = [];
    // the game puts the character in by replacing the whole string, quotes included; without that it is still there
    if (ctx === PLACEHOLDER) problems.push('the game did not put the character into the page');
    else if (!isObject(ctx)) problems.push('not an object');
    const { ref, available, current } = isObject(ctx) ? ctx : {};
    if (available != null && !isObject(available)) problems.push('`available` is not an object');
    for (const [id, list] of Object.entries(isObject(available) ? available : {})) {
      if (list != null && !Array.isArray(list)) { unlisted.push(id); continue; }
      const names = [...new Set((list || []).filter(given))];
      if (!names.length) continue;
      if (ids.has(id)) worlds.set(id, names);
      else unknown.push(id);
    }
    if (unlisted.length) problems.push('the homeworlds are not in a list: ' + unlisted.join(', '));
    if (unknown.length) problems.push('homeworlds in systems that are not on the map: ' + unknown.join(', '));
    return { ref: given(ref) ? ref : null, current: given(current) ? current : null, worlds, problems };
  }

  function create(ctx, data) {
    const ids = new Set(data.nodes.map(n => n.id));
    // the window around the page's frame, which tells about the character; null in a window of the page's own
    const host = ctx === PLACEHOLDER && window.parent && window.parent !== window ? window.parent : null;
    let ref = null, worlds = new Map(), current = null;
    let map = null, homeEl = null, known = false; // known: the character has been told
    let explain = () => {}, close = () => {};
    function read(c) {
      const { problems, ...now } = parse(c, ids);
      if (problems.length) console.warn('window.STARMAP_CTX, the character: ' + problems.join('; '));
      ({ ref, worlds, current } = now);
      known = true;
    }
    if (!host) read(ctx);

    function send(message) {
      if (host) { host.postMessage({ starmap: message }, '*'); return true; }
      const byond = window.BYOND;
      if (ref && byond && typeof byond.topic === 'function') { byond.topic({ src: ref, ...message }); return true; }
      console.warn('no game to send this to: ' + JSON.stringify(message));
      return false;
    }
    const openWiki = url => { send({ open_wiki: url }); };

    // a homeworld can be in two systems (Amelia, the union of Sestris and Bratis): both get the mark
    const marks = () => Object.fromEntries([...worlds].map(([id, names]) => [id, names.includes(current) ? CHOSEN : AVAILABLE]));
    function choose(world) {
      if (!send({ set_homeworld: world }) || world === current) return;
      current = world;
      if (map) map.setPulse(marks());
      showCurrent();
    }
    // in place, so the pressed button keeps the focus; a hover card can be open beside the pinned one
    function showCurrent() {
      if (homeEl) homeEl.textContent = known ? current || 'не выбран' : '…';
      for (const b of document.querySelectorAll('.t-home button')) b.setAttribute('aria-pressed', String(b.value === current));
    }

    // on a hover card they only show, so that pinning it does not change its size
    function worldsOf(id, live) {
      if (!worlds.has(id)) return null;
      const box = h('div', 't-home');
      box.setAttribute('role', 'group');
      box.setAttribute('aria-label', 'Родной мир персонажа');
      h('div', 't-home-h', 'Родной мир персонажа:', box);
      // a key still held since it led here goes on repeating, and must not choose: a homeworld takes a press of its own
      box.addEventListener('keydown', e => { if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault(); });
      for (const world of worlds.get(id)) {
        const b = h('button', null, world, box);
        b.type = 'button';
        b.value = world;
        b.disabled = !live;
        b.setAttribute('aria-pressed', String(world === current));
        b.addEventListener('click', () => choose(world));
      }
      return box;
    }

    function page() {
      document.body.classList.add('game');
      for (const e of document.querySelectorAll('[data-site]')) e.remove();
      const sub = document.querySelector('.top .sub');
      sub.textContent = 'Родной мир: ';
      homeEl = h('b', null, null, sub);
      showCurrent();
      if (host) {
        window.addEventListener('message', e => {
          if (e.source !== host || !e.data || typeof e.data !== 'object' || !('starmap' in e.data)) return;
          const were = JSON.stringify([...worlds]);
          read(e.data.starmap);
          if (map) map.setPulse(marks());
          showCurrent();
          explain();
          if (were !== JSON.stringify([...worlds])) close();
        });
        send({ ready: true }); // without WebGL2 too: the page says so itself
      }
      // «О карте»: the game opens the wiki only, any other address is there to read
      const wiki = new URL(data.wikiBase).origin + '/';
      for (const a of document.querySelectorAll('#about a')) {
        if (!a.href.startsWith(wiki)) { a.replaceWith(`${a.textContent} (${a.getAttribute('href')})`); continue; }
        const open = e => { e.preventDefault(); openWiki(a.href); };
        a.addEventListener('click', open);
        a.addEventListener('auxclick', e => { if (e.button === 1) open(e); });
      }
    }
    function attach(m, closeCard) {
      map = m;
      close = closeCard;
      const hint = h('span', 'hint', null, document.querySelector('.top .sub'));
      const part = h('section');
      h('h2', null, 'Родной мир', part);
      const rows = h('ul', 'lg-home', null, part);
      for (const [cls, text] of [['ring', 'можно выбрать'], ['ring chosen', 'выбран сейчас']]) {
        const li = h('li', null, null, rows);
        h('span', cls, null, li);
        li.append(text);
      }
      document.getElementById('legend').prepend(part);
      const about = h('p', null, 'Белым кольцом отмечены системы с мирами, доступными персонажу, '
        + 'золотым отмечена система выбранного мира. Чтобы сменить родной мир, откройте карточку системы и нажмите на название мира.');
      document.querySelector('#about p').after(about);
      explain = () => {
        part.hidden = about.hidden = !worlds.size;
        hint.textContent = !known ? '' : worlds.size ? 'Чтобы выбрать мир, откройте карточку системы с кольцом'
          : 'На карте нет миров, доступных персонажу. Список миров есть на вкладке Background';
      };
      explain();
    }

    return {
      mapOptions: { pulse: marks(), decorFps: DECOR_FPS }, page, attach, worlds: worldsOf, openWiki,
      noMap: 'Карта недоступна: в этом окне не работает WebGL2. Родной мир можно выбрать списком на вкладке Background.',
    };
  }

  window.MapGame = { create, parse };
})();
