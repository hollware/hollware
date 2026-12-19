---
'@hollware/server': patch
---

The cron's outbox sweep, delivering without a Queue, counts an event only once every subscriber received it; with a Queue, it counts the unsent rows it handed to the Queue and marked sent.
