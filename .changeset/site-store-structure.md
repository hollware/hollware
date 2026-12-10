---
'@hollware/server': minor
---

The structure of a site in its SiteStore changes there first: the depth of its entries is checked, its version moves and its `site.changed` event is written in one batch of the object, and the definition and version are then copied to D1, where the registry reads them, with the change recorded in `site_changes`.
