---
'@hollware/server': patch
---

A dispatch checks, before each subscriber, before it completes or gives up on the event and in the write that does, that the Worker still delivers by the definition the site holds and that the site is not in the trash; when either changed, or the version cannot be read, it keeps the deliveries it made and the event waits instead of being retried, from the Queue and from the sweep of the cron trigger.
