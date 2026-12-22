---
'@hollware/server': patch
---

Answer an upload or an operation over HTTP, while a site and its content do not match during a restore, with 503, `Retry-After: 60` and what to do, record the refusal in the activity log, and cancel the file the upload does not read, even when the client has already gone.
