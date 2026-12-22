---
'@hollware/server': patch
---

A Worker whose lazy chunks import each other no longer loses operations, answering 400 to `set_menu` or 500 to `/mcp`: the registry of every operation and the tools of `/mcp/editorial` are built on their first call, not while their module is evaluated, and no module of the Worker imports one that imports it back, as the checks of a token and the read of a ChangeSet's generation sit in modules of their own.
