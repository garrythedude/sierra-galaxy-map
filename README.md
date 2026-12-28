# SierraBay12 Interactive Galactic Map

**Link:** https://garrythedude.github.io/sierra-galaxy-map/

An interactive galactic map of the SierraBay12 setting: factions, star systems, gateways and populated worlds, with links to the wiki.

## Propose a map change

Open the [editor](https://garrythedude.github.io/sierra-galaxy-map/?edit), edit the map, fill in the changelog and select **Отправить**. Check the preview and submit the Issue from your own GitHub account. If the editor asks you to copy the text, replace the template with the entire submission. Add any notes or screenshots outside the editor block. Your draft stays in the browser. **Экспорт** saves a local copy.

When the [submission bot](.github/MAP-BOT.md) is enabled, it posts a pull request link or validation feedback in the Issue. While it is disabled, **Отправить** is inactive and a draft can only be saved to a file. Each author can have one open submission PR. Use **Продолжить правки** with the Issue or PR number or URL to load it. **Обновить заявку** prepares replacement text for the original Issue. Edit the Issue description to apply it. Closing the Issue withdraws an open proposal.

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

The page loads nothing from outside these files. The game has to:

1. Send the four files with `send_rsc` under exactly these names. A BYOND 516 window does not serve names with folders.
2. Replace `"%STARMAP_CTX%"` in the text of `starmap.html`, quotes included, with the character's JSON: `{"ref": "[0x…]", "available": {"sol": ["Earth", "Mars"]}, "current": "Earth"}`. `ref` is the `src` of the messages, and the keys of `available` are system ids from `data/systems.json`. Escape `<` as `\u003c`, so that no text can close the script.
3. Open the page with `browse()`. SierraBay12's `show_browser` wraps it in a second `<html>`, which switches the window to quirks mode. The size is in physical pixels, and the page needs about 1000×700 CSS pixels.
4. Answer two messages, which arrive in `Topic` with `src` set to `ref`:
   - `set_homeworld=<homeworld>`: apply it only if the character may have that homeworld. If not, open the page again, so that it shows the character as it is. The page also sends the homeworld it has marked already: there is nothing to apply if the character has it.
   - `open_wiki=<address>`: open it only if it starts with `https://sierra.celadon.pro/`.

A player can send any value, so the game must make both checks. The page marks a chosen homeworld at once, so after a choice the window does not need to be opened again. It does not hear of changes made elsewhere in the character setup.

The game's side is `mods/starmap_background` in SierraBay12: `code/starmap.dm` opens the page and answers the messages, `homeworlds.json` lists the homeworlds by system id, and the package goes to `map/` as it is. In short:

```dm
// open_starmap_window(user), after send_rsc() of the four files
var/context = json_encode(list("ref" = "\ref[src]", "available" = get_available_systems(), "current" = pref.cultural_info[TAG_HOMEWORLD]))
context = replacetext(context, "<", "\\u003c")
to_target(user, browse(replacetext(page, "\"%STARMAP_CTX%\"", context), "window=starmap;size=1280x900;border=0"))

// OnTopic(href, href_list, user)
if(href_list["set_homeworld"])
	var/home_name = href_list["set_homeworld"]
	if(!(home_name in get_available_homeworlds()))
		open_starmap_window(user)
		return TOPIC_HANDLED
	if(home_name == pref.cultural_info[TAG_HOMEWORLD])
		return TOPIC_HANDLED
	apply_homeworld(user, home_name)
	return TOPIC_REFRESH
if(href_list["open_wiki"])
	if(findtext(href_list["open_wiki"], "https://sierra.celadon.pro/") == 1)
		send_link(user, href_list["open_wiki"])
	return TOPIC_HANDLED
```

## Local checks

Run `node --test tests/*.test.js`, `node tools/check.js --wiki` and `node tools/build.js` with Node.js 22 or later. `--wiki` fails on every broken wiki link. Add `--base main` to fail only on links that differ from `main`, as the pull request check does. The build writes the site to `dist/` and the [game package](#game-package) to `dist/game/`. Set `MAP_BOT_ENABLED=true` to build an editor that accepts submissions. The tests use local GitHub fixtures. Only the optional wiki check contacts the wiki.

`node tools/preview.js` draws `dist/preview.jpg`, the picture that chats show for a link to the site. It runs the map in headless Edge, Chrome or Chromium. Set `BROWSER_BIN` to use another browser. Run it after the build, which clears `dist/`. The site's workflow draws a new picture only when something it shows has changed: systems, gateways, borders, names, colors, the map's code or the shares of the languages in the strip along the bottom. Otherwise it reuses the last one.

## Licenses

- Code — [GNU AGPL v3](LICENSE), as in SierraBay12.
- Data and texts (`data/`) — [CC BY-SA 3.0](LICENSE-DATA.md), as the assets of Baystation12 and SierraBay12.

The lore and the original map are by the authors of [Baystation12](https://github.com/Baystation12/Baystation12) and [SierraBay12](https://github.com/SierraBay/SierraBay12).

Author: https://github.com/garrythedude
