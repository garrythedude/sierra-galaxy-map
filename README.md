# SierraBay12 Interactive Galactic Map

**Link:** https://garrythedude.github.io/sierra-galaxy-map/

An interactive galactic map of the SierraBay12 setting: factions, star systems, gateways and populated worlds, with links to the wiki.

## Propose a map change

Open the [editor](https://garrythedude.github.io/sierra-galaxy-map/?edit), edit the map, fill in the changelog and select **Отправить**. Check the preview and submit the Issue from your own GitHub account. If the editor asks you to copy the text, replace the template with the entire submission. Add any notes or screenshots outside the editor block. Your draft stays in the browser. **Экспорт** saves a local copy.

When the [submission bot](.github/MAP-BOT.md) is enabled, it posts a pull request link or validation feedback in the Issue. While it is disabled, **Отправить** is inactive and a draft can only be saved to a file. Each author can have one open submission PR. Use **Продолжить правки** with the Issue or PR number or URL to load it. **Обновить заявку** prepares replacement text for the original Issue. Edit the Issue description to apply it. Closing the Issue withdraws an open proposal.

## Local checks

Run `node --test tests/*.test.js`, `node tools/check.js --wiki` and `node tools/build.js` with Node.js 22 or later. `--wiki` fails on every broken wiki link. Add `--base main` to fail only on links that differ from `main`, as the pull request check does. The build writes the site to `dist/`. Set `MAP_BOT_ENABLED=true` to build an editor that accepts submissions. The tests use local GitHub fixtures. Only the optional wiki check contacts the wiki.

## Licenses

- Code — [GNU AGPL v3](LICENSE), as in SierraBay12.
- Data and texts (`data/`) — [CC BY-SA 3.0](LICENSE-DATA.md), as the assets of Baystation12 and SierraBay12.

The lore and the original map are by the authors of [Baystation12](https://github.com/Baystation12/Baystation12) and [SierraBay12](https://github.com/SierraBay/SierraBay12).

Author: https://github.com/garrythedude
