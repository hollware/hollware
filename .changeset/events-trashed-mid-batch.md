---
'@hollware/server': patch
---

The events of a site trashed while a batch is delivered wait, even once the Worker has read its sites again, instead of being dropped.
