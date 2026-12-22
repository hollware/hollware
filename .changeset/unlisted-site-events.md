---
'@hollware/server': patch
---

Stop sending an abandoned event of a site gone from D1 while its store still holds it to the queue again after 30 days, which no restore reaches back past: the consumer acknowledges it and logs `event_dropped`.
