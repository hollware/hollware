---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/admin': patch
'@hollware/agents': patch
'hollware': patch
---

Checks an agent can trust, and answers that cost fewer tokens.

- `validate` checks a file without `id` as a new entry, so a slug or a translation group another entry holds is an error (`unique-slug`, `unique-translation`), as `create_draft` would refuse it; with `id`, as a change to that entry. The admin, the auditor and `hollware import` pass the id.
- A new always-on contract, `asset-exists`: an `asset:ast_…` reference of the frontmatter or the body that names no asset of the site is an error, with its path and line.
- `describe_site` lists the contracts every collection has once, in `site.contracts`; a collection's `contracts` holds only its own. With `collection`, it describes that collection alone.
- `list_entries` and `search` take `fields`, to answer only those fields of each entry's frontmatter.
