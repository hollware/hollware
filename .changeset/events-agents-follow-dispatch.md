---
'@hollware/server': patch
'@hollware/core': patch
'@hollware/admin': patch
---

Giving up on a `review.requested` event marks failed, in the same write, every review agent it did not reach, also when no attempt was recorded, and only while that dispatch is still the event's; a delivery that then supersedes the abandonment queues them again, keeps their comments, and is written in the activity log as `event.deliver`.
