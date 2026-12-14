---
'@hollware/core': minor
'@hollware/server': minor
---

A site's store keys every entry by its page (`page_key`, its own id for every entry it holds and every new one), keeps the relations between pages and the jobs that copy a content version, and refuses any write to an entry of a version whose maintenance is `archived` with the new error code `archived` (409 over HTTP).
