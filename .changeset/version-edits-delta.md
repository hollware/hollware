---
'@hollware/server': patch
---

`update_content_version`, `set_content_version_alias` and `delete_content_version` refuse only the problems of the definition they add: a default layout another collection already holds broken no longer blocks them.
