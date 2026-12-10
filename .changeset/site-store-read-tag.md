---
'@hollware/server': patch
---

The read cache of RPC tags a site's reads with the content version kept where the site keeps its content, so a site in its SiteStore never serves a read from before its last write.
