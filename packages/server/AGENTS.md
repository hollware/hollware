# @hollware/server

`src/index.ts` imports `cloudflare:workers`. `src/compose.ts` resolves config at module load and
builds MCP, HTTP and RPC once via `createHollwareWith(config, handlers, { clock })`.
Invalid config throws ConfigError at load time (`tests/http/compose.workerd.test.ts`). Type-check against the generated runtime without Node.
Run `*.workerd.test.ts` in `server:workerd` with local D1 and SiteStores.

## Operations

- Pair each core spec with a handler in `src/ops` via `src/ops/types.ts`. Use `src/ports.ts`,
  core and siblings only. Adapters supply the context. Pass the site key to every store call
  and the view to every read. See `tests/ops/boundary.test.ts` and `tests/ops/isolation.workerd.test.ts`.
- MCP, HTTP, HollwareOps and cron go through `src/boundary.ts` for authorization, input,
  invocation, output and audit. MCP uses the same authorization for scope challenges.
- Store and compare the canonical result of formatMarkdown. Save drafts despite contract errors. Refuse unstoreable input,
  occupied slugs or translation groups and oversized rows with an empty contractsHash.
  Check versions first. An unchanged draft writes nothing. See `tests/ops/drafts.workerd.test.ts`.
- Publishing runs the pipeline again, blocks errors and requires confirmation before recording each warning by contract
  and path. Without publish scope, request review. A new revision cancels the entry's
  active review in the same batch. Approvals use publish in one batch.
  See `tests/ops/publishing.workerd.test.ts` and `tests/ops/flow.workerd.test.ts`.
- Refuse only new layout breaks. Report older ones as layoutWarnings. Judge publications,
  approvals, activations, rollbacks and restores at the guarded site version (`basisGuards`).
  See `tests/ops/recipes.workerd.test.ts`.
- Draft deletion marks deleted_at. Only explicit trash listings include these entries.
  Reusing a trashed slug returns in_trash. Triggers return archived for writes to archived content versions.

## Storage

- Keep daily backups and retention under `backups/<site>@<created_at>/`. Use `scripts/adopt-backups.ts` for dates verified against historical site records. Legacy files lack creation identity.

- D1 schema lives in `src/db/schema.ts`, SiteStore schema in `src/db/site-tables.ts`.
  Content SQL in `src/db/` runs in the site's SiteStore. The package ships `migrations/`
  via files in package.json. Never edit or remove a shipped migration. From this package run
  `pnpm exec drizzle-kit generate --name <what>` and commit SQL and snapshot.
  Use `--custom` for triggers and rebuilds. Remove generated comments.
- `tests/migrations.test.ts` detects missing migrations. D1 enforces foreign keys
  and reports “internal error” on rebuilding a referenced table. Add columns to referenced tables without CHECK instead of
  rebuilding. Entries and revisions refer to each other without a foreign key.
- Recreate SITE_BASELINE triggers on rebuild. Revisions, tags and publications are append-only.
  Include new columns in _immutable or list derived ones in `tests/append-only.workerd.test.ts`.
  Extend _no_replace for new unique keys.
- Site is the first store argument. Include site_id on every statement, including follow-ups.
  In one batch gate inserts and update on expectedVersion and tags on revision existence.
  If RETURNING is empty, read once to tell conflict from absence.
  See `tests/db/append-revision.workerd.test.ts` and `tests/db/isolation.workerd.test.ts`.
- Use `src/db/lists.ts` for JSON lists, `src/db/chunks.ts` for the 90-binding limit and at
  most five terms per compound SELECT. Reject rows above MAX_ROW_BYTES before writing.
  Miniflare misses D1's 2 MB limit.
- Avoid sort steps. Read indexed summaries with literal 'published' and keyset cursors (sort key, id).
  Check query plans in `tests/db/list-plans.workerd.test.ts`.

## Adapters and identity

