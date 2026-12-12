---
'@hollware/core': minor
'@hollware/server': minor
---

Production keeps a journal: every change to what a site publishes, an entry's published revision, path, place or translation group and every redirect, is written to `production_changes` with its before, its after and the activation it raises, in the same trigger that raises it; drafts and ChangeSets write nothing. A site's `releases` and its pointer, `sites.release_id`, are there for the activation of a ChangeSet to write, and both tables are append-only. The base that `get_changeset` gives, and that an approval keeps, names the release the site publishes (`releaseId`, null before its first activation). A ChangeSet can be `activated`. A person is kept while a review of a ChangeSet still names them, as it is in any other site or the old D1 copy of a moved one. D1 migration 0056 and the site store's tenth version.
