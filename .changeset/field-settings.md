---
'@hollware/core': minor
---

A field declares how Hollware treats it in the JSON Schema of its collection, under `x-hollware` (`.meta(hollware({ … }))` in zod): its merge rule (`value`, `union`, `latest` or `conflict`), whether it is localized, a reference to the entries of another collection by slug or id, and whether it is indexed. A collection sets `body: { split, required }`, the deepest heading that starts a section and the headings every entry must have. The resolved collection holds `fields`, with the automatic ones marked, and `body`; a problem names the path of the setting, and `collectionSchemaVersion` is the SHA-256 of the canonical schema, fields and body.
