---
'@hollware/core': minor
'@hollware/server': minor
'hollware': minor
---

`request_review` takes a `changeset`, instead of `id` and `version`: it asks for the review of the ChangeSet at its generation, after its contracts pass. `approve_review` on it answers `approved` and publishes nothing: the approval records the generation, its hash and the activation of what the site publishes, and answers `conflict` when the ChangeSet changed since it was asked. `request_changes` and `reject_review` decide it too, each decision numbered, and abandoning the ChangeSet cancels its pending review. `get_changeset` gives the pending `review` and the `approval`, valid until the ChangeSet or what the site publishes changes, then void with `changed` or `production_moved`. `hollware changeset get` prints the approval.
