---
'@hollware/core': patch
'@hollware/server': patch
---

A route with text around its slug, such as `/blog/p-:slug.html`, resolves: `resolvePath` finds its entries and follows their redirects, and a link to one is an internal link. It did neither.
