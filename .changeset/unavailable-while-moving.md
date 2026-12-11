---
'@hollware/core': minor
'@hollware/server': minor
---

A write to a site whose content is moving to its SiteStore answers `unavailable` (HTTP 503, `Retry-After: 60`) rather than `internal`: the write was not applied, and the same call works again once the move ends.
