---
'@hollware/astro': patch
---

The loaders keep the ids of blocks only with `blocks`, even when a reader answers them unasked, and the build-time loader stores an entry again when only those ids changed.
