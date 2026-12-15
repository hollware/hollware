---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/admin': minor
---

An entry a menu of the site links to stays published: `unpublish` outside a ChangeSet and `schedule_unpublish`, now or at a time, answer `blocked` with the new field `menus`, each `{ name, item }`, the items that link to it. Set those menus without the link in a ChangeSet that goes live first. The admin names the menus when it cannot unpublish an entry.
