/* Galactic map of SierraBay12 — the card of a system or a territory: its name, tags, description, populated worlds and
   wiki link. Only draws it into a box; when it shows and where it stands is the page's part (js/site-shell.js).

   MapCard.render(box, kind, obj, options)   kind: 'node' (a system) or 'terr'; obj: the system or territory, as in the
                                             map data. Replaces what the box holds
     factions   id -> faction
     wikiBase   the start of an article's address (the data's `wikiBase`)
     pinned     the card stays open: the title links to the wiki, the links are in the tab order
     copyLink   fn() -> the address the copy button copies; without it there is no such button
     onClose    fn(): the close button; without it there is no such button
     extra      an element to put between the populated worlds and the foot
     openLink   fn(url, event): told of each click on a link of the card before the browser follows it in a new tab;
                event.preventDefault() keeps the browser from that
   MapCard.wikiUrl(title, wikiBase)          an article's address, or null without a title; 'Article#Section' too
   MapCard.TYPE_RU, MULT_RU                  the names of the types, traits and star counts, as the cards show them */
(() => {
  'use strict';

  const TYPE_RU = {
    populated: 'заселённая', empty: 'пустая', known: 'известная', dead: 'мёртвая',
    blackhole: 'чёрная дыра', gestalt: 'гештальт', unknown: 'местоположение неизвестно',
    capital: 'столица', dyson: 'сфера Дайсона',
  };
  const MULT_RU = { 2: 'двойная', 3: 'тройная' };

  function h(tag, cls, text, parent) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }
  function wikiUrl(title, wikiBase) {
    if (!title) return null;
    const [page, frag] = title.split('#');
    let u = wikiBase + encodeURIComponent(page.replace(/ /g, '_')).replace(/%2F/gi, '/');
    if (frag) u += '#' + encodeURIComponent(frag.replace(/ /g, '_'));
    return u;
  }
  const wikiTitle = t => (t ? t.replace(/_/g, ' ').replace('#', ' → ') : '');

  // ---------- the buttons in the corner ----------
  const ICON_COPY = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>';
  const ICON_OK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const ICON_CLOSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>';
  const COPY_TITLE = 'Скопировать ссылку';
  const CLOSE_TITLE = 'Закрыть карточку';

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* fall back below */ }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { /* ignore */ }
    ta.remove();
    return ok;
  }
  function button(cls, title, icon, box) {
    const b = h('button', cls, null, box);
    b.type = 'button';
    b.title = title;
    b.setAttribute('aria-label', title);
    b.innerHTML = icon;
    return b;
  }
  function copyButton(address, box) {
    const b = button('t-copy', COPY_TITLE, ICON_COPY, box);
    let timer = 0;
    b.addEventListener('click', async () => {
      const ok = await copyText(address());
      b.classList.toggle('ok', ok);
      b.classList.toggle('fail', !ok);
      b.innerHTML = ok ? ICON_OK : ICON_COPY;
      b.title = ok ? 'Ссылка скопирована' : 'Не удалось скопировать';
      clearTimeout(timer);
      timer = setTimeout(() => { b.classList.remove('ok', 'fail'); b.innerHTML = ICON_COPY; b.title = COPY_TITLE; }, 1600);
    });
  }

  // ---------- the card ----------
  // Text only through textContent: the data's texts are plain text, never markup
  function render(box, kind, obj, { factions, wikiBase, pinned, copyLink, onClose, extra, openLink }) {
    const url = wikiUrl(obj.wiki, wikiBase);
    function link(cls, text, href, parent) {
      const a = h('a', cls, text, parent);
      a.href = href; a.target = '_blank'; a.rel = 'noopener';
      if (openLink) {
        a.addEventListener('click', e => openLink(href, e));
        a.addEventListener('auxclick', e => { if (e.button === 1) openLink(href, e); }); // the middle button
      }
      return a;
    }
    box.textContent = '';
    const f = factions[obj.faction] || factions.independent || { id: 'independent', name: '', full: '', color: '#cfd6e4', desc: '' };
    box.style.setProperty('--tc', kind === 'node' && obj.faction === 'independent' ? '#cfd6e4' : f.color);
    if (copyLink) copyButton(copyLink, box);
    if (onClose) button('t-copy t-close', CLOSE_TITLE, ICON_CLOSE, box).addEventListener('click', () => onClose());
    let head;
    if (pinned && url) {
      head = h('div', 't-name', null, box);
      link('t-name-link', obj.name, url, head);
    } else {
      head = h('div', 't-name', obj.name, box);
    }
    if (kind === 'node' && obj.ru && obj.ru.toLowerCase() !== obj.name.toLowerCase()) h('span', 't-ru', obj.ru, head);
    const meta = h('div', 't-meta', null, box);
    if (kind === 'node') {
      h('span', 't-tag t-fac', f.id === 'independent' ? 'Независимая' : f.name, meta);
      // a capital is «столица», with its type unless it is a populated one: «столица (местоположение неизвестно)»,
      // «столица · гештальт»
      let ty = TYPE_RU[obj.type] || obj.type;
      if (obj.capital) ty = obj.type === 'populated' ? TYPE_RU.capital : obj.type === 'unknown' ? `${TYPE_RU.capital} (${ty})` : `${TYPE_RU.capital} · ${ty}`;
      if (MULT_RU[obj.mult]) ty += ' · ' + MULT_RU[obj.mult];
      h('span', 't-tag', ty, meta);
      if (obj.dyson) h('span', 't-tag', TYPE_RU.dyson, meta);
    } else {
      h('span', 't-tag t-fac', 'Территория', meta);
      if (f.id !== 'independent' && f.name !== obj.name) h('span', 't-tag', f.name, meta);
    }
    let desc = obj.desc;
    if (kind === 'terr') desc = f.desc;
    if (!desc && kind === 'node') {
      desc = obj.faction === 'independent' ? 'Независимая система вне территорий крупных фракций.'
        : `Система: ${f.full}.`;
    }
    if (desc) h('p', 't-desc', desc, box);
    // the system's populated worlds; on a pinned card those with an article are links
    if (kind === 'node' && obj.worlds && obj.worlds.length) {
      const p = h('p', 't-worlds', null, box);
      h('span', 't-worlds-h', 'Заселённые миры: ', p);
      obj.worlds.forEach((w, i) => {
        if (i) p.append(' • ');
        const u = wikiUrl(w.wiki, wikiBase);
        if (u) {
          const a = link(null, w.name, u, p);
          a.title = wikiTitle(w.wiki);
          if (!pinned) a.tabIndex = -1;
        } else {
          h('span', null, w.name, p);
        }
      });
    }
    if (extra) box.appendChild(extra);
    const foot = h('div', 't-foot', null, box);
    // the wiki link is on a hover card too; it becomes clickable once the card is pinned
    if (url) {
      const a = link('t-wiki', 'Открыть на вики ↗', url, foot);
      if (!pinned) a.tabIndex = -1;
      h('div', 't-src', wikiTitle(obj.wiki), foot);
    } else {
      h('div', null, 'Отдельной статьи в вики пока нет', foot);
    }
  }

  window.MapCard = { render, wikiUrl, TYPE_RU, MULT_RU };
})();
