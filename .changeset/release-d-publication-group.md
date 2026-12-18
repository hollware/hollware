---
'@hollware/core': patch
'@hollware/server': patch
---

`hollware import` no longer refuses a batch over a translation group that another entry holds only where it is published: validate tells that conflict by the code `unique-translation.publication`, which blocks publishing but not storing.
