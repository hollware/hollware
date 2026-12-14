---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/admin': minor
---

`port_change` carries the change a revision made to a page of one version of the content to the same page, by pageKey and locale, of other versions, in one ChangeSet: a three-way merge by sections and fields, with the revision before it as the base and the target as the ChangeSet has it, else as the site publishes it, else its latest revision; the page keeps its place. A page that merges is written in the ChangeSet; one where the version changed the same part otherwise waits there, unwritten, and `get_changeset` shows it under `port` with its conflicts until `resolve_item` settles it, part by part as a rebase. `request_review` and `activate_changeset` answer `unresolved` while a port waits. Versions without the page come back in `missing`, archived ones in `archived`, and pages that have the change already in `unchanged`. The admin carries a revision of the history of an entry to the versions picked, into an open or a new ChangeSet, and settles a port where it settles a rebase.