- `src/http` assigns request IDs and checks Host and Origin before every route. Ignore
  forwarded hosts. Missing or invalid public URL is 500. Wrong origin or host,
  including scheme or port, is 403. Serve /health, protected /mcp and /v1,
  authorization and identity routes, then a JSON 404.
  Hono runs `src/http/errors.ts` before surrounding middleware. Catch route-specific
  answers in the route. Use `src/http/error-statuses.ts` and include request IDs in fixes.
  A database failure is never a 401. Only a `Transient` of `src/ports.ts` answers Retry-After (`src/http/error-statuses.ts`); a site whose D1 row and SiteStore do not match (`matchingSite`) is no `Transient`: only restoring both fixes it. Log one JSON object per line.
- `src/auth` runs checkHostAndOrigin, readBearerToken then checkPersonalToken for
  hw_pat_, hw_read_ and hw_agt_ tokens on primary D1. Others go to the authorization server. Schedule touch by waitUntil.
  Log refusals privately and answer all invalid tokens alike; a bounded token its role grants
  nothing gets 403 `insufficient_role` by design, ops() too: api/ has no codes.
  Intersect scopes with the member's ROLE_SCOPES. Only site:owner separates owners from admins.
- `src/oauth` builds one authorization server per public URL with separate resource servers
  for MCP and v1. Send validation failures through the gateway to avoid a generic 503.
  Authorize by session cookie and role-limited consent. The admin is a registered public
  client to avoid fetching its own HTTPS metadata.
- `src/identity` owns passkeys, sign-in, setup, invitations, federation and sessions.
  Keep sign-out under the cookie path. Only verified email links, invites or provisions.
  People manage passkeys, grants and sessions at /v1/admin/account.
  Removing the last passkey requires another identity. Attestation is ignored.
- Mount createMcpEndpoint once per isolate at /mcp. Pass { principal, requestId, context }
  to fetch alongside the request. `src/mcp` sets head view and client. Keep request bodies and Mcp-* headers intact.
  Return errors as code, message and fix without structured content.
  Clients validate structured content against outputSchema even on isError. Use form elicitation
  for publish warnings with capable 2026 clients. See `src/mcp/annotations.ts` for hints,
  `src/limits.ts` for caps and timeouts (10 seconds, 30 for open-world tools) and `src/rpc/AGENTS.md` for service bindings.
- A bounded token (`tokens.bounds`: collections, paths of slugs, a ChangeSet and its scopes; `tokens.scopes` `[]` for 2.4) calls only
  `BOUNDED_OPERATIONS` of `src/boundary.ts`, over MCP or POST /v1/ops. The lazy `src/bounded.ts`
  checks every entry, parent, source and ChangeSet it names, every entry and translation group a
  store write touches, and refuses an answer or error naming an entry outside. Stored verdicts lose
  findings of `ENTRY_CONTRACTS` before the answer is checked. An error after a store read hid an entry outside is a refusal; an ancestor of its paths
  reads as published. With paths, list_entries seals every cursor it answers and takes back only its own. It reads only the route-like fields `KEPT` lists. describe_site answers the collections it reaches without routes, the locales, contracts, style guide; in those it keeps a field but drops its `x-hollware` reference to a collection outside, drops a contract whose rule names one, and keeps `contentVersions` (same family). An id nothing holds, in the trash or an open ChangeSet, reveals nothing; `placesOf` judges a revision by its entry, an entry by its row and open moves. It keeps what `boundedGrant` of core grants.
  A slug is unique in its collection and locale, so refusing a slug under its paths tells an entry outside holds it.
  While its ChangeSet is not open (`unopened` of `src/ops/generation.ts`), every call answers one refusal naming it.
  See `tests/bounded.test.ts` and `tests/http/bounded-tokens.workerd.test.ts`.
- `src/events/agents.ts` issues an hw_agt_ grant for an hour per delivery. Owners can issue lasting agent tokens
  with at most author scopes.
