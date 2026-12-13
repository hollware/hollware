---
'@hollware/server': patch
---

Every error code answers over HTTP with its own status, never 500 but `internal`: `/v1/ops` answers `invalid_preview` with 400, `unauthorized` with 401 and `output_too_large` with 422; the read API `unauthorized` with 401, `insufficient_scope` with 403, `conflict` with 409 and `timeout` with 504; any other route answers a `HollwareError` with the status of its code, its message and its fix.
