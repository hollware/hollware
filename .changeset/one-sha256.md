---
'@hollware/core': patch
'@hollware/server': patch
---

The SHA-256 digests in hex, of tokens, asset ids, receipts, ChangeSets and secrets, are made by one function in each package, so the Worker carries less code.
