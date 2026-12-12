---
'@hollware/server': patch
---

The HTTP gateway loads on the first HTTP request of an isolate, so a site that reads over RPC starts a Worker that never evaluates Hono, the OAuth provider or the admin's API.
