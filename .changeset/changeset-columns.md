---
'@hollware/server': patch
---

Entries and revisions gain a `changeset_id`, for the ChangeSets to come. An entry born in a ChangeSet is hidden from production reads, lists, references and translations, and leaves its slug free. A revision written in one is hidden from the history of its entry.
