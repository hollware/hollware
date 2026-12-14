---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/admin': minor
---

A ChangeSet promotes a content version whole: `set_content_version_alias` and `update_content_version` take a `changeset` and answer `recorded`, and the move of an alias or the state of a version waits in it, in its generation and its hash, beside its entries. `get_changeset` lists them as `versions`, and the admin shows them with its items. Its activation writes the definition in the same batch as its entries, only while the definition is at the version it read, and answers `conflict` otherwise; once `stable` moves under clean URLs, each published page of the old default that the new one does not serve at its path redirects (301) from its old clean path, to the new default's page with the same pageKey, or to its own prefixed path. A rollback of the release brings the definition and its redirects back. The preview of the ChangeSet reads with the default it makes.
