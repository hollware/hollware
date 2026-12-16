---
'@hollware/client': minor
'@hollware/vue': minor
'@hollware/nuxt': minor
'@hollware/react': minor
'@hollware/astro': minor
---

Render each block of an entry read with `blocks` with `data-hw-block`, the id Hollware keeps for it: `withBlockIds` in `@hollware/client` marks the node of each block in the document; `<HollwareContent>` and `<HollwareLayout>` of `@hollware/vue`, `@hollware/nuxt` and `@hollware/react` take `blocks`, `useHollwareEntry` and `useHollwarePage` of `@hollware/nuxt` take `blocks` and answer them, and the loaders of `@hollware/astro` take `blocks`, which `HollwareContent.astro` renders. Without blocks nothing changes.
