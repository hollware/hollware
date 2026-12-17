---
'@hollware/core': patch
'@hollware/server': patch
'@hollware/admin': patch
---

A page keeps its path on the site. A change of the structure whose routes would answer the path of a published page is refused, with the pages it would take: a new content version named as a page with children, a new collection, another route or a deeper nesting. A page whose path another route answers is blocked from being published, and a published one is not moved to such a path: `move_entry` answers `taken`. The routes of a deleted content version no longer change, so its old paths keep their redirects. A route is read without its query, and two spellings of the same route, such as `/%61/` and `/a/`, are one.
