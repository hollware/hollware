---
'@hollware/server': patch
---

The cron's outbox sweep, delivering without a Queue, counts an event only once every subscriber received it; with a Queue, it counts the events it handed to the Queue.
