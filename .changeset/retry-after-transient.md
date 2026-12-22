---
'@hollware/server': minor
---

An `unavailable` answer carries `Retry-After: 60` only when trying again can succeed: an admin registration still pending in KV, an index still being filled, a ChangeSet that changed while it was read. A Worker without a `HOLLWARE_SECRET` of 32 characters or more answers `unavailable` without it, as retrying never fixes that, and so does a site restored apart from its content, which only restoring the two together fixes. `Transient`, exported by `@hollware/server`, is the `HollwareError` that marks it.
