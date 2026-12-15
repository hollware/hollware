---
'@hollware/core': minor
'@hollware/server': minor
---

A revision of a translation records its source: the locale and the revision of the entry of its translation group it was made from, in `revisions.source_locale` and `revisions.source_revision_id` of version 28 of the site store's schema, which fills them for the revisions already stored by when each was written against the latest revision of the entry in the default locale. `create_draft` and `update_draft` take `translatedFrom: { locale, revision? }`; a translation created without it translates the latest revision of the entry in the default locale, a new revision keeps the source of the one before, and a revision in the default locale has none. `update_draft` saves a file the same as the latest revision again when `translatedFrom` names another revision. A ChangeSet that goes live and the copy of a content version carry the source.
