---
'@hollware/server': patch
---

When the mark of a refresh token's rotation cannot be written before the renewal, Hollware writes it again after the renewal and logs `rotation_unrecorded` if that fails too, so a retry within the minute keeps the app connected.
