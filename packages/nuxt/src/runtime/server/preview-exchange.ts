import { changesetPreviewResponse } from '@hollware/client'
import { defineEventHandler, sendWebResponse } from 'h3'
import { configured, previewBinding, webRequest } from './changeset.ts'
import { requestUrl } from './url.ts'

export default defineEventHandler(async (event) => {
  const url = requestUrl(event)
  if (url.pathname.startsWith('/_hollware/')) return
  const preview = previewBinding(event)
  if (preview === undefined) return
  const opened = await changesetPreviewResponse(webRequest(event), {
    site: configured(event, 'site'),
    preview,
  })
  if (opened !== null) return sendWebResponse(event, opened)
})
