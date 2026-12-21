# @hollware/astro

Read [Hollware](https://hollware.com) from an Astro site: content loaders for Astro's content
layer, over a service binding when the site is a Worker on the same Cloudflare account, or over
HTTP with a read token anywhere else. Published content only, and the site as a preview shows it,
drafts included, for the browser that opened its link (live collections).

```sh
npm install @hollware/astro
```

On Cloudflare, bind the Hollware Worker in the env of the site's `cloudflare.config.ts`:

```ts
HOLLWARE: bindings.worker({ worker: 'my-hollware', exportName: 'Hollware' }),
```

A live collection reads at request time, so a publish shows with no rebuild:

```ts
// src/live.config.ts
import { env } from 'cloudflare:workers'
import { defineLiveCollection } from 'astro/content/config'
import { hollwareBinding, hollwareLiveLoader } from '@hollware/astro'

const blog = defineLiveCollection({
  loader: hollwareLiveLoader({
    site: 'my-site',
    collection: 'blog',
    locale: 'en',
    reader: () => hollwareBinding(env.HOLLWARE),
  }),
})
export const collections = { blog }
```

```astro
---
import { getLiveEntry, render } from 'astro:content'
const { entry } = await getLiveEntry('blog', Astro.params.slug!)
const { Content } = await render(entry!)
---

<h1>{entry.data.title}</h1>
<Content />
```

A build-time collection reads over HTTP with a read token (`hollware token create --read`):

```ts
// src/content.config.ts
import { defineCollection } from 'astro:content'
import { hollwareLoader } from '@hollware/astro'

const blog = defineCollection({
  loader: hollwareLoader({
    site: 'my-site',
    collection: 'blog',
    locale: 'en',
    url: 'https://cms.example.com',
    token: process.env.HOLLWARE_TOKEN ?? '',
  }),
})
export const collections = { blog }
```

| What                                   | Does                                                                    |
| -------------------------------------- | ----------------------------------------------------------------------- |
| `hollwareLoader(options)`              | A loader for `defineCollection`: every published entry, with its HTML   |
| `hollwareLiveLoader(options)`          | A loader for `defineLiveCollection`: reads at request time              |
| `hollwareBinding(env.HOLLWARE)`        | The service binding as a reader, with a clear error when it is missing  |
| `hollwareTranslations(options, group)` | The `{ locale, slug }` of each entry of a translation group             |
| `hollwareOutline(options, id)`         | The `{ id, heading, level, anchor }` of each section of an entry's body |

An entry's `id` is its slug, its `data` the frontmatter (give `defineCollection` a `schema` to
validate it) and its rendered HTML the one Hollware made, so `render(entry)` works. The
`locale` option picks the locale; make one collection per locale. `getLiveCollection('blog',
{ tag, limit })` lists the entries without their HTML.

`getLiveEntry('blog', { id, sections: [section] })` reads those sections alone: its HTML and
document hold them, by the ids `hollwareOutline` gives, for a table of contents; `fields` narrows
`data` to those fields. An id the entry has not is an error of the entry.

With `blocks: true`, a loader keeps the id Hollware keeps for each block of an entry's body, and
`@hollware/astro/HollwareContent.astro` renders each block with `data-hw-block`, its id: on the
plain tag, or as a prop of your component.

The token stays on the server: the loaders run in the build or in a request, and nothing here
reaches the browser.

## Previews

"Open the draft in a new tab" in the admin, `preview_entry` and `preview_changeset` open a page of
the site with `?hollware-preview=hw_pvt_…`, a ticket that opens once. `hollwarePreview()`, a
middleware, answers its GET with a page that POSTs it back, and the POST, from the same origin,
with a `303` to the same URL without it and the session in the cookie `__Host-hollware-changeset`
(`HttpOnly`, `SameSite=Lax`, an hour; `hollware-changeset`, not `Secure`, on `http://localhost`).
Every later request finds the preview in `Astro.locals.hollwareChangeset`, and its response is
`private, no-store`:

```ts
// src/middleware.ts
import { env } from 'cloudflare:workers'
import { hollwarePreview, hollwarePreviewBinding } from '@hollware/astro'
export const onRequest = hollwarePreview({
  site: 'my-site',
  preview: () => hollwarePreviewBinding(env.HOLLWARE_PREVIEW),
})
```

```ts
// src/env.d.ts
import type { HollwarePreviewLocals } from '@hollware/astro'

declare global {
  namespace App {
    interface Locals extends HollwarePreviewLocals {}
  }
}
```

A live collection with `preview` in its options reads the site as the preview shows it, a draft
included, when `getLiveEntry` and `getLiveCollection` get it in their filter:

```astro
---
import { refusePreview } from '@hollware/astro'
const changeset = Astro.locals.hollwareChangeset
const { entry, error } = await getLiveEntry('blog', { id: Astro.params.slug!, changeset })
if (error) refusePreview(Astro.locals, error)
---
```

A session Hollware refuses is an `error`, never the published version, and `refusePreview` makes
the response end the preview. The admin's live preview adds `hollware-embed=1` to the link: the
POST sets no cookie, the session is in the URL of that page alone, and its answer is `private,
no-store` with `Referrer-Policy: no-referrer`; the site must let the admin's origin frame it
(`Content-Security-Policy: frame-ancestors`). The build-time `hollwareLoader` has no preview: a
static page is built once, for everyone, so it only ever holds published content.

## Links

- Docs: <https://hollware.com>
- Repository: <https://github.com/hollware/hollware>
- Issues: <https://github.com/hollware/hollware/issues>
- License: MIT
