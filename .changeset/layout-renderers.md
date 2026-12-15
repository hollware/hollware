---
'@hollware/client': minor
'@hollware/vue': minor
'@hollware/nuxt': minor
'@hollware/react': minor
'@hollware/astro': minor
---

Render the layout of an entry read with `layout`: `layoutTree`, `layoutAttributes` and `layoutTag` in `@hollware/client` nest its nodes and give each its `data-hw` and `data-hw-*` attributes for the site's CSS; `<HollwareLayout>` in `@hollware/vue`, `@hollware/nuxt` and `@hollware/react` renders it, each slot as its part of the entry's document or as the site fills it, and `layoutHtml` in `@hollware/astro` gives it as escaped HTML. `getEntry` takes `layout` and answers it.
