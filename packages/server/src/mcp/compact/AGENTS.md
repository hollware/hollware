# src/mcp/compact

The editorial profile of MCP: nine tools at `/mcp/editorial`, its own OAuth resource, opt-in.
`/mcp` keeps every operation; nothing here changes it.

- Every tool runs its operations through `cross` of `packages/server/src/boundary.ts`, each with its own scopes,
  grant, confinement, limits and audit line; a tool is listed and let through when the scopes of
  one of its operations are granted.
- A patch is its operation's input without the ChangeSet, its handle or its key: the server
  sets them (`specs.ts`), and a patch that names them is refused.
- A batch of `apply_change` is a receipt of its own (`packages/server/src/ops/batches.ts`): its key, its
  principal and grant, and the digest of its ChangeSet, patches and `stopOnError`. Patch `i` runs
  under the key `<batch id>/<i>` with the batch as its parent. A retry reauthorizes every patch,
  replays what succeeded and runs the rest; anything else under the key is `conflict`.
- No patch starts once the time of the call is out (`skipped`, `time`); a started one is never
  abandoned. A patch still `running` is `in_flight`, and `committed` after
  `ABANDONED_AFTER_MS`, since its receipt is written in the transaction of its change.
- `check_change` reads every page of the ChangeSet (at most 1,000 entries, 10 pages); a
  ChangeSet that changes while read, or has more, is `complete: false` and never ready.
- No `unpublish` patch and no preview: the profile takes nothing off the site, and a preview
  makes a credential. `commit_change` asks a person and never activates.
- A tool lists its input with `lean` (`specs.ts`): the fields inside a patch or a read kind lose
  their descriptions, which `/mcp` keeps, and every schema loses what only validates (lengths,
  patterns, bounds, defaults); an id keeps its prefix (`ent_…`). A strict object keeps
  `additionalProperties: false`, so the listing never accepts a field the server refuses.
  Zod still checks every call against the whole schema. The definitions stay small
  (`packages/server/tests/mcp/editorial.test.ts` holds their ceilings, `vp run eval:mcp` their effect).
