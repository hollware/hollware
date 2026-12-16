---
'@hollware/server': patch
---

A publication is refused as a conflict when the layout or recipe its verdict read changed before it was written, so a ChangeSet that goes live meanwhile cannot leave it bound to a field its collection lacks. `restore_content_version` refuses, as a conflict, to bring back a publication whose recipe now binds a field its version lacks.
