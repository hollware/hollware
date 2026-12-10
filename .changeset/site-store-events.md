---
'@hollware/server': minor
---

The events of a site live where it keeps its content: its outbox, deliveries and agent runs are read and written in its SiteStore when the site is placed there, while the grants of its agents stay in D1, which no longer ties a grant to its review by a foreign key.
