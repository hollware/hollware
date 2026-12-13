---
'@hollware/astro': minor
---

A live entry's filter takes `sections` and `fields`: `getLiveEntry('blog', { id, sections })` renders those sections alone, its HTML and document as Hollware sliced them. `hollwareOutline(options, id, changeset?)` gives the id, heading and level of each section of an entry, for a table of contents. `PageSection` and `EntryParts` are exported.
