---
'@hollware/server': patch
---

The read and preview entrypoints answer with the read handlers alone, and the site store imports its writes on the first write: the registry of every operation loads on the first call of MCP, the HTTP gateway, the cron or HollwareOps, so an isolate that only reads over RPC never evaluates it. The startup modules of the playground go from 195.86 to 141.16 KiB gzipped.
