# @hollware/nuxt

Read [Hollware](https://hollware.com) from a Nuxt site: over a service binding when the site is a
Worker on the same Cloudflare account, or over HTTP with a read token anywhere else.

```sh
npm install @hollware/nuxt
```

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ['@hollware/nuxt'],
  hollware: { site: 'my-site' },
  nitro: { preset: 'cloudflare_module', cloudflare: { deployConfig: true, nodeCompat: false } },
})
```

On Cloudflare, bind the Hollware Worker in the site's `wrangler.jsonc`:

```jsonc
"services": [{ "binding": "HOLLWARE", "service": "my-hollware", "entrypoint": "Hollware" }]
```

Elsewhere, set `hollware.url` and a read token (`hollware token create --read`) in
`NUXT_HOLLWARE_TOKEN`. The token stays on the server: pages read through the site's own
`/_hollware/` routes.

```vue
<script setup lang="ts">
const { data } = await useHollwareEntry('blog', 'en', useRoute().params.slug as string)
</script>

<template>
  <h1>{{ data?.entry.frontmatter.title }}</h1>
  <HollwareContent :entry="data?.entry" />
</template>
```

| What                                                | Does                                                 |
| --------------------------------------------------- | ---------------------------------------------------- |
| `useHollwareEntry(collection, locale, slug, opts?)` | A published entry with its Comark document, or a 404 |
| `useHollwareEntries(collection, { locale, … })`     | A page of published entries, newest first            |
| `useHollwareTranslations(collection, group, opts?)` | The entries of a translation group                   |
| `useHollwareSite()`                                 | The site: its locales and collections                |
| `<HollwareContent :entry :components>`              | Renders the document with `@comark/vue`              |
| `<HollwareLayout :entry :layout :components>`       | Renders the layout of an entry read with `layout`    |
| `useHollware(event)` (server)                       | The reader itself, for routes of your own            |
| `useHollwareTags(tags)`, `hollwareTags`             | The cache tags of what a route of your own read      |

Each composable takes `{ lazy, server }` last, as `useFetch` does: with `server: false`, a
prerendered page reads in the browser only.

In a collection with versions, the options of each read but `useHollwarePage` take
`contentVersion`, a version's key or an alias, `stable` when absent; a page reads the version its
path names. An entry answers its `contentVersion`, with `alternates`, the same page in the other
versions, for a version selector, and `useHollwareSite()` lists each collection's
`contentVersions`, whose `stable` alias tells a page of an older version to show a banner.

`useHollwareEntry` and `useHollwarePage` take `{ fields, sections, outline, blocks }` before it, in a
preview too. With `outline`, `data.sections` holds the `{ id, heading, level, anchor }` of each section of
the body, for a table of contents; with `sections`, those ids, the document holds those sections
alone, and `<HollwareContent>` renders them; a section the entry has not is a 404. With
`blocks: true`, `data.blocks` holds the id of each block of the body: `<HollwareContent :blocks block-ids>`
renders each block with `data-hw-block`, its id, on the plain tag or falling through to the root of
your component; a component with `inheritAttrs: false` or several roots leaves it unmarked unless it
binds `$attrs`.

```vue
<script setup lang="ts">
const slug = useRoute().params.slug as string
const { data: outline } = await useHollwareEntry('blog', 'en', slug, { outline: true })
const { data } = await useHollwareEntry('blog', 'en', slug, { sections: ['sec_…'] })
</script>
```

A route of your own that reads through `useHollware(event).reader` tags its own answer. A page
that reads that route gives the page the same tags, so `cache: 'purge'` keeps and purges it:

```ts
const { data } = await useFetch('/api/jobs')
useHollwareTags(hollwareTags.list('jobs', 'es', data.value?.entries ?? []))
```

Every page carries `<meta name="generator" content="Hollware">`; set `hollware.generator: false`
to leave it out.

## Previews

"Open the draft in a new tab" in the admin, `preview_entry` and `preview_changeset` open a page of
the site with `?hollware-preview=hw_pvt_…`, a ticket that opens once. The module answers its GET
with a page that POSTs it back, so a scanner or a prefetch never uses it up, and the POST, from the
same origin, with a `303` to the same URL without it and the session in the cookie
`__Host-hollware-changeset`: `HttpOnly`, `SameSite=Lax`, `Path=/`, an hour (`hollware-changeset`,
not `Secure`, on `http://localhost` and `http://127.0.0.1`, so local development works).

A request with the session reads the site as the preview shows it, a draft included, through the
service binding `HOLLWARE_PREVIEW` (`previewBinding`), or, without it, over HTTP with
`hollware.url` and the read token. Nothing keeps what it answers: no cache tag,
`Cache-Control: private, no-store`, and the cache of `hollware.cache` neither serves nor stores it.
A session Hollware refuses ends: the page is a 404 and the response clears the cookie. It needs
the Worker secret `HOLLWARE_SECRET` in Hollware.

### The admin's live preview

The admin shows the page next to the editor, in a frame, and reloads it after each saved draft. Its
link adds `hollware-embed=1`. The POST sets no cookie: the `303` carries the session in
`hollware-session`, for that page alone, the session never goes into the page's payload, and the
answer is `Cache-Control: private, no-store` and `Referrer-Policy: no-referrer`, with no cache tag.
Reads in the browser after hydration are published.

The site must let the admin frame it. With `hollware.url` set, the module adds
`Content-Security-Policy: frame-ancestors <origin of hollware.url>` to that answer and drops any
`X-Frame-Options`. A site that reads over the service binding alone has no Hollware URL in its
config: it adds `frame-ancestors https://cms.example.com` (the origin of its Hollware) itself, for
requests with `hollware-embed=1`. A policy of the site's own that sets `frame-ancestors` must allow
that origin too: browsers apply every policy a page carries.

## Links

- Docs: <https://hollware.com>
- Repository: <https://github.com/hollware/hollware>
- Issues: <https://github.com/hollware/hollware/issues>
- License: MIT
