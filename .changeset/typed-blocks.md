---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/client': minor
---

Block types: a site's definition holds `blocks`, components with a JSON Schema of their props, their slots and the collections they stand in, changed in a ChangeSet with `set_block_type` and `delete_block_type` and read with `get_block_type` and `describe_site`. The `components` contract checks each block's props and where it stands. Hollware keeps an id for every block beside each revision, kept through edits, rebases, ports, the copy of a content version, activation and the reparse of the cron; `get_entry` with `blocks` answers them over MCP, RPC and HTTP, and `getEntry(..., { blocks: true })` in the client. A change of a block type that breaks published entries answers what it breaks (`affected`), and `migrate_blocks` proposes, in the ChangeSet, the migration of each entry from the revision it publishes, never rewriting a draft or another ChangeSet's revision; the review and the activation are blocked until every broken entry has its migration.
