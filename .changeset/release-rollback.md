---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/admin': minor
---

`rollback_release` brings what a site publishes back to a release, whole, in one guarded step: every entry and redirect changed since goes back, publishes made outside a ChangeSet included, and the site publishes a release of kind `rollback`; a later release is a target too. Only a person signed in to the admin with a passkey rolls back. `list_releases` and `get_release` let agents read the releases and what each changed.
