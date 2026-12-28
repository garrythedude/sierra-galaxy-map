# SierraBay12 Interactive Galactic Map

**Link:** https://garrythedude.github.io/sierra-galaxy-map/

An interactive galactic map of the SierraBay12 setting: factions, star systems, gateways and populated worlds, with links to the wiki.

## Propose a map change

Open the [editor](https://garrythedude.github.io/sierra-galaxy-map/?edit), edit the map, fill in the changelog and select **Отправить**. Check the preview and submit the Issue from your own GitHub account. If the editor asks you to copy the text, replace the template with the entire submission. Add any notes or screenshots outside the editor block. Your draft stays in the browser. **Экспорт** saves a local copy.

When the [submission bot](.github/MAP-BOT.md) is enabled, it posts a pull request link or validation feedback in the Issue. While it is disabled, **Отправить** is inactive and a draft can only be saved to a file. Each author can have one open submission PR. To revise a submission, change the same draft and select **Отправить** again: the editor finds the open Issue it was sent as. From another browser, follow the link in the bot's reply or use **Продолжить правки** with the Issue or PR number or URL. **Обновить заявку** prepares replacement text for the original Issue. Edit the Issue description to apply it. Closing the Issue withdraws an open proposal.

## Review a version

These links show map data from another branch or commit of this repository. The page always says that it is a preview, not the published map. The editor is off in both modes.

- `?ref=<branch or commit>` shows the map with the data of that version.
- `?diff=<base>&ref=<head>` shows version `ref` and highlights what differs from `diff`: added objects in green, removed in red and changed in yellow. A panel lists every change. Without `ref`, it compares `main` with the base.

GitHub caches raw files for 5 minutes, so a branch can lag behind for a few minutes. Commits given by SHA do not change. A version that does not pass the current map checks is refused.

## Game package

The build also writes `dist/game/`, the same map for a window in SierraBay12's character setup. Pulsing rings mark the systems of the homeworlds the character may have, and their cards pick one. Open the site with [`?game`](https://garrythedude.github.io/sierra-galaxy-map/?game) to try it with a made-up character: a log at the bottom shows the messages the game would get.

- `starmap.html` is the page. A comment at its top names the build and the commit.
- `starmap.css`, `starmap_core.js` and `starmap_shell.js` are the code.
- `starmap_data.js` is the map data, one object per line. Between `window.MAP_DATA = ` and the last `;` it is plain JSON.

The page loads nothing from outside these files.

SierraBay12's character setup is a TGUI window ([PR 5250](https://github.com/SierraBay/SierraBay12/pull/5250)). It shows the page in an `<iframe>`:

1. `mods/starmap_background` sends the five files under exactly these names when the player opens the map, and waits until they have arrived. A BYOND 516 window does not serve names with folders. The files are used as they are.
2. The page says `{starmap: {ready: true}}` with `postMessage`. The window answers with the character, and again after every change: `{starmap: {available: {"sol": ["Earth", "Mars"]}, current: "Earth"}}`. The keys of `available` are system ids from `data/systems.json`.
3. The page sends `{starmap: {set_homeworld: "<homeworld>"}}` and `{starmap: {open_wiki: "<address>"}}`. The window passes both to the game.

A player can send any value, so the game must check both: that the character may have the homeworld, and that the address starts with `https://sierra.celadon.pro/`. The page marks a chosen homeworld at once. The window answers a refused choice with the character as it is, and the mark goes back.

The frame needs about 1000×700 CSS pixels. Removing it stops the map and frees its memory.

The page also works in a window of its own, without TGUI: replace `"%STARMAP_CTX%"` in the text of `starmap.html`, quotes included, with the character's JSON, which then also has `ref`, the `src` of the messages. Escape `<` as `\u003c`. Open the page with `browse()`. The messages then arrive in `Topic` as `set_homeworld` and `open_wiki`.

After map changes are merged, a bot opens a pull request with the new `starmap_data.js` in SierraBay12. See [Mirror of the map](.github/MAP-MIRROR.md).

## Local checks

Run `node --test tests/*.test.js`, `node tools/check.js --wiki` and `node tools/build.js` with Node.js 22 or later. `--wiki` fails on every broken wiki link. Add `--base main` to fail only on links that differ from `main`, as the pull request check does. The build writes the site to `dist/` and the [game package](#game-package) to `dist/game/`. Set `MAP_BOT_ENABLED=true` to build an editor that accepts submissions. The tests use local GitHub fixtures. Only the optional wiki check contacts the wiki.

`node tools/preview.js` draws `dist/preview.jpg`, the picture that chats show for a link to the site. It runs the map in headless Edge, Chrome or Chromium. Set `BROWSER_BIN` to use another browser. Run it after the build, which clears `dist/`. The site's workflow draws a new picture only when something it shows has changed: systems, gateways, borders, names, colors, the map's code or the shares of the languages in the strip along the bottom. Otherwise it reuses the last one.

## Licenses

- Code: [GNU AGPL v3](LICENSE), as in SierraBay12.
- Data and texts (`data/`): [CC BY-SA 3.0](LICENSE-DATA.md), as the assets of Baystation12 and SierraBay12.

The lore and the original map are by the authors of [Baystation12](https://github.com/Baystation12/Baystation12) and [SierraBay12](https://github.com/SierraBay/SierraBay12).

Author: https://github.com/garrythedude
