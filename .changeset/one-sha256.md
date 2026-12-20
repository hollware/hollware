---
'@hollware/core': patch
'@hollware/server': patch
---

The hex digests of tokens, asset ids, receipts, ChangeSets, secrets and the audit log come from three shared functions, one in core, one in the operations of the server and one in its sign-in, instead of a copy in each module, so the Worker carries less code.
