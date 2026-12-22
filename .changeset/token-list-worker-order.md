---
'@hollware/core': patch
'@hollware/server': patch
'@hollware/admin': patch
'hollware': patch
---

`hollware token list` and the admin's list of tokens show a token in the order the Worker checks it: revoked, then expired, then refused, so an expired token whose member left or whose bounds are incomplete shows as expired. `boundedGrant` of `@hollware/core` refuses for its role a token without bounds whose member holds no known role, as the Worker grants it nothing, and both lists show it as `refused (role)`. `GET /v1/admin/tokens` and `hollware token list` list the scopes a token stores, as before, limited to those the Worker grants it, without those they imply: of a token without bounds those its member's role allows, and only `content:read` for a read token; of a bounded token those of its bounds that are bounded scopes its member's role allows.
