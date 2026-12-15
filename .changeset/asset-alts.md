---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/admin': minor
---

An image has an alt per locale: `update_asset` with `locale` sets the alt the entries of that locale read where an image has no alt of its own, in `asset_alts` of version 26 of the site store's schema, while the default locale keeps the alt itself. `get_entry` and `list_entries` give an image the alt of the entry's locale, in its HTML, its document and `images`, and a read cache drops what it kept the moment one changes. The asset `get_asset`, `list_assets` and `upload_asset` answer carries `alts` and `sha256`, and a backup carries the alts. `altIn(asset, locale)` of `@hollware/core` picks the alt of a locale. The Images page of the admin edits the alt of each locale.
