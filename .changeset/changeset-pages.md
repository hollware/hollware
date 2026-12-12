---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/admin': minor
---

`get_changeset` answers a page of the entries a ChangeSet changes, each with what it does and how many errors and warnings its contracts find, with `total` and a `nextCursor` bound to the generation (an older one answers `conflict`); `item` reads one entry whole, with its published and proposed Markdown, the diff and the verdict. `get_release` pages its changes the same way. A campaign over the cap of one MCP answer is read whole. The admin lists a ChangeSet's entries a page at a time and loads each one's diff when opened.
