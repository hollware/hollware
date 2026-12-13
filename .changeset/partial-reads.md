---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/client': minor
---

`get_entry`, `getEntry` over RPC and the read API read part of an entry: `fields` answers only those fields of the frontmatter, and the body without it; `sections` only the sections named, their Markdown, their part of the document and their html, sliced from what the revision stores, with no parsing; `outline` the id, heading, level and hash of each section and no body. An id the revision has not is the error `unknown_section`, which names the ids it has. A read of what is published names the release the site publishes in `release`, and the version of the schema of the revision. `@hollware/client` takes the same options, and `createHollware`'s `getEntry` answers `sections`, `release` and `schemaVersion`. The MCP instructions lead an agent to read the outline, then the section it edits. The reparse of the cron moves the node ranges of the sections to the document it parses again.
