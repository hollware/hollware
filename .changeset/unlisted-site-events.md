---
'@hollware/server': patch
---

Stop sending an abandoned event of a site gone from D1 while its store still holds it to the queue again after 30 days, which no restore reaches back past: the consumer acknowledges it and logs `event_dropped`.

A first deferral time in the future counts from the moment the message is read, so a clock skew cannot extend the 30 days.
