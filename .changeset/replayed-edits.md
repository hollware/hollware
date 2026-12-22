---
'hollware': patch
---

Keep an edited export on its original revision when a replayed import finds a newer edit on the site. Report a conflict before saving the new base.

Validate Markdown before uploading assets, accept all exported media formats and send large files directly to the asset endpoint. Report localized alt text differences without applying them to live assets during ChangeSet imports.

Preserve existing asset identifiers from older installations, recheck local bytes before upload and publish each reordered draft at the version returned by its move.
