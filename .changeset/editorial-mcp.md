---
'@hollware/server': minor
---

MCP has an editorial profile at `/mcp/editorial`, with its own OAuth resource: nine tools that read the site, open a ChangeSet, write up to 25 patches in it under one idempotencyKey, check it and hand it to a person. Each patch runs as its operation, with its scopes, grant and audit; a retry of a batch runs only what did not go through. `/mcp` keeps every operation as it was.
