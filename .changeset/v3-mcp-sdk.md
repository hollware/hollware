---
'@hollware/server': patch
'hollware': patch
---

MCP runs on `@modelcontextprotocol/server` and `@modelcontextprotocol/client` 2.6.0. A request whose parameters do not match the schema of an MCP method answers `-32602` instead of `-32603`, validation errors stop after ten issues per list, and the Host and Origin checks of the SDK match without regard to case.
