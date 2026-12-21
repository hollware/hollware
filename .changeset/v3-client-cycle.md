---
'@hollware/client': patch
---

No module of `@hollware/client` imports one that imports it back: the readers over a binding and over HTTP sit in a module of their own, so a site's build can split them into chunks without a cycle. A missing service binding is named with the `bindings.worker()` of `cloudflare.config.ts`.
