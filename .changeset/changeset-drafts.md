---
'@hollware/core': minor
'@hollware/server': minor
---

`create_draft`, `update_draft`, `get_entry` and `validate` take a `changeset`: a draft written there is born or revised only in that ChangeSet, the site keeps its own head, and its contracts run on the site as the ChangeSet has it. `get_changeset` lists the entries the ChangeSet changes.
