# @hollware/vue

## 3.0.4

### Patch Changes

- Updated dependencies []:
  - @hollware/client@3.0.4

## 3.0.3

### Patch Changes

- Updated dependencies []:
  - @hollware/client@3.0.3

## 3.0.2

### Patch Changes

- Updated dependencies []:
  - @hollware/client@3.0.2

## 3.0.1

Upgrading from 2.5.1, the last published release: 3.0.1 also ships everything in the 3.0.0 section of this package's CHANGELOG.md, a major version that was never published on its own. Move every package of Hollware together, and follow https://hollware.com/docs/upgrade/ for a project configured by `wrangler.jsonc`.

### Patch Changes

- Updated dependencies:
  - @hollware/client@3.0.1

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

- Updated dependencies [[`e7aebdf`](https://github.com/hollware/hollware/commit/e7aebdf32e1f5a4732a08c1e7a635bb0674ce715)]:
  - @hollware/client@3.0.0

## 2.5.1

Upgrading from 2.4.1, the last published release: 2.5.1 also ships everything in the 2.5.0 section of this package's CHANGELOG.md, which was never published on its own (signing out everywhere from the admin, bounded tokens, and the `hollware/vite` plugin).

### Patch Changes

- Updated dependencies: `@hollware/client@2.5.1`

## 2.5.0

Not published to npm; its changes ship in 2.5.1.

### Patch Changes

- Updated dependencies []:
  - @hollware/client@2.5.0

## 2.4.1

### Patch Changes

- Updated dependencies []:
  - @hollware/client@2.4.1

## 2.4.0

### Patch Changes

- Updated dependencies []:
  - @hollware/client@2.4.0

## 2.3.1

### Patch Changes

- Updated dependencies []:
  - @hollware/client@2.3.1

## 2.3.0

### Patch Changes

- Updated dependencies []:
  - @hollware/client@2.3.0

## 2.2.2

### Patch Changes

- Updated dependencies []:
  - @hollware/client@2.2.2

## 2.2.1

### Patch Changes

- Updated dependencies []:
  - @hollware/client@2.2.1

## 2.2.0

### Minor Changes

- [#250](https://github.com/hollware/hollware/pull/250) [`0a5d3be`](https://github.com/hollware/hollware/commit/0a5d3be6753acd7860887c66f262c9b98a0005e0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Render each block of an entry read with `blocks` with `data-hw-block`, the id Hollware keeps for it: `withBlockIds` in `@hollware/client` marks the node of each block in the document; `<HollwareContent>` and `<HollwareLayout>` of `@hollware/vue`, `@hollware/nuxt` and `@hollware/react` take `blocks`, `useHollwareEntry` and `useHollwarePage` of `@hollware/nuxt` take `blocks` and answer them, and the loaders of `@hollware/astro` take `blocks`, which `HollwareContent.astro` renders. Without blocks nothing changes.

- [#244](https://github.com/hollware/hollware/pull/244) [`1d50dd6`](https://github.com/hollware/hollware/commit/1d50dd6d4e2b6d4dd9f054e1be041a591e5371d4) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Render the layout of an entry read with `layout`: `layoutTree`, `layoutAttributes` and `layoutTag` in `@hollware/client` nest its nodes and give each its `data-hw` and `data-hw-*` attributes for the site's CSS; `<HollwareLayout>` in `@hollware/vue`, `@hollware/nuxt` and `@hollware/react` renders it, each slot as its part of the entry's document or as the site fills it, and `layoutHtml` in `@hollware/astro` gives it as escaped HTML. `getEntry` takes `layout` and answers it.

- [#237](https://github.com/hollware/hollware/pull/237) [`c17752c`](https://github.com/hollware/hollware/commit/c17752c35b01b4528a18b1019da69a63bccf50e0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The readers fall back to the locales of `localeFallbacks`. `getEntry` and `getPage` of `@hollware/client` answer `fallbackFor`, the locale asked for, when the entry is of a locale it falls back to; a listing and a navigation that fall back answer `locales`, the one asked for first. `@hollware/nuxt`, `@hollware/astro` and `@hollware/vue` take `fallback: false` to read a locale alone, and Nuxt tags a page with the lists of every locale it read, so publishing in the locale asked for purges the page that fell back.

- [#235](https://github.com/hollware/hollware/pull/235) [`2eafa69`](https://github.com/hollware/hollware/commit/2eafa69a43df0ad582ec0131d87e142c94be86be) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A site reads a menu. `HollwareReader.getMenu(site, name, { locale, contentVersion })` reads it over a binding or over HTTP from `/v1/site/menus/<name>`, in a preview too, and `createHollware(...).getMenu(name, options)` answers the `SiteMenu`, or `undefined` for a menu the site lacks. `@hollware/nuxt` serves it at `/_hollware/menu/:name` and through `useHollwareMenu(name, options)`, which tags the page with the tags of the menu; `@hollware/astro` reads it with `hollwareMenu(options, name, changeset)`, in the preview of a ChangeSet too; `@hollware/vue` has `useHollwareMenu`; each package exports `SiteMenu`, `SiteMenuItem` and `SiteMenuEntry`, and `@hollware/react` and `@hollware/vue` `MenuOptions`.

### Patch Changes

- [#250](https://github.com/hollware/hollware/pull/250) [`0a5d3be`](https://github.com/hollware/hollware/commit/0a5d3be6753acd7860887c66f262c9b98a0005e0) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `<HollwareContent>` and `<HollwareLayout>` of `@hollware/vue`, `@hollware/nuxt` and `@hollware/react` render the ids of blocks only with `blockIds` (`block-ids` in a template), and without it render as they do without blocks. With it, `blockIdMarker` of `@hollware/client` gives Comark a `transformNode` that adds `data-hw-block` to the props of each block, found by the node its path leads to: a plain tag renders it, a component gets it as an attribute or prop, and nothing else changes, neither the component Comark resolves, its state across updates, its slots, nor what the bindings inside a block read, but for `data-hw-block` in the props of a block with attributes of its own.
- Updated dependencies [[`0a5d3be`](https://github.com/hollware/hollware/commit/0a5d3be6753acd7860887c66f262c9b98a0005e0), [`0a5d3be`](https://github.com/hollware/hollware/commit/0a5d3be6753acd7860887c66f262c9b98a0005e0), [`1d50dd6`](https://github.com/hollware/hollware/commit/1d50dd6d4e2b6d4dd9f054e1be041a591e5371d4), [`c17752c`](https://github.com/hollware/hollware/commit/c17752c35b01b4528a18b1019da69a63bccf50e0), [`c17752c`](https://github.com/hollware/hollware/commit/c17752c35b01b4528a18b1019da69a63bccf50e0), [`c17752c`](https://github.com/hollware/hollware/commit/c17752c35b01b4528a18b1019da69a63bccf50e0), [`2eafa69`](https://github.com/hollware/hollware/commit/2eafa69a43df0ad582ec0131d87e142c94be86be), [`6af230a`](https://github.com/hollware/hollware/commit/6af230a8c13d1ed5809a7b8a3069ffe1ebcf06b1)]:
  - @hollware/client@2.2.0

## 2.1.0

### Minor Changes

- [#222](https://github.com/hollware/hollware/pull/222) [`f58d9c4`](https://github.com/hollware/hollware/commit/f58d9c4f541c81815ebc32268c55f5668214d3b6) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Content versions in the client and the adapters. `createHollware` and the reader take `contentVersion` on `getEntry`, `listEntries`, `search`, `getNavigation`, `getTranslations` and `redirectFor`, over a service binding and over HTTP (`?contentVersion=`). An entry answers its `contentVersion`, and `getEntry` its `alternates`, the same page in the other public versions, and its `indexing`. `getPage` reads the entry in the version its path names, answers a temporary redirect with `permanent: false`, and a missing page with its `contentVersion` and `alternates`. `getContentVersions(collection)` lists the public versions of a collection and their aliases, from `describeSite`, for a version selector and an old-version banner. `@hollware/nuxt` passes `contentVersion` through its composables and routes, gives a page `alternates` and `indexing`, carries `contentVersion` and `alternates` in the data of a page's 404, and ends the list and group cache tags of a versioned collection with the version served; `useHollwareTranslations` takes its options before `{ lazy, server }`. `@hollware/astro` loaders take `contentVersion` and put `alternates` and `indexing` in `rendered.metadata`. `@hollware/vue` adds `useHollwareContentVersions`, and `@hollware/react` and `@hollware/vue` re-export `ContentVersions` and `ContentVersionAlternate`.

### Patch Changes

- Updated dependencies [[`f58d9c4`](https://github.com/hollware/hollware/commit/f58d9c4f541c81815ebc32268c55f5668214d3b6)]:
  - @hollware/client@2.1.0

## 2.0.0

### Major Changes

- [#212](https://github.com/hollware/hollware/pull/212) [`3f44566`](https://github.com/hollware/hollware/commit/3f44566be1108ef50a417576670e4b6c240a6b0f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Hollware 2.0. Every site keeps its content in its SiteStore alone, so `hollware move-site` is gone: a deployment moves its sites with 1.15.x first. A preview opens with the ticket of a link for a session, over the binding or HTTP: the preview token of one entry, its cookie helpers in `@hollware/client`, `@hollware/react` and `@hollware/vue`, and `makePreviewToken`, `verifyPreviewToken` and `PreviewCheck` of `@hollware/core` are gone, and so is the `preview` option of `getEntry` and `resolvePath` over RPC. The options of `getEntry` are `EntryOptions` (`fields`, `sections`, `outline`), those of `listEntries` are `ListOptions` (`where`, `orderBy`), and those of `HollwareOps.ops` are `OpsOptions` (`run`, `parent`, `onBehalfOf`).

### Minor Changes

- [#170](https://github.com/hollware/hollware/pull/170) [`a6e0d4a`](https://github.com/hollware/hollware/commit/a6e0d4a1bc0aebf077127f58e259d7832a29ac01) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A site previews a ChangeSet. `changesetPreviewResponse(request, { site, preview })` answers the link that `preview_changeset` makes: a page whose form posts it back, then a `303` that keeps the session in the cookie `__Host-hollware-changeset`. With `preview: () => hollwarePreviewBinding(env.HOLLWARE_PREVIEW)`, `hollware.forRequest(request)` reads the candidate for that visitor, and its pages are `private, no-store`.

- [#174](https://github.com/hollware/hollware/pull/174) [`a0a397e`](https://github.com/hollware/hollware/commit/a0a397e20aeb81329c6c3db7c07ff09e6b58890f) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The preview token of one entry (`hw_prv_…`) is gone, with its `hollware_preview` cookie: every preview, of a ChangeSet or of the draft of an entry, opens with the ticket of a link for a session. `getEntry` and `resolvePath` take no `preview` option over the binding, the read API takes no `?preview=` and no `hollware-preview` header, `makePreviewToken` and `verifyPreviewToken` leave `@hollware/core`, and `previewRedirect`, `previewCookieClear`, `exchangePreviewLink`, `previewTokenFromCookie`, `embeddedPreviewToken` and `PREVIEW_COOKIE` leave `@hollware/client`, `@hollware/react` and `@hollware/vue`. A page reads a preview with `createHollware({ preview }).forRequest(request)`; `getEntry` takes no `request` and no `preview`. Astro's `hollwarePreview` needs its `{ site, preview }`, and `Astro.locals.hollwarePreview` and the `preview` filter of `getLiveEntry` are gone.

- [#206](https://github.com/hollware/hollware/pull/206) [`c666335`](https://github.com/hollware/hollware/commit/c666335cc6bab0e02142001b9d8be6f02675b2dd) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `useHollwareEntry` takes `{ sections, fields }`: with the ids of sections, the document holds those sections alone, and `<HollwareContent>` renders them. `useHollwareOutline` gives the id, heading and level of each section of an entry, for a table of contents, and `useHollwarePage` takes the options of `getEntry`. `PageSection` is exported.

### Patch Changes

- Updated dependencies [[`a6e0d4a`](https://github.com/hollware/hollware/commit/a6e0d4a1bc0aebf077127f58e259d7832a29ac01), [`248ce5d`](https://github.com/hollware/hollware/commit/248ce5d70a7605df5c6bcf903aa03593e0fff5ce), [`5ce53d8`](https://github.com/hollware/hollware/commit/5ce53d861f6e12aeb55b6b0de657921e473a1858), [`3f44566`](https://github.com/hollware/hollware/commit/3f44566be1108ef50a417576670e4b6c240a6b0f), [`b0c4244`](https://github.com/hollware/hollware/commit/b0c42447a7027f9a301ecf8e124a6ffd82d41f9f), [`3f44566`](https://github.com/hollware/hollware/commit/3f44566be1108ef50a417576670e4b6c240a6b0f), [`351ba6c`](https://github.com/hollware/hollware/commit/351ba6cd22b326b8a7d4e72d1b275455993c69b9), [`a0a397e`](https://github.com/hollware/hollware/commit/a0a397e20aeb81329c6c3db7c07ff09e6b58890f), [`3e8ad79`](https://github.com/hollware/hollware/commit/3e8ad79f55e6c085d7f426c26af9b6bc212b191b)]:
  - @hollware/client@2.0.0

## 1.15.0

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.15.0

## 1.14.0

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.14.0

## 1.13.4

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.13.4

## 1.13.3

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.13.3

## 1.13.2

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.13.2

## 1.13.1

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.13.1

## 1.13.0

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.13.0

## 1.12.0

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.12.0

## 1.11.0

### Minor Changes

- [#122](https://github.com/hollware/hollware/pull/122) [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Reads give each entry its public `path`: `getEntry`, `listEntries`, `getTranslations`, `search` and the references of an entry, over RPC, HTTP and MCP, by the route of its collection in its locale, or `null` without one. A site builds its sitemap and hreflang links without repeating its routes.

- [#122](https://github.com/hollware/hollware/pull/122) [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A preview of a page that reads several entries shows the draft of the previewed one and the published version of the others, instead of no entry. A link with `hollware-embed=1`, which `POST /v1/admin/preview` gives as `embedUrl`, renders the page in place for the admin's live preview: the token reaches that request alone, with no cookie, `no-store`, `Referrer-Policy: no-referrer` and, in `@hollware/nuxt` with `hollware.url`, `frame-ancestors` of Hollware. The admin page lets the origins of the sites be framed.

  The headers of an embedded preview hold for every answer of the site, its error pages included: Nitro answers an error with `X-Frame-Options: DENY` after every hook, which left the live preview blank, and now a missing page or a refused token shows in the pane as the site answers it, framed by Hollware alone and never cached.

  The live preview follows the writing without a reload. `POST /v1/admin/preview/document` answers what an unsaved Markdown makes, as the site reads it (images resolved), and saves nothing. In the admin's frame, `@hollware/nuxt` says it is ready (`PREVIEW_READY_MESSAGE`) and takes an entry from its parent window (`PREVIEW_ENTRY_MESSAGE`) in place of the one the page read with the same id; it also keeps the page's scroll when the pane reloads it. A site without this reloads after each save.

### Patch Changes

- [#122](https://github.com/hollware/hollware/pull/122) [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Comark 0.9.2 parses the Markdown. Braces in the middle of prose, `Use {x} here`, stay in the text instead of being taken as attributes and reported as left out; braces that end an element are still attributes, and still reported. Formatting writes such braces escaped, `\{x}`, which reads the same. Linkify is registered as Comark's own plugin, with fuzzy links off as before. Every stored revision names Comark 0.8.1, so the reparse rebuilds them with 0.9.2; the documents of the shared fixtures are the same.
- Updated dependencies [[`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187), [`6fdadca`](https://github.com/hollware/hollware/commit/6fdadcaa0951a7829b298cb5996a5d37a0221187)]:
  - @hollware/client@1.11.0

## 1.10.1

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.10.1

## 1.10.0

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.10.0

## 1.9.0

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.9.0

## 1.8.0

### Minor Changes

- [#113](https://github.com/hollware/hollware/pull/113) [`6bc1ba3`](https://github.com/hollware/hollware/commit/6bc1ba39cfdd554a36414cb842b1097d51b50625) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Reading nested entries. `HollwareReader` has `resolvePath`, over a binding and HTTP, and `createHollware` has `getPage(path, options)`: the entry a path of the site names with its `ancestors`, `redirect` with the path it has now for an older one, or `not_found`. Summaries carry `parent` and `slugPath`, and `trailOf` and `flattenNavigation` read the tree of `getNavigation` for breadcrumbs and previous and next. `@hollware/nuxt` serves `/_hollware/page` for `useHollwarePage(path)`; `@hollware/vue` has `useHollwarePage`; `@hollware/astro` gives a nested entry the path of its slugs as id, for a `[...path]` route, and its ancestors in `rendered.metadata`; `@hollware/react` has `<HollwareTree>` and `<HollwareBreadcrumbs>`, unstyled, with the link component of a router.

### Patch Changes

- Updated dependencies [[`6bc1ba3`](https://github.com/hollware/hollware/commit/6bc1ba39cfdd554a36414cb842b1097d51b50625)]:
  - @hollware/client@1.8.0

## 1.7.0

### Patch Changes

- Updated dependencies [[`b8c2841`](https://github.com/hollware/hollware/commit/b8c28412a15dfb660334a26c6c0170800da44c16)]:
  - @hollware/client@1.7.0

## 1.6.0

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.6.0

## 1.5.1

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.5.1

## 1.5.0

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.5.0

## 1.4.0

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.4.0

## 1.3.0

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.3.0

## 1.2.0

### Patch Changes

- Updated dependencies [[`0cfa409`](https://github.com/hollware/hollware/commit/0cfa409f4f2c3f21326f281241e7d7889f018e89)]:
  - @hollware/client@1.2.0

## 1.1.0

### Minor Changes

- [#85](https://github.com/hollware/hollware/pull/85) [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A collection may declare `navigation: { groupBy, groups, orderBy }`: a string or enum field that groups its entries, the groups in order (an enum's own order when none are given), and a number field that orders each group before the title. `getNavigation(site, collection, { locale })` answers the published entries of a locale arranged that way, with their title, description, path and order, over RPC, `GET /v1/:collection/navigation` and the client (`HollwareReader.getNavigation`, `createHollware().getNavigation`). A collection without one is a single group by title; more than 1,000 published entries in the locale are refused. The `docs` preset groups by `section` and orders by `order`. `@hollware/nuxt` adds `useHollwareNavigation` and `/_hollware/navigation/:collection`, `@hollware/vue` `useHollwareNavigation`, and `@hollware/astro` `hollwareNavigation`.

### Patch Changes

- Updated dependencies [[`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400), [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400), [`5934bf8`](https://github.com/hollware/hollware/commit/5934bf84b1202d8b558c185e71e41312dabcc400)]:
  - @hollware/client@1.1.0

## 1.0.0

### Minor Changes

- [`e4b8296`](https://github.com/hollware/hollware/commit/e4b8296ac4f525f5ee969f2bcd1cb466b06be3e4) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `createHollware` (and so `@hollware/react` and `@hollware/vue`) reads `search` and `describeSite` too, as the binding and the read API already did: a site's search page needs no reader of its own.

- [`88965e8`](https://github.com/hollware/hollware/commit/88965e8b3431656e939056cc8cfb7ec0b4206072) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Components to render entries in every framework:

  - `<HollwareImage>` in React, Vue and Nuxt renders the image a frontmatter field holds (a cover) with its alt, its size and the `srcset` of its copies; `imageOf(entry, field)` of `@hollware/client` gives the same attributes for any other renderer. The `images` of a summary carry the alt of each image.
  - `@hollware/astro` exports `HollwareContent.astro`, which renders an entry from its document with the site's own Astro components (`components={{ callout: Callout }}`), through the same rules as the HTML Hollware makes, and `HollwareImage.astro`. Its loaders keep the document and the images of each entry for them.
  - `safeDocument` of `@hollware/core` copies a document through the rules of `renderHtml`, for a renderer of a site's own.

- [`5e4bee1`](https://github.com/hollware/hollware/commit/5e4bee1adf9d2e119b90ca4ae3c5e07d8055c260) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Responsive images: when an image is uploaded, Hollware also makes its narrower copies, the `media.widths` of the site (640 and 1280 pixels by default, `[]` for none), served at `<url>/<width>`. `upload_asset`, `get_asset` and `list_assets` answer `widths` and `srcset`; the HTML of `get_entry`, and the document a site reads, give each image its `srcset`, `sizes`, `width` and `height`; and a summary read by a site (`get_entry`, `list_entries`, `createHollware()`) carries `images`, the size and `srcset` of each image its frontmatter names, by URL, to lay out a cover. The admin sets the format, quality, widest width and copies in Site, and shows the copies of each image. Images uploaded before keep none.

### Patch Changes

- [#55](https://github.com/hollware/hollware/pull/55) [`77b98b8`](https://github.com/hollware/hollware/commit/77b98b8e91e34b6b11c70adb16ed5fe35efda837) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Comark 0.8.1, with its fixes for URLs, markup and nested props. The documents of the shared fixtures come out the same, byte for byte, as with 0.7.0, and the cron reparses the revisions that 0.7.0 parsed. Two things change. A code block renders its language as `data-language` on the `<pre>`. And as Comark keeps 49 levels of nesting and drops the text below them, a document that nests elements more than 49 levels deep is refused with its fix, where 100 was the limit, so no word is lost quietly.

- [#24](https://github.com/hollware/hollware/pull/24) [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The packages carry no comments but the TSDoc of their public API, and the help of the CLI and the descriptions of the MCP tools no longer cite decision records the repository does not have. The starter's `AGENTS.md` now says what each setting of its `wrangler.jsonc` is for.
- Updated dependencies [[`e4b8296`](https://github.com/hollware/hollware/commit/e4b8296ac4f525f5ee969f2bcd1cb466b06be3e4), [`88965e8`](https://github.com/hollware/hollware/commit/88965e8b3431656e939056cc8cfb7ec0b4206072), [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a), [`0150c9f`](https://github.com/hollware/hollware/commit/0150c9f4d1be3be699d6987946acd3bc5041e619), [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a), [`ea570be`](https://github.com/hollware/hollware/commit/ea570be69416f9a9b87d6d3a449975a42a58ab48), [`42df9fb`](https://github.com/hollware/hollware/commit/42df9fb82477bec5b80385bd1b853f68d89092db), [`1310c51`](https://github.com/hollware/hollware/commit/1310c515a6ee07656aac57f3d5cd0fa0e824dd83), [`cebe6bb`](https://github.com/hollware/hollware/commit/cebe6bb99e776214d595f6223744b3fa670dd8ea), [`5e4bee1`](https://github.com/hollware/hollware/commit/5e4bee1adf9d2e119b90ca4ae3c5e07d8055c260), [`102ea18`](https://github.com/hollware/hollware/commit/102ea18cbc076fbc47f1128b0f71e98e4dd071d8), [`865c6c7`](https://github.com/hollware/hollware/commit/865c6c75ebd68f3c30993a0f9f346c9188f7843f), [`51fc47c`](https://github.com/hollware/hollware/commit/51fc47c170d39ce69350c800d287309ba3ebb92e)]:
  - @hollware/client@1.0.0

## 1.0.0-rc.11

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.0.0-rc.11

## 1.0.0-rc.10

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.0.0-rc.10

## 1.0.0-rc.9

### Patch Changes

- [#55](https://github.com/hollware/hollware/pull/55) [`77b98b8`](https://github.com/hollware/hollware/commit/77b98b8e91e34b6b11c70adb16ed5fe35efda837) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Comark 0.8.1, with its fixes for URLs, markup and nested props. The documents of the shared fixtures come out the same, byte for byte, as with 0.7.0, and the cron reparses the revisions that 0.7.0 parsed. Two things change. A code block renders its language as `data-language` on the `<pre>`. And as Comark keeps 49 levels of nesting and drops the text below them, a document that nests elements more than 49 levels deep is refused with its fix, where 100 was the limit, so no word is lost quietly.

- [#24](https://github.com/hollware/hollware/pull/24) [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a) Thanks [@sergioazoc](https://github.com/sergioazoc)! - The packages carry no comments but the TSDoc of their public API, and the help of the CLI and the descriptions of the MCP tools no longer cite decision records the repository does not have. The starter's `AGENTS.md` now says what each setting of its `wrangler.jsonc` is for.
- Updated dependencies [[`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a), [`73110f5`](https://github.com/hollware/hollware/commit/73110f5317dd9da454ad45a84baccedd1403767a), [`42df9fb`](https://github.com/hollware/hollware/commit/42df9fb82477bec5b80385bd1b853f68d89092db)]:
  - @hollware/client@1.0.0-rc.9

## 1.0.0-rc.8

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.0.0-rc.8

## 1.0.0-rc.7

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.0.0-rc.7

## 1.0.0-rc.6

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.0.0-rc.6

## 1.0.0-rc.5

### Minor Changes

- [`88965e8`](https://github.com/hollware/hollware/commit/88965e8b3431656e939056cc8cfb7ec0b4206072) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Components to render entries in every framework:

  - `<HollwareImage>` in React, Vue and Nuxt renders the image a frontmatter field holds (a cover) with its alt, its size and the `srcset` of its copies; `imageOf(entry, field)` of `@hollware/client` gives the same attributes for any other renderer. The `images` of a summary carry the alt of each image.
  - `@hollware/astro` exports `HollwareContent.astro`, which renders an entry from its document with the site's own Astro components (`components={{ callout: Callout }}`), through the same rules as the HTML Hollware makes, and `HollwareImage.astro`. Its loaders keep the document and the images of each entry for them.
  - `safeDocument` of `@hollware/core` copies a document through the rules of `renderHtml`, for a renderer of a site's own.

### Patch Changes

- Updated dependencies [[`88965e8`](https://github.com/hollware/hollware/commit/88965e8b3431656e939056cc8cfb7ec0b4206072)]:
  - @hollware/client@1.0.0-rc.5

## 1.0.0-rc.4

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.0.0-rc.4

## 1.0.0-rc.3

### Minor Changes

- [`e4b8296`](https://github.com/hollware/hollware/commit/e4b8296ac4f525f5ee969f2bcd1cb466b06be3e4) Thanks [@sergioazoc](https://github.com/sergioazoc)! - `createHollware` (and so `@hollware/react` and `@hollware/vue`) reads `search` and `describeSite` too, as the binding and the read API already did: a site's search page needs no reader of its own.

- [`5e4bee1`](https://github.com/hollware/hollware/commit/5e4bee1adf9d2e119b90ca4ae3c5e07d8055c260) Thanks [@sergioazoc](https://github.com/sergioazoc)! - Responsive images: when an image is uploaded, Hollware also makes its narrower copies, the `media.widths` of the site (640 and 1280 pixels by default, `[]` for none), served at `<url>/<width>`. `upload_asset`, `get_asset` and `list_assets` answer `widths` and `srcset`; the HTML of `get_entry`, and the document a site reads, give each image its `srcset`, `sizes`, `width` and `height`; and a summary read by a site (`get_entry`, `list_entries`, `createHollware()`) carries `images`, the size and `srcset` of each image its frontmatter names, by URL, to lay out a cover. The admin sets the format, quality, widest width and copies in Site, and shows the copies of each image. Images uploaded before keep none.

### Patch Changes

- Updated dependencies [[`e4b8296`](https://github.com/hollware/hollware/commit/e4b8296ac4f525f5ee969f2bcd1cb466b06be3e4), [`0150c9f`](https://github.com/hollware/hollware/commit/0150c9f4d1be3be699d6987946acd3bc5041e619), [`ea570be`](https://github.com/hollware/hollware/commit/ea570be69416f9a9b87d6d3a449975a42a58ab48), [`1310c51`](https://github.com/hollware/hollware/commit/1310c515a6ee07656aac57f3d5cd0fa0e824dd83), [`cebe6bb`](https://github.com/hollware/hollware/commit/cebe6bb99e776214d595f6223744b3fa670dd8ea), [`5e4bee1`](https://github.com/hollware/hollware/commit/5e4bee1adf9d2e119b90ca4ae3c5e07d8055c260), [`102ea18`](https://github.com/hollware/hollware/commit/102ea18cbc076fbc47f1128b0f71e98e4dd071d8), [`865c6c7`](https://github.com/hollware/hollware/commit/865c6c75ebd68f3c30993a0f9f346c9188f7843f)]:
  - @hollware/client@1.0.0-rc.3

## 1.0.0-rc.2

### Patch Changes

- Updated dependencies [[`51fc47c`](https://github.com/hollware/hollware/commit/51fc47c170d39ce69350c800d287309ba3ebb92e)]:
  - @hollware/client@1.0.0-rc.2

## 1.0.0-rc.1

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.0.0-rc.1

## 1.0.0-rc.0

### Patch Changes

- Updated dependencies []:
  - @hollware/client@1.0.0-rc.0

## 0.11.0

### Minor Changes

- [`302cbf6`](https://github.com/hollware/hollware/commit/302cbf6e70012513b6debb63fc3b818f97136ee9) Thanks [@sergioazoc](https://github.com/sergioazoc)! - A new package: Hollware for any Vue 3 app that is not Nuxt. `<HollwareContent>` renders an entry's Comark document with your own Vue components, on the server and in the browser; `useHollwareEntry` and `useHollwareEntries` read published content from a browser-only app (a Vite SPA) over HTTP with a read token, through `createHollwarePlugin`. `@hollware/client` now holds the server helpers that `@hollware/react` had, `createHollware`, `previewRedirect`, `previewHeaders`, `previewCookieClear` and `isPreviewRequest`, so React and Vue share them; `@hollware/react` still exports every one.

### Patch Changes

- Updated dependencies [[`304e18d`](https://github.com/hollware/hollware/commit/304e18d68482c88db6987e2453bcfa0b75467595), [`5e24d98`](https://github.com/hollware/hollware/commit/5e24d987c38466a315bcb3b94c3dfa23de90e71f), [`302cbf6`](https://github.com/hollware/hollware/commit/302cbf6e70012513b6debb63fc3b818f97136ee9)]:
  - @hollware/client@0.11.0
