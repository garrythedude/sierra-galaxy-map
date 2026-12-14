# SierraBay12 Interactive Galactic Map

**Link:** https://garrythedude.github.io/sierra-galaxy-map/

An interactive galactic map of the SierraBay12 setting: factions, star systems, gateways and populated worlds, with links to the wiki.

## Layout

- `data/` — the map's data: `systems.json`, `territories.json`, `gateways.json`, `factions.json`, and `schema.json` (fields, character limits, geometry constants). The files are written in a stable form, one block of lines per object, so a diff of a change reads object by object and field by field.
- `js/geometry.js` — geometry and frontiers (the double lines between neighbouring territories); `js/data.js` — loading, checking and assembling the data for the map. Both the site and the tools use them.
- `js/gl-core.js` — the WebGL map core; `js/site-shell.js` — the page around it; `css/map.css` — styles.
- `tools/check.js` — checks the data; `tools/build.js` — builds the site into `dist/`.

## Local use

Requires Node.js 18+.

```sh
node tools/check.js          # check the data (--wiki: also check the wiki links, --fix: rewrite the files in their stable form)
node tools/build.js          # build dist/: index.html with the styles, scripts and data inlined
```

The `index.html` at the repository root loads `data/*.json` itself and can be opened through any local HTTP server (for example `python -m http.server`). It does not work from `file://`: browsers do not let a page read local files.

GitHub Actions (`.github/workflows/pages.yml`) publishes the site on every push to `main`: it checks the data first, then builds. A build with errors in the data is not published.

## Licenses

- Code — [GNU AGPL v3](LICENSE), as in SierraBay12.
- Data and texts (`data/`) — [CC BY-SA 3.0](LICENSE-DATA.md), as the assets of Baystation12 and SierraBay12.

The lore and the original map are by the authors of [Baystation12](https://github.com/Baystation12/Baystation12) and [SierraBay12](https://github.com/SierraBay/SierraBay12).

Author: https://github.com/garrythedude
