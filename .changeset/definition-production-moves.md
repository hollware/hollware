---
'@hollware/admin': patch
---

A menu, recipe or block type is read again when the site puts another ChangeSet live between the reads of its own; a block type proposes no migration while its writes are locked, and a page whose first read failed shows the error without a loading line.
