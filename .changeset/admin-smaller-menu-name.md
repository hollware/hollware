---
'@hollware/admin': patch
'@hollware/core': patch
---

The admin is 5.7 KiB smaller: it checks the name of a menu without carrying the schemas of every operation, as `menuName` has a module of its own in core.
