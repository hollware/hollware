import { changesetPreviewResponse, hollwarePreviewBinding } from '@hollware/react'
import { createRequestHandler } from 'react-router'

const requestHandler = createRequestHandler(
  () => import('virtual:react-router/server-build'),
  import.meta.env.MODE,
)

export default {
  async fetch(request, env) {
    const preview = await changesetPreviewResponse(request, {
      site: 'playground',
      preview: hollwarePreviewBinding(env.HOLLWARE_PREVIEW),
    })
    return preview ?? requestHandler(request)
  },
} satisfies ExportedHandler<Env>
