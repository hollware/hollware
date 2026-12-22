---
'@hollware/server': patch
---

End a token renewal with `invalid_grant`, and keep the grant, when its refresh token could not be marked and another renewal spent it meanwhile, instead of asking the app to retry a token that can no longer renew. When the grant itself was revoked meanwhile, the answer says so instead of pointing at a token nobody received.
