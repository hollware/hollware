---
'@hollware/client': patch
'@hollware/vue': patch
'@hollware/nuxt': patch
'@hollware/react': patch
---

`<HollwareContent>` and `<HollwareLayout>` of `@hollware/vue`, `@hollware/nuxt` and `@hollware/react` render the ids of blocks only with `blockIds` (`block-ids` in a template), and without it render as they do without blocks. With it, `blockIdMarker` of `@hollware/client` gives Comark a `transformNode` that adds `data-hw-block` to the props of each block, found by the node its path leads to: a plain tag renders it, a component gets it as an attribute or prop, and nothing else changes, neither the component Comark resolves, its state across updates, its slots, nor what the bindings inside a block read, but for `data-hw-block` in the props of a block with attributes of its own.
