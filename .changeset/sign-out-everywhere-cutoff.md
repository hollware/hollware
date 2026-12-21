---
'@hollware/server': minor
'@hollware/admin': minor
---

Signing out everywhere ends earlier admin sessions and stops their renewals and scheduled writes. Other connected apps retain their grants. If KV is unavailable during migration, requests with older unclassified grants can fail temporarily. Retry after recovery. Hollware records admin clients in D1 and clears closed grants in bounded background batches.

If the public URL changed, set `HOLLWARE_PREVIOUS_ADMIN_ORIGINS` to the former origins separated by spaces before deploying. Keep the original OAuth KV namespace. Loading the admin configuration imports the former callback registrations into D1. D1 records the import for that origin list once each former origin has a registration; until then the admin configuration answers `X-Hollware-Admin-Migration: retry`. Signing out everywhere repeats the check for registrations that arrived late. Remove the variable after verifying both callback registrations for each former host in D1.

Run both database migrations before deploying. If KV is unavailable, Hollware retains the unresolved origins in D1 and retries before acting on unmarked grants or advancing their cleanup.
