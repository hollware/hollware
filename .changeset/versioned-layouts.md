---
'@hollware/server': patch
'@hollware/core': patch
---

`set_layout` lays out a collection with versions, every version of it, and holds the recipe for the fields of each. A ChangeSet that changes recipes or layouts is blocked at review and activation when a recipe an entry names, through its field or its collection's family, binds a field that the entry's collection lacks.
