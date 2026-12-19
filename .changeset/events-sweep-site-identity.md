---
'@hollware/server': patch
---

The cron trigger's sweep of unsent events, with no Queue, stops once the site it delivers by is trashed or read again while it checks its version, instead of delivering the next events by the site it had. An event of the dead-letter queue that waits for its site goes back to the Queue marked to be abandoned, and is abandoned, not delivered, once its site is back.
