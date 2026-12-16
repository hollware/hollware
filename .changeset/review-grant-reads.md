---
'@hollware/core': patch
'@hollware/server': patch
---

A grant for the review of a ChangeSet is pinned to the digest of what that review read: the ChangeSet's generation and hash, the draft under each entry it shows and what the overlay shows of that entry, what the site publishes and the site's definition, and to its pending review. Every operation such a grant calls is checked against them once it has run, before anything leaves, a receipt it replays and an error it fails with included: once any of them moved, the answer is the same 403 `insufficient_scope`, with nothing of the newer state. A grant is issued only while the ChangeSet is still as its pending review asked; otherwise the admin answers `conflict` and says how to resolve the stale definition, request the review again, then issue the grant.
Such a grant reads no earlier approval of the ChangeSet: `get_changeset` answers it no `approval`, nor the `sinceApproval` and `approved` Markdown of its entries, which a person reads. Its `referrers` hold only what the site publishes: `version` 1, `hasUnpublishedChanges` false and `updatedAt` when the published revision was written, nothing of a draft. The site a grant reads its ChangeSet in is prepared under the same check: a definition that moved since the review answers that 403, never a `conflict` that names it.
