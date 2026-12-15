---
'@hollware/core': patch
'@hollware/server': patch
---

The MCP endpoint takes a request body of 4 MiB at most and answers 413 above it. `upload_asset` says so: its `data` carries about 3 MB of a file over MCP, and a larger file goes to `PUT /v1/assets` or up in parts through `POST /v1/uploads`.
