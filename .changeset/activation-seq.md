---
'@hollware/core': minor
'@hollware/server': minor
'hollware': minor
---

`get_changeset` gives `base`: what the site publishes as the ChangeSet was read, as `{ releaseId: null, activationSeq }`. `activationSeq` counts the changes to what the site publishes (a publish, an unpublish, a move and its redirect, an asset, a published entry that joins another translation) and only rises; drafts and ChangeSets never move it. An approval of a ChangeSet will name it, and be void once it moves. `hollware changeset get` prints it.
