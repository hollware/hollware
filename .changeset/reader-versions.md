---
'@hollware/admin': patch
'@hollware/server': patch
---

Check links against the pages readers follow in copied content versions and grouped reviews, including when the original page moves or goes offline. Keep fallback redirects when a move removes a more specific one. Show layout read errors in the admin's selected language.

Confirm warnings across the group together. Keep a request for one page separate from a larger pending review. Check the identity of the restored site before serving original files and backups.

Store daily backups under `backups/<site>@<created_at>/<date>.json` in R2. Old files remain intact outside automatic retention. Verify their site identity before copying them to the matching prefix to restore listing and downloads.
