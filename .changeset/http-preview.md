---
'@hollware/server': minor
'@hollware/client': minor
'@hollware/nuxt': minor
---

Previews over HTTP, for a site that reads Hollware with a url and a read token: `POST /v1/preview/redeem` exchanges the ticket of a preview link for its session, once, and every read with `hollware-preview-session` and `hollware-preview-origin` reads what the preview shows, `private, no-store`. `createPreviewClient({ url, token })` is that reader for `createHollware({ preview })`, and `@hollware/nuxt` uses it when the Worker has no `HOLLWARE_PREVIEW` binding but `url` and `token` are set.
