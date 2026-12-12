import { hollwarePreview, hollwarePreviewBinding } from '@hollware/astro'
import { env } from 'cloudflare:workers'

export const onRequest = hollwarePreview({
  site: 'playground',
  preview: () => hollwarePreviewBinding(env.HOLLWARE_PREVIEW),
})
