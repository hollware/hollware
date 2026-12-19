---
'@hollware/server': patch
---

Each dispatch of an event carries its generation, which sending the event again advances (SiteStore migration 42, `outbox.generation`). The dead letter of an earlier dispatch abandons nothing once a person has sent the event again: it neither stops the new dispatch from being delivered nor marks a delivered one abandoned.
