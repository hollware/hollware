---
'@hollware/server': patch
---

Asking `revoke_grant` again finishes a revocation that failed halfway: a grant its site holds as revoked no longer keeps a token that reads.
