---
'@hollware/server': patch
---

Every write a dispatch of an event makes holds only while the event is still at that dispatch's generation: marking it sent, abandoning it and recording an attempt of a subscriber. A message of a dispatch a person sent the event again past sends nothing, and a late attempt neither marks the new dispatch sent nor undoes a delivery: a failure never clears one that succeeded.
