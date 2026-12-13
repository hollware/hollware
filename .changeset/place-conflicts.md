---
'@hollware/core': minor
'@hollware/server': minor
---

Each item of a ChangeSet keeps the place its entry had on the site when the ChangeSet took it, so `rebase_changeset` merges the place as it merges the fields and sections: a move of the site and a move of the ChangeSet to another place answer a `place` conflict, which `resolve_item` settles with ours or theirs, and taking the site's place drops the ChangeSet's move. An entry the site moved since is `stale` in `get_changeset`, like one it published again. Each review of a ChangeSet keeps the entries it saw, so once a ChangeSet changes after its approval `get_changeset` marks each entry `sinceApproval` as `same`, `changed` or `added`, gives the Markdown approved as `approved` with `item`, and names in `approval.dropped` the entries approved that it no longer changes. Version 22 of the site store's schema adds both, with their backfill for the open ChangeSets and the reviews at their generation. The MCP instructions name the place among the parts `resolve_item` settles.
