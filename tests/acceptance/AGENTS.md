# Acceptance

Each stage's suite runs on the built Workers: the playground and the example site in process (`tests/acceptance/v0.1/support/harness.ts`), and a project under `wrangler dev` (`tests/acceptance/v0.1/support/project.ts`). A test is named after the criterion it proves.

## Guarantees of 2.0

The ChangeSets of phase 1 run on a site that keeps its content in its SiteStore (`tests/acceptance/v2.0/support/suite.ts`), from an agent over MCP and a person of the admin over `/v1/ops`. "An agent cannot break your site" holds for an agent without `content:publish`, `schema:admin` or `site:owner`: an owner who gives one of them to an agent lets it change the site on its own.

- AC-2.0-1: an agent changes five entries and a redirect in a ChangeSet, and every read of the site, over RPC and its pages, stays as it was.
- AC-2.0-2: no agent approves, activates or rolls back, even with the owner's own token and every scope; only a person of the admin does, signed in as `auth.decideWith` asks.
- AC-2.0-3: a contract that fails now blocks the activation of an approved ChangeSet, which writes nothing.
- AC-2.0-4: a change to the ChangeSet, or anything the site publishes after the approval, voids it, and the activation answers void.
- AC-2.0-5: a scheduled activation does not run once the site published something before its time, and the audit says why.
- AC-2.0-6: of twenty activations at once one puts the whole ChangeSet live in one release, and other approvals go void.
- AC-2.0-7: a rollback brings every read back to the release, publishes after it included, but `BOOKKEEPING` of `tests/acceptance/v2.0/support/site.ts`, and the history lists both.
- AC-2.0-8: a preview link opens once and shows every page the ChangeSet changes to that browser only (`tests/acceptance/v2.0/preview.test.ts`).
- AC-2.0-9: an agent without `content:publish` goes through every operation it may write with, and every read of the site stays as it was, but `BOOKKEEPING`.
- AC-2.0-10: the release of a ChangeSet names the generation and the hash its approval names.
- AC-2.0-11: every page a ChangeSet changes is served, once it goes live, as its preview showed it (`tests/acceptance/v2.0/preview.test.ts`).
- AC-2.0-12: a scheduled activation fails as blocked under a contract that fails at its time, as an activation then would.
- AC-2.0-13: an approval names the generation, hash and base the person saw, and answers conflict once the ChangeSet or the site moved since.
- AC-2.0-15: taking a page off the site, directly or in a ChangeSet, names the published pages that link to it before anything changes.
- AC-2.0-16: a draft that names another translation group changes nothing the site publishes, and a ChangeSet that puts a new group live moves the entry and its translations to it (`tests/acceptance/v2.0/translations.test.ts`).
- AC-2.0-17: purging an entry that was in an activated, an abandoned and an open ChangeSet takes it out of them and voids the open one's approval, and the backup holds the editorial site, no entry a ChangeSet created, and the open ChangeSet apart (`tests/acceptance/v2.0/purge-backup.test.ts`).
- AC-2.0-18: a ChangeSet of twelve entries of 48 KB, over the cap of one answer of MCP, is read a page at a time and each entry whole, over MCP.
- AC-2.0-19: a ChangeSet whose approval the site voided by publishing one of its entries is rebased over MCP, approved again and goes live with both changes.
- AC-2.0-20: an agent reads the outline of an entry and one section of it over MCP, changes that section alone in a ChangeSet, and once it goes live a site reads that section over RPC and HTTP with the release that put it live, the other sections keeping their ids (`tests/acceptance/v2.0/partial-reads.test.ts`).
- AC-2.0-21: `where` answers unavailable until the cron fills the index, then filters what the site publishes alike over MCP, RPC and HTTP, and follows a ChangeSet that goes live and its rollback (`tests/acceptance/v2.0/field-index.test.ts`).
- AC-2.0-22: a ChangeSet that moves an entry the site moved elsewhere since names the place both moved when rebased over MCP, keeps its own once the agent settles it, and puts the entry there once approved again.
- AC-2.0-23: an export edited outside Hollware goes back with `hollware import`: an unedited file writes nothing, an edited section changes alone and every section keeps its id, the import writes its manifest again so the directory is edited and imported once more, a change of the site since the export is reported in conflict and not written over, and `--changeset` leaves the site as it was (`tests/acceptance/v2.0/cli-export.test.ts`).
- AC-2.0-24: `where` and `orderBy` in the preview of a ChangeSet filter and order what it would publish, its items over what the site publishes, before the cron fills the index and after (`tests/acceptance/v2.0/field-index-preview.test.ts`).

