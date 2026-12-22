---
'@hollware/core': patch
'@hollware/server': patch
'@hollware/admin': patch
'hollware': patch
---

A bounded token whose member's role allows none of its scopes, as when a member is lowered to reviewer after its token was made, is refused for that reason and no longer as revoked: MCP and `/v1/ops` answer it 403 `insufficient_role`, with the CORS headers of any other refusal and the fix to give the member a role that allows them or to revoke the token, and `ops()` of the service binding throws a `HollwareError` of the new code `insufficient_role`, with the same message and fix. `boundedGrant` of `@hollware/core` answers why it refuses a token, `bounds`, `role` or `member`, instead of `null`. `GET /v1/admin/tokens` answers that reason as `refusal` beside `refused`, the admin's list of tokens says what to do for each, and `hollware token list` shows `refused (bounds)`, `refused (role)` or `refused (member)`. `hollware token create --member` refuses bounds whose scopes the agent's role allows none of, and says which scopes it allows.
