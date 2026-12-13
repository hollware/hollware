# @hollware/astro

The Astro content loaders of Hollware. Boundary rules for this package:

- Reads only: it reaches Hollware through `@hollware/client` (`HollwareReader`), never MCP, and
  what it reads is published content.
- It ships no component, route or browser code, so a token never reaches the browser: the loaders
  run on the server (the build, or a request) and the site hands the page only what it renders.
- An entry's id is its slug in the locale it was given, its data the frontmatter, and its
  rendered HTML that Hollware made: the loaders never render Markdown themselves.
- It imports Astro as types only, and nothing of Cloudflare: a live loader gets its service
  binding through a function the site writes (`() => env.HOLLWARE`).
- Drafts are left out, but in a preview: a live loader's `loadEntry` and `loadCollection` take
  `changeset`, the preview of `Astro.locals.hollwareChangeset`, and read through the preview
  binding. `hollwarePreview()` (`src/preview.ts`) opens the link `?hollware-preview=hw_pvt_…` with
  `changesetPreviewResponse` of `@hollware/client`, puts the session on `Astro.locals`, and answers
  every request in a preview `private, no-store`; `refusePreview` ends a session Hollware refuses.
  An entry read in a preview carries no `cacheHint`. The build-time `hollwareLoader` has no
  preview: it is static, and holds published content only.
- `examples/astro-blog` is its proof: `apps/playground/test/harness/astro-site.test.ts` builds it
  and reads the playground over the service binding.
- A site that reads only Hollware sets `session: false` and `imageService: 'passthrough'`
  (`examples/astro-blog/astro.config.ts`): otherwise `@astrojs/cloudflare` binds a KV namespace and Images.
- A part of an entry is read, never cut here: a live entry's `sections` and `hollwareOutline` ask
  Hollware, and the HTML and document that come hold those sections alone.
