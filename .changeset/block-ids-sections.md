---
'@hollware/server': patch
---

`get_entry` with `blocks` and `sections` answers the blocks of the sections read alone, each path leading to its node in the document it answers, so a site no longer puts the id of a block of another section on a node.
