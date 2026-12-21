---
'@hollware/server': patch
---

Connected apps and personal tokens keep working after a sign-out everywhere: Hollware checks whether a grant belongs to the admin only when the admin cutoff decides, reads D1 before KV, and no longer reads KV for an app connected after the cutoff. A grant of a client D1 already records as the admin is refused during a KV outage instead of answering 503. Repeated sign-outs during an import keep each former origin once. A cleanup queued behind a pending import still runs while KV is unavailable.
