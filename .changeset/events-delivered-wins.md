---
'@hollware/server': patch
---

An event whose every subscriber was delivered is delivered even when its dead letter gave up on it meanwhile, and a dispatch that stopped before reaching them all completes nothing. Migration 43 leaves queued every event the earlier release had handed to the Queue, so a message sent before the upgrade still delivers it to the subscribers it had not reached.
