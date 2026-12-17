---
'@hollware/core': patch
'@hollware/server': patch
'@hollware/admin': patch
---

`get_operation` gives the answer of a change to who ran it, to an owner and to who holds the scopes it needs; to others it says who ran what and when, with `withheld` in place of the answer, and the activity of the admin says so too. The answer of `revoke_grant` is only for who ran it and an owner. An agent woken for one review reads only the answers of what it ran.
