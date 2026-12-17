---
'@hollware/core': patch
'@hollware/server': patch
'@hollware/admin': patch
'hollware': patch
---

A published page keeps its path on the site. A change of the structure whose routes would answer it is refused, with the pages it would take: a new content version named as a page with children, a new collection, another route, a deeper nesting, or a ChangeSet that makes another version the default. A page whose path another route answers is blocked from being published, with `unique-slug.route`, and a published one is not moved to such a path: `move_entry` answers `taken`. The store of the site checks it once more at the end of every write, so neither a rollback, a restored version, a copy nor two writes at once hides a page: that write is refused with `conflict`. The routes of a deleted content version and its depth no longer change, so its old paths keep their redirects unless another route takes them, and a route is read without its query. `import` saves a draft whose path another route answers, as `create_draft` does.
