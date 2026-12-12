---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/client': minor
'@hollware/admin': minor
'@hollware/astro': minor
'@hollware/nuxt': minor
---

The preview of the draft of one entry is a preview like the one of a ChangeSet: `preview_entry` (MCP) and the admin's "Open on the site" make a link with a ticket that opens once, and its session reads the published site with the entry's latest revision over it, until the entry is deleted. The admin's frame opens its own link with `hollware-embed=1`: its POST sets no cookie and the session travels in `hollware-session` for that page only, `private, no-store` with no referrer. `redeem` answers `changeset` or `entry`.
