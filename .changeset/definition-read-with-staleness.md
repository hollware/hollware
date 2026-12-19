---
'@hollware/admin': patch
---

A menu, recipe or block type opens in a ChangeSet only once the admin knows whether it is stale: until then nothing can be saved or deleted, and when that read fails the admin says why and offers to try again.
