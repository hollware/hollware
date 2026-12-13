---
'@hollware/core': major
'@hollware/server': major
'@hollware/client': major
'@hollware/react': major
'@hollware/vue': major
'hollware': major
---

Hollware 2.0. Every site keeps its content in its SiteStore alone, so `hollware move-site` is gone: a deployment moves its sites with 1.15.x first. A preview opens with the ticket of a link for a session, over the binding or HTTP: the preview token of one entry, its cookie helpers in `@hollware/client`, `@hollware/react` and `@hollware/vue`, and `makePreviewToken`, `verifyPreviewToken` and `PreviewCheck` of `@hollware/core` are gone, and so is the `preview` option of `getEntry` and `resolvePath` over RPC. The options of `getEntry` are `EntryOptions` (`fields`, `sections`, `outline`), those of `listEntries` are `ListOptions` (`where`, `orderBy`), and those of `HollwareOps.ops` are `OpsOptions` (`run`, `parent`, `onBehalfOf`).
