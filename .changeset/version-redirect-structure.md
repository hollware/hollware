---
'@hollware/server': patch
---

A change of the definition, such as `update_site`, leaves a deleted content version as it is: it no longer deletes a version, brings a deleted one back, removes it, renames it or moves where its pages go, which renaming the version it redirects to would do. It answers `invalid`, as it moves no redirect. `delete_content_version` deletes a version, and a rollback of the release that deleted it brings it back. Deleting a version sends each path to where the page it served last goes, also when a page that left that path had a redirect there.
