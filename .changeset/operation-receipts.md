---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/admin': minor
---

Every change of a site, over MCP, `/v1/ops` or the `HollwareOps` binding, leaves the receipt of its operation, written in the same batch as what it changes: every operation that changes a site takes an optional `idempotencyKey` and answers `receipt: { id, key, replayed }`. A retry with the same key and the same input answers what the first answered, `replayed: true`, and runs nothing again; the same key with another input answers the error `conflict` (409 over HTTP); a retry of a refused or failed one runs again. `get_operation` reads a receipt by its id or its key, and `list_operations` lists them, newest first. Publications, the journal of production, releases and scheduled activations point to the operation that wrote them, and the cron drops receipts after 90 days. SiteStore migration 19 adds the table `operations` and drops `activation_receipts`, with the `replayed` of `activate_changeset` and `rollback_release`. The admin's Activity page lists the operations and what each answered in a tab of their own, apart from the log.
