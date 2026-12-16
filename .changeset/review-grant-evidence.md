---
'@hollware/core': patch
'@hollware/server': patch
---

Evidence keeps the digest of the ChangeSet as a review reads it, the draft under each entry it holds and what the overlay shows of it included, and is current only at that digest: evidence recorded before the digest was kept is stale. A grant for the review of a ChangeSet lists and counts only the evidence recorded at the digest it was issued for, `includeStale` or not, and records evidence only at that digest. The snapshot `get_changeset` and `list_evidence` give ends with that digest, so `record_evidence` answers `stale` to anyone whose snapshot names another one.
