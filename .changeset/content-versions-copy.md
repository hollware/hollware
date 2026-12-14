---
'@hollware/core': minor
'@hollware/server': minor
---

`create_content_version` copies a version with `mode: 'published'`, what it publishes, published, or `mode: 'drafts'`, the last version of each entry as a draft, each entry keeping its pageKey, section ids, parent, translation group and redirects. It answers `preparing`, and the new version stays out of every read until the copy ends: the alarm of the site's store copies 50 entries a step, each step in one transaction, resumes where it stopped after a step that throws, and the cron wakes a copy that has not moved for a minute. The receipt stays running until the copy ends, and `get_operation` shows its `progress`. Internal links in the copy still point where they pointed in the version it came from.
