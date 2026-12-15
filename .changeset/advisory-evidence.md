---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/admin': minor
---

Evidence on a ChangeSet, for the person who decides on it: `record_evidence` records what a check found at the snapshot `get_changeset` gives, and `list_evidence` lists it with its producer, as its credential proves it, whether that producer is independent of everyone who changed the ChangeSet, the model its client claimed, its coverage and whether it is still current. Evidence goes stale once the ChangeSet, what the site publishes, its definition or the build of Hollware moves, or its grant is revoked, and it approves, activates and publishes nothing. An owner of the admin issues an agent a grant to review one ChangeSet waiting for review: it reads and records evidence on that ChangeSet only, at that generation, and ends once the ChangeSet changes. The admin shows the evidence, who changed the ChangeSet, records a person's check and issues that grant.
