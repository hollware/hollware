---
'@hollware/core': minor
'@hollware/server': minor
---

Every revision stores beside it the sections of its body, split at the headings up to the `body.split` of its collection, with their ids, headings, hashes and ranges in the Markdown and in the document, the version of its collection's schema and the hash of each field of its frontmatter. `create_draft`, `update_draft`, `restore_revision` and the writes in a ChangeSet store them in the batch of the revision, and answer which sections kept their ids, which are new, which are gone and which were near ties; `update_draft` with `strictSections` saves nothing on a near tie and answers `ambiguous`. Version 18 of the site store's schema adds them, the cron stores them for older revisions twenty at a time, with ids from the entry and the headings, and an item of an open ChangeSet records the revision the site published when it was made, `base_revision_id`. `ProcessedMarkdown` gives `lineOffset` and `blockLines`, `splitSections` takes it in place of a document, and `hashedSections`, `fieldHashes` and `firstSectionIds` are new.
