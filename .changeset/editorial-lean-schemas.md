---
'@hollware/server': patch
---

The tools of `/mcp/editorial` list their input without what only validates (lengths, patterns, bounds, defaults, `additionalProperties: false`), and an id with its prefix (`ent_…`): their definitions weigh about a fifth less. Every call is still checked against the whole schema, and one that breaks a limit is refused as before.
