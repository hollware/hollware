---
'@hollware/server': patch
---

A change of the definition, such as `update_site`, no longer deletes a content version, brings a deleted one back or moves where its pages go: it answers `invalid`, as it moves no redirect. `delete_content_version` deletes it, and a rollback of its release brings it back. Deleting a version sends each path to where the page it served last goes, also when a page that left that path had a redirect there.
