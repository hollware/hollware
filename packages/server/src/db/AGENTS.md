# src/db

The SQL of D1 and of each site's SiteStore, whose statements `packages/server/src/site/migrations.ts` holds.

- `packages/server/tests/migrations.test.ts` detects missing migrations. D1 enforces foreign keys
  and reports “internal error” on rebuilding a referenced table. Add columns to referenced tables without CHECK instead of
  rebuilding. Entries and revisions refer to each other without a foreign key.
- Use `packages/server/src/db/lists.ts` for JSON lists, `packages/server/src/db/chunks.ts` for the 90-binding limit and at
  most five terms per compound SELECT. Reject rows above MAX_ROW_BYTES before writing.
  Miniflare misses D1's 2 MB limit.
- Avoid sort steps. Read indexed summaries with literal 'published' and keyset cursors (sort key, id).
  Check query plans in `packages/server/tests/db/list-plans.workerd.test.ts`.
