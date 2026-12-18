---
'@hollware/server': patch
'@hollware/core': patch
'@hollware/admin': patch
'create-hollware': patch
---

The dependencies are the latest of 2026-12-18: hono 5.0.3, the stable 5.0, with its fixes of a trailing slash that skipped middleware and of a validator that read no body under a repeated `Content-Type`; `@simplewebauthn/server` 14.2.1, `@levischuck/tiny-cbor` 0.4.2 with bounds checks, `@cloudflare/workers-oauth-provider` 1.4.2 and `@cfworker/json-schema` 4.1.9. The starter builds its Worker with a second `codeSplitting` group that merges the lazy chunks the same entries load, up to 16 KiB, about 12 KiB less in all; a project copies the `build` block of its `vite.config.ts` to have it.
