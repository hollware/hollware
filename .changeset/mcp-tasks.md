---
'@hollware/server': minor
---

`/mcp` declares the tasks extension of MCP 2026-07-28 (`io.modelcontextprotocol/tasks`). A client that declares it in a request gets a copy of `create_content_version` as a task: `resultType: 'task'`, with the id of its receipt as `taskId`, read with `tasks/get` (`working` with its step and retries, then `completed` with the answer of the tool, `failed`, or `cancelled`) and cancelled with `tasks/cancel`, which runs `cancel_operation`. A task id gives no authority: `tasks/get` and `tasks/cancel` check, on every request, that the caller ran it with the scopes it needs or holds `site:owner`, and answer any other id as an unknown task. A task lives as long as its receipt, 90 days. A client that does not declare the extension gets `preparing` and the receipt, as before, and `-32021` from the `tasks/*` methods.
