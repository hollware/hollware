---
'@hollware/server': patch
---

When the mark of a refresh token's rotation cannot be written, Hollware tries once more before the renewal, so the same token sent twice at once keeps the app connected, and once more after the renewal, so a retry within the minute does too. When that write fails too, Hollware logs `rotation_unrecorded`, and a retry of the old refresh token is treated as reuse and disconnects the app.
