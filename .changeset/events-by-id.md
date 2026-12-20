---
'@hollware/server': patch
---

Each change of an event's dispatch finds the event by its id and generation, through the index of its id, however many events the outbox keeps.
