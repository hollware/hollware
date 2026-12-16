---
'@hollware/server': patch
---

`update_site` and `set_collection` answer `invalid` when they would leave a published entry naming a recipe that binds a field its collection then lacks, even when the entry is published while the change is written. A rollback refuses to bring back a recipe that an unchanged published entry could not take.
