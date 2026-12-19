---
'@hollware/server': patch
---

When the mark of a refresh token's rotation cannot be written before the renewal, Hollware writes it again after the renewal, so a retry within the minute keeps the app connected. When that write fails too, Hollware logs `rotation_unrecorded`, and a retry of the old refresh token is treated as reuse and disconnects the app.
