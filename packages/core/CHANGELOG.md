# @hollware/core

## 1.16.0

### Minor Changes

- [#179](https://github.com/hollware/hollware/pull/179) [`27b5881`](https://github.com/hollware/hollware/commit/27b5881ecf2e528d83f331178a0d9d90d7558dc8) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `activate_changeset` puts an approved ChangeSet live, whole, as a release: `{ id, generation, idempotencyKey? }`, for a person of the admin signed in with a passkey with `content:publish`. One batch checks the ChangeSet is still open at the approved generation, the site still at the activation the approval saw and the review still its last decision, then publishes every entry of it (born entries join the site, moves rewrite their descendants and leave redirects), writes a `changeset` release after a `genesis` one when the site had none, and marks the ChangeSet `activated` with its `releaseId` and `activatedAt`. It answers `activated` with the release and the entries whose newer draft of the site it replaced (`replacedDrafts`), or `not_found`, `not_open`, `not_approved`, `void`, `blocked`, `conflict` or `taken`, and writes nothing then. A retry with the same key (by default `<id>:<generation>`) answers what went live, `replayed: true`. Migration 0057 adds the table `activation_receipts`. The admin's ChangeSets page puts an approved one live, and `hollware changeset get` prints when one went live.

- [#175](https://github.com/hollware/hollware/pull/175) [`8955214`](https://github.com/hollware/hollware/commit/89552142c148ba0782d4e1c8a12cb372ffd6d1aa) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `get_changeset` gives `base`: what the site publishes as the ChangeSet was read, as `{ releaseId: null, activationSeq }`. `activationSeq` counts the changes to what the site publishes (a publish, an unpublish, a move and its redirect, an asset, a published entry that joins another translation) and only rises; drafts and ChangeSets never move it. An approval of a ChangeSet will name it, and be void once it moves. `hollware changeset get` prints it.

- [#186](https://github.com/hollware/hollware/pull/186) [`a1ccd6e`](https://github.com/hollware/hollware/commit/a1ccd6eeedc70cb57809c0be8f65535295e86eb0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An approval holds only for the hash it approved: a ChangeSet whose entry goes to the trash or comes back moves to its next generation, so its approval goes void and its activation answers void; an entry born in a ChangeSet is not trashed from outside it. A release of a ChangeSet names the generation and the hash that went live.

- [#186](https://github.com/hollware/hollware/pull/186) [`a1ccd6e`](https://github.com/hollware/hollware/commit/a1ccd6eeedc70cb57809c0be8f65535295e86eb0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `approve_review` of a ChangeSet names in `seen` the generation, the hash and the base the person read, and answers conflict once the ChangeSet or the site moved since; `rollback_release` names in `seen` the base the person read, and answers conflict once the site published since. `list_releases` answers the base of the site now. The admin sends what it showed.

- [#182](https://github.com/hollware/hollware/pull/182) [`e60c592`](https://github.com/hollware/hollware/commit/e60c592d80f7229798432121af84cd246de68539) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin shows a ChangeSet whole: what each entry changes with its diff and verdict, its generation and base, its review and approval, and only the actions its state and the person allow, saying why a button is off; it asks for a review, approves, sends back, puts it live now or at a time, cancels the time, and goes back to a release after naming what the releases it undoes changed. Each change of `get_release` gives its last known `path` and the `entry` it is now (collection, locale, slugs and title), so a release names pages, not ids. `/v1/admin/me` says whether the person signed in with a passkey.

- [#176](https://github.com/hollware/hollware/pull/176) [`d79ffdb`](https://github.com/hollware/hollware/commit/d79ffdb4d60228b279c366530388aa6d44d3fa7c) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `request_review` takes a `changeset`, instead of `id` and `version`: it asks for the review of the ChangeSet at its generation, after its contracts pass. `approve_review` on it answers `approved` and publishes nothing: the approval records the generation, its hash and the activation of what the site publishes, and answers `conflict` when the ChangeSet changed since it was asked. `request_changes` and `reject_review` decide it too, each decision numbered, and abandoning the ChangeSet cancels its pending review. `get_changeset` gives the pending `review` and the `approval`, valid until the ChangeSet or what the site publishes changes, then void with `changed` or `production_moved`. `hollware changeset get` prints the approval.

- [#164](https://github.com/hollware/hollware/pull/164) [`a457824`](https://github.com/hollware/hollware/commit/a45782456d392c9cdeafe69b7c57e7f5d66b0391) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `create_draft`, `update_draft`, `get_entry` and `validate` take a `changeset`: a draft written there is born or revised only in that ChangeSet, the site keeps its own head, and its contracts run on the site as the ChangeSet has it. `get_changeset` lists the entries the ChangeSet changes.

- [#166](https://github.com/hollware/hollware/pull/166) [`2a9f102`](https://github.com/hollware/hollware/commit/2a9f102bd87cd04c7f6ce4374975fef26c58442b) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A ChangeSet has a generation, one more with each change made in it, and `get_changeset` gives the SHA-256 of what it does at that generation: the same changes give the same hash on any runtime. `generationHash` computes it, and `hollware changeset get` prints both.

- [#165](https://github.com/hollware/hollware/pull/165) [`7a9c45d`](https://github.com/hollware/hollware/commit/7a9c45d1a4e1683ca43291b9786d3f2612696651) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `move_entry`, `unpublish` and `list_redirects` take a `changeset`. A move there gives an entry without children another slug or parent inside the ChangeSet, with `content:write`, and plans the redirect of an entry ever published; an unpublish there makes the entry a draft inside it once none of its children stays live; `list_redirects` lists the redirects the ChangeSet adds. The site keeps its paths and its published entries until the ChangeSet goes live, and contracts see the ChangeSet's paths and drafts.

- [#163](https://github.com/hollware/hollware/pull/163) [`fcdcef8`](https://github.com/hollware/hollware/commit/fcdcef80e81c2ed977dea18f1a1741c829f301ef) Thanks [@sergioazoc](https://github.com/sergioazoc)! - ChangeSets: create_changeset opens one, get_changeset reads it, list_changesets lists them and abandon_changeset drops an open one. The same over the ops binding, `hollware changeset` and a ChangeSets page in the admin. Migration 0048 adds the table changesets.

- [#189](https://github.com/hollware/hollware/pull/189) [`a98e7ca`](https://github.com/hollware/hollware/commit/a98e7cadf998786bcabd7f4ec95d028d65beeefe) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `get_changeset` answers a page of the entries a ChangeSet changes, each with what it does and how many errors and warnings its contracts find, with `total` and a `nextCursor` bound to the generation (an older one answers `conflict`); `item` reads one entry whole, with its published and proposed Markdown, the diff and the verdict. `get_release` pages its changes the same way. A campaign over the cap of one MCP answer is read whole. The admin lists a ChangeSet's entries a page at a time and loads each one's diff when opened.

- [#169](https://github.com/hollware/hollware/pull/169) [`ab7fe98`](https://github.com/hollware/hollware/commit/ab7fe98547735188bc40869d8b26870c5b75feb0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - preview_changeset makes a link to the site as an open ChangeSet would make it. The link opens once, on the url of the site, and gives a session that the new `HollwarePreview` entrypoint reads the candidate with, until the ChangeSet changes or an hour passes.

- [#167](https://github.com/hollware/hollware/pull/167) [`2c5a07c`](https://github.com/hollware/hollware/commit/2c5a07c44af303681b22d7b64dba1ecb5e5cff99) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `get_changeset` says, for each entry, what the ChangeSet does to it (`created`, `edited`, `moved`, `unpublished`), the path it moves it from, the Markdown the site publishes and the one the ChangeSet gives it with the unified diff between them, and the verdict of its contracts checked again on the site as the ChangeSet has it now.

- [#172](https://github.com/hollware/hollware/pull/172) [`248ce5d`](https://github.com/hollware/hollware/commit/248ce5d70a7605df5c6bcf903aa03593e0fff5ce) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The preview of the draft of one entry is a preview like the one of a ChangeSet: `preview_entry` (MCP) and the admin's "Open on the site" make a link with a ticket that opens once, and its session reads the published site with the entry's latest revision over it, until the entry is deleted. The admin's frame opens its own link with `hollware-embed=1`: its POST sets no cookie and the session travels in `hollware-session` for that page only, `private, no-store` with no referrer. `redeem` answers `changeset` or `entry`.

- [#185](https://github.com/hollware/hollware/pull/185) [`7b4957a`](https://github.com/hollware/hollware/commit/7b4957a572cdb7e8d3017477d9b8a6aa63f16855) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A person of the admin approves, puts live and rolls back however they signed in: a passkey, Google, GitHub or another provider. `auth.decideWith` asks for some ways only, such as `['passkey']`. Sessions record how their person signed in (`sessions.method`, migration 0060). Moving a published entry, its place among siblings included, and changing the alt of an image take `content:publish`, as both change the site at once; the admin marks every token and app with `content:publish` as publishing without review. The MCP instructions lead an agent through a ChangeSet to a person.

- [#181](https://github.com/hollware/hollware/pull/181) [`fb2f98c`](https://github.com/hollware/hollware/commit/fb2f98c669f17310293b173d89545b372f2dbcf1) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `rollback_release` brings what a site publishes back to a release, whole, in one guarded step: every entry and redirect changed since goes back, publishes made outside a ChangeSet included, and the site publishes a release of kind `rollback`; a later release is a target too. Only a person signed in to the admin with a passkey rolls back. `list_releases` and `get_release` let agents read the releases and what each changed.

- [#178](https://github.com/hollware/hollware/pull/178) [`a654a5b`](https://github.com/hollware/hollware/commit/a654a5b6603cd002e3af6cba1d079de372ec27ef) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Production keeps a journal: every change to what a site publishes, an entry's published revision, path, place or translation group and every redirect, is written to `production_changes` with its before, its after and the activation it raises, in the same trigger that raises it; drafts and ChangeSets write nothing. A site's `releases` and its pointer, `sites.release_id`, are there for the activation of a ChangeSet to write, and both tables are append-only. The base that `get_changeset` gives, and that an approval keeps, names the release the site publishes (`releaseId`, null before its first activation). A ChangeSet can be `activated`. A person is kept while a review of a ChangeSet still names them, as it is in any other site or the old D1 copy of a moved one. D1 migration 0056 and the site store's tenth version.

- [#174](https://github.com/hollware/hollware/pull/174) [`a0a397e`](https://github.com/hollware/hollware/commit/a0a397e20aeb81329c6c3db7c07ff09e6b58890f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The preview token of one entry (`hw_prv_…`) is gone, with its `hollware_preview` cookie: every preview, of a ChangeSet or of the draft of an entry, opens with the ticket of a link for a session. `getEntry` and `resolvePath` take no `preview` option over the binding, the read API takes no `?preview=` and no `hollware-preview` header, `makePreviewToken` and `verifyPreviewToken` leave `@hollware/core`, and `previewRedirect`, `previewCookieClear`, `exchangePreviewLink`, `previewTokenFromCookie`, `embeddedPreviewToken` and `PREVIEW_COOKIE` leave `@hollware/client`, `@hollware/react` and `@hollware/vue`. A page reads a preview with `createHollware({ preview }).forRequest(request)`; `getEntry` takes no `request` and no `preview`. Astro's `hollwarePreview` needs its `{ site, preview }`, and `Astro.locals.hollwarePreview` and the `preview` filter of `getLiveEntry` are gone.

- [#187](https://github.com/hollware/hollware/pull/187) [`89e67d1`](https://github.com/hollware/hollware/commit/89e67d1d87a9913c5ed836882069cccafd3ec3dd) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Taking a published entry off the site no longer leaves the published pages that link to it or name it broken: unpublish, schedule_unpublish, a review that unpublishes, a new slug in move_entry and the activation of a ChangeSet run the contracts of those pages again as if it were gone, answer blocked on an error and needs_acknowledgement on a warning, and name them in referrers; get_changeset names them too.

- [#180](https://github.com/hollware/hollware/pull/180) [`4a19791`](https://github.com/hollware/hollware/commit/4a197911bd18cf1abfb984a61a26c2a1281c38cd) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `activate_changeset` takes `publishAt`: an approved ChangeSet is checked and planned now and put live at its time, in the name of the person with a passkey who scheduled it, and answers `scheduled` with its job. Scheduling again moves the time, `publishAt: null` cancels it (`cancelled`), and a time that has passed activates now. The job waits in the site's store (`activation_jobs`, migration 0058): the site's object runs it with its alarm, and the cron runs any due job the alarm missed, for a site in D1 too; both write it through the guarded batch of an activation, so it goes live once, and a job whose ChangeSet or site moved before its time ends failed with why. `get_changeset` gives the `scheduled` activation, and the cron audits each run as `schedule.activate`. Anonymizing a person cancels the activations they scheduled.

### Patch Changes

- [#186](https://github.com/hollware/hollware/pull/186) [`a1ccd6e`](https://github.com/hollware/hollware/commit/a1ccd6eeedc70cb57809c0be8f65535295e86eb0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A scheduled activation keeps only what the person approved (the generation, its hash, the review and the base), and at its time the cron plans it again and checks it with the contracts of then, as an activation now does: a contract that fails then ends it failed as `blocked`. The site's object no longer has an alarm: the cron runs every scheduled activation within a minute of its time, as it does scheduled publishes. `publishAt: null` cancels only the activation scheduled for the generation it names.

## 1.15.0

### Minor Changes

- [#156](https://github.com/hollware/hollware/pull/156) [`0e24d52`](https://github.com/hollware/hollware/commit/0e24d52d91294b55eea43773173af9cccbd154a0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A write to a site whose content is moving to its SiteStore answers `unavailable` (HTTP 503, `Retry-After: 60`) rather than `internal`: the write was not applied, and the same call works again once the move ends.

## 1.14.0

### Minor Changes

- [#136](https://github.com/hollware/hollware/pull/136) [`46c9fab`](https://github.com/hollware/hollware/commit/46c9fabc910c2e99a783a50ea0b88ad5c5b65369) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Checks an agent can trust, and answers that cost fewer tokens.

  - `validate` checks a file without `id` as a new entry, so a slug or a translation group another entry holds is an error (`unique-slug`, `unique-translation`), as `create_draft` would refuse it; with `id`, as a change to that entry. The admin, the auditor and `hollware import` pass the id.
  - A new always-on contract, `asset-exists`: an `asset:ast_…` reference of the frontmatter or the body that names no asset of the site is an error, with its path and line.
  - `describe_site` lists the contracts every collection has once, in `site.contracts`; a collection's `contracts` holds only its own. With `collection`, it describes that collection alone.
  - `list_entries` and `search` take `fields`, to answer only those fields of each entry's frontmatter.

## 1.13.4

### Patch Changes

- [`861ca7b`](https://github.com/hollware/hollware/commit/861ca7bedeedab6ef6e331081333f8fd4372a9e8) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Dependencies up to date: `@cfworker/json-schema` 4.1.7 in `@hollware/core`, `@cloudflare/workers-oauth-provider` 1.4.0 in `@hollware/server`, and `cross-spawn` 7.1.2 under the `hollware` CLI, past GHSA-ghv9-86vm-4v8m.

## 1.13.3

No changes in this release.

## 1.13.2

No changes in this release.

## 1.13.1

No changes in this release.

## 1.13.0

### Minor Changes

- [#126](https://github.com/hollware/hollware/pull/126) [`4a9953d`](https://github.com/hollware/hollware/commit/4a9953d4f52a5e598d5989e881132a7b757b2933) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The rule `reserved-slugs` of the catalog, and `contracts.reservedSlugs` in a config, keep an entry off the slugs a collection may not take, such as the paths a site serves from its own code: `{ "rule": "reserved-slugs", "params": { "slugs": ["blog", "demo"], "reason": "the site serves them" } }`. A draft with one of them is saved with the error, and it cannot be published until its slug changes. The admin shows the error in Spanish too.

## 1.12.0

No changes in this release.

## 1.11.0

### Minor Changes

- [#122](https://github.com/hollware/hollware/pull/122) [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Comark 0.9.2 parses the Markdown. Braces in the middle of prose, `Use {x} here`, stay in the text instead of being taken as attributes and reported as left out; braces that end an element are still attributes, and still reported. Formatting writes such braces escaped, `\{x}`, which reads the same. Linkify is registered as Comark's own plugin, with fuzzy links off as before. Every stored revision names Comark 0.8.1, so the reparse rebuilds them with 0.9.2; the documents of the shared fixtures are the same.

- [#122](https://github.com/hollware/hollware/pull/122) [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Two people, or a person and an agent, can work on one entry without losing each other's changes. The admin beats `POST /v1/admin/presence` every 15 seconds while an entry is open (and when its tab comes back), which keeps who has it open (migration `0040_presence.sql`, rows of a person kept 45 seconds, forgotten after two minutes or when they leave) and answers the version and author of its latest revision. The editor shows the others as avatars; when someone saves a newer version, it loads it when nothing is unsaved, and otherwise offers to combine. A save that meets a newer version, by a person or an agent, combines the two by lines against the version that was opened: what does not clash joins on its own, and a clash opens both sides to keep one's own or theirs there.

- [#122](https://github.com/hollware/hollware/pull/122) [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Reads give each entry its public `path`: `getEntry`, `listEntries`, `getTranslations`, `search` and the references of an entry, over RPC, HTTP and MCP, by the route of its collection in its locale, or `null` without one. A site builds its sitemap and hreflang links without repeating its routes.

- [#122](https://github.com/hollware/hollware/pull/122) [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A preview of a page that reads several entries shows the draft of the previewed one and the published version of the others, instead of no entry. A link with `hollware-embed=1`, which `POST /v1/admin/preview` gives as `embedUrl`, renders the page in place for the admin's live preview: the token reaches that request alone, with no cookie, `no-store`, `Referrer-Policy: no-referrer` and, in `@hollware/nuxt` with `hollware.url`, `frame-ancestors` of Hollware. The admin page lets the origins of the sites be framed.

  The headers of an embedded preview hold for every answer of the site, its error pages included: Nitro answers an error with `X-Frame-Options: DENY` after every hook, which left the live preview blank, and now a missing page or a refused token shows in the pane as the site answers it, framed by Hollware alone and never cached.

  The live preview follows the writing without a reload. `POST /v1/admin/preview/document` answers what an unsaved Markdown makes, as the site reads it (images resolved), and saves nothing. In the admin's frame, `@hollware/nuxt` says it is ready (`PREVIEW_READY_MESSAGE`) and takes an entry from its parent window (`PREVIEW_ENTRY_MESSAGE`) in place of the one the page read with the same id; it also keeps the page's scroll when the pane reloads it. A site without this reloads after each save.

- [#122](https://github.com/hollware/hollware/pull/122) [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `publish` takes `publishAt` with `group`: the entries are checked now, wait as scheduled, and the cron publishes them in one step at that time, all of them or none, so the translations of a page go live together.

- [#122](https://github.com/hollware/hollware/pull/122) [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A collection may be a singleton (`singleton: true`): one entry per locale at most, such as a home page or the settings of a site. A second `create_draft` in a locale is refused with its fix. Its routes are fixed paths without `:slug` (`{ en: '/', es: '/es/' }`), which links, `resolvePath` and preview links find, or there are none. `describe_site`, `get_structure`, `set_collection` and `update_site` carry the flag, and a stored definition without it is no singleton.

### Patch Changes

- [#122](https://github.com/hollware/hollware/pull/122) [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `stringifyBody` and the canonical Markdown write the props of a component inline however many it has, instead of a `yaml [props]` block that the parser does not read.

## 1.10.1

No changes in this release.

## 1.10.0

No changes in this release.

## 1.9.0

No changes in this release.

## 1.8.0

### Minor Changes

- [#113](https://github.com/hollware/hollware/pull/113) [`6bc1ba3`](https://github.com/hollware/hollware/commit/6bc1ba39cfdd554a36414cb842b1097d51b50625) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Nested entries. A collection with `nesting: { maxDepth }` (2 to 10) lets an entry have a parent of its collection and locale: `create_draft` takes `parent`, and `move_entry` moves an entry, with its descendants, under another parent or to another place among its siblings. An entry's path holds the slugs of its ancestors in place of `:slug`, so `/help/billing/refunds/` is the entry `refunds` under `billing`. Slugs stay unique in a collection and locale: `resolvePath` (RPC, and `GET /v1/resolve?path=`) answers the entry a path names, or the path it has now for an older one. `getNavigation` answers a tree, and `get_entry` the ancestors of an entry for breadcrumbs. A child is published only with its ancestors; an entry with children is neither unpublished (now, on schedule or in a review), trashed nor deleted for ever, and one whose parent is in the trash is not restored, but after its siblings. Every write that changes the tree checks it whole in the same D1 batch, against the depth the site's definition has then, and is retried when another write got there first, so writes at the same time never leave it broken. A move keeps a redirect from the old path of the entry and of each published descendant, and a link to an old path is reported by internal-links-resolve. A preview token resolves no draft but its own. A collection's depth is never set below the deepest entry it has.

## 1.7.0

No changes in this release.

## 1.6.0

### Minor Changes

- [#96](https://github.com/hollware/hollware/pull/96) [`22066b4`](https://github.com/hollware/hollware/commit/22066b4dc9257329fb9caba4179e643ba3acfdf7) Thanks [@fforres](https://github.com/fforres)! - A site takes videos (MP4, WebM) and PDFs besides images, kept as they arrive, up to the new `maxBytes` of its media setting (100 MB by default, up to 5 GB). `PUT /v1/assets?filename=…&alt=…` streams the body of the request to R2 as it arrives, so the size of a file is bounded by that setting and the plan of the zone, not by the memory of the Worker; `upload_asset` streams a URL that declares its `Content-Length` the same way. Assets are served with `Range`, so a video seeks, and a link in Markdown may name an asset: `[the policy](asset:ast_…)`. Images stay at 10 MB, what Cloudflare Images converts. The CLI exports and backs up videos and PDFs with the images.

- [#97](https://github.com/hollware/hollware/pull/97) [`a166b61`](https://github.com/hollware/hollware/commit/a166b61169538916ecb4364c98a337e21066c8b1) Thanks [@fforres](https://github.com/fforres)! - A file larger than one request carries goes up in parts of 50 MiB, each streamed to R2 as it arrives: `POST /v1/uploads` with its filename, alt and bytes, `PUT /v1/uploads/<id>/parts/<n>` for each part, then `POST /v1/uploads/<id>/complete` with the etags, which makes the asset as `PUT /v1/assets` does; `DELETE /v1/uploads/<id>` aborts it. Only the person who started an upload may continue it, and the cron trigger aborts an upload left unfinished for 24 hours.

## 1.5.1

No changes in this release.

## 1.5.0

### Minor Changes

- [#98](https://github.com/hollware/hollware/pull/98) [`9725c1d`](https://github.com/hollware/hollware/commit/9725c1ddb7f4fcb12c8aa1d9a85ebf2a22a2c3b6) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Two roles join owner, editor and author: an admin runs the site and its people with every scope of an owner but the new `site:owner`, which names, changes and removes owners, deletes and restores sites, reads backups, purges entries and anonymizes people; a reviewer reads and comments. A site may let reviewers in through `access.autoProvision`.

  Invitations are mailed: with a `send_email` binding `EMAIL` of Cloudflare Email Service and `HOLLWARE_EMAIL_FROM`, an invitation that names an address goes to it in the inviter's language, its link is shown to nobody, and the address of whoever accepts it is verified. Without them, or when the mail fails, the admin shows the link as before. An invitation can be renewed with a new link, an expired one stays listed until it is renewed or revoked, and a second invitation of an address or one of a member is refused.

  Every account of a person has an address. An invitation names one, in the admin, in `POST /v1/admin/invitations` and in `hollware invite --email`, and the account made from it keeps it, verified when Hollware mailed the link or when the person signs in with it through a provider. `hollware init` and `npm create hollware` ask for `--owner-email`.

  A person of this Hollware accepts an invitation to another site with the passkey they have, from the setup page, instead of making a second account. In the admin a reviewer reads entries without an editor, and what a person sees follows their scopes.

  Migration `0032_roles_and_invitations` rebuilds `members`, `invitations` and `auth_challenges`. Tokens of an owner made before it carry no `site:owner`: make a new one for `hollware backup` and the site's deletion.

## 1.4.0

No changes in this release.

## 1.3.0

### Minor Changes

- [#89](https://github.com/hollware/hollware/pull/89) [`ac0553d`](https://github.com/hollware/hollware/commit/ac0553d353d78ecba792d2bbf3731c87a69b52d0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `admin: { path: '/' }` in the config puts the admin at the root of the Worker's origin, such as `https://admin.example.com/`, instead of `/admin/`: its pages answer at `/`, `/entries`, `/reviews`, `/images`, `/settings` and `/callback`, `/admin/…` redirects there with a 301, and its files stay under `/admin/assets/`. The admin's OAuth client is now kept by its redirect URI, so after this release each person signs in to the admin once more.

## 1.2.0

No changes in this release.

## 1.1.0

### Minor Changes

- [`b4d307a`](https://github.com/hollware/hollware/commit/b4d307ace92e54fe19be97b3ce40e8184fe3ccbf) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin and the sign-in pages show Hollware's flame as their icon (`favicon.ico`, `favicon.svg`, `apple-touch-icon.png`). `admin: { favicon: 'https://…' }` in `hollware.config.ts` shows another image: the Worker serves it from its own origin at the same paths.

- [#85](https://github.com/hollware/hollware/pull/85) [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Agents plug into a site with least privilege: a site declares `agents` that hear its events through a signed webhook or a service binding, each with a grant (`hw_agt_`) of an hour that acts as an agent member and dies with its review; the scopes `review:read` and `review:comment` (implied by `content:read` and `content:write`), `review.requireAgents` with `agents_pending` and an owner's `override` on approve_review, each review's `agents`, `verifyAgentEvent`, `hollwareAgentClient` and `api/agents.json`.

- [#85](https://github.com/hollware/hollware/pull/85) [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A collection may declare `navigation: { groupBy, groups, orderBy }`: a string or enum field that groups its entries, the groups in order (an enum's own order when none are given), and a number field that orders each group before the title. `getNavigation(site, collection, { locale })` answers the published entries of a locale arranged that way, with their title, description, path and order, over RPC, `GET /v1/:collection/navigation` and the client (`HollwareReader.getNavigation`, `createHollware().getNavigation`). A collection without one is a single group by title; more than 1,000 published entries in the locale are refused. The `docs` preset groups by `section` and orders by `order`. `@hollware/nuxt` adds `useHollwareNavigation` and `/_hollware/navigation/:collection`, `@hollware/vue` `useHollwareNavigation`, and `@hollware/astro` `hollwareNavigation`.

- [#85](https://github.com/hollware/hollware/pull/85) [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400) Thanks [@sergioazoc](https://github.com/sergioazoc)! - People sign in through Google, Microsoft, GitHub, any OpenID Connect provider or Cloudflare Access, with passkeys optional. `auth: { providers: [...], passkeys }` in the config lists the providers, each client secret by the name of its Worker secret; a Microsoft tenant must be one directory (`common`, `organizations` and `consumers` are refused). An account signs in by its provider and subject; its verified email links it to the person who has it, accepts an invitation sent to that address, or makes the person a member of a site whose new `access.autoProvision` lets in that address or its domain. An unverified email links nothing. The account page lists the accounts of providers and adds passkeys, and the last passkey goes when an account of a provider signs the person in. An invitation takes an address (`email` of `POST /v1/admin/invitations`, `hollware invite --email`), `hollware init --owner-email` gives the owner theirs, `hollware doctor` says which secret of a provider the local project lacks, and `npm create hollware` takes `--auth <kind>` with its credentials.

- [#85](https://github.com/hollware/hollware/pull/85) [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A review can hold several entries. `request_review` takes `group` (more entries to publish) and `unpublish` (published entries to take off the site), and `publish` without `content:publish` turns its `group` into one review; an entry is in one pending review at most, and asking with one that another review holds answers `conflict` with that `review` and the `failedEntry`. `approve_review` publishes and unpublishes every entry of the review in one step, all or none, but those in its new `exclude`, and answers the new outcome `conflict` with `failedEntry` when one moved since; a new revision of any of its entries cancels the whole review. The new tool `get_review` (`content:read`) reads a review with each entry: what is published, what is proposed and the unified diff between them (`unifiedDiff` of `@hollware/core`, three lines of context). `comment_review` takes `entryId` and `lines` to comment on an entry of the review or on lines of its proposal, and comments answer both. `list_reviews` answers how many entries each review holds (`items`), and the events of a review carry them (`items`). Migrations `0029_review_items.sql` and `0030_review_items_backfill.sql` add the table `review_items`, give each review of before its one entry, and add the anchor of a comment. The admin shows every entry of a review with its diff, lets you leave some out of the approval, approves them all at once, and takes comments on an entry and its lines.

- [#85](https://github.com/hollware/hollware/pull/85) [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Another Worker of the same account runs any operation, or speaks MCP, over a service binding to the new `HollwareOps` entrypoint, with no check of Host or Origin and always as a personal token (`hw_pat_…`): its site, scopes and the actor of the activity log come from the token, and a read token or a revoked one is refused as `unauthorized`, a new error code. Export it from the project's Worker with `export class HollwareOps extends hollware.HollwareOps {}` and type the binding with `HollwareOpsRpc`. `@hollware/client` adds `createOpsClient({ binding, token })`, whose `call(name, input)` is typed by the operation.

- [#85](https://github.com/hollware/hollware/pull/85) [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `list_entries` takes `changedSince`, an ISO 8601 time: only the entries changed at or after it, in the same order. `hollware promote --from <url> --to <url>` copies what one Hollware publishes to another (staging to production) as drafts there, in one grouped review that also unpublishes what the source no longer publishes; `--publish` publishes instead. A state file (`.hollware/promote-<from>-<to>.json`) keeps where it stopped, so the next run reads only what changed; an entry changed in the destination since the last promotion is still promoted, with a comment on it in the review that shows the difference. The images the entries show are copied when the destination lacks them. `--dry-run` prints the plan and writes nothing.

## 1.0.0

### Major Changes

- [`b47f74a`](https://github.com/hollware/hollware/commit/b47f74aefaf518df6cc95b8cf9f33388b488cd22) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Hollware 1.0: from this release on, a minor or patch version keeps working everything an agent, a site, a script or a project built against an earlier 1.x: the MCP tools with their scopes and schemas, the read API at `/v1`, the RPC entrypoint `Hollware`, the events of webhooks, the CLI's commands and flags, every package's exports, and the migrations already shipped. Every package of Hollware takes this version. See "Versions and stability" in the docs.

- [#73](https://github.com/hollware/hollware/pull/73) [`42df9fb`](https://github.com/hollware/hollware/commit/42df9fb82477bec5b80385bd1b853f68d89092db) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The public API of 1.0 loses 54 values that nothing outside their own package used and no page of the docs names: constants, defaults and helpers internal to how Hollware works. Every type stays, as the names of what remains. Code that imported one of them takes the value from what uses it, or asks for it in an issue:

  - `@hollware/agents`: `AGENTS_CLIENT`, `ALLOWED_TOOLS`, `AUDIT_STATE`, `auditDue`, `capped`, `DailyLimitReached`, `DEFAULT_MODEL`, `kvMemory`, `LAST_AUDIT`, `reportOf`, `ROLES`, `slugOf`, `workersAiModel`
  - `@hollware/astro`: `createSource`
  - `@hollware/client`: `isPreviewToken`, `PREVIEW_COOKIE_MAX_AGE`, `previewCookie`
  - `@hollware/core`: `ASSET_SCHEME`, `assetIdIn`, `AUDIT_ACTOR_KINDS`, `AUDIT_OUTCOMES`, `CHUNK_LIMITS`, `componentDefinitionData`, `DEFAULT_AUDIT`, `DEFAULT_BACKUPS`, `DEFAULT_MAX_MARKDOWN_BYTES`, `DEFAULT_MEDIA`, `defineOperation`, `describeContract`, `describedSchemaOf`, `ERROR_CODES`, `IDENTITY_AUDIT_ACTIONS`, `IMAGE_FORMATS`, `listAssets`, `MEDIA_FORMATS`, `PERSONAL_TOKEN_PREFIX`, `PREVIEW_SECRET_MIN_LENGTH`, `PREVIEW_TOKEN_PREFIX`, `PREVIEW_TTL_SECONDS`, `READ_TOKEN_PREFIX`, `routesFor`, `ruleDefinition`, `SITE_KEY_PATTERN`, `sizesOf`, `updateAsset`, `webhookDefinition`, `WORDS_PER_MINUTE`
  - `@hollware/nuxt`: `ROUTES`
  - `@hollware/server`: `defineHandlers`, `MAX_BOUND_PARAMETERS`, `OPERATION_TIMEOUT_MS`, `OUTPUT_CAP_BYTES`
  - `create-hollware`: `USAGE`
  - `hollware`: `createWranglerRunner`

### Minor Changes

- [`84d96fd`](https://github.com/hollware/hollware/commit/84d96fdbfe0527c5aae28b52d2d5045c8ec69354) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Setting Hollware up from an agent: `hollware init` and `hollware token create` take `--token-file <path>` (mode 0600, refused when the file exists unless `--force`) and print its path instead of the token, and `create-hollware` passes it through. `--json` on `create-hollware`, `init`, `token create`, `invite` and `doctor` prints one JSON object and nothing else. `hollware dev` starts the project's local server, waits for `/health` and stays in the foreground until SIGINT or SIGTERM (`--detach` and `--stop` run it in the background), and `hollware mcp-config` prints the `claude mcp add` line or the JSON block of Claude Code, Cursor and VS Code, which name `HOLLWARE_TOKEN` and never the token. The output of `init` and `create-hollware` says the passkey link is for the admin and an agent starts with the token alone. `GET /v1` answers 200 with the URLs of the OpenAPI document and of `/v1/site`, with no token. `update_site` and `set_collection` answer `conflict` on a stale version with a `message` and a `fix` that say to call `get_structure` again.

- [`0647944`](https://github.com/hollware/hollware/commit/06479447b92e584277b0be96162888039e198adb) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Hollware no longer counts page views: a site connects the analytics it already has, and `content_stats` reads them. Connect Cloudflare Web Analytics, PostHog, Plausible or GA4 in the admin (Site, Analytics), with `hollware analytics connect <provider> --credential-file <file>`, or with the new tool `connect_analytics`; the read-only key is tested before it is kept, sealed under `HOLLWARE_SECRET`, and never shown again (`get_analytics`, `disconnect_analytics`).

  To upgrade: remove `beacon` from `hollware` in `nuxt.config`; remove the `analytics_engine_datasets` binding `ANALYTICS` and the variables `HOLLWARE_ANALYTICS_ACCOUNT_ID` and `HOLLWARE_ANALYTICS_DATASET` from the Worker's `wrangler.jsonc`, and delete its secret `HOLLWARE_ANALYTICS_TOKEN` (`wrangler secret delete HOLLWARE_ANALYTICS_TOKEN`); then connect the site's analytics. `POST /events` is gone, and `@hollware/server` no longer exports `AnalyticsWriter` and `PageView`.

- [#71](https://github.com/hollware/hollware/pull/71) [`901959b`](https://github.com/hollware/hollware/commit/901959bff6b8de29b8db6206a47c5b2e03efef55) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An owner can anonymize a person removed from the site, from Former members in People (`POST /v1/admin/people/anonymize`; `GET /v1/admin/people` lists them as `former`). What they wrote stays, and every revision, publication, review, comment, schedule, change of the structure, image and line of the activity log of the site names `FORMER_PERSON` of `@hollware/core` instead of them, without the tokens, IP hashes and client names it held; the name leaves the review events, their tokens and invitations of the site go, and so do the apps they allowed for it. Once no site keeps them, the person goes from the deployment with their passkeys and sessions. The append-only triggers allow those changes only while the anonymization is open, and nothing else; the activity log records `member.anonymize`, naming no one.

- [`f31b9fb`](https://github.com/hollware/hollware/commit/f31b9fbbd99f08ab8d094742813f62dc32834d44) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Fields Hollware fills itself: a collection's `automaticFields` names them and how, `firstPublished` (the date an entry first went out; a date written wins), `lastModified` (the date of a change published after that), `readingTime` (minutes at 200 words a minute) and `wordCount`. Nobody writes them: they are never required, `describe_site` marks them `readOnly`, and the admin's entry form leaves them out. A site reads them filled (RPC, the read API, `createHollware()`), `get_entry` answers their values as `automatic`, and `hollware export --published` writes them into the frontmatter; the Markdown stored stays what was written. The admin chooses them per field on the page of a collection, and a new blog fills its `date`.

- [`83f582a`](https://github.com/hollware/hollware/commit/83f582ab6e2483fe94ba7d3953b3b968835443c7) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The daily backups of a site are configurable: `backups` of its definition turns them off (`enabled: false`) or keeps each one from 1 to 365 days (`retentionDays`, 30 by default), over MCP with `update_site` or in the admin under Site → Backups. A site that turns them off gets no new backup, and the ones it kept go when their retention passes. Backups hold the content only, never the images, which are in the bucket already.

- [#26](https://github.com/hollware/hollware/pull/26) [`4fd2a54`](https://github.com/hollware/hollware/commit/4fd2a54a0426ee128403febc89d45e127c7fa5ac) Thanks [@sergioazoc](https://github.com/sergioazoc)! - One style of Markdown for people and agents. `create_draft` and `update_draft` store the canonical Markdown of Comark (`formatMarkdown` in `@hollware/core`) whenever it means the same document, and answer it as `markdown`; the same file in another style answers `unchanged`. Older revisions keep their bytes; an entry takes the canonical form at its next write.

  The admin is laid out like Linear. An entry is a page with its title and its body in a visual editor (TipTap through Nuxt UI): `/` inserts blocks and the components of the collection, a selection gets a bar of formats, blocks drag and move, Comark components are cards with their props, and anything the editor does not know stays a Markdown block. It saves by itself, writes with the same Comark writer the server uses, and opens a file it cannot keep byte for byte in the Markdown view (⌘⇧M). Properties, checks and a live preview, rendered with the pipeline of `@hollware/core`, sit in a side panel; history sits under the body; Publish is the one action of the bar and the rest is in the `⋯` menu. Entries are a list grouped by status with views, filters, keyboard moves (J, K, X) and a floating bar for many at once. Settings (site, collections, people, tokens, activity, account) have their own section at `/settings`; the old paths are gone. `?` lists the shortcuts.

  A violation may carry `code`, which kind of problem of its contract it is, and `params`, the values its message names, so a client can say it in another language; the admin shows the checks in Spanish from them, and the English `message` and `fix` stay as they were. The entry's side panel holds Properties and History; the live preview is gone, since the editor shows the page as it reads.

- [`0235865`](https://github.com/hollware/hollware/commit/0235865719899057dc58f7888208c16f1e990eda) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Daily backups of each site to R2: after 03:00 UTC the cron writes `backups/<site>/<date>.json` to the bucket `MEDIA`, with the definition of the site and every entry, its latest Markdown and the published one, and keeps 30 days. `list_backups` (MCP and the admin's Site page) lists them, `GET /v1/backups/<date>` downloads one with `schema:admin`, and `hollware backup list` and `hollware backup get <date> <dir> [--published]` turn one back into the files `hollware import` reads.

- [`0075a00`](https://github.com/hollware/hollware/commit/0075a0089e21f378c2295b4f26f5626e866bad67) Thanks [@sergioazoc](https://github.com/sergioazoc)! - What people can change, and a way to say no:

  - `reject_review` closes a pending review as `rejected`, with the reason: unlike `request_changes`, it does not ask for another try. The admin's Reviews page has Reject beside Ask for changes. Migration `0021` lets a review be rejected.
  - `update_asset` changes the alt of an image (the admin's Images page edits it). An image of the site written with no alt of its own takes its asset's when a site reads it, and `images-have-alt` no longer flags it.
  - A person changes their own name, and the labels of their passkeys, under Account; nobody else can change them.

- [#63](https://github.com/hollware/hollware/pull/63) [`44149e0`](https://github.com/hollware/hollware/commit/44149e0d5a2921754521b7be0797306cf2d5cd55) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An event no receiver took is no longer lost. When the Queue gives up on an event after five tries, its dead-letter queue, which the Worker now consumes too, marks it as given up on, and the activity log says so (`event.abandon`). Webhooks, in the admin, lists the deliveries that failed, with their last error and whether the Queue still tries, and sends an event again (`GET /v1/admin/deliveries`, `POST /v1/admin/events/:id/retry`). The activity log records that as `event.retry`, and names `move_entry`, `schedule_unpublish`, `app.refresh_reused` and `schedule.unpublish`, which its filter showed blank.

- [`88965e8`](https://github.com/hollware/hollware/commit/88965e8b3431656e939056cc8cfb7ec0b4206072) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Components to render entries in every framework:

  - `<HollwareImage>` in React, Vue and Nuxt renders the image a frontmatter field holds (a cover) with its alt, its size and the `srcset` of its copies; `imageOf(entry, field)` of `@hollware/client` gives the same attributes for any other renderer. The `images` of a summary carry the alt of each image.
  - `@hollware/astro` exports `HollwareContent.astro`, which renders an entry from its document with the site's own Astro components (`components={{ callout: Callout }}`), through the same rules as the HTML Hollware makes, and `HollwareImage.astro`. Its loaders keep the document and the images of each entry for them.
  - `safeDocument` of `@hollware/core` copies a document through the rules of `renderHtml`, for a renderer of a site's own.

- [`f16f745`](https://github.com/hollware/hollware/commit/f16f7452e24037ab564f4442839c26b463019d58) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Images. `upload_asset` takes a JPEG, PNG, WebP, AVIF, GIF or SVG, judged by its bytes, and converts it once by the site's new `media` setting (WebP at 85 by default, PNG lossless, GIF with its frames, nothing wider than 2400 px; or AVIF, or the file as it came). An SVG is kept as it is, and refused when anything in it can run. R2 keeps the image and its original; content shows it as `img: asset:ast_…` or `![alt](asset:ast_…)`, which reads of the published site and HTML turn into the URL where the Worker serves it, cached for a year. `list_assets` and `get_asset` read them; the admin has an Images page; `hollware export --assets <dir> --assets-url <path>` writes the images for a site that serves them itself, and without it keeps the originals in `_assets/`, which `hollware import` uploads again under the same ids. A new project binds an R2 bucket (`MEDIA`), which the first deploy creates, and the Images binding (`IMAGES`); `hollware doctor` says when either is missing. Migration 0017 adds the `assets` table.

- [`29e7ecc`](https://github.com/hollware/hollware/commit/29e7ecc893fcb5f145e53b99a7f158b518e423f3) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `media.keepOriginals` (true by default): a site that sets it to `false` keeps only the file it serves and its copies, not the file as it was uploaded, which takes less storage in R2. The download of an original then gives the file served, and `hollware export` names each image by what its bytes are. The admin sets it under Site → Images.

- [`0150c9f`](https://github.com/hollware/hollware/commit/0150c9f4d1be3be699d6987946acd3bc5041e619) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An entry can change its slug: `move_entry` (MCP) and "Change URL" in the admin give it another path and keep its revisions and translations. An entry that was ever published keeps its old slug as a redirect, which `list_redirects`, the RPC method `listRedirects`, `GET /v1/redirects`, `createHollware().redirectFor()` and the admin's Site page answer, so a site serves the old path with a 301; `hollware export --published` writes them to `redirects.json`. Moving a published entry takes content:publish and purges its pages.

- [#70](https://github.com/hollware/hollware/pull/70) [`3b98d87`](https://github.com/hollware/hollware/commit/3b98d8701f82646554a9355e7523addb2ed5b09c) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An owner can delete an entry of the trash for ever, from the trash of Entries in the admin (`POST /v1/admin/entries/:id/purge`): its revisions, publications, reviews and their comments, redirects, schedules and events go with it, and nothing brings it back. The record of the purge (`entry_purges`, who and when) is what lets the append-only triggers delete those rows, and it is never deleted itself; every other revision and publication stays append-only. The activity log records `entry.purge`.

- [`9e93f74`](https://github.com/hollware/hollware/commit/9e93f740a5d3c5fd68d16ea43b2ec79853ab1ee6) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The reading time counts the code a reader reads: the pipeline counts the words of code blocks apart (`codeWords`), each revision keeps them (migration `0022`, filled for older revisions by the reparse of the cron, as `PIPELINE_VERSION` 3 marks them), and `readingTime` of `automaticFields` is the words and the words of code at 200 a minute. `wordCount` stays the words of the text.

- [`cebe6bb`](https://github.com/hollware/hollware/commit/cebe6bb99e776214d595f6223744b3fa670dd8ea) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Entries can refer to entries of another collection: the rule `reference` of the catalog (a field, a collection, and optionally a locale) checks that each slug a field names exists when writing, and is published to publish. `get_entry` with `references: true` (MCP, RPC, `?references=true`, and `createHollware().getEntry(…, { references: true })`) answers the published entries each field names, in its order: an author, a series, the event of a talk.

- [`5e4bee1`](https://github.com/hollware/hollware/commit/5e4bee1adf9d2e119b90ca4ae3c5e07d8055c260) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Responsive images: when an image is uploaded, Hollware also makes its narrower copies, the `media.widths` of the site (640 and 1280 pixels by default, `[]` for none), served at `<url>/<width>`. `upload_asset`, `get_asset` and `list_assets` answer `widths` and `srcset`; the HTML of `get_entry`, and the document a site reads, give each image its `srcset`, `sizes`, `width` and `height`; and a summary read by a site (`get_entry`, `list_entries`, `createHollware()`) carries `images`, the size and `srcset` of each image its frontmatter names, by URL, to lay out a cover. The admin sets the format, quality, widest width and copies in Site, and shows the copies of each image. Images uploaded before keep none.

- [#45](https://github.com/hollware/hollware/pull/45) [`7f6ca95`](https://github.com/hollware/hollware/commit/7f6ca9528c258518065dedb22b3703910ec5e985) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Webhooks get the events of a review: `review.requested` when someone without `content:publish` asks to publish, and `review.decided` when the review is approved, sent back for changes, rejected or cancelled by a new revision. Each one carries the review, its entry and `adminPath`, where the admin opens it, and `parseHollwareEvent` reads it. They reach the webhooks at the next sweep of the cron, within a minute, and never IndexNow. Migration `0024` adds them to the outbox.

- [`1ab4a4c`](https://github.com/hollware/hollware/commit/1ab4a4c26b492dedc77b1e1289ab883b4a0124d3) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The history of an entry, over MCP and in the admin. `list_revisions` lists every revision of an entry, newest first, with who wrote it, when, what the contracts said, and which one the site shows; `get_revision` reads the Markdown of one; `restore_revision` goes back to one, as a new revision, so nothing is ever deleted or rewritten. The admin has a History tab on each entry: a revision opens beside the latest one, and "Restore this version" goes back to it.

- [#52](https://github.com/hollware/hollware/pull/52) [`e6c6fb7`](https://github.com/hollware/hollware/commit/e6c6fb74ce757f74d215564a5174133e2879b1d3) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An invitation that waits can be revoked, and its link stops working at once: from People in the admin (`POST /v1/admin/invitations/:id/revoke`), or with `hollware invite revoke <id>` after `hollware invite list`. The activity log records it as `invitation.revoke`.

- [`4c03dd3`](https://github.com/hollware/hollware/commit/4c03dd3f8fb3a366f095b3f8b84c4704819b714f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An entry can leave the site at a time: `schedule_unpublish` (MCP) and "Unpublish later" in the admin keep a published entry live until then, and the cron unpublishes it in the name of who scheduled it, if they may still publish. `get_entry` says when, as `unpublishAt`; null cancels it, and an unpublish before the time drops it.

- [`102ea18`](https://github.com/hollware/hollware/commit/102ea18cbc076fbc47f1128b0f71e98e4dd071d8) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `search` answers, with `passages: true`, the passage each result matched: the whole section of the entry, its heading, and the URL of the entry on the site, what a model reads to answer with your content and cite it (RAG). `minScore` leaves out what matches by meaning less, so a question nothing answers finds nothing. Over MCP, RPC, the read API (`?passages=true&minScore=0.5`) and `createHollware`.

- [`bce8006`](https://github.com/hollware/hollware/commit/bce80069a466f41ee929f33bd11c302b92e9e3a2) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A translation says when its source moved past it: `translationOutdated` is true for an entry in another locale than the site's default whose source, the entry of its group in the default locale, was changed after it was saved, until it is saved again. In list_entries, get_entry and get_translations; the admin marks it "behind its source" and filters by it.

- [#58](https://github.com/hollware/hollware/pull/58) [`2a302dc`](https://github.com/hollware/hollware/commit/2a302dcbe1fb41c10757352312b21861aa60f6d5) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `upload_asset` takes a public https `url` instead of `data`: Hollware downloads the image, at most 10 MB, and keeps it as one sent in base64. An agent no longer has to write out the bytes of an image.

- [#41](https://github.com/hollware/hollware/pull/41) [`2244160`](https://github.com/hollware/hollware/commit/2244160693dc307127bced011214b59080832dba) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An entry that waits for review says so in the editor, with a link to its review, and a change to it is not saved until the person chooses: discard it, review the request, or save and cancel the request. Before, an autosave cancelled the request of the author without a word. `list_reviews` takes `entryId` to list the requests of one entry, and Reviews opens the one named in `?review=`.

- [`51fc47c`](https://github.com/hollware/hollware/commit/51fc47c170d39ce69350c800d287309ba3ebb92e) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `@hollware/client/webhooks` (and `@hollware/core/webhooks`): `verifyWebhook`, `signWebhook` and the header names, with no zod and no other import. A site whose own zod is another major, such as a Nuxt Content site on zod 3, checks Hollware's webhooks through it: the root entry evaluates every schema of Hollware with the site's zod, and fails at load.

### Patch Changes

- [`8d6edca`](https://github.com/hollware/hollware/commit/8d6edcadbf06f1c4b85c5fe9739fb09a2a1c1f85) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The same image uploaded to two sites of one deployment is two assets, each with an id of its site and its bytes; with rc.2 the second upload failed with a server error and left its files in R2. Assets uploaded before keep their ids and are found by their bytes. `hollware import` of an export into another site writes the `asset:` references with the ids that site gives.

- [#66](https://github.com/hollware/hollware/pull/66) [`b29fe9d`](https://github.com/hollware/hollware/commit/b29fe9d074c7b83b77014c59c41a4037d044bed4) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The daily backup is `backup/2`: besides the definition and the Markdown of every entry, it keeps the redirects of the site, with their paths, and the list of its images (id, format, sizes, alt, file name). It goes to the R2 bucket `BACKUPS` when the Worker binds one, apart from the images, and to `MEDIA` without it; `list_backups` and `GET /v1/backups/<date>` read from the same bucket.

- [#55](https://github.com/hollware/hollware/pull/55) [`77b98b8`](https://github.com/hollware/hollware/commit/77b98b8e91e34b6b11c70adb16ed5fe35efda837) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Comark 0.8.1, with its fixes for URLs, markup and nested props. The documents of the shared fixtures come out the same, byte for byte, as with 0.7.0, and the cron reparses the revisions that 0.7.0 parsed. Two things change. A code block renders its language as `data-language` on the `<pre>`. And as Comark keeps 49 levels of nesting and drops the text below them, a document that nests elements more than 49 levels deep is refused with its fix, where 100 was the limit, so no word is lost quietly.

- [`1530a5f`](https://github.com/hollware/hollware/commit/1530a5f2a49cc6e47682e123e35a8d45cef4553b) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The Markdown pipeline (version 2) checks the props of components that a site binds to links or images by their name (`to`, `url`, `link`, and names ending in `href`, `url` or `src`) as URLs: `::cta{to="javascript:…"}` loses the prop and the verdict says why.

- [#61](https://github.com/hollware/hollware/pull/61) [`fe98663`](https://github.com/hollware/hollware/commit/fe98663f342ff4f69ea6e579c9dc28670ded00d7) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The fields of the webhook events describe themselves in their JSON Schema (`hollwareEvent`), which the reference of hollware.com reads.

- [#27](https://github.com/hollware/hollware/pull/27) [`18aac23`](https://github.com/hollware/hollware/commit/18aac23e3ef8309fb802437d5166094cb4a7eb03) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A write costs less CPU: it is formatted with one pass of the pipeline, checked against the tree of the file as written, and linkify's slow pretest runs only on text with an `@` or a `//`.

- [#28](https://github.com/hollware/hollware/pull/28) [`4d9b15e`](https://github.com/hollware/hollware/commit/4d9b15ea2d854cbec6f4390d14317b705d56cc45) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Formatting a write no longer drops text Hollware leaves out, such as the rest of a component's opening line or braces in prose: the write keeps it as written and reports it. A write parses its Markdown once more at most, not twice.

- [#24](https://github.com/hollware/hollware/pull/24) [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An upload that opens on an XML declaration and many comments no longer stalls the check of its format, and a URL or a path with thousands of trailing slashes no longer takes seconds to trim: both are read in linear time.

- [#24](https://github.com/hollware/hollware/pull/24) [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The packages carry no comments but the TSDoc of their public API, and the help of the CLI and the descriptions of the MCP tools no longer cite decision records the repository does not have. The starter's `AGENTS.md` now says what each setting of its `wrangler.jsonc` is for.

- [`1310c51`](https://github.com/hollware/hollware/commit/1310c515a6ee07656aac57f3d5cd0fa0e824dd83) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The READMEs on npm say what each package is and how it is used, instead of "pre-alpha, not usable yet"; the CLI's lists `dev` and `mcp-config`.

- [`d0f43a4`](https://github.com/hollware/hollware/commit/d0f43a433a29618c763a8fde6662f777b4bb00e2) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A collection may not be named `admin`, `assets`, `ops`, `search` or `site`: those are routes of the read API under `/v1/`, which a collection of that name could never be read past.

- [`ca4225d`](https://github.com/hollware/hollware/commit/ca4225d3d0a04eb59323c89156ed167ec1b4b905) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An SVG is refused when it holds a character reference or an entity beyond the five of XML, a backslash, or an animation of a link: `&[#106](https://github.com/hollware/hollware/issues/106);avascript:` in a `<set>`, or `@\69mport` in a style, got past the checks that read the text as written.

- [`865c6c7`](https://github.com/hollware/hollware/commit/865c6c75ebd68f3c30993a0f9f346c9188f7843f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `verifyWebhook` answers false for an empty secret instead of throwing, and the exchange of a preview link always redirects to a path of the site: a link whose path starts with `//` or `/\` no longer sends the browser to another host.

## 1.0.0-rc.11

No changes in this release.

## 1.0.0-rc.10

No changes in this release.

## 1.0.0-rc.9

### Major Changes

- [#73](https://github.com/hollware/hollware/pull/73) [`42df9fb`](https://github.com/hollware/hollware/commit/42df9fb82477bec5b80385bd1b853f68d89092db) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The public API of 1.0 loses 54 values that nothing outside their own package used and no page of the docs names: constants, defaults and helpers internal to how Hollware works. Every type stays, as the names of what remains. Code that imported one of them takes the value from what uses it, or asks for it in an issue:

  - `@hollware/agents`: `AGENTS_CLIENT`, `ALLOWED_TOOLS`, `AUDIT_STATE`, `auditDue`, `capped`, `DailyLimitReached`, `DEFAULT_MODEL`, `kvMemory`, `LAST_AUDIT`, `reportOf`, `ROLES`, `slugOf`, `workersAiModel`
  - `@hollware/astro`: `createSource`
  - `@hollware/client`: `isPreviewToken`, `PREVIEW_COOKIE_MAX_AGE`, `previewCookie`
  - `@hollware/core`: `ASSET_SCHEME`, `assetIdIn`, `AUDIT_ACTOR_KINDS`, `AUDIT_OUTCOMES`, `CHUNK_LIMITS`, `componentDefinitionData`, `DEFAULT_AUDIT`, `DEFAULT_BACKUPS`, `DEFAULT_MAX_MARKDOWN_BYTES`, `DEFAULT_MEDIA`, `defineOperation`, `describeContract`, `describedSchemaOf`, `ERROR_CODES`, `IDENTITY_AUDIT_ACTIONS`, `IMAGE_FORMATS`, `listAssets`, `MEDIA_FORMATS`, `PERSONAL_TOKEN_PREFIX`, `PREVIEW_SECRET_MIN_LENGTH`, `PREVIEW_TOKEN_PREFIX`, `PREVIEW_TTL_SECONDS`, `READ_TOKEN_PREFIX`, `routesFor`, `ruleDefinition`, `SITE_KEY_PATTERN`, `sizesOf`, `updateAsset`, `webhookDefinition`, `WORDS_PER_MINUTE`
  - `@hollware/nuxt`: `ROUTES`
  - `@hollware/server`: `defineHandlers`, `MAX_BOUND_PARAMETERS`, `OPERATION_TIMEOUT_MS`, `OUTPUT_CAP_BYTES`
  - `create-hollware`: `USAGE`
  - `hollware`: `createWranglerRunner`

### Minor Changes

- [#71](https://github.com/hollware/hollware/pull/71) [`901959b`](https://github.com/hollware/hollware/commit/901959bff6b8de29b8db6206a47c5b2e03efef55) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An owner can anonymize a person removed from the site, from Former members in People (`POST /v1/admin/people/anonymize`; `GET /v1/admin/people` lists them as `former`). What they wrote stays, and every revision, publication, review, comment, schedule, change of the structure, image and line of the activity log of the site names `FORMER_PERSON` of `@hollware/core` instead of them, without the tokens, IP hashes and client names it held; the name leaves the review events, their tokens and invitations of the site go, and so do the apps they allowed for it. Once no site keeps them, the person goes from the deployment with their passkeys and sessions. The append-only triggers allow those changes only while the anonymization is open, and nothing else; the activity log records `member.anonymize`, naming no one.

- [#26](https://github.com/hollware/hollware/pull/26) [`4fd2a54`](https://github.com/hollware/hollware/commit/4fd2a54a0426ee128403febc89d45e127c7fa5ac) Thanks [@sergioazoc](https://github.com/sergioazoc)! - One style of Markdown for people and agents. `create_draft` and `update_draft` store the canonical Markdown of Comark (`formatMarkdown` in `@hollware/core`) whenever it means the same document, and answer it as `markdown`; the same file in another style answers `unchanged`. Older revisions keep their bytes; an entry takes the canonical form at its next write.

  The admin is laid out like Linear. An entry is a page with its title and its body in a visual editor (TipTap through Nuxt UI): `/` inserts blocks and the components of the collection, a selection gets a bar of formats, blocks drag and move, Comark components are cards with their props, and anything the editor does not know stays a Markdown block. It saves by itself, writes with the same Comark writer the server uses, and opens a file it cannot keep byte for byte in the Markdown view (⌘⇧M). Properties, checks and a live preview, rendered with the pipeline of `@hollware/core`, sit in a side panel; history sits under the body; Publish is the one action of the bar and the rest is in the `⋯` menu. Entries are a list grouped by status with views, filters, keyboard moves (J, K, X) and a floating bar for many at once. Settings (site, collections, people, tokens, activity, account) have their own section at `/settings`; the old paths are gone. `?` lists the shortcuts.

  A violation may carry `code`, which kind of problem of its contract it is, and `params`, the values its message names, so a client can say it in another language; the admin shows the checks in Spanish from them, and the English `message` and `fix` stay as they were. The entry's side panel holds Properties and History; the live preview is gone, since the editor shows the page as it reads.

- [#63](https://github.com/hollware/hollware/pull/63) [`44149e0`](https://github.com/hollware/hollware/commit/44149e0d5a2921754521b7be0797306cf2d5cd55) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An event no receiver took is no longer lost. When the Queue gives up on an event after five tries, its dead-letter queue, which the Worker now consumes too, marks it as given up on, and the activity log says so (`event.abandon`). Webhooks, in the admin, lists the deliveries that failed, with their last error and whether the Queue still tries, and sends an event again (`GET /v1/admin/deliveries`, `POST /v1/admin/events/:id/retry`). The activity log records that as `event.retry`, and names `move_entry`, `schedule_unpublish`, `app.refresh_reused` and `schedule.unpublish`, which its filter showed blank.

- [#70](https://github.com/hollware/hollware/pull/70) [`3b98d87`](https://github.com/hollware/hollware/commit/3b98d8701f82646554a9355e7523addb2ed5b09c) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An owner can delete an entry of the trash for ever, from the trash of Entries in the admin (`POST /v1/admin/entries/:id/purge`): its revisions, publications, reviews and their comments, redirects, schedules and events go with it, and nothing brings it back. The record of the purge (`entry_purges`, who and when) is what lets the append-only triggers delete those rows, and it is never deleted itself; every other revision and publication stays append-only. The activity log records `entry.purge`.

- [#45](https://github.com/hollware/hollware/pull/45) [`7f6ca95`](https://github.com/hollware/hollware/commit/7f6ca9528c258518065dedb22b3703910ec5e985) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Webhooks get the events of a review: `review.requested` when someone without `content:publish` asks to publish, and `review.decided` when the review is approved, sent back for changes, rejected or cancelled by a new revision. Each one carries the review, its entry and `adminPath`, where the admin opens it, and `parseHollwareEvent` reads it. They reach the webhooks at the next sweep of the cron, within a minute, and never IndexNow. Migration `0024` adds them to the outbox.

- [#52](https://github.com/hollware/hollware/pull/52) [`e6c6fb7`](https://github.com/hollware/hollware/commit/e6c6fb74ce757f74d215564a5174133e2879b1d3) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An invitation that waits can be revoked, and its link stops working at once: from People in the admin (`POST /v1/admin/invitations/:id/revoke`), or with `hollware invite revoke <id>` after `hollware invite list`. The activity log records it as `invitation.revoke`.

- [#58](https://github.com/hollware/hollware/pull/58) [`2a302dc`](https://github.com/hollware/hollware/commit/2a302dcbe1fb41c10757352312b21861aa60f6d5) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `upload_asset` takes a public https `url` instead of `data`: Hollware downloads the image, at most 10 MB, and keeps it as one sent in base64. An agent no longer has to write out the bytes of an image.

- [#41](https://github.com/hollware/hollware/pull/41) [`2244160`](https://github.com/hollware/hollware/commit/2244160693dc307127bced011214b59080832dba) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An entry that waits for review says so in the editor, with a link to its review, and a change to it is not saved until the person chooses: discard it, review the request, or save and cancel the request. Before, an autosave cancelled the request of the author without a word. `list_reviews` takes `entryId` to list the requests of one entry, and Reviews opens the one named in `?review=`.

### Patch Changes

- [#66](https://github.com/hollware/hollware/pull/66) [`b29fe9d`](https://github.com/hollware/hollware/commit/b29fe9d074c7b83b77014c59c41a4037d044bed4) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The daily backup is `backup/2`: besides the definition and the Markdown of every entry, it keeps the redirects of the site, with their paths, and the list of its images (id, format, sizes, alt, file name). It goes to the R2 bucket `BACKUPS` when the Worker binds one, apart from the images, and to `MEDIA` without it; `list_backups` and `GET /v1/backups/<date>` read from the same bucket.

- [#55](https://github.com/hollware/hollware/pull/55) [`77b98b8`](https://github.com/hollware/hollware/commit/77b98b8e91e34b6b11c70adb16ed5fe35efda837) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Comark 0.8.1, with its fixes for URLs, markup and nested props. The documents of the shared fixtures come out the same, byte for byte, as with 0.7.0, and the cron reparses the revisions that 0.7.0 parsed. Two things change. A code block renders its language as `data-language` on the `<pre>`. And as Comark keeps 49 levels of nesting and drops the text below them, a document that nests elements more than 49 levels deep is refused with its fix, where 100 was the limit, so no word is lost quietly.

- [#61](https://github.com/hollware/hollware/pull/61) [`fe98663`](https://github.com/hollware/hollware/commit/fe98663f342ff4f69ea6e579c9dc28670ded00d7) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The fields of the webhook events describe themselves in their JSON Schema (`hollwareEvent`), which the reference of hollware.com reads.

- [#27](https://github.com/hollware/hollware/pull/27) [`18aac23`](https://github.com/hollware/hollware/commit/18aac23e3ef8309fb802437d5166094cb4a7eb03) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A write costs less CPU: it is formatted with one pass of the pipeline, checked against the tree of the file as written, and linkify's slow pretest runs only on text with an `@` or a `//`.

- [#28](https://github.com/hollware/hollware/pull/28) [`4d9b15e`](https://github.com/hollware/hollware/commit/4d9b15ea2d854cbec6f4390d14317b705d56cc45) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Formatting a write no longer drops text Hollware leaves out, such as the rest of a component's opening line or braces in prose: the write keeps it as written and reports it. A write parses its Markdown once more at most, not twice.

- [#24](https://github.com/hollware/hollware/pull/24) [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An upload that opens on an XML declaration and many comments no longer stalls the check of its format, and a URL or a path with thousands of trailing slashes no longer takes seconds to trim: both are read in linear time.

- [#24](https://github.com/hollware/hollware/pull/24) [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The packages carry no comments but the TSDoc of their public API, and the help of the CLI and the descriptions of the MCP tools no longer cite decision records the repository does not have. The starter's `AGENTS.md` now says what each setting of its `wrangler.jsonc` is for.

## 1.0.0-rc.8

No changes in this release.

## 1.0.0-rc.7

### Minor Changes

- [`0647944`](https://github.com/hollware/hollware/commit/06479447b92e584277b0be96162888039e198adb) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Hollware no longer counts page views: a site connects the analytics it already has, and `content_stats` reads them (ADR-040). Connect Cloudflare Web Analytics, PostHog, Plausible or GA4 in the admin (Site, Analytics), with `hollware analytics connect <provider> --credential-file <file>`, or with the new tool `connect_analytics`; the read-only key is tested before it is kept, sealed under `HOLLWARE_SECRET`, and never shown again (`get_analytics`, `disconnect_analytics`).

  To upgrade: remove `beacon` from `hollware` in `nuxt.config`; remove the `analytics_engine_datasets` binding `ANALYTICS` and the variables `HOLLWARE_ANALYTICS_ACCOUNT_ID` and `HOLLWARE_ANALYTICS_DATASET` from the Worker's `wrangler.jsonc`, and delete its secret `HOLLWARE_ANALYTICS_TOKEN` (`wrangler secret delete HOLLWARE_ANALYTICS_TOKEN`); then connect the site's analytics. `POST /events` is gone, and `@hollware/server` no longer exports `AnalyticsWriter` and `PageView`.

## 1.0.0-rc.6

No changes in this release.

## 1.0.0-rc.5

### Minor Changes

- [`88965e8`](https://github.com/hollware/hollware/commit/88965e8b3431656e939056cc8cfb7ec0b4206072) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Components to render entries in every framework:

  - `<HollwareImage>` in React, Vue and Nuxt renders the image a frontmatter field holds (a cover) with its alt, its size and the `srcset` of its copies; `imageOf(entry, field)` of `@hollware/client` gives the same attributes for any other renderer. The `images` of a summary carry the alt of each image.
  - `@hollware/astro` exports `HollwareContent.astro`, which renders an entry from its document with the site's own Astro components (`components={{ callout: Callout }}`), through the same rules as the HTML Hollware makes, and `HollwareImage.astro`. Its loaders keep the document and the images of each entry for them.
  - `safeDocument` of `@hollware/core` copies a document through the rules of `renderHtml`, for a renderer of a site's own.

## 1.0.0-rc.4

### Minor Changes

- [`9e93f74`](https://github.com/hollware/hollware/commit/9e93f740a5d3c5fd68d16ea43b2ec79853ab1ee6) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The reading time counts the code a reader reads: the pipeline counts the words of code blocks apart (`codeWords`), each revision keeps them (migration `0022`, filled for older revisions by the reparse of the cron, as `PIPELINE_VERSION` 3 marks them), and `readingTime` of `automaticFields` is the words and the words of code at 200 a minute. `wordCount` stays the words of the text.

## 1.0.0-rc.3

### Minor Changes

- [`f31b9fb`](https://github.com/hollware/hollware/commit/f31b9fbbd99f08ab8d094742813f62dc32834d44) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Fields Hollware fills itself: a collection's `automaticFields` names them and how, `firstPublished` (the date an entry first went out; a date written wins), `lastModified` (the date of a change published after that), `readingTime` (minutes at 200 words a minute) and `wordCount`. Nobody writes them: they are never required, `describe_site` marks them `readOnly`, and the admin's entry form leaves them out. A site reads them filled (RPC, the read API, `createHollware()`), `get_entry` answers their values as `automatic`, and `hollware export --published` writes them into the frontmatter; the Markdown stored stays what was written. The admin chooses them per field on the page of a collection, and a new blog fills its `date`.

- [`83f582a`](https://github.com/hollware/hollware/commit/83f582ab6e2483fe94ba7d3953b3b968835443c7) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The daily backups of a site are configurable: `backups` of its definition turns them off (`enabled: false`) or keeps each one from 1 to 365 days (`retentionDays`, 30 by default), over MCP with `update_site` or in the admin under Site → Backups. A site that turns them off gets no new backup, and the ones it kept go when their retention passes. Backups hold the content only, never the images, which are in the bucket already.

- [`0235865`](https://github.com/hollware/hollware/commit/0235865719899057dc58f7888208c16f1e990eda) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Daily backups of each site to R2: after 03:00 UTC the cron writes `backups/<site>/<date>.json` to the bucket `MEDIA`, with the definition of the site and every entry, its latest Markdown and the published one, and keeps 30 days. `list_backups` (MCP and the admin's Site page) lists them, `GET /v1/backups/<date>` downloads one with `schema:admin`, and `hollware backup list` and `hollware backup get <date> <dir> [--published]` turn one back into the files `hollware import` reads.

- [`0075a00`](https://github.com/hollware/hollware/commit/0075a0089e21f378c2295b4f26f5626e866bad67) Thanks [@sergioazoc](https://github.com/sergioazoc)! - What people can change, and a way to say no:

  - `reject_review` closes a pending review as `rejected`, with the reason: unlike `request_changes`, it does not ask for another try. The admin's Reviews page has Reject beside Ask for changes. Migration `0021` lets a review be rejected.
  - `update_asset` changes the alt of an image (the admin's Images page edits it). An image of the site written with no alt of its own takes its asset's when a site reads it, and `images-have-alt` no longer flags it.
  - A person changes their own name, and the labels of their passkeys, under Account; nobody else can change them.

- [`29e7ecc`](https://github.com/hollware/hollware/commit/29e7ecc893fcb5f145e53b99a7f158b518e423f3) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `media.keepOriginals` (true by default): a site that sets it to `false` keeps only the file it serves and its copies, not the file as it was uploaded, which takes less storage in R2. The download of an original then gives the file served, and `hollware export` names each image by what its bytes are. The admin sets it under Site → Images.

- [`0150c9f`](https://github.com/hollware/hollware/commit/0150c9f4d1be3be699d6987946acd3bc5041e619) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An entry can change its slug: `move_entry` (MCP) and "Change URL" in the admin give it another path and keep its revisions and translations. An entry that was ever published keeps its old slug as a redirect, which `list_redirects`, the RPC method `listRedirects`, `GET /v1/redirects`, `createHollware().redirectFor()` and the admin's Site page answer, so a site serves the old path with a 301; `hollware export --published` writes them to `redirects.json`. Moving a published entry takes content:publish and purges its pages.

- [`cebe6bb`](https://github.com/hollware/hollware/commit/cebe6bb99e776214d595f6223744b3fa670dd8ea) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Entries can refer to entries of another collection: the rule `reference` of the catalog (a field, a collection, and optionally a locale) checks that each slug a field names exists when writing, and is published to publish. `get_entry` with `references: true` (MCP, RPC, `?references=true`, and `createHollware().getEntry(…, { references: true })`) answers the published entries each field names, in its order: an author, a series, the event of a talk.

- [`5e4bee1`](https://github.com/hollware/hollware/commit/5e4bee1adf9d2e119b90ca4ae3c5e07d8055c260) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Responsive images: when an image is uploaded, Hollware also makes its narrower copies, the `media.widths` of the site (640 and 1280 pixels by default, `[]` for none), served at `<url>/<width>`. `upload_asset`, `get_asset` and `list_assets` answer `widths` and `srcset`; the HTML of `get_entry`, and the document a site reads, give each image its `srcset`, `sizes`, `width` and `height`; and a summary read by a site (`get_entry`, `list_entries`, `createHollware()`) carries `images`, the size and `srcset` of each image its frontmatter names, by URL, to lay out a cover. The admin sets the format, quality, widest width and copies in Site, and shows the copies of each image. Images uploaded before keep none.

- [`1ab4a4c`](https://github.com/hollware/hollware/commit/1ab4a4c26b492dedc77b1e1289ab883b4a0124d3) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The history of an entry, over MCP and in the admin. `list_revisions` lists every revision of an entry, newest first, with who wrote it, when, what the contracts said, and which one the site shows; `get_revision` reads the Markdown of one; `restore_revision` goes back to one, as a new revision, so nothing is ever deleted or rewritten. The admin has a History tab on each entry: a revision opens beside the latest one, and "Restore this version" goes back to it.

- [`4c03dd3`](https://github.com/hollware/hollware/commit/4c03dd3f8fb3a366f095b3f8b84c4704819b714f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An entry can leave the site at a time: `schedule_unpublish` (MCP) and "Unpublish later" in the admin keep a published entry live until then, and the cron unpublishes it in the name of who scheduled it, if they may still publish. `get_entry` says when, as `unpublishAt`; null cancels it, and an unpublish before the time drops it.

- [`102ea18`](https://github.com/hollware/hollware/commit/102ea18cbc076fbc47f1128b0f71e98e4dd071d8) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `search` answers, with `passages: true`, the passage each result matched: the whole section of the entry, its heading, and the URL of the entry on the site, what a model reads to answer with your content and cite it (RAG). `minScore` leaves out what matches by meaning less, so a question nothing answers finds nothing. Over MCP, RPC, the read API (`?passages=true&minScore=0.5`) and `createHollware`.

- [`bce8006`](https://github.com/hollware/hollware/commit/bce80069a466f41ee929f33bd11c302b92e9e3a2) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A translation says when its source moved past it: `translationOutdated` is true for an entry in another locale than the site's default whose source, the entry of its group in the default locale, was changed after it was saved, until it is saved again. In list_entries, get_entry and get_translations; the admin marks it "behind its source" and filters by it.

### Patch Changes

- [`8d6edca`](https://github.com/hollware/hollware/commit/8d6edcadbf06f1c4b85c5fe9739fb09a2a1c1f85) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The same image uploaded to two sites of one deployment is two assets, each with an id of its site and its bytes; with rc.2 the second upload failed with a server error and left its files in R2. Assets uploaded before keep their ids and are found by their bytes. `hollware import` of an export into another site writes the `asset:` references with the ids that site gives.

- [`1530a5f`](https://github.com/hollware/hollware/commit/1530a5f2a49cc6e47682e123e35a8d45cef4553b) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The Markdown pipeline (version 2) checks the props of components that a site binds to links or images by their name (`to`, `url`, `link`, and names ending in `href`, `url` or `src`) as URLs: `::cta{to="javascript:…"}` loses the prop and the verdict says why.

- [`1310c51`](https://github.com/hollware/hollware/commit/1310c515a6ee07656aac57f3d5cd0fa0e824dd83) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The READMEs on npm say what each package is and how it is used, instead of "pre-alpha, not usable yet"; the CLI's lists `dev` and `mcp-config`.

- [`d0f43a4`](https://github.com/hollware/hollware/commit/d0f43a433a29618c763a8fde6662f777b4bb00e2) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A collection may not be named `admin`, `assets`, `ops`, `search` or `site`: those are routes of the read API under `/v1/`, which a collection of that name could never be read past.

- [`ca4225d`](https://github.com/hollware/hollware/commit/ca4225d3d0a04eb59323c89156ed167ec1b4b905) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An SVG is refused when it holds a character reference or an entity beyond the five of XML, a backslash, or an animation of a link: `&[#106](https://github.com/hollware/hollware/issues/106);avascript:` in a `<set>`, or `@\69mport` in a style, got past the checks that read the text as written.

- [`865c6c7`](https://github.com/hollware/hollware/commit/865c6c75ebd68f3c30993a0f9f346c9188f7843f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `verifyWebhook` answers false for an empty secret instead of throwing, and the exchange of a preview link always redirects to a path of the site: a link whose path starts with `//` or `/\` no longer sends the browser to another host.

## 1.0.0-rc.2

### Minor Changes

- [`f16f745`](https://github.com/hollware/hollware/commit/f16f7452e24037ab564f4442839c26b463019d58) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Images (ADR-038). `upload_asset` takes a JPEG, PNG, WebP, AVIF, GIF or SVG, judged by its bytes, and converts it once by the site's new `media` setting (WebP at 85 by default, PNG lossless, GIF with its frames, nothing wider than 2400 px; or AVIF, or the file as it came). An SVG is kept as it is, and refused when anything in it can run. R2 keeps the image and its original; content shows it as `img: asset:ast_…` or `![alt](asset:ast_…)`, which reads of the published site and HTML turn into the URL where the Worker serves it, cached for a year. `list_assets` and `get_asset` read them; the admin has an Images page; `hollware export --assets <dir> --assets-url <path>` writes the images for a site that serves them itself, and without it keeps the originals in `_assets/`, which `hollware import` uploads again under the same ids. A new project binds an R2 bucket (`MEDIA`), which the first deploy creates, and the Images binding (`IMAGES`); `hollware doctor` says when either is missing. Migration 0017 adds the `assets` table.

- [`51fc47c`](https://github.com/hollware/hollware/commit/51fc47c170d39ce69350c800d287309ba3ebb92e) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `@hollware/client/webhooks` (and `@hollware/core/webhooks`): `verifyWebhook`, `signWebhook` and the header names, with no zod and no other import. A site whose own zod is another major, such as a Nuxt Content site on zod 3, checks Hollware's webhooks through it: the root entry evaluates every schema of Hollware with the site's zod, and fails at load.

## 1.0.0-rc.1

### Minor Changes

- [`84d96fd`](https://github.com/hollware/hollware/commit/84d96fdbfe0527c5aae28b52d2d5045c8ec69354) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Setting Hollware up from an agent: `hollware init` and `hollware token create` take `--token-file <path>` (mode 0600, refused when the file exists unless `--force`) and print its path instead of the token, and `create-hollware` passes it through. `--json` on `create-hollware`, `init`, `token create`, `invite` and `doctor` prints one JSON object and nothing else. `hollware dev` starts the project's local server, waits for `/health` and stays in the foreground until SIGINT or SIGTERM (`--detach` and `--stop` run it in the background), and `hollware mcp-config` prints the `claude mcp add` line or the JSON block of Claude Code, Cursor and VS Code, which name `HOLLWARE_TOKEN` and never the token. The output of `init` and `create-hollware` says the passkey link is for the admin and an agent starts with the token alone. `GET /v1` answers 200 with the URLs of the OpenAPI document and of `/v1/site`, with no token. `update_site` and `set_collection` answer `conflict` on a stale version with a `message` and a `fix` that say to call `get_structure` again.

## 1.0.0-rc.0

### Major Changes

- [`b47f74a`](https://github.com/hollware/hollware/commit/b47f74aefaf518df6cc95b8cf9f33388b488cd22) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Hollware 1.0: from this release on, a minor or patch version keeps working everything an agent, a site, a script or a project built against an earlier 1.x (ADR-036): the MCP tools with their scopes and schemas, the read API at `/v1`, the RPC entrypoint `Hollware`, the events of webhooks, the CLI's commands and flags, every package's exports, and the migrations already shipped. Every package of Hollware takes this version. See "Versions and stability" in the docs.

## 0.11.0

### Minor Changes

- [`069c95f`](https://github.com/hollware/hollware/commit/069c95f1e940ea4f9ac013cac3a69d5ad5d7732d) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An activity log of who did what (ADR-037). Every operation that is not a read, every change of tokens, people and invitations in the admin, sign-in and sign-out, an invitation accepted, an app allowed or revoked, and each scheduled publication write a line: who did it as Hollware verified it (a person, a token, an app, or the deployment), what the client declared apart, the action, its target and its outcome, refusals of a scope included. The log is append-only in D1 (migration `0016_audit_log`). Owners read it on the admin's Activity page and download it as CSV.

  The owner decides what it keeps, in the site's `audit`: `ipAddresses` is `off` by default (`hashed` keeps an HMAC of each address keyed by the site, never the address), and `retentionDays` is `null` by default (forever), or 30 to 3650 days. `hollware init` and `npm create hollware` take `--ip-addresses` and `--audit-retention-days`.

- [`304e18d`](https://github.com/hollware/hollware/commit/304e18d68482c88db6987e2453bcfa0b75467595) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A person in the admin opens the latest revision of an entry, a draft included, on the real site before it is published. "Preview on the site" makes a signed link of one hour for that entry (`hw_prv_…`, `POST /v1/admin/preview`, `preview.create` in the activity log), and `getEntry` takes it as `preview` over the RPC binding, the read API (`?preview=`) and `@hollware/client`; a token that does not hold is an error, never the published version. The token is in the URL once: `@hollware/nuxt` and the new `hollwarePreview()` middleware of `@hollware/astro` answer the link with a `303` to the same URL without `?hollware-preview=` and keep the token in the `hollware_preview` cookie (HttpOnly, SameSite=Lax, one hour, Secure but on localhost), `useHollwareEntry` and the live loader (`getLiveEntry('blog', { id, preview })`) read it from there, a token Hollware refuses as expired or invalid clears the cookie, and a previewed page is never cached. `@hollware/client` exports the pure parts. It needs the Worker secret `HOLLWARE_SECRET`.

- [`5e24d98`](https://github.com/hollware/hollware/commit/5e24d987c38466a315bcb3b94c3dfa23de90e71f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Security fixes from the threat model:

  - `verifyWebhook` takes `isNew(eventId)`. Given it, a webhook replayed within the tolerance is refused, by the id of its signed body (T-67).
  - The renderer reads a URL bound to the frontmatter (`:href="frontmatter.url"`) under its own rules instead of leaving it to `@comark/html`, which let a `data:image/svg+xml` link through (T-59).
  - An invitation link carries its secret in the fragment (`/setup#invitation=…`), which no request log holds. Older links still work (T-55).
  - Sign-in requires user verification explicitly. A counter that went back, or an assertion from another origin, is a refused passkey, not a server error (T-52, T-53).
  - The admin shows the preview of a draft in a sandboxed frame. Nothing it renders can run, reach the admin or draw over it (T-60).

### Patch Changes

- [`ead05f6`](https://github.com/hollware/hollware/commit/ead05f60b7240ede34e78a9f2694a238ac8932a6) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A refresh token used again after it was spent revokes its grant (T-34). The OAuth library takes the previous refresh token again so a client whose answer was lost can retry; past one minute after the rotation that spent it, Hollware now refuses it, revokes the grant with every token of it, and writes `app.refresh_reused` to the site's activity log.

## 0.10.0

### Minor Changes

- [`eb4df6d`](https://github.com/hollware/hollware/commit/eb4df6dd3a8eafc7b04266478a2f0950adea0bbc) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Entries have a trash: `delete_entry` moves a draft there and cancels its pending review, `restore_entry` brings it back as the draft it was, `list_entries` lists it with `trashed: true`, every summary carries `deletedAt`, `create_draft` answers `in_trash` for the slug a trashed entry keeps, migration `0014_entry_trash` adds the column, and the admin trashes a draft from the editor and lists, trashes and restores entries in bulk under the filter "In the trash".

- [`6a8e7b5`](https://github.com/hollware/hollware/commit/6a8e7b57f894722d808f1708b353884ad2f0a6d7) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The events of webhooks are a schema of `@hollware/core` now: `hollwareEvent` (with `entryEvent` and `siteEvent`, and their types), and `parseHollwareEvent(body)`, which reads the body of a webhook once its signature holds, and answers null for a body that is no event this version knows.

- [`ad56b86`](https://github.com/hollware/hollware/commit/ad56b8656041396926ab9b1de602cf15519a5f38) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Security: a site's definition can no longer send a secret of the Worker out. IndexNow's `key` is the key itself now, which is public (8 to 128 letters, digits or hyphens; `INDEXNOW_KEY`), not the name of a Worker secret, and a webhook may not name a secret of Hollware or of Cloudflare (`HOLLWARE_*`, `CLOUDFLARE_*`, `CF_*`). Before, an owner of one site, or an agent with `schema:admin`, could name `HOLLWARE_SECRET` as an IndexNow key and have its value sent to IndexNow. A stored definition of the old form is served with IndexNow off, and logs `indexnow_off`; set the key itself to turn it on. The sign-in page also goes back only to a page of its own origin: a `return_to` such as `/\evil.example` could send a person to another host after their passkey.

- [`75341bf`](https://github.com/hollware/hollware/commit/75341bf1134084e2ac8b316a661ee46fe863b1ca) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A change of a site's structure is an event too: `site.changed`, sent to the site's webhooks with the cache tags it invalidates (`site`, and every list of the collections and locales the site had or has, `tagsOfSiteChange`), so a site that caches its pages purges its navigation and lists when a collection, a route or a locale changes, with no publish. The event carries no entry, and IndexNow is not told of it. Migration `0013_site_events` rebuilds the outbox to take it, keeping every event and delivery.

## 0.9.1

No changes in this release.

## 0.9.0

No changes in this release.

## 0.8.0

### Minor Changes

- [`501174a`](https://github.com/hollware/hollware/commit/501174a4b9cd7e0a5191fa587c09e39f71ff3bd7) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Cache tags are part of the contract: `entryTag`, `listTag`, `groupTag`, `SITE_TAG`, `tagsOfEntries` and `tagsOfChange` of `@hollware/core` name what a page shows, and every event's payload carries `cacheTags`, the tags the change invalidates (the entry, the list of its collection in its locale, its translations), for a site to purge.

- [`eaa743d`](https://github.com/hollware/hollware/commit/eaa743d4f6a6cb7ec5977f73379e6f414f43403f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A new project has no `hollware.config.ts` (ADR-033): the starter's Worker is `createHollware()`, and `hollware init` gives the site its first definition from a preset, `--preset blog|docs|empty` (blog by default) in `--locales` (en by default), which `create-hollware` takes too and hands to it. A project that still has a config keeps it: `init` writes no definition there, and the Worker moves the config into the database on its first request. The presets live in `@hollware/core` (`sitePreset`, `collectionPreset`), shared by the CLI and the admin. The fixes Hollware gives point at the admin and the operations instead of a config file.

- [`f2f2c3d`](https://github.com/hollware/hollware/commit/f2f2c3d6ac6123d26bc1bc0d2b668b61d42afd9d) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The sites live in D1 (ADR-033). Migration `0011_structure` gives `sites` a definition, a version and `deleted_at`, and adds `site_changes`. The Worker reads the sites from D1 through a registry that polls their versions at most once a second per isolate and compiles again only a site that changed, keeping the last good copy of one that stops compiling. `createHollware()` takes no config; a 0.x config, when given, moves into D1 on the first request for the sites that have no definition, and is never read again. `HollwareConfig.sites` is optional, so `createHollware({ auth })` sets the options of the deployment alone.

- [`d1ea96e`](https://github.com/hollware/hollware/commit/d1ea96e61df8a7b58e0a9b5e76b85abdddc78a7a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A site's structure can be data (ADR-033): `siteDefinitionData` describes a site, its collections with JSON Schemas, components and rules, and `compileSites` resolves definitions into the sites the server reads, frontmatter validated with `@cfworker/json-schema`. Rules come from a catalog with parameters (`CATALOG`, `describeCatalog`), which adds `contracts.fieldLength`, `contracts.fieldPattern`, `contracts.requiredToPublish` and `contracts.bannedWords`; built-in factories take an `id`. `definitionsFromConfig` moves a 0.x config into definitions, keeping every verdict's hash.

- [`3f3cb16`](https://github.com/hollware/hollware/commit/3f3cb16b9779defecc14c95b6607989a3dd22367) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Six operations change the structure of the sites with no deploy (ADR-033), under the scope `schema:admin` that owners have: `get_structure` reads the definition, its version and the catalog of rules; `update_site` and `set_collection` replace the definition or one collection at the version read, answering every problem at its path, and asking to confirm a change that strands entries (a removed collection or locale) or that a new schema refuses (with counts and slugs); `create_site` makes a site with its maker as owner; `delete_site` puts a site its owner confirms in the trash, and `restore_site` brings it back. Every change is appended to `site_changes` with its actor, and the Worker serves it at once.

- [`286149b`](https://github.com/hollware/hollware/commit/286149b7106adb84b5ee02b0433dc780b50be6e3) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Webhooks need no Worker secret of their own (ADR-033): one that names none is signed with a secret Hollware makes with the new operation `make_webhook_secret`, answers once, and keeps sealed in D1 (migration `0012_site_secrets`) under `HOLLWARE_SECRET`, which `hollware deploy` now makes when the Worker has none. The admin's Site adds and removes webhooks and makes their secrets. A site in the trash keeps its rows until it is restored.

## 0.7.0

### Minor Changes

- [`e43c814`](https://github.com/hollware/hollware/commit/e43c81420272ed1a0835ec681df11ac4cc259539) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An entry's summary says when a scheduled entry will be published (`scheduledAt`), and `describe_site` gives the public origin of the site (`url`), so that a client can link an entry to its page.

## 0.6.0

### Minor Changes

- [`30339e0`](https://github.com/hollware/hollware/commit/30339e000c290ddbceab88161be35ef071ccbe0e) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `@hollware/agents` (ADR-032): a reviewer that comments once on each pending review, a translator that drafts the missing translation of a published entry, fixes what the contracts refuse and asks for its review, and a weekly auditor that reports old but much-read entries and published entries the contracts refuse now, as a draft and optionally to a webhook such as Slack's. They run on a Worker of their own made by `createHollwareAgents`, reach Hollware over MCP with a personal token, and never publish: their client refuses every tool that publishes or decides. The new tool `request_review` asks for a review after the same checks as `publish` and never publishes, whatever the caller's scopes.

- [`059ecdf`](https://github.com/hollware/hollware/commit/059ecdffdd9d4394918dd594cf855898bf34b6d1) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Comments on reviews. The new tool `comment_review` (`content:write`) adds a comment to a pending review, in the caller's name and with the name its client gave, for the person who decides and for the author; it decides nothing. `list_reviews` answers each review with its comments, oldest first, and the admin's review screen shows them and takes new ones. Migration `0010_review_comments.sql` adds the table.

## 0.5.0

### Minor Changes

- [`02b2fe2`](https://github.com/hollware/hollware/commit/02b2fe2afc509bb3fb6a0f0110d1002b50953e26) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Page views without personal data (ADR-031). `POST /events` counts a view that a page of a site sends, as the site, the path and the country, in Analytics Engine through an optional `ANALYTICS` binding; never a cookie, an IP or a user agent. The new tool `content_stats` answers the most read pages of the site over the last days, each with the published entry at its path, read from the SQL API with `HOLLWARE_ANALYTICS_ACCOUNT_ID` and the secret `HOLLWARE_ANALYTICS_TOKEN`. The MCP prompt `refresh_content` walks an agent from what readers read to an updated entry. `@hollware/nuxt` sends the views when its `beacon` option names the Hollware.

- [`0712311`](https://github.com/hollware/hollware/commit/071231163dbf2bb7f5e3368466c5ed0ea5a3c20c) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Full-text search (ADR-029). The operation `search` finds the published entries that hold every word of a query, in their title, tags and text, best first, with a snippet that marks the match; it is a tool over MCP, `GET /v1/search` in the read API, and `search` over RPC and in `@hollware/client`. Migration `0008_search.sql` adds the FTS5 index, kept by triggers in the step that publishes or unpublishes, and indexes what is published already. "migracion" finds "migración".

- [`310b3ab`](https://github.com/hollware/hollware/commit/310b3abbadfe303be1c90e4c5009ef99bc08c8e1) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Semantic and hybrid search (ADR-030). `search` takes a `mode`: `fulltext`, `semantic` (by meaning, in any language) or `hybrid`, the default, which merges both; the answer says which mode ran, and a Worker without semantic search answers full text. `get_entry` takes `related: true` and answers the published entries closest to the entry by meaning, in its collection and locale. Over RPC and `@hollware/client` they are the options `mode` and `related`; over the read API, `GET /v1/search?mode=` and `GET /v1/{collection}/{locale}/{slug}?related=true`.

- [`b84107c`](https://github.com/hollware/hollware/commit/b84107c9d0dd0d60d9521c7314a030cf4ab0cc67) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Vectors as derived data (ADR-030). A Worker with an `AI` (Workers AI) and a `VECTORIZE` binding embeds every published entry, one vector for its summary and one for each section (`chunksOf` in `@hollware/core`), and keeps them in line with what is published: an internal `vectors` subscriber follows each publish and unpublish, and the cron trigger indexes what no event did, such as entries published before the bindings were added. Migration `0009_embeddings.sql` records which revision, model and chunker each entry's vectors come from. A Worker without those bindings is unchanged.

## 0.4.0

### Minor Changes

- [`43333d3`](https://github.com/hollware/hollware/commit/43333d309843e464c47b20412d2d1d05738c835a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A deployment serves every site of its config (ADR-027). A personal token, an OAuth grant and an RPC call each act on the one site they name; a person has one passkey and one session for the deployment, with a role per site. The consent page asks which site when the person is in several, the admin switches sites (`GET /v1/admin/me`), and `hollware init --site <key>` on a database with an owner adds the site to that owner. Migration `0006_people_across_sites.sql` drops `site_id` from passkeys, sessions and sign-in challenges.

- [`a7b5f26`](https://github.com/hollware/hollware/commit/a7b5f261d08bf8b58e3dc98ee0a7148de71d394b) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Read tokens and CORS for the read API (ADR-028). A read token (`hw_read_`) reads the published content of one site over `GET /v1/…` and is refused everywhere else; make one with `hollware token create --read` or in the admin. A site lists the origins of its pages in `cors.origins`, and those pages may read it from the browser. Migration `0007_read_tokens.sql` adds the `kind` of a token.

## 0.3.0

### Minor Changes

- [`bf0d98c`](https://github.com/hollware/hollware/commit/bf0d98cf151ddb7ae4167ffa43e92cdd2a1709ae) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin's screens. A person signs in with their passkey (the admin is the server's own OAuth client, with PKCE, and keeps its token in memory), lists the entries of a collection, creates a draft from the fields its collection requires, edits the Markdown in CodeMirror with the verdict as diagnostics and the saved revision's HTML beside it, saves, and publishes, acknowledging warnings when asked; without `content:publish`, publishing asks for a review. The review queue shows what is live beside the revision asked for, with its verdict, and approves it or asks for changes. A review now carries `requestedByName`.

- [`2580f76`](https://github.com/hollware/hollware/commit/2580f7658f82a534624b7343b1f1d55e121f6b19) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `get_entry` takes `published: true` to read the revision that is live instead of the latest one, as a reviewer compares them.

- [`30479f5`](https://github.com/hollware/hollware/commit/30479f5402b29b934ce5bc06c8f3d2af3cf1bfdf) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The OAuth server of ADR-026. `/mcp` and `/v1` are OAuth protected resources: a request without a token gets a 401 whose challenge names their metadata, and MCP clients that speak OAuth, such as claude.ai, sign in through `/authorize`, where a person with a passkey allows them the scopes their role has. Personal tokens work as before. A project needs a KV namespace bound as `OAUTH_KV` and the `global_fetch_strictly_public` compatibility flag; `auth: { dynamicClientRegistration: true }` in the config lets clients register themselves.

- [`777ce1d`](https://github.com/hollware/hollware/commit/777ce1dee559ffa13ad576ab2f60d485097f104b) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Reviews. `publish` needs `content:write`: without `content:publish` it runs the same checks and answers `pending_review`, and a person who may publish answers with the new operations `approve_review`, which publishes the revision in their name, or `request_changes`, with a note; `list_reviews` lists them. A new revision of the entry cancels its pending review. The server adds migration `0005_reviews.sql`. `hollware import --publish` reports `pending_review` for an entry that a token without `content:publish` asked to publish. A schedule made through OAuth now publishes as that client.

## 0.2.0

### Minor Changes

- [`705aabf`](https://github.com/hollware/hollware/commit/705aabf95c83ef7ddb2b2c0b2b633a25f03dabe4) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Publication events (ADR-025): a publish or an unpublish writes its event to an outbox in the same batch, and the Worker delivers it from a Queue (its new `queue` handler) or, without one, from the cron trigger: to the webhooks of the site, signed with HMAC-SHA256 (`signWebhook` and `verifyWebhook` in `@hollware/core`), and to IndexNow. Each subscriber gets each event once; a failure is retried and ends in the dead-letter queue. A site declares its `url` and its `events` in the config.

- [`24faa62`](https://github.com/hollware/hollware/commit/24faa62acd99f961885adb76fe05813df1d9adcb) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `publish` takes a `group` of other entries to publish in the same step, all or none (ADR-024): links between the entries of the group count as published, so entries that link to each other can be published together, and a refusal names the entry that stopped the group in `failedEntry`.

- [`58b2bb1`](https://github.com/hollware/hollware/commit/58b2bb135ab37f295c4043331f914ba2d3bd78f8) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `publish` takes `publishAt` to schedule a publication (ADR-025): the entry is checked now and waits as `scheduled`, and the Worker's new `scheduled` handler, run by a cron trigger every minute, publishes it at its time in the name of who scheduled it. A change after scheduling, or `unpublish`, takes it back to a draft. The migration `0003_events_and_schedules.sql` adds the tables of schedules and of the outbox of v0.2.

## 0.1.0

### Minor Changes

- [`1660281`](https://github.com/hollware/hollware/commit/1660281f9ea7e048060c4f65801caff9f92ba29a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - v0.1, the core: an agent writes and publishes Markdown over MCP, contracts check every write, and a site reads what is published over a service binding.

  - `@hollware/core`: the config (`defineConfig`, `defineCollection`, `defineComponent`), the contracts and their opt-in factories, the nine operation specs and the Markdown pipeline on Comark.
  - `@hollware/server`: `createHollware(config)`, the Worker with the MCP endpoint behind personal tokens and the read-only `Hollware` entrypoint for sites, and the D1 migrations.
  - `hollware`: the CLI's `init`, `migrate`, `token` and `import`.

## 0.0.2

### Patch Changes

- [`d834e1e`](https://github.com/hollware/hollware/commit/d834e1e6cff6d04795842f0d847af64067f104af) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Releases now ship from the `release` branch and are published directly from CI with provenance, after the maintainer approves the `npm` environment (ADR-015). The packages themselves are unchanged.

## 0.0.1

### Patch Changes

- [`622b862`](https://github.com/hollware/hollware/commit/622b8621227246aec6425471de2b257516cea3e0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - First release: the package skeletons. Nothing is usable yet; this release proves the publishing pipeline end to end.
