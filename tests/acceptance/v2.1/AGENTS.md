# Guarantees of 2.1

Content versions run on the site of 2.0 (`tests/acceptance/v2.1/support/suite.ts`): a family of collections is one collection to an agent and a site, named by `contentVersion`.

- AC-2.1-1: enabling versions on a collection changes no URL: every `resolvePath` and `getEntry` answers as before, plus `contentVersion`, and a write over MCP that names no version is refused.
- AC-2.1-2: a page a version lacks answers `not_found` over `resolvePath` and `getEntry`, with `alternates`: where the other public versions have it.
- AC-2.1-3: an unlisted version stays out of search and listings and is read by its path or its key; a private one is refused over RPC and HTTP and served in a preview.
- AC-2.1-4: the cursor of a listing of one version answers `invalid_input` on another.
- AC-2.1-5: a version archived with `update_content_version` answers `archived` over MCP to every operation that writes one of its entries, in place or in a ChangeSet, while it is still read.
- AC-2.1-6: `create_content_version` copies 120 published pages of a version in steps of its site's alarm, resumes after a step that throws, keeps each pageKey and section id, and stays out of every read until it is ready, when its receipt succeeds.
- AC-2.1-7: a ChangeSet that publishes a page of 7.x, makes it supported, moves `stable` to it and deprecates 2.x goes live in one activation, leaves the site as it was until then, redirects the clean paths of the old default that the new one lacks to their version, and its rollback brings all of it back.
- AC-2.1-8: deleting a version over MCP leaves each of its paths redirecting (301), to the page of another version with the same pageKey or to a path, while its entries leave every read and search, and the default version is refused.
- AC-2.1-9: `restore_content_version` brings the pages of one version back to a release, leaves what another version published since as it is, and is refused to an agent.
- AC-2.1-10: `compare_content_versions` over MCP lists the pages of a copied version that only one side has, the page edited in it with the section added and the field changed, and pages through the identical ones, where a fix applies as is.
- AC-2.1-11: `port_change` over MCP carries a fix of one version to two others in one ChangeSet: it merges into the one that kept the section, waits with its conflict in the one that changed it, `request_review` answers `unresolved` until `resolve_item` settles it, and the approved ChangeSet puts the fix live in both.
- AC-2.1-12: `hollware export --content-version` writes one version and records it in _export.json, an export without it of a collection with versions is refused with its versions, and the import of that export, edited, writes to that version only and leaves the other as it was (`tests/acceptance/v2.1/cli-export.test.ts`).
