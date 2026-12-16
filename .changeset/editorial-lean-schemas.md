---
'@hollware/core': patch
'@hollware/server': patch
---

The tools of `/mcp/editorial` list their input without what only validates (lengths, patterns, bounds, defaults), and an id with its prefix (`ent_…`), the described `item` of `get_change` too: their definitions weigh about a fifth less. Every call is still checked against the whole schema, and one that breaks a limit is refused as before.
