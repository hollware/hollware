---
'@hollware/core': minor
'@hollware/server': minor
---

`set_menu`, `delete_menu`, `set_recipe`, `set_layout` and `set_block_type` take `proposal`: to make a change that `get_changeset` marks stale again over the live one, give `revision` the live revision and `proposal` the revision the ChangeSet had as you read it. A change made meanwhile in the ChangeSet answers conflict instead of being overwritten. Without `proposal`, a stale change is not reconciled.
