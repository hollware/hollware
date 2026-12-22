---
'@hollware/server': minor
'@hollware/cli': minor
---

Bound a personal token to collections, paths of slugs or a ChangeSet with `hollware token create --collections <list> --paths <list> --changeset <chs_…>`. A bounded token calls a small set of operations over MCP or `/v1/ops`: it describes the site, lists, reads, searches and validates entries, creates and edits drafts, moves them, opens and abandons its own ChangeSets, ports changes and settles their conflicts in them and asks for review, only within its bounds. It joins no translation group that holds an entry outside them, and no answer or error it reads names such an entry. It is refused every other operation and every other route, and it never publishes. `hollware token list` shows the bounds. The migration `0075_token_bounds` adds the column that holds them.

A slug is unique in its collection and locale: a bounded token refused a slug under its paths learns that an entry outside them holds it, by the same refusal as any other outside its bounds.
