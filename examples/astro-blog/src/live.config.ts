import { hollwareBinding, hollwareLiveLoader, hollwarePreviewBinding } from '@hollware/astro'
import { defineLiveCollection } from 'astro/content/config'
import { env } from 'cloudflare:workers'
import { BLOG } from './blog.ts'

const blog = defineLiveCollection({ loader: hollwareLiveLoader(BLOG) })

const help = defineLiveCollection({
  loader: hollwareLiveLoader({
    site: 'playground',
    collection: 'help',
    locale: 'es',
    reader: () => hollwareBinding(env.HOLLWARE),
    preview: () => hollwarePreviewBinding(env.HOLLWARE_PREVIEW),
  }),
})

export const collections = { blog, help }
