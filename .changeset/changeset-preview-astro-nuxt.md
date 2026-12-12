---
'@hollware/astro': minor
'@hollware/nuxt': minor
---

Astro and Nuxt sites open the preview link of a ChangeSet: the link is posted back once for a session in the `__Host-hollware-changeset` cookie, and the pages of that browser read the site as the ChangeSet makes it, `private, no-store`, until it changes. Astro takes `preview` in its loaders and `hollwarePreview({ site, preview })`, and pages pass `changeset: Astro.locals.hollwareChangeset`; Nuxt reads the `HOLLWARE_PREVIEW` binding (`previewBinding`).
