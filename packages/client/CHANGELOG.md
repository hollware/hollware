# @hollware/client

## 3.0.4

### Patch Changes

- Updated dependencies [[`5d16066`](https://github.com/hollware/hollware/commit/5d160667cc761d2311cc68279ce5ddc7f2a9a654)]:
  - @hollware/core@3.0.4

## 3.0.3

### Patch Changes

- Updated dependencies [[`479b118`](https://github.com/hollware/hollware/commit/479b118be0e63c9bc7e286f518ea293d4ba1ce3f)]:
  - @hollware/core@3.0.3

## 3.0.2

### Patch Changes

- Updated dependencies []:
  - @hollware/core@3.0.2

## 3.0.1

Upgrading from 2.5.1, the last published release: 3.0.1 also ships everything in the 3.0.0 section of this package's CHANGELOG.md, a major version that was never published on its own. Move every package of Hollware together, and follow https://hollware.com/docs/upgrade/ for a project configured by `wrangler.jsonc`.

### Patch Changes

- Updated dependencies:
  - @hollware/core@3.0.1

## 3.0.0

### Patch Changes

- [#310](https://github.com/hollware/hollware/pull/310) [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715) Thanks [@sergioazoc](https://github.com/sergioazoc)! - No module of `@hollware/client` imports one that imports it back: the readers over a binding and over HTTP sit in a module of their own, so a site's build can split them into chunks without a cycle. A missing service binding is named with the `bindings.worker()` of `cloudflare.config.ts`.
- Updated dependencies [[`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715), [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715), [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715), [`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715)]:
  - @hollware/core@3.0.0

## 2.5.1

Upgrading from 2.4.1, the last published release: 2.5.1 also ships everything in the 2.5.0 section of this package's CHANGELOG.md, which was never published on its own (signing out everywhere from the admin, bounded tokens, and the `hollware/vite` plugin).

### Patch Changes

- Updated dependencies [[`3c931c1`](https://github.com/hollware/hollware/commit/3c931c1009ea309625353f249470365f103b56be), [`3c931c1`](https://github.com/hollware/hollware/commit/3c931c1009ea309625353f249470365f103b56be), [`3c931c1`](https://github.com/hollware/hollware/commit/3c931c1009ea309625353f249470365f103b56be), [`3c931c1`](https://github.com/hollware/hollware/commit/3c931c1009ea309625353f249470365f103b56be), [`3c931c1`](https://github.com/hollware/hollware/commit/3c931c1009ea309625353f249470365f103b56be)]:
  - @hollware/core@2.5.1

## 2.5.0

Not published to npm; its changes ship in 2.5.1.

### Patch Changes

- Updated dependencies [[`042498e`](https://github.com/hollware/hollware/commit/042498e2a0b61b26516fd0ad6cad67f809e5dcb8)]:
  - @hollware/core@2.5.0

## 2.4.1

### Patch Changes

- Updated dependencies [[`64e3092`](https://github.com/hollware/hollware/commit/64e3092146d42b15615d6befe8241b6ff2963d4e), [`64e3092`](https://github.com/hollware/hollware/commit/64e3092146d42b15615d6befe8241b6ff2963d4e)]:
  - @hollware/core@2.4.1

## 2.4.0

### Patch Changes

- Updated dependencies [[`278e2f9`](https://github.com/hollware/hollware/commit/278e2f93706cbe6348e45aefaaf2de8034cf50dd), [`25b8611`](https://github.com/hollware/hollware/commit/25b861127c9f9b8dcf88d8e9bc0c7f3fcd0a1d30), [`3291368`](https://github.com/hollware/hollware/commit/3291368ca9823ff22f11c062c39ce6a35235c8e6), [`25b8611`](https://github.com/hollware/hollware/commit/25b861127c9f9b8dcf88d8e9bc0c7f3fcd0a1d30), [`25b8611`](https://github.com/hollware/hollware/commit/25b861127c9f9b8dcf88d8e9bc0c7f3fcd0a1d30)]:
  - @hollware/core@2.4.0

## 2.3.1

### Patch Changes

- Updated dependencies [[`35d74fc`](https://github.com/hollware/hollware/commit/35d74fccdb5ee1d522c388b686f267742b55f469)]:
  - @hollware/core@2.3.1

## 2.3.0

### Patch Changes

- Updated dependencies [[`f7e61a1`](https://github.com/hollware/hollware/commit/f7e61a158422ec6882e8d863076dcdef09e139d9), [`070e813`](https://github.com/hollware/hollware/commit/070e8134df7f02800713bfa9a49b81622b853a69), [`3624b0a`](https://github.com/hollware/hollware/commit/3624b0ae0ebad55b81f3d8ff6ddff9fa4428e12f), [`10aaf17`](https://github.com/hollware/hollware/commit/10aaf17227f7046458344abd6893cb55ab216d5f), [`55198a2`](https://github.com/hollware/hollware/commit/55198a208d7ee3f6fb68ddeb8b7acbc8001670a2), [`66e563c`](https://github.com/hollware/hollware/commit/66e563cbb6c9b5f10672d91b0a463ccf234497e0), [`70a6fdd`](https://github.com/hollware/hollware/commit/70a6fddb1d9ce126fba6683e8b7d75f5b088f55b), [`f6ee1dd`](https://github.com/hollware/hollware/commit/f6ee1dd07617d0e0959382b62bcd44c8fdf7c0e9)]:
  - @hollware/core@2.3.0

## 2.2.2

### Patch Changes

- Updated dependencies [[`17bbd14`](https://github.com/hollware/hollware/commit/17bbd14ed37304effa5f014f4e17374c635273a6), [`17bbd14`](https://github.com/hollware/hollware/commit/17bbd14ed37304effa5f014f4e17374c635273a6), [`53def67`](https://github.com/hollware/hollware/commit/53def672c10528c6d5a4fc9c367e59d780ded144), [`e8bfdad`](https://github.com/hollware/hollware/commit/e8bfdad3f71ad5e2af0215bd03df91d1608ee2e1), [`e7005cc`](https://github.com/hollware/hollware/commit/e7005cca83bdddbd37fa4339fdf063c816a001bc)]:
  - @hollware/core@2.2.2

## 2.2.1

### Patch Changes

- Updated dependencies [[`2e79690`](https://github.com/hollware/hollware/commit/2e796906d94eb7d0e5b5fed7b1ff44c3d69ab399), [`2e79690`](https://github.com/hollware/hollware/commit/2e796906d94eb7d0e5b5fed7b1ff44c3d69ab399), [`2e79690`](https://github.com/hollware/hollware/commit/2e796906d94eb7d0e5b5fed7b1ff44c3d69ab399)]:
  - @hollware/core@2.2.1

## 2.2.0

### Minor Changes

- [#250](https://github.com/hollware/hollware/pull/250) [`0a5d3be`](https://github.com/hollware/hollware/commit/0a5d3be6753acd7860887c66f262c9b98a0005e0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Render each block of an entry read with `blocks` with `data-hw-block`, the id Hollware keeps for it: `withBlockIds` in `@hollware/client` marks the node of each block in the document; `<HollwareContent>` and `<HollwareLayout>` of `@hollware/vue`, `@hollware/nuxt` and `@hollware/react` take `blocks`, `useHollwareEntry` and `useHollwarePage` of `@hollware/nuxt` take `blocks` and answer them, and the loaders of `@hollware/astro` take `blocks`, which `HollwareContent.astro` renders. Without blocks nothing changes.

- [#244](https://github.com/hollware/hollware/pull/244) [`1d50dd6`](https://github.com/hollware/hollware/commit/1d50dd6d4e2b6d4dd9f054e1be041a591e5371d4) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Render the layout of an entry read with `layout`: `layoutTree`, `layoutAttributes` and `layoutTag` in `@hollware/client` nest its nodes and give each its `data-hw` and `data-hw-*` attributes for the site's CSS; `<HollwareLayout>` in `@hollware/vue`, `@hollware/nuxt` and `@hollware/react` renders it, each slot as its part of the entry's document or as the site fills it, and `layoutHtml` in `@hollware/astro` gives it as escaped HTML. `getEntry` takes `layout` and answers it.

- [#237](https://github.com/hollware/hollware/pull/237) [`c17752c`](https://github.com/hollware/hollware/commit/c17752c35b01b4528a18b1019da69a63bccf50e0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The readers fall back to the locales of `localeFallbacks`. `getEntry` and `getPage` of `@hollware/client` answer `fallbackFor`, the locale asked for, when the entry is of a locale it falls back to; a listing and a navigation that fall back answer `locales`, the one asked for first. `@hollware/nuxt`, `@hollware/astro` and `@hollware/vue` take `fallback: false` to read a locale alone, and Nuxt tags a page with the lists of every locale it read, so publishing in the locale asked for purges the page that fell back.

- [#237](https://github.com/hollware/hollware/pull/237) [`c17752c`](https://github.com/hollware/hollware/commit/c17752c35b01b4528a18b1019da69a63bccf50e0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `get_entry` and `resolvePath` fall back: when the locale has no entry of the slug, or no entry at the path, they answer the entry of the first locale of its `localeFallbacks` that has one, in the same collection, with `fallbackFor`, the locale asked for. A redirect of the locale asked for comes first. `fallback` turns it on or off: a site reads with it on (RPC, the read API, `@hollware/client`), and an agent over MCP with it off unless it asks. Over HTTP it is `?fallback=false`; `resolvePath` takes it as a third argument, `{ fallback }`.

- [#237](https://github.com/hollware/hollware/pull/237) [`c17752c`](https://github.com/hollware/hollware/commit/c17752c35b01b4528a18b1019da69a63bccf50e0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Listings fall back as `get_entry` does. `list_entries` reads one page over the locale and those of its `localeFallbacks`, one query per locale: an entry of a fallback is left out when an earlier locale has its translation (its translation group, or its path in a collection without groups), and the answer names the `locales` it listed; `where`, `orderBy` and the cursor work over all of them. `search` keeps, of an entry and its translations, the one of the earliest locale, by its words and by meaning. `getNavigation` arranges them alike, each entry of a fallback with its `locale` and the path of the locale asked for. Each takes `fallback`: on for sites, off over MCP unless an agent asks.

- [#235](https://github.com/hollware/hollware/pull/235) [`2eafa69`](https://github.com/hollware/hollware/commit/2eafa69a43df0ad582ec0131d87e142c94be86be) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A site reads a menu. `HollwareReader.getMenu(site, name, { locale, contentVersion })` reads it over a binding or over HTTP from `/v1/site/menus/<name>`, in a preview too, and `createHollware(...).getMenu(name, options)` answers the `SiteMenu`, or `undefined` for a menu the site lacks. `@hollware/nuxt` serves it at `/_hollware/menu/:name` and through `useHollwareMenu(name, options)`, which tags the page with the tags of the menu; `@hollware/astro` reads it with `hollwareMenu(options, name, changeset)`, in the preview of a ChangeSet too; `@hollware/vue` has `useHollwareMenu`; each package exports `SiteMenu`, `SiteMenuItem` and `SiteMenuEntry`, and `@hollware/react` and `@hollware/vue` `MenuOptions`.

- [#249](https://github.com/hollware/hollware/pull/249) [`6af230a`](https://github.com/hollware/hollware/commit/6af230a8c13d1ed5809a7b8a3069ffe1ebcf06b1) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Block types: a site's definition holds `blocks`, components with a JSON Schema of their props, their slots and the collections they stand in, changed in a ChangeSet with `set_block_type` and `delete_block_type` and read with `get_block_type` and `describe_site`. The `components` contract checks each block's props and where it stands. Hollware keeps an id for every block beside each revision, kept through edits, rebases, ports, the copy of a content version, activation and the reparse of the cron; `get_entry` with `blocks` answers them over MCP, RPC and HTTP, and `getEntry(..., { blocks: true })` in the client. A change of a block type that breaks published entries answers what it breaks (`affected`), and `migrate_blocks` proposes, in the ChangeSet, the migration of each entry from the revision it publishes, never rewriting a draft or another ChangeSet's revision; the review and the activation are blocked until every broken entry has its migration.

### Patch Changes

- [#250](https://github.com/hollware/hollware/pull/250) [`0a5d3be`](https://github.com/hollware/hollware/commit/0a5d3be6753acd7860887c66f262c9b98a0005e0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `<HollwareContent>` and `<HollwareLayout>` of `@hollware/vue`, `@hollware/nuxt` and `@hollware/react` render the ids of blocks only with `blockIds` (`block-ids` in a template), and without it render as they do without blocks. With it, `blockIdMarker` of `@hollware/client` gives Comark a `transformNode` that adds `data-hw-block` to the props of each block, found by the node its path leads to: a plain tag renders it, a component gets it as an attribute or prop, and nothing else changes, neither the component Comark resolves, its state across updates, its slots, nor what the bindings inside a block read, but for `data-hw-block` in the props of a block with attributes of its own.
- Updated dependencies [[`ea4cd65`](https://github.com/hollware/hollware/commit/ea4cd65a1132dce69baab7573ea9ad8e3231c6bc), [`a6d2e70`](https://github.com/hollware/hollware/commit/a6d2e702dcf8e6feb921deec93dc3410d1b2fcef), [`3c91019`](https://github.com/hollware/hollware/commit/3c9101959a93e8e8874b0e67cea472929ca920f0), [`3c91019`](https://github.com/hollware/hollware/commit/3c9101959a93e8e8874b0e67cea472929ca920f0), [`950a6f7`](https://github.com/hollware/hollware/commit/950a6f7af72682bce98acedcb77529e1b321ecd2), [`0a5d3be`](https://github.com/hollware/hollware/commit/0a5d3be6753acd7860887c66f262c9b98a0005e0), [`95f9fd6`](https://github.com/hollware/hollware/commit/95f9fd668bd5fb0c13bcddd7c45ce9fcb5e03e11), [`95f9fd6`](https://github.com/hollware/hollware/commit/95f9fd668bd5fb0c13bcddd7c45ce9fcb5e03e11), [`0a5d3be`](https://github.com/hollware/hollware/commit/0a5d3be6753acd7860887c66f262c9b98a0005e0), [`67f57b3`](https://github.com/hollware/hollware/commit/67f57b3c7aef637f782fe41959a5b92f8b78a8ff), [`f801dc7`](https://github.com/hollware/hollware/commit/f801dc711de33809f7f310213ce587c933a7d3f5), [`6592a95`](https://github.com/hollware/hollware/commit/6592a951956938ea7de70ca61448e2e0ce3a66cd), [`67f57b3`](https://github.com/hollware/hollware/commit/67f57b3c7aef637f782fe41959a5b92f8b78a8ff), [`3c91019`](https://github.com/hollware/hollware/commit/3c9101959a93e8e8874b0e67cea472929ca920f0), [`f801dc7`](https://github.com/hollware/hollware/commit/f801dc711de33809f7f310213ce587c933a7d3f5), [`f801dc7`](https://github.com/hollware/hollware/commit/f801dc711de33809f7f310213ce587c933a7d3f5), [`f801dc7`](https://github.com/hollware/hollware/commit/f801dc711de33809f7f310213ce587c933a7d3f5), [`1d50dd6`](https://github.com/hollware/hollware/commit/1d50dd6d4e2b6d4dd9f054e1be041a591e5371d4), [`f801dc7`](https://github.com/hollware/hollware/commit/f801dc711de33809f7f310213ce587c933a7d3f5), [`f801dc7`](https://github.com/hollware/hollware/commit/f801dc711de33809f7f310213ce587c933a7d3f5), [`c17752c`](https://github.com/hollware/hollware/commit/c17752c35b01b4528a18b1019da69a63bccf50e0), [`c17752c`](https://github.com/hollware/hollware/commit/c17752c35b01b4528a18b1019da69a63bccf50e0), [`c17752c`](https://github.com/hollware/hollware/commit/c17752c35b01b4528a18b1019da69a63bccf50e0), [`c17752c`](https://github.com/hollware/hollware/commit/c17752c35b01b4528a18b1019da69a63bccf50e0), [`3c91019`](https://github.com/hollware/hollware/commit/3c9101959a93e8e8874b0e67cea472929ca920f0), [`2eafa69`](https://github.com/hollware/hollware/commit/2eafa69a43df0ad582ec0131d87e142c94be86be), [`2eafa69`](https://github.com/hollware/hollware/commit/2eafa69a43df0ad582ec0131d87e142c94be86be), [`a6d2e70`](https://github.com/hollware/hollware/commit/a6d2e702dcf8e6feb921deec93dc3410d1b2fcef), [`2eafa69`](https://github.com/hollware/hollware/commit/2eafa69a43df0ad582ec0131d87e142c94be86be), [`2eafa69`](https://github.com/hollware/hollware/commit/2eafa69a43df0ad582ec0131d87e142c94be86be), [`2eafa69`](https://github.com/hollware/hollware/commit/2eafa69a43df0ad582ec0131d87e142c94be86be), [`ad1a924`](https://github.com/hollware/hollware/commit/ad1a9244c5d8f03066fd992ac94b44da44e1b605), [`c23f961`](https://github.com/hollware/hollware/commit/c23f961853b8f57a4a35fb56d8a8c80cc9af24c6), [`0a5d3be`](https://github.com/hollware/hollware/commit/0a5d3be6753acd7860887c66f262c9b98a0005e0), [`0a5d3be`](https://github.com/hollware/hollware/commit/0a5d3be6753acd7860887c66f262c9b98a0005e0), [`3c91019`](https://github.com/hollware/hollware/commit/3c9101959a93e8e8874b0e67cea472929ca920f0), [`95f9fd6`](https://github.com/hollware/hollware/commit/95f9fd668bd5fb0c13bcddd7c45ce9fcb5e03e11), [`6af230a`](https://github.com/hollware/hollware/commit/6af230a8c13d1ed5809a7b8a3069ffe1ebcf06b1), [`3c91019`](https://github.com/hollware/hollware/commit/3c9101959a93e8e8874b0e67cea472929ca920f0), [`f801dc7`](https://github.com/hollware/hollware/commit/f801dc711de33809f7f310213ce587c933a7d3f5), [`5aa3647`](https://github.com/hollware/hollware/commit/5aa3647ba2a1f30883c8aebfdaab5d5d78e7176c)]:
  - @hollware/core@2.2.0

## 2.1.0

### Minor Changes

- [#222](https://github.com/hollware/hollware/pull/222) [`f58d9c4`](https://github.com/hollware/hollware/commit/f58d9c4f541c81815ebc32268c55f5668214d3b6) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Content versions in the client and the adapters. `createHollware` and the reader take `contentVersion` on `getEntry`, `listEntries`, `search`, `getNavigation`, `getTranslations` and `redirectFor`, over a service binding and over HTTP (`?contentVersion=`). An entry answers its `contentVersion`, and `getEntry` its `alternates`, the same page in the other public versions, and its `indexing`. `getPage` reads the entry in the version its path names, answers a temporary redirect with `permanent: false`, and a missing page with its `contentVersion` and `alternates`. `getContentVersions(collection)` lists the public versions of a collection and their aliases, from `describeSite`, for a version selector and an old-version banner. `@hollware/nuxt` passes `contentVersion` through its composables and routes, gives a page `alternates` and `indexing`, carries `contentVersion` and `alternates` in the data of a page's 404, and ends the list and group cache tags of a versioned collection with the version served; `useHollwareTranslations` takes its options before `{ lazy, server }`. `@hollware/astro` loaders take `contentVersion` and put `alternates` and `indexing` in `rendered.metadata`. `@hollware/vue` adds `useHollwareContentVersions`, and `@hollware/react` and `@hollware/vue` re-export `ContentVersions` and `ContentVersionAlternate`.

### Patch Changes

- Updated dependencies [[`f31ae1f`](https://github.com/hollware/hollware/commit/f31ae1f165e7b81b9a4e04c087f53832f3b753b2), [`b25620a`](https://github.com/hollware/hollware/commit/b25620ac4e12ef3e80ec77488dfa9cff6e850de2), [`b6fd59d`](https://github.com/hollware/hollware/commit/b6fd59d318758c68819551342439e550a8351d7b), [`7313856`](https://github.com/hollware/hollware/commit/7313856e3bba0395dd3570d62efa51c4251af897), [`23fd9d6`](https://github.com/hollware/hollware/commit/23fd9d6c98822822f2fe2835a4cd6e1678069d66), [`a9def53`](https://github.com/hollware/hollware/commit/a9def53ff6405427ac630886b661100fbbec50ff), [`d90dd38`](https://github.com/hollware/hollware/commit/d90dd38faef8adbdacdfd71ecea440754016b92b), [`8ad3026`](https://github.com/hollware/hollware/commit/8ad3026332f5690accd188941114da4c810e89e9), [`7cd952a`](https://github.com/hollware/hollware/commit/7cd952a0ff8012a58b54d3b1329036f0aea4c0e4), [`5c78cc0`](https://github.com/hollware/hollware/commit/5c78cc0e604a0c4e2b1f6b263bfff64619ac50a3)]:
  - @hollware/core@2.1.0

## 2.0.0

### Major Changes

- [#212](https://github.com/hollware/hollware/pull/212) [`3f44566`](https://github.com/hollware/hollware/commit/3f44566be1108ef50a417576670e4b6c240a6b0f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Hollware 2.0. Every site keeps its content in its SiteStore alone, so `hollware move-site` is gone: a deployment moves its sites with 1.15.x first. A preview opens with the ticket of a link for a session, over the binding or HTTP: the preview token of one entry, its cookie helpers in `@hollware/client`, `@hollware/react` and `@hollware/vue`, and `makePreviewToken`, `verifyPreviewToken` and `PreviewCheck` of `@hollware/core` are gone, and so is the `preview` option of `getEntry` and `resolvePath` over RPC. The options of `getEntry` are `EntryOptions` (`fields`, `sections`, `outline`), those of `listEntries` are `ListOptions` (`where`, `orderBy`), and those of `HollwareOps.ops` are `OpsOptions` (`run`, `parent`, `onBehalfOf`).

### Minor Changes

- [#170](https://github.com/hollware/hollware/pull/170) [`a6e0d4a`](https://github.com/hollware/hollware/commit/a6e0d4a1bc0aebf077127f58e259d7832a29ac01) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A site previews a ChangeSet. `changesetPreviewResponse(request, { site, preview })` answers the link that `preview_changeset` makes: a page whose form posts it back, then a `303` that keeps the session in the cookie `__Host-hollware-changeset`. With `preview: () => hollwarePreviewBinding(env.HOLLWARE_PREVIEW)`, `hollware.forRequest(request)` reads the candidate for that visitor, and its pages are `private, no-store`.

- [#172](https://github.com/hollware/hollware/pull/172) [`248ce5d`](https://github.com/hollware/hollware/commit/248ce5d70a7605df5c6bcf903aa03593e0fff5ce) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The preview of the draft of one entry is a preview like the one of a ChangeSet: `preview_entry` (MCP) and the admin's "Open on the site" make a link with a ticket that opens once, and its session reads the published site with the entry's latest revision over it, until the entry is deleted. The admin's frame opens its own link with `hollware-embed=1`: its POST sets no cookie and the session travels in `hollware-session` for that page only, `private, no-store` with no referrer. `redeem` answers `changeset` or `entry`.

- [#207](https://github.com/hollware/hollware/pull/207) [`5ce53d8`](https://github.com/hollware/hollware/commit/5ce53d861f6e12aeb55b6b0de657921e473a1858) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A field marked `.meta(hollware({ index: true }))` is indexed by its kind: a string, a date, a number, a boolean or an array of strings; any other is a problem of the config. `list_entries` with `published: true`, `listEntries` over RPC and the read API filter what the site publishes with `where`, every condition at once, by `eq`, `ne`, `in`, `lt`, `lte`, `gt`, `gte`, `contains` for an array and `exists`, and order it by one indexed field with `orderBy`. Version 21 of the site store's schema keeps the index in `field_index`, written by a trigger in the same transaction as every publish, unpublish, move, activation and rollback; the cron fills the index of a field after it is declared, and until then `where` on it answers `unavailable`. A field that is not indexed, a value of another type or an operator its kind has not is `invalid_input`, which names the indexed fields. `@hollware/client` takes `where` and `orderBy`, over the binding and HTTP. The MCP instructions tell an agent how to filter what is published.

- [#173](https://github.com/hollware/hollware/pull/173) [`b0c4244`](https://github.com/hollware/hollware/commit/b0c42447a7027f9a301ecf8e124a6ffd82d41f9f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Previews over HTTP, for a site that reads Hollware with a url and a read token: `POST /v1/preview/redeem` exchanges the ticket of a preview link for its session, once, and every read with `hollware-preview-session` and `hollware-preview-origin` reads what the preview shows, `private, no-store`. `createPreviewClient({ url, token })` is that reader for `createHollware({ preview })`, and `@hollware/nuxt` uses it when the Worker has no `HOLLWARE_PREVIEW` binding but `url` and `token` are set.

- [#212](https://github.com/hollware/hollware/pull/212) [`3f44566`](https://github.com/hollware/hollware/commit/3f44566be1108ef50a417576670e4b6c240a6b0f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Each section of the outline of an entry carries `anchor`, the id of its heading in the document and the html, read from the stored document, over MCP, RPC, HTTP and the client's `PageSection`. `<HollwareOutline>` links each section to `#anchor` unless given `href`.

- [#204](https://github.com/hollware/hollware/pull/204) [`351ba6c`](https://github.com/hollware/hollware/commit/351ba6cd22b326b8a7d4e72d1b275455993c69b9) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `get_entry`, `getEntry` over RPC and the read API read part of an entry: `fields` answers only those fields of the frontmatter, and the body without it; `sections` only the sections named, their Markdown, their part of the document and their html, sliced from what the revision stores, with no parsing; `outline` the id, heading, level and hash of each section and no body. An id the revision has not is the error `unknown_section`, which names the ids it has. A read of what is published names the release the site publishes in `release`, and the version of the schema of the revision. `@hollware/client` takes the same options, and `createHollware`'s `getEntry` answers `sections`, `release` and `schemaVersion`. The MCP instructions lead an agent to read the outline, then the section it edits. The reparse of the cron moves the node ranges of the sections to the document it parses again.

- [#174](https://github.com/hollware/hollware/pull/174) [`a0a397e`](https://github.com/hollware/hollware/commit/a0a397e20aeb81329c6c3db7c07ff09e6b58890f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The preview token of one entry (`hw_prv_…`) is gone, with its `hollware_preview` cookie: every preview, of a ChangeSet or of the draft of an entry, opens with the ticket of a link for a session. `getEntry` and `resolvePath` take no `preview` option over the binding, the read API takes no `?preview=` and no `hollware-preview` header, `makePreviewToken` and `verifyPreviewToken` leave `@hollware/core`, and `previewRedirect`, `previewCookieClear`, `exchangePreviewLink`, `previewTokenFromCookie`, `embeddedPreviewToken` and `PREVIEW_COOKIE` leave `@hollware/client`, `@hollware/react` and `@hollware/vue`. A page reads a preview with `createHollware({ preview }).forRequest(request)`; `getEntry` takes no `request` and no `preview`. Astro's `hollwarePreview` needs its `{ site, preview }`, and `Astro.locals.hollwarePreview` and the `preview` filter of `getLiveEntry` are gone.

- [#200](https://github.com/hollware/hollware/pull/200) [`3e8ad79`](https://github.com/hollware/hollware/commit/3e8ad79f55e6c085d7f426c26af9b6bc212b191b) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The receipt of an operation keeps who ran it and for whom. A client declares the run an operation is part of, the operation it came from and the person of the site it is for: over MCP in the `_meta` of the request (`com.hollware/run`, `com.hollware/parent`, `com.hollware/onBehalfOf`), over `/v1/ops` in the headers `Hollware-Run`, `Hollware-Parent-Operation` and `Hollware-On-Behalf-Of`, and over the `HollwareOps` binding as the options `run`, `parent` and `onBehalfOf`, which `createOpsClient` and `hollwareAgentClient` take as the third argument of `call`. A run is up to 128 letters, digits and `. _ : -`; a parent is the id of an operation of the same site; `onBehalfOf` is the id of a person who is a member of the site. Anything else is refused as `invalid_input`, and nothing is written. Hollware names the agent itself, from the principal: the agent of a grant, the token of a personal token, the app a person allowed, none for a person in the admin. `get_operation` and `list_operations` answer `run`, `parent`, `onBehalfOf` and `agent`, and `list_operations` filters by `run`. SiteStore migration 20 adds the four columns and an index to list a run. The Operations tab of the admin's Activity page shows the run, the agent and the person each operation was for.

### Patch Changes

- Updated dependencies [[`27b5881`](https://github.com/hollware/hollware/commit/27b5881ecf2e528d83f331178a0d9d90d7558dc8), [`8955214`](https://github.com/hollware/hollware/commit/89552142c148ba0782d4e1c8a12cb372ffd6d1aa), [`da0f432`](https://github.com/hollware/hollware/commit/da0f432feb16c10bb87a18b15d20be3483fdb864), [`a1ccd6e`](https://github.com/hollware/hollware/commit/a1ccd6eeedc70cb57809c0be8f65535295e86eb0), [`a1ccd6e`](https://github.com/hollware/hollware/commit/a1ccd6eeedc70cb57809c0be8f65535295e86eb0), [`e60c592`](https://github.com/hollware/hollware/commit/e60c592d80f7229798432121af84cd246de68539), [`d79ffdb`](https://github.com/hollware/hollware/commit/d79ffdb4d60228b279c366530388aa6d44d3fa7c), [`a457824`](https://github.com/hollware/hollware/commit/a45782456d392c9cdeafe69b7c57e7f5d66b0391), [`2a9f102`](https://github.com/hollware/hollware/commit/2a9f102bd87cd04c7f6ce4374975fef26c58442b), [`7a9c45d`](https://github.com/hollware/hollware/commit/7a9c45d1a4e1683ca43291b9786d3f2612696651), [`fcdcef8`](https://github.com/hollware/hollware/commit/fcdcef80e81c2ed977dea18f1a1741c829f301ef), [`a98e7ca`](https://github.com/hollware/hollware/commit/a98e7cadf998786bcabd7f4ec95d028d65beeefe), [`ab7fe98`](https://github.com/hollware/hollware/commit/ab7fe98547735188bc40869d8b26870c5b75feb0), [`2c5a07c`](https://github.com/hollware/hollware/commit/2c5a07c44af303681b22d7b64dba1ecb5e5cff99), [`248ce5d`](https://github.com/hollware/hollware/commit/248ce5d70a7605df5c6bcf903aa03593e0fff5ce), [`5ce53d8`](https://github.com/hollware/hollware/commit/5ce53d861f6e12aeb55b6b0de657921e473a1858), [`d2b4b92`](https://github.com/hollware/hollware/commit/d2b4b92953dac78bba239f8a72b15cfb47d42ba1), [`3f44566`](https://github.com/hollware/hollware/commit/3f44566be1108ef50a417576670e4b6c240a6b0f), [`5b3bb9c`](https://github.com/hollware/hollware/commit/5b3bb9c5b40d7ec759f192e2e014a24e288ed871), [`0e74c92`](https://github.com/hollware/hollware/commit/0e74c921eb03151d455e8ed62d7a41fa2cd2f8f2), [`1cc1d74`](https://github.com/hollware/hollware/commit/1cc1d74ca5f699429dd66f1f50a8988270a9eec1), [`c89eb44`](https://github.com/hollware/hollware/commit/c89eb448fde16278a5bb1e35eaa5c736d780efcf), [`3f44566`](https://github.com/hollware/hollware/commit/3f44566be1108ef50a417576670e4b6c240a6b0f), [`351ba6c`](https://github.com/hollware/hollware/commit/351ba6cd22b326b8a7d4e72d1b275455993c69b9), [`7b4957a`](https://github.com/hollware/hollware/commit/7b4957a572cdb7e8d3017477d9b8a6aa63f16855), [`6aef803`](https://github.com/hollware/hollware/commit/6aef803a968c6c646ac8fd0307f373874a32f949), [`0e74c92`](https://github.com/hollware/hollware/commit/0e74c921eb03151d455e8ed62d7a41fa2cd2f8f2), [`fb2f98c`](https://github.com/hollware/hollware/commit/fb2f98c669f17310293b173d89545b372f2dbcf1), [`a654a5b`](https://github.com/hollware/hollware/commit/a654a5b6603cd002e3af6cba1d079de372ec27ef), [`a0a397e`](https://github.com/hollware/hollware/commit/a0a397e20aeb81329c6c3db7c07ff09e6b58890f), [`89e67d1`](https://github.com/hollware/hollware/commit/89e67d1d87a9913c5ed836882069cccafd3ec3dd), [`3e8ad79`](https://github.com/hollware/hollware/commit/3e8ad79f55e6c085d7f426c26af9b6bc212b191b), [`4a19791`](https://github.com/hollware/hollware/commit/4a197911bd18cf1abfb984a61a26c2a1281c38cd), [`a1ccd6e`](https://github.com/hollware/hollware/commit/a1ccd6eeedc70cb57809c0be8f65535295e86eb0), [`1cc1d74`](https://github.com/hollware/hollware/commit/1cc1d74ca5f699429dd66f1f50a8988270a9eec1), [`22364b3`](https://github.com/hollware/hollware/commit/22364b351f2bc573ed98f7c2fc198b9c82d699b0), [`ab5bb37`](https://github.com/hollware/hollware/commit/ab5bb37292c74ebfc650d8c63b59112c6af1fac0), [`3cbb4dd`](https://github.com/hollware/hollware/commit/3cbb4dd0fb807b2c4517a5cb5e1320893414c854)]:
  - @hollware/core@2.0.0

## 1.15.0

### Patch Changes

- Updated dependencies [[`0e24d52`](https://github.com/hollware/hollware/commit/0e24d52d91294b55eea43773173af9cccbd154a0)]:
  - @hollware/core@1.15.0

## 1.14.0

### Patch Changes

- Updated dependencies [[`46c9fab`](https://github.com/hollware/hollware/commit/46c9fabc910c2e99a783a50ea0b88ad5c5b65369)]:
  - @hollware/core@1.14.0

## 1.13.4

### Patch Changes

- Updated dependencies [[`861ca7b`](https://github.com/hollware/hollware/commit/861ca7bedeedab6ef6e331081333f8fd4372a9e8)]:
  - @hollware/core@1.13.4

## 1.13.3

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.13.3

## 1.13.2

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.13.2

## 1.13.1

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.13.1

## 1.13.0

### Patch Changes

- Updated dependencies [[`4a9953d`](https://github.com/hollware/hollware/commit/4a9953d4f52a5e598d5989e881132a7b757b2933)]:
  - @hollware/core@1.13.0

## 1.12.0

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.12.0

## 1.11.0

### Minor Changes

- [#122](https://github.com/hollware/hollware/pull/122) [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Reads give each entry its public `path`: `getEntry`, `listEntries`, `getTranslations`, `search` and the references of an entry, over RPC, HTTP and MCP, by the route of its collection in its locale, or `null` without one. A site builds its sitemap and hreflang links without repeating its routes.

- [#122](https://github.com/hollware/hollware/pull/122) [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A preview of a page that reads several entries shows the draft of the previewed one and the published version of the others, instead of no entry. A link with `hollware-embed=1`, which `POST /v1/admin/preview` gives as `embedUrl`, renders the page in place for the admin's live preview: the token reaches that request alone, with no cookie, `no-store`, `Referrer-Policy: no-referrer` and, in `@hollware/nuxt` with `hollware.url`, `frame-ancestors` of Hollware. The admin page lets the origins of the sites be framed.

  The headers of an embedded preview hold for every answer of the site, its error pages included: Nitro answers an error with `X-Frame-Options: DENY` after every hook, which left the live preview blank, and now a missing page or a refused token shows in the pane as the site answers it, framed by Hollware alone and never cached.

  The live preview follows the writing without a reload. `POST /v1/admin/preview/document` answers what an unsaved Markdown makes, as the site reads it (images resolved), and saves nothing. In the admin's frame, `@hollware/nuxt` says it is ready (`PREVIEW_READY_MESSAGE`) and takes an entry from its parent window (`PREVIEW_ENTRY_MESSAGE`) in place of the one the page read with the same id; it also keeps the page's scroll when the pane reloads it. A site without this reloads after each save.

### Patch Changes

- Updated dependencies [[`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187), [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187), [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187), [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187), [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187), [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187), [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187)]:
  - @hollware/core@1.11.0

## 1.10.1

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.10.1

## 1.10.0

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.10.0

## 1.9.0

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.9.0

## 1.8.0

### Minor Changes

- [#113](https://github.com/hollware/hollware/pull/113) [`6bc1ba3`](https://github.com/hollware/hollware/commit/6bc1ba39cfdd554a36414cb842b1097d51b50625) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Reading nested entries. `HollwareReader` has `resolvePath`, over a binding and HTTP, and `createHollware` has `getPage(path, options)`: the entry a path of the site names with its `ancestors`, `redirect` with the path it has now for an older one, or `not_found`. Summaries carry `parent` and `slugPath`, and `trailOf` and `flattenNavigation` read the tree of `getNavigation` for breadcrumbs and previous and next. `@hollware/nuxt` serves `/_hollware/page` for `useHollwarePage(path)`; `@hollware/vue` has `useHollwarePage`; `@hollware/astro` gives a nested entry the path of its slugs as id, for a `[...path]` route, and its ancestors in `rendered.metadata`; `@hollware/react` has `<HollwareTree>` and `<HollwareBreadcrumbs>`, unstyled, with the link component of a router.

### Patch Changes

- Updated dependencies [[`6bc1ba3`](https://github.com/hollware/hollware/commit/6bc1ba39cfdd554a36414cb842b1097d51b50625)]:
  - @hollware/core@1.8.0

## 1.7.0

### Patch Changes

- [#107](https://github.com/hollware/hollware/pull/107) [`b8c2841`](https://github.com/hollware/hollware/commit/b8c28412a15dfb660334a26c6c0170800da44c16) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The HTTP client sends a preview token in the `hollware-preview` header, not in the URL, and the read API accepts it there (the `preview` query parameter still works). The client also refuses an answer whose outcome or fields it does not know, as `invalid_response`, instead of handing it on.
- Updated dependencies []:
  - @hollware/core@1.7.0

## 1.6.0

### Patch Changes

- Updated dependencies [[`22066b4`](https://github.com/hollware/hollware/commit/22066b4dc9257329fb9caba4179e643ba3acfdf7), [`a166b61`](https://github.com/hollware/hollware/commit/a166b61169538916ecb4364c98a337e21066c8b1)]:
  - @hollware/core@1.6.0

## 1.5.1

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.5.1

## 1.5.0

### Patch Changes

- Updated dependencies [[`9725c1d`](https://github.com/hollware/hollware/commit/9725c1ddb7f4fcb12c8aa1d9a85ebf2a22a2c3b6)]:
  - @hollware/core@1.5.0

## 1.4.0

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.4.0

## 1.3.0

### Patch Changes

- Updated dependencies [[`ac0553d`](https://github.com/hollware/hollware/commit/ac0553d353d78ecba792d2bbf3731c87a69b52d0)]:
  - @hollware/core@1.3.0

## 1.2.0

### Patch Changes

- [#88](https://github.com/hollware/hollware/pull/88) [`0cfa409`](https://github.com/hollware/hollware/commit/0cfa409f4f2c3f21326f281241e7d7889f018e89) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `zod` is a dependency of `@hollware/client`, no longer a peer: its types resolve on a site that never installed zod, where the answers of `search` and `getTranslations` were `any`.
- Updated dependencies []:
  - @hollware/core@1.2.0

## 1.1.0

### Minor Changes

- [#85](https://github.com/hollware/hollware/pull/85) [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Agents plug into a site with least privilege: a site declares `agents` that hear its events through a signed webhook or a service binding, each with a grant (`hw_agt_`) of an hour that acts as an agent member and dies with its review; the scopes `review:read` and `review:comment` (implied by `content:read` and `content:write`), `review.requireAgents` with `agents_pending` and an owner's `override` on approve_review, each review's `agents`, `verifyAgentEvent`, `hollwareAgentClient` and `api/agents.json`.

- [#85](https://github.com/hollware/hollware/pull/85) [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A collection may declare `navigation: { groupBy, groups, orderBy }`: a string or enum field that groups its entries, the groups in order (an enum's own order when none are given), and a number field that orders each group before the title. `getNavigation(site, collection, { locale })` answers the published entries of a locale arranged that way, with their title, description, path and order, over RPC, `GET /v1/:collection/navigation` and the client (`HollwareReader.getNavigation`, `createHollware().getNavigation`). A collection without one is a single group by title; more than 1,000 published entries in the locale are refused. The `docs` preset groups by `section` and orders by `order`. `@hollware/nuxt` adds `useHollwareNavigation` and `/_hollware/navigation/:collection`, `@hollware/vue` `useHollwareNavigation`, and `@hollware/astro` `hollwareNavigation`.

- [#85](https://github.com/hollware/hollware/pull/85) [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Another Worker of the same account runs any operation, or speaks MCP, over a service binding to the new `HollwareOps` entrypoint, with no check of Host or Origin and always as a personal token (`hw_pat_…`): its site, scopes and the actor of the activity log come from the token, and a read token or a revoked one is refused as `unauthorized`, a new error code. Export it from the project's Worker with `export class HollwareOps extends hollware.HollwareOps {}` and type the binding with `HollwareOpsRpc`. `@hollware/client` adds `createOpsClient({ binding, token })`, whose `call(name, input)` is typed by the operation.

### Patch Changes

- Updated dependencies [[`b4d307a`](https://github.com/hollware/hollware/commit/b4d307ace92e54fe19be97b3ce40e8184fe3ccbf), [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400), [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400), [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400), [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400), [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400), [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400)]:
  - @hollware/core@1.1.0

## 1.0.0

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

- [`e4b8296`](https://github.com/hollware/hollware/commit/e4b8296ac4f525f5ee969f2bcd1cb466b06be3e4) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `createHollware` (and so `@hollware/react` and `@hollware/vue`) reads `search` and `describeSite` too, as the binding and the read API already did: a site's search page needs no reader of its own.

- [`88965e8`](https://github.com/hollware/hollware/commit/88965e8b3431656e939056cc8cfb7ec0b4206072) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Components to render entries in every framework:

  - `<HollwareImage>` in React, Vue and Nuxt renders the image a frontmatter field holds (a cover) with its alt, its size and the `srcset` of its copies; `imageOf(entry, field)` of `@hollware/client` gives the same attributes for any other renderer. The `images` of a summary carry the alt of each image.
  - `@hollware/astro` exports `HollwareContent.astro`, which renders an entry from its document with the site's own Astro components (`components={{ callout: Callout }}`), through the same rules as the HTML Hollware makes, and `HollwareImage.astro`. Its loaders keep the document and the images of each entry for them.
  - `safeDocument` of `@hollware/core` copies a document through the rules of `renderHtml`, for a renderer of a site's own.

- [`0150c9f`](https://github.com/hollware/hollware/commit/0150c9f4d1be3be699d6987946acd3bc5041e619) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An entry can change its slug: `move_entry` (MCP) and "Change URL" in the admin give it another path and keep its revisions and translations. An entry that was ever published keeps its old slug as a redirect, which `list_redirects`, the RPC method `listRedirects`, `GET /v1/redirects`, `createHollware().redirectFor()` and the admin's Site page answer, so a site serves the old path with a 301; `hollware export --published` writes them to `redirects.json`. Moving a published entry takes content:publish and purges its pages.

- [`cebe6bb`](https://github.com/hollware/hollware/commit/cebe6bb99e776214d595f6223744b3fa670dd8ea) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Entries can refer to entries of another collection: the rule `reference` of the catalog (a field, a collection, and optionally a locale) checks that each slug a field names exists when writing, and is published to publish. `get_entry` with `references: true` (MCP, RPC, `?references=true`, and `createHollware().getEntry(…, { references: true })`) answers the published entries each field names, in its order: an author, a series, the event of a talk.

- [`5e4bee1`](https://github.com/hollware/hollware/commit/5e4bee1adf9d2e119b90ca4ae3c5e07d8055c260) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Responsive images: when an image is uploaded, Hollware also makes its narrower copies, the `media.widths` of the site (640 and 1280 pixels by default, `[]` for none), served at `<url>/<width>`. `upload_asset`, `get_asset` and `list_assets` answer `widths` and `srcset`; the HTML of `get_entry`, and the document a site reads, give each image its `srcset`, `sizes`, `width` and `height`; and a summary read by a site (`get_entry`, `list_entries`, `createHollware()`) carries `images`, the size and `srcset` of each image its frontmatter names, by URL, to lay out a cover. The admin sets the format, quality, widest width and copies in Site, and shows the copies of each image. Images uploaded before keep none.

- [`102ea18`](https://github.com/hollware/hollware/commit/102ea18cbc076fbc47f1128b0f71e98e4dd071d8) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `search` answers, with `passages: true`, the passage each result matched: the whole section of the entry, its heading, and the URL of the entry on the site, what a model reads to answer with your content and cite it (RAG). `minScore` leaves out what matches by meaning less, so a question nothing answers finds nothing. Over MCP, RPC, the read API (`?passages=true&minScore=0.5`) and `createHollware`.

- [`51fc47c`](https://github.com/hollware/hollware/commit/51fc47c170d39ce69350c800d287309ba3ebb92e) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `@hollware/client/webhooks` (and `@hollware/core/webhooks`): `verifyWebhook`, `signWebhook` and the header names, with no zod and no other import. A site whose own zod is another major, such as a Nuxt Content site on zod 3, checks Hollware's webhooks through it: the root entry evaluates every schema of Hollware with the site's zod, and fails at load.

### Patch Changes

- [#24](https://github.com/hollware/hollware/pull/24) [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An upload that opens on an XML declaration and many comments no longer stalls the check of its format, and a URL or a path with thousands of trailing slashes no longer takes seconds to trim: both are read in linear time.

- [#24](https://github.com/hollware/hollware/pull/24) [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The packages carry no comments but the TSDoc of their public API, and the help of the CLI and the descriptions of the MCP tools no longer cite decision records the repository does not have. The starter's `AGENTS.md` now says what each setting of its `wrangler.jsonc` is for.

- [`ea570be`](https://github.com/hollware/hollware/commit/ea570be69416f9a9b87d6d3a449975a42a58ab48) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A preview read on a Hollware without `HOLLWARE_SECRET` is refused as `invalid_preview`, like any refused preview link, so a site drops its preview cookie and shows the published page instead of an error.

- [`1310c51`](https://github.com/hollware/hollware/commit/1310c515a6ee07656aac57f3d5cd0fa0e824dd83) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The READMEs on npm say what each package is and how it is used, instead of "pre-alpha, not usable yet"; the CLI's lists `dev` and `mcp-config`.

- [`865c6c7`](https://github.com/hollware/hollware/commit/865c6c75ebd68f3c30993a0f9f346c9188f7843f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `verifyWebhook` answers false for an empty secret instead of throwing, and the exchange of a preview link always redirects to a path of the site: a link whose path starts with `//` or `/\` no longer sends the browser to another host.
- Updated dependencies [[`84d96fd`](https://github.com/hollware/hollware/commit/84d96fdbfe0527c5aae28b52d2d5045c8ec69354), [`0647944`](https://github.com/hollware/hollware/commit/06479447b92e584277b0be96162888039e198adb), [`901959b`](https://github.com/hollware/hollware/commit/901959bff6b8de29b8db6206a47c5b2e03efef55), [`8d6edca`](https://github.com/hollware/hollware/commit/8d6edcadbf06f1c4b85c5fe9739fb09a2a1c1f85), [`f31b9fb`](https://github.com/hollware/hollware/commit/f31b9fbbd99f08ab8d094742813f62dc32834d44), [`b29fe9d`](https://github.com/hollware/hollware/commit/b29fe9d074c7b83b77014c59c41a4037d044bed4), [`83f582a`](https://github.com/hollware/hollware/commit/83f582ab6e2483fe94ba7d3953b3b968835443c7), [`4fd2a54`](https://github.com/hollware/hollware/commit/4fd2a54a0426ee128403febc89d45e127c7fa5ac), [`77b98b8`](https://github.com/hollware/hollware/commit/77b98b8e91e34b6b11c70adb16ed5fe35efda837), [`1530a5f`](https://github.com/hollware/hollware/commit/1530a5f2a49cc6e47682e123e35a8d45cef4553b), [`0235865`](https://github.com/hollware/hollware/commit/0235865719899057dc58f7888208c16f1e990eda), [`0075a00`](https://github.com/hollware/hollware/commit/0075a0089e21f378c2295b4f26f5626e866bad67), [`fe98663`](https://github.com/hollware/hollware/commit/fe98663f342ff4f69ea6e579c9dc28670ded00d7), [`44149e0`](https://github.com/hollware/hollware/commit/44149e0d5a2921754521b7be0797306cf2d5cd55), [`18aac23`](https://github.com/hollware/hollware/commit/18aac23e3ef8309fb802437d5166094cb4a7eb03), [`4d9b15e`](https://github.com/hollware/hollware/commit/4d9b15ea2d854cbec6f4390d14317b705d56cc45), [`88965e8`](https://github.com/hollware/hollware/commit/88965e8b3431656e939056cc8cfb7ec0b4206072), [`f16f745`](https://github.com/hollware/hollware/commit/f16f7452e24037ab564f4442839c26b463019d58), [`29e7ecc`](https://github.com/hollware/hollware/commit/29e7ecc893fcb5f145e53b99a7f158b518e423f3), [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a), [`0150c9f`](https://github.com/hollware/hollware/commit/0150c9f4d1be3be699d6987946acd3bc5041e619), [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a), [`b47f74a`](https://github.com/hollware/hollware/commit/b47f74aefaf518df6cc95b8cf9f33388b488cd22), [`42df9fb`](https://github.com/hollware/hollware/commit/42df9fb82477bec5b80385bd1b853f68d89092db), [`3b98d87`](https://github.com/hollware/hollware/commit/3b98d8701f82646554a9355e7523addb2ed5b09c), [`9e93f74`](https://github.com/hollware/hollware/commit/9e93f740a5d3c5fd68d16ea43b2ec79853ab1ee6), [`1310c51`](https://github.com/hollware/hollware/commit/1310c515a6ee07656aac57f3d5cd0fa0e824dd83), [`cebe6bb`](https://github.com/hollware/hollware/commit/cebe6bb99e776214d595f6223744b3fa670dd8ea), [`d0f43a4`](https://github.com/hollware/hollware/commit/d0f43a433a29618c763a8fde6662f777b4bb00e2), [`5e4bee1`](https://github.com/hollware/hollware/commit/5e4bee1adf9d2e119b90ca4ae3c5e07d8055c260), [`7f6ca95`](https://github.com/hollware/hollware/commit/7f6ca9528c258518065dedb22b3703910ec5e985), [`1ab4a4c`](https://github.com/hollware/hollware/commit/1ab4a4c26b492dedc77b1e1289ab883b4a0124d3), [`e6c6fb7`](https://github.com/hollware/hollware/commit/e6c6fb74ce757f74d215564a5174133e2879b1d3), [`4c03dd3`](https://github.com/hollware/hollware/commit/4c03dd3f8fb3a366f095b3f8b84c4704819b714f), [`102ea18`](https://github.com/hollware/hollware/commit/102ea18cbc076fbc47f1128b0f71e98e4dd071d8), [`ca4225d`](https://github.com/hollware/hollware/commit/ca4225d3d0a04eb59323c89156ed167ec1b4b905), [`bce8006`](https://github.com/hollware/hollware/commit/bce80069a466f41ee929f33bd11c302b92e9e3a2), [`2a302dc`](https://github.com/hollware/hollware/commit/2a302dcbe1fb41c10757352312b21861aa60f6d5), [`2244160`](https://github.com/hollware/hollware/commit/2244160693dc307127bced011214b59080832dba), [`865c6c7`](https://github.com/hollware/hollware/commit/865c6c75ebd68f3c30993a0f9f346c9188f7843f), [`51fc47c`](https://github.com/hollware/hollware/commit/51fc47c170d39ce69350c800d287309ba3ebb92e)]:
  - @hollware/core@1.0.0

## 1.0.0-rc.11

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.0.0-rc.11

## 1.0.0-rc.10

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.0.0-rc.10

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

### Patch Changes

- [#24](https://github.com/hollware/hollware/pull/24) [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An upload that opens on an XML declaration and many comments no longer stalls the check of its format, and a URL or a path with thousands of trailing slashes no longer takes seconds to trim: both are read in linear time.

- [#24](https://github.com/hollware/hollware/pull/24) [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The packages carry no comments but the TSDoc of their public API, and the help of the CLI and the descriptions of the MCP tools no longer cite decision records the repository does not have. The starter's `AGENTS.md` now says what each setting of its `wrangler.jsonc` is for.
- Updated dependencies [[`901959b`](https://github.com/hollware/hollware/commit/901959bff6b8de29b8db6206a47c5b2e03efef55), [`b29fe9d`](https://github.com/hollware/hollware/commit/b29fe9d074c7b83b77014c59c41a4037d044bed4), [`4fd2a54`](https://github.com/hollware/hollware/commit/4fd2a54a0426ee128403febc89d45e127c7fa5ac), [`77b98b8`](https://github.com/hollware/hollware/commit/77b98b8e91e34b6b11c70adb16ed5fe35efda837), [`fe98663`](https://github.com/hollware/hollware/commit/fe98663f342ff4f69ea6e579c9dc28670ded00d7), [`44149e0`](https://github.com/hollware/hollware/commit/44149e0d5a2921754521b7be0797306cf2d5cd55), [`18aac23`](https://github.com/hollware/hollware/commit/18aac23e3ef8309fb802437d5166094cb4a7eb03), [`4d9b15e`](https://github.com/hollware/hollware/commit/4d9b15ea2d854cbec6f4390d14317b705d56cc45), [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a), [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a), [`42df9fb`](https://github.com/hollware/hollware/commit/42df9fb82477bec5b80385bd1b853f68d89092db), [`3b98d87`](https://github.com/hollware/hollware/commit/3b98d8701f82646554a9355e7523addb2ed5b09c), [`7f6ca95`](https://github.com/hollware/hollware/commit/7f6ca9528c258518065dedb22b3703910ec5e985), [`e6c6fb7`](https://github.com/hollware/hollware/commit/e6c6fb74ce757f74d215564a5174133e2879b1d3), [`2a302dc`](https://github.com/hollware/hollware/commit/2a302dcbe1fb41c10757352312b21861aa60f6d5), [`2244160`](https://github.com/hollware/hollware/commit/2244160693dc307127bced011214b59080832dba)]:
  - @hollware/core@1.0.0-rc.9

## 1.0.0-rc.8

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.0.0-rc.8

## 1.0.0-rc.7

### Patch Changes

- Updated dependencies [[`0647944`](https://github.com/hollware/hollware/commit/06479447b92e584277b0be96162888039e198adb)]:
  - @hollware/core@1.0.0-rc.7

## 1.0.0-rc.6

### Patch Changes

- Updated dependencies []:
  - @hollware/core@1.0.0-rc.6

## 1.0.0-rc.5

### Minor Changes

- [`88965e8`](https://github.com/hollware/hollware/commit/88965e8b3431656e939056cc8cfb7ec0b4206072) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Components to render entries in every framework:

  - `<HollwareImage>` in React, Vue and Nuxt renders the image a frontmatter field holds (a cover) with its alt, its size and the `srcset` of its copies; `imageOf(entry, field)` of `@hollware/client` gives the same attributes for any other renderer. The `images` of a summary carry the alt of each image.
  - `@hollware/astro` exports `HollwareContent.astro`, which renders an entry from its document with the site's own Astro components (`components={{ callout: Callout }}`), through the same rules as the HTML Hollware makes, and `HollwareImage.astro`. Its loaders keep the document and the images of each entry for them.
  - `safeDocument` of `@hollware/core` copies a document through the rules of `renderHtml`, for a renderer of a site's own.

### Patch Changes

- Updated dependencies [[`88965e8`](https://github.com/hollware/hollware/commit/88965e8b3431656e939056cc8cfb7ec0b4206072)]:
  - @hollware/core@1.0.0-rc.5

## 1.0.0-rc.4

### Patch Changes

- Updated dependencies [[`9e93f74`](https://github.com/hollware/hollware/commit/9e93f740a5d3c5fd68d16ea43b2ec79853ab1ee6)]:
  - @hollware/core@1.0.0-rc.4

## 1.0.0-rc.3

### Minor Changes

- [`e4b8296`](https://github.com/hollware/hollware/commit/e4b8296ac4f525f5ee969f2bcd1cb466b06be3e4) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `createHollware` (and so `@hollware/react` and `@hollware/vue`) reads `search` and `describeSite` too, as the binding and the read API already did: a site's search page needs no reader of its own.

- [`0150c9f`](https://github.com/hollware/hollware/commit/0150c9f4d1be3be699d6987946acd3bc5041e619) Thanks [@sergioazoc](https://github.com/sergioazoc)! - An entry can change its slug: `move_entry` (MCP) and "Change URL" in the admin give it another path and keep its revisions and translations. An entry that was ever published keeps its old slug as a redirect, which `list_redirects`, the RPC method `listRedirects`, `GET /v1/redirects`, `createHollware().redirectFor()` and the admin's Site page answer, so a site serves the old path with a 301; `hollware export --published` writes them to `redirects.json`. Moving a published entry takes content:publish and purges its pages.

- [`cebe6bb`](https://github.com/hollware/hollware/commit/cebe6bb99e776214d595f6223744b3fa670dd8ea) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Entries can refer to entries of another collection: the rule `reference` of the catalog (a field, a collection, and optionally a locale) checks that each slug a field names exists when writing, and is published to publish. `get_entry` with `references: true` (MCP, RPC, `?references=true`, and `createHollware().getEntry(…, { references: true })`) answers the published entries each field names, in its order: an author, a series, the event of a talk.

- [`5e4bee1`](https://github.com/hollware/hollware/commit/5e4bee1adf9d2e119b90ca4ae3c5e07d8055c260) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Responsive images: when an image is uploaded, Hollware also makes its narrower copies, the `media.widths` of the site (640 and 1280 pixels by default, `[]` for none), served at `<url>/<width>`. `upload_asset`, `get_asset` and `list_assets` answer `widths` and `srcset`; the HTML of `get_entry`, and the document a site reads, give each image its `srcset`, `sizes`, `width` and `height`; and a summary read by a site (`get_entry`, `list_entries`, `createHollware()`) carries `images`, the size and `srcset` of each image its frontmatter names, by URL, to lay out a cover. The admin sets the format, quality, widest width and copies in Site, and shows the copies of each image. Images uploaded before keep none.

- [`102ea18`](https://github.com/hollware/hollware/commit/102ea18cbc076fbc47f1128b0f71e98e4dd071d8) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `search` answers, with `passages: true`, the passage each result matched: the whole section of the entry, its heading, and the URL of the entry on the site, what a model reads to answer with your content and cite it (RAG). `minScore` leaves out what matches by meaning less, so a question nothing answers finds nothing. Over MCP, RPC, the read API (`?passages=true&minScore=0.5`) and `createHollware`.

### Patch Changes

- [`ea570be`](https://github.com/hollware/hollware/commit/ea570be69416f9a9b87d6d3a449975a42a58ab48) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A preview read on a Hollware without `HOLLWARE_SECRET` is refused as `invalid_preview`, like any refused preview link, so a site drops its preview cookie and shows the published page instead of an error.

- [`1310c51`](https://github.com/hollware/hollware/commit/1310c515a6ee07656aac57f3d5cd0fa0e824dd83) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The READMEs on npm say what each package is and how it is used, instead of "pre-alpha, not usable yet"; the CLI's lists `dev` and `mcp-config`.

- [`865c6c7`](https://github.com/hollware/hollware/commit/865c6c75ebd68f3c30993a0f9f346c9188f7843f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `verifyWebhook` answers false for an empty secret instead of throwing, and the exchange of a preview link always redirects to a path of the site: a link whose path starts with `//` or `/\` no longer sends the browser to another host.
- Updated dependencies [[`8d6edca`](https://github.com/hollware/hollware/commit/8d6edcadbf06f1c4b85c5fe9739fb09a2a1c1f85), [`f31b9fb`](https://github.com/hollware/hollware/commit/f31b9fbbd99f08ab8d094742813f62dc32834d44), [`83f582a`](https://github.com/hollware/hollware/commit/83f582ab6e2483fe94ba7d3953b3b968835443c7), [`1530a5f`](https://github.com/hollware/hollware/commit/1530a5f2a49cc6e47682e123e35a8d45cef4553b), [`0235865`](https://github.com/hollware/hollware/commit/0235865719899057dc58f7888208c16f1e990eda), [`0075a00`](https://github.com/hollware/hollware/commit/0075a0089e21f378c2295b4f26f5626e866bad67), [`29e7ecc`](https://github.com/hollware/hollware/commit/29e7ecc893fcb5f145e53b99a7f158b518e423f3), [`0150c9f`](https://github.com/hollware/hollware/commit/0150c9f4d1be3be699d6987946acd3bc5041e619), [`1310c51`](https://github.com/hollware/hollware/commit/1310c515a6ee07656aac57f3d5cd0fa0e824dd83), [`cebe6bb`](https://github.com/hollware/hollware/commit/cebe6bb99e776214d595f6223744b3fa670dd8ea), [`d0f43a4`](https://github.com/hollware/hollware/commit/d0f43a433a29618c763a8fde6662f777b4bb00e2), [`5e4bee1`](https://github.com/hollware/hollware/commit/5e4bee1adf9d2e119b90ca4ae3c5e07d8055c260), [`1ab4a4c`](https://github.com/hollware/hollware/commit/1ab4a4c26b492dedc77b1e1289ab883b4a0124d3), [`4c03dd3`](https://github.com/hollware/hollware/commit/4c03dd3f8fb3a366f095b3f8b84c4704819b714f), [`102ea18`](https://github.com/hollware/hollware/commit/102ea18cbc076fbc47f1128b0f71e98e4dd071d8), [`ca4225d`](https://github.com/hollware/hollware/commit/ca4225d3d0a04eb59323c89156ed167ec1b4b905), [`bce8006`](https://github.com/hollware/hollware/commit/bce80069a466f41ee929f33bd11c302b92e9e3a2), [`865c6c7`](https://github.com/hollware/hollware/commit/865c6c75ebd68f3c30993a0f9f346c9188f7843f)]:
  - @hollware/core@1.0.0-rc.3

## 1.0.0-rc.2

### Minor Changes

- [`51fc47c`](https://github.com/hollware/hollware/commit/51fc47c170d39ce69350c800d287309ba3ebb92e) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `@hollware/client/webhooks` (and `@hollware/core/webhooks`): `verifyWebhook`, `signWebhook` and the header names, with no zod and no other import. A site whose own zod is another major, such as a Nuxt Content site on zod 3, checks Hollware's webhooks through it: the root entry evaluates every schema of Hollware with the site's zod, and fails at load.

### Patch Changes

- Updated dependencies [[`f16f745`](https://github.com/hollware/hollware/commit/f16f7452e24037ab564f4442839c26b463019d58), [`51fc47c`](https://github.com/hollware/hollware/commit/51fc47c170d39ce69350c800d287309ba3ebb92e)]:
  - @hollware/core@1.0.0-rc.2

## 1.0.0-rc.1

### Patch Changes

- Updated dependencies [[`84d96fd`](https://github.com/hollware/hollware/commit/84d96fdbfe0527c5aae28b52d2d5045c8ec69354)]:
  - @hollware/core@1.0.0-rc.1

## 1.0.0-rc.0

### Patch Changes

- Updated dependencies [[`b47f74a`](https://github.com/hollware/hollware/commit/b47f74aefaf518df6cc95b8cf9f33388b488cd22)]:
  - @hollware/core@1.0.0-rc.0

## 0.11.0

### Minor Changes

- [`304e18d`](https://github.com/hollware/hollware/commit/304e18d68482c88db6987e2453bcfa0b75467595) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A person in the admin opens the latest revision of an entry, a draft included, on the real site before it is published. "Preview on the site" makes a signed link of one hour for that entry (`hw_prv_…`, `POST /v1/admin/preview`, `preview.create` in the activity log), and `getEntry` takes it as `preview` over the RPC binding, the read API (`?preview=`) and `@hollware/client`; a token that does not hold is an error, never the published version. The token is in the URL once: `@hollware/nuxt` and the new `hollwarePreview()` middleware of `@hollware/astro` answer the link with a `303` to the same URL without `?hollware-preview=` and keep the token in the `hollware_preview` cookie (HttpOnly, SameSite=Lax, one hour, Secure but on localhost), `useHollwareEntry` and the live loader (`getLiveEntry('blog', { id, preview })`) read it from there, a token Hollware refuses as expired or invalid clears the cookie, and a previewed page is never cached. `@hollware/client` exports the pure parts. It needs the Worker secret `HOLLWARE_SECRET`.

- [`5e24d98`](https://github.com/hollware/hollware/commit/5e24d987c38466a315bcb3b94c3dfa23de90e71f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Security fixes from the threat model:

  - `verifyWebhook` takes `isNew(eventId)`. Given it, a webhook replayed within the tolerance is refused, by the id of its signed body (T-67).
  - The renderer reads a URL bound to the frontmatter (`:href="frontmatter.url"`) under its own rules instead of leaving it to `@comark/html`, which let a `data:image/svg+xml` link through (T-59).
  - An invitation link carries its secret in the fragment (`/setup#invitation=…`), which no request log holds. Older links still work (T-55).
  - Sign-in requires user verification explicitly. A counter that went back, or an assertion from another origin, is a refused passkey, not a server error (T-52, T-53).
  - The admin shows the preview of a draft in a sandboxed frame. Nothing it renders can run, reach the admin or draw over it (T-60).

- [`302cbf6`](https://github.com/hollware/hollware/commit/302cbf6e70012513b6debb63fc3b818f97136ee9) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A new package: Hollware for any Vue 3 app that is not Nuxt. `<HollwareContent>` renders an entry's Comark document with your own Vue components, on the server and in the browser; `useHollwareEntry` and `useHollwareEntries` read published content from a browser-only app (a Vite SPA) over HTTP with a read token, through `createHollwarePlugin`. `@hollware/client` now holds the server helpers that `@hollware/react` had, `createHollware`, `previewRedirect`, `previewHeaders`, `previewCookieClear` and `isPreviewRequest`, so React and Vue share them; `@hollware/react` still exports every one.

### Patch Changes

- Updated dependencies [[`069c95f`](https://github.com/hollware/hollware/commit/069c95f1e940ea4f9ac013cac3a69d5ad5d7732d), [`304e18d`](https://github.com/hollware/hollware/commit/304e18d68482c88db6987e2453bcfa0b75467595), [`ead05f6`](https://github.com/hollware/hollware/commit/ead05f60b7240ede34e78a9f2694a238ac8932a6), [`5e24d98`](https://github.com/hollware/hollware/commit/5e24d987c38466a315bcb3b94c3dfa23de90e71f)]:
  - @hollware/core@0.11.0

## 0.10.0

### Patch Changes

- Updated dependencies [[`eb4df6d`](https://github.com/hollware/hollware/commit/eb4df6dd3a8eafc7b04266478a2f0950adea0bbc), [`6a8e7b5`](https://github.com/hollware/hollware/commit/6a8e7b57f894722d808f1708b353884ad2f0a6d7), [`ad56b86`](https://github.com/hollware/hollware/commit/ad56b8656041396926ab9b1de602cf15519a5f38), [`75341bf`](https://github.com/hollware/hollware/commit/75341bf1134084e2ac8b316a661ee46fe863b1ca)]:
  - @hollware/core@0.10.0

## 0.9.1

### Patch Changes

- Updated dependencies []:
  - @hollware/core@0.9.1

## 0.9.0

### Patch Changes

- Updated dependencies []:
  - @hollware/core@0.9.0

## 0.8.0

### Patch Changes

- Updated dependencies [[`501174a`](https://github.com/hollware/hollware/commit/501174a4b9cd7e0a5191fa587c09e39f71ff3bd7), [`eaa743d`](https://github.com/hollware/hollware/commit/eaa743d4f6a6cb7ec5977f73379e6f414f43403f), [`f2f2c3d`](https://github.com/hollware/hollware/commit/f2f2c3d6ac6123d26bc1bc0d2b668b61d42afd9d), [`d1ea96e`](https://github.com/hollware/hollware/commit/d1ea96e61df8a7b58e0a9b5e76b85abdddc78a7a), [`3f3cb16`](https://github.com/hollware/hollware/commit/3f3cb16b9779defecc14c95b6607989a3dd22367), [`286149b`](https://github.com/hollware/hollware/commit/286149b7106adb84b5ee02b0433dc780b50be6e3)]:
  - @hollware/core@0.8.0

## 0.7.0

### Patch Changes

- Updated dependencies [[`e43c814`](https://github.com/hollware/hollware/commit/e43c81420272ed1a0835ec681df11ac4cc259539)]:
  - @hollware/core@0.7.0

## 0.6.0

### Patch Changes

- Updated dependencies [[`30339e0`](https://github.com/hollware/hollware/commit/30339e000c290ddbceab88161be35ef071ccbe0e), [`059ecdf`](https://github.com/hollware/hollware/commit/059ecdffdd9d4394918dd594cf855898bf34b6d1)]:
  - @hollware/core@0.6.0

## 0.5.0

### Minor Changes

- [`0712311`](https://github.com/hollware/hollware/commit/071231163dbf2bb7f5e3368466c5ed0ea5a3c20c) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Full-text search (ADR-029). The operation `search` finds the published entries that hold every word of a query, in their title, tags and text, best first, with a snippet that marks the match; it is a tool over MCP, `GET /v1/search` in the read API, and `search` over RPC and in `@hollware/client`. Migration `0008_search.sql` adds the FTS5 index, kept by triggers in the step that publishes or unpublishes, and indexes what is published already. "migracion" finds "migración".

- [`310b3ab`](https://github.com/hollware/hollware/commit/310b3abbadfe303be1c90e4c5009ef99bc08c8e1) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Semantic and hybrid search (ADR-030). `search` takes a `mode`: `fulltext`, `semantic` (by meaning, in any language) or `hybrid`, the default, which merges both; the answer says which mode ran, and a Worker without semantic search answers full text. `get_entry` takes `related: true` and answers the published entries closest to the entry by meaning, in its collection and locale. Over RPC and `@hollware/client` they are the options `mode` and `related`; over the read API, `GET /v1/search?mode=` and `GET /v1/{collection}/{locale}/{slug}?related=true`.

### Patch Changes

- Updated dependencies [[`02b2fe2`](https://github.com/hollware/hollware/commit/02b2fe2afc509bb3fb6a0f0110d1002b50953e26), [`0712311`](https://github.com/hollware/hollware/commit/071231163dbf2bb7f5e3368466c5ed0ea5a3c20c), [`310b3ab`](https://github.com/hollware/hollware/commit/310b3abbadfe303be1c90e4c5009ef99bc08c8e1), [`b84107c`](https://github.com/hollware/hollware/commit/b84107c9d0dd0d60d9521c7314a030cf4ab0cc67)]:
  - @hollware/core@0.5.0

## 0.4.0

### Patch Changes

- Updated dependencies [[`43333d3`](https://github.com/hollware/hollware/commit/43333d309843e464c47b20412d2d1d05738c835a), [`a7b5f26`](https://github.com/hollware/hollware/commit/a7b5f261d08bf8b58e3dc98ee0a7148de71d394b)]:
  - @hollware/core@0.4.0

## 0.3.0

### Patch Changes

- Updated dependencies [[`bf0d98c`](https://github.com/hollware/hollware/commit/bf0d98cf151ddb7ae4167ffa43e92cdd2a1709ae), [`2580f76`](https://github.com/hollware/hollware/commit/2580f7658f82a534624b7343b1f1d55e121f6b19), [`30479f5`](https://github.com/hollware/hollware/commit/30479f5402b29b934ce5bc06c8f3d2af3cf1bfdf), [`777ce1d`](https://github.com/hollware/hollware/commit/777ce1dee559ffa13ad576ab2f60d485097f104b)]:
  - @hollware/core@0.3.0

## 0.2.0

### Minor Changes

- [`ac2937b`](https://github.com/hollware/hollware/commit/ac2937bafc0cf5b6f1020af96d8873e3c32d9a00) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The HTTP read API at `/v1`: the four read methods of the RPC binding, over published content, for a personal token with `content:read`, with ETags (304) and an OpenAPI 3.1 document at `/v1/openapi.json`. `@hollware/client` reads a Hollware over a service binding or over HTTP with one interface, and re-exports `verifyWebhook`.

### Patch Changes

- Updated dependencies [[`705aabf`](https://github.com/hollware/hollware/commit/705aabf95c83ef7ddb2b2c0b2b633a25f03dabe4), [`24faa62`](https://github.com/hollware/hollware/commit/24faa62acd99f961885adb76fe05813df1d9adcb), [`58b2bb1`](https://github.com/hollware/hollware/commit/58b2bb135ab37f295c4043331f914ba2d3bd78f8)]:
  - @hollware/core@0.2.0

## 0.1.0

No changes in this release.

## 0.0.2

### Patch Changes

- [`d834e1e`](https://github.com/hollware/hollware/commit/d834e1e6cff6d04795842f0d847af64067f104af) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Releases now ship from the `release` branch and are published directly from CI with provenance, after the maintainer approves the `npm` environment (ADR-015). The packages themselves are unchanged.

## 0.0.1

### Patch Changes

- [`622b862`](https://github.com/hollware/hollware/commit/622b8621227246aec6425471de2b257516cea3e0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - First release: the package skeletons. Nothing is usable yet; this release proves the publishing pipeline end to end.
