---
'@hollware/server': patch
---

Purging an entry that took part in ChangeSets no longer fails: it leaves every ChangeSet it was in, each of them moves its generation so an approval of an open one goes void, and the purge waits while an open ChangeSet puts an entry under it.
