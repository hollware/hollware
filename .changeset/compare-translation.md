---
'@hollware/core': minor
'@hollware/server': minor
---

`compare_translation {id, against, changeset?}` tells what changed in the source of a translation since the revision it was made from: each section added, removed, changed or moved, by the section hashes the store keeps, each field that differs, and `aligned`. `translationOutdated` compares a translation with what its source publishes, or will publish once scheduled, by the same hashes, so a draft of the source no longer marks its translations outdated, over MCP or for a site, and a source published again with the same sections and fields marks none; read with a ChangeSet, it compares with what the ChangeSet would publish.
