# CI and releases

Rules for `.github/` and `.changeset/`. Convention tests enforce them (`tests/conventions/workflow-pinning.test.ts`, `workflow-permissions.test.ts`, `workflow-forbidden.test.ts`, `release-workflow.test.ts`, `setup-vp-version.test.ts`, `pre-push.test.ts`), `tests/ci/` runs the scripts, and zizmor audits the rest in `security.yml`.

## Local checks

CI runs no check. `vp run check:local` runs on the maintainer's machine, from the pre-push hook (`scripts/pre-push.ts`), and once it passes the hook signs an attestation of the tree with `~/.ssh/id_ed25519` (namespace `hollware-local-checks`), keeps it as a git note under the notes ref local-checks and pushes it. `.github/scripts/verify-local-checks.sh` takes a tree only with a note, on any commit, signed by a key of `.github/allowed_signers`, that names the tree and every command of `check:local`. `ci.yml` runs it on each pull request and push to `main`, `release.yml` before it packs, `deploy.yml` before it deploys.

- Before it signs or sends a note, the hook needs the Codex review of the tip of each ref pushed, `release` too (`scripts/review.ts`, `vp run review`), to pass: against the base of the branch's one open pull request of this repository, else origin/main; `main` and `release` against their remote tip, `HOLLWARE_REVIEW_BASE` over all; a `critical` or `high` finding or a question blocks until fixed or `HOLLWARE_REVIEW_WAIVE="<reason>"`. A local gate of the one maintainer: nothing of it goes into the note, and CI knows nothing of it.
- A squash merge gives `main` the tree of the pull request only when the pull request was up to date with `main`. Merge only up-to-date pull requests; otherwise check out `main` and run `node scripts/pre-push.ts --attest origin`.
- A commit made elsewhere (the Version Packages pull request, a contributor's pull request) gets its attestation the same way: check it out, run `node scripts/pre-push.ts --attest origin`, then run the failed job again.
- zizmor stays in `security.yml`: it is no npm package, and running it here would need a global install. The weekly audit of the whole lockfile stays too: advisories appear without a push. `check:local` audits the whole lockfile, dev dependencies, private apps and examples included, and fails on a moderate advisory; `promotion-check` audits the published packages.

## Workflows

- Pin every action by its 40-character commit SHA followed by `# vX.Y.Z`, subpath actions included (`changesets/action/pack`). Resolve a tag with `gh api repos/<owner>/<repo>/commits/<tag> --jq .sha`: it returns the commit, never an annotated tag object.
- Start every workflow with `permissions: {}` and grant each job the minimum. `id-token: write` belongs to the `publish` job of `release.yml` and to the Scorecard job of `security.yml`, nowhere else.
- Every checkout sets `persist-credentials: false`. `gh` gets `GH_TOKEN: ${{ github.token }}`. Nothing pushes with git credentials.
- No npm tokens, no `npx`, no `dlx`. The only publish command is `npm publish` with `--provenance`, in the `publish` job of `release.yml`, over OIDC trusted publishing.
- Node comes from `.node-version` (`24.21.0` where nothing is checked out), pnpm from `packageManager`, Vite+ from `setup-vp` at the `vite-plus` catalog version.
- Untrusted values (refs, commit messages, inputs) reach shell code through `env:`, never through `${{ }}` inside `run:`. Non-trivial shell lives in `.github/scripts/`. `publish` checks out nothing, so its shell is inline, and `tests/ci/verify-and-publish.test.ts` runs that very text from `release.yml`.

## Release flow

`main` is for development and `release` is what ships. `release` only moves by fast-forward to a commit that is on `main`.

1. A push to `main` runs `release.yml` in version mode: `select-mode`, then `version` runs `pnpm run version-packages` and opens the "Version Packages" pull request. `GITHUB_TOKEN` makes it, so CI does not run on it: check it out, run `node scripts/pre-push.ts --attest origin`, then close and reopen it to run CI. Keep its title, because the changeset check skips the Version Packages commit. Its text, written by the action, says that merging publishes. It does not.
2. Merge it, up to date with `main`, and wait for CI on `main`. Then promote the merge commit (`<commit>`, the Version Packages merge on `main`), checking its ancestry first: `git fetch origin && git merge-base --is-ancestor <commit> origin/main && git push origin <commit>:refs/heads/release`. A push to `release` cannot be undone (see below).
3. A push to `release` runs, in order, `promotion-check` (`.github/scripts/promotion-check.sh`: the commit is on `main`, the push is a fast-forward and `.changeset/` holds no changeset; only a manual run, which has no previous tip, skips the fast-forward check; then the attestation of its tree), `pack` (builds, then writes the tarballs and `publish-plan.json`, which holds the sha256 of each; it does nothing when every version is on npm) and `publish`.
4. `publish` (environment `npm`, no checkout, no repository code) runs at once: the push to `release` is the only human gate. It verifies the plan and every tarball, then runs `npm publish --provenance` for each package, dependencies first, and skips a version that is already on npm. After a failure, run the job again: it publishes what is left. Runs of `release` go one at a time. Never push to `release` unless the maintainer asked for that release: it publishes to npm.
5. `finalize` waits until every version is live with its provenance attestation, then creates the tags `<name>@<version>` and the GitHub Releases. If it fails, run `release.yml` on `release` with `finalize_only`. Without `release_sha`, that run takes the latest "Version Packages" commit of the history. It stops, naming the commit to give in `release_sha`, when a later commit changed the versions under another title.

## Also

- `.github/scripts/changeset-check.sh` is the changeset gate of `check:local`. `release` only takes commits whose changesets are consumed. `finalize-release.sh` is idempotent: it tags and releases the `packages/*` whose version the release commit bumped. A published package lives in `packages/` and is listed in `fixed` in `.changeset/config.json`.
- `deploy.yml` runs once the variable `DEPLOY_ENABLED` is `true`, which waits for the environment `deploy` to hold `CLOUDFLARE_API_TOKEN`. A failed probe leaves the previous versions to `wrangler rollback` to.
- `.github/zap/rules.tsv` tunes the ZAP scan of staging, one `<id>\t<WARN|FAIL|IGNORE>\t<reason>` per line: an unlisted rule warns, only FAIL fails the job, and IGNORE needs a reason.
- `security.yml` keeps Scorecard's rules: no top-level `env` or `defaults`, no OIDC token in another job, only approved actions in its job.
- The workflows assume these settings, and the weekly `Repository settings` job (`scripts/repo-settings.ts`) checks GitHub's against `.github/settings.json`. GitHub: the environment `npm` (only `release` may deploy to it, with no reviewer), a ruleset on `release` (no deletion, no force push), Actions allowed to create pull requests, and a tag ruleset that keeps `*@*` and `@*/*@*` tags from being updated or deleted. Anyone with write access can create such a tag, so never create one by hand: `finalize` does. npm: each package trusts `release.yml` of `hollware/hollware` with the environment `npm` and allows direct publishing.
- A wrong commit on `release` publishes nothing, because `promotion-check` fails. But nobody can force-push the branch back, not even an admin, so the next promotion is rejected. To recover, an admin disables the `release` ruleset's non-fast-forward rule, moves the branch back with `git push --force-with-lease origin <last released commit>:refs/heads/release`, and restores the rule.
- A new published package needs three things on npm before its first release: a placeholder version that reserves the name, `npm trust github <name> --file release.yml --repository hollware/hollware --environment npm --allow-publish`, and the setting "Require two-factor authentication and disallow tokens". `npm trust` and `npm access` ask for 2FA only when stdin and stdout are a terminal, so run them directly, never through a pipe or `$(…)`. Put flags after `trust <subcommand>`, never between `npm` and `trust`: npm 11 reads a subcommand's flags by position.

## Bumping an action

1. Pick the release and read its notes.
2. Resolve its SHA with the command above and read `action.yml` at that SHA.
3. Replace the SHA and the `# vX.Y.Z` comment everywhere: `grep -rn <old sha> .github`.
4. Run `zizmor .github/workflows` and `vp check`.
5. Never use a tag or a branch, and never copy a SHA from a third-party list.
