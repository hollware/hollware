---
'@hollware/core': minor
---

A site's definition holds its menus by name, which the operations of menus write: `storedMenu` reads one, a flat list of items with a stable `mni_` id, a depth, a label per locale and a link to an entry, a path or a URL; `buildMenuTree` nests them for a reader of one locale, with the title of a linked page for a label it lacks, and leaves out an item it cannot serve with the items below it. `menuInput`, `SiteMenu` and `SiteMenuItem` are what a site reads.
