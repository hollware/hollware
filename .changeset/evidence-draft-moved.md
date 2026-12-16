---
'@hollware/server': patch
---

`record_evidence` answers evidence as stale when a draft the ChangeSet shows changed while it was recorded, where it answered it as current.