## Guarantees of 2.1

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

## Guarantees of 2.2

Menus run on the site of 2.0 (`tests/acceptance/v2.2/menus.test.ts`): a menu is part of the site's definition, set over MCP in a ChangeSet and read by a site over RPC and HTTP.

- AC-2.2-1: a menu an agent sets in a ChangeSet is read by no site until a person puts the ChangeSet live, and then over RPC and HTTP in each locale, an entry link by the title and path of its page in that locale.
- AC-2.2-2: a ChangeSet that unpublishes an entry a live menu links answers blocked, with the item, at its review and its activation.
- AC-2.2-3: a menu another ChangeSet put live first makes the ChangeSet that set it stale, whose review answers conflict, and a rollback of that release serves the menu as it was.
- AC-2.2-4: a menu leads to the path an entry moves to with no change of its own, and the preview of a ChangeSet shows the menu the ChangeSet sets, which the site does not serve.
- AC-2.2-5: unpublishing an entry a live menu links answers blocked, with the item, and the entry stays published.
- AC-2.2-6: a locale of the site's `localeFallbacks` with no entry gives a site, over RPC and HTTP, the entry, the path and the listing of the locale it falls back to, with `fallbackFor` and `locales`; a listing leaves out a fallback the locale translates, `fallback: false` reads the locale alone, and so does an agent over MCP unless it asks (`tests/acceptance/v2.2/locales.test.ts`).
- AC-2.2-7: a translation records the revision of its source it was made from: it is behind, over MCP and for a site, only once the source publishes other sections or fields, which `compare_translation` names, until it is saved with `translatedFrom` naming what the source publishes; a draft of the source counts for nothing, and so does a source that had no revision when the translation was written, until its next save; `get_changeset` lists with each entry the translations the ChangeSet would leave behind (`tests/acceptance/v2.2/translations.test.ts`).
- AC-2.2-8: a token of `content:read` and `content:write` made before the fine scopes reaches every operation that writes it reached before, and a token of `menus:manage` alone sets a menu, lists only `set_menu` and `delete_menu` among the writes, and is refused every other write as `insufficient_scope`; each fine scope does one thing of its primitive and is refused another, `resolve_item` and `port_change` take `entries:write` too, `versions:manage` makes only a private version, and `schema:admin` does what its fine scopes do (`tests/acceptance/v2.2/scopes.test.ts`).
- AC-2.2-9: every receipt names its actor, the model its client claimed with the issuer of that claim, and digests of its input and result; another principal's key never replays it (`tests/acceptance/v2.2/provenance.test.ts`).
- AC-2.2-10: a ChangeSet holds at most 1,000 entries, a site keeps 200 ChangeSets open, 50 agents and 100 active grants, and a member 50 personal tokens; one more answers `limit_reached`, while a site over a limit keeps changing what it has (`tests/acceptance/v2.2/limits.test.ts`).
- AC-2.2-11: a person issues a grant to an agent in the admin, never over MCP; it writes only the entries of its collections and paths, in ChangeSets of its agent, as `insufficient_scope` otherwise, within a budget it answers `over_budget` past, until it expires or is revoked; each receipt names it, on behalf of that person (`tests/acceptance/v2.2/grants.test.ts`).
- AC-2.2-12: a menu a ChangeSet saves twice stays fresh and goes live, a ChangeSet that deletes it over that change is stale and answers conflict at its review, and a rollback brings the menu back at a revision it never had.
- AC-2.2-20: a recipe and a collection's layout set in a ChangeSet lay out no entry until it goes live, then each entry over RPC and HTTP (`tests/acceptance/v2.2/recipes.test.ts`).
- AC-2.2-21: a recipe changed first by another ChangeSet is stale, its review answers conflict, and a rollback lays out with the recipe as it was.
- AC-2.2-22: deleting a recipe a layout names is blocked, a script as a link is refused, and a preview leaves out a link whose field is unsafe.
- AC-2.2-23: a token of `layouts:manage` alone sets a recipe and is refused every write but those of recipes and layouts.
