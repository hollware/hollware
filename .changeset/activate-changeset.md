---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/admin': minor
'hollware': minor
---

`activate_changeset` puts an approved ChangeSet live, whole, as a release: `{ id, generation, idempotencyKey? }`, for a person of the admin signed in with a passkey with `content:publish`. One batch checks the ChangeSet is still open at the approved generation, the site still at the activation the approval saw and the review still its last decision, then publishes every entry of it (born entries join the site, moves rewrite their descendants and leave redirects), writes a `changeset` release after a `genesis` one when the site had none, and marks the ChangeSet `activated` with its `releaseId` and `activatedAt`. It answers `activated` with the release and the entries whose newer draft of the site it replaced (`replacedDrafts`), or `not_found`, `not_open`, `not_approved`, `void`, `blocked`, `conflict` or `taken`, and writes nothing then. A retry with the same key (by default `<id>:<generation>`) answers what went live, `replayed: true`. Migration 0057 adds the table `activation_receipts`. The admin's ChangeSets page puts an approved one live, and `hollware changeset get` prints when one went live.
