---
'@hollware/server': major
'@hollware/core': minor
'@hollware/admin': minor
'@hollware/vue': minor
'@hollware/nuxt': minor
'@hollware/react': minor
'create-hollware': minor
---

Update Comark to 0.10.1. The reparse rebuilds every stored document once, because the Comark version changed.

Existing projects build their Worker with `hollware()` of `hollware/vite`, which merges no chunks that import each other: without it a build can mix Comark with Hollware's modules in such chunks, and the Worker then answers 500.

What readers can see:

- An image written without alt text (`![](/a.png)`) renders with `alt=""`.
- A tight list item that holds a nested list renders its words without a `<p>`.
- Text after a `{` that is never closed stays in the paragraph, and is no longer reported as an attribute.
- The renderers drop an `as` that is not a plain tag name. A component bound to `props` gets `key` as a string in Vue and Nuxt, and no `key` in React.

Frontmatter still ends at the first line that starts with `---`, as before, so stored files read the same. The Markdown write path loads `comark/core` without Comark's default plugins, so the Worker is 4.3 KiB smaller and a write uses less CPU. `@hollware/vue` and `@hollware/nuxt` no longer declare `comark`, which they never imported.
