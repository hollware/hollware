---
'@hollware/client': minor
'@hollware/react': minor
'@hollware/vue': minor
---

A site previews a ChangeSet. `changesetPreviewResponse(request, { site, preview })` answers the link that `preview_changeset` makes: a page whose form posts it back, then a `303` that keeps the session in the cookie `__Host-hollware-changeset`. With `preview: () => hollwarePreviewBinding(env.HOLLWARE_PREVIEW)`, `hollware.forRequest(request)` reads the candidate for that visitor, and its pages are `private, no-store`.
