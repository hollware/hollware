---
'@hollware/core': patch
'@hollware/server': patch
---

The Worker starts with 6 KiB less, as the validator of JSON Schema loads with the first write, and a schema that repeats an `$id` is answered as a problem of the structure, at its path.
