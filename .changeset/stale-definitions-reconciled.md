---
'@hollware/admin': patch
'@hollware/server': patch
---

A person of the admin no longer saves or deletes a menu, recipe, block type or layout that the site changed since a ChangeSet did, in that ChangeSet: the server answers conflict, checked in the same write, as such a save left the review in conflict, and the admin says so. An agent still sets it over the live one with `proposal`.
