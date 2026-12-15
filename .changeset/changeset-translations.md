---
'@hollware/core': minor
'@hollware/server': minor
---

Each item of `get_changeset` lists `translations`: the translations of its entry, as the ChangeSet would publish them, that translate it, each `outdated` when the ChangeSet changes a section or a field of the entry since the revision the translation was made from. `get_entry` with `changeset` answers `translationOutdated` as the ChangeSet would publish the source, and the preview of a ChangeSet falls back to the locales of `localeFallbacks`.
