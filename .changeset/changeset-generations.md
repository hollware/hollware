---
'@hollware/core': minor
'@hollware/server': minor
'hollware': minor
---

A ChangeSet has a generation, one more with each change made in it, and `get_changeset` gives the SHA-256 of what it does at that generation: the same changes give the same hash on any runtime. `generationHash` computes it, and `hollware changeset get` prints both.
