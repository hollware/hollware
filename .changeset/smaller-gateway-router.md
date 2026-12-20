---
'@hollware/server': patch
---

The HTTP gateway matches its routes with Hono's smallest router, so the Worker uploads 2.5 KiB less, gzipped.
