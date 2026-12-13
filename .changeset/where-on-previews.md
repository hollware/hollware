---
'@hollware/server': minor
---

`where` and `orderBy` work in a preview: in the preview of a ChangeSet they filter and order what it would publish, its items over what the site publishes, and in the preview of an entry its latest revision over what the site publishes, over RPC (`HollwarePreview`) and the read API with a preview session. A preview compares the frontmatter of the revision it shows, with the same rules as the index of the published fields, so it answers before the cron fills the index. A cursor of a preview ordered by a field is valid only in that order. `list_entries` without `published: true` still refuses them.
