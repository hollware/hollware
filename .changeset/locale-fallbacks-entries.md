---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/client': minor
---

`get_entry` and `resolvePath` fall back: when the locale has no entry of the slug, or no entry at the path, they answer the entry of the first locale of its `localeFallbacks` that has one, in the same collection, with `fallbackFor`, the locale asked for. A redirect of the locale asked for comes first. `fallback` turns it on or off: a site reads with it on (RPC, the read API, `@hollware/client`), and an agent over MCP with it off unless it asks. Over HTTP it is `?fallback=false`; `resolvePath` takes it as a third argument, `{ fallback }`.
