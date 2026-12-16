---
'@hollware/server': patch
---

A grant for the review of a ChangeSet reaches HTTP only over MCP and `POST /v1/ops/:name`: every other route, the read API, the original of an asset and backups included, answers it 403 `insufficient_scope` before it reads anything. A review grant whose row holds no snapshot of its review is refused when its token is checked.
