---
'@hollware/server': minor
'hollware': minor
'create-hollware': patch
---

`@hollware/server/entity-shims` holds the 2,125 HTML character references that the Markdown parser reads from `character-entities`, packed by code point, with the same names and the same text. `hollware()` of `hollware/vite` aliases `character-entities` to it, about 5 KiB less gzipped in the Worker. `@hollware/server/unicode-shims` does the same with the Unicode categories it reads from `uc.micro`, the same regular expressions, about 1 KiB less.
