---
'@hollware/core': minor
'@hollware/server': minor
---

Taking a published entry off the site no longer leaves the published pages that link to it or name it broken: unpublish, schedule_unpublish, a review that unpublishes, a new slug in move_entry and the activation of a ChangeSet run the contracts of those pages again as if it were gone, answer blocked on an error and needs_acknowledgement on a warning, and name them in referrers; get_changeset names them too.
