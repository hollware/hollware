# @hollware/admin

## 3.0.4

### Patch Changes

- [#320](https://github.com/hollware/hollware/pull/320) [`5d16066`](https://github.com/hollware/hollware/commit/5d160667cc761d2311cc68279ce5ddc7f2a9a654) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The Worker logs `store_unplaced` also when the database is in a region Hollware does not know, and `create_site` then leaves the store of the new site to the first request. Before, that site was made without a region and nothing said so. The log line comes once for each site in each isolate of the Worker. The explanation of an invalid field again reads only the numbered items of an array. The mark of the admin and of the sign-in pages is drawn with the same points in a shorter path.

## 3.0.3

No changes in this release.

## 3.0.2

No changes in this release.

## 3.0.1

Upgrading from 2.5.1, the last published release: 3.0.1 also ships everything in the 3.0.0 section of this package's CHANGELOG.md, a major version that was never published on its own. Move every package of Hollware together, and follow https://hollware.com/docs/upgrade/ for a project configured by `wrangler.jsonc`.

## 3.0.0

### Minor Changes

- [#310](https://github.com/hollware/hollware/pull/310) [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Update Comark to 0.10.1. The reparse rebuilds every stored document once, because the Comark version changed.

  Existing projects build their Worker with `hollware()` of `hollware/vite`, which merges no chunks that import each other: without it a build can mix Comark with Hollware's modules in such chunks, and the Worker then answers 500.

  What readers can see:

  - An image written without alt text (`![](/a.png)`) renders with `alt=""`.
  - A tight list item that holds a nested list renders its words without a `<p>`.
  - Text after a `{` that is never closed stays in the paragraph, and is no longer reported as an attribute.
  - The renderers drop an `as` that is not a plain tag name. A component bound to `props` gets `key` as a string in Vue and Nuxt, and no `key` in React.

  Frontmatter still ends at the first line that starts with `---`, as before, so stored files read the same. The Markdown write path loads `comark/core` without Comark's default plugins, so the Worker is 4.3 KiB smaller and a write uses less CPU. `@hollware/vue` and `@hollware/nuxt` no longer declare `comark`, which they never imported.

### Patch Changes

- [#310](https://github.com/hollware/hollware/pull/310) [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin runs on Vue 3.5.48, Vue Router 5.7.6 and tiptap 3.35.3.

- [#310](https://github.com/hollware/hollware/pull/310) [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin's tables run on TanStack Table 9, with only the sorting, search, pages and selection they use, and no longer on Nuxt UI's table.

- [#310](https://github.com/hollware/hollware/pull/310) [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin's stylesheet leaves out the themes of the Nuxt UI components it never shows, so it reads about 7 KiB less before its first screen.

- [#310](https://github.com/hollware/hollware/pull/310) [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin runs on Nuxt UI 4.13.3.

- [#310](https://github.com/hollware/hollware/pull/310) [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `@hollware/react` no longer depends on `@hollware/core`, which it never imported. The admin builds without `@iconify/vue` and `@codemirror/commands` of its own: Nuxt UI and `codemirror` bring the copies it runs.

## 2.5.1

Upgrading from 2.4.1, the last published release: 2.5.1 also ships everything in the 2.5.0 section of this package's CHANGELOG.md, which was never published on its own (signing out everywhere from the admin, bounded tokens, and the `hollware/vite` plugin).

### Patch Changes

- [#306](https://github.com/hollware/hollware/pull/306) [`3c931c1`](https://github.com/hollware/hollware/commit/3c931c1009ea309625353f249470365f103b56be) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A bounded token stays bounded while a Worker of 2.4 still serves after `hollware migrate`. `hollware token create` with `--collections`, `--paths` or `--changeset` stores the token's scopes in its bounds and none in its `scopes` column, so a Worker of 2.4, which reads no bounds, grants it no operation: it answers the protocol of MCP with no tool, and refuses with 403 every tool call and every protected route of `/v1` and `/v1/admin` (the public index and OpenAPI routes still answer); Hollware reads the scopes of a bounded token from its bounds. Hollware refuses, for its bounds, a token whose stored bounds are incomplete: bounds that are not JSON or bound nothing, a list of collections or paths that is empty or not of text, a ChangeSet that is not text, no list of scopes (no published release stored them), or bounds on a read token. `parseTokenBounds` of `@hollware/core` is that one rule: the Worker checks a token with it, `hollware token list` shows such a token as `refused (bounds)`, `GET /v1/admin/tokens` answers it with `refused: true` and no scopes, and the admin's list of tokens shows it as refused, to revoke and replace with a new token. `hollware token list` and the admin's list of tokens show a bounded token's scopes from its bounds.

  A bounded token reads no public path or URL: every operation it calls answers it each entry's `path` as `null` (in `entry`, `entries`, `related`, `references`, `referrers`, the items of `get_changeset`, the entries of `port_change` and each result of `search`), each passage's `url` of `search` as `null`, and the `fromPath` and `toPath` of the redirect `move_entry` answers, in a ChangeSet or not, as `null`, as `describe_site` answers it no routes. A field of the content named `path` or `passage`, in the frontmatter or the document, reads as written.

  A bounded token's answer with a null element in its results, items, conflicts or referrers reads as written. The admin's first steps count an agent connected only for a personal token it does not refuse.

- [#306](https://github.com/hollware/hollware/pull/306) [`3c931c1`](https://github.com/hollware/hollware/commit/3c931c1009ea309625353f249470365f103b56be) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A bounded token whose member's role allows none of its scopes, as when a member is lowered to reviewer after its token was made, is refused for that reason and no longer as revoked: MCP and `/v1/ops` answer it 403 `insufficient_role`, with the CORS headers of any other refusal and the fix to give the member a role that allows them or to revoke the token, and `ops()` of the service binding throws a `HollwareError` of the new code `insufficient_role`, with the same message and fix. `boundedGrant` of `@hollware/core` answers why it refuses a token, `bounds`, `role` or `member`, instead of `null`. `GET /v1/admin/tokens` answers that reason as `refusal` beside `refused`, the admin's list of tokens says what to do for each, and `hollware token list` shows `refused (bounds)`, `refused (role)` or `refused (member)`. `hollware token create --member` refuses bounds whose scopes the agent's role allows none of, and says which scopes it allows.

- [#306](https://github.com/hollware/hollware/pull/306) [`3c931c1`](https://github.com/hollware/hollware/commit/3c931c1009ea309625353f249470365f103b56be) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `hollware token list` and the admin's list of tokens show a token in the order the Worker checks it: revoked, then expired, then refused, so an expired token whose member left or whose bounds are incomplete shows as expired. `boundedGrant` of `@hollware/core` refuses for its role a token without bounds whose member holds no known role, as the Worker grants it nothing, and both lists show it as `refused (role)`. `GET /v1/admin/tokens` and `hollware token list` list the scopes a token stores, as before, limited to those the Worker grants it, without those they imply: of a token without bounds those its member's role allows, and only `content:read` for a read token; of a bounded token those of its bounds that are bounded scopes its member's role allows.

## 2.5.0

Not published to npm; its changes ship in 2.5.1.

### Minor Changes

- [#303](https://github.com/hollware/hollware/pull/303) [`042498e`](https://github.com/hollware/hollware/commit/042498e2a0b61b26516fd0ad6cad67f809e5dcb8) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Signing out everywhere ends earlier admin sessions and stops their renewals and scheduled writes. Other connected apps retain their grants. If KV is unavailable during migration, requests with older unclassified grants can fail temporarily. Retry after recovery. Hollware records admin clients in D1 and clears closed grants in bounded background batches.

  If the public URL changed, set `HOLLWARE_PREVIOUS_ADMIN_ORIGINS` to the former origins separated by spaces before deploying. Keep the original OAuth KV namespace. Loading the admin configuration imports the former callback registrations into D1. D1 records the import for that origin list once each former origin has a registration; until then the admin configuration answers `X-Hollware-Admin-Migration: retry`. Signing out everywhere repeats the check for registrations that arrived late. Remove the variable after verifying both callback registrations for each former host in D1.

  Run both database migrations before deploying. If KV is unavailable, Hollware retains the unresolved origins in D1 and retries before acting on unmarked grants or advancing their cleanup.

### Patch Changes

- [#303](https://github.com/hollware/hollware/pull/303) [`042498e`](https://github.com/hollware/hollware/commit/042498e2a0b61b26516fd0ad6cad67f809e5dcb8) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Connected apps and personal tokens keep working after a sign-out everywhere: Hollware checks whether a grant belongs to the admin only when the admin cutoff decides, reads D1 before KV, and no longer reads KV for an app connected after the cutoff. A grant of a client D1 already records as the admin is refused during a KV outage instead of answering 503. Repeated sign-outs during an import keep each former origin once. A cleanup queued behind a pending import still runs while KV is unavailable. A former origin whose admin registration only D1 holds counts as imported, so the import stops answering retry. The account page marks admin grants from what D1 records, without KV, and revokes an app connected after the cutoff without KV. An earlier app a KV outage keeps it from classifying is listed as not classified yet (`admin: null`) with its revoke disabled until KV answers again, and warned of as publishing alone when it holds `content:publish`, as any app but the admin is; it imports pending origins at most once per request and reads the admin registrations of D1 once. Only a KV failure moves a pending import behind the other cleanups; a run that runs out of time keeps its place.

## 2.4.1

### Patch Changes

- [#302](https://github.com/hollware/hollware/pull/302) [`64e3092`](https://github.com/hollware/hollware/commit/64e3092146d42b15615d6befe8241b6ff2963d4e) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Keep a layout's save disabled, and say so beside it, while the layouts of the ChangeSet are being read or could not be read, instead of a save that did nothing.

- [#302](https://github.com/hollware/hollware/pull/302) [`64e3092`](https://github.com/hollware/hollware/commit/64e3092146d42b15615d6befe8241b6ff2963d4e) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Check links against the pages readers follow in copied content versions and grouped reviews, including when the original page moves or goes offline. Keep fallback redirects when a move removes a more specific one. Show layout read errors in the admin's selected language.

  Confirm warnings across the group together. Keep a request for one page separate from a larger pending review. Check the identity of the restored site before serving original files and backups.

  Store daily backups under `backups/<site>@<created_at>/<date>.json` in R2. Old files remain intact outside automatic retention. Verify their site identity before copying them to the matching prefix to restore listing and downloads.

  Required upgrade steps for each site with legacy backups, including sites in the trash

  1. Before switching Workers, compare the site's D1 `created_at` with historical site records. Select only dates you can attribute to that creation. The legacy format does not record the creation. Leave ambiguous objects isolated for manual recovery.
  2. In this checkout run `node scripts/adopt-backups.ts --config <config> <site> <created_at> <date>...` with a dedicated Wrangler config pointing at remote DB and remote BACKUPS (or MEDIA) bindings. Check the output against your inventory. The script verifies the D1 timestamp, site and backup dates without changing the site's trash status.
  3. Repeat with `--apply` and verify the copies before switching Workers. It keeps existing destination keys and original files. Repeat for any backups written during the rollout. The new Worker only lists and serves scoped backups. Manage retention of the old prefix separately after verifying the migration.

- [#302](https://github.com/hollware/hollware/pull/302) [`64e3092`](https://github.com/hollware/hollware/commit/64e3092146d42b15615d6befe8241b6ff2963d4e) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Keep telling the person, in a notification with a way to load the page again, why a page did not open when the sign-in cannot be renewed.

- [#302](https://github.com/hollware/hollware/pull/302) [`64e3092`](https://github.com/hollware/hollware/commit/64e3092146d42b15615d6befe8241b6ff2963d4e) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Protect published links during moves and show all blocking references in ChangeSet previews. Refresh removed and recreated sites after a restore, recover queued events, and retry incomplete semantic results. Stop grant cleanup at its deadline. Keep a saved edit when an older read arrives late. Recheck layouts before editing and offer a retry when the admin cannot read the account. Honor the server's retry delay and cancel pending retries on sign-out or site changes. Load search and event handlers on demand and skip building the RPC context on cache hits. Read a named translation revision once per write.

## 2.4.0

### Patch Changes

- [#295](https://github.com/hollware/hollware/pull/295) [`177242f`](https://github.com/hollware/hollware/commit/177242f516a823e566a6f8a4cff1d65cf040d127) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The entries that keep a block type from being changed or deleted stay on its page, for that ChangeSet and that definition, until you change it or try again. The migration you type and its conflicts belong to one proposal: another ChangeSet or a newer revision starts them again.

- [#295](https://github.com/hollware/hollware/pull/295) [`177242f`](https://github.com/hollware/hollware/commit/177242f516a823e566a6f8a4cff1d65cf040d127) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The pages of menus, recipes and block types keep what you typed, layouts included, when a read of the site fails again: the error shows above the page, and nothing is saved until the site is read.

- [#295](https://github.com/hollware/hollware/pull/295) [`177242f`](https://github.com/hollware/hollware/commit/177242f516a823e566a6f8a4cff1d65cf040d127) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A menu, recipe or block type is read again each time you choose it, and a block type proposes no migration until that read ends. Try again reads the layouts of a ChangeSet too, a failed list of the open ChangeSets is shown with a way to try again, and the layouts of a ChangeSet that is no longer open cannot be saved.

- [#295](https://github.com/hollware/hollware/pull/295) [`177242f`](https://github.com/hollware/hollware/commit/177242f516a823e566a6f8a4cff1d65cf040d127) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Saving, deleting and migrating menus, recipes, layouts and block types need the scopes their operations ask for, and a new ChangeSet the scope that opens one: a person without them reads the page with those buttons off.

- [#295](https://github.com/hollware/hollware/pull/295) [`177242f`](https://github.com/hollware/hollware/commit/177242f516a823e566a6f8a4cff1d65cf040d127) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A stale menu, recipe or block type of a ChangeSet shows what the ChangeSet holds, read only, with Load it again, which says first that it drops what you typed and holds the page until the read ends.

- [#295](https://github.com/hollware/hollware/pull/295) [`177242f`](https://github.com/hollware/hollware/commit/177242f516a823e566a6f8a4cff1d65cf040d127) Thanks [@sergioazoc](https://github.com/sergioazoc)! - After a save, a form of the admin shows what the save wrote even when the refresh that follows every write takes the place of its own read, so the next save goes at the revision it wrote.

- [#299](https://github.com/hollware/hollware/pull/299) [`278e2f9`](https://github.com/hollware/hollware/commit/278e2f93706cbe6348e45aefaaf2de8034cf50dd) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin is 5.7 KiB smaller: it checks the name of a menu without carrying the schemas of every operation, as `menuName` has a module of its own in core.

- [#294](https://github.com/hollware/hollware/pull/294) [`03e221b`](https://github.com/hollware/hollware/commit/03e221b17a683ff3be670a0e51082f11b7a90807) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The Agents page says that its recent deliveries are those that reached their agent and those still failing on an event not yet delivered.

- [#293](https://github.com/hollware/hollware/pull/293) [`3291368`](https://github.com/hollware/hollware/commit/3291368ca9823ff22f11c062c39ce6a35235c8e6) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Giving up on a `review.requested` event marks failed, in the write that gives its dispatch up, every review agent it did not reach, also when no attempt was recorded, and no agent when the dispatch was already given up; a delivery recorded for a failed agent queues it again in the same write and keeps its comment, and the upgrade queues again the failed agents whose delivery was already recorded; a new attempt no longer shows a failed agent as queued before it succeeds, and an event that the same dispatch delivers after giving it up, not one sent again, is written in the activity log as `event.deliver`.

- [#289](https://github.com/hollware/hollware/pull/289) [`1cd70df`](https://github.com/hollware/hollware/commit/1cd70dfec0b9d608750f60e66ef7fddfbb336e48) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A refresh token known to be current whose renewal cannot be marked, after two tries, is kept and not renewed: the token endpoint answers 503 `temporarily_unavailable` with `retry-after: 5`, well inside the minute of grace, and the next try renews it, instead of renewing a token whose retry would then disconnect the app. When another renewal rotated and marked it meanwhile, it renews as that renewal's retry. A token read before KV shows it is still renewed, and the mark that cannot be written after is logged as `rotation_unrecorded`. On that answer, and on any other 5xx, the admin waits as long as it is told, up to 30 seconds, and tries once more; if that fails too it keeps its sign-in and renews at the next call, instead of sending the person to sign in, and a page it cannot open says why. The one-time code of a sign-in is sent once.

## 2.3.1

### Patch Changes

- [#285](https://github.com/hollware/hollware/pull/285) [`35d74fc`](https://github.com/hollware/hollware/commit/35d74fccdb5ee1d522c388b686f267742b55f469) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A menu, recipe or block type is read again when the site puts another ChangeSet live between the reads of its own; a block type proposes no migration while its writes are locked, and a page whose first read failed shows the error without a loading line.

- [#285](https://github.com/hollware/hollware/pull/285) [`35d74fc`](https://github.com/hollware/hollware/commit/35d74fccdb5ee1d522c388b686f267742b55f469) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A menu, recipe or block type is read between two reads of its ChangeSet and read again while another write moves it, then told as an error to try again; a ChangeSet that is no longer open is told the same way, and a stale one shows its warning above the definition, which stays on the page to read.

- [#285](https://github.com/hollware/hollware/pull/285) [`35d74fc`](https://github.com/hollware/hollware/commit/35d74fccdb5ee1d522c388b686f267742b55f469) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A menu, recipe or block type opens in a ChangeSet only once the admin knows whether it is stale: until then nothing can be saved or deleted, and when that read fails the admin says why and offers to try again.

- [#285](https://github.com/hollware/hollware/pull/285) [`35d74fc`](https://github.com/hollware/hollware/commit/35d74fccdb5ee1d522c388b686f267742b55f469) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The pages of menus, recipes and block types tell a failed read of the site, with a way to try again, instead of loading forever, and what a block type's change breaks follows the ChangeSet and the proposal read, not an earlier save.

- [#285](https://github.com/hollware/hollware/pull/285) [`35d74fc`](https://github.com/hollware/hollware/commit/35d74fccdb5ee1d522c388b686f267742b55f469) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A menu, recipe or block type is saved or deleted in a ChangeSet only while the admin knows it fresh: not while it is read again, nor after that read failed, which the page shows with a way to try again. A definition the ChangeSet moved while it was read is read again, and the menus page keeps its ChangeSet picker while it loads.

- [#285](https://github.com/hollware/hollware/pull/285) [`35d74fc`](https://github.com/hollware/hollware/commit/35d74fccdb5ee1d522c388b686f267742b55f469) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin tells in Spanish that another entry is published in the translation group an entry would be published in.

- [#285](https://github.com/hollware/hollware/pull/285) [`35d74fc`](https://github.com/hollware/hollware/commit/35d74fccdb5ee1d522c388b686f267742b55f469) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A sign-in to the admin started before it named a site no longer keeps the text `undefined` as the site of the tab, which made every later sign-in in it ask for an unknown site.

- [#285](https://github.com/hollware/hollware/pull/285) [`35d74fc`](https://github.com/hollware/hollware/commit/35d74fccdb5ee1d522c388b686f267742b55f469) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A person of the admin no longer saves or deletes, without `proposal`, a menu, recipe, block type or layout that the site changed since a ChangeSet did, in that ChangeSet: the server answers conflict, checked in the same write, as such a save left the review in conflict, and the admin says so. A write with `proposal` still sets it over the live one: the layout editor of the admin sends it, at the live revision, to reconcile a stale layout, and an agent may too.

## 2.3.0

### Patch Changes

- [#278](https://github.com/hollware/hollware/pull/278) [`70b91af`](https://github.com/hollware/hollware/commit/70b91af0897a4967532d1d59b6bce54c1835481c) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A form of the admin saves at the revision it was typed over. When someone else changes the same menu, recipe, layout, block type or setting meanwhile, the save answers a conflict and keeps what you typed, and it no longer overwrites their change. Recipes shows the layouts as the chosen ChangeSet holds them, and saving one part of a page keeps what you typed in the others.

- [#281](https://github.com/hollware/hollware/pull/281) [`3624b0a`](https://github.com/hollware/hollware/commit/3624b0ae0ebad55b81f3d8ff6ddff9fa4428e12f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The dependencies are the latest of 2026-12-18: hono 5.0.3, the stable 5.0, with its fixes of a trailing slash that skipped middleware and of a validator that read no body under a repeated `Content-Type`; `@simplewebauthn/server` 14.2.1, `@levischuck/tiny-cbor` 0.4.2 with bounds checks, `@cloudflare/workers-oauth-provider` 1.4.2 and `@cfworker/json-schema` 4.1.9. The starter builds its Worker with a second `codeSplitting` group that merges the lazy chunks the same entries load, up to 16 KiB, about 12 KiB less in all; a project copies the `build` block of its `vite.config.ts` to have it.

- [#277](https://github.com/hollware/hollware/pull/277) [`070e813`](https://github.com/hollware/hollware/commit/070e8134df7f02800713bfa9a49b81622b853a69) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin weighs a tenth less, and its first screen a good part less: the Markdown editor, the comparison of two texts and each language load when they are opened. The editor of Markdown no longer completes HTML tags, nor colors the code inside an HTML block.

- [#273](https://github.com/hollware/hollware/pull/273) [`66e563c`](https://github.com/hollware/hollware/commit/66e563cbb6c9b5f10672d91b0a463ccf234497e0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The first time a provider proves the address of an account, every way in made before is closed in one step: its passkeys, its sessions, its personal tokens, the delegations it gave to agents and the apps it connected, which are refused from then on even if their records outlive it: they cannot refresh. What was scheduled before does not run, not even when the same app connects again or the same person signs in: schedule it again. Whoever opened an invitation to another person's address keeps nothing of the account once that person signs in. Its read tokens stay, as a site may read with them: revoke in the admin those you do not know. The account of the provider is linked in that same step, so nobody is left with no way in, and the activity log says in a line of its own how many passkeys, sessions and tokens were closed; add your passkey again from your account. Signing out everywhere ends the sessions of the admin that are open, however many grants are on record.

- [#266](https://github.com/hollware/hollware/pull/266) [`70a6fdd`](https://github.com/hollware/hollware/commit/70a6fddb1d9ce126fba6683e8b7d75f5b088f55b) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `get_operation` gives the answer of a change to who ran it, to an owner and to who holds the scopes it needs; to others it says who ran what and when, with `withheld` in place of the answer, and the activity of the admin says so too. The answer of `revoke_grant` is only for who ran it and an owner. An agent woken for one review reads only the answers of what it ran.

- [#267](https://github.com/hollware/hollware/pull/267) [`ea5cbbd`](https://github.com/hollware/hollware/commit/ea5cbbde83a3359922ca397c0fd24329da4e1a3c) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Two uses of one refresh token at once keep the grant, as the minute of grace starts before the token is rotated, and no longer starts again each time the token comes back. The admin renews its token once for all the calls that need it. Once the person signs out or switches site it sends nothing more and goes only there, whatever sign-in or renewal was under way.

  Anonymizing a former member also erases the preview links they made and their mark on the entries they had open, whose content stays, and writes D1 in one step: when it fails, the person stays in the list, so it can be asked again.

- [#272](https://github.com/hollware/hollware/pull/272) [`f6ee1dd`](https://github.com/hollware/hollware/commit/f6ee1dd07617d0e0959382b62bcd44c8fdf7c0e9) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A published page keeps its path on the site. A change of the structure whose routes would answer it is refused, with the pages it would take: a new content version named as a page with children, a new collection, another route, a deeper nesting, or a ChangeSet that makes another version the default. A page whose path another route answers is blocked from being published, with `unique-slug.route`, and a published one is not moved to such a path: `move_entry` answers `taken`. The store of the site checks it once more at the end of every write, so neither a rollback, a restored version, a copy nor two writes at once hides a page: that write is refused with `conflict`. The routes of a deleted content version and its depth no longer change, so its old paths keep their redirects unless another route takes them, and a route is read without its query. `import` saves a draft whose path another route answers, as `create_draft` does.

## 2.2.2

No changes in this release.

## 2.2.1

### Patch Changes

- [#258](https://github.com/hollware/hollware/pull/258) [`7de99cb`](https://github.com/hollware/hollware/commit/7de99cbb607f2cbf933626dc04b246dd4391a453) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The evidence form of a ChangeSet closes when its record is refused because the ChangeSet or the site moved, where a second try sent the same old snapshot: read the ChangeSet again and record what you find.

## 2.2.0

### Minor Changes

- [#249](https://github.com/hollware/hollware/pull/249) [`6af230a`](https://github.com/hollware/hollware/commit/6af230a8c13d1ed5809a7b8a3069ffe1ebcf06b1) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A Block types page in the site settings edits a block type in a ChangeSet, lists the published entries a change breaks and the drafts that hold its blocks, and proposes their migration.

- [#241](https://github.com/hollware/hollware/pull/241) [`c23f961`](https://github.com/hollware/hollware/commit/c23f961853b8f57a4a35fb56d8a8c80cc9af24c6) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The operations of the activity page show the model a client claimed, marked as claimed, and the detail of a receipt its issuer and the digests of its input and result.

- [#238](https://github.com/hollware/hollware/pull/238) [`95f9fd6`](https://github.com/hollware/hollware/commit/95f9fd668bd5fb0c13bcddd7c45ce9fcb5e03e11) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The General settings edit the locales each locale falls back to. A translation behind its source shows, from `compare_translation`, the sections and fields of the source that changed and the source as it was translated against what it publishes, and "Mark as up to date" saves it as made from that revision. A translation started from an entry records the source it translates: the first of its fallbacks, or the default locale, that has the entry.

- [#245](https://github.com/hollware/hollware/pull/245) [`ea4cd65`](https://github.com/hollware/hollware/commit/ea4cd65a1132dce69baab7573ea9ad8e3231c6bc) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Evidence on a ChangeSet, for the person who decides on it: `record_evidence` records what a check found at the snapshot `get_changeset` gives, and `list_evidence` lists it with its producer, as its credential proves it, whether that producer is independent of everyone who changed the ChangeSet, the model its client claimed, its coverage and whether it is still current. Evidence goes stale once the ChangeSet, what the site publishes, its definition or the build of Hollware moves, or its grant is revoked, and it approves, activates and publishes nothing. An owner of the admin issues an agent a grant to review one ChangeSet waiting for review: it reads and records evidence on that ChangeSet only, at that generation, and ends once the ChangeSet changes. The admin shows the evidence, who changed the ChangeSet, records a person's check and issues that grant.

- [#236](https://github.com/hollware/hollware/pull/236) [`3c91019`](https://github.com/hollware/hollware/commit/3c9101959a93e8e8874b0e67cea472929ca920f0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An image has an alt per locale: `update_asset` with `locale` sets the alt the entries of that locale read where an image has no alt of its own, in `asset_alts` of version 26 of the site store's schema, while the default locale keeps the alt itself. `get_entry` and `list_entries` give an image the alt of the entry's locale, in its HTML, its document and `images`, and a read cache drops what it kept the moment one changes. The asset `get_asset`, `list_assets` and `upload_asset` answer carries `alts` and `sha256`, and a backup carries the alts. `altIn(asset, locale)` of `@hollware/core` picks the alt of a locale. The Images page of the admin edits the alt of each locale.

- [#236](https://github.com/hollware/hollware/pull/236) [`3c91019`](https://github.com/hollware/hollware/commit/3c9101959a93e8e8874b0e67cea472929ca920f0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `list_asset_usages` lists every use of an asset: in what an entry publishes, in its later draft and in the items of open ChangeSets, with the entry, its content version and locale, where the reference sits as a JSON pointer, whether it is an image, a link or another field, its section, its own alt and the alt readers get, and the uses counted by state. An entry in the trash and an abandoned or activated ChangeSet are left out. `update_asset` answers `usages`: the uses with no alt of their own, which the new alt reaches at once. The Images page of the admin shows where each file is used, and says how many uses a change of its alt reaches.

- [#248](https://github.com/hollware/hollware/pull/248) [`950a6f7`](https://github.com/hollware/hollware/commit/950a6f7af72682bce98acedcb77529e1b321ecd2) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The copy of `create_content_version` runs as a job of its site's store, a bounded step at a time: a step that throws is retried 5 s later, then 10, 20 and 40 s later, and the fifth throw in a row fails the copy, its receipt and the version it prepared. `cancel_operation` asks a copy to stop: only who ran it, with the scopes it ran with, or someone with `site:owner` may, and its next step deletes the version it prepared and fails its receipt, unless that version is ready already. `get_operation` answers the progress of a copy with `done`, `job`, `retries` and `cancelRequestedAt`, and the admin shows it with a Cancel button. A key that runs again keeps the receipt of a copy that failed. Version 34 of the site store's schema moves the jobs to a `jobs` table, a running copy included.

- [#242](https://github.com/hollware/hollware/pull/242) [`67f57b3`](https://github.com/hollware/hollware/commit/67f57b3c7aef637f782fe41959a5b92f8b78a8ff) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Narrow grants for agents. A person issues a grant to an agent member of a site in the admin (`POST /v1/admin/grants`, the Agents page), never over MCP: it says what it is for, holds only entry scopes (`entries:write`, `changesets:write` and the reads they need) as far as the person, the agent's role and the ceiling of an agent allow, reaches the whole site within its scopes, expires after 24 hours unless asked, 30 days at most, and may carry a budget of changes, revisions and UTF-8 bytes of Markdown. The site store checks every write of a grant as it commits: a change to a ChangeSet another member made answers `insufficient_scope`; a revoked or expired grant writes nothing more, a change already running included; past its budget a change answers the new error `over_budget` (403) with what the grant used and has left. A grant holds on each use what the roles of its agent and of the person who issued it allow, and ends with the membership of either. Each receipt names its grant (`grant` in `get_operation` and `list_operations`), on behalf of the person who issued it, and a refused or failed attempt stays listed when a retry of its key runs again. `list_grants` reads the grants with what each used: an owner every one, a person those they issued, a grant itself; `revoke_grant` ends one, for an owner or its issuer.

- [#240](https://github.com/hollware/hollware/pull/240) [`6592a95`](https://github.com/hollware/hollware/commit/6592a951956938ea7de70ca61448e2e0ce3a66cd) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The Tokens page offers the broad scopes first, and under them the fine scopes of one primitive, such as `menus:manage`, for a token that does one thing: choosing one takes off the broad scope that holds it, choosing a broad scope takes off the fine ones it holds, and the form shows everything the token may do before it is made. An agent's settings offer the fine scopes of an author, chosen the same way.

- [#244](https://github.com/hollware/hollware/pull/244) [`1d50dd6`](https://github.com/hollware/hollware/commit/1d50dd6d4e2b6d4dd9f054e1be041a591e5371d4) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin has a Recipes page in the settings of the site: it reads, saves and deletes a recipe in a ChangeSet, and sets the recipe each collection lays out with. A token may hold `layouts:manage`.

- [#235](https://github.com/hollware/hollware/pull/235) [`2eafa69`](https://github.com/hollware/hollware/commit/2eafa69a43df0ad582ec0131d87e142c94be86be) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin edits the menus of a site at Settings › Menus: a person picks a menu or names a new one, adds, removes, moves, indents and outdents its items with the items below them, labels each in every locale of the site, the default one marked when it lacks a label, and links each to an entry found by search, a path, a URL, or nothing for a heading. Save to ChangeSet sets it with `set_menu`, at the revision `get_menu` gave, in an open ChangeSet or a new one; Delete calls `delete_menu`. The page of a ChangeSet lists the menus it creates, changes or deletes, marks those the site changed since, and links each to its editor in that ChangeSet; a ChangeSet that only changes menus can be sent for review.

- [#235](https://github.com/hollware/hollware/pull/235) [`2eafa69`](https://github.com/hollware/hollware/commit/2eafa69a43df0ad582ec0131d87e142c94be86be) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An entry a menu of the site links to stays published: `unpublish` outside a ChangeSet and `schedule_unpublish`, now or at a time, answer `blocked` with the new field `menus`, each `{ name, item }`, the items that link to it. Set those menus without the link in a ChangeSet that goes live first. The admin names the menus when it cannot unpublish an entry.

- [#236](https://github.com/hollware/hollware/pull/236) [`3c91019`](https://github.com/hollware/hollware/commit/3c9101959a93e8e8874b0e67cea472929ca920f0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An agent uploads a file larger than a tool call carries in two steps: `request_upload` answers one URL per part, valid for 60 minutes and shown once, the agent PUTs each part to its URL with no Authorization header, and `complete_upload` makes the asset. With `sha256`, a file the site has answers `exists`, and a file that is not that hash is refused and nothing is kept. The admin uploads through the same operations.

### Patch Changes

- [#250](https://github.com/hollware/hollware/pull/250) [`0a5d3be`](https://github.com/hollware/hollware/commit/0a5d3be6753acd7860887c66f262c9b98a0005e0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A ChangeSet's page keys what it shows by the digest `get_changeset` answers, besides its generation and hash: once the ChangeSet, a draft under it, what the site publishes or the definition moves, the pages of entries start again, a block type, recipe or layout that was open closes, an open entry reads its changes again at the new digest, and a settlement in progress is kept above the pages, by ChangeSet and entry, for each part whose conflict is still the same; it is read again before it is sent, and sent only while every part is still settled, and an answer for the old read is dropped, so nobody approves other than what they saw. Its pages start from a read the admin already had and count each entry once, so approving waits until every entry is on the page.

- [#250](https://github.com/hollware/hollware/pull/250) [`0a5d3be`](https://github.com/hollware/hollware/commit/0a5d3be6753acd7860887c66f262c9b98a0005e0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A ChangeSet that changes only block types, recipes or layouts can be sent for review from its page, which no longer says it changes nothing.

- [#250](https://github.com/hollware/hollware/pull/250) [`0a5d3be`](https://github.com/hollware/hollware/commit/0a5d3be6753acd7860887c66f262c9b98a0005e0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The page of a ChangeSet lists each block type, recipe and layout it changes, with its change, its revision and whether it went stale, and once one is opened reads what it becomes and what the site has live, at the generation shown.

- [#250](https://github.com/hollware/hollware/pull/250) [`0a5d3be`](https://github.com/hollware/hollware/commit/0a5d3be6753acd7860887c66f262c9b98a0005e0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The page of a ChangeSet shows what it may do below the block types, recipes, layouts and entries it changes, and keeps Approve off until every entry of it is on the page.

- [#255](https://github.com/hollware/hollware/pull/255) [`f801dc7`](https://github.com/hollware/hollware/commit/f801dc711de33809f7f310213ce587c933a7d3f5) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `get_entry` with `layout` answers `layoutFallback` when the recipe of the entry cannot lay it out: the recipe it asked for and the one laid out in its place, or none. An activation at a time records its `layoutWarnings` in its audit line, and the admin shows them after a review is asked and a ChangeSet goes live.

- [#235](https://github.com/hollware/hollware/pull/235) [`2eafa69`](https://github.com/hollware/hollware/commit/2eafa69a43df0ad582ec0131d87e142c94be86be) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `set_menu`, `delete_menu` and `get_menu` change and read the menus of a site in an open ChangeSet. `set_menu` takes the name of a menu, the revision it read (`0` for a new one) and its items, each at a depth, with a label per locale and a link to an entry, a path or a URL, or none for a heading; it keeps the id of each item it read, gives a new one an `mni_` id, and answers `recorded` with the revision, `unchanged`, `conflict` with `currentRevision` once the menu moved, or `invalid` for a label in a locale the site lacks, an item with no label in the default locale but an entry link, a link to an entry the ChangeSet does not publish and a menu over the limits. `delete_menu` records its deletion. `get_menu` answers a menu as stored, as the site has it or as a ChangeSet has it, and resolved for a locale and a content version: each item a reader follows with its href, an entry link at the path of the same page in the version it is served from, and the ids of the items left out, with why. `get_changeset` lists the menus a ChangeSet changes, each `stale` once the live menu moved past the revision it was set at; `describe_site` names the menus of the site; `update_site` keeps them, and answers `invalid` to a definition that would change them. The admin's API calls the three operations.

## 2.1.0

### Minor Changes

- [#227](https://github.com/hollware/hollware/pull/227) [`f31ae1f`](https://github.com/hollware/hollware/commit/f31ae1f165e7b81b9a4e04c087f53832f3b753b2) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `compare_content_versions` compares two versions of a collection, by key or alias, page by page, joined by pageKey and locale: `onlyIn` lists the pages one of them lacks, `changed` the pages whose sections or fields differ, each section `added`, `removed`, `changed` or `moved` and each field that differs, and `identical` the pages the same in both, where a fix of one applies to the other as is. `view` compares what each publishes or the latest revision of each entry, `locale` and `only` narrow it, and `nextCursor` pages it by pageKey. The admin's versions of a collection compare two of them and link each page to its entry in its version, which the entry page opens with `?contentVersion=`.

- [#226](https://github.com/hollware/hollware/pull/226) [`7313856`](https://github.com/hollware/hollware/commit/7313856e3bba0395dd3570d62efa51c4251af897) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `delete_content_version` deletes a version that `stable` does not name, never the last one: its entries stay stored but leave every read and search, which answers `unknown_content_version` for its key, and each path it published redirects (301), with the redirects of other versions that led to its pages: with `redirectTo` a key, to the page of that version with the same pageKey or at the same path, and with a path, to the page there. A page left with nowhere to go answers `invalid`, naming it, and nothing changes; the other aliases that named it go. With `changeset` the deletion waits in that ChangeSet, `get_changeset` lists it, and its activation writes the redirects in its batch; a rollback brings the version and its paths back. A deleted version keeps `redirectTo` in its definition. `restore_content_version` brings the entries and redirects of one version back to a release and touches no other, for a person of the admin only; an archived version answers `archived` and a deleted one is refused. The admin's versions page deletes and restores a version.

- [#223](https://github.com/hollware/hollware/pull/223) [`23fd9d6`](https://github.com/hollware/hollware/commit/23fd9d6c98822822f2fe2835a4cd6e1678069d66) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The versions of a collection are managed over MCP and in the admin, all with `schema:admin`: `create_content_version` adds an empty version under a key, with the definition of `from` (stable when not given), in prerelease and public; `update_content_version` changes the label, order, maintenance, visibility or indexing of a version named by its key, never an alias, and an archived version answers `archived` to every write of its entries; `set_content_version_alias` points an alias at a ready version, or removes it with `null`, and `stable` moves but is never removed. `list_entries` answers the `contentVersion` it listed, even with no entries, and the list tags of `@hollware/nuxt` end with it.

- [#220](https://github.com/hollware/hollware/pull/220) [`a9def53`](https://github.com/hollware/hollware/commit/a9def53ff6405427ac630886b661100fbbec50ff) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A collection with versions is one collection to an agent and a site: every operation takes and answers it by its family's name with an optional `contentVersion`, a key, or on a read an alias (`stable` when not given). A write names the key of a version, never an alias; a version that is unknown, still preparing, or private to a read of what is published answers the new error code `unknown_content_version` (404 over HTTP). `describe_site` shows a family once, with the schema of the version asked for and its `contentVersions`. `enable_content_versions` (`schema:admin`) makes a collection the first version of its family under `stable` without changing a URL, and the admin's page of a collection does it too.

- [#228](https://github.com/hollware/hollware/pull/228) [`d90dd38`](https://github.com/hollware/hollware/commit/d90dd38faef8adbdacdfd71ecea440754016b92b) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `port_change` carries the change a revision made to a page of one version of the content to the same page, by pageKey and locale, of other versions, in one ChangeSet: a three-way merge by sections and fields, with the revision before it as the base and the target as the ChangeSet has it, else as the site publishes it, else its latest revision; the page keeps its place. A page that merges is written in the ChangeSet; one where the version changed the same part otherwise waits there, unwritten, and `get_changeset` shows it under `port` with its conflicts until `resolve_item` settles it, part by part as a rebase. `request_review` and `activate_changeset` answer `unresolved` while a port waits. Versions without the page come back in `missing`, archived ones in `archived`, and pages that have the change already in `unchanged`. The admin carries a revision of the history of an entry to the versions picked, into an open or a new ChangeSet, and settles a port where it settles a rebase.

- [#225](https://github.com/hollware/hollware/pull/225) [`8ad3026`](https://github.com/hollware/hollware/commit/8ad3026332f5690accd188941114da4c810e89e9) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A ChangeSet promotes a content version whole: `set_content_version_alias` and `update_content_version` take a `changeset` and answer `recorded`, and the move of an alias or the state of a version waits in it, in its generation and its hash, beside its entries. `get_changeset` lists them as `versions`, and the admin shows them with its items. Its activation writes the definition in the same batch as its entries, only while the definition is at the version it read, and answers `conflict` otherwise; once `stable` moves under clean URLs, each published page of the old default that the new one does not serve at its path redirects (301) from its old clean path, to the new default's page with the same pageKey, or to its own prefixed path. A rollback of the release brings the definition and its redirects back. The preview of the ChangeSet reads with the default it makes.

## 2.0.0

### Minor Changes

- [#179](https://github.com/hollware/hollware/pull/179) [`27b5881`](https://github.com/hollware/hollware/commit/27b5881ecf2e528d83f331178a0d9d90d7558dc8) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `activate_changeset` puts an approved ChangeSet live, whole, as a release: `{ id, generation, idempotencyKey? }`, for a person of the admin signed in with a passkey with `content:publish`. One batch checks the ChangeSet is still open at the approved generation, the site still at the activation the approval saw and the review still its last decision, then publishes every entry of it (born entries join the site, moves rewrite their descendants and leave redirects), writes a `changeset` release after a `genesis` one when the site had none, and marks the ChangeSet `activated` with its `releaseId` and `activatedAt`. It answers `activated` with the release and the entries whose newer draft of the site it replaced (`replacedDrafts`), or `not_found`, `not_open`, `not_approved`, `void`, `blocked`, `conflict` or `taken`, and writes nothing then. The admin's ChangeSets page puts an approved one live, and `hollware changeset get` prints when one went live.

- [#209](https://github.com/hollware/hollware/pull/209) [`da0f432`](https://github.com/hollware/hollware/commit/da0f432feb16c10bb87a18b15d20be3483fdb864) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A collection stored in D1 keeps its `body`, the heading level where a section starts and the headings every entry has. In the admin, a person sets how each field merges, whether sites filter and sort by it, and which collection it points to, plus where the sections of the body start; an entry shows its sections, goes to one, and moves or deletes one with its hash, asking to load the entry again when someone changed it first; a revision names the sections that differ from the latest.

- [#201](https://github.com/hollware/hollware/pull/201) [`1cc1d74`](https://github.com/hollware/hollware/commit/1cc1d74ca5f699429dd66f1f50a8988270a9eec1) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The editor saves the part of an entry that changed, a section or some fields, so a person and an agent who edit different parts of one entry do not stand in each other's way; a change it cannot name saves the whole file.

- [#210](https://github.com/hollware/hollware/pull/210) [`6aef803`](https://github.com/hollware/hollware/commit/6aef803a968c6c646ac8fd0307f373874a32f949) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin settles a stale entry of a ChangeSet part by part: each field, section, order, place or link shows what the site published when the ChangeSet took it, what the ChangeSet has and what the site has now, with the diff of each side for a section; the person keeps either side or writes the value or the Markdown, and `resolve_item` runs at the generation read, saying so when parts are left or the ChangeSet changed meanwhile. "Bring it up to date" rebases the ChangeSet and says how many entries are left to settle. Once a ChangeSet changed after its approval, its page counts the entries as approved, changed and added, shows only those that changed unless asked, and the diff of each from what was approved.

- [#182](https://github.com/hollware/hollware/pull/182) [`e60c592`](https://github.com/hollware/hollware/commit/e60c592d80f7229798432121af84cd246de68539) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin shows a ChangeSet whole: what each entry changes with its diff and verdict, its generation and base, its review and approval, and only the actions its state and the person allow, saying why a button is off; it asks for a review, approves, sends back, puts it live now or at a time, cancels the time, and goes back to a release after naming what the releases it undoes changed. Each change of `get_release` gives its last known `path` and the `entry` it is now (collection, locale, slugs and title), so a release names pages, not ids. `/v1/admin/me` says whether the person signed in with a passkey.

- [#163](https://github.com/hollware/hollware/pull/163) [`fcdcef8`](https://github.com/hollware/hollware/commit/fcdcef80e81c2ed977dea18f1a1741c829f301ef) Thanks [@sergioazoc](https://github.com/sergioazoc)! - ChangeSets: create_changeset opens one, get_changeset reads it, list_changesets lists them and abandon_changeset drops an open one. The same over the ops binding, `hollware changeset` and a ChangeSets page in the admin. Migration 0048 adds the table changesets.

- [#189](https://github.com/hollware/hollware/pull/189) [`a98e7ca`](https://github.com/hollware/hollware/commit/a98e7cadf998786bcabd7f4ec95d028d65beeefe) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `get_changeset` answers a page of the entries a ChangeSet changes, each with what it does and how many errors and warnings its contracts find, with `total` and a `nextCursor` bound to the generation (an older one answers `conflict`); `item` reads one entry whole, with its published and proposed Markdown, the diff and the verdict. `get_release` pages its changes the same way. A campaign over the cap of one MCP answer is read whole. The admin lists a ChangeSet's entries a page at a time and loads each one's diff when opened.

- [#172](https://github.com/hollware/hollware/pull/172) [`248ce5d`](https://github.com/hollware/hollware/commit/248ce5d70a7605df5c6bcf903aa03593e0fff5ce) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The preview of the draft of one entry is a preview like the one of a ChangeSet: `preview_entry` (MCP) and the admin's "Open on the site" make a link with a ticket that opens once, and its session reads the published site with the entry's latest revision over it, until the entry is deleted. The admin's frame opens its own link with `hollware-embed=1`: its POST sets no cookie and the session travels in `hollware-session` for that page only, `private, no-store` with no referrer. `redeem` answers `changeset` or `entry`.

- [#199](https://github.com/hollware/hollware/pull/199) [`c89eb44`](https://github.com/hollware/hollware/commit/c89eb448fde16278a5bb1e35eaa5c736d780efcf) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Every change of a site, over MCP, `/v1/ops` or the `HollwareOps` binding, leaves the receipt of its operation, written in the same batch as what it changes: every operation that changes a site takes an optional `idempotencyKey` and answers `receipt: { id, key, replayed }`. A retry with the same key and the same input answers what the first answered, `replayed: true`, and runs nothing again; the same key with another input answers the error `conflict` (409 over HTTP); a retry of a refused or failed one runs again. `get_operation` reads a receipt by its id or its key, and `list_operations` lists them, newest first. Publications, the journal of production, releases and scheduled activations point to the operation that wrote them, and the cron drops receipts after 90 days. SiteStore migration 19 adds the table `operations` and drops `activation_receipts`, with the `replayed` of `activate_changeset` and `rollback_release`. The admin's Activity page lists the operations and what each answered in a tab of their own, apart from the log.

- [#185](https://github.com/hollware/hollware/pull/185) [`7b4957a`](https://github.com/hollware/hollware/commit/7b4957a572cdb7e8d3017477d9b8a6aa63f16855) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A person of the admin approves, puts live and rolls back however they signed in: a passkey, Google, GitHub or another provider. `auth.decideWith` asks for some ways only, such as `['passkey']`. Sessions record how their person signed in (`sessions.method`, migration 0060). Moving a published entry, its place among siblings included, and changing the alt of an image take `content:publish`, as both change the site at once; the admin marks every token and app with `content:publish` as publishing without review. The MCP instructions lead an agent through a ChangeSet to a person.

- [#203](https://github.com/hollware/hollware/pull/203) [`0e74c92`](https://github.com/hollware/hollware/commit/0e74c921eb03151d455e8ed62d7a41fa2cd2f8f2) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin rebases a ChangeSet when the site published one of its entries since, marks those entries as behind the site, and settles the conflicts of one of them by keeping the ChangeSet's side or taking the site's.

- [#181](https://github.com/hollware/hollware/pull/181) [`fb2f98c`](https://github.com/hollware/hollware/commit/fb2f98c669f17310293b173d89545b372f2dbcf1) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `rollback_release` brings what a site publishes back to a release, whole, in one guarded step: every entry and redirect changed since goes back, publishes made outside a ChangeSet included, and the site publishes a release of kind `rollback`; a later release is a target too. Only a person signed in to the admin with a passkey rolls back. `list_releases` and `get_release` let agents read the releases and what each changed.

- [#200](https://github.com/hollware/hollware/pull/200) [`3e8ad79`](https://github.com/hollware/hollware/commit/3e8ad79f55e6c085d7f426c26af9b6bc212b191b) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The receipt of an operation keeps who ran it and for whom. A client declares the run an operation is part of, the operation it came from and the person of the site it is for: over MCP in the `_meta` of the request (`com.hollware/run`, `com.hollware/parent`, `com.hollware/onBehalfOf`), over `/v1/ops` in the headers `Hollware-Run`, `Hollware-Parent-Operation` and `Hollware-On-Behalf-Of`, and over the `HollwareOps` binding as the options `run`, `parent` and `onBehalfOf`, which `createOpsClient` and `hollwareAgentClient` take as the third argument of `call`. A run is up to 128 letters, digits and `. _ : -`; a parent is the id of an operation of the same site; `onBehalfOf` is the id of a person who is a member of the site. Anything else is refused as `invalid_input`, and nothing is written. Hollware names the agent itself, from the principal: the agent of a grant, the token of a personal token, the app a person allowed, none for a person in the admin. `get_operation` and `list_operations` answer `run`, `parent`, `onBehalfOf` and `agent`, and `list_operations` filters by `run`. SiteStore migration 20 adds the four columns and an index to list a run. The Operations tab of the admin's Activity page shows the run, the agent and the person each operation was for.

- [#180](https://github.com/hollware/hollware/pull/180) [`4a19791`](https://github.com/hollware/hollware/commit/4a197911bd18cf1abfb984a61a26c2a1281c38cd) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `activate_changeset` takes `publishAt`: an approved ChangeSet is checked and planned now and put live at its time, in the name of the person with a passkey who scheduled it, and answers `scheduled` with its job. Scheduling again moves the time, `publishAt: null` cancels it (`cancelled`), and a time that has passed activates now. The job waits in the site's store (`activation_jobs`, migration 0058): the site's object runs it with its alarm, and the cron runs any due job the alarm missed, for a site in D1 too; both write it through the guarded batch of an activation, so it goes live once, and a job whose ChangeSet or site moved before its time ends failed with why. `get_changeset` gives the `scheduled` activation, and the cron audits each run as `schedule.activate`. Anonymizing a person cancels the activations they scheduled.

### Patch Changes

- [#198](https://github.com/hollware/hollware/pull/198) [`22364b3`](https://github.com/hollware/hollware/commit/22364b351f2bc573ed98f7c2fc198b9c82d699b0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The editor reads the `ambiguous` answer of `update_draft` as a save that did not happen.

- [#186](https://github.com/hollware/hollware/pull/186) [`a1ccd6e`](https://github.com/hollware/hollware/commit/a1ccd6eeedc70cb57809c0be8f65535295e86eb0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `approve_review` of a ChangeSet names in `seen` the generation, the hash and the base the person read, and answers conflict once the ChangeSet or the site moved since; `rollback_release` names in `seen` the base the person read, and answers conflict once the site published since. `list_releases` answers the base of the site now. The admin sends what it showed.

- [#214](https://github.com/hollware/hollware/pull/214) [`3fa689d`](https://github.com/hollware/hollware/commit/3fa689db6ed42c38229c3e1f12bceaaf83a2b518) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Built and type-checked with wrangler 4.173.1 and its Workers runtime types. No dependency of a published package changed: the advisories fixed were all in dev tooling, private apps and examples.

## 1.15.0

No changes in this release.

## 1.14.0

### Patch Changes

- [#136](https://github.com/hollware/hollware/pull/136) [`46c9fab`](https://github.com/hollware/hollware/commit/46c9fabc910c2e99a783a50ea0b88ad5c5b65369) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Checks an agent can trust, and answers that cost fewer tokens.

  - `validate` checks a file without `id` as a new entry, so a slug or a translation group another entry holds is an error (`unique-slug`, `unique-translation`), as `create_draft` would refuse it; with `id`, as a change to that entry. The admin, the auditor and `hollware import` pass the id.
  - A new always-on contract, `asset-exists`: an `asset:ast_…` reference of the frontmatter or the body that names no asset of the site is an error, with its path and line.
  - `describe_site` lists the contracts every collection has once, in `site.contracts`; a collection's `contracts` holds only its own. With `collection`, it describes that collection alone.
  - `list_entries` and `search` take `fields`, to answer only those fields of each entry's frontmatter.

## 1.13.4

No changes in this release.

## 1.13.3

No changes in this release.

## 1.13.2

### Patch Changes

- [#130](https://github.com/hollware/hollware/pull/130) [`1234128`](https://github.com/hollware/hollware/commit/1234128ec08fa61a511598761e65f6a63de765e9) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A settings singleton, one without a route, opens as a form: its fields fill the page instead of a side panel beside an empty body, and Markdown view still shows the whole file. The properties of an entry link its translations when its collection names no translation group: the entry with the same slug in each other locale, or the one entry of each locale in a singleton. A component inside another loses its colored left border.

## 1.13.1

### Patch Changes

- [#128](https://github.com/hollware/hollware/pull/128) [`ea527aa`](https://github.com/hollware/hollware/commit/ea527aa382528a4d9d632b3f41d0d2d3a3a4a069) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Opening a singleton with no entry in the locale no longer creates a draft: the admin shows the form to create it, named after the collection, and writes nothing until the person creates it.

  When the token endpoint limits the address (429), the admin says to wait a minute and sign in again, instead of calling the sign-in refused.

## 1.13.0

### Minor Changes

- [#126](https://github.com/hollware/hollware/pull/126) [`4a9953d`](https://github.com/hollware/hollware/commit/4a9953d4f52a5e598d5989e881132a7b757b2933) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The rule `reserved-slugs` of the catalog, and `contracts.reservedSlugs` in a config, keep an entry off the slugs a collection may not take, such as the paths a site serves from its own code: `{ "rule": "reserved-slugs", "params": { "slugs": ["blog", "demo"], "reason": "the site serves them" } }`. A draft with one of them is saved with the error, and it cannot be published until its slug changes. The admin shows the error in Spanish too.

## 1.12.0

### Minor Changes

- [#124](https://github.com/hollware/hollware/pull/124) [`cc362c7`](https://github.com/hollware/hollware/commit/cc362c7ca09fc2178ae25a13819b1801da790ab9) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The editor saves only when the person asks: the Save button beside Publish, or ⌘S (Ctrl+S). Typing no longer writes a revision every 8 seconds, nor when the tab is hidden, so the history keeps only the versions someone chose to save. This browser still keeps what was typed until it is saved, as before. Leaving an entry with changes asks first: save and leave, leave without saving (which drops the kept copy), or keep editing; the browser asks too before closing the tab. Publishing, scheduling and opening a preview on the site still save first, as they did.

## 1.11.0

### Minor Changes

- [#122](https://github.com/hollware/hollware/pull/122) [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The visual editor builds pages out of the components a collection declares. A component's props open as a form made from their JSON Schema: a list for an enum, a switch for a boolean, a number field, the image picker for an asset, a text area for long text, with required props checked and defaults shown; numbers and booleans are written as bound props, and a prop the schema does not know stays editable as written. Each component block has a menu, with shortcuts, to duplicate it, move it up or down, delete it, add one more of the items it repeats (a `card` of `capabilities`, from its example) and insert another component inside it, chosen in a large dialog that searches the components by name and description; nested components show inside their parent and move up or down within it from their menu. Inline components such as `:mark[Skyward]{tone="serif"}` show as chips whose text and props open in a popover, and the bubble menu wraps the selected words in a component.

- [#122](https://github.com/hollware/hollware/pull/122) [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The entry page edits nested frontmatter: an object is a group of fields and a list of objects a list of cards to add, remove and reorder, two levels down and more; a list of choices is a multi-select. A singleton collection opens its one entry, created on first visit, and shows as a page or as settings. A side pane shows the site's page as you write, reloaded after each save, at desktop, tablet or phone width (⌘⇧P), or another translation read only beside the editor (⌘⇧L).

  Opening the side pane closes the properties panel, which comes back with ⌘⇧I. A review and a compared translation show each component of the body as a block with its name, its props and its named slots, instead of nothing.

  The menu of an entry groups what it does: publishing first, then the ways to see it ("Show the draft beside the editor", "Open the draft in a new tab", "Open the published version", "Compare with the es version"), then the tools ("Check for errors", "Change URL"), with each label saying which version it shows.

  The live preview follows the writing as it happens, without saving and without reloading: on a site whose integration answers the pane (`@hollware/nuxt`), the admin sends the page what the unsaved Markdown makes (`POST /v1/admin/preview/document`, read as the site reads it) a moment after each change, and the page takes it in place. On another site, the pane reloads after each save.

- [#122](https://github.com/hollware/hollware/pull/122) [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Two people, or a person and an agent, can work on one entry without losing each other's changes. The admin beats `POST /v1/admin/presence` every 15 seconds while an entry is open (and when its tab comes back), which keeps who has it open (migration `0040_presence.sql`, rows of a person kept 45 seconds, forgotten after two minutes or when they leave) and answers the version and author of its latest revision. The editor shows the others as avatars; when someone saves a newer version, it loads it when nothing is unsaved, and otherwise offers to combine. A save that meets a newer version, by a person or an agent, combines the two by lines against the version that was opened: what does not clash joins on its own, and a clash opens both sides to keep one's own or theirs there.

## 1.10.1

No changes in this release.

## 1.10.0

No changes in this release.

## 1.9.0

No changes in this release.

## 1.8.0

### Minor Changes

- [#111](https://github.com/hollware/hollware/pull/111) [`73ec70a`](https://github.com/hollware/hollware/commit/73ec70a5d4d92cb595094827c45e92237bc1a46d) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin shows the version of Hollware installed at the foot of its sidebar, and links to the notes of a newer release when npm has one. The Worker asks npm at most every six hours, through `GET /v1/admin/version`.

- [#113](https://github.com/hollware/hollware/pull/113) [`6bc1ba3`](https://github.com/hollware/hollware/commit/6bc1ba39cfdd554a36414cb842b1097d51b50625) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Nested entries in the admin. A collection's settings turn nesting on and set its levels. The entries of a nested collection show as a tree in a locale: drag one onto another to put it inside, above or below, or move it from its menu with the keyboard (up, down, into the one above, out to its parent), and start a new entry inside it. An entry shows its ancestors in the breadcrumb, moves under another parent in the dialog that changes its URL, and opens on the site at its whole path.

  Unpublishing, scheduling the end of, or trashing an entry with children says so, with the children it has, instead of reporting it done.

## 1.7.0

### Minor Changes

- [#104](https://github.com/hollware/hollware/pull/104) [`67c01e8`](https://github.com/hollware/hollware/commit/67c01e8ed7fda844f734138674d27e62b574c09e) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The owner can mark the first steps of Home as done, and this browser stops showing them for that site.

### Patch Changes

- [#105](https://github.com/hollware/hollware/pull/105) [`7b1e3b8`](https://github.com/hollware/hollware/commit/7b1e3b84034ae4165edecdd4fb69b540b74236ef) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The editor keeps the owner on an entry it could not save and asks before they leave without it, and a validation that answers late no longer replaces the checks of newer text.

## 1.6.0

### Minor Changes

- [#96](https://github.com/hollware/hollware/pull/96) [`22066b4`](https://github.com/hollware/hollware/commit/22066b4dc9257329fb9caba4179e643ba3acfdf7) Thanks [@fforres](https://github.com/fforres)! - The library of the admin takes videos (MP4, WebM) and PDFs besides images, and streams each file to `PUT /v1/assets` instead of sending it in base64: a video plays in its card, a PDF opens in a new tab, and "Copy for Markdown" gives a link, `[alt](asset:ast_…)`, for either. The image picker of the editor lists only images. Settings › Images sets the largest video or PDF the site takes, in megabytes.

- [#97](https://github.com/hollware/hollware/pull/97) [`a166b61`](https://github.com/hollware/hollware/commit/a166b61169538916ecb4364c98a337e21066c8b1) Thanks [@fforres](https://github.com/fforres)! - The library of the admin sends a file past 50 MiB in parts through `/v1/uploads`, so a video larger than one request of the zone's plan carries goes up whole; a part that fails aborts the upload.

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

### Minor Changes

- [#92](https://github.com/hollware/hollware/pull/92) [`5a5417b`](https://github.com/hollware/hollware/commit/5a5417b38d26786b09f1ba70f7b8081086545b47) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin shows what the server holds as it changes: pages read through shared queries of Pinia Colada, every write refreshes what is on screen (the count of reviews in the sidebar, the sites, the collections), and coming back to the tab, or the network, reads again. Reviews and the count of what waits are read again every few seconds while the tab is visible, an entry follows a change made elsewhere when it has no unsaved edits, and a settings form saves against the version it was filled from.

- [#91](https://github.com/hollware/hollware/pull/91) [`66289d3`](https://github.com/hollware/hollware/commit/66289d36d0b71126d34fdd9739ba157be11c8940) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A translation behind its source is no longer a view of Entries, which are the states of an entry: Home lists the translations behind their source, and the entry shows what changed in the source since the translation was saved, beside a link to it.

### Patch Changes

- [#93](https://github.com/hollware/hollware/pull/93) [`2abcc5d`](https://github.com/hollware/hollware/commit/2abcc5dcbf37adfcff71a158e29c306fc96f20a5) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The single-file components of the admin are type-checked, with `vue-tsc` on TypeScript 6.0.3, and the errors it found are fixed.

## 1.3.0

### Minor Changes

- [#89](https://github.com/hollware/hollware/pull/89) [`ac0553d`](https://github.com/hollware/hollware/commit/ac0553d353d78ecba792d2bbf3731c87a69b52d0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `admin: { path: '/' }` in the config puts the admin at the root of the Worker's origin, such as `https://admin.example.com/`, instead of `/admin/`: its pages answer at `/`, `/entries`, `/reviews`, `/images`, `/settings` and `/callback`, `/admin/…` redirects there with a 301, and its files stay under `/admin/assets/`. The admin's OAuth client is now kept by its redirect URI, so after this release each person signs in to the admin once more.

## 1.2.0

### Minor Changes

- [#88](https://github.com/hollware/hollware/pull/88) [`0cfa409`](https://github.com/hollware/hollware/commit/0cfa409f4f2c3f21326f281241e7d7889f018e89) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Tokens makes a lasting token for an agent member as well as for you: choose the agent under For, or follow the key of the agent in Agents. Its scopes are those an agent may hold, a read token is not offered, and a token of any kind may end on a date (Expires on) as well as after a number of days or never. The table marks the tokens of agents.

## 1.1.0

### Minor Changes

- [#85](https://github.com/hollware/hollware/pull/85) [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin manages agent members and their subscriptions, shows each review's agents, and lets an owner approve without the required agents.

- [`b4d307a`](https://github.com/hollware/hollware/commit/b4d307ace92e54fe19be97b3ce40e8184fe3ccbf) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin and the sign-in pages show Hollware's flame as their icon (`favicon.ico`, `favicon.svg`, `apple-touch-icon.png`). `admin: { favicon: 'https://…' }` in `hollware.config.ts` shows another image: the Worker serves it from its own origin at the same paths.

- [#85](https://github.com/hollware/hollware/pull/85) [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400) Thanks [@sergioazoc](https://github.com/sergioazoc)! - People sign in through Google, Microsoft, GitHub, any OpenID Connect provider or Cloudflare Access, with passkeys optional. `auth: { providers: [...], passkeys }` in the config lists the providers, each client secret by the name of its Worker secret; a Microsoft tenant must be one directory (`common`, `organizations` and `consumers` are refused). An account signs in by its provider and subject; its verified email links it to the person who has it, accepts an invitation sent to that address, or makes the person a member of a site whose new `access.autoProvision` lets in that address or its domain. An unverified email links nothing. The account page lists the accounts of providers and adds passkeys, and the last passkey goes when an account of a provider signs the person in. An invitation takes an address (`email` of `POST /v1/admin/invitations`, `hollware invite --email`), `hollware init --owner-email` gives the owner theirs, `hollware doctor` says which secret of a provider the local project lacks, and `npm create hollware` takes `--auth <kind>` with its credentials.

- [#85](https://github.com/hollware/hollware/pull/85) [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A review can hold several entries. `request_review` takes `group` (more entries to publish) and `unpublish` (published entries to take off the site), and `publish` without `content:publish` turns its `group` into one review; an entry is in one pending review at most, and asking with one that another review holds answers `conflict` with that `review` and the `failedEntry`. `approve_review` publishes and unpublishes every entry of the review in one step, all or none, but those in its new `exclude`, and answers the new outcome `conflict` with `failedEntry` when one moved since; a new revision of any of its entries cancels the whole review. The new tool `get_review` (`content:read`) reads a review with each entry: what is published, what is proposed and the unified diff between them (`unifiedDiff` of `@hollware/core`, three lines of context). `comment_review` takes `entryId` and `lines` to comment on an entry of the review or on lines of its proposal, and comments answer both. `list_reviews` answers how many entries each review holds (`items`), and the events of a review carry them (`items`). Migrations `0029_review_items.sql` and `0030_review_items_backfill.sql` add the table `review_items`, give each review of before its one entry, and add the anchor of a comment. The admin shows every entry of a review with its diff, lets you leave some out of the approval, approves them all at once, and takes comments on an entry and its lines.

## 1.0.0

### Minor Changes

- [#33](https://github.com/hollware/hollware/pull/33) [`68c4862`](https://github.com/hollware/hollware/commit/68c4862449fd790a9832d5513ce85b95f3af5721) Thanks [@sergioazoc](https://github.com/sergioazoc)! - ⌘K acts on the open entry: publish it, schedule it, view its Markdown or preview it on the site. It also goes to each part of the settings and to the entries of each collection.

- [#60](https://github.com/hollware/hollware/pull/60) [`de4f740`](https://github.com/hollware/hollware/commit/de4f740a8e90c916bd4ee870a085cdd154ef33b3) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The form of an entry edits more of its frontmatter. A field of the image kind, new in the editor of a collection, gets a button that picks an image of the library and writes its `asset:` reference. A field that a `reference` rule points at another collection picks its entries by title, one or several. A field the form cannot show, such as an object, is named above the form with a button that opens the Markdown, where it is edited.

- [#35](https://github.com/hollware/hollware/pull/35) [`04e844d`](https://github.com/hollware/hollware/commit/04e844d90c7d014bb4253bc37ab05a4353282541) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The image picker of the editor uploads an image too, and inserts it at once.

- [#34](https://github.com/hollware/hollware/pull/34) [`1fc58d9`](https://github.com/hollware/hollware/commit/1fc58d952af6e334002587f0e8bb75a670b110cd) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Reviews is an inbox, as in Linear: the reviews on the left, the diff and the comments of the one chosen on the right. J and K move between them, A approves, R asks for changes or rejects, and `?` lists these shortcuts.

- [#31](https://github.com/hollware/hollware/pull/31) [`2155362`](https://github.com/hollware/hollware/commit/215536293ad13f2b8d240971b098765fc1650f39) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Settings has a sidebar of its own, as in Linear, and Site is split into pages: General, Images, Webhooks, Analytics, Backups, Redirects and Danger zone, each under `/admin/settings/site/`.

- [`0647944`](https://github.com/hollware/hollware/commit/06479447b92e584277b0be96162888039e198adb) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Hollware no longer counts page views: a site connects the analytics it already has, and `content_stats` reads them. Connect Cloudflare Web Analytics, PostHog, Plausible or GA4 in the admin (Site, Analytics), with `hollware analytics connect <provider> --credential-file <file>`, or with the new tool `connect_analytics`; the read-only key is tested before it is kept, sealed under `HOLLWARE_SECRET`, and never shown again (`get_analytics`, `disconnect_analytics`).

  To upgrade: remove `beacon` from `hollware` in `nuxt.config`; remove the `analytics_engine_datasets` binding `ANALYTICS` and the variables `HOLLWARE_ANALYTICS_ACCOUNT_ID` and `HOLLWARE_ANALYTICS_DATASET` from the Worker's `wrangler.jsonc`, and delete its secret `HOLLWARE_ANALYTICS_TOKEN` (`wrangler secret delete HOLLWARE_ANALYTICS_TOKEN`); then connect the site's analytics. `POST /events` is gone, and `@hollware/server` no longer exports `AnalyticsWriter` and `PageView`.

- [#71](https://github.com/hollware/hollware/pull/71) [`901959b`](https://github.com/hollware/hollware/commit/901959bff6b8de29b8db6206a47c5b2e03efef55) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An owner can anonymize a person removed from the site, from Former members in People (`POST /v1/admin/people/anonymize`; `GET /v1/admin/people` lists them as `former`). What they wrote stays, and every revision, publication, review, comment, schedule, change of the structure, image and line of the activity log of the site names `FORMER_PERSON` of `@hollware/core` instead of them, without the tokens, IP hashes and client names it held; the name leaves the review events, their tokens and invitations of the site go, and so do the apps they allowed for it. Once no site keeps them, the person goes from the deployment with their passkeys and sessions. The append-only triggers allow those changes only while the anonymization is open, and nothing else; the activity log records `member.anonymize`, naming no one.

- [`f31b9fb`](https://github.com/hollware/hollware/commit/f31b9fbbd99f08ab8d094742813f62dc32834d44) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Fields Hollware fills itself: a collection's `automaticFields` names them and how, `firstPublished` (the date an entry first went out; a date written wins), `lastModified` (the date of a change published after that), `readingTime` (minutes at 200 words a minute) and `wordCount`. Nobody writes them: they are never required, `describe_site` marks them `readOnly`, and the admin's entry form leaves them out. A site reads them filled (RPC, the read API, `createHollware()`), `get_entry` answers their values as `automatic`, and `hollware export --published` writes them into the frontmatter; the Markdown stored stays what was written. The admin chooses them per field on the page of a collection, and a new blog fills its `date`.

- [`83f582a`](https://github.com/hollware/hollware/commit/83f582ab6e2483fe94ba7d3953b3b968835443c7) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The daily backups of a site are configurable: `backups` of its definition turns them off (`enabled: false`) or keeps each one from 1 to 365 days (`retentionDays`, 30 by default), over MCP with `update_site` or in the admin under Site → Backups. A site that turns them off gets no new backup, and the ones it kept go when their retention passes. Backups hold the content only, never the images, which are in the bucket already.

- [`b8b1f62`](https://github.com/hollware/hollware/commit/b8b1f62576bfa753d8f54af8bf871281b4a23ece) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin and the sign-in pages take Hollware's own look: the flame pumpkin as the mark, Schibsted Grotesk and JetBrains Mono, a warm black ground and an amber accent. Publishing an entry is the amber button of its page.

- [#26](https://github.com/hollware/hollware/pull/26) [`4fd2a54`](https://github.com/hollware/hollware/commit/4fd2a54a0426ee128403febc89d45e127c7fa5ac) Thanks [@sergioazoc](https://github.com/sergioazoc)! - One style of Markdown for people and agents. `create_draft` and `update_draft` store the canonical Markdown of Comark (`formatMarkdown` in `@hollware/core`) whenever it means the same document, and answer it as `markdown`; the same file in another style answers `unchanged`. Older revisions keep their bytes; an entry takes the canonical form at its next write.

  The admin is laid out like Linear. An entry is a page with its title and its body in a visual editor (TipTap through Nuxt UI): `/` inserts blocks and the components of the collection, a selection gets a bar of formats, blocks drag and move, Comark components are cards with their props, and anything the editor does not know stays a Markdown block. It saves by itself, writes with the same Comark writer the server uses, and opens a file it cannot keep byte for byte in the Markdown view (⌘⇧M). Properties, checks and a live preview, rendered with the pipeline of `@hollware/core`, sit in a side panel; history sits under the body; Publish is the one action of the bar and the rest is in the `⋯` menu. Entries are a list grouped by status with views, filters, keyboard moves (J, K, X) and a floating bar for many at once. Settings (site, collections, people, tokens, activity, account) have their own section at `/settings`; the old paths are gone. `?` lists the shortcuts.

  A violation may carry `code`, which kind of problem of its contract it is, and `params`, the values its message names, so a client can say it in another language; the admin shows the checks in Spanish from them, and the English `message` and `fix` stay as they were. The entry's side panel holds Properties and History; the live preview is gone, since the editor shows the page as it reads.

- [`0235865`](https://github.com/hollware/hollware/commit/0235865719899057dc58f7888208c16f1e990eda) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Daily backups of each site to R2: after 03:00 UTC the cron writes `backups/<site>/<date>.json` to the bucket `MEDIA`, with the definition of the site and every entry, its latest Markdown and the published one, and keeps 30 days. `list_backups` (MCP and the admin's Site page) lists them, `GET /v1/backups/<date>` downloads one with `schema:admin`, and `hollware backup list` and `hollware backup get <date> <dir> [--published]` turn one back into the files `hollware import` reads.

- [`0075a00`](https://github.com/hollware/hollware/commit/0075a0089e21f378c2295b4f26f5626e866bad67) Thanks [@sergioazoc](https://github.com/sergioazoc)! - What people can change, and a way to say no:

  - `reject_review` closes a pending review as `rejected`, with the reason: unlike `request_changes`, it does not ask for another try. The admin's Reviews page has Reject beside Ask for changes. Migration `0021` lets a review be rejected.
  - `update_asset` changes the alt of an image (the admin's Images page edits it). An image of the site written with no alt of its own takes its asset's when a site reads it, and `images-have-alt` no longer flags it.
  - A person changes their own name, and the labels of their passkeys, under Account; nobody else can change them.

- [#63](https://github.com/hollware/hollware/pull/63) [`44149e0`](https://github.com/hollware/hollware/commit/44149e0d5a2921754521b7be0797306cf2d5cd55) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An event no receiver took is no longer lost. When the Queue gives up on an event after five tries, its dead-letter queue, which the Worker now consumes too, marks it as given up on, and the activity log says so (`event.abandon`). Webhooks, in the admin, lists the deliveries that failed, with their last error and whether the Queue still tries, and sends an event again (`GET /v1/admin/deliveries`, `POST /v1/admin/events/:id/retry`). The activity log records that as `event.retry`, and names `move_entry`, `schedule_unpublish`, `app.refresh_reused` and `schedule.unpublish`, which its filter showed blank.

- [#69](https://github.com/hollware/hollware/pull/69) [`b14218b`](https://github.com/hollware/hollware/commit/b14218bbb905f2d8542af396fb83aeeaaa2f437e) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The editor of the admin writes far fewer revisions. It saves 8 seconds after the last change, and at least once a minute while the typing goes on, instead of a second and a half after each pause; it also saves when the tab is hidden, the page is left or another entry opens, such as a translation. Until then the browser keeps what was typed, so a crash loses nothing: the next time the entry opens, the changes come back with a notice, to keep or discard, and changes kept for an older version are offered rather than applied. Home shows an owner how big the database of the deployment is, against the 500 MB of a D1 database on the Free plan (`GET /v1/admin/database`), and `hollware doctor --remote` says it too.

- [#53](https://github.com/hollware/hollware/pull/53) [`786e9a6`](https://github.com/hollware/hollware/commit/786e9a65f63a40cc9533de18e81fba39b3dc6532) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Home shows an owner the first steps of a site until they are done: connect an agent (the `claude mcp add` line of this Hollware, to copy), write the first entry, invite a person and connect the analytics of the site. «Last audit» shows only once there is an audit report.

- [`f16f745`](https://github.com/hollware/hollware/commit/f16f7452e24037ab564f4442839c26b463019d58) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Images. `upload_asset` takes a JPEG, PNG, WebP, AVIF, GIF or SVG, judged by its bytes, and converts it once by the site's new `media` setting (WebP at 85 by default, PNG lossless, GIF with its frames, nothing wider than 2400 px; or AVIF, or the file as it came). An SVG is kept as it is, and refused when anything in it can run. R2 keeps the image and its original; content shows it as `img: asset:ast_…` or `![alt](asset:ast_…)`, which reads of the published site and HTML turn into the URL where the Worker serves it, cached for a year. `list_assets` and `get_asset` read them; the admin has an Images page; `hollware export --assets <dir> --assets-url <path>` writes the images for a site that serves them itself, and without it keeps the originals in `_assets/`, which `hollware import` uploads again under the same ids. A new project binds an R2 bucket (`MEDIA`), which the first deploy creates, and the Images binding (`IMAGES`); `hollware doctor` says when either is missing. Migration 0017 adds the `assets` table.

- [`29e7ecc`](https://github.com/hollware/hollware/commit/29e7ecc893fcb5f145e53b99a7f158b518e423f3) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `media.keepOriginals` (true by default): a site that sets it to `false` keeps only the file it serves and its copies, not the file as it was uploaded, which takes less storage in R2. The download of an original then gives the file served, and `hollware export` names each image by what its bytes are. The admin sets it under Site → Images.

- [`0150c9f`](https://github.com/hollware/hollware/commit/0150c9f4d1be3be699d6987946acd3bc5041e619) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An entry can change its slug: `move_entry` (MCP) and "Change URL" in the admin give it another path and keep its revisions and translations. An entry that was ever published keeps its old slug as a redirect, which `list_redirects`, the RPC method `listRedirects`, `GET /v1/redirects`, `createHollware().redirectFor()` and the admin's Site page answer, so a site serves the old path with a 301; `hollware export --published` writes them to `redirects.json`. Moving a published entry takes content:publish and purges its pages.

- [#70](https://github.com/hollware/hollware/pull/70) [`3b98d87`](https://github.com/hollware/hollware/commit/3b98d8701f82646554a9355e7523addb2ed5b09c) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An owner can delete an entry of the trash for ever, from the trash of Entries in the admin (`POST /v1/admin/entries/:id/purge`): its revisions, publications, reviews and their comments, redirects, schedules and events go with it, and nothing brings it back. The record of the purge (`entry_purges`, who and when) is what lets the append-only triggers delete those rows, and it is never deleted itself; every other revision and publication stays append-only. The activity log records `entry.purge`.

- [`5e4bee1`](https://github.com/hollware/hollware/commit/5e4bee1adf9d2e119b90ca4ae3c5e07d8055c260) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Responsive images: when an image is uploaded, Hollware also makes its narrower copies, the `media.widths` of the site (640 and 1280 pixels by default, `[]` for none), served at `<url>/<width>`. `upload_asset`, `get_asset` and `list_assets` answer `widths` and `srcset`; the HTML of `get_entry`, and the document a site reads, give each image its `srcset`, `sizes`, `width` and `height`; and a summary read by a site (`get_entry`, `list_entries`, `createHollware()`) carries `images`, the size and `srcset` of each image its frontmatter names, by URL, to lay out a cover. The admin sets the format, quality, widest width and copies in Site, and shows the copies of each image. Images uploaded before keep none.

- [#44](https://github.com/hollware/hollware/pull/44) [`23bb496`](https://github.com/hollware/hollware/commit/23bb49660659646a12ea627757b245876269d31a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A review shows the revision asked for as its body reads, in a Preview tab next to the changes, and opens it on the site through a preview link. A reviewer no longer has to read YAML and Markdown to judge a change.

- [`1ab4a4c`](https://github.com/hollware/hollware/commit/1ab4a4c26b492dedc77b1e1289ab883b4a0124d3) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The history of an entry, over MCP and in the admin. `list_revisions` lists every revision of an entry, newest first, with who wrote it, when, what the contracts said, and which one the site shows; `get_revision` reads the Markdown of one; `restore_revision` goes back to one, as a new revision, so nothing is ever deleted or rewritten. The admin has a History tab on each entry: a revision opens beside the latest one, and "Restore this version" goes back to it.

- [#52](https://github.com/hollware/hollware/pull/52) [`e6c6fb7`](https://github.com/hollware/hollware/commit/e6c6fb74ce757f74d215564a5174133e2879b1d3) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An invitation that waits can be revoked, and its link stops working at once: from People in the admin (`POST /v1/admin/invitations/:id/revoke`), or with `hollware invite revoke <id>` after `hollware invite list`. The activity log records it as `invitation.revoke`.

- [`4c03dd3`](https://github.com/hollware/hollware/commit/4c03dd3f8fb3a366f095b3f8b84c4704819b714f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An entry can leave the site at a time: `schedule_unpublish` (MCP) and "Unpublish later" in the admin keep a published entry live until then, and the cron unpublishes it in the name of who scheduled it, if they may still publish. `get_entry` says when, as `unpublishAt`; null cancels it, and an unpublish before the time drops it.

- [#40](https://github.com/hollware/hollware/pull/40) [`9305e2d`](https://github.com/hollware/hollware/commit/9305e2dc7bb336c97523a05ea79190c2f733b5c6) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A personal token expires after 90 days unless its maker asks for other days or for none: `hollware token create` takes `--no-expiry`, the admin's Tokens page has a "Never expires" box, and `POST /v1/admin/tokens` takes `expiresInDays: null`. A read token still never expires unless it is given days.

- [`bce8006`](https://github.com/hollware/hollware/commit/bce80069a466f41ee929f33bd11c302b92e9e3a2) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A translation says when its source moved past it: `translationOutdated` is true for an entry in another locale than the site's default whose source, the entry of its group in the default locale, was changed after it was saved, until it is saved again. In list_entries, get_entry and get_translations; the admin marks it "behind its source" and filters by it.

- [#41](https://github.com/hollware/hollware/pull/41) [`2244160`](https://github.com/hollware/hollware/commit/2244160693dc307127bced011214b59080832dba) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An entry that waits for review says so in the editor, with a link to its review, and a change to it is not saved until the person chooses: discard it, review the request, or save and cancel the request. Before, an autosave cancelled the request of the author without a word. `list_reviews` takes `entryId` to list the requests of one entry, and Reviews opens the one named in `?review=`.

### Patch Changes

- [#51](https://github.com/hollware/hollware/pull/51) [`f5b2322`](https://github.com/hollware/hollware/commit/f5b2322f826ee18573530e12e5490242e4a5db69) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin has landmarks a screen reader can move between: the content of each page is the main one, the sidebar is one navigation named «Admin», and the side panel of the editor is complementary. A skip link, the first thing Tab reaches, goes straight to the content.

- [#56](https://github.com/hollware/hollware/pull/56) [`af2ac74`](https://github.com/hollware/hollware/commit/af2ac7447acf214524e6ed94e793b41eb6d4aa73) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The editor and Reviews fit a phone: on a narrow screen the editor hides its breadcrumb and opens with its side panel closed, a review keeps its title on a row of its own, and the diff is one column instead of two.

- [#55](https://github.com/hollware/hollware/pull/55) [`77b98b8`](https://github.com/hollware/hollware/commit/77b98b8e91e34b6b11c70adb16ed5fe35efda837) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Comark 0.8.1, with its fixes for URLs, markup and nested props. The documents of the shared fixtures come out the same, byte for byte, as with 0.7.0, and the cron reparses the revisions that 0.7.0 parsed. Two things change. A code block renders its language as `data-language` on the `<pre>`. And as Comark keeps 49 levels of nesting and drops the text below them, a document that nests elements more than 49 levels deep is refused with its fix, where 100 was the limit, so no word is lost quietly.

- [`35bafa0`](https://github.com/hollware/hollware/commit/35bafa07af847f1810905eaa5963a71f98b2c7cd) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The unchanged lines a diff folds (in Reviews and in the history of an entry) are a flat band in the colors of the admin, with the number of lines and a way to show them, in English or Spanish, instead of the merge view's light gradient.

- [#46](https://github.com/hollware/hollware/pull/46) [`62573fd`](https://github.com/hollware/hollware/commit/62573fd1ce9d80aabb772ea1b00e88d375155586) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The dimmed text of the admin is lighter (`[#878074](https://github.com/hollware/hollware/issues/878074)`, the step 500 of Carbón), so it reaches the 4.5:1 contrast of WCAG AA on every ground of the theme; it had 4.09:1 on the panels.

- [#74](https://github.com/hollware/hollware/pull/74) [`bdeb962`](https://github.com/hollware/hollware/commit/bdeb9625dc9df025bd8eeeaa45cb8ae6db05ae8c) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The editor reads the copy the browser kept once it knows who is signed in: on a page loaded cold, the entry could arrive first, and the copy of a tab that closed was ignored. Typing back to the saved text also says Saved again, instead of Unsaved changes until the next save.

- [#24](https://github.com/hollware/hollware/pull/24) [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An upload that opens on an XML declaration and many comments no longer stalls the check of its format, and a URL or a path with thousands of trailing slashes no longer takes seconds to trim: both are read in linear time.

- [#24](https://github.com/hollware/hollware/pull/24) [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The packages carry no comments but the TSDoc of their public API, and the help of the CLI and the descriptions of the MCP tools no longer cite decision records the repository does not have. The starter's `AGENTS.md` now says what each setting of its `wrangler.jsonc` is for.

- [#48](https://github.com/hollware/hollware/pull/48) [`5984354`](https://github.com/hollware/hollware/commit/5984354fc132c15b8ab5c125585f16baa37a8363) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Each page of the admin has a title of its own, such as `Reviews · my-site · Hollware`, and an entry the title it was given, so tabs and screen readers tell them apart.

- [`1310c51`](https://github.com/hollware/hollware/commit/1310c515a6ee07656aac57f3d5cd0fa0e824dd83) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The READMEs on npm say what each package is and how it is used, instead of "pre-alpha, not usable yet"; the CLI's lists `dev` and `mcp-config`.

- [`8c9de8f`](https://github.com/hollware/hollware/commit/8c9de8f4eb46eedcad1f4bf0635ae80acd678edf) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The count under every table of the admin names the rows of its page, "1–25 of 120", and what a filter left, "1–3 of 3, filtered from 120"; it kept the number it read before the rows arrived.

## 1.0.0-rc.11

No changes in this release.

## 1.0.0-rc.10

### Patch Changes

- [#74](https://github.com/hollware/hollware/pull/74) [`bdeb962`](https://github.com/hollware/hollware/commit/bdeb9625dc9df025bd8eeeaa45cb8ae6db05ae8c) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The editor reads the copy the browser kept once it knows who is signed in: on a page loaded cold, the entry could arrive first, and the copy of a tab that closed was ignored. Typing back to the saved text also says Saved again, instead of Unsaved changes until the next save.

## 1.0.0-rc.9

### Minor Changes

- [#33](https://github.com/hollware/hollware/pull/33) [`68c4862`](https://github.com/hollware/hollware/commit/68c4862449fd790a9832d5513ce85b95f3af5721) Thanks [@sergioazoc](https://github.com/sergioazoc)! - ⌘K acts on the open entry: publish it, schedule it, view its Markdown or preview it on the site. It also goes to each part of the settings and to the entries of each collection.

- [#60](https://github.com/hollware/hollware/pull/60) [`de4f740`](https://github.com/hollware/hollware/commit/de4f740a8e90c916bd4ee870a085cdd154ef33b3) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The form of an entry edits more of its frontmatter. A field of the image kind, new in the editor of a collection, gets a button that picks an image of the library and writes its `asset:` reference. A field that a `reference` rule points at another collection picks its entries by title, one or several. A field the form cannot show, such as an object, is named above the form with a button that opens the Markdown, where it is edited.

- [#35](https://github.com/hollware/hollware/pull/35) [`04e844d`](https://github.com/hollware/hollware/commit/04e844d90c7d014bb4253bc37ab05a4353282541) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The image picker of the editor uploads an image too, and inserts it at once.

- [#34](https://github.com/hollware/hollware/pull/34) [`1fc58d9`](https://github.com/hollware/hollware/commit/1fc58d952af6e334002587f0e8bb75a670b110cd) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Reviews is an inbox, as in Linear: the reviews on the left, the diff and the comments of the one chosen on the right. J and K move between them, A approves, R asks for changes or rejects, and `?` lists these shortcuts.

- [#31](https://github.com/hollware/hollware/pull/31) [`2155362`](https://github.com/hollware/hollware/commit/215536293ad13f2b8d240971b098765fc1650f39) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Settings has a sidebar of its own, as in Linear, and Site is split into pages: General, Images, Webhooks, Analytics, Backups, Redirects and Danger zone, each under `/admin/settings/site/`.

- [#71](https://github.com/hollware/hollware/pull/71) [`901959b`](https://github.com/hollware/hollware/commit/901959bff6b8de29b8db6206a47c5b2e03efef55) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An owner can anonymize a person removed from the site, from Former members in People (`POST /v1/admin/people/anonymize`; `GET /v1/admin/people` lists them as `former`). What they wrote stays, and every revision, publication, review, comment, schedule, change of the structure, image and line of the activity log of the site names `FORMER_PERSON` of `@hollware/core` instead of them, without the tokens, IP hashes and client names it held; the name leaves the review events, their tokens and invitations of the site go, and so do the apps they allowed for it. Once no site keeps them, the person goes from the deployment with their passkeys and sessions. The append-only triggers allow those changes only while the anonymization is open, and nothing else; the activity log records `member.anonymize`, naming no one.

- [#26](https://github.com/hollware/hollware/pull/26) [`4fd2a54`](https://github.com/hollware/hollware/commit/4fd2a54a0426ee128403febc89d45e127c7fa5ac) Thanks [@sergioazoc](https://github.com/sergioazoc)! - One style of Markdown for people and agents. `create_draft` and `update_draft` store the canonical Markdown of Comark (`formatMarkdown` in `@hollware/core`) whenever it means the same document, and answer it as `markdown`; the same file in another style answers `unchanged`. Older revisions keep their bytes; an entry takes the canonical form at its next write.

  The admin is laid out like Linear. An entry is a page with its title and its body in a visual editor (TipTap through Nuxt UI): `/` inserts blocks and the components of the collection, a selection gets a bar of formats, blocks drag and move, Comark components are cards with their props, and anything the editor does not know stays a Markdown block. It saves by itself, writes with the same Comark writer the server uses, and opens a file it cannot keep byte for byte in the Markdown view (⌘⇧M). Properties, checks and a live preview, rendered with the pipeline of `@hollware/core`, sit in a side panel; history sits under the body; Publish is the one action of the bar and the rest is in the `⋯` menu. Entries are a list grouped by status with views, filters, keyboard moves (J, K, X) and a floating bar for many at once. Settings (site, collections, people, tokens, activity, account) have their own section at `/settings`; the old paths are gone. `?` lists the shortcuts.

  A violation may carry `code`, which kind of problem of its contract it is, and `params`, the values its message names, so a client can say it in another language; the admin shows the checks in Spanish from them, and the English `message` and `fix` stay as they were. The entry's side panel holds Properties and History; the live preview is gone, since the editor shows the page as it reads.

- [#63](https://github.com/hollware/hollware/pull/63) [`44149e0`](https://github.com/hollware/hollware/commit/44149e0d5a2921754521b7be0797306cf2d5cd55) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An event no receiver took is no longer lost. When the Queue gives up on an event after five tries, its dead-letter queue, which the Worker now consumes too, marks it as given up on, and the activity log says so (`event.abandon`). Webhooks, in the admin, lists the deliveries that failed, with their last error and whether the Queue still tries, and sends an event again (`GET /v1/admin/deliveries`, `POST /v1/admin/events/:id/retry`). The activity log records that as `event.retry`, and names `move_entry`, `schedule_unpublish`, `app.refresh_reused` and `schedule.unpublish`, which its filter showed blank.

- [#69](https://github.com/hollware/hollware/pull/69) [`b14218b`](https://github.com/hollware/hollware/commit/b14218bbb905f2d8542af396fb83aeeaaa2f437e) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The editor of the admin writes far fewer revisions. It saves 8 seconds after the last change, and at least once a minute while the typing goes on, instead of a second and a half after each pause; it also saves when the tab is hidden, the page is left or another entry opens, such as a translation. Until then the browser keeps what was typed, so a crash loses nothing: the next time the entry opens, the changes come back with a notice, to keep or discard, and changes kept for an older version are offered rather than applied. Home shows an owner how big the database of the deployment is, against the 500 MB of a D1 database on the Free plan (`GET /v1/admin/database`), and `hollware doctor --remote` says it too.

- [#53](https://github.com/hollware/hollware/pull/53) [`786e9a6`](https://github.com/hollware/hollware/commit/786e9a65f63a40cc9533de18e81fba39b3dc6532) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Home shows an owner the first steps of a site until they are done: connect an agent (the `claude mcp add` line of this Hollware, to copy), write the first entry, invite a person and connect the analytics of the site. «Last audit» shows only once there is an audit report.

- [#70](https://github.com/hollware/hollware/pull/70) [`3b98d87`](https://github.com/hollware/hollware/commit/3b98d8701f82646554a9355e7523addb2ed5b09c) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An owner can delete an entry of the trash for ever, from the trash of Entries in the admin (`POST /v1/admin/entries/:id/purge`): its revisions, publications, reviews and their comments, redirects, schedules and events go with it, and nothing brings it back. The record of the purge (`entry_purges`, who and when) is what lets the append-only triggers delete those rows, and it is never deleted itself; every other revision and publication stays append-only. The activity log records `entry.purge`.

- [#44](https://github.com/hollware/hollware/pull/44) [`23bb496`](https://github.com/hollware/hollware/commit/23bb49660659646a12ea627757b245876269d31a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A review shows the revision asked for as its body reads, in a Preview tab next to the changes, and opens it on the site through a preview link. A reviewer no longer has to read YAML and Markdown to judge a change.

- [#52](https://github.com/hollware/hollware/pull/52) [`e6c6fb7`](https://github.com/hollware/hollware/commit/e6c6fb74ce757f74d215564a5174133e2879b1d3) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An invitation that waits can be revoked, and its link stops working at once: from People in the admin (`POST /v1/admin/invitations/:id/revoke`), or with `hollware invite revoke <id>` after `hollware invite list`. The activity log records it as `invitation.revoke`.

- [#40](https://github.com/hollware/hollware/pull/40) [`9305e2d`](https://github.com/hollware/hollware/commit/9305e2dc7bb336c97523a05ea79190c2f733b5c6) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A personal token expires after 90 days unless its maker asks for other days or for none: `hollware token create` takes `--no-expiry`, the admin's Tokens page has a "Never expires" box, and `POST /v1/admin/tokens` takes `expiresInDays: null`. A read token still never expires unless it is given days.

- [#41](https://github.com/hollware/hollware/pull/41) [`2244160`](https://github.com/hollware/hollware/commit/2244160693dc307127bced011214b59080832dba) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An entry that waits for review says so in the editor, with a link to its review, and a change to it is not saved until the person chooses: discard it, review the request, or save and cancel the request. Before, an autosave cancelled the request of the author without a word. `list_reviews` takes `entryId` to list the requests of one entry, and Reviews opens the one named in `?review=`.

### Patch Changes

- [#51](https://github.com/hollware/hollware/pull/51) [`f5b2322`](https://github.com/hollware/hollware/commit/f5b2322f826ee18573530e12e5490242e4a5db69) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin has landmarks a screen reader can move between: the content of each page is the main one, the sidebar is one navigation named «Admin», and the side panel of the editor is complementary. A skip link, the first thing Tab reaches, goes straight to the content.

- [#56](https://github.com/hollware/hollware/pull/56) [`af2ac74`](https://github.com/hollware/hollware/commit/af2ac7447acf214524e6ed94e793b41eb6d4aa73) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The editor and Reviews fit a phone: on a narrow screen the editor hides its breadcrumb and opens with its side panel closed, a review keeps its title on a row of its own, and the diff is one column instead of two.

- [#55](https://github.com/hollware/hollware/pull/55) [`77b98b8`](https://github.com/hollware/hollware/commit/77b98b8e91e34b6b11c70adb16ed5fe35efda837) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Comark 0.8.1, with its fixes for URLs, markup and nested props. The documents of the shared fixtures come out the same, byte for byte, as with 0.7.0, and the cron reparses the revisions that 0.7.0 parsed. Two things change. A code block renders its language as `data-language` on the `<pre>`. And as Comark keeps 49 levels of nesting and drops the text below them, a document that nests elements more than 49 levels deep is refused with its fix, where 100 was the limit, so no word is lost quietly.

- [#46](https://github.com/hollware/hollware/pull/46) [`62573fd`](https://github.com/hollware/hollware/commit/62573fd1ce9d80aabb772ea1b00e88d375155586) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The dimmed text of the admin is lighter (`[#878074](https://github.com/hollware/hollware/issues/878074)`, the step 500 of Carbón), so it reaches the 4.5:1 contrast of WCAG AA on every ground of the theme; it had 4.09:1 on the panels.

- [#24](https://github.com/hollware/hollware/pull/24) [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An upload that opens on an XML declaration and many comments no longer stalls the check of its format, and a URL or a path with thousands of trailing slashes no longer takes seconds to trim: both are read in linear time.

- [#24](https://github.com/hollware/hollware/pull/24) [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The packages carry no comments but the TSDoc of their public API, and the help of the CLI and the descriptions of the MCP tools no longer cite decision records the repository does not have. The starter's `AGENTS.md` now says what each setting of its `wrangler.jsonc` is for.

- [#48](https://github.com/hollware/hollware/pull/48) [`5984354`](https://github.com/hollware/hollware/commit/5984354fc132c15b8ab5c125585f16baa37a8363) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Each page of the admin has a title of its own, such as `Reviews · my-site · Hollware`, and an entry the title it was given, so tabs and screen readers tell them apart.

## 1.0.0-rc.8

No changes in this release.

## 1.0.0-rc.7

### Minor Changes

- [`0647944`](https://github.com/hollware/hollware/commit/06479447b92e584277b0be96162888039e198adb) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Hollware no longer counts page views: a site connects the analytics it already has, and `content_stats` reads them (ADR-040). Connect Cloudflare Web Analytics, PostHog, Plausible or GA4 in the admin (Site, Analytics), with `hollware analytics connect <provider> --credential-file <file>`, or with the new tool `connect_analytics`; the read-only key is tested before it is kept, sealed under `HOLLWARE_SECRET`, and never shown again (`get_analytics`, `disconnect_analytics`).

  To upgrade: remove `beacon` from `hollware` in `nuxt.config`; remove the `analytics_engine_datasets` binding `ANALYTICS` and the variables `HOLLWARE_ANALYTICS_ACCOUNT_ID` and `HOLLWARE_ANALYTICS_DATASET` from the Worker's `wrangler.jsonc`, and delete its secret `HOLLWARE_ANALYTICS_TOKEN` (`wrangler secret delete HOLLWARE_ANALYTICS_TOKEN`); then connect the site's analytics. `POST /events` is gone, and `@hollware/server` no longer exports `AnalyticsWriter` and `PageView`.

## 1.0.0-rc.6

### Minor Changes

- [`b8b1f62`](https://github.com/hollware/hollware/commit/b8b1f62576bfa753d8f54af8bf871281b4a23ece) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin and the sign-in pages take Hollware's own look (ADR-039): the flame pumpkin as the mark, Schibsted Grotesk and JetBrains Mono, a warm black ground and an amber accent. Publishing an entry is the amber button of its page.

## 1.0.0-rc.5

### Patch Changes

- [`35bafa0`](https://github.com/hollware/hollware/commit/35bafa07af847f1810905eaa5963a71f98b2c7cd) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The unchanged lines a diff folds (in Reviews and in the history of an entry) are a flat band in the colors of the admin, with the number of lines and a way to show them, in English or Spanish, instead of the merge view's light gradient.

## 1.0.0-rc.4

No changes in this release.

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

- [`5e4bee1`](https://github.com/hollware/hollware/commit/5e4bee1adf9d2e119b90ca4ae3c5e07d8055c260) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Responsive images: when an image is uploaded, Hollware also makes its narrower copies, the `media.widths` of the site (640 and 1280 pixels by default, `[]` for none), served at `<url>/<width>`. `upload_asset`, `get_asset` and `list_assets` answer `widths` and `srcset`; the HTML of `get_entry`, and the document a site reads, give each image its `srcset`, `sizes`, `width` and `height`; and a summary read by a site (`get_entry`, `list_entries`, `createHollware()`) carries `images`, the size and `srcset` of each image its frontmatter names, by URL, to lay out a cover. The admin sets the format, quality, widest width and copies in Site, and shows the copies of each image. Images uploaded before keep none.

- [`1ab4a4c`](https://github.com/hollware/hollware/commit/1ab4a4c26b492dedc77b1e1289ab883b4a0124d3) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The history of an entry, over MCP and in the admin. `list_revisions` lists every revision of an entry, newest first, with who wrote it, when, what the contracts said, and which one the site shows; `get_revision` reads the Markdown of one; `restore_revision` goes back to one, as a new revision, so nothing is ever deleted or rewritten. The admin has a History tab on each entry: a revision opens beside the latest one, and "Restore this version" goes back to it.

- [`4c03dd3`](https://github.com/hollware/hollware/commit/4c03dd3f8fb3a366f095b3f8b84c4704819b714f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An entry can leave the site at a time: `schedule_unpublish` (MCP) and "Unpublish later" in the admin keep a published entry live until then, and the cron unpublishes it in the name of who scheduled it, if they may still publish. `get_entry` says when, as `unpublishAt`; null cancels it, and an unpublish before the time drops it.

- [`bce8006`](https://github.com/hollware/hollware/commit/bce80069a466f41ee929f33bd11c302b92e9e3a2) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A translation says when its source moved past it: `translationOutdated` is true for an entry in another locale than the site's default whose source, the entry of its group in the default locale, was changed after it was saved, until it is saved again. In list_entries, get_entry and get_translations; the admin marks it "behind its source" and filters by it.

### Patch Changes

- [`1310c51`](https://github.com/hollware/hollware/commit/1310c515a6ee07656aac57f3d5cd0fa0e824dd83) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The READMEs on npm say what each package is and how it is used, instead of "pre-alpha, not usable yet"; the CLI's lists `dev` and `mcp-config`.

- [`8c9de8f`](https://github.com/hollware/hollware/commit/8c9de8f4eb46eedcad1f4bf0635ae80acd678edf) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The count under every table of the admin names the rows of its page, "1–25 of 120", and what a filter left, "1–3 of 3, filtered from 120"; it kept the number it read before the rows arrived.

## 1.0.0-rc.2

### Minor Changes

- [`f16f745`](https://github.com/hollware/hollware/commit/f16f7452e24037ab564f4442839c26b463019d58) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Images (ADR-038). `upload_asset` takes a JPEG, PNG, WebP, AVIF, GIF or SVG, judged by its bytes, and converts it once by the site's new `media` setting (WebP at 85 by default, PNG lossless, GIF with its frames, nothing wider than 2400 px; or AVIF, or the file as it came). An SVG is kept as it is, and refused when anything in it can run. R2 keeps the image and its original; content shows it as `img: asset:ast_…` or `![alt](asset:ast_…)`, which reads of the published site and HTML turn into the URL where the Worker serves it, cached for a year. `list_assets` and `get_asset` read them; the admin has an Images page; `hollware export --assets <dir> --assets-url <path>` writes the images for a site that serves them itself, and without it keeps the originals in `_assets/`, which `hollware import` uploads again under the same ids. A new project binds an R2 bucket (`MEDIA`), which the first deploy creates, and the Images binding (`IMAGES`); `hollware doctor` says when either is missing. Migration 0017 adds the `assets` table.

## 1.0.0-rc.1

No changes in this release.

## 1.0.0-rc.0

No changes in this release.

## 0.11.0

### Minor Changes

- [`9e72522`](https://github.com/hollware/hollware/commit/9e725225be6bf8e85518f2521b21e76b9109681b) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin has an Account page, from the person menu, where a person removes a passkey, revokes an app they connected or signs out everywhere, and the person menu signs this browser out.

- [`069c95f`](https://github.com/hollware/hollware/commit/069c95f1e940ea4f9ac013cac3a69d5ad5d7732d) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An activity log of who did what (ADR-037). Every operation that is not a read, every change of tokens, people and invitations in the admin, sign-in and sign-out, an invitation accepted, an app allowed or revoked, and each scheduled publication write a line: who did it as Hollware verified it (a person, a token, an app, or the deployment), what the client declared apart, the action, its target and its outcome, refusals of a scope included. The log is append-only in D1 (migration `0016_audit_log`). Owners read it on the admin's Activity page and download it as CSV.

  The owner decides what it keeps, in the site's `audit`: `ipAddresses` is `off` by default (`hashed` keeps an HMAC of each address keyed by the site, never the address), and `retentionDays` is `null` by default (forever), or 30 to 3650 days. `hollware init` and `npm create hollware` take `--ip-addresses` and `--audit-retention-days`.

- [`304e18d`](https://github.com/hollware/hollware/commit/304e18d68482c88db6987e2453bcfa0b75467595) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A person in the admin opens the latest revision of an entry, a draft included, on the real site before it is published. "Preview on the site" makes a signed link of one hour for that entry (`hw_prv_…`, `POST /v1/admin/preview`, `preview.create` in the activity log), and `getEntry` takes it as `preview` over the RPC binding, the read API (`?preview=`) and `@hollware/client`; a token that does not hold is an error, never the published version. The token is in the URL once: `@hollware/nuxt` and the new `hollwarePreview()` middleware of `@hollware/astro` answer the link with a `303` to the same URL without `?hollware-preview=` and keep the token in the `hollware_preview` cookie (HttpOnly, SameSite=Lax, one hour, Secure but on localhost), `useHollwareEntry` and the live loader (`getLiveEntry('blog', { id, preview })`) read it from there, a token Hollware refuses as expired or invalid clears the cookie, and a previewed page is never cached. `@hollware/client` exports the pure parts. It needs the Worker secret `HOLLWARE_SECRET`.

- [`3893d8e`](https://github.com/hollware/hollware/commit/3893d8e6b2d66ceb429cc24dbad51a5a2191dd89) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A token's expiry is the person's choice: `hollware token create` and the admin's Tokens page make a token that never expires when no days are given, and one that expires in the days given (1 to 365) otherwise. Revoking it ends it at once.

### Patch Changes

- [`39dd8fa`](https://github.com/hollware/hollware/commit/39dd8fa82280d9d3fe1f57c0606a1954cb583e8e) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The button of the person at the foot of the sidebar has a name while the admin still loads who is signed in.

- [`6580025`](https://github.com/hollware/hollware/commit/6580025fd537a3756a4f93e04dae69e79bca4b8c) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Security headers that the OWASP ZAP baseline of staging asked for: every answer of the Worker has `X-Content-Type-Options: nosniff`, and `Strict-Transport-Security` when the public URL is https. Its pages add `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy` of `same-origin` and a `Permissions-Policy` that asks for no device. The sign-in, setup and consent pages allow their own stylesheet by its hash instead of `'unsafe-inline'`, and the admin's built files get the same headers through `_headers`.

- [`5e24d98`](https://github.com/hollware/hollware/commit/5e24d987c38466a315bcb3b94c3dfa23de90e71f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Security fixes from the threat model:

  - `verifyWebhook` takes `isNew(eventId)`. Given it, a webhook replayed within the tolerance is refused, by the id of its signed body (T-67).
  - The renderer reads a URL bound to the frontmatter (`:href="frontmatter.url"`) under its own rules instead of leaving it to `@comark/html`, which let a `data:image/svg+xml` link through (T-59).
  - An invitation link carries its secret in the fragment (`/setup#invitation=…`), which no request log holds. Older links still work (T-55).
  - Sign-in requires user verification explicitly. A counter that went back, or an assertion from another origin, is a refused passkey, not a server error (T-52, T-53).
  - The admin shows the preview of a draft in a sandboxed frame. Nothing it renders can run, reach the admin or draw over it (T-60).

## 0.10.0

### Minor Changes

- [`eb4df6d`](https://github.com/hollware/hollware/commit/eb4df6dd3a8eafc7b04266478a2f0950adea0bbc) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Entries have a trash: `delete_entry` moves a draft there and cancels its pending review, `restore_entry` brings it back as the draft it was, `list_entries` lists it with `trashed: true`, every summary carries `deletedAt`, `create_draft` answers `in_trash` for the slug a trashed entry keeps, migration `0014_entry_trash` adds the column, and the admin trashes a draft from the editor and lists, trashes and restores entries in bulk under the filter "In the trash".

### Patch Changes

- [`eb4df6d`](https://github.com/hollware/hollware/commit/eb4df6dd3a8eafc7b04266478a2f0950adea0bbc) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The bar of every page names the site the page is of, with the menu to switch to another, so it is clear whose collections, entries and people a page shows.

- [`f21e6f8`](https://github.com/hollware/hollware/commit/f21e6f8e4245d0a2ead778d120e4d2e6c63213d2) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin loads less than half the JavaScript it did on its first page (Nuxt UI 4.12 loads the code of a component only on the pages that use it, and its menus, palette and toasts when they open), and its site and person buttons, and the links to translations, are named by what they show. New projects get wrangler 4.151.0 and zod 4.6.7.

## 0.9.1

### Patch Changes

- [`7d86c7f`](https://github.com/hollware/hollware/commit/7d86c7ff6bd375d2a66f8b72648abc74746e84b8) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A page of the admin loaded before a deploy no longer breaks when it asks for a file the new version does not have: it loads the new version, at the page the person was going to (at most once in ten seconds, so a file that is truly missing still shows its error).

## 0.9.0

### Minor Changes

- [`ca25564`](https://github.com/hollware/hollware/commit/ca255645591bd4a12fd857cb4ba42fe92b99414f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Act on many rows at once: select entries to publish, schedule or unpublish them; reviews to approve them or ask for changes with one note; tokens to revoke them; and people to change their role or remove them from the site. Each runs the operation of one row, a few at a time, and a toast says how many came to each outcome; warnings to accept come back together, to accept at once.

- [`7b56817`](https://github.com/hollware/hollware/commit/7b56817bd7e1c02f90b4106d69882c6a16a5e4d0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin speaks English and Spanish: it starts in the browser's language, and the person menu switches it.

- [`c9ac710`](https://github.com/hollware/hollware/commit/c9ac710464cf19773076c285784cc3300eae2957) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin is laid out as Linear lays out a workspace, with Nuxt UI's dashboard: a sidebar that collapses and resizes, with the site to work in at the top (and the sites to switch to), search on ⌘K, the sections with their icons (the reviews that wait counted, the collections of the site one click away), and the person at the foot; each page is a panel beside it, its title and its actions in the bar at the top.

- [`5b594c8`](https://github.com/hollware/hollware/commit/5b594c81c23649ff67f3f7ab91f8293b8af68a69) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Every table of the admin is a data table: a filter, sorting by column and pages of 25 (entries, collections, people, invitations and tokens). The search of ⌘K finds published entries with their snippet, drafts and entries waiting for review, and goes to every page, collection, creation and site.

### Patch Changes

- [`5d2716d`](https://github.com/hollware/hollware/commit/5d2716d64ff3d30280e19e8d01caa70d87e55777) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin takes the whole Nuxt UI theme of hollware.com and nothing else: Nuxt UI's own radius (0.25rem, which the theme leaves as it is; 0.5rem was a leftover of the brand before), its own container width, and no pill of its own.

## 0.8.0

### Minor Changes

- [`ed861e0`](https://github.com/hollware/hollware/commit/ed861e0c33e33c24a95c1385d620ff55446f134d) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin shapes the site with no deploy (ADR-033): Collections lists them and makes one from a preset (a blog, docs, or a title alone); the editor of a collection edits its fields (kind, bounds, choices, required, order), its paths per locale, the fields of translations, tags and order, its rules from the catalog with their parameters, its style guide and its components, and asks to confirm a change that touches existing entries. Site edits the locales, the public URL, the origins that read from the browser and the style guide, makes a new site, puts this one in the trash and restores one. People gives a member another role or removes them. `/v1/admin/me` lists the trashed sites the person owns.

- [`286149b`](https://github.com/hollware/hollware/commit/286149b7106adb84b5ee02b0433dc780b50be6e3) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Webhooks need no Worker secret of their own (ADR-033): one that names none is signed with a secret Hollware makes with the new operation `make_webhook_secret`, answers once, and keeps sealed in D1 (migration `0012_site_secrets`) under `HOLLWARE_SECRET`, which `hollware deploy` now makes when the Worker has none. The admin's Site adds and removes webhooks and makes their secrets. A site in the trash keeps its rows until it is restored.

### Patch Changes

- [`eaa743d`](https://github.com/hollware/hollware/commit/eaa743d4f6a6cb7ec5977f73379e6f414f43403f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A new project has no `hollware.config.ts` (ADR-033): the starter's Worker is `createHollware()`, and `hollware init` gives the site its first definition from a preset, `--preset blog|docs|empty` (blog by default) in `--locales` (en by default), which `create-hollware` takes too and hands to it. A project that still has a config keeps it: `init` writes no definition there, and the Worker moves the config into the database on its first request. The presets live in `@hollware/core` (`sitePreset`, `collectionPreset`), shared by the CLI and the admin. The fixes Hollware gives point at the admin and the operations instead of a config file.

## 0.7.0

### Minor Changes

- [`2350777`](https://github.com/hollware/hollware/commit/2350777371cc9ec731214a51a96c9d97303d40fa) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin gets a home page (what readers read, what waits for review, unpublished work and the last audit), a list of entries with filters for locale, status and text, paged, with translations and a link to the site, and an editor that unpublishes, schedules and cancels a schedule, validates on demand, edits the frontmatter as a form beside the Markdown, switches between translations, starts a missing one, and shows related entries.

- [`f5fdd3a`](https://github.com/hollware/hollware/commit/f5fdd3a085d56bbcc1ef1277502da7592df59bab) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin is dark only, with the theme of hollware.com: Nuxt UI with black as the primary color, emerald, neutral greys, Inter and JetBrains Mono, and subtle inputs. The pages the Worker renders to sign in follow it, dark whatever the device.

## 0.6.0

### Minor Changes

- [`059ecdf`](https://github.com/hollware/hollware/commit/059ecdffdd9d4394918dd594cf855898bf34b6d1) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Comments on reviews. The new tool `comment_review` (`content:write`) adds a comment to a pending review, in the caller's name and with the name its client gave, for the person who decides and for the author; it decides nothing. `list_reviews` answers each review with its comments, oldest first, and the admin's review screen shows them and takes new ones. Migration `0010_review_comments.sql` adds the table.

## 0.5.0

No changes in this release.

## 0.4.0

### Minor Changes

- [`85e70a2`](https://github.com/hollware/hollware/commit/85e70a22adc4b1e256f9a0af57b33ca4ba4a9881) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin takes the look of hollware.com: ink greys and a mint accent, Geist and Geist Mono bundled with it, dark by default, and Markdown colors in the editor from the same theme. The sign-in, setup and consent pages of the Worker share it.

- [`43333d3`](https://github.com/hollware/hollware/commit/43333d309843e464c47b20412d2d1d05738c835a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A deployment serves every site of its config (ADR-027). A personal token, an OAuth grant and an RPC call each act on the one site they name; a person has one passkey and one session for the deployment, with a role per site. The consent page asks which site when the person is in several, the admin switches sites (`GET /v1/admin/me`), and `hollware init --site <key>` on a database with an owner adds the site to that owner. Migration `0006_people_across_sites.sql` drops `site_id` from passkeys, sessions and sign-in challenges.

- [`a7b5f26`](https://github.com/hollware/hollware/commit/a7b5f261d08bf8b58e3dc98ee0a7148de71d394b) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Read tokens and CORS for the read API (ADR-028). A read token (`hw_read_`) reads the published content of one site over `GET /v1/…` and is refused everywhere else; make one with `hollware token create --read` or in the admin. A site lists the origins of its pages in `cors.origins`, and those pages may read it from the browser. Migration `0007_read_tokens.sql` adds the `kind` of a token.

## 0.3.0

### Minor Changes

- [`bf0d98c`](https://github.com/hollware/hollware/commit/bf0d98cf151ddb7ae4167ffa43e92cdd2a1709ae) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin's screens. A person signs in with their passkey (the admin is the server's own OAuth client, with PKCE, and keeps its token in memory), lists the entries of a collection, creates a draft from the fields its collection requires, edits the Markdown in CodeMirror with the verdict as diagnostics and the saved revision's HTML beside it, saves, and publishes, acknowledging warnings when asked; without `content:publish`, publishing asks for a review. The review queue shows what is live beside the revision asked for, with its verdict, and approves it or asks for changes. A review now carries `requestedByName`.

- [`56f72c6`](https://github.com/hollware/hollware/commit/56f72c6a71155a05a4ceb9a350bf3f062838bd9f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin's groundwork. The server answers the operations over HTTP at `POST /v1/ops/{name}`, with the input and output of the MCP tool of that name, registers the admin as its own OAuth client (no consent page), and serves the admin at `/admin/` from the Worker's static assets, with a policy that runs only its own scripts. `@hollware/admin` builds a Vue single-page app and exports `adminAssets()`, the directory a project's Vite config serves as its `publicDir`; a project binds its static assets as `ASSETS`.

- [`aefb102`](https://github.com/hollware/hollware/commit/aefb1026078d3e860a7b6731953b8bec3a78d4ab) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Tokens and people in the admin. An owner signed in to the admin makes, lists and revokes personal tokens (a token is shown once, and gets no scope its maker lacks), and invites editors and authors with a link to `/setup`. These are routes of the admin's own (`/v1/admin/…`), not operations: they take only an access token of the admin's client with `schema:admin`, so neither a personal token nor another MCP client can make a token.

### Patch Changes

- [`59a8989`](https://github.com/hollware/hollware/commit/59a898963cbda2cb9bb4bb81bfbec48fa846c286) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The admin passes axe: its colors in light mode reach a contrast of 4.5:1, the line numbers of the editor too, and the two sides of a review's diff are named.

## 0.2.0

No changes in this release.

## 0.1.0

No changes in this release.

## 0.0.2

### Patch Changes

- [`d834e1e`](https://github.com/hollware/hollware/commit/d834e1e6cff6d04795842f0d847af64067f104af) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Releases now ship from the `release` branch and are published directly from CI with provenance, after the maintainer approves the `npm` environment (ADR-015). The packages themselves are unchanged.

## 0.0.1

### Patch Changes

- [`622b862`](https://github.com/hollware/hollware/commit/622b8621227246aec6425471de2b257516cea3e0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - First release: the package skeletons. Nothing is usable yet; this release proves the publishing pipeline end to end.
