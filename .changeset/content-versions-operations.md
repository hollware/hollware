---
'@hollware/core': minor
'@hollware/server': minor
'@hollware/admin': minor
---

A collection with versions is one collection to an agent and a site: every operation takes and answers it by its family's name with an optional `contentVersion`, a key, or on a read an alias (`stable` when not given). A write names the key of a version, never an alias; a version that is unknown, still preparing, or private to a read of what is published answers the new error code `unknown_content_version` (404 over HTTP). `describe_site` shows a family once, with the schema of the version asked for and its `contentVersions`. `enable_content_versions` (`schema:admin`) makes a collection the first version of its family under `stable` without changing a URL, and the admin's page of a collection does it too.
