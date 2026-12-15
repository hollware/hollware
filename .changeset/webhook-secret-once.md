---
'@hollware/core': patch
'@hollware/server': patch
---

The secret that `make_webhook_secret` answers stays out of its receipt: `get_operation`, which needs only `content:read`, no longer answers it, and a repeat with the same idempotencyKey answers `made` without it. An operation names the fields it answers once in `shownOnce`.
