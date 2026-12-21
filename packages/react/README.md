# @hollware/react

Read [Hollware](https://hollware.com) from any React app: server helpers that turn a `Request` into
a published entry (and into a draft, for the visitor of a preview link), and `<HollwareContent>`,
which renders an entry's Comark document with your own React components. It knows no framework: it
works the same in a React Router loader, a Next.js Server Component or a TanStack Start server
function, and it imports nothing of Cloudflare.

```sh
npm install @hollware/react
```

On Cloudflare, bind the Hollware Worker in the env of the site's `cloudflare.config.ts`:

```ts
HOLLWARE: bindings.worker({ worker: 'my-hollware', exportName: 'Hollware' }),
```

## React Router

```tsx
// app/hollware.server.ts: the `.server` suffix keeps the binding out of the browser's bundle
import { env } from 'cloudflare:workers'
import { createHollware, hollwareBinding, hollwarePreviewBinding } from '@hollware/react'
export const hollware = createHollware({
  site: 'my-site',
  reader: () => hollwareBinding(env.HOLLWARE),
  preview: () => hollwarePreviewBinding(env.HOLLWARE_PREVIEW),
})

// workers/app.ts: a preview link opens with a POST, once, for a session in a cookie
const opened = await changesetPreviewResponse(request, {
  site: 'my-site',
  preview: hollwarePreviewBinding(env.HOLLWARE_PREVIEW),
})
if (opened) return opened

// app/root.tsx
export const headers = ({ errorHeaders }: HeadersArgs) => errorHeaders

// app/routes/post.tsx
export async function loader({ request, params }: LoaderFunctionArgs) {
  try {
    const answer = await hollware.forRequest(request).getEntry('blog', 'en', params.slug!)
    if (!answer) throw data('Not found', { status: 404, headers: previewHeaders(request) })
    return data(
      { entry: answer.entry },
      { headers: answer.preview ? previewHeaders(request) : undefined },
    )
  } catch (error) {
    // a refused preview: 404, and the cookie is cleared
    const headers = previewHeaders(request, error)
    throw headers.has('set-cookie') ? data('Not found', { status: 404, headers }) : error
  }
}
export default function Post() {
  const { entry } = useLoaderData<typeof loader>()
  return <HollwareContent entry={entry} components={{ Callout }} />
}
```

`examples/react-router-blog` is the whole site, and `apps/playground/test/harness/react-router-site.test.ts`
builds it and reads the playground.

## Next.js

```tsx
// middleware.ts: export const middleware = async (req: NextRequest) =>
//   (await changesetPreviewResponse(req, { site: 'my-site', preview })) ?? NextResponse.next()
// app/blog/[slug]/page.tsx, a Server Component: the cookie makes the page dynamic, so it is not kept
const preview = createPreviewClient({ url: HOLLWARE_URL, token: HOLLWARE_TOKEN })
const hollware = createHollware({
  site: 'my-site',
  url: HOLLWARE_URL,
  token: HOLLWARE_TOKEN,
  preview,
})
const request = new Request(PAGE_URL, { headers: await headers() })
const answer = await hollware.forRequest(request).getEntry('blog', 'en', (await params).slug)
return answer ? <HollwareContent entry={answer.entry} components={{ Callout }} /> : notFound()
```

## The server helpers

| What                                        | Does                                                                                                 |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `createHollware({ site, reader })`          | The read side of a site. `reader` is a service binding, or a function that gives it                  |
| `createHollware({ site, url, token })`      | The same over HTTP, with a read token (`hollware token create --read`)                               |
| `getEntry(collection, locale, slug, opts?)` | `{ entry, preview }`, or `undefined` when there is none                                              |
| `listEntries(collection, opts?)`            | `{ entries, nextCursor }` of published entries, newest first (`locale`, `tag`, `limit`, `cursor`)    |
| `getTranslations(collection, group)`        | The `{ locale, slug }` of each entry of a translation group                                          |
| `hollwareBinding(env.HOLLWARE)`             | The service binding as a reader, with a clear error when it is missing                               |
| `forRequest(request)`                       | The same reads, in the preview the request is in, or published                                       |
| `changesetPreviewResponse(request, opts)`   | The answer to a preview link: a page that POSTs it, then a `303` with the session, or `null`         |
| `previewHeaders(request, error?)`           | `private, no-store` for a visitor in a preview, and the `Set-Cookie` that ends a refused one         |
| `<HollwareContent entry components />`      | Renders the entry's document on the server and hydrates it in the browser                            |
| `<HollwareLayout entry layout slots />`     | Renders the layout of an entry read with `layout`: `data-hw-*` elements, its slots from the document |
| `<HollwareOutline sections href />`         | The table of contents of an entry: a link to each section with a heading                             |

An entry is what a reader sees: its frontmatter, tags, dates and Comark `document`. Its verdict, its
revision and its last publication stay on the server, because a framework that renders on the server
sends a loader's data to the browser.

## Sections

`getEntry(collection, locale, slug, { outline: true })` answers `sections`, the `{ id, heading,
level, anchor }` of each section of the body, and no document: `anchor` is the id of its heading in
the page. `{ sections: [id] }` answers the document of those sections alone, which
`<HollwareContent>` renders; an id the entry has not is the error `unknown_section`.
`<HollwareOutline>` links each section to `#anchor`, or to `href(section)`, such as the page that
reads it alone, and marks `current` with `aria-current`:

```tsx
const outline = await reader.getEntry('blog', 'en', slug, { outline: true })
const answer = await reader.getEntry('blog', 'en', slug, { sections: [section] })
<HollwareOutline sections={outline?.sections ?? []} current={section} />
<HollwareContent entry={answer?.entry} />
```

## Components

`<HollwareContent>` renders the Comark document Hollware stored when the entry was written, with
`@comark/react`. `components` maps the names of the components in the entry (`::callout` is
`Callout`) to your own; an element with no mapping renders as the plain tag. The page needs no
Markdown parser: the document is already parsed.

`<HollwareContent>` and `<HollwareLayout>` take `blocks`, `answer.blocks` of an entry read with
`{ blocks: true }`, and `blockIds`: the element of each block then has `data-hw-block`, the id
Hollware keeps for it across revisions. A plain tag renders it; your component gets it as the prop
`data-hw-block`, and a component that renders no such prop leaves its block unmarked. Bindings inside
a block with attributes of its own see it in `props`. Nothing else changes: without `blockIds` they
render as they do without blocks.

## Previews

"Open the draft in a new tab" in the admin, `preview_entry` and `preview_changeset` open a page of
the site with `?hollware-preview=hw_pvt_…`, a ticket that opens once. `changesetPreviewResponse`
answers its GET with a page that POSTs it back, and the POST, from the same origin, with a `303`
to the same URL without it and the session in the cookie `__Host-hollware-changeset` (`HttpOnly`,
`SameSite=Lax`, an hour; `hollware-changeset`, not `Secure`, on `http://localhost`).
`hollware.forRequest(request)` then reads the site as the preview shows it, a draft included, and
each answer has `preview: true`: send the page `previewHeaders(request)`, so nothing keeps it. A
session Hollware refuses is an error, never the published version; `previewHeaders(request,
error)` ends it.

The admin's live preview frames the page with `&hollware-embed=1`: the POST sets no cookie and the
`303` carries the session in `hollware-session`, for that page alone, answered `private, no-store`
and `Referrer-Policy: no-referrer`. The site must let the admin's origin frame it
(`Content-Security-Policy: frame-ancestors`).

There is no hook for the browser: it would need a read token there and CORS on Hollware, and
published content is already in the page the server sent.
