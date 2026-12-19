---
'@hollware/server': patch
---

The cron's outbox sweep, delivering without a Queue, counts only the events it delivered before its site changed.
