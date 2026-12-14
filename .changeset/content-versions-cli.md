---
'hollware': minor
---

`hollware export`, `import` and `promote` take `--content-version <key>` for a collection with versions, with that collection alone: without it they list its versions and stop, and a collection without versions refuses it. An export may name an alias and records the collection and the key it read in `_export.json`; its import writes to that key, also with a new file, and refuses another one. An import of Markdown without an export names the key, never an alias. `promote` reads and writes the same key on both instances, which must have it, and keeps a state of its own per version. Every import reads `describe_site` first.
