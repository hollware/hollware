---
'@hollware/server': patch
---

`update_site` no longer holds a version that is not deleted to its `redirectTo`, nor gives one to a version deleted without it, and deleting a version moves on only the redirects of deleted ones.
