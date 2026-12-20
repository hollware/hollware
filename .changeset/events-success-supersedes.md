---
'@hollware/server': patch
---

The notes of 2.3.1 that an abandoned event is sent to no subscriber until a person sends it again, and is delivered only while no dead letter gave up on it, were wrong: a successful completion supersedes an abandonment, so an event that reached every subscriber is delivered, listed among no failed deliveries and sent again by no one, even when a dead letter gave up on it while a copy of its message was still delivering, and the next message of a deferred event completes it without sending it again.
