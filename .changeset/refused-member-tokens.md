---
'@hollware/core': patch
'@hollware/server': patch
'hollware': patch
---

A token whose user is no longer a member of the site, bounded or not, is listed as refused for its member, with no scopes: `GET /v1/admin/tokens` answers `refused: true` and `refusal: "member"`, so the admin counts it as no connected agent, and `hollware token list` shows `refused (member)`. `boundedGrant` of `@hollware/core` answers `member` only when there is no member and `role` for a member of a role it does not know, and takes `null` bounds for a token without them. The Worker logs a refused token by the same reason, `bounds`, `role` or `member`, where it logged `revoked` or `unknown`, and still answers `bounds` and `member` 401 alike.
