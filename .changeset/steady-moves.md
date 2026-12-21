---
'@hollware/server': patch
'@hollware/admin': patch
---

Protect published links during moves and show all blocking references in ChangeSet previews. Refresh removed and recreated sites after a restore, recover queued events, and retry incomplete semantic results. Stop grant cleanup at its deadline. Keep a saved edit when an older read arrives late. Recheck layouts before editing and offer a retry when the admin cannot read the account. Honor the server's retry delay and cancel pending retries on sign-out or site changes. Load search and event handlers on demand and skip building the RPC context on cache hits. Read a named translation revision once per write.
