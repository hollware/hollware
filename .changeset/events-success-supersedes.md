---
'@hollware/server': patch
---

A successful completion supersedes an abandonment: an event that reached every subscriber is delivered, listed among no failed deliveries and sent again by no one, even when a dead letter gave up on it while a copy of its message was still delivering, and the next message of a deferred event completes it without sending it again.
