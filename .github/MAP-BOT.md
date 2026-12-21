# Map submission bot

The editor opens an Issue on behalf of the contributor. It never needs a GitHub access token. The publisher uses **garrythebot** (GitHub user ID `230455233`). The reviewer is **garrythedude** (ID `36139218`), listed in [CODEOWNERS](CODEOWNERS).

## Deployment

1. Install the workflows on `main` and keep auto-merge off. Make sure Issues, Actions and squash merges are available. Confirm that the machine account has two-factor authentication and write access to this repository.
2. Store the machine account token as the Actions secret `MAP_BOT_TOKEN`. Use a short-lived credential with the least permissions that allow pushing branches, handling issues and PRs, and dismissing stale reviews. For a collaborator on a public personal repository, the classic `public_repo` scope is a candidate to test. It covers other writable public repositories too. Keep this account dedicated and rotate the token. Never put it in a draft, Issue, workflow file, log or browser.
3. Exercise an ordinary PR after installation so both check names are registered. Require a PR into `main` and the checks **Map data** and **Map submission** from GitHub Actions. Require up-to-date branches. Enforce the rules for administrators, with no bypass for the machine account. Block force pushes and deletion. Keep the global required approval count at zero so the owner can merge their own checked PR. The **Map submission** status enforces the owner's approval for bot PRs on the exact head commit, including changelog-only commits.
4. Set the repository Actions variable `MAP_BOT_ENABLED` to `true` for controlled live tests. The publisher checks the token's numeric identity before writing. To pause publication, remove this variable and keep auto-merge disabled.
5. Complete the live checks below. Only then consider enabling repository auto-merge and setting `MAP_AUTO_MERGE=true`. The bot requests squash auto-merge for the expected head SHA. If the race test fails or remains inconclusive, leave auto-merge off.

## What runs

- [Map data](workflows/map-data.yml) runs on pull requests with read-only permissions. Forks get the data and wiki checks. Same-repository changes also run tests and build the site.
- [Process map submissions](workflows/map-bot.yml) marks a linked revision pending on Issue edits, validates with read-only access and then independently rechecks GitHub state before publication. Only the publisher receives the machine credential. Changes to `main` trigger reconciliation of open submissions.
- [Map PR closed](workflows/map-closed.yml) signals closure without checking out code or receiving write permissions. After the run completes, the publisher looks up the bot PR for the source branch and checks its state, author, head SHA and commit metadata before closing the Issue. Rejected and withdrawn edit branches are removed after the expected head is checked.
- [Verify map submission](workflows/map-status.yml) runs after **Check map data** and on bot PR reviews. It reads the current Issue, PR, branch, owner review and Git tree. Publishing and verification jobs share a queue. The job token writes commit statuses. A successful workflow run can still leave the **Map submission** status pending while the owner's approval is missing.

Both `workflow_run` handlers use trusted code from `main`. They take no artifacts, caches, commands or scripts from the triggering PR. Keep GitHub's default [public repository event policy](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target) in place. The handlers start receiving events once their workflow files are on the default branch.

The editor block carries a full base SHA, an optional PR head SHA, a changelog and schema-checked map operations. Only the four JSON data files can change. Each new tree is checked against the entire base tree before updating a ref. The editor keeps the base files for old drafts. The map has a limit of 64 territories and 4,096 expanded border vertices. Changelogs allow 80 characters for the author, 200 for the title and up to 200 lines of 1,000 characters, subject to GitHub's Issue and PR body limits.

## Live acceptance checks

- Confirm direct pushes and failing checks block the owner. Confirm an ordinary owner PR can merge after checks without a second reviewer. Verify fork PRs cannot obtain the machine credential.
- Submit two Issues from one contributor at nearly the same time. Expect one PR and one link to it. Replay each event. Verify the commit attribution and the changed file list.
- Edit the Issue as its author and as the owner. Check an unauthorized edit, a missing or duplicated block, an attachment, malformed data and a disallowed field. Check that the last valid commit remains and an old workflow rerun cannot make a broken revision pass.
- Approve the PR. Change only the changelog and verify a new commit requires another approval. Push independent changes through another PR, then conflicting changes. Resolve conflicts in the editor and verify the resulting map.
- Test withdrawal, rejection and squash merge separately. Verify Issue state, branch cleanup and release of the author slot.
- Race an invalid Issue edit against approval and merging. Issue edits and GitHub merge checks are separate operations. A webhook can arrive after GitHub has already decided to merge. The workflow rechecks live state but cannot make these operations atomic.

If a run was interrupted, first inspect the latest Issue and branch. Rerun the latest event or save the corrected Issue again. The bot uses the submission digest and branch tip to recover a published commit without creating a duplicate PR.
