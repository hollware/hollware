---
'@hollware/server': patch
---

A dead letter completes, instead of abandoning, an event whose every subscriber has a recorded delivery, as when the Worker that delivered it stopped before completing it.
