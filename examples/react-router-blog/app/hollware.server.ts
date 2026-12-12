import { createHollware, hollwareBinding, hollwarePreviewBinding } from '@hollware/react'
import { env } from 'cloudflare:workers'

export const SITE = 'playground'

export const hollware = createHollware({
  site: SITE,
  reader: () => hollwareBinding(env.HOLLWARE),
  preview: () => hollwarePreviewBinding(env.HOLLWARE_PREVIEW),
})
