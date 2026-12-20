---
'@hollware/server': patch
---

A message of the events Queue whose generation is not a whole number, or whose abandonment is not true or false, is dropped, and an abandonment that fails is retried alone while the other messages of its batch are still delivered or deferred.
