---
'@hollware/server': patch
---

The pages that could break when a page is unpublished, renamed or leaves the default version are found by the stored frontmatter of their reference fields, so only those are read; a page of a private, deleted or preparing version, which readers cannot see, blocks none of these changes.
