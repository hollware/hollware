---
'@hollware/server': patch
---

A dead letter abandons an event only while one of its subscribers is still undelivered, and a failure that a delivery of another copy of its message superseded is not retried, so an event is never both delivered and abandoned. A dispatch checks before each subscriber that the event is still at its generation and not abandoned, and stops once a person sent it again.
