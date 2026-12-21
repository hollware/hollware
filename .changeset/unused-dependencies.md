---
'@hollware/react': patch
'@hollware/admin': patch
---

`@hollware/react` no longer depends on `@hollware/core`, which it never imported. The admin builds without `@iconify/vue` and `@codemirror/commands` of its own: Nuxt UI and `codemirror` bring the copies it runs.
