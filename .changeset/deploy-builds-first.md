---
'hollware': patch
---

`hollware deploy` builds the project with its `vp` before deploying it. After a `vp build`, wrangler deploys what is in `dist/`, so a deploy after an upgrade of Hollware could put the older version back in production, and miss the public URL and the route that `deploy` writes into `wrangler.jsonc`. If you upgraded and deployed with an earlier `hollware`, deploy again.
