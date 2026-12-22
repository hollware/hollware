---
'@hollware/server': patch
'@hollware/admin': patch
---

Connected apps and personal tokens keep working after a sign-out everywhere: Hollware checks whether a grant belongs to the admin only when the admin cutoff decides, reads D1 before KV, and no longer reads KV for an app connected after the cutoff. A grant of a client D1 already records as the admin is refused during a KV outage instead of answering 503. Repeated sign-outs during an import keep each former origin once. A cleanup queued behind a pending import still runs while KV is unavailable. A former origin whose admin registration only D1 holds counts as imported, so the import stops answering retry. The account page marks admin grants from what D1 records, without KV, and revokes an app connected after the cutoff without KV. An earlier app a KV outage keeps it from classifying is listed as not classified yet (`admin: null`) with its revoke disabled until KV answers again; it imports pending origins at most once per request and reads the admin registrations of D1 once. Only a KV failure moves a pending import behind the other cleanups; a run that runs out of time keeps its place.
