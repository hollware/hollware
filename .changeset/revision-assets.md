---
'@hollware/core': patch
'@hollware/server': minor
---

Each revision records the assets it names, in `revision_assets` of version 25 of the site store's schema: where each `asset:ast_…` reference sits, in the frontmatter or in a node of the body, whether it is an image, a link or another field, and the alt of the use. Triggers fill it on every revision written, copied or parsed again, and the migration fills it for the head and published revision of each entry and the revisions of ChangeSet items. A purge deletes the rows of the entry's revisions.
