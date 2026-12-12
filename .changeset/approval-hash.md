---
'@hollware/core': minor
'@hollware/server': minor
---

An approval holds only for the hash it approved: a ChangeSet whose entry goes to the trash or comes back moves to its next generation, so its approval goes void and its activation answers void; an entry born in a ChangeSet is not trashed from outside it. A release of a ChangeSet names the generation and the hash that went live.
