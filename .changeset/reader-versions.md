---
'@hollware/admin': patch
'@hollware/server': patch
---

Check links against the pages readers follow in copied content versions and grouped reviews, including when the original page moves or goes offline. Keep fallback redirects when a move removes a more specific one. Show layout read errors in the admin's selected language.

Confirm warnings across the group together. Keep a request for one page separate from a larger pending review. Check the identity of the restored site before serving original files and backups.

Store daily backups under `backups/<site>@<created_at>/<date>.json` in R2. Old files remain intact outside automatic retention. Verify their site identity before copying them to the matching prefix to restore listing and downloads.

Required upgrade steps for each site with legacy backups, including sites in the trash

1. Before switching Workers, compare the site's D1 `created_at` with historical site records. Select only dates you can attribute to that creation. The legacy format does not record the creation. Leave ambiguous objects isolated for manual recovery.
2. In this checkout run `node scripts/adopt-backups.ts --config <config> <site> <created_at> <date>...` with a dedicated Wrangler config pointing at remote DB and remote BACKUPS (or MEDIA) bindings. Check the output against your inventory. The script verifies the D1 timestamp, site and backup dates without changing the site's trash status.
3. Repeat with `--apply` and verify the copies before switching Workers. It keeps existing destination keys and original files. Repeat for any backups written during the rollout. The new Worker only lists and serves scoped backups. Manage retention of the old prefix separately after verifying the migration.
