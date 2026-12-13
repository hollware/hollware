---
'@hollware/nuxt': minor
---

`useHollwareEntry` and `useHollwarePage` take `{ fields, sections, outline }` before `{ lazy, server }`, and their routes read them, in a preview too: with `outline`, `data.sections` holds the id, heading and level of each section; with `sections`, the document holds those sections alone. A section the entry has not is a 404. Their answers carry `release` and `schemaVersion`. A page whose reads a refused preview ends clears the cookie once.
