import { changesetPreviewResponse, exchangeHeaders, exchangePreviewLink } from '@hollware/client'
import { defineEventHandler, sendRedirect, sendWebResponse, setResponseHeader } from 'h3'
import { configured, previewBinding, webRequest } from './changeset.ts'
import { requestUrl } from './url.ts'

export default defineEventHandler(async (event) => {
  const url = requestUrl(event)
  if (url.pathname.startsWith('/_hollware/')) return
  const preview = previewBinding(event)
  if (preview !== undefined) {
    const opened = await changesetPreviewResponse(webRequest(event), {
      site: configured(event, 'site'),
      preview,
    })
    if (opened !== null) return sendWebResponse(event, opened)
  }
  if (event.method !== 'GET' && event.method !== 'HEAD') return
  const exchange = exchangePreviewLink(url)
  if (exchange === undefined) return
  for (const [name, value] of exchangeHeaders(exchange, url)) {
    if (name !== 'location') setResponseHeader(event, name, value)
  }
  return sendRedirect(event, exchange.location, 303)
})
