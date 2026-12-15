---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/admin': minor
---

`list_asset_usages` lists every use of an asset: in what an entry publishes, in its later draft and in the items of open ChangeSets, with the entry, its content version and locale, where the reference sits as a JSON pointer, whether it is an image, a link or another field, its section, its own alt and the alt readers get, and the uses counted by state. An entry in the trash and an abandoned or activated ChangeSet are left out. `update_asset` answers `usages`: the uses with no alt of their own, which the new alt reaches at once. The Images page of the admin shows where each file is used, and says how many uses a change of its alt reaches.
