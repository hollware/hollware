---
'@hollware/core': minor
'@hollware/server': minor
---

`get_changeset` lists, for each block type, recipe and layout a ChangeSet changes, the size and SHA-256 of what it becomes (`valueBytes`, `valueHash`) and of what the site has live (`wasBytes`, `wasHash`), and gives one whole with `definition` (its kind and name, at the generation and hash of the answer that listed it): what it becomes (`value`) and what is live (`was`), as stored, or `conflict` once the ChangeSet changed. A ChangeSet whose definitions are at their limits stays readable over `/mcp` and `get_change` of `/mcp/editorial`.
