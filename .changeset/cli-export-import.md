---
'hollware': minor
---

`hollware export` writes _export.json beside the Markdown, which holds no ids: by file, the entry id, the version and revision exported, `schemaVersion`, the SHA-256 of the file, `fieldHashes` and the sections (none with `--published` or `--assets`). `hollware import` of such a directory into the same site sends nothing for a file as exported, writes an edited one with `update_draft` at the version exported, so its sections keep their ids, and reports an entry the site changed since as `in conflict` without writing over it, with a summary of created, updated, unchanged and in conflict. `--changeset <id>` writes into an open ChangeSet, for a person to review and activate. `create_draft` and `update_draft` carry an `idempotencyKey` derived from their input, so running an import again writes nothing twice.
