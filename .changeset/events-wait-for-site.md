---
'@hollware/server': patch
---

The consumer of the events Queue, and of its dead-letter queue, acks a message only once its event was delivered or marked abandoned, or once Hollware has no site of its id. In every other case, a site in the trash or not yet read, a version it is behind or cannot read, the message goes back to the Queue for a minute later, and a dead-letter batch whose first read of the sites fails is retried by the Queue: the events of a site in the trash wait until it is restored and then go out, and an event of a purged entry is dropped, as its row is gone.
