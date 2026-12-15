---
'@hollware/server': patch
---

Every call of an operation, over MCP, HTTP, HollwareOps or the cron, crosses one boundary that authorizes every scope of its spec, a broad scope counting for the fine ones it implies, parses its input, checks its output and writes its line of the activity log. A scheduled publish whose token no longer writes entries is cancelled as denied, as one that no longer publishes is.
