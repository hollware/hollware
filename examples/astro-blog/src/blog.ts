import {
  hollwareBinding,
  hollwarePreviewBinding,
  type HollwareLoaderOptions,
} from '@hollware/astro'
import { env } from 'cloudflare:workers'

export const BLOG: HollwareLoaderOptions = {
  site: 'playground',
  collection: 'blog',
  locale: 'en',
  reader: () => hollwareBinding(env.HOLLWARE),
  preview: () => hollwarePreviewBinding(env.HOLLWARE_PREVIEW),
}
