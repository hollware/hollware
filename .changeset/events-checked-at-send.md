---
'@hollware/server': patch
---

A dispatch checks the site and the event again once a request is signed or an agent's grant is minted, right before it calls the subscriber, revoking that grant when the site moved and deferring the event, logged, when it cannot read it, and decides whether to retry from one read of the event and its deliveries, so a copy that completed the event meanwhile asks no retry.
