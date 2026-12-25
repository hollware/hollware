# src/oauth

- It builds one authorization server per public URL with separate resource servers
  for MCP and v1. Send validation failures through the gateway to avoid a generic 503.
  Authorize by session cookie and role-limited consent. The admin is a registered public
  client to avoid fetching its own HTTPS metadata.
- Admin callbacks use D1 registrations. On upgrade, adopt the issuer's two legacy callback
  keys directly. For previous hosts set `HOLLWARE_PREVIOUS_ADMIN_ORIGINS` to their
  space-separated origins. Import once per configured list on config reads once each former origin has a registration in D1 or KV, retry failures and recheck on global sign-out for late registrations. Sign-out everywhere records `origins` as HOLLWARE_PUBLIC_URL plus the former origins even with HOLLWARE_PREVIOUS_ADMIN_ORIGINS unset, on purpose: in a gradual rollout an older Worker may write a registration to KV after adminClient holds the D1 key, and only that recheck picks it up. Never infer a complete registration set from KV listings. Sign-out everywhere cuts
  off older admin sessions immediately. Retain unresolved origins in D1 until grant checks or cleanup retry them. Cleanup adopts one pending origin per turn before scanning grants.
  Access and refresh after the cutoff need no legacy lookup for new grants. If KV cannot classify an older grant, return 503 with Retry-After without revoking it; /oauth/token answers it as OAuth `temporarily_unavailable`. Never assume an unknown client is a third-party app: the account page lists such a grant with `admin: null` and refuses its revoke with 503, and decides a grant newer than the cutoff from D1 alone.
  See `packages/server/tests/http/account.workerd.test.ts`.
