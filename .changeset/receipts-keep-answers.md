---
'@hollware/core': patch
'@hollware/server': patch
---

`get_operation` gives the answer of a change to who ran it, to an owner and to who holds the scopes it needs; to others it says who ran what and when, with `withheld` in place of the answer. The answer of `revoke_grant` is only for who ran it and an owner, and an agent whose grant is for one review reads the answers of what it ran.
