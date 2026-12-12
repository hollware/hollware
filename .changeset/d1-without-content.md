---
'@hollware/server': minor
'hollware': minor
---

The content of every site lives in its SiteStore alone: D1 keeps the people, tokens, sign-in, structure history and activity log, and migration 0064 drops the content tables and the columns `store`, `content_version`, `activation_seq` and `release_id` of `sites`. The `SITES` binding is required. A deployment whose D1 still keeps the content of a site refuses the migration and answers every request with 503 `not_migrated`: upgrade to Hollware 1.15.x, run `hollware move-site` for every site, and only then upgrade. `hollware move-site`, the cron that copied a site and the fence of a site that moves are gone.
