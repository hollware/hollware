---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/admin': minor
---

`delete_content_version` deletes a version that `stable` does not name, never the last one: its entries stay stored but leave every read and search, which answers `unknown_content_version` for its key, and each path it published redirects (301), with the redirects of other versions that led to its pages: with `redirectTo` a key, to the page of that version with the same pageKey or at the same path, and with a path, to the page there. A page left with nowhere to go answers `invalid`, naming it, and nothing changes; the other aliases that named it go. With `changeset` the deletion waits in that ChangeSet, `get_changeset` lists it, and its activation writes the redirects in its batch; a rollback brings the version and its paths back. A deleted version keeps `redirectTo` in its definition. `restore_content_version` brings the entries and redirects of one version back to a release and touches no other, for a person of the admin only; an archived version answers `archived` and a deleted one is refused. The admin's versions page deletes and restores a version.
