---
'@hollware/server': patch
---

Unpublishing, renaming or retiring a page in a ChangeSet is blocked by every published page of a served version whose error-level reference field names it, however its YAML spells the slug, and a direct unpublishing reports a warning-level one for acknowledgement; a change of the default version no longer judges pages of deleted or preparing versions, nor references that point at their own version.
