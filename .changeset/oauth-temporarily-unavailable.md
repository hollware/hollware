---
'@hollware/server': patch
---

While KV cannot classify an older grant, a refresh at `/oauth/token` answers 503 with `Retry-After` and the OAuth body `{ "error": "temporarily_unavailable", "error_description": "…" }` instead of Hollware's `code`, `message` and `fix`, so standard OAuth clients recognise a temporary outage.
