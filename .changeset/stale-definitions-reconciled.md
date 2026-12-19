---
'@hollware/admin': patch
'@hollware/server': patch
---

A person of the admin no longer saves or deletes, without `proposal`, a menu, recipe, block type or layout that the site changed since a ChangeSet did, in that ChangeSet: the server answers conflict, checked in the same write, as such a save left the review in conflict, and the admin says so. A write with `proposal` still sets it over the live one: the layout editor of the admin sends it, at the live revision, to reconcile a stale layout, and an agent may too.
