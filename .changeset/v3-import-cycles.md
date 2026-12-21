---
'@hollware/server': patch
---

No module of the Worker imports one that imports it back: the checks of a token that a grant shares sit in their own module, and so do the read of a ChangeSet's generation and the test of what it leaves live, so a build can split them into chunks without a cycle.
