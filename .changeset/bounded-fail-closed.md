---
'@hollware/core': patch
'@hollware/server': patch
'@hollware/admin': patch
'hollware': patch
---

A bounded token stays bounded while a Worker of 2.4 still serves after `hollware migrate`. `hollware token create` with `--collections`, `--paths` or `--changeset` stores the token's scopes in its bounds and none in its `scopes` column, so a Worker of 2.4, which reads no bounds, grants it no operation: it answers the protocol of MCP with no tool, and refuses with 403 every tool call and every protected route of `/v1` and `/v1/admin` (the public index and OpenAPI routes still answer); Hollware reads the scopes of a bounded token from its bounds. Hollware refuses as revoked a token whose stored bounds are incomplete: bounds that are not JSON or bound nothing, a list of collections or paths that is empty or not of text, a ChangeSet that is not text, no list of scopes (as only the 2.5.0 of this repository stored them: it was versioned and its changelog written, but it was never published to npm, which goes from 2.4.1 to this release, so no installed CLI made such a token), or bounds on a read token. `parseTokenBounds` of `@hollware/core` is that one rule: the Worker checks a token with it, `hollware token list` shows such a token as `refused`, `GET /v1/admin/tokens` answers it with `refused: true` and no scopes, and the admin's list of tokens shows it as refused, to revoke and replace with a new token. `hollware token list` and the admin's list of tokens show a bounded token's scopes from its bounds.

A bounded token reads no public path or URL: every operation it calls answers it each entry's `path` as `null` (in `entry`, `entries`, `related`, `references`, `referrers`, the items of `get_changeset`, the entries of `port_change` and each result of `search`), each passage's `url` of `search` as `null`, and the `fromPath` and `toPath` of the redirect `move_entry` answers, in a ChangeSet or not, as `null`, as `describe_site` answers it no routes. A field of the content named `path` or `passage`, in the frontmatter or the document, reads as written.

A bounded token's answer with a null element in its results, items, conflicts or referrers reads as written. The admin's first steps count an agent connected only for a personal token it does not refuse.
