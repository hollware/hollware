---
'@hollware/server': patch
'hollware': minor
---

A Worker whose lazy chunks import each other no longer loses operations, answering 400 to `set_menu` or 500 to `/mcp`: the registry of every operation and the tools of `/mcp/editorial` are built on their first call, not while their module is evaluated, and no module of the Worker imports one that imports it back, as the checks of a token and the read of a ChangeSet's generation sit in modules of their own.

`hollware/vite` exports `lazyChunks()`, a group for `build.rolldownOptions.output.codeSplitting.groups` that merges each lazy chunk under 96 KiB into the one loaded by the most of the same entries, only where no two chunks would then import each other. The starter uses it; the playground's Worker built with it has 10 lazy chunks instead of 16 and is 6 KiB smaller gzipped. A project keeps building as it does with its current `vite.config.ts`. To opt in, import it with `import { lazyChunks } from 'hollware/vite'` and replace the group `{ name: 'lazy', entriesAware: true, entriesAwareMergeThreshold: 98_304 }` with `lazyChunks()`.
