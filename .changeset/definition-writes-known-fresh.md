---
'@hollware/admin': patch
---

A menu, recipe or block type is saved or deleted in a ChangeSet only while the admin knows it fresh: not while it is read again, nor after that read failed, which the page shows with a way to try again. A definition the ChangeSet moved while it was read is read again, and the menus page keeps its ChangeSet picker while it loads.
