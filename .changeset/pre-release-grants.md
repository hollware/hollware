---
'@hollware/server': patch
---

Grants and the upgrade from 2.1 are closer. A review grant, or a grant bound to collections or paths, reads nothing over the read API (`/v1/...`), which answers from the whole site: 403 `insufficient_scope`. A grant asks for the review only of a ChangeSet of its agent that holds nothing outside it, and ends no other member's review. The upgrade keeps the generation of every ChangeSet, so an approval and a scheduled activation made with 2.1 stay valid; it holds a menu deletion of 2.1 stale, to reconcile, since what it deleted is unknown; and it records who is known to have written each ChangeSet before, with the rest unknown, so no evidence is independent of an author it cannot see. The cleanup of operations keeps a grant that evidence was recorded under, so revoked evidence stays revoked, and a site store checks the expiry of a grant at its own time as a change commits, not the time the change was sent.
