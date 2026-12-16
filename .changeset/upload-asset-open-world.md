---
'@hollware/server': patch
---

`upload_asset` says it reaches the open web (`openWorldHint`), as it downloads the `url` it is given, and over MCP it has 30 s, like the other operations that do.
