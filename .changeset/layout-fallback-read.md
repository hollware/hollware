---
'@hollware/core': minor
'@hollware/server': patch
'@hollware/admin': patch
---

`get_entry` with `layout` answers `layoutFallback` when the recipe of the entry cannot lay it out: the recipe it asked for and the one laid out in its place, or none. An activation at a time records its `layoutWarnings` in its audit line, and the admin shows them after a review is asked and a ChangeSet goes live.
