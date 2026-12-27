/* Galactic map of SierraBay12 — ?game on the site: a made-up character for the game mode (js/game.js), and a stand-in for
   the game that shows the messages it would get. Not a part of the game's own package. */
(() => {
  'use strict';

  // the game's own list of homeworlds, all of them at once: no species has both the human and the Resomi ones
  window.STARMAP_CTX = {
    ref: '[0xdemo]',
    available: {
      sol: ['Earth', 'Mars', 'Luna', 'Venus', 'Ceres', 'Kuiper, Belt', 'Kuiper, Interdust', 'Pluto'],
      'a-centauri': ['Quig'],
      helios: ['Eos'],
      't-ceti': ['Ceti Epsilon'],
      galilei: ['Gaia'],
      nyx: ['Brinkburn', 'Kaldark', 'Roanok', 'Yuklit', 'Casser'],
      yuklid: ['Yuklid V'],
      lordania: ['Lordania', 'Kingston'],
      gessshire: ['Lorriman'],
      gavil: ['Tersten'],
      lucinaer: ['Cinu'],
      mirania: ['Mirania'],
      copernicus: ['Brahe', 'Iolaus'],
      'g-cephei': ['Tadmor'],
      'u-andromedae': ['Saffar'],
      gilgamesh: ['Novaya Zemlya', 'Terra'],
      sestris: ['Amelia'],
      bratis: ['Amelia'],
      altair: ['Qabil'],
      ursa: ['Magnitka'],
      denebola: ['Valy'],
      tyannani: ['Penglai'],
      visser: ['Providence'],
      klaudof: ['Avalon'],
      kernel: ['Root'],
      aneech: ['Birdcage (Colchis Habitat)', 'Eremus', 'Asranda', "Zer'een (Saveel)"],
    },
    current: 'Earth',
  };

  // the last messages, the newest on top, between the menu and the zoom buttons; the map takes clicks through it
  const SHOWN = 3;
  const box = document.createElement('div'), list = document.createElement('ol');
  box.style.cssText = 'position:fixed;left:calc(var(--side) + 12px);right:62px;bottom:12px;z-index:4;padding:5px 10px;pointer-events:none;'
    + 'font:11px/1.4 var(--mono);color:var(--muted);background:var(--panel);border:1px dashed var(--line);border-radius:4px';
  list.style.cssText = 'margin:0;padding:0;list-style:none;color:var(--text);overflow-wrap:anywhere';
  const head = document.createElement('div');
  head.textContent = 'Демо игрового режима. Сообщений игре пока нет';
  box.append(head, list);
  document.getElementById('app').appendChild(box); // under the cards
  let n = 0;
  window.BYOND = {
    topic(message) {
      head.textContent = 'Демо игрового режима. Последние сообщения игре, BYOND.topic(…):';
      const li = document.createElement('li');
      li.textContent = `${++n}. ${JSON.stringify(message)}`;
      list.prepend(li);
      while (list.children.length > SHOWN) list.lastChild.remove();
    },
  };
})();
