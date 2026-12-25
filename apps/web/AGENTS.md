# hollware.com

The landing page and the docs. The pages read the `docs` site of Hollware over the `HOLLWARE`
service binding: the docs, the singleton `home` (read by its path, `/` and `/es/`), the singleton
`settings` (the header and the footer, slug `settings`), and the collections `pages` (install,
features, compare, media kit) and `glossary`, defined in `apps/playground/hollware.config.ts` and
applied to the demo with `set_collection` from `node scripts/web-structure.ts`. Only the words of
the interface live in `app/i18n`.

- Copy goes in the body and the slots of a component, never in its props: the contracts, search,
  the Markdown of a page and llms.txt read the body. A prop is an enum, a pattern or an id.
- A comparison cites a public source for every claim about another product, with the day it was
  read, and names no price.
- The docs may have content versions, keyed `N.x`: a key holds a dot, which no slug does, so
  `/docs/<key>/` and `/docs/<key>/<slug>/` route to a version. The selector lists the majors; the
  sitemap lists the versions that index, and llms.txt and the Markdown routes the default one.
- `DocsRelease.vue` names the release the site is built from, on staging before npm has it: the version
  and the notes it links reach `main` in one commit. A person puts the ChangeSet with the docs
  of a release live once that release is in production.
- The mark lives as embers (`app/components/embers/`): a 2D canvas, paused out of view, still
  with reduced motion; the companion head reacts to the section in view by its id.

## How Hollware speaks

The site, the docs, the admin, the CLI and every error speak alike:

- Say what happens: the mechanism, not the feeling. Use numbers (milliseconds, the number of
  tools, the bytes of a write).
- Promise no price: what Hollware costs depends on what each site uses, at Cloudflare's prices.
- The agent writes, the person decides: agents write, read and ask for review; they never "think".
- Short sentences, active voice. Every error carries its fix.
- English first; Spanish is a careful translation, not a new text.
- The same words everywhere: entry, draft, contract, verdict, review, publish, collection, site
  (entrada, borrador, contrato, veredicto, revisión, publicar, colección, sitio).
- The headline is "Let your agents publish. Nothing ships broken.", under the category "The CMS
  your agents write to", and the sign-off "Made for agents, kept by people."

## Build

- `placement.region` of production is the one next to the store of `hollware-demo`: the RPC of a
  service binding runs where the site runs, so from a far city each read crosses the distance several
  times. `azure:northcentralus` (Chicago) was the fastest of five on 2026-12-24: about 45 ms for a
  repeated `getNavigation`, against 65 from Virginia, 135 from Seattle and 300 from São Paulo; the D1
  runs in ENAM. Measure again if the store moves.
- `buildDir: '.nuxt'` in `nuxt.config.ts` stays: a build elsewhere rewrites the types of the server
  routes to point there, and the type-check of the repository loses them.
