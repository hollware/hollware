---
'@hollware/server': minor
---

A session records whether its person opened it with a passkey, and the admin's grant carries it: approving a ChangeSet takes a person signed in to the admin with a passkey, and refuses agents, tokens, other apps and sessions opened another way or before this release. `/v1/ops` answers `insufficient_scope` with 403.
