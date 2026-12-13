---
'@hollware/server': patch
---

`POST /v1/ops/get_entry` answers `unknown_section` with 404, as the read API does, never with 500.
