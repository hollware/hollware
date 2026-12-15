---
'@hollware/core': minor
'@hollware/server': minor
---

A site reads a menu with `getMenu(site, name, { locale, contentVersion })` of `Hollware` and `HollwarePreview`, and over HTTP at `GET /v1/site/menus/:name`: the items a reader of the locale follows, nested, each link to an entry at the path the entry has now, in the version the link is pinned to, else in `contentVersion` when its collection has it, else in the stable one; an item whose page cannot be served there is left out, with the items below it. It answers `not_found` for a menu the site lacks, and `tags`: `site`, the entry tag of each linked page and the group tag of its translations, so that the webhook of a page that moves or is published again purges it. A preview of a ChangeSet reads the menus it sets.
