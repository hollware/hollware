---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/client': minor
'@hollware/nuxt': minor
'@hollware/astro': minor
'@hollware/vue': minor
---

The readers fall back to the locales of `localeFallbacks`. `getEntry` and `getPage` of `@hollware/client` answer `fallbackFor`, the locale asked for, when the entry is of a locale it falls back to; a listing and a navigation that fall back answer `locales`, the one asked for first. `@hollware/nuxt`, `@hollware/astro` and `@hollware/vue` take `fallback: false` to read a locale alone, and Nuxt tags a page with the lists of every locale it read, so publishing in the locale asked for purges the page that fell back.
