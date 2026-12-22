---
'@hollware/server': patch
---

A Worker whose lazy chunks import each other no longer loses operations, answering 400 to `set_menu` or 500 to `/mcp`: the registry of every operation and the tools of `/mcp/editorial` are built on their first call, not while their module is evaluated, and no module of the Worker imports one that imports it back, as the checks of a token and the read of a ChangeSet's generation sit in modules of their own. The check of the build follows what a module runs while it is evaluated into the functions it calls on the spot, the callbacks it hands to a call, the methods of its objects it calls and the constructors of its classes, but not into a callback run later: by `then`, `catch` or `finally`, a timer, `queueMicrotask`, the handler of a `Proxy`, or the server's own `lazily`, recognised by the shape of its declaration. Any other function, of the chunk or imported, counts as running what it is handed on the spot.
