---
'@hollware/core': patch
'@hollware/server': minor
---

A scheduled activation keeps only what the person approved (the generation, its hash, the review and the base), and at its time the cron plans it again and checks it with the contracts of then, as an activation now does: a contract that fails then ends it failed as `blocked`. The site's object no longer has an alarm: the cron runs every scheduled activation within a minute of its time, as it does scheduled publishes. `publishAt: null` cancels only the activation scheduled for the generation it names.
