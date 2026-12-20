---
'@hollware/server': patch
---

A search by meaning looks for as many entries as it shows, twenty at most. Each request to Vectorize still asks for 50 pieces, and the search asks again, leaving out the entries it found, while a full answer may hide an entry nearer than the last one it shows: at most once more for each entry it looks for. The related entries of an entry ask Vectorize for as many summaries as they need, not 50.

A translation reads the revision it names only when its source is at another revision: once for each time the write resolves its source.
