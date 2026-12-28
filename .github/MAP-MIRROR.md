# Mirror of the map to SierraBay12

After a pull request with map changes is merged here, [Mirror the map](workflows/map-mirror.yml) opens a pull request `[MIRROR] …` in SierraBay12. It changes one file, `mods/starmap_background/map/starmap_data.js`. The game reads it as it is, so nothing has to be rebuilt by hand there.

Only the map data goes automatically. The code of the map (`starmap.html`, `starmap.css`, `starmap_core.js`, `starmap_shell.js`) is updated by hand with the whole [game package](../README.md#game-package).

## How it goes

1. One map pull request makes one mirror, with its own changelog. Mirrors go in the order the changes were merged here.
2. One mirror is open at a time. The others wait: they all change the same file. The hourly run opens the next one when the last is merged.
3. The mirror brings the map the game has plus this change. A change that was left out does not slip in with a later one.
4. The description starts with `# Оригинальный PR: garrythedude/sierra-galaxy-map#N`, links to the changes on the map and carries one 🆑 block. For a submission from the editor the block comes from the submission. For any other pull request it is taken from its description, so **a pull request that changes `data/` needs a 🆑 block**.

There is no stored state. The comment at the top of the game's `starmap.html` names the commit the package was built from. The script takes the map of that commit, adds every pull request whose mirror is merged, and compares the result with the file in the game. If they differ, somebody edited the file by hand or the package is too old. Then nothing is opened: the run fails when a change waits, and only warns when none does.

## What needs a decision

The script writes a comment on the map pull request and does not go on when:

- **the mirror was closed without merging.** Label the map pull request `mirror: skip` to leave it out of the game, or run the workflow by hand with its number in `retry` to open the mirror again. To take the change off the site too, revert it here and give the original the label. The mirror of the revert is then empty and is not opened;
- **the change needs one that was left out**;
- **the 🆑 block is missing or wrong.** Edit the description, also after the merge;
- **the change deletes a system that has homeworlds** in `mods/starmap_background/homeworlds.json`. Change that file in SierraBay12 first.

A new package put into the game by hand holds everything merged before its commit, also what was left out before.

## Setting up

| Where | Name | Test | Later |
|---|---|---|---|
| Actions variable | `MAP_MIRROR_TARGET` | `garrythedude/SierraBay12:starmap-tgui6` | `SierraBay/SierraBay12:dev-sierra` |
| Actions variable | `MAP_MIRROR_FORK` | not set | `garrythebot/SierraBay12` |
| Secret of the environment `map-mirror` | `MAP_MIRROR_TOKEN` | fine-grained token of garrythedude, only for the fork: Contents and Pull requests, read and write | classic token of garrythebot with `public_repo` |

- Create the environment `map-mirror` and allow only the branch `main` to use it. Keep the token there, not among the repository secrets.
- A fine-grained token cannot open pull requests in a repository its owner has no access to, so the later one has to be classic.
- Without `MAP_MIRROR_TARGET` the workflow does nothing. Remove the variable to pause the mirror.
- The target branch must have the map package from a clean build of a commit in `main`. Merge the pull request that commit is in with a merge commit: a squash leaves it out of the history.
- The first pull request of garrythebot in SierraBay12 may need **Approve and run** from a maintainer.

To see what the next run would do, without writing anything:

```sh
MIRROR_TARGET=garrythedude/SierraBay12:starmap-tgui6 GITHUB_TOKEN=$(gh auth token) MIRROR_TOKEN=$(gh auth token) node tools/mirror.js --dry-run
```
