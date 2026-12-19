---
'@hollware/server': patch
'@hollware/core': patch
'@hollware/admin': patch
---

Giving up on a `review.requested` event marks failed, in the write that gives its dispatch up, every review agent it did not reach, also when no attempt was recorded, and no agent when the dispatch was already given up; a delivery recorded for a failed agent queues it again in the same write and keeps its comment, a new attempt no longer shows a failed agent as queued before it succeeds, and an event delivered after it was given up is written in the activity log as `event.deliver`.
