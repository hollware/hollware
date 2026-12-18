---
'@hollware/admin': patch
---

The admin no longer saves or deletes a menu, recipe or block type that the site changed since a ChangeSet did, in that ChangeSet: it says so, as such a save left the review in conflict, and an agent sets it again over the live one with `proposal`.
