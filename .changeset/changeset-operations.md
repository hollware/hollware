---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/admin': minor
'hollware': minor
---

ChangeSets: create_changeset opens one, get_changeset reads it, list_changesets lists them and abandon_changeset drops an open one. The same over the ops binding, `hollware changeset` and a ChangeSets page in the admin. Migration 0048 adds the table changesets.
