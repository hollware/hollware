---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/admin': patch
---

`set_menu`, `delete_menu` and `get_menu` change and read the menus of a site in an open ChangeSet. `set_menu` takes the name of a menu, the revision it read (`0` for a new one) and its items, each at a depth, with a label per locale and a link to an entry, a path or a URL, or none for a heading; it keeps the id of each item it read, gives a new one an `mni_` id, and answers `recorded` with the revision, `unchanged`, `conflict` with `currentRevision` once the menu moved, or `invalid` for a label in a locale the site lacks, an item with no label in the default locale but an entry link, a link to an entry the ChangeSet does not publish and a menu over the limits. `delete_menu` records its deletion. `get_menu` answers a menu as stored, as the site has it or as a ChangeSet has it, and resolved for a locale and a content version: each item a reader follows with its href, an entry link at the path of the same page in the version it is served from, and the ids of the items left out, with why. `get_changeset` lists the menus a ChangeSet changes, each `stale` once the live menu moved past the revision it was set at; `describe_site` names the menus of the site; `update_site` keeps them, and answers `invalid` to a definition that would change them. The admin's API calls the three operations.
