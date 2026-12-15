---
'@hollware/core': minor
---

`localeFallbacks` in the site definition: for a locale, the locales a reader of it gets an entry of when it has none, first one first, at most three, such as `{ es: ['en'] }`. Each key and each locale of a chain is a locale of the site, no chain holds its own locale or one twice, and the default locale falls back to none; each problem answers at its path with its fix. `update_site` sets it, `describe_site` shows it, and `ResolvedSite.localeFallbacks` holds it as a map.
