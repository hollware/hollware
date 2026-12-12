# Acceptance

Each stage's suite runs on the built Workers: the playground and the example site in process (`tests/acceptance/v0.1/support/harness.ts`), and a project under `wrangler dev` (`tests/acceptance/v0.1/support/project.ts`). A test is named after the criterion it proves.

## Guarantees of 2.0

The ChangeSets of phase 1 run on a site in D1 and on one moved to its SiteStore (`tests/acceptance/v2.0/support/suite.ts`), from an agent over MCP and a person with a passkey over `/v1/ops`.

- AC-2.0-1: an agent changes five entries and a redirect in a ChangeSet, and every read of the site, over RPC and its pages, stays as it was.
- AC-2.0-2: no agent approves, activates or rolls back, even with the owner's own token and every scope.
- AC-2.0-3: a contract that fails now blocks the activation of an approved ChangeSet, which writes nothing.
- AC-2.0-4: a change to the ChangeSet, or anything the site publishes after the approval, voids it, and the activation answers void.
- AC-2.0-5: a scheduled activation does not run once the site published something before its time, and the audit says why.
- AC-2.0-6: of twenty activations at once one puts the whole ChangeSet live in one release, and other approvals go void.
- AC-2.0-7: a rollback brings every read back to the release, publishes after it included, but `BOOKKEEPING` of `tests/acceptance/v2.0/support/site.ts`, and the history lists both.
- AC-2.0-8: a preview link opens once and shows every page the ChangeSet changes to that browser only (`tests/acceptance/v2.0/preview.test.ts`).
