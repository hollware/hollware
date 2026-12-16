---
'@hollware/server': patch
---

Each structure write carries to the directory of sites the version and the definition it committed, never what the store holds by then, so writes that overlap record each change at its own version and a copy that started between them is no longer stranded.
