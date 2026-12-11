---
'@hollware/core': minor
'@hollware/server': minor
---

`move_entry`, `unpublish` and `list_redirects` take a `changeset`. A move there gives an entry without children another slug or parent inside the ChangeSet, with `content:write`, and plans the redirect of an entry ever published; an unpublish there makes the entry a draft inside it once none of its children stays live; `list_redirects` lists the redirects the ChangeSet adds. The site keeps its paths and its published entries until the ChangeSet goes live, and contracts see the ChangeSet's paths and drafts.
