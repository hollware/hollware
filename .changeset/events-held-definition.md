---
'@hollware/server': patch
---

A dispatch checks, before each subscriber and before it completes the event, that the Worker still delivers by the definition the site holds and that the site is not in the trash; when either changed, it keeps the deliveries it made and the rest of the event waits, from the Queue and from the sweep of the cron trigger.
