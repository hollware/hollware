---
'@hollware/core': minor
'@hollware/server': minor
---

`rebase_changeset` brings each item of an open ChangeSet over what the site publishes now, by the three-way merge of its base, its revision and the published one with the merge rule of each field: with no conflict it writes the merged revisions and moves their bases in one batch, which bumps the generation and voids an approval; with any it writes nothing and lists them by item. Nothing published since the bases answers `unchanged`. `resolve_item` settles the conflicts of one item, each unit taken from `ours` or `theirs` or given a value or Markdown, at the generation it read: settled, it writes the merged revision and moves its base; otherwise it lists what remains and writes nothing. A `dependency` conflict names a link or a reference of the merged entry to an entry that the site moved or took off it since. `get_changeset` marks each item `stale` when the site published its entry since its base, and gives their conflicts with `conflicts: true`. The MCP instructions lead from a voided approval to the rebase.
