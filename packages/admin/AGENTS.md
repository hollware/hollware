# @hollware/admin

The review and approval UI. Boundary rules for this package:

- It is a prebuilt single-page app: the package ships built assets and nobody compiles it
  in their own project.
- It never enters the Worker bundle: Worker code never imports it.
- Never read `process.env`: configuration arrives as arguments.
- Its look is the theme it shares with the site (`app/app.css`): amber is the secondary color, one amber action per
  page; a button with no color of its own is the warm white of the primary.
- The editor is visual, Linear-like, and writes Markdown only through `stringifyBody`, the writer the
  server stores every write with: opening and saving an entry changes no byte, and a file it cannot
  keep byte for byte opens as Markdown (`tests/editor.test.ts`). Nothing it does not know is
  dropped: it stays a Markdown block.
- tiptap stays on 3.35.0 and `prosemirror-view` on 1.42.6: with `prosemirror-view` 1.43 and 1.44,
  which tiptap 3.35.1 needs, what the owner types after End lands before the paragraph, and
  `vp run e2e:admin` fails. Move them together when a newer release passes that test.
- An entry's page holds one amber action, Publish; every other action of the entry is in its `⋯` menu,
  and every action has a name and a shortcut or a menu, never only a hover.
- Fonts and icons travel in the bundle (`vite.app.config.ts` finds the Lucide icons the app names):
  the admin's policy lets it fetch nothing from another origin.
- `app/app.css` keeps Tailwind from the themes of the Nuxt UI components the admin does not bundle
  (`@source not`): the build fails when it bundles one of them (`ui-sources.ts`).
- Single-file components are type-checked by `vue-tsc` (`types:check`), on TypeScript 6.0.3 of the
  `vue` catalog: TypeScript 7 has no API for it to call. Logic still goes in `app/lib/`, where tests reach it.
- What the server holds is read with `useQuery` of Pinia Colada (`operation`, `admin` of
  `app/lib/queries.ts`), never into a page's own `ref`: every write invalidates every query, so no page
  reloads by hand. A form is a `useDraft`: a refetch never overwrites what was typed, and a save goes at the
  revision it was typed over, as the save functions take only what the draft `held`; its page is `frozen` until what was saved is read again.
- It lives on the Worker's own origin, at `/admin` or at `/` (`admin.path`), and never on a path of a
  site's domain: it keeps its token in `sessionStorage`, which any script of that origin can read.
