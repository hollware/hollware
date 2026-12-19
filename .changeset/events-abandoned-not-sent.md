---
'@hollware/server': patch
---

An abandoned event is sent to no subscriber, by the Queue or by the sweep of the cron trigger, until a person sends it again: a copy of its message that arrives after it was abandoned no longer delivers it.
