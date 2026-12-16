---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/admin': minor
---

The copy of `create_content_version` runs as a job of its site's store, a bounded step at a time: a step that throws is retried 5 s later, then 10, 20 and 40 s later, and the fifth throw in a row fails the copy, its receipt and the version it prepared. `cancel_operation` asks a copy to stop: only who ran it, with the scopes it ran with, or someone with `site:owner` may, and its next step deletes the version it prepared and fails its receipt, unless that version is ready already. `get_operation` answers the progress of a copy with `done`, `job`, `retries` and `cancelRequestedAt`, and the admin shows it with a Cancel button. A key that runs again keeps the receipt of a copy that failed. Version 34 of the site store's schema moves the jobs to a `jobs` table, a running copy included.
