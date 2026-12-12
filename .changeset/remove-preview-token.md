---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/client': minor
'@hollware/astro': minor
'@hollware/nuxt': minor
'@hollware/react': minor
'@hollware/vue': minor
---

The preview token of one entry (`hw_prv_…`) is gone, with its `hollware_preview` cookie: every preview, of a ChangeSet or of the draft of an entry, opens with the ticket of a link for a session. `getEntry` and `resolvePath` take no `preview` option over the binding, the read API takes no `?preview=` and no `hollware-preview` header, `makePreviewToken` and `verifyPreviewToken` leave `@hollware/core`, and `previewRedirect`, `previewCookieClear`, `exchangePreviewLink`, `previewTokenFromCookie`, `embeddedPreviewToken` and `PREVIEW_COOKIE` leave `@hollware/client`, `@hollware/react` and `@hollware/vue`. A page reads a preview with `createHollware({ preview }).forRequest(request)`; `getEntry` takes no `request` and no `preview`. Astro's `hollwarePreview` needs its `{ site, preview }`, and `Astro.locals.hollwarePreview` and the `preview` filter of `getLiveEntry` are gone.
