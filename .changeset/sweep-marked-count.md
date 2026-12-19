---
'@hollware/server': patch
---

The cron's outbox sweep counts only the unsent events it marked sent, so an event purged meanwhile is not counted.
