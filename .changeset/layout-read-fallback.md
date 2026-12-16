---
'@hollware/server': patch
---

`getEntry` with `layout` falls back to the default recipe of the layout when the recipe an entry names is missing or binds a field its collection lacks, and answers no layout when neither holds.
