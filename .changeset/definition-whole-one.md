---
'@hollware/server': patch
---

`get_changeset` with `definition` parses and hashes only the block type, recipe or layout it is asked for, not every other one the ChangeSet changes.
