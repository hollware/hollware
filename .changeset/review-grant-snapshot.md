---
'@hollware/server': patch
---

A grant for the review of a ChangeSet reads it with `get_changeset` and `list_evidence` only while its generation and hash are the ones reviewed: once another ChangeSet puts live what it changes, the grant is refused instead of reading what is live now.
