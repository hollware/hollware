# CI scripts

The tests of the workflows' shell scripts, one line per file of `tests/ci/`.

- `tests/ci/changeset-check.test.ts`: the changeset gate checks pull requests, pushes and local runs, skipping only a branch creation, the Version Packages pull request of github-actions[bot] and commit; fails if the old tip is no ancestor.
- `tests/ci/verify-local-checks.test.ts`: a tree passes only with a note on any commit signed by `.github/allowed_signers`, naming it and every check.
- `tests/ci/promotion-check.test.ts`: the promotion gate refuses a commit not on `main`, a push that is no fast-forward or has no old tip (but a manual run), a pending changeset.
- `tests/ci/verify-and-publish.test.ts`: `publish` verifies the plan and each tarball first, skips versions npm has, uses `--provenance`, refuses an answer for another version.
- `tests/ci/finalize-release.test.ts`: `finalize-release.sh` waits for each version on npm with provenance, then tags and releases only the public packages the commit bumped, with the right Latest, prerelease and notes; fails on a later bump under an unknown title.