- Admin callbacks use D1 registrations. On upgrade, adopt the issuer's two legacy callback
  keys directly. For previous hosts set `HOLLWARE_PREVIOUS_ADMIN_ORIGINS` to their
  space-separated origins. Import once per configured list on config reads once each former origin has a registration in D1 or KV, retry failures and recheck on global sign-out for late registrations. Sign-out everywhere records `origins` as HOLLWARE_PUBLIC_URL plus the former origins even with HOLLWARE_PREVIOUS_ADMIN_ORIGINS unset, on purpose: in a gradual rollout an older Worker may write a registration to KV after adminClient holds the D1 key, and only that recheck picks it up. Never infer a complete registration set from KV listings. Sign-out everywhere cuts
  off older admin sessions immediately. Retain unresolved origins in D1 until grant checks or cleanup retry them. Cleanup adopts one pending origin per turn before scanning grants.
  Access and refresh after the cutoff need no legacy lookup for new grants. If KV cannot classify an older grant, return 503 with Retry-After without revoking it; /oauth/token answers it as OAuth `temporarily_unavailable`. Never assume an unknown client is a third-party app: the account page lists such a grant with `admin: null` and refuses its revoke with 503, and decides a grant newer than the cutoff from D1 alone.
  See `tests/http/account.workerd.test.ts`.
- Only an admin session queues a ChangeSet activation: a personal token, an agent and any other OAuth app are refused when they ask, so `mayActivate` takes no actor and sign-out everywhere cancels every activation asked before it, on purpose (`tests/ops/changeset-activate.workerd.test.ts`, "is refused to an agent or a token" and "is refused to another app").

## Decisions

- Effects of a change (events, webhooks) go through the outbox, in the change's batch; never in
  `waitUntil`, which a Worker may cancel. Delivery is at least once: a subscriber drops a repeat
  by its event id; a lost event, or one abandoned once delivered, is a bug.
- An abandoned event of a site gone from D1 but held by its store waits 30 days for a restore, then is dropped and logged: D1 Time Travel and Durable Object point-in-time recovery reach back 30 days.
- The operation registry is the only schema: no `@hono/zod-openapi`. No Better Auth (4× the
  bundle, `nodejs_compat`), no Agents SDK (its own MCP SDK).
- An IP address is kept only as an HMAC under the site's key: a plain hash of one is reversible.
- An SVG is refused, never rewritten. Hollware never instruments a site's frontend: it reads the
  site's own analytics. Semantic search is optional: without its bindings, full text.
- `HOLLWARE_EMBEDDING_MODEL` can change: the cron re-embeds what another model embedded. A model
  of other dimensions needs its own Vectorize index.
- A site's content lives in its SiteStore, a SQLite Durable Object; D1 keeps what spans sites.
- A deployment upgrades past 1.15.x only after every site moved to its SiteStore under 1.15.x.

## Accepted on purpose

Do not "fix" these: the maintainer decided each.

- A preflight answers for the origins of every site; the read that follows checks the token's.
- A read token is public once a browser has it: it reads only what the site publishes.
- A personal token may never expire, if its maker asks; given no days, it lasts 90.
- `GET /authorize` with a URL `client_id` fetches that URL: public addresses only, cached, capped.
- OAuth lifetimes fit the Free plan's 1,000 KV writes a day.
- A draft's preview loads its images from their hosts (sandboxed, no referrer, no cookie).
- A site that renders Markdown with its own pipeline sanitizes it itself.
- An owner may point an analytics credential at a host of their choosing (`https://`, public).
- An agent's translation or comment reaches readers only through a person's approval; any MCP
  client named `hollware-agents` is trusted as the agents.
- A holder of `schema:admin` creates sites without a cap.
- A push to `release` publishes with no second approval.
- Any Worker of the account with the service binding may read any site it names.
- A refusal before the site is known is logged in Workers Logs, not in the activity log.
