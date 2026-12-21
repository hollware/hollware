---
'@hollware/admin': patch
'@hollware/server': patch
---

Check links against the pages readers follow in copied content versions and grouped reviews, including when the original page moves or goes offline. Keep fallback redirects when a move removes a more specific one. Show layout read errors in the admin's selected language.

Confirm warnings across the group together. Keep a request for one page separate from a larger pending review. Check the identity of the restored site before serving original files and backups.

Store daily backups under `backups/<site>@<created_at>/<date>.json` in R2. Old files remain intact outside automatic retention. Verify their site identity before copying them to the matching prefix to restore listing and downloads.

Before switching Workers, verify which legacy dates belong to each creation against the historical site records. In this checkout run `node scripts/adopt-backups.ts --config <config> <site> <created_at> <date>...` with a dedicated Wrangler config pointing at the remote DB and remote BACKUPS (or MEDIA) bindings. Review the dates and repeat with `--apply`. It checks the active D1 creation and the backup site and timestamp, copies only to absent keys and leaves originals untouched. Repeat for any backups written during the rollout. Old backup files do not record the site creation, so never assign them from the date alone. Manage their retention separately.
