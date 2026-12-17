---
'@hollware/server': patch
---

`revoke_grant` closes the token before it records the revocation, so one that failed halfway is finished by asking again, and asking again also closes a grant that only its site held as revoked.
